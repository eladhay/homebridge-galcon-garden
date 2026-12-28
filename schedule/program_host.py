"""One locally selected GL7001A program operation, outside the plugin process."""
from contextlib import contextmanager
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import struct
import time
from zoneinfo import ZoneInfo

import editor_weekly
import transport
import weekly
from program_change import ProgramReview, validate, verify_stored
from program_enrollment import (BASE, Catalog, DirectEdit, ORDER, PLUGIN, layout_ok, revision,
                                same_day_switch, shape, transition)
from weekly_change import Transfer, require
from weekly_editor import unique


def calendar(zone, hour, *, recovery=False):
    """Leave time for recovery. Avoid offset changes and ambiguous starts."""
    require(type(hour) is int and 1 <= hour <= 23 and type(zone) is str and len(zone) <= 80 and
            re.fullmatch(r'UTC|[A-Za-z_]+(?:/[A-Za-z0-9_+-]+){1,2}', zone), 'clock')
    local = datetime.now(ZoneInfo(zone))
    if recovery:
        # Verification never opens the write path. A receipt can become
        # eligible after the edit window closes but before local midnight.
        return local.date()
    for delta in range(8):
        day = local + timedelta(days=delta)
        for minute in (0, 5, 15, 20):
            at = day.replace(hour=hour, minute=minute, second=0, microsecond=0)
            require(all(at.replace(fold=fold).utcoffset() == local.utcoffset() for fold in (0, 1)), 'offset')
    first = local.replace(hour=hour, minute=0, second=0, microsecond=0)
    require(first.timestamp() - local.timestamp() >= 30*60, 'too-close')
    return local.date()


SHARED_FILES = ('package.json', 'transport.py', 'setup/weekly.py', 'homebridge-ui/program.js',
                'homebridge-ui/weekly.js', 'homebridge-ui/server.js')
DASHBOARD_FILES = (
    'homebridge-ui/program-child.js',
    'schedule/program_dashboard.py', 'schedule/program_host.py', 'schedule/program_enrollment.py',
    'schedule/program_socket.py', 'schedule/program_change.py', 'schedule/program_editor.py',
    'schedule/weekly_change.py', 'schedule/weekly_editor.py', 'schedule/weekly_journal.py',
    'setup/editor_weekly.py', 'setup/check_host.py', 'setup/find_timer.py',
    'diagnostics/read_status.py', 'diagnostics/schedule_evidence.py',
)


def installed(root, *, dashboard=False):
    """Pin this installed dashboard and the worker and reader it uses."""
    require(dashboard is True and root.is_absolute() and root.resolve(strict=True) == root and
            root.name == PLUGIN and root.parent.name == 'node_modules' and
            root == Path(__file__).resolve().parents[1], 'installation')
    checks = {}
    names = SHARED_FILES + DASHBOARD_FILES
    for directory in {root.parent, root, *((root / name).parent for name in names)}:
        info = directory.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid in (0, os.getuid()) and
                not info.st_mode & 0o022, 'installation')
    for name in names:
        path = root / name
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid()) and
                not info.st_mode & 0o022 and info.st_nlink == 1 and 0 < info.st_size <= 512*1024
                and path.resolve(strict=True) == path, 'installation')
        if name == 'package.json':
            package = json.loads(path.read_bytes().decode('utf-8'), object_pairs_hook=unique,
                                 parse_constant=lambda _: require(False, 'installation'))
            require(type(package) is dict and package.get('name') == PLUGIN and
                    type(package.get('galconScheduleEditor')) is int and
                    package['galconScheduleEditor'] == 1 and 'galconProgramPilot' not in package and
                    package.get('private', True) is True, 'installation')
        require(revision(path.lstat()) == revision(info), 'installation')
        checks[path] = revision(info)
    return checks


