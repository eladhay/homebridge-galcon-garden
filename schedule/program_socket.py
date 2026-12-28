"""One UI X visit to an enrolled local session on the same Linux host.

Only the launching dashboard process can present the selected review and
approve it. This module never opens a device or retries an action.
"""
from contextlib import contextmanager, ExitStack
from datetime import date
import json
import os
from pathlib import Path
import re
import select
import socket
import stat
import struct
import sys
import time

from program_change import Selection
from program_editor import Panel
from weekly_editor import expect, unique


FOLDER, NAME = '.galcon-program', 'one.sock'
LIMIT, LINE_SECONDS = 1024, 3
RESULTS = ('stored', 'uncertain', 'interrupted', 'unsent', 'save-link')


def _peer_uid(stream, expected_pid):
    expect(sys.platform == 'linux' and type(expected_pid) is int and expected_pid > 0)
    fmt = '=iII'  # struct ucred
    raw = stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize(fmt))
    pid, uid, _ = struct.unpack(fmt, raw)
    expect(pid == expected_pid == os.getppid())
    return uid


@contextmanager
def _listener(directory):
    root = Path(directory)
    expect(root.is_absolute() and '..' not in root.parts)
    folder = root / FOLDER
    flags = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW
    with ExitStack() as stack:
        parent = os.open(root, flags)
        stack.callback(os.close, parent)
        try:
            os.mkdir(FOLDER, 0o700, dir_fd=parent)
        except FileExistsError:
            pass
        fd = os.open(FOLDER, flags, dir_fd=parent)
        stack.callback(os.close, fd)

        def private():
            info = os.fstat(fd)
            expect(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700 and
                   os.path.samestat(os.fstat(parent), root.lstat()) and
                   os.path.samestat(info, folder.lstat()))

        def entry():
            return os.stat(NAME, dir_fd=fd, follow_symlinks=False)

        private()
        server = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_STREAM))
        # bind refuses a pre-existing address. Never unlink it to make room.
        server.bind(str(folder / NAME))
        bound = entry()
        expect(stat.S_ISSOCK(bound.st_mode) and bound.st_uid == os.geteuid())
        try:
            try:
                os.chmod(folder / NAME, 0o600, follow_symlinks=False)
            except NotImplementedError:
                # Older Linux kernels cannot chmod a path without following
                # links. Pin the socket inode before using its procfs handle.
                expect(sys.platform == 'linux' and hasattr(os, 'O_PATH'))
                handle = os.open(NAME, os.O_PATH | os.O_NOFOLLOW, dir_fd=fd)
                try:
                    expect(os.path.samestat(os.fstat(handle), bound))
                    os.chmod(f'/proc/self/fd/{handle}', 0o600)
                finally:
                    os.close(handle)

            def check_path():
                private()
                info = entry()
                expect(os.path.samestat(bound, info) and info.st_uid == os.geteuid() and
                       stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1)

            check_path()
            server.listen(1)
            yield server, check_path
        finally:
            # Clean up only the entry we created, even if its directory moved.
            if os.path.samestat(bound, entry()):
                os.unlink(NAME, dir_fd=fd)


def _wire(message):
    return (json.dumps(message, separators=(',', ':'), allow_nan=False) + '\n').encode('utf-8')


def _remaining(deadline):
    left = deadline - time.monotonic()
    expect(left > 0)
    return left


def _receive(stream, deadline):
    raw = b''
    while b'\n' not in raw:
        expect(len(raw) < LIMIT)
        stream.settimeout(_remaining(deadline))
        part = stream.recv(LIMIT - len(raw))
        expect(part and time.monotonic() < deadline)
        raw += part
    message = json.loads(raw.decode('utf-8'), object_pairs_hook=unique)
    expect(type(message) is dict and _wire(message) == raw)
    return message


def _send(stream, message, deadline):
    data = _wire(message)
    expect(len(data) <= LIMIT)
    stream.settimeout(min(LINE_SECONDS, _remaining(deadline)))
    stream.sendall(data)


def _exact(message, expected):
    # JSON true and 1, or 1.0 and 1, must not compare as the same selection.
    expect(type(message) is dict and message.keys() == expected.keys() and
           all(type(message[k]) is type(v) and message[k] == v for k, v in expected.items()))


def _context(client):
    from program_host import LocalSession
    expect(type(client) is LocalSession)
    expect(client.practice is False and client.device_check is True)
    address, kind = client.verified_peer()
    expect(type(client.date) is date and client.day == (client.date.weekday() + 1) % 7 and
           type(client.hour) is int and 1 <= client.hour <= 23 and client.at == f'{client.hour:02}:00' and
           type(client.zone) is str and len(client.zone) <= 80 and
           re.fullmatch(r'UTC|[A-Za-z_]+(?:/[A-Za-z0-9_+-]+){1,2}', client.zone))
    context = dict(address=address, addressType=kind, date=client.date.isoformat(),
                   zone=client.zone, hour=client.hour, nextDay=client.next_day)
    context['installation'] = client.installation()
    return context


