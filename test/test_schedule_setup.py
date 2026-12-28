"""Test the installed scheduler with fictional time, identity and ATT packets."""
from contextlib import ExitStack, closing
from datetime import date, datetime, timezone
import json
import os
from pathlib import Path
import shutil
import socket
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / x) for x in ('schedule', 'setup', 'test', 'diagnostics', '')]
from test_transport import Link, IDLE, MANUAL, REQ
import program_host
from program_host import Host, LocalSession, capture, calendar, recover
from program_enrollment import Catalog, CatalogView, PRESETS, PLUGIN, transition, linked
from program_change import Selection
from weekly_change import Halt
from program_socket import _context
import editor_weekly
import transport
import weekly

BLOCK = dict(platform='GalconGarden', name='Garden', enabled=True, enableControl=False,
             address='C2:01:02:03:04:05', addressType='random', enableScheduleEdits=True)
WEEK = bytes([0, 15, 127, 255, 0, 255, 0, 255, 0, 17] + [0]*10)
SHORT = WEEK[:1] + bytes([14]) + WEEK[2:]
CYCLE = bytes([0, 15, 0, 255, 0, 255, 0, 255, 0, 17, 0, 1, 3, 0, 17] + [0]*5)
TODAY = CYCLE[:11] + b'\0' + CYCLE[12:]
FOUR = CYCLE[:12] + b'\4' + CYCLE[13:]
PEER = bytes([5, 4, 3, 2, 1, 194, 2])


class Packet(Link):
    def __init__(self, owner):
        super().__init__()
        self.owner = owner
        self.fd = 10
        self.index = len(owner.connections)
        owner.connections.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.fd = -1

    def fileno(self):
        return self.fd

    def send(self, data):
        if data[:3] == b'\x12\r\0':
            assert self.fd >= 0 and not self.blocking and len(data) == 23
            self.owner.program = data[3:]
            self.owner.saves.append(data)
        elif data == b'\n\r\0':
            pass
        else:
            assert data[0] != 18 or data == REQ
            return super().send(data)
        self.sent.append(data)
        return len(data)

    def recv(self, count):
        if self.sent[-1] == b'\n\r\0':
            return b'\x0b' + self.owner.read(self.index)
        if self.sent[-1][:3] == b'\x12\r\0':
            if self.owner.drop:
                raise TimeoutError()
            return b'\x13'
        if self.sent[-1] == b'\n\x10\0':
            return b'\x0b' + self.owner.status
        return super().recv(count)