class Radio(weekly.ProgramLink):
    """Limit packets even on the local side of the UI session."""
    def __init__(self, link, worker, reader, host):
        super().__init__(link, worker, reader)
        self.host = host
        self.handles = None
        self.writing = False
        self.replacement_guard = None

    def write_before(self, deadline):
        require(self.writing and self.host.target is not None, 'handoff')
        self.cutoff = deadline

    def send(self, packet):
        require(type(packet) is bytes, 'packet')
        if self.handles is None:
            require(len(packet) == 7 and (packet[0], packet[-2:]) in
                    ((16, b'\x00\x28'), (8, b'\x03\x28')), 'discovery')
        else:
            program, status, _, session = self.handles
            if self.writing:
                self.writing = False
                require(not self.host.recovery and self.host.target is not None and not self.host.sent and
                        packet == struct.pack('<BH', 18, program) + self.host.target, 'handoff')
                # Transfer has just checked the live receipt, identity, idle
                # age and deadline. No waiting or replay during this call.
                self.host.guard_launcher()
                weekly.check_reader(self.reader, self.worker)
                # Revalidate the saved permissions, enrollment and installed
                # files after the last worker probe. The original handoff
                # deadline also covers this check and the final parent test.
                self.host.check()
                self.host.guard_launcher()
                if self.replacement_guard is not None:
                    self.replacement_guard()
                wall = time.time()
                now = time.monotonic()
                require(now < self.cutoff and
                        abs(wall - self.host.wall - (now - self.host.start)) < 1.5, 'late')
                self.host.sent = True
                return self.link.send(packet)
            require(packet in (struct.pack('<BH', 10, program), struct.pack('<BH', 10, status),
                               struct.pack('<BH', 18, session) + transport.REFRESH), 'operation')
        return super().send(packet)

    def settimeout(self, seconds):
        self.cutoff = 0
        self.writing = seconds == 0
        if self.writing:
            require(self.handles is not None and self.host.target is not None, 'read-only')
            self.link.setblocking(False)
        else:
            require(seconds > 0, 'timeout')
            super().settimeout(seconds)


