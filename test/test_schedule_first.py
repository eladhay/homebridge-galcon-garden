"""First observed program, fake radio only. Exercise enrollment through real request handlers."""
from contextlib import ExitStack
from io import BytesIO
import os
from pathlib import Path
import resource
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_schedule_catalog as catalog
import test_schedule_dashboard as ui
import test_schedule_setup as fake
import program_socket

# Independent fixtures, including the retained fourth start in the Cyclic capture.
ONE_WEEK = bytes([0, 1, 127, 255, 0, 255, 0, 255, 0, 17] + [0]*10)
ONE_CYCLE = bytes([0, 1, 0, 255, 0, 255, 0, 255, 0, 17, 0, 0, 3, 0, 17] + [0]*5)
SHORT_SWITCH = dict(ui.LINK, action='open', field='one_minute_mode', current=0, proposed=1, nextDay=False)
DAYS = 'weekly-mon-wed-fri'
MWF = fake.WEEK[:2] + bytes([42]) + fake.WEEK[3:]
TO_WEEK = dict(ui.LINK, action='open', field='weekdays', current=42, proposed=127, nextDay=False)
TO_THREE = dict(ui.LINK, action='open', field='interval', current=4, proposed=3, nextDay=True)


def reverse(body):
    return dict(body, current=body['proposed'], proposed=body['current'])