class Setup(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        # Keep the Unix socket name within the platform limit.
        root = Path(stack.enter_context(tempfile.TemporaryDirectory(dir='/tmp'))).resolve()
        self.root = root / 'node_modules' / PLUGIN
        stack.enter_context(patch.object(program_host, '__file__', str(self.root / 'schedule/program_host.py')))
        for name in program_host.SHARED_FILES + program_host.DASHBOARD_FILES:
            target = self.root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
            target.chmod(0o600)
        self.config = root / 'config.json'
        self.write(BLOCK)
        self.status, self.program, self.drop = IDLE, WEEK, False
        self.connections, self.saves = [], []
        self.tick, self.wall, self.shift = 1234., datetime(2037, 6, 2, 9, tzinfo=timezone.utc).timestamp(), 0
        def connect(link, peer, guard):
            self.assertEqual(peer, PEER)
            guard()
        for target, key, fake in [
                (time, 'monotonic', lambda: self.tick),
                (time, 'time', lambda: self.wall + self.tick + self.shift),
                (time, 'sleep', self.pause),
                (socket, 'socket', lambda *_: Packet(self)),
                (socket, 'AF_BLUETOOTH', 31),
                # The stored-program opener and schedule host import the
                # connector differently. Neither may reach the real adapter.
                (weekly, '__file__', str(self.root / 'setup/weekly.py')),
                (transport, '__file__', str(self.root / 'transport.py')),
                (weekly, 'connect_once', connect),
                (transport, 'connect_once', connect),
                (editor_weekly, 'ordinary_account', lambda: True)]:
            stack.enter_context(patch.object(target, key, fake, create=True))
        stack.enter_context(patch('program_host.calendar', return_value=date(2037, 6, 2)))
        self.book = Catalog(self.config, 'UTC', 17)

    def host(self, book, *, recovery=False):
        return Host(book, self.root, dashboard_guard=lambda: None, recovery=recovery)

    def write(self, block):
        self.config.write_text(json.dumps(dict(platforms=[block])))
        self.config.chmod(0o600)

    def pause(self, seconds):
        self.tick += seconds

    def read(self, index):
        return self.program

    def take(self, name, program):
        self.program = program
        with self.book.locked(initialize=name == 'weekly') as journal:
            host = self.host(self.book)
            self.assertEqual(capture(host, name, journal), 'captured')
            self.assertIsNone(journal.pending())
            self.assertEqual(self.book.saved(name), ((13, 16, 19, 33), program))

    def enroll(self, name='weekly-14', program=SHORT):
        self.take('weekly', WEEK)
        self.take(name, program)
        self.program = WEEK
        self.assertFalse(self.saves)
        self.assertEqual(len(self.connections), 4)

    def session(self, journal, before='weekly', after='weekly-14'):
        host = self.host(self.book)
        host.select(before, after)
        return LocalSession(host, journal)

    def test_config_ambiguity_and_privileges(self):
        for change in [dict(enableControl=True), dict(enabled=False), dict(_bridge=dict(disabled=True)),
                       dict(duration=305), dict(maximumDuration=True), dict(duration=360),
                       dict(name='🌳'*25), dict(name=' ' * 48 + 'x'), dict(address='00:00:00:00:00:00'),
                       dict(address='01:02:03:04:05:06'), dict(accessory='test'), dict(other=float('nan'))]:
            self.write({**BLOCK, **change})
            with self.assertRaises(Halt):
                linked(self.config)
        self.write(BLOCK)
        self.config.write_text(self.config.read_text().replace('"name":', '"name":"x","name":'))
        with self.assertRaises(ValueError):
            linked(self.config)
        self.assertFalse(self.connections)

    def test_legacy_status_link_cannot_create_a_worker_review_even_without_dashboard(self):
        legacy = dict(BLOCK)
        del legacy['enableScheduleEdits']
        self.write(legacy)
        self.book = Catalog(self.config, 'UTC', 17)
        self.enroll()
        self.connections.clear()
        with self.book.locked() as journal:
            with self.assertRaisesRegex(Halt, '^schedule-edits$'):
                self.session(journal)
            self.assertIsNone(journal.pending())
        self.assertFalse(self.connections or self.saves)

    def test_reject_plugin_map_even_if_null_on_both_link_types(self):
        for manual, constructor in ((False, Catalog), (True, CatalogView)):
            block = dict(BLOCK, enableControl=manual)
            self.write(block)
            self.assertEqual(constructor(self.config, 'UTC', 17).peer, PEER)
            for value in (None, False, '', {}, {'plugin_name': PLUGIN}):
                with self.subTest(manual=manual, kind=type(value).__name__):
                    self.write(dict(block, plugin_map=value))
                    with self.assertRaises(Halt):
                        constructor(self.config, 'UTC', 17)
        self.assertFalse(self.book.root.exists())
        self.assertFalse(self.connections or self.saves)

    def test_one_direction_only_and_two_fresh_confirmations(self):
        for name, raw in [('weekly-14', SHORT), ('today-3', TODAY), ('tomorrow-3', CYCLE),
                          ('tomorrow-4', FOUR)]:
            self.take('weekly', WEEK)
            self.take(name, raw)
            source, original = ('tomorrow-3', CYCLE) if name == 'tomorrow-4' else ('weekly', WEEK)
            self.program = original
            for before, after, target in [(source, name, raw), (name, source, original)]:
                with self.book.locked() as journal:
                    session = self.session(journal, before, after)
                    self.assertEqual(_context(session)['installation'].count('|'), 2)
                    choice = session.choice
                    with self.assertRaises(Halt):
                        session.inspect(Selection(choice.field, choice.proposed, choice.current))
                    links, writes = len(self.connections), len(self.saves)
                    _, key, _ = session.inspect(choice)
                    self.assertEqual(session.commit(key, choice), 'stored')
                    self.assertEqual(self.program, target)
                    self.assertEqual(len(self.connections), links + 4)
                    self.assertEqual(len(self.saves), writes + 1)
                    self.assertIsNone(journal.pending())
                    with self.assertRaises(Halt):
                        session.commit(key, choice)

    def test_allowed_pairs_have_symmetric_directions(self):
        allowed = []
        for a in PRESETS:
            for b in PRESETS:
                try:
                    field, left, right = transition(a, b)
                    self.assertEqual(transition(b, a), Selection(field, right, left))
                    allowed.append((a, b))
                except Halt:
                    continue
        self.assertNotIn(('weekly', 'tomorrow-4'), allowed)
        self.assertNotIn(('today-3', 'tomorrow-3'), allowed)
        self.assertNotIn(('weekly-14', 'weekly-05'), allowed)
        self.assertEqual(len(allowed), 40)
        self.assertEqual(tuple(PRESETS)[11:], ('weekly-1', 'today-3-short'))
        short = {(a, b) for a, b in allowed if {a, b} & {'weekly-1', 'today-3-short'}}
        self.assertEqual(short, {
            ('weekly', 'weekly-1'), ('weekly-1', 'weekly'),
            ('weekly-14', 'weekly-1'), ('weekly-1', 'weekly-14'),
            ('weekly-1', 'today-3-short'), ('today-3-short', 'weekly-1')
        })
        for key, value in [('weekly', 15), ('weekly-14', 14)]:
            self.assertEqual(transition(key, 'weekly-1'), Selection('duration', value, 1))
        self.assertEqual(transition('weekly-1', 'today-3-short'), Selection('one_minute_mode', 0, 1))

    def test_unsupported_frame_or_disagreeing_links_never_enroll(self):
        for op in (lambda i: WEEK[:-1]+b'\1', lambda i: SHORT if i % 2 else WEEK):
            self.connections.clear()
            self.read = op
            with self.assertRaises(Halt):
                self.take('weekly', WEEK)
            self.assertFalse((self.book.root/'weekly').exists())
        self.read = lambda i: WEEK
        self.status = MANUAL
        with self.assertRaises(Halt):
            self.take('weekly', WEEK)
        self.assertFalse((self.book.root/'weekly').exists())
        self.assertFalse(self.saves)

    def test_same_suffix_is_not_a_binding_and_context_cannot_drift(self):
        self.enroll()
        for zone, hour in [('UTC', 20), ('Europe/London', 17)]:
            book = Catalog(self.config, zone, hour)
            with self.assertRaises(Halt), book.locked():
                self.fail('An invalid catalog must be rejected before use.')
        self.write(dict(BLOCK, address='C3:01:02:03:04:05'))
        book = Catalog(self.config, 'UTC', 17)
        with self.assertRaises(Halt), book.locked():
            self.fail('An invalid catalog must be rejected before use.')
        self.assertFalse(self.saves)

    def test_swapped_or_partial_capture_denies_open(self):
        self.enroll()
        path = self.book.root / 'weekly-14'
        raw = path.read_bytes()
        for damaged in [raw[:-1], (self.book.root / 'weekly').read_bytes(), raw+b'\x00']:
            path.write_bytes(damaged)
            with self.assertRaises(Halt), self.book.locked():
                self.fail('A damaged capture must prevent the entire review.')
        self.assertFalse(self.saves)

    def test_config_and_package_replacement_revoke_an_offer(self):
        self.enroll()
        for path in [self.root/'transport.py', self.config]:
            book = Catalog(self.config, 'UTC', 17)
            with self.assertRaises(Halt):
                with book.locked() as journal:
                    host = self.host(book)
                    host.select('weekly', 'weekly-14')
                    session = LocalSession(host, journal)
                    _, key, _ = session.inspect(session.choice)
                    new = path.with_suffix('.new')
                    shutil.copyfile(path, new)
                    os.replace(new, path)
                    session.commit(key, session.choice)
        self.assertFalse(self.saves)

    def test_slow_worker_probe_and_suspended_clock_cannot_send(self):
        self.enroll()
        for wall_only in (False, True):
            with self.book.locked() as journal:
                session = self.session(journal)
                _, key, _ = session.inspect(session.choice)
                original = weekly.check_reader
                def slow(reader, worker):
                    original(reader, worker)
                    if not self.connections[-1].blocking:
                        if wall_only:
                            self.shift += 6
                        else:
                            self.pause(6)
                with patch.object(weekly, 'check_reader', slow):
                    self.assertEqual(session.commit(key, session.choice), 'uncertain')
                self.assertFalse(self.saves)
                self.assertIsNotNone(journal.pending())
                self.pause(520)
                host = self.host(self.book, recovery=True)
                host.select('weekly', 'weekly-14')
                self.assertEqual(recover(host, journal), 'original')

    def test_uncertain_save_recovery_is_read_only_after_crash(self):
        self.enroll()
        with self.book.locked() as journal:
            session = self.session(journal)
            _, key, _ = session.inspect(session.choice)
            self.drop = True
            self.assertEqual(session.commit(key, session.choice), 'uncertain')
            self.assertIsNotNone(journal.pending())
        self.assertEqual(len(self.saves), 1)
        # Even a stale owned socket must block a new write, but not recovery.
        with closing(socket.SocketType(socket.AF_UNIX, socket.SOCK_STREAM)) as stream:
            stream.bind(str(self.book.root/'one.sock'))
        node = self.book.root/'one.sock'
        node.chmod(0o600)
        with self.assertRaises(Halt), self.book.locked():
            self.fail('writer acquired the lock')
        with self.book.locked(recovery=True) as journal:
            host = self.host(self.book, recovery=True)
            host.select('weekly', 'weekly-14')
            with self.assertRaises(Halt):
                recover(host, journal)
            with self.assertRaises(Halt):
                LocalSession(host, journal)
        self.pause(520)
        with self.book.locked(recovery=True) as journal:
            host = self.host(self.book, recovery=True)
            host.select('weekly', 'weekly-14')
            self.assertEqual(recover(host, journal), 'proposed')
            self.assertIsNone(journal.pending())
        self.assertTrue(node.exists())
        self.assertEqual(len(self.saves), 1)

    def test_clock_near_start_allows_recovery_only(self):
        with patch('program_host.datetime') as fake:
            fake.now.return_value = datetime(2037, 1, 1, 16, 42, tzinfo=timezone.utc)
            with self.assertRaises(Halt):
                calendar('UTC', 17)
            self.assertEqual(calendar('UTC', 17, recovery=True), date(2037, 1, 1))


if __name__ == '__main__':
    unittest.main()