class Host:
    practice, device_check = False, True

    def __init__(self, catalog, root, *, recovery=False, dashboard_guard=None):
        require(type(catalog) is Catalog and callable(dashboard_guard), 'session')
        self.recovery = recovery
        self.catalog, self.root = catalog, root
        self.peer, self.hour, self.zone = catalog.peer, catalog.hour, catalog.zone
        self.layout = self.names = self.choice = self.target = self.direct_edit = None
        self.sent = self.day_switch = self.next_day = False
        self.today = calendar(self.zone, self.hour, recovery=self.recovery)
        self.start, self.wall = time.monotonic(), time.time()
        self.until = self.start + 420
        self.dashboard_guard = dashboard_guard
        self.one_minute_plans = callable(dashboard_guard)
        self.files = installed(root, dashboard=True)
        self.check()

    def guard_launcher(self):
        # Once dispatched, the one permitted write is consumed. Losing
        # UI X must not prevent independent storage checks. All timer,
        # config, worker, receipt and deadline guards still apply.
        if not self.sent:
            self.dashboard_guard()

    def check(self):
        self.guard_launcher()
        # Revalidate saved permission throughout review and right up to
        # dispatch, including the last check in Radio.send. Enrollment and
        # resolving an old receipt do not require permission to edit.
        editing = not self.recovery and (self.choice is not None or self.target is not None)
        self.catalog.check(edits=editing)
        elapsed = time.monotonic() - self.start
        require(editor_weekly.ordinary_account() and self.peer == self.catalog.peer and
                0 <= elapsed < 420 and abs(time.time() - self.wall - elapsed) < 1.5 and
                self.today == calendar(self.zone, self.hour, recovery=self.recovery), 'session')
        require(all(revision(path.lstat()) == stamp for path, stamp in self.files.items()), 'installation')

    def available(self):
        self.check()
        with (self.root / 'transport.py').open('rb') as worker:
            weekly.check_worker(worker)
        return True

    def same_switch_day(self, created):
        return (type(created) is int and self.today == calendar(self.zone, self.hour, recovery=self.recovery) and
                self.today == datetime.fromtimestamp(created, ZoneInfo(self.zone)).date())

    def select(self, before, after):
        require(self.choice is None, 'selected')
        require(self.one_minute_plans is True and callable(self.dashboard_guard), 'selection')
        self.choice = transition(before, after)
        self.names = before, after
        self.day_switch = same_day_switch(self.names)
        self.next_day = any(name.startswith('tomorrow-') for name in self.names)
        self.layout = self.catalog.saved(self.catalog.seed)[0]
        self.pair = self.enrolled_pair(self.choice)
        validate(self, self.choice, self.pair)

    def select_direct(self, edit, pending=None):
        require(type(edit) is DirectEdit and type(self.catalog) is Catalog and
                self.choice is None and self.one_minute_plans is True and
                callable(self.dashboard_guard) and (pending is None or self.recovery), 'selection')
        # Keep just the receipt time. The journal remains locked and is
        # independently verified at recovery and again before settlement.
        self.direct_created = pending['created'] if pending is not None else None
        self.direct_edit, self.choice = edit, edit.choice
        self.next_day = edit.delayed
        self.layout = self.catalog.saved(self.catalog.seed)[0]
        self.pair = self.enrolled_pair(self.choice)
        validate(self, self.choice, self.pair)

    def direct_proof(self, choice):
        require(self.names is None and self.direct_edit is not None and
                choice == self.choice == self.direct_edit.choice and
                self.next_day is self.direct_edit.delayed and self.day_switch is False, 'choice')
        layout, proof = self.direct_edit.proof(self.catalog, self.today, self.direct_created)
        require(layout == self.layout, 'layout')
        return proof

    def enrolled_pair(self, choice):
        if self.direct_edit is not None:
            return self.direct_proof(choice).frames
        require(choice == self.choice == transition(*self.names), 'choice')
        observations = [self.catalog.saved(key) for key in self.names]
        require(all(layout == self.layout for layout, _ in observations), 'layout')
        return tuple(raw for _, raw in observations)

    def _connect_save(self, link, check_reader, tx, limit):
        """Attempt exactly one guarded connection. Never yield or send here."""
        previous = tx.links[0]
        require(previous.link is not link and previous.fileno() == -1 and link.fileno() >= 0,
                'closure')
        last = tx.last
        guarded = checking = False

        def guard():
            nonlocal checking, guarded, last
            checking = True
            check_reader()
            now = time.monotonic()
            require(max(last, tx.last) <= now < limit and
                    abs(time.time() - tx.wall - (now - tx.start)) < 1.5, 'clock')
            last = now
            guarded = True
            checking = False

        try:
            transport.connect_once(link, self.peer, guard=guard)
        except OSError as error:
            if (checking or not guarded or
                    type(error) not in (transport.ConnectLost, transport.PendingConnectLost)):
                raise
            now = time.monotonic()
            require(last <= now < limit and abs(time.time() - tx.wall - (now - tx.start)) < 1.5 and
                    link.fileno() >= 0 and previous.fileno() == -1, 'opening')
            tx.last = now
            return True
        return False

    @contextmanager
    def channel(self, *, save_transfer=None, opening=None):
        self.available()
        closed_loss = None
        with (self.root / 'setup/weekly.py').open('rb') as reader, \
                (self.root / 'transport.py').open('rb') as worker:
            def check_reader():
                self.guard_launcher()
                weekly.check_reader(reader, worker)
            check_reader()
            if save_transfer is None:
                with socket.socket(socket.AF_BLUETOOTH, socket.SOCK_SEQPACKET, 0) as link:
                    transport.connect_once(link, self.peer, guard=check_reader)
                    check_reader()
                    yield Radio(link, worker, reader, self)
                    check_reader()
                return

            tx = save_transfer
            expires, approved, clear = opening
            start = tx.last
            end = min(start + weekly.PROGRAM_OPEN_SECONDS, expires)
            failed = None

            def check_opening(limit):
                def stable():
                    require(tx.host is self and not self.recovery and not self.sent and not tx.attempted
                            and self.target == tx.pair[1] and self.choice == tx.choice
                            and len(tx.links) == tx.last_confirmed == 1 and tx.links[0].fileno() == -1
                            and (failed is None or failed.fileno() == -1), 'opening')
                    require(weekly.transport is transport and Path(weekly.__file__) == self.root / 'setup/weekly.py'
                            and Path(transport.__file__) == self.root / 'transport.py', 'installation')
                    for stream in (reader, worker):
                        require(revision(os.fstat(stream.fileno())) == self.files[Path(stream.name)], 'installation')
                    clear()
                    check_reader()
                    approved()
                return tx.guard(limit, stable)

            # One continuous reader lock and the original Transfer.inspect
            # window. Only the connector's own pre-discovery loss may reach
            # the next iteration. No exception from a yielded link can do so.
            for attempt in range(2):
                if attempt:
                    paused = tx.last
                    for _ in range(2):
                        require(tx.last + weekly.PROBE_SECONDS < end, 'opening')
                        time.sleep(weekly.PROBE_SECONDS)
                        check_opening(end)
                    require(tx.last - paused >= 2 * weekly.PROBE_SECONDS - 1e-8, 'opening')
                    start = tx.last
                limit = min(end, start + weekly.OPEN_SECONDS)
                check_opening(limit)
                require(tx.last + weekly.PROBE_SECONDS < limit, 'opening')
                lost = False
                with socket.socket(socket.AF_BLUETOOTH, socket.SOCK_SEQPACKET, 0) as link:
                    require(link is not failed, 'closure')
                    lost = self._connect_save(link, lambda: check_opening(limit), tx, limit)
                    if not lost:
                        check_opening(limit)
                        radio = Radio(link, worker, reader, self)
                        if attempt:
                            tx.replacement_guard = approved
                            radio.replacement_guard = approved
                        try:
                            yield radio
                        finally:
                            radio.replacement_guard = None
                        check_reader()
                        return
                require(lost and link.fileno() == -1, 'closure')
                check_opening(limit)
                failed = link
            closed_loss = (tx.last, limit)
        # Never record this distinction on a failed socket or file cleanup.
        require(closed_loss is not None and reader.closed and worker.closed, 'closure')
        require(save_transfer.host is self and not self.recovery and not self.sent and
                self.target == save_transfer.pair[1] and self.choice == save_transfer.choice, 'opening')
        save_transfer.closed_save_loss = closed_loss
        raise Halt('opening')

    def pause(self, seconds):
        until = time.monotonic() + seconds
        while True:
            self.guard_launcher()
            with (self.root / 'transport.py').open('rb') as worker:
                weekly.check_worker(worker)
            left = until - time.monotonic()
            if left <= 0:
                return
            time.sleep(min(.1, left))

    def profile(self, link, guard):
        guard()
        handles = transport.profile_handles(link)
        guard()
        layout_ok(handles)
        require(self.layout in (None, handles) and link.handles is None, 'layout')
        link.handles = handles
        return handles

    @contextmanager
    def _read_opening(self, peer, check, *, program_started=None):
        """Guarded read or initial review only. Never reopen after discovery starts."""
        reader, worker = self.root / 'setup/weekly.py', self.root / 'transport.py'

        def guard():
            require(not self.recovery and not self.sent and self.target is None and self.peer == peer,
                    'read-only')
            require(weekly.transport is transport and Path(weekly.__file__) == reader and
                    Path(transport.__file__) == worker, 'installation')
            check()
            self.guard_launcher()

        guard()
        # Keep the reader lock across close and backoff. Each independent read
        # has one opening budget. Once yielded, even a lost reply is final.
        with weekly.channel(peer, stored_client=guard, program_started=program_started) as link:
            guard()
            for path, stream in ((reader, link.reader), (worker, link.worker)):
                require(revision(os.fstat(stream.fileno())) == self.files[path], 'installation')
            weekly.check_reader(link.reader, link.worker)
            self.guard_launcher()
            yield Radio(link.link, link.worker, link.reader, self)
            self.guard_launcher()