def _visit(stream, panel, check_path, context, deadline):
    client = panel.client
    state = 'blocked'

    def active(stage, until):
        check_path()
        _exact(_context(client), context)
        cutoff = client.check_until if stage == 'ready' else client.expires
        expect(client.result == stage and panel.valid() and time.monotonic() < min(cutoff, until))
        # Refuse a disconnect or queued extra input before either handoff.
        expect(not select.select([stream], [], [], 0)[0])

    try:
        # Refuse a different process even under the same account.
        expect(_peer_uid(stream, client.socket_pid) == os.geteuid())
        review = _receive(stream, min(deadline, time.monotonic() + LINE_SECONDS))
        choice = Selection(review['field'], review['current'], review['proposed'])
        fields = choice._asdict()
        _exact(review, dict(context, action='review', **fields))
        active('ready', deadline)
        display = panel.call('/state', {})
        expect(display.get('state') == 'ready' and display.get('deviceCheck') is True and
               display.get('practice') is False and client.allowed_field(choice.field))
        active('ready', deadline)
        offer = panel.call('/read', dict(fields, confirm='check-program'))
        if (type(offer) is dict and set(offer) == {'state'} and type(offer['state']) is str and
                offer['state'] in ('review-link', 'review-busy', 'review-mismatch', 'review-idle')):
            # Never send a second line after a partial denial. The helper
            # still exits blocked and cannot accept any approval.
            try:
                expect(client.offer is None and panel.stage == 'done' and panel.approval is None)
                _send(stream, offer, deadline)
            except (Exception, KeyboardInterrupt):
                pass
            return 'blocked'
        key, seconds = offer['challenge'], offer['seconds']
        expect(type(key) is str and re.fullmatch('[0-9a-f]{48}', key) and
               type(seconds) is int and 1 <= seconds <= 65 and client.offer == (key, choice))
        _exact(offer, dict(fields, state='matched', challenge=key, seconds=seconds))
        expires = min(panel.deadline, client.expires, time.monotonic() + seconds)
        terms = client.terms
        active('matched', expires)
        try:
            _send(stream, offer, expires)
        except (Exception, KeyboardInterrupt):
            return 'blocked'  # Never append a second line to a partial offer.

        save = _receive(stream, expires)
        _exact(save, dict(fields, action='save', challenge=key))
        expect(client.offer == (key, choice) and client.allowed_field(choice.field) and client.terms == terms)
        active('matched', expires)
        # From this point even a lost reply may mean the change was sent.
        state = 'uncertain'
        result = panel.call('/save', dict(fields, challenge=key, confirm='save-program'))
        _exact(_context(client), context)
        expect(type(result) is dict and result.keys() == {'state'} and
               type(result['state']) is str and result['state'] in RESULTS)
        if result['state'] == 'save-link':
            check_path()
            expect(client.result == 'save-link' and panel.stage == 'done')
            client.check_save_loss()
            expect(time.monotonic() < expires and not select.select([stream], [], [], 0)[0])
        state = result['state']
    except (Exception, KeyboardInterrupt):
        pass
    try:
        _send(stream, dict(state=state), time.monotonic() + LINE_SECONDS)
    except (Exception, KeyboardInterrupt):
        if state == 'save-link':
            return 'uncertain'
    return state


def serve(client, directory, address, address_type, *, ready=None, on_closing=None):
    """Serve an enrolled, READY-checked session once. Return only its outcome."""
    state = 'blocked'
    try:
        context = _context(client)
        expect(type(address) is str and address == context['address'] and
               type(address_type) is str and address_type == context['addressType'])
        expect(client.result == 'ready' and client.offer is None and
               type(client.key) is str and re.fullmatch('[0-9a-f]{48}', client.key))
        panel = Panel(client)
        deadline = min(client.check_until, panel.deadline, time.monotonic() + 170)
        _remaining(deadline)
        with _listener(directory) as (server, check_path):
            try:
                if ready is not None:
                    ready()
                check_path()
                server.settimeout(_remaining(deadline))
                with server.accept()[0] as stream:
                    server.close()
                    state = _visit(stream, panel, check_path, context, deadline)
            finally:
                try:
                    # Retire interruptible listening before _listener checks
                    # the socket inode and removes its own entry.
                    if on_closing is not None:
                        on_closing()
                finally:
                    # A dropped UI cannot leave a usable offer on the client.
                    if client.result in ('ready', 'matched'):
                        client.offer = client.check_until = None
                        client.result = 'stopped'
    except (Exception, KeyboardInterrupt):
        if state == 'save-link':
            return 'uncertain'
    return state