class FirstProgram(unittest.TestCase):
    def setUp(self):
        self.api = catalog.CatalogLookup()
        self.addCleanup(self.api.doCleanups)
        self.api.setUp()
        self.panel = self.api.fixture
        self.timer = self.panel.timer
        self.root = self.api.root
        # Never fall through to the actual review listener.
        self.listener = patch.object(program_socket, 'serve', side_effect=AssertionError('unexpected offer'))
        self.listener.start()
        self.addCleanup(self.listener.stop)

    def capture(self, name, raw):
        f = self.timer
        f.program = raw
        f.connections.clear()
        before = list(f.saves)
        self.assertEqual(self.panel.invoke(dict(ui.BASE, name=name)), 'captured')
        self.assertEqual([link.writes() for link in f.connections], [[fake.REQ], [fake.REQ]])
        self.assertTrue(all(link.fileno() == -1 for link in f.connections))
        self.assertEqual(f.saves, before)
        self.assertEqual(f.program, raw)

    def first(self, **changes):
        body = dict(dict(ui.BASE, action='check_first'), **changes)
        original = os.open

        def read_only(path, flags, *args, **kw):
            self.assertFalse(flags & (os.O_RDWR | os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_TRUNC))
            return original(path, flags, *args, **kw)

        with ExitStack() as stack:
            stack.enter_context(patch.object(os, 'open', read_only))
            for target, method in ((fake.Catalog, 'retain'), (catalog.Journal, 'begin'),
                                   (catalog.Journal, 'settle'), (fake.program_host, 'capture'),
                                   (fake.program_host, 'recover'), (fake.program_host, 'LocalSession'),
                                   (os, 'mkdir'), (os, 'fsync'), (os, 'unlink'), (os, 'write')):
                stack.enter_context(patch.object(target, method, side_effect=AssertionError(method)))
            return self.panel.invoke(body)

    def test_check_first_two_independent_complete_reads_with_no_writes(self):
        self.api.enroll('weekly', 'weekly-14')
        def stamps():
            return {p: catalog.revision(p.lstat()) for p in (self.root, *self.root.rglob('*'))}
        before = stamps()
        for raw, expected in ((fake.WEEK, 'first-match'), (ONE_WEEK, 'weekly-short'),
                              (fake.SHORT, 'different'), (ONE_CYCLE, 'different'),
                              (ONE_WEEK[:-1] + b'\x01', 'different')):
            self.timer.program = raw
            self.timer.connections.clear()
            self.assertEqual(self.first(), expected)
            self.assertEqual(len(self.timer.connections), 2)
            for link in self.timer.connections:
                self.assertEqual(link.fileno(), -1)
                self.assertEqual(link.writes(), [fake.REQ])
                self.assertEqual([p for p in link.sent if p[0] in (10, 18)],
                                 [b'\n\r\0'] * 2 + [fake.REQ, b'\n\x10\0'] +
                                 [b'\n\r\0'] * 2 + [b'\n\x10\0'])
            self.assertEqual(stamps(), before)
            self.assertIsNone(self.panel.child.client)
            self.assertFalse(self.timer.saves)

    def test_check_first_requires_the_original_seal_even_when_weekly_exists(self):
        self.api.enroll('today-3-short', 'weekly', 'weekly-1')
        with self.assertRaises(fake.Halt):
            self.first()
        self.assertFalse(self.timer.connections)
        for raw, expected in ((ONE_WEEK, 'different'), (ONE_CYCLE, 'first-match')):
            self.timer.program = raw
            self.assertEqual(self.first(name='today-3-short'), expected)
        self.assertFalse(self.timer.saves)

    def test_check_first_reports_only_the_closed_label(self):
        self.api.enroll('weekly', 'weekly-14')
        f = self.panel
        request = dict(ui.BASE, action='check_first', revision=f.revision)
        for raw, expected in ((fake.WEEK, b'first-match\n'), (ONE_WEEK, b'weekly-short\n'),
                              (ONE_CYCLE, b'different\n'), (ONE_WEEK[:-1], b'blocked\n'),
                              (None, b'pending\n')):
            if raw is None:
                self.api.begin('weekly', 'weekly-14')
            self.timer.connections.clear()
            self.timer.program = raw
            stdin = SimpleNamespace(buffer=BytesIO(ui.wire(request)))
            with patch.object(sys, 'stdout', f.stdout), patch.object(sys, 'stdin', stdin), \
                    patch.object(sys, 'path', sys.path[:]), patch.object(os, 'umask'), \
                    patch.object(sys, 'flags', SimpleNamespace(isolated=1, no_site=1)), \
                    patch.object(sys, 'dont_write_bytecode', True), patch.object(resource, 'setrlimit'), \
                    patch.object(ui.dashboard.signal, 'signal'):
                code = ui.dashboard.main([str(self.timer.config)])
            self.assertEqual(code, int(expected == b'blocked\n'))
            self.assertEqual(f.output.read1(1024), expected)
            self.assertEqual(len(self.timer.connections), 0 if raw is None else 1 if len(raw) < 20 else 2)
            self.assertFalse(self.timer.saves)

    def test_check_first_no_enrollment_repair_permission_or_pending_recovery(self):
        with self.assertRaises(catalog.BLOCKED):
            self.first()
        self.assertFalse(self.root.exists())
        self.api.enroll('weekly', 'weekly-14')
        for changes in (dict(name='weekly-14'), dict(addressType='public'), dict(date='2037-06-03'),
                        dict(revision='0/0/0/0'), dict(name=1), dict(field='duration'),
                        dict(nextDay=False), dict(draft='ignored'), dict(hour=18)):
            with self.assertRaises(catalog.BLOCKED):
                self.first(**changes)
        self.api.begin('weekly', 'weekly-14')
        self.assertEqual(self.first(), 'pending')
        self.api.manual()
        with self.assertRaises(catalog.BLOCKED):
            self.first()
        self.api.configure(fake.BLOCK)
        (self.root / 'weekly').write_bytes(b'incomplete')
        with self.assertRaises(catalog.BLOCKED):
            self.first()
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_check_first_refuses_incomplete_inconsistent_or_nonidle_samples(self):
        self.api.enroll('weekly')
        for at in (1, 4, 5, 8):
            for kind in ('short', 'different', 'pause', 'active', 'cancel'):
                self.timer.connections.clear()
                self.timer.status = fake.IDLE
                def read(index):
                    count = sum(p.sent.count(b'\n\r\0') for p in self.timer.connections)
                    if count == at:
                        if kind == 'short':
                            return fake.WEEK[:-1]
                        if kind == 'different':
                            return fake.SHORT
                        if kind == 'cancel':
                            self.panel.child.cancel()
                        else:
                            self.timer.status = fake.MANUAL if kind == 'active' else fake.IDLE[:-1] + b'\x01'
                    return fake.WEEK
                with self.subTest(at=at, kind=kind), patch.object(self.timer, 'read', read):
                    with self.assertRaises(catalog.BLOCKED):
                        self.first()
                    self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
                    self.assertFalse(self.timer.saves)

    def test_check_first_refuses_other_layout_and_late_metadata_changes(self):
        self.api.enroll('weekly')
        with patch.object(fake.transport, 'profile_handles', return_value=(12, 16, 19, 33)):
            with self.assertRaisesRegex(fake.Halt, '^layout$'):
                self.first()
        for path in (self.root/'weekly', self.panel.manifest, self.api.receipt/'history', self.timer.config):
            self.timer.connections.clear()
            def read(index):
                if index == 1 and self.timer.connections[-1].sent.count(b'\n\r\0') == 4:
                    os.utime(path, ns=(10**9, 10**9))
                return fake.WEEK
            with self.subTest(path=path.name), patch.object(self.timer, 'read', read):
                with self.assertRaises(catalog.BLOCKED):
                    self.first()
                self.assertEqual(len(self.timer.connections), 2)
                self.assertFalse(self.timer.saves)

    def change(self, body, expected, lost=False):
        f = self.timer
        f.connections.clear()
        before = len(f.saves)
        with patch.object(program_socket, 'serve', self.panel.review), patch.object(f, 'drop', lost):
            self.assertEqual(self.panel.invoke(body), 'uncertain' if lost else 'stored')
        self.assertEqual(len(f.saves), before + 1)
        self.assertEqual(f.program, expected)
        if not lost:
            self.assertEqual(len(f.connections), 4)
        self.assertTrue(all(link.fileno() == -1 for link in f.connections))

    def test_short_switch_requires_both_observations_and_rejects_a_near_match(self):
        self.capture('weekly-1', ONE_WEEK)
        self.assertEqual(self.api.lookup(), 'catalog2:11:2048:-:-')
        self.timer.connections.clear()
        with self.assertRaises(catalog.BLOCKED):
            self.panel.invoke(SHORT_SWITCH)
        self.assertFalse(self.timer.connections)
        for incorrect in (fake.TODAY, ONE_CYCLE[:11] + bytes([1]) + ONE_CYCLE[12:],
                          ONE_CYCLE[:14] + bytes([20]) + ONE_CYCLE[15:],
                          ONE_CYCLE[:9] + bytes([20]) + ONE_CYCLE[10:]):
            self.timer.program = incorrect
            self.timer.connections.clear()
            with self.assertRaises(catalog.BLOCKED):
                self.panel.invoke(dict(ui.BASE, name='today-3-short'))
            self.assertFalse((self.root / 'today-3-short').exists())
        self.assertEqual(self.api.lookup(), 'catalog2:11:2048:-:-')
        self.assertFalse(self.timer.saves)

    def test_short_cyclic_first_interruption_no_replay_and_complete_restoration(self):
        self.capture('today-3-short', ONE_CYCLE)
        self.assertEqual(self.api.lookup(), 'catalog2:12:4096:-:-')
        self.capture('weekly-1', ONE_WEEK)
        self.assertEqual(self.api.lookup(), 'catalog2:12:6144:-:-')
        self.timer.program = ONE_CYCLE
        self.change(reverse(SHORT_SWITCH), ONE_WEEK, lost=True)
        pending = 'catalog2:12:6144:today-3-short:weekly-1'
        self.assertEqual(self.api.lookup(), pending)
        verify = dict(reverse(SHORT_SWITCH), action='recover')
        self.timer.connections.clear()
        self.assertEqual(self.panel.invoke(verify), 'wait')
        self.assertEqual(self.panel.invoke(SHORT_SWITCH), 'pending')
        self.assertEqual(self.panel.invoke(ui.BASE), 'pending')
        self.timer.pause(520)
        for incorrect in (reverse(verify), dict(verify, nextDay=True), dict(verify, field='day_mode')):
            with self.assertRaises(catalog.BLOCKED):
                self.panel.invoke(incorrect)
        self.assertFalse(self.timer.connections)
        self.panel.cancel_before_storage(verify)
        self.assertEqual(self.api.lookup(), pending)
        self.timer.connections.clear()
        self.assertEqual(self.panel.invoke(verify), 'proposed')
        self.assertEqual([link.writes() for link in self.timer.connections], [[fake.REQ], [fake.REQ]])
        self.assertEqual(len(self.timer.saves), 1)
        self.change(SHORT_SWITCH, ONE_CYCLE)
        self.assertEqual(self.api.lookup(), 'catalog2:12:6144:-:-')

    def test_short_mode_through_the_installed_review_panel(self):
        def review(client, *args, ready, on_closing):
            ready()
            page = program_socket.Panel(client)
            state = page.call('/state', {})
            self.assertTrue(state['daySwitch'] and state['deviceCheck'])
            self.assertNotIn('nextDay', state)
            fields = client.choice._asdict()
            check = page.call('/read', dict(fields, confirm='check-program'))
            self.assertEqual(check['state'], 'matched')
            approve = dict(fields, challenge=check['challenge'], confirm='save-program')
            return page.call('/save', approve)['state']

        self.capture('today-3-short', ONE_CYCLE)
        self.capture('weekly-1', ONE_WEEK)
        with patch.object(self.panel, 'review', review):
            self.change(SHORT_SWITCH, ONE_CYCLE)
            self.change(reverse(SHORT_SWITCH), ONE_WEEK)

    def test_short_plans_as_later_captures_preserve_an_existing_week(self):
        self.capture('weekly', fake.WEEK)
        self.capture('weekly-14', fake.SHORT)
        self.capture('weekly-1', ONE_WEEK)
        self.capture('today-3-short', ONE_CYCLE)
        self.timer.program = fake.WEEK
        self.assertEqual(self.api.lookup(), 'catalog:6147:-:-')
        duration = dict(ui.LINK, action='open', field='duration', current=15, proposed=1, nextDay=False)
        self.change(duration, ONE_WEEK)
        self.change(SHORT_SWITCH, ONE_CYCLE)
        self.change(reverse(SHORT_SWITCH), ONE_WEEK)
        self.change(reverse(duration), fake.WEEK)
        self.assertEqual(len(self.timer.saves), 4)
        self.assertEqual(self.api.lookup(), 'catalog:6147:-:-')

    def test_weekdays_first_remains_first_after_base_and_roundtrip(self):
        self.capture(DAYS, MWF)
        self.assertEqual(self.api.lookup(), 'catalog2:5:32:-:-')
        self.capture('weekly', fake.WEEK)
        self.assertEqual(self.api.lookup(), 'catalog2:5:33:-:-')
        self.timer.program = MWF
        self.change(TO_WEEK, fake.WEEK)
        self.change(reverse(TO_WEEK), MWF)
        self.assertEqual(self.api.lookup(), 'catalog2:5:33:-:-')
        self.api.manual()
        self.assertEqual(self.api.view(), 'catalog2:5:33:-:-')
        with self.assertRaises(catalog.BLOCKED):
            self.panel.invoke(TO_WEEK)
        self.assertEqual(len(self.timer.saves), 2)

    def test_delayed_first_lost_reply_interrupted_verification_and_return(self):
        self.capture('tomorrow-4', fake.FOUR)
        self.assertEqual(self.api.lookup(), 'catalog2:9:512:-:-')
        self.capture('tomorrow-3', fake.CYCLE)
        self.assertEqual(self.api.lookup(), 'catalog2:9:768:-:-')
        f = self.timer
        f.program = fake.FOUR
        self.change(TO_THREE, fake.CYCLE, lost=True)
        pending = 'catalog2:9:768:tomorrow-4:tomorrow-3'
        self.assertEqual(self.api.lookup(), pending)
        f.connections.clear()
        verify = dict(TO_THREE, action='recover')
        self.assertEqual(self.panel.invoke(verify), 'wait')
        self.assertEqual(self.panel.invoke(ui.BASE), 'pending')
        self.assertEqual(self.panel.invoke(reverse(TO_THREE)), 'pending')
        self.api.manual()
        self.assertEqual(self.api.view(), 'pending')
        self.api.configure(fake.BLOCK)
        f.pause(520)
        for wrong in (reverse(verify), dict(verify, nextDay=False)):
            with self.assertRaises(catalog.BLOCKED):
                self.panel.invoke(wrong)
        self.assertFalse(f.connections)
        self.panel.cancel_before_storage(verify)
        self.assertEqual(self.api.lookup(), pending)
        f.connections.clear()
        self.assertEqual(self.panel.invoke(verify), 'proposed')
        self.assertEqual(len(f.connections), 2)
        self.assertEqual(len(f.saves), 1)
        self.assertEqual(self.api.lookup(), 'catalog2:9:768:-:-')
        self.change(reverse(TO_THREE), fake.FOUR)

    def test_disagreement_cannot_establish_an_anchor(self):
        f = self.timer
        f.program = MWF
        with patch.object(f, 'read', side_effect=lambda link: MWF if link == 0 else fake.WEEK), self.assertRaises(catalog.BLOCKED):
            self.panel.invoke(dict(ui.BASE, name=DAYS))
        self.assertEqual(len(f.connections), 2)
        self.assertFalse((self.root / DAYS).exists())
        self.capture(DAYS, MWF)
        self.assertEqual(self.api.lookup(), 'catalog2:5:32:-:-')

    def snapshot(self):
        return {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}

    def assert_damaged(self):
        before = self.snapshot()
        self.timer.connections.clear()
        with self.assertRaises(catalog.BLOCKED):
            self.api.lookup()
        with self.assertRaises(catalog.BLOCKED):
            self.panel.invoke(TO_WEEK)
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(self.timer.connections)

    def test_damaged_or_missing_anchor_cannot_fall_back_to_weekly(self):
        self.capture(DAYS, MWF)
        self.capture('weekly', fake.WEEK)
        first = self.root / DAYS
        first.write_bytes(first.read_bytes()[:-1])
        self.assert_damaged()
        first.unlink()
        self.assert_damaged()
        self.assertFalse(self.timer.saves)

    def test_no_mixing_legacy_and_new_records_for_the_same_saved_link(self):
        self.capture('weekly', fake.WEEK)
        self.capture(DAYS, MWF)
        self.assertEqual(self.api.lookup(), 'catalog:33:-:-')
        old = self.root.with_name('legacy')
        self.root.rename(old)
        self.capture(DAYS, MWF)
        self.capture('weekly', fake.WEEK)
        self.assertEqual(self.api.lookup(), 'catalog2:5:33:-:-')
        # Neither the record name, timer, layout nor observed program differs.
        # Cross-copying an otherwise valid observation must still be rejected.
        path = self.root / 'weekly'
        current = path.read_bytes()
        path.write_bytes((old / 'weekly').read_bytes())
        self.assert_damaged()
        self.root.rename(self.root.with_name('new'))
        old.rename(self.root)
        path.write_bytes(current)
        self.assert_damaged()

    def test_settled_history_without_any_records_is_not_a_new_catalog(self):
        self.capture('weekly', fake.WEEK)
        self.capture(DAYS, MWF)
        self.change(TO_WEEK, fake.WEEK)
        (self.root / DAYS).unlink()
        (self.root / 'weekly').unlink()
        before = self.snapshot()
        f = self.timer
        f.connections.clear()
        for name, raw in [('weekly', fake.WEEK), (DAYS, MWF), ('tomorrow-4', fake.FOUR)]:
            with self.subTest(name=name):
                f.program = raw
                with self.assertRaises(catalog.BLOCKED):
                    self.panel.invoke(dict(ui.BASE, name=name))
                self.assertEqual(self.snapshot(), before)
        self.assertEqual(len(f.saves), 1)
        self.assertFalse(f.connections)