class _Capture(Transfer):
    def _channel(self):
        def check():
            require(self.host.choice is None, 'capture')
            self.host.check()

        return self.host._read_opening(self.peer, check)


def capture(host, name, journal):
    require(host.one_minute_plans is True and callable(host.dashboard_guard), 'selection')
    require(not host.recovery and name in ORDER and host.choice is None and host.target is None and
            journal.pending() is None, 'capture')
    if host.catalog.seed is not None:
        host.layout = host.catalog.saved(host.catalog.seed)[0]
    tx = _Capture(host, time)
    try:
        observed = tx.inspect(None)
        shape(host.hour, name, observed)
        require(tx.inspect(observed) == observed and tx.last_confirmed == 2, 'capture')
    except (weekly.StoredConnectionLost, weekly.ReaderBusy) as error:
        # A capture cannot authorize a write. Only classify a refusal while
        # both locks are held and before attempting to retain any reference.
        if type(error) not in (weekly.StoredConnectionLost, weekly.ReaderBusy):
            raise
        host.check()
        require(not tx.attempted and not host.sent and journal.pending() is None and
                all(link.fileno() == -1 for link in tx.links), 'capture')
        if type(error) is weekly.ReaderBusy:
            return 'capture-busy'
        # A yielded link is recorded before discovery. A late failure on
        # that link must never be described as a failed opening.
        require(len(tx.links) == tx.last_confirmed in (0, 1), 'capture')
        return 'capture-relink' if tx.last_confirmed else 'capture-link'
    require(not tx.attempted and not host.sent and journal.pending() is None, 'capture')
    tx.guard(tx.until)
    host.guard_launcher()
    host.catalog.retain(name, tx.layout, observed)
    return 'captured'


