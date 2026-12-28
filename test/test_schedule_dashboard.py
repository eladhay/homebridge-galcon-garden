"""Exercise only synthetic identities and programs in the installed UI X child."""
from contextlib import ExitStack, nullcontext
import json
import os
from pathlib import Path
import select
import shutil
import signal
import socket
from socket import socket as LocalSocket
import struct
import subprocess
import sys
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / x) for x in ('schedule', 'setup', 'test', 'diagnostics', '')]
import test_schedule_setup as setup
import program_dashboard as dashboard
import program_host
import program_socket
from program_enrollment import PRESETS, transition
from weekly_change import Halt, Transfer

LINK = dict(zone='UTC', hour=17, address=setup.BLOCK['address'], addressType='random', date='2037-06-02')
OPEN = dict(LINK, action='open', field='duration', current=15, proposed=14, nextDay=False)
BASE = dict(LINK, action='capture', name='weekly')


def wire(obj):
    return (json.dumps(obj, separators=(',', ':')) + '\n').encode('ascii')


class Dashboard(unittest.TestCase):
    def setUp(self):
        f = self.timer = setup.Setup()
        self.addCleanup(f.doCleanups)
        f.setUp()
        self.revision = '/'.join(map(str, f.book.source[1]))
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.manifest = f.root / 'package.json'
        self.package = json.loads(self.manifest.read_text())
        stack.enter_context(patch.object(dashboard, 'ROOT', f.root))
        stack.enter_context(patch.object(sys, 'platform', 'linux'))
        read, write = os.pipe()
        self.output = stack.enter_context(os.fdopen(read, 'rb'))
        self.stdout = stack.enter_context(os.fdopen(write, 'w'))

    def invoke(self, body):
        with patch.object(sys, 'stdout', self.stdout):
            self.child = dashboard.Dashboard()
            return self.child.run(self.timer.config, wire({'revision': self.revision, **body}))

    def enroll(self):
        f = self.timer
        self.assertEqual(self.invoke(BASE), 'captured')
        f.program = setup.SHORT
        self.assertEqual(self.invoke(dict(BASE, name='weekly-14')), 'captured')
        self.assertEqual(len(f.connections), 4)
        self.assertFalse(f.saves)
        f.program = setup.WEEK
        f.connections.clear()

    def test_compact_single_request_only(self):
        valid = dict(OPEN, revision=self.revision)
        raw = wire(valid)
        self.assertEqual(dashboard.request(raw), valid)
        for bad in (raw[:-1], b' ' + raw, raw + raw, b' ' * 1024 + raw, b'{"action":"open",' + raw[1:],
                    wire(OPEN), wire(dict(valid, revision=1)), wire(dict(valid, name='weekly')),
                    wire(dict(BASE, name='manual', revision=self.revision)),
                    wire(dict(valid, action='save')), wire(dict(valid, frame='00'))):
            with self.assertRaises((Halt, ValueError)):
                dashboard.request(bad)

    def diagnostic(self, **changes):
        data = dict(zone='UTC', hour=17, date='2037-06-02', manual=False, revision=self.revision)
        return dashboard.check_schedule(self.timer.config, wire(dict(data, **changes)))

    def test_local_check_rejects_other_wire_forms(self):
        data = dict(zone='UTC', hour=17, date='2037-06-02', manual=False, revision=self.revision)
        raw = wire(data)
        self.assertEqual(dashboard._check_request(raw), data)
        for invalid in (raw[:-1], raw+raw, b' '+raw, b'\x80'+raw, b' '*1024+raw,
                        b'{"zone":"UTC",'+raw[1:], raw.replace(b'UTC', b'\\u0055TC'),
                        wire(dict(reversed(list(data.items())))), wire(dict(OPEN, revision=self.revision)),
                        wire(dict(data, action='capture')), wire(dict(data, address=LINK['address'])),
                        wire({k:v for k,v in data.items() if k != 'manual'})):
            with self.assertRaises(ValueError):
                dashboard._check_request(invalid)
        for patch_data in (dict(manual=0), dict(manual='false'), dict(hour=True), dict(hour=0),
                           dict(hour=24), dict(hour=17.0), dict(date='2037-02-29'), dict(date='20370602'),
                           dict(zone='../UTC'), dict(zone='A/'+'B'*79), dict(revision='1/2/3/04'),
                           dict(revision='a/b/c/d'), dict(revision='1/2/3'), dict(revision='1/2/3/4/5')):
            with self.assertRaises(ValueError):
                dashboard._check_request(wire(dict(data, **patch_data)))

    def test_local_check_matches_saved_permissions_and_stable_files(self):
        f = self.timer
        self.assertEqual(self.diagnostic(), 'status')
        self.assertEqual(self.diagnostic(revision='1/2/3/4'), 'configuration')
        self.assertEqual(self.diagnostic(manual=True), 'configuration')
        f.write(dict(setup.BLOCK, enableControl=True))
        self.revision = '/'.join(map(str, program_host.revision(f.config.lstat())))
        self.assertEqual(self.diagnostic(), 'configuration')
        self.assertEqual(self.diagnostic(manual=True), 'manual')
        f.write(dict(setup.BLOCK, enableControl=True, _bridge={'disabled': True}))
        self.revision = '/'.join(map(str, program_host.revision(f.config.lstat())))
        self.assertEqual(self.diagnostic(manual=True), 'configuration')
        f.write(setup.BLOCK)
        self.revision = '/'.join(map(str, program_host.revision(f.config.lstat())))
        with patch.object(sys, 'platform', 'darwin'):
            self.assertEqual(self.diagnostic(), 'system')
        with patch.object(sys, 'version_info', (3, 8, 12)):
            self.assertEqual(self.diagnostic(), 'python')
        with patch.object(setup.editor_weekly, 'ordinary_account', side_effect=[True, False]):
            self.assertEqual(self.diagnostic(), 'account')
        with patch.object(program_host, 'installed', side_effect=[{'file': 1}, {'file': 2}]):
            self.assertEqual(self.diagnostic(), 'layout')
        self.manifest.write_bytes(wire(dict(self.package, galconScheduleEditor=0)))
        self.assertEqual(self.diagnostic(), 'layout')
        self.assertFalse(f.book.root.exists() or f.connections or f.saves)

    def test_local_check_time_zone_and_full_save_margin(self):
        from datetime import datetime, timezone
        f = self.timer
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls.fromtimestamp(setup.time.time(), tz)

        with patch.object(program_host, 'calendar', setup.calendar), patch.object(program_host, 'datetime', Clock):
            self.assertEqual(self.diagnostic(zone='Unknown/Place'), 'timezone')
            self.assertEqual(self.diagnostic(date='2037-06-03'), 'clock')
            self.assertEqual(self.diagnostic(), 'status')
            target = datetime(2037, 6, 2, 17, tzinfo=timezone.utc).timestamp()
            for seconds, reason in [(1947, 'status'), (1946, 'too-close'), (1945, 'too-close'), (1801, 'too-close'),
                                    (1799, 'too-close'), (-1, 'too-close')]:
                f.wall = target - seconds - f.tick
                self.assertEqual(self.diagnostic(), reason)
        with patch.object(program_host, 'calendar', side_effect=[setup.date(2037, 6, 2), Halt('offset')]):
            self.assertEqual(self.diagnostic(), 'offset')
        self.assertFalse(f.connections or f.saves)

    def test_local_check_paths_without_locks_or_repair(self):
        root = self.timer.book.root
        with patch.object(os, 'access', return_value=False):
            self.assertEqual(self.diagnostic(), 'folder')
        self.assertFalse(root.exists())
        root.mkdir(mode=0o700)
        self.assertEqual(self.diagnostic(), 'status')
        with patch.object(os, 'access', side_effect=lambda path, mode: path != root.parent):
            self.assertEqual(self.diagnostic(), 'folder')
        root.chmod(0o750)
        self.assertEqual(self.diagnostic(), 'folder')
        root.chmod(0o700)
        path = root/'one.sock'
        path.write_bytes(b'occupied')
        self.assertEqual(self.diagnostic(), 'busy')
        self.assertEqual(path.read_bytes(), b'occupied')
        path.unlink()
        (root/'weekly').write_bytes(b'preserve')
        self.assertEqual(self.diagnostic(), 'folder')
        receipt = root/'receipt'
        receipt.symlink_to(root)
        self.assertEqual(self.diagnostic(), 'folder')
        receipt.unlink()
        receipt.mkdir(mode=0o700)
        receipt.chmod(0o755)
        self.assertEqual(self.diagnostic(), 'folder')
        receipt.chmod(0o700)
        with patch.object(setup.Catalog, 'locked') as lock, patch.object(program_socket, 'serve') as serve:
            self.assertEqual(self.diagnostic(), 'status')
            lock.assert_not_called()
            serve.assert_not_called()
        self.assertEqual((root/'weekly').read_bytes(), b'preserve')
        self.assertFalse(list(receipt.iterdir()) or self.timer.connections or self.timer.saves)

    def test_local_check_isolated_child_no_mutation_or_journal_reads(self):
        root = self.timer.book.root
        receipt = root/'receipt'
        root.mkdir(mode=0o700)
        receipt.mkdir(mode=0o700)
        for path in (receipt/'history', receipt/'checksums', root/'weekly'):
            path.write_bytes(b'unread synthetic material')
        harness = """
from datetime import date
from pathlib import Path
import os, sys, time
root = Path(sys.argv[1])
def offline(event, args):
    if event.startswith(('socket.', 'fcntl.', 'subprocess.', 'os.mkdir', 'os.rename', 'os.remove',
                         'os.link', 'os.chmod', 'os.truncate', 'os.system')):
        raise AssertionError('Unexpected local action')
    if event == 'open' and (args[2] & (os.O_CREAT|os.O_WRONLY|os.O_TRUNC|os.O_RDWR|os.O_APPEND)
                            or '.galcon-program' in str(args[0])):
        raise AssertionError('Unexpected file access')
sys.addaudithook(offline)
sys.path[:0] = [str(root/'schedule'), str(root/'setup'), str(root)]
import editor_weekly, program_host, program_dashboard
sys.platform = 'linux'
editor_weekly.ordinary_account = lambda: True
time.time = lambda: 2127546000
program_host.calendar = lambda *args, **kwargs: date(2037, 6, 2)
sys.exit(program_dashboard.main(sys.argv[2:]))
"""
        args = [sys.executable, '-ISB', '-c', harness, str(self.timer.root), '--check-schedule']
        body = wire(dict(zone='UTC', hour=17, date='2037-06-02', manual=False, revision=self.revision))
        def snapshot():
            return {x: program_host.revision(x.lstat()) for x in [root, *root.rglob('*'), self.timer.config]}
        before = snapshot()
        for tail, payload, expected in [([str(self.timer.config)], body, b'status\n'),
                                        (['config.json'], body, b''), ([], body, b''),
                                        ([str(self.timer.config)], body+body, b''),
                                        ([str(self.timer.config)], wire(OPEN), b'')]:
            result = subprocess.run(args + tail, input=payload, capture_output=True, timeout=5)
            self.assertEqual((result.returncode, result.stdout, result.stderr),
                             (0 if expected else 1, expected, b''))
        self.assertEqual(snapshot(), before)

    def test_all_40_directed_transitions_invert_without_guessing_a_delay(self):
        count = 0
        for before in PRESETS:
            for after in PRESETS:
                try:
                    choice = transition(before, after)
                except Halt:
                    continue
                delayed = any(n.startswith('tomorrow-') for n in (before, after))
                data = dict(choice._asdict(), nextDay=delayed)
                self.assertEqual(dashboard.directed_pair(data), (before, after))
                count += 1
        self.assertEqual(count, 40)
        for change in (dict(nextDay=0), dict(current=15.0), dict(nextDay=True), dict(proposed=15),
                       dict(field='interval', current=3, proposed=4),
                       dict(field='day_mode', current=False, proposed=1),
                       dict(field='one_minute_mode', current=0, proposed=1, nextDay=True),
                       dict(field='one_minute_mode', current=0, proposed=2),
                       dict(field='one_minute_mode', current=False, proposed=1),
                       dict(field='duration', current=1, proposed=15, nextDay=True)):
            with self.assertRaises(Halt):
                dashboard.directed_pair(dict(OPEN, **change))

    def test_same_root_requires_editor_marker_and_all_files(self):
        f = self.timer
        with self.assertRaises(Halt):
            program_host.installed(f.root)
        for change in (dict(private=False), dict(galconScheduleEditor=True), dict(galconScheduleEditor=1.0),
                       dict(galconScheduleEditor='1'), dict(galconScheduleEditor=0), dict(name='other')):
            self.manifest.write_bytes(wire(dict(self.package, **change)))
            with self.assertRaises(Halt):
                self.invoke(BASE)
        self.manifest.write_bytes(b'{"galconScheduleEditor":0,' + wire(self.package)[1:])
        with self.assertRaises(ValueError):
            self.invoke(BASE)
        self.manifest.write_bytes(wire(self.package))
        (f.root/'homebridge-ui/program-child.js').chmod(0o666)
        with self.assertRaises(Halt):
            self.invoke(BASE)
        self.assertFalse(f.connections)
        self.assertFalse(f.book.root.exists())

    def test_check_entire_peer_saved_permissions_and_local_date_before_capture(self):
        f = self.timer
        for change in (dict(address='C3:01:02:03:04:05'), dict(addressType='public'),
                       dict(date='2037-06-01'), dict(action='manual')):
            with self.assertRaises(Halt):
                self.invoke(dict(BASE, **change))
        f.write(dict(setup.BLOCK, enableControl=True))
        with self.assertRaises(Halt):
            self.invoke(BASE)
        self.assertFalse(f.connections)
        self.assertFalse(f.book.root.exists())

    def test_missing_enrollment_never_activates_or_reads(self):
        self.assertEqual(self.invoke(BASE), 'captured')
        self.timer.connections.clear()
        with patch.object(program_socket, 'serve') as listener:
            with self.assertRaisesRegex(Halt, '^selection$'):
                self.invoke(OPEN)
            listener.assert_not_called()
        self.assertFalse(self.timer.connections)

    def change_permission(self, **setting):
        profile = dict(setup.BLOCK)
        del profile['enableScheduleEdits']
        self.timer.write(dict(profile, **setting))
        self.revision = '/'.join(map(str, program_host.revision(self.timer.config.lstat())))

    def test_only_saved_boolean_consent_can_start_an_edit(self):
        self.change_permission()
        self.enroll()
        with patch.object(program_socket, 'serve') as listener:
            for settings in [{}, *(dict(enableScheduleEdits=x) for x in
                                   (False, None, 0, 1, 'true', 'false', [True], {'allowed': True}))]:
                with self.subTest(settings=settings):
                    self.change_permission(**settings)
                    self.assertEqual(self.diagnostic(), 'status')
                    self.assertEqual(self.invoke(dict(LINK, action='catalog')), 'catalog:3:-:-')
                    self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'clear')
                    for edit in (OPEN, dict(OPEN, field='weekly_minutes', proposed=1)):
                        with self.assertRaisesRegex(Halt, '^schedule-edits$'):
                            self.invoke(edit)
                        with self.assertRaisesRegex(Halt, '^arguments$'):
                            self.invoke(dict(edit, enableScheduleEdits=True))
            listener.assert_not_called()
        self.assertFalse(self.timer.connections or self.timer.saves)
        self.assertEqual(self.invoke(dict(BASE, action='check_first')), 'first-match')
        self.assertEqual(len(self.timer.connections), 2)

    def test_revoking_after_a_match_invalidates_approval_before_any_save_connection(self):
        self.enroll()
        def revoke(client, *_, ready, on_closing):
            ready()
            _, key, _ = client.inspect(client.choice)
            self.change_permission(enableScheduleEdits=False)
            return client.commit(key, client.choice)
        with patch.object(program_socket, 'serve', revoke), self.assertRaises(Halt):
            self.invoke(OPEN)
        self.assertEqual(len(self.timer.connections), 1)
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'clear')

    def test_revoking_at_handoff_prevents_write_but_preserves_receipt_recovery(self):
        self.enroll()
        original = program_host.Radio.write_before
        def revoke(link, deadline):
            original(link, deadline)
            self.change_permission()
        with patch.object(program_socket, 'serve', self.review), \
                patch.object(program_host.Radio, 'write_before', revoke), self.assertRaises(Halt):
            self.invoke(OPEN)
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'wait')
        self.assertEqual(self.invoke(dict(LINK, action='catalog')), 'catalog:3:weekly:weekly-14')
        self.timer.pause(520)
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'original')
        self.assertFalse(self.timer.saves)

    def test_revoking_after_dispatch_is_uncertain_and_recovery_cannot_replay(self):
        self.enroll()
        timer, send = self.timer, setup.Packet.send
        def revoke_after_accept(link, data):
            before = len(timer.saves)
            size = send(link, data)
            if len(timer.saves) != before:
                self.change_permission(enableScheduleEdits=False)
            return size
        def visit(client, *_, ready, on_closing):
            ready()
            _, key, _ = client.inspect(client.choice)
            self.assertEqual(client.commit(key, client.choice), 'uncertain')
            self.assertTrue(client.host.sent)
            with self.assertRaisesRegex(Halt, '^approval$'):
                client.commit(key, client.choice)
            return client.result
        # The old visit also fails its closing config check. A fresh visit
        # can still resolve the pending receipt with edits disabled.
        with patch.object(program_socket, 'serve', visit), \
                patch.object(setup.Packet, 'send', revoke_after_accept), self.assertRaisesRegex(Halt, '^binding$'):
            self.invoke(OPEN)
        self.assertEqual((timer.program, len(timer.saves)), (setup.SHORT, 1))
        self.assertEqual(self.invoke(dict(LINK, action='catalog')), 'catalog:3:weekly:weekly-14')
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'wait')
        self.assertEqual(len(timer.connections), 2)
        timer.pause(520)
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'proposed')
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'clear')
        self.assertEqual((len(timer.connections), len(timer.saves)), (4, 1))

    def test_identical_saved_config_replacement_denies_every_action_before_lock(self):
        f = self.timer
        copy = f.config.with_name('replacement')
        shutil.copyfile(f.config, copy)
        copy.chmod(0o600)
        os.replace(copy, f.config)
        with patch.object(setup.Catalog, 'locked') as locked:
            for action in (BASE, OPEN, dict(OPEN, action='recover')):
                with self.assertRaises(Halt):
                    self.invoke(action)
            locked.assert_not_called()
        self.assertFalse(f.book.root.exists())
        self.assertFalse(f.connections)

    def test_dashboard_socket_accepts_only_the_launching_process(self):
        self.enroll()

        def visit(client, *args, ready, on_closing):
            ready()
            parent = os.getppid()
            self.assertEqual(client.socket_pid, parent)
            stream = Mock()
            stream.getsockopt.return_value = struct.pack('=iII', parent, os.geteuid(), os.getegid())
            self.assertEqual(program_socket._peer_uid(stream, client.socket_pid), os.geteuid())
            with patch.object(os, 'getppid', return_value=parent+1), self.assertRaises(ValueError):
                program_socket._peer_uid(stream, client.socket_pid)
            stream.getsockopt.return_value = struct.pack('=iII', parent+1, os.geteuid(), os.getegid())
            with self.assertRaises(ValueError):
                program_socket._peer_uid(stream, None)
            reply = program_socket._visit(stream, program_socket.Panel(client), lambda: None,
                                          program_socket._context(client), client.check_until)
            stream.recv.assert_not_called()
            stream.sendall.assert_called_once_with(b'{"state":"blocked"}\n')
            return reply

        with patch.object(socket, 'SO_PEERCRED', 17, create=True), patch.object(program_socket, 'serve', visit):
            self.assertEqual(self.invoke(OPEN), 'blocked')
        self.assertFalse(self.timer.connections)

    def test_termination_before_listening_prevents_ready(self):
        self.enroll()

        def cancel(client, *args, ready, on_closing):
            self.child.cancel(signal.SIGTERM, None)
            try:
                ready()
            finally:
                on_closing()

        with patch.object(program_socket, 'serve', cancel), patch.object(dashboard, 'emit') as emit:
            with self.assertRaises(Halt):
                self.invoke(OPEN)
            emit.assert_not_called()
        self.assertFalse(self.child.listening)
        self.assertFalse(self.timer.connections)

    def test_late_termination_after_matched_eof_cannot_interrupt_socket_unlink(self):
        self.enroll()
        path = self.timer.book.root / program_socket.NAME
        stream = Mock()

        # Keep the actual private socket path and cleanup. The synthetic
        # stream sends a valid review and closes instead of sending approval.
        class Listener(LocalSocket):
            def accept(self):
                return nullcontext(stream), None

        packet = socket.socket  # The fixture's simulated Bluetooth peer.
        def create(family, *args):
            return (Listener if family == socket.AF_UNIX else packet)(family, *args)

        def receive(_):
            if stream.recv.call_count == 1:
                return wire(dict(program_socket._context(self.child.client), action='review',
                                 field='duration', current=15, proposed=14))
            return b''
        stream.recv.side_effect = receive

        unlink = os.unlink
        def terminate(name, *, dir_fd):
            if name == program_socket.NAME:
                prior = signal.signal(signal.SIGTERM, self.child.cancel)
                try:
                    signal.raise_signal(signal.SIGTERM)
                finally:
                    signal.signal(signal.SIGTERM, prior)
            unlink(name, dir_fd=dir_fd)

        with patch.object(socket, 'socket', create), patch.object(os, 'unlink', terminate), \
                patch.object(program_socket, '_peer_uid', return_value=os.geteuid()), \
                patch.object(select, 'select', return_value=([], [], [])):
            self.assertEqual(self.invoke(OPEN), 'blocked')
        self.assertEqual(stream.recv.call_count, 2)
        self.assertEqual(json.loads(stream.sendall.call_args_list[0].args[0])['state'], 'matched')
        self.assertTrue(self.child.cancelled)
        self.assertFalse(self.child.listening)
        self.assertFalse(path.exists())
        self.assertIsNone(self.child.client.offer)
        self.assertEqual(self.child.client.result, 'stopped')
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'clear')

    def test_termination_unwinds_the_bound_socket_without_a_device_read(self):
        self.enroll()
        sock = self.timer.book.root/'one.sock'
        # Exercise the actual process boundary, including signal delivery.
        # Only an AF_UNIX listener is permitted in this disposable child.
        harness = """
from datetime import date
from pathlib import Path
import socket, sys
def offline(event, args):
    if event == 'socket.__new__' and args[1] != socket.AF_UNIX:
        raise AssertionError('unexpected socket')
    if event in ('socket.connect', 'subprocess.Popen', 'os.system'):
        raise AssertionError('unexpected operation')
sys.addaudithook(offline)
root = Path(sys.argv[1])
sys.path[:0] = [str(root/'schedule'), str(root/'setup'), str(root)]
import editor_weekly, program_host, program_dashboard
sys.platform = 'linux'
editor_weekly.ordinary_account = lambda: True
program_host.calendar = lambda *args, **kwargs: date(2037, 6, 2)
sys.exit(program_dashboard.main([sys.argv[2]]))
"""
        cmd = [sys.executable, '-ISB', '-c', harness, str(self.timer.root), str(self.timer.config)]
        with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            try:
                proc.stdin.write(wire(dict(OPEN, revision=self.revision)))
                proc.stdin.close()
                proc.stdin = None
                self.assertTrue(select.select([proc.stdout], [], [], 5)[0])
                self.assertEqual(proc.stdout.readline(), b'ready\n')
                self.assertTrue(sock.is_socket())
                self.assertEqual(sock.stat().st_mode & 0o777, 0o600)
                proc.terminate()
                out, err = proc.communicate(timeout=5)
                self.assertEqual((proc.returncode, out, err), (0, b'blocked\n', b''))
            finally:
                if proc.poll() is None:
                    proc.kill()
        self.assertFalse(sock.exists())
        self.assertFalse(self.timer.connections)
        self.assertFalse(self.timer.saves)

    def test_launcher_or_install_change_revokes_the_session_before_review(self):
        self.enroll()
        def replace(client, *args, ready, on_closing):
            ready()
            with patch.object(os, 'getppid', return_value=-1), self.assertRaises(Halt):
                client.verified_peer()
            self.manifest.write_bytes(wire(dict(self.package, galconScheduleEditor=0)))
            with self.assertRaises(Halt):
                client.inspect(client.choice)
            return 'blocked'
        with patch.object(program_socket, 'serve', replace):
            self.assertEqual(self.invoke(OPEN), 'blocked')
        self.assertFalse(self.timer.connections)

    def review(self, client, directory, address, kind, *, ready, on_closing):
        self.assertEqual((directory, address, kind), (self.timer.config.parent, LINK['address'], 'random'))
        self.assertFalse(self.timer.connections)
        ready()
        self.assertFalse(self.timer.connections)
        _, key, _ = client.inspect(client.choice)
        return client.commit(key, client.choice)

    def test_one_approved_change_then_two_storage_checks(self):
        self.enroll()
        with patch.object(program_socket, 'serve', self.review):
            self.assertEqual(self.invoke(OPEN), 'stored')
        self.assertEqual(len(self.timer.connections), 4)
        self.assertEqual(len(self.timer.saves), 1)
        self.assertEqual(self.timer.program, setup.SHORT)
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'clear')

    def test_lost_launcher_before_dispatch_cannot_send(self):
        self.enroll()
        original = program_host.Radio.write_before
        def disconnect(link, deadline):
            original(link, deadline)
            self.child.parent = -1
        with patch.object(program_socket, 'serve', self.review), \
                patch.object(program_host.Radio, 'write_before', disconnect):
            self.assertEqual(self.invoke(OPEN), 'uncertain')
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(OPEN), 'pending')

    def test_lost_launcher_after_dispatch_preserves_both_storage_checks(self):
        self.enroll()
        parent = os.getppid()
        with patch.object(program_socket, 'serve', self.review), \
                patch.object(os, 'getppid', side_effect=lambda: -1 if self.timer.saves else parent):
            self.assertEqual(self.invoke(OPEN), 'stored')
        self.assertEqual(len(self.timer.saves), 1)
        self.assertEqual(len(self.timer.connections), 4)
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'clear')

    def test_lost_launcher_and_failed_confirmation_leave_the_original_receipt(self):
        self.enroll()
        parent = os.getppid()
        self.timer.read = lambda i: setup.WEEK if i == 3 else self.timer.program
        with patch.object(program_socket, 'serve', self.review), \
                patch.object(os, 'getppid', side_effect=lambda: -1 if self.timer.saves else parent):
            self.assertEqual(self.invoke(OPEN), 'uncertain')
        self.assertEqual(len(self.timer.connections), 4)
        self.assertEqual(self.invoke(OPEN), 'pending')
        self.timer.pause(520)
        self.assertEqual(self.invoke(dict(OPEN, action='recover')), 'proposed')
        self.assertEqual(len(self.timer.saves), 1)

    def cancel_before_storage(self, body):
        guard = Transfer.guard
        def cancel(tx, until, final_check=None):
            now = guard(tx, until, final_check)
            if tx.last_confirmed == 2:
                self.child.cancel()
            return now
        with patch.object(Transfer, 'guard', cancel), self.assertRaises(Halt):
            self.invoke(body)
        self.assertTrue(self.child.cancelled)

    def cancel_during_storage(self, body, prefix, result):
        write = os.write
        def cancel(fd, data):
            if data.startswith(prefix):
                self.child.cancel()
            return write(fd, data)
        with patch.object(os, 'write', cancel):
            self.assertEqual(self.invoke(body), result)
        self.assertTrue(self.child.cancelled)

    def test_capture_cancellation_checks_before_retain_and_never_tears_a_file(self):
        self.cancel_before_storage(BASE)
        self.assertFalse((self.timer.book.root/'weekly').exists())
        self.cancel_during_storage(BASE, b'GG1\n', 'captured')
        with self.timer.book.locked():
            self.assertEqual(self.timer.book.saved('weekly')[1], setup.WEEK)

    def test_recovery_cancellation_checks_before_settlement_and_never_tears_a_receipt(self):
        self.enroll()
        self.timer.drop = True
        with patch.object(program_socket, 'serve', self.review):
            self.assertEqual(self.invoke(OPEN), 'uncertain')
        self.timer.pause(520)
        recovery = dict(OPEN, action='recover')
        self.cancel_before_storage(recovery)
        self.assertEqual(self.invoke(OPEN), 'pending')
        self.cancel_during_storage(recovery, b'proposed\n', 'proposed')
        self.assertEqual(self.invoke(recovery), 'clear')
        self.assertEqual(len(self.timer.saves), 1)

    def test_drop_blocks_new_visits_and_only_exact_read_only_recovery_settles(self):
        self.enroll()
        self.timer.drop = True
        with patch.object(program_socket, 'serve', self.review):
            self.assertEqual(self.invoke(OPEN), 'uncertain')
        recovery = dict(OPEN, action='recover')
        self.timer.connections.clear()
        self.assertEqual(self.invoke(OPEN), 'pending')
        self.assertEqual(self.invoke(BASE), 'pending')
        self.assertEqual(self.invoke(recovery), 'wait')
        with self.assertRaises(Halt):
            self.invoke(dict(recovery, current=14, proposed=15))
        self.timer.pause(520)
        for change in (dict(date='2037-06-01'), dict(current=14, proposed=15)):
            with self.assertRaises(Halt):
                self.invoke(dict(recovery, **change))
        self.assertFalse(self.timer.connections)
        self.assertEqual(self.invoke(recovery), 'proposed')
        self.assertEqual(len(self.timer.connections), 2)
        self.assertEqual(len(self.timer.saves), 1)

    def test_script_errors_are_redacted(self):
        for flags in ([], ['-ISB']):
            process = subprocess.run([sys.executable, *flags, str(ROOT/'schedule/program_dashboard.py'),
                                      str(self.timer.config.with_name('missing.json'))], input=b'private\n',
                                     capture_output=True, timeout=5)
            self.assertEqual((process.returncode, process.stdout, process.stderr), (1, b'blocked\n', b''))


if __name__ == '__main__':
    unittest.main()
