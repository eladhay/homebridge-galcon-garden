"""Read-only dashboard inventory on synthetic local enrollments and receipts."""
from contextlib import closing, ExitStack
from datetime import date
from io import BytesIO
import os
from pathlib import Path
import resource
import socket
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_schedule_dashboard as fixture
import program_dashboard as dashboard
import program_host
import program_socket
from program_change import record
from program_enrollment import BASE, Catalog, CatalogView, PRESETS, linked, revision, transition
import weekly_change
from weekly_change import Halt, scope
from weekly_journal import Journal, JournalError

QUERY = dict(fixture.LINK, action='catalog')
LAYOUT = (13, 16, 19, 33)
BLOCKED = (Halt, OSError, JournalError)


class CatalogLookup(unittest.TestCase):
    def setUp(self):
        f = self.fixture = fixture.Dashboard()
        self.addCleanup(f.doCleanups)
        f.setUp()
        self.book = f.timer.book
        self.root = self.book.root
        self.receipt = self.root / 'receipt'

    def enroll(self, *keys):
        with self.book.locked(initialize=True):
            for key in keys:
                self.book.retain(key, LAYOUT, record(self.book.hour, *PRESETS[key]))

    def begin(self, before, after, number=1, *, wrong_scope=False):
        attempt = f'{number:048x}'
        field, current, proposed = transition(before, after)
        keys = (before, after)
        host = SimpleNamespace(peer=self.book.peer, device_check=not wrong_scope,
                               day_switch='today-3' in keys or 'today-3-short' in keys,
                               next_day=any(name.startswith('tomorrow-') for name in keys))
        with self.book.locked() as journal:
            pair = tuple(self.book.saved(key)[1] for key in keys)
            proof = tuple(sorted(pair)) if field == 'duration' else pair
            return journal.begin(attempt, scope(host, proof, attempt), current, proposed,
                                 int(self.fixture.timer.wall), field=field)

    def lookup(self, **change):
        # A failed inspection must not have attempted to create or repair anything.
        original = os.open

        def read_only(path, flags, *args, **kwargs):
            self.assertEqual(flags & (os.O_RDWR | os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_TRUNC), 0)
            return original(path, flags, *args, **kwargs)

        with ExitStack() as stack:
            stack.enter_context(patch.object(os, 'open', read_only))
            for target, name in ((os, 'mkdir'), (os, 'fsync'), (os, 'unlink'), (os, 'write'),
                                 (socket, 'socket'),
                                 (program_host.Host, 'channel'), (program_host, 'capture'),
                                 (program_host, 'recover'), (program_socket, 'serve'),
                                 (Journal, 'begin'), (Journal, 'settle')):
                stack.enter_context(patch.object(target, name, side_effect=AssertionError(name)))
            return self.fixture.invoke(dict(QUERY, **change))

    def configure(self, block):
        self.fixture.timer.write(block)
        self.fixture.revision = '/'.join(map(str, revision(self.fixture.timer.config.lstat())))

    def manual(self):
        self.configure(dict(fixture.setup.BLOCK, enableControl=True))

    def view(self, **change):
        with patch.object(program_host.Host, '__init__', side_effect=AssertionError('host')):
            return self.lookup(action='view_catalog', **change)

    def test_manual_snapshot_exact_request_and_explicit_saved_link_only(self):
        args = dict(QUERY, action='view_catalog', revision=self.fixture.revision)
        self.assertEqual(dashboard.request(fixture.wire(args)), args)
        for key in dashboard.BASE_KEYS:
            with self.assertRaises((KeyError, Halt)):
                dashboard.request(fixture.wire({k: v for k, v in args.items() if k != key}))
        with self.assertRaises(Halt):
            self.view()
        manual = dict(fixture.setup.BLOCK, enableControl=True)
        for key in ('enabled', 'enableControl'):
            for value in (None, False, 1, 'true'):
                bad = manual.copy()
                if value is None:
                    bad.pop(key)
                else:
                    bad[key] = value
                self.configure(bad)
                with self.assertRaises(Halt):
                    self.view()
        self.manual()
        for change in (dict(name=BASE), dict(nextDay=False), dict(field='duration'),
                       dict(enableControl=True), dict(profile='other'), dict(date='2037-06-01'),
                       dict(revision='0'), dict(addressType='public'), dict(address='C2:01:02:03:04:00')):
            with self.assertRaises(Halt):
                self.view(**change)
        self.assertEqual(self.view(), 'catalog:0:-:-')
        self.assertFalse(self.root.exists())
        self.root.mkdir(mode=0o700)
        with self.assertRaises(BLOCKED):
            self.view()
        self.assertFalse(self.receipt.exists())

    def test_manual_inventory_cannot_open_host_or_writer_even_under_lock(self):
        self.enroll(BASE, 'weekly-05', 'today-3', 'tomorrow-6')
        self.manual()
        f = self.fixture
        path = f.timer.config
        for constructor in (lambda: linked(path), lambda: Catalog(path, 'UTC', 17)):
            with self.assertRaises(Halt):
                constructor()
        for body in (QUERY, fixture.BASE, fixture.OPEN, dict(fixture.OPEN, action='recover')):
            with self.assertRaises(Halt):
                self.lookup(**body)
        view = CatalogView(path, 'UTC', 17)
        for name in ('locked', 'retain', 'check'):
            self.assertFalse(hasattr(view, name))
        for mode in ({}, dict(initialize=True), dict(recovery=True), dict(read_only=True, initialize=True)):
            with self.assertRaises(Halt), Catalog.locked(view, **mode):
                self.fail('manual writer')
        with view.inventory():
            with self.assertRaises(Halt):
                Catalog.retain(view, 'weekly-14', LAYOUT, fixture.setup.SHORT)
            with self.assertRaises(BlockingIOError):
                self.view()
        with Journal(self.receipt, read_only=True), self.assertRaises(BlockingIOError):
            self.view()
        self.assertEqual(self.view(), 'catalog:1157:-:-')
        self.assertFalse(f.timer.connections or f.timer.saves)

    def test_all_manual_pending_directions_and_delays_redacted_and_unsettled(self):
        self.enroll(*PRESETS)
        count = 0
        for before in PRESETS:
            for after in PRESETS:
                try:
                    transition(before, after)
                except Halt:
                    continue
                count += 1
                pending = self.begin(before, after, count)
                self.manual()
                with self.subTest(before=before, after=after):
                    self.assertEqual(self.view(), 'pending')
                    self.assertIsNone(self.fixture.child.catalog_reply)
                self.configure(fixture.setup.BLOCK)
                self.book = Catalog(self.fixture.timer.config, 'UTC', 17)
                with self.book.locked() as journal:
                    self.assertTrue(journal.verify(pending))
                    journal.settle(pending, 'original')
        self.assertEqual(count, 40)
        self.manual()
        self.assertEqual(self.view(), 'catalog:8191:-:-')

    def test_manual_foreign_receipt_and_partial_enrollment_block(self):
        self.enroll(BASE, 'weekly-14')
        self.begin(BASE, 'weekly-14', wrong_scope=True)
        self.manual()
        with self.assertRaises(Halt):
            self.view()
        (self.receipt / 'history').unlink()
        with self.assertRaises(BLOCKED):
            self.view()
        self.assertFalse((self.receipt / 'history').exists())

    def test_manual_missing_pair_ambiguous_delay_or_damaged_capture_block(self):
        self.enroll(BASE, 'today-3', 'tomorrow-3')
        pending = self.begin(BASE, 'today-3')
        self.manual()
        with patch.object(weekly_change, 'scope', return_value=pending['binding']), self.assertRaises(Halt):
            self.view()
        for key in ('zone', 'hour'):
            with self.assertRaises(Halt):
                self.view(**{key: 'Europe/London' if key == 'zone' else 20})
        other = 'C2:01:02:03:04:06'
        self.configure(dict(fixture.setup.BLOCK, enableControl=True, address=other))
        with self.assertRaises(Halt):
            self.view(address=other)
        self.manual()
        path = self.root / 'today-3'
        path.write_bytes(path.read_bytes()[:-1])
        with self.assertRaises(BLOCKED):
            self.view()
        path.unlink()
        with self.assertRaises(Halt):
            self.view()

    def test_manual_pending_and_clear_recheck_day_account_host_and_snapshots(self):
        self.enroll(BASE, 'weekly-14')
        for pending in (False, True):
            if pending:
                self.configure(fixture.setup.BLOCK)
                self.book = Catalog(self.fixture.timer.config, 'UTC', 17)
                self.begin(BASE, 'weekly-14')
            self.manual()
            with patch.object(program_host, 'calendar', side_effect=[date(2037, 6, 2), date(2037, 6, 3)]) as clock:
                with self.assertRaises(Halt):
                    self.view()
                self.assertTrue(all(call.kwargs == {'recovery': True} for call in clock.call_args_list))
            with patch.object(fixture.setup.editor_weekly, 'ordinary_account', side_effect=[True, False]):
                with self.assertRaises(Halt):
                    self.view()
            installed = program_host.installed
            for path in (self.root / BASE, self.fixture.manifest, self.fixture.timer.config):
                def race(*args, **kwargs):
                    if check.call_count == 2:
                        replacement = self.root.parent / 'new'
                        replacement.write_bytes(path.read_bytes())
                        replacement.chmod(0o600)
                        replacement.replace(path)
                    return installed(*args, **kwargs)
                with patch.object(program_host, 'installed', side_effect=race) as check:
                    with self.assertRaises(Halt):
                        self.view()
                    self.assertEqual(check.call_count, 2)

    def test_only_exact_schema_valid_link_and_stable_recovery_day(self):
        args = dict(QUERY, revision=self.fixture.revision)
        self.assertEqual(dashboard.request(fixture.wire(args)), args)
        for key in dashboard.BASE_KEYS:
            with self.assertRaises((KeyError, Halt)):
                dashboard.request(fixture.wire({k: v for k, v in args.items() if k != key}))
        for change in (dict(name=BASE), dict(nextDay=False), dict(field='duration'),
                       dict(date='2037-06-01'), dict(revision='0'), dict(addressType='public'),
                       dict(address='C2:01:02:03:04:00')):
            with self.assertRaises(Halt):
                self.lookup(**change)
        with patch.object(program_host, 'calendar', side_effect=[date(2037, 6, 2), date(2037, 6, 3)]) as clock:
            with self.assertRaises(Halt):
                self.lookup()
            self.assertTrue(all(call.kwargs == {'recovery': True} for call in clock.call_args_list))
        self.fixture.timer.write(dict(fixture.setup.BLOCK, enableControl=True))
        with self.assertRaises(Halt):
            self.lookup()
        self.assertFalse(self.root.exists())

    def test_absent_and_sparse_catalog_use_fixed_order_without_creation(self):
        self.assertEqual(self.lookup(), 'catalog:0:-:-')
        self.assertFalse(self.root.exists())
        self.enroll(BASE)
        self.assertEqual(self.lookup(), 'catalog:1:-:-')
        self.enroll('tomorrow-6', 'today-3', 'weekly-05')
        self.assertEqual(self.lookup(), 'catalog:1157:-:-')
        self.assertFalse(self.fixture.timer.connections)

    def test_child_single_line_and_no_private_values_on_failed_inspection(self):
        f = self.fixture
        self.enroll(BASE, 'tomorrow-3')
        self.begin('tomorrow-3', BASE)
        for code, expected in ((0, b'catalog:257:tomorrow-3:weekly\n'), (1, b'blocked\n')):
            stdin = SimpleNamespace(buffer=BytesIO(fixture.wire(dict(QUERY, revision=f.revision))))
            flags = SimpleNamespace(isolated=1, no_site=1)
            with patch.object(sys, 'stdout', f.stdout), patch.object(sys, 'stdin', stdin), \
                    patch.object(sys, 'path', sys.path[:]), patch.object(sys, 'flags', flags), \
                    patch.object(sys, 'dont_write_bytecode', True), patch.object(os, 'umask'), \
                    patch.object(resource, 'setrlimit'), patch.object(dashboard.signal, 'signal'):
                self.assertEqual(dashboard.main([str(f.timer.config)]), code)
            self.assertEqual(f.output.read1(1024), expected)
            (self.receipt / 'checksums').write_bytes(b'damaged')
        self.assertFalse(f.timer.connections)

    def test_earlier_catalog_and_receipt_keep_their_indices_when_extended(self):
        prior = (BASE, 'weekly-14', 'weekly-05', 'weekly-sun-mon-tue', 'weekly-sun-wed-thu',
                 'weekly-mon-wed-fri', 'weekly-mon-sat', 'today-3', 'tomorrow-3',
                 'tomorrow-4', 'tomorrow-6')
        self.assertEqual(tuple(PRESETS)[:11], prior)
        self.enroll(*prior)
        self.assertEqual(self.lookup(), 'catalog:2047:-:-')
        receipt = self.begin(BASE, 'weekly-14')
        self.assertEqual(self.lookup(), 'catalog:2047:weekly:weekly-14')
        with self.book.locked() as journal:
            journal.settle(receipt, 'original')
        saved = {key: (self.root / key).read_bytes() for key in prior}
        self.enroll('weekly-1', 'today-3-short')
        self.assertEqual(self.lookup(), 'catalog:8191:-:-')
        self.assertEqual(saved, {key: (self.root / key).read_bytes() for key in prior})
        self.assertFalse(self.fixture.timer.connections or self.fixture.timer.saves)

    def test_all_40_directed_receipts_remain_open_including_both_delays(self):
        self.enroll(*PRESETS)
        count = 0
        for before in PRESETS:
            for after in PRESETS:
                try:
                    transition(before, after)
                except Halt:
                    continue
                count += 1
                pending = self.begin(before, after, count)
                with self.subTest(before=before, after=after):
                    self.assertEqual(self.lookup(), f'catalog:8191:{before}:{after}')
                with self.book.locked() as journal:
                    self.assertTrue(journal.verify(pending))
                    journal.settle(pending, 'original')
        self.assertEqual(count, 40)
        self.assertEqual(self.lookup(), 'catalog:8191:-:-')
        self.assertFalse(self.fixture.timer.connections)
        self.assertFalse(self.fixture.timer.saves)

    def test_missing_and_ambiguous_actual_pair_never_guess_a_direction(self):
        self.enroll(BASE, 'today-3', 'tomorrow-3')
        pending = self.begin(BASE, 'today-3')
        with patch.object(weekly_change, 'scope', return_value=pending['binding']), self.assertRaises(Halt):
            self.lookup()
        (self.root / 'today-3').unlink()
        with self.assertRaises(Halt):
            self.lookup()
        with self.book.locked() as journal:
            self.assertTrue(journal.verify(pending))

    def test_foreign_scope_and_tools_are_blocked_under_inspection(self):
        self.enroll(BASE, 'weekly-14')
        pending = self.begin('weekly-14', BASE, wrong_scope=True)
        with self.assertRaises(Halt):
            self.lookup()
        with self.book.locked(read_only=True) as journal:
            with self.assertRaises(JournalError):
                journal.settle(pending, 'proposed')
            self.assertTrue(journal.verify(pending))
        self.assertFalse((self.receipt / 'settling').exists())

    def test_missing_files_and_stale_or_unrecognized_entries_do_not_get_repaired(self):
        self.root.symlink_to(self.root.parent / 'missing')
        with self.assertRaises(BLOCKED):
            self.lookup()
        self.root.unlink()
        self.root.mkdir(mode=0o700)
        with self.assertRaises(BLOCKED):
            self.lookup()
        self.assertFalse(self.receipt.exists())
        self.enroll(BASE)
        for path in (self.receipt / 'settling', self.root / 'extra', self.root / 'one.sock'):
            path.touch(mode=0o600)
            with self.assertRaises(BLOCKED):
                self.lookup()
            self.assertTrue(path.exists())
            path.unlink()
        (self.receipt / 'history').unlink()
        with self.assertRaises(BLOCKED):
            self.lookup()
        self.assertFalse((self.receipt / 'history').exists())

    def test_private_stale_socket_is_left_in_place_for_receipt_recovery_only(self):
        self.enroll(BASE, 'weekly-14')
        pending = self.begin(BASE, 'weekly-14')
        path = self.root / 'one.sock'
        with closing(socket.SocketType(socket.AF_UNIX, socket.SOCK_STREAM)) as stream:
            stream.bind(str(path))
        path.chmod(0o600)
        self.assertEqual(self.lookup(), 'catalog:3:weekly:weekly-14')
        self.assertTrue(path.is_socket())
        path.chmod(0o660)
        with self.assertRaises(Halt):
            self.lookup()
        path.chmod(0o600)
        with self.book.locked(recovery=True) as journal:
            journal.settle(pending, 'original')
        with self.assertRaises(Halt):
            self.lookup()

    def test_locks_exclude_another_catalog_or_receipt_user(self):
        self.enroll(BASE)
        with self.book.locked(), self.assertRaises(BlockingIOError):
            self.lookup()
        with Journal(self.receipt), self.assertRaises(BlockingIOError):
            self.lookup()
        with Journal(self.receipt, read_only=True) as journal, self.assertRaises(JournalError):
            journal.begin('a'*48, 'b'*64, 14, 15, 1)
        self.assertEqual(self.lookup(), 'catalog:1:-:-')

    def test_unrelated_capture_needs_its_seal_layout_and_baseline(self):
        self.enroll(BASE, 'weekly-14', 'tomorrow-4')
        self.begin(BASE, 'weekly-14')
        path = self.root / 'tomorrow-4'
        original = path.read_bytes()
        with self.book.locked(read_only=True):
            wrong = self.book.sealed(path.name, (1, 2, 3, 4), fixture.setup.FOUR)
        self.assertEqual(wrong[:4], original[:4])
        path.write_bytes(wrong)
        with self.assertRaisesRegex(Halt, '^layout$'):
            self.lookup()
        path.write_bytes(original[:-1])
        with self.assertRaises(Halt):
            self.lookup()
        path.write_bytes(original)
        (self.root / BASE).unlink()
        with self.assertRaises(Halt):
            self.lookup()

    def test_replaced_capture_or_config_during_inventory_blocks_the_result(self):
        self.enroll(BASE)
        for path in (self.root / BASE, self.fixture.timer.config):
            with self.assertRaises(Halt), self.book.inventory():
                replacement = self.root.parent / 'new'
                replacement.write_bytes(path.read_bytes())
                replacement.chmod(0o600)
                replacement.replace(path)


if __name__ == '__main__':
    unittest.main()