def check_first(host, name):
    """Compare two independent observations with the original sealed bytes."""
    book = host.catalog
    journal = book._journal
    require(name in ORDER and book.seed == name and journal is not None and journal._read_only
            and not host.recovery and not host.sent and host.choice is host.target is None
            and journal.pending() is None, 'binding')
    host.layout, original = book.saved(name)
    # Inventory validates the receipt contents at entry and exit. Also refuse
    # a metadata change during the read, even if the bytes are unchanged.
    receipt = book.root / 'receipt'
    paths = (book.root, receipt, receipt / 'history', receipt / 'checksums')
    stamps = tuple(revision(path.lstat()) for path in paths)

    def stable():
        require(book.seed == name and book._journal is journal and
                all(revision(path.lstat()) == stamp for path, stamp in zip(paths, stamps)), 'changed')

    tx = _Capture(host, time, revalidate=stable)
    observed = tx.inspect(None)
    require(tx.inspect(observed) == observed and tx.last_confirmed == 2 and
            not tx.attempted and not host.sent and tx.layout == host.layout and
            journal.pending() is None and book.saved(name) == (tx.layout, original), 'binding')
    tx.guard(tx.until)
    host.guard_launcher()
    if observed == original:
        return 'first-match'
    # The Weekly seal already enforces the complete 15-minute daily shape.
    if name == BASE and observed == original[:1] + b'\x01' + original[2:]:
        return 'weekly-short'
    return 'different'


def recover(host, journal):
    """Read only. An unresolved receipt prevents capture and new offers."""
    require(host.recovery and host.target is None and not host.sent, 'recovery')
    pending = journal.pending()
    if pending is None:
        return 'clear'
    # One transaction may still have needed 210 s after booking and
    # up to 45 s for its final reader. Add four full minutes of quiet.
    require(time.time() >= pending['created'] + 495, 'wait')
    return verify_stored(host, host.hour, journal)