class PairMatrix(unittest.TestCase):
    def test_every_directed_pair_with_only_its_two_simulated_captures(self):
        # Start with the displayed plan, never an extra calibration program.
        # Each fresh catalog has exactly two programs. An inverse review must
        # remain available even if the first program sorts last in the menu.
        directions, starts = set(), set()
        for before in ui.PRESETS:
            for after in ui.PRESETS:
                try:
                    choice = ui.transition(before, after)
                except ui.Halt:
                    continue
                with self.subTest(before=before, after=after):
                    flow = FirstProgram()
                    try:
                        flow.setUp()
                        order = tuple(ui.PRESETS)
                        index = order.index(before)
                        tag = f'catalog2:{index}' if index else 'catalog'
                        mask = 0
                        frames = {}
                        for name in (before, after):
                            frame = catalog.record(ui.LINK['hour'], *ui.PRESETS[name])
                            frames[name] = frame
                            flow.capture(name, frame)
                            mask |= 1 << order.index(name)
                            self.assertEqual(flow.api.lookup(), f'{tag}:{mask}:-:-')
                        self.assertEqual({p.name for p in flow.root.iterdir()},
                                         {'receipt', before, after})
                        flow.timer.program = frames[before]
                        delayed = any(k.startswith('tomorrow-') for k in (before, after))
                        action = dict(ui.LINK, action='open', nextDay=delayed, **choice._asdict())
                        flow.change(action, frames[after])
                        flow.change(reverse(action), frames[before])
                        self.assertEqual(flow.api.lookup(), f'{tag}:{mask}:-:-')
                        self.assertEqual(len(flow.timer.saves), 2)
                        directions.add((before, after))
                        starts.add(before)
                    finally:
                        self.assertTrue(flow.doCleanups())
        self.assertEqual(starts, set(ui.PRESETS))
        self.assertEqual(len(starts), 13)
        self.assertEqual(len(directions), 40)


if __name__ == '__main__':
    unittest.main()