class LocalSession:
    """One preselected, directed edit. The browser cannot pick a different pair."""
    practice, device_check = False, True

    def __init__(self, host, journal):
        require(type(host) is Host and not host.recovery and host.choice is not None and host.target is None and
                journal.pending() is None, 'review')
        self.host, self.journal = host, journal
        self.one_minute_plans = host.one_minute_plans
        self.socket_pid = os.getppid()
        self.choice = host.choice
        self.date, self.hour, self.zone = host.today, host.hour, host.zone
        self.at = f'{host.hour:02}:00'
        self.day = (host.today.weekday() + 1) % 7
        self.next_day, self.day_switch = host.next_day, host.day_switch
        self.offer = self.expires = self.terms = None
        self.cancel_opening = False
        self.key = secrets.token_hex(24)
        self.result = 'ready'
        self.check_until = time.monotonic() + 170
        self.verified_peer()

    def installation(self):
        names = ('transport.py', 'setup/weekly.py', 'homebridge-ui/program.js')
        return '|'.join('/'.join(map(str, self.host.files[self.host.root / name])) for name in names)

    def verified_peer(self):
        host = self.host
        host.check()
        require(self.choice == host.choice and self.date == host.today and
                self.hour == host.hour and self.zone == host.zone and
                self.next_day == host.next_day and self.day_switch == host.day_switch and
                host.enrolled_pair(self.choice) == host.pair, 'binding')
        return host.peer[:6][::-1].hex(':').upper(), 'public' if host.peer[6] == 1 else 'random'

    def allowed_field(self, field):
        return field == self.choice.field

    def inspect(self, change):
        require(self.result == 'ready' and time.monotonic() < self.check_until and
                change == self.choice and self.offer is None, 'choice')
        self.result = 'stopped'
        self.verified_peer()
        self.review = ProgramReview(self.host, change, self.host.pair, self.journal)
        self.terms = change
        self.offer = self.review.challenge, change
        self.result = 'matched'
        self.expires = min(time.monotonic() + 65, self.review.cutoff)
        return 'matched', self.review.challenge, int(self.expires - time.monotonic())

    def commit(self, key, change):
        require(self.result == 'matched' and time.monotonic() < self.expires and
                change == self.choice and self.offer == (key, change), 'approval')
        self.result, self.offer = 'uncertain', None
        self.verified_peer()
        review = self.review
        expires = min(self.expires, review.cutoff)

        def approved():
            require(not self.cancel_opening and self.offer is None and self.result == 'uncertain' and
                    self.review is review and review.challenge is None and self.terms == self.choice == change
                    and time.monotonic() < min(expires, self.expires, review.cutoff), 'approval')

        def clear():
            self.verified_peer()
            review.check_binding(key)
            require(self.journal is review.journal and self.journal.pending() is None, 'pending')

        self.host.target = self.host.pair[1]
        try:
            self.result = review.submit(key, change, opening=(expires, approved, clear))
        finally:
            self.host.target = None
        if self.result == 'unsent' and self.review.tx.closed_save_loss is not None:
            try:
                self.review.check_binding(key)
                self.check_save_loss()
            except (Exception, KeyboardInterrupt):
                return self.result
            self.result = 'save-link'
        return self.result

    def check_save_loss(self):
        """A closed opening is only evidence while all approval guards still hold."""
        tx = self.review.tx
        observed, limit = tx.closed_save_loss
        require(not self.cancel_opening and self.result in ('unsent', 'save-link') and
                self.offer is None and self.review.challenge is None and
                self.terms == self.choice == tx.choice and tx.host is self.host and
                self.host.target is None and not self.host.recovery and not self.host.sent and
                not tx.attempted and len(tx.links) == tx.last_confirmed == 1 and
                tx.links[0].fileno() == -1 and tx.layout == self.host.layout, 'opening')
        self.verified_peer()

        def clear():
            require(self.journal.pending() is None and not self.host.sent, 'receipt')

        now = tx.guard(min(self.expires, self.review.cutoff, limit), clear)
        require(observed <= now, 'clock')
