"""Reopen the same installed profile between synthetic schedule operations."""
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_schedule_catalog as catalog
import test_schedule_dashboard as ui
from test_schedule_first import ONE_CYCLE, ONE_WEEK, reverse
import test_schedule_first as first
import test_schedule_setup as fake


class ReopenedProgram(unittest.TestCase):
    def setUp(self):
        case = first.FirstProgram()
        self.addCleanup(case.doCleanups)
        case.setUp()
        self.panel, self.api, self.timer, self.root = case.panel, case.api, case.timer, case.root
        self.capture, self.change, self.first = case.capture, case.change, case.first

    def save_edit_permission(self, enabled):
        # Model UI X replacing the config and reopening the editor. A request
        # from the previous window must never inherit a new permission.
        old = self.panel.revision
        block = dict(fake.BLOCK, enableScheduleEdits=enabled, enableControl=False)
        config = self.timer.config
        replacement = config.with_suffix('.next')
        replacement.write_bytes(ui.wire(dict(platforms=[block])))
        replacement.chmod(0o600)
        os.replace(replacement, config)
        self.panel.revision = '/'.join(map(str, catalog.revision(config.lstat())))
        self.assertNotEqual(self.panel.revision, old)
        self.assertEqual(self.panel.diagnostic(), 'status')
        return old

    def open_week(self):
        request = dict(ui.OPEN, field='weekly_minutes', proposed=1)
        self.save_edit_permission(False)
        self.capture('weekly', fake.WEEK)
        self.timer.connections.clear()
        with self.assertRaisesRegex(fake.Halt, '^schedule-edits$'):
            self.panel.invoke(request)
        old = self.save_edit_permission(True)
        with self.assertRaisesRegex(fake.Halt, '^binding$'):
            self.panel.invoke(dict(request, revision=old))
        self.assertEqual(self.api.lookup(), 'catalog:1:-:-')
        self.assertFalse(self.timer.connections or self.timer.saves)
        return request

    def confirm_return(self, request, frames):
        saves = [b'\x12\r\0' + frame for frame in frames]
        self.assertEqual(self.timer.saves, saves)
        self.timer.connections.clear()
        old = self.save_edit_permission(False)
        with self.assertRaisesRegex(fake.Halt, '^binding$'):
            self.panel.invoke(dict(request, revision=old))
        with self.assertRaisesRegex(fake.Halt, '^schedule-edits$'):
            self.panel.invoke(request)
        self.assertFalse(self.timer.connections)
        self.assertEqual(self.first(), 'first-match')
        self.assertEqual([link.writes() for link in self.timer.connections], [[fake.REQ], [fake.REQ]])
        self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
        self.assertEqual(self.timer.program, fake.WEEK)
        self.assertEqual(self.timer.saves, saves)

    def test_weekly_round_trip_with_permission_saved_between_visits(self):
        duration = self.open_week()
        original = (self.root/'weekly').read_bytes()
        self.change(duration, ONE_WEEK)
        self.assertEqual(self.first(), 'weekly-short')
        self.change(reverse(duration), fake.WEEK)
        self.confirm_return(duration, (ONE_WEEK, fake.WEEK))
        self.assertEqual((self.root/'weekly').read_bytes(), original)

    def test_single_profile_keeps_the_first_week_across_start_cycle_and_delay_changes(self):
        duration = self.open_week()
        original = (self.root/'weekly').read_bytes()
        self.change(duration, ONE_WEEK)
        # Remember what the duration change actually produced. No substitution
        # of a fixture for the simulated program between operations.
        self.assertEqual(self.panel.invoke(dict(ui.BASE, name='weekly-1')), 'captured')
        self.assertEqual(self.api.lookup(), 'catalog:2049:-:-')
        short = (self.root/'weekly-1').read_bytes()
        shift = dict(ui.OPEN, field='weekly_start_1', current=0, proposed=5)
        cycle = dict(ui.OPEN, field='short_cycle', current=0, proposed=1)
        delay = dict(ui.OPEN, field='short_delay', current=0, proposed=1, nextDay=True)
        later = ONE_WEEK[:10] + b'\x05' + ONE_WEEK[11:]
        tomorrow = ONE_CYCLE[:11] + b'\x01' + ONE_CYCLE[12:]
        steps = ((shift, later), (reverse(shift), ONE_WEEK), (cycle, ONE_CYCLE),
                 (delay, tomorrow), (reverse(delay), ONE_CYCLE),
                 (reverse(cycle), ONE_WEEK), (reverse(duration), fake.WEEK))
        for request, expected in steps:
            with self.subTest(field=request['field'], proposed=request['proposed']):
                self.change(request, expected)
                self.assertEqual(self.api.lookup(), 'catalog:2049:-:-')
                self.assertEqual((self.root/'weekly').read_bytes(), original)
                self.assertEqual((self.root/'weekly-1').read_bytes(), short)
        self.confirm_return(duration, [ONE_WEEK] + [frame for _, frame in steps])

    def test_interrupted_return_checks_the_requested_side_with_editing_off_and_never_replays(self):
        # Two possible results of the same interrupted return. Even the
        # earlier plan in this transaction differs from the first capture.
        duration = self.open_week()
        original = (self.root/'weekly').read_bytes()
        self.change(duration, ONE_WEEK)
        back = reverse(duration)
        self.change(back, fake.WEEK, lost=True)
        self.save_edit_permission(False)
        self.timer.connections.clear()
        pending = dict(back, action='recover')
        self.assertEqual(self.first(), 'pending')
        self.assertEqual(self.panel.invoke(pending), 'wait')
        self.assertFalse(self.timer.connections)
        self.timer.pause(520)
        with self.assertRaises(catalog.BLOCKED):
            self.panel.invoke(dict(duration, action='recover'))
        self.assertFalse(self.timer.connections)
        self.assertEqual(self.panel.invoke(pending), 'proposed')
        self.assertEqual([link.writes() for link in self.timer.connections], [[fake.REQ], [fake.REQ]])
        self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
        self.assertEqual((self.root/'weekly').read_bytes(), original)
        self.confirm_return(duration, (ONE_WEEK, fake.WEEK))

    def test_interrupted_return_still_short_is_the_before_side_not_the_first_capture(self):
        duration = self.open_week()
        self.change(duration, ONE_WEEK)
        back = reverse(duration)
        self.change(back, fake.WEEK, lost=True)
        # The test timer received the request but still reports the short
        # plan. Verify the readings, not delivery of the request.
        self.timer.program = ONE_WEEK
        self.save_edit_permission(False)
        self.timer.connections.clear()
        self.timer.pause(520)
        pending = dict(back, action='recover')
        self.assertEqual(self.panel.invoke(pending), 'original')
        self.assertEqual([link.writes() for link in self.timer.connections], [[fake.REQ], [fake.REQ]])
        self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
        self.timer.connections.clear()
        self.assertEqual(self.panel.invoke(pending), 'clear')
        with self.assertRaisesRegex(fake.Halt, '^schedule-edits$'):
            self.panel.invoke(back)
        self.assertFalse(self.timer.connections)
        self.assertEqual(self.first(), 'weekly-short')
        self.assertEqual(self.timer.program, ONE_WEEK)
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + x for x in (ONE_WEEK, fake.WEEK)])
        # Only a separately authorized new review may now finish the return.
        self.save_edit_permission(True)
        self.change(back, fake.WEEK)
        self.confirm_return(duration, (ONE_WEEK, fake.WEEK, fake.WEEK))

    def test_interrupted_return_with_conflicting_reads_keeps_the_receipt(self):
        duration = self.open_week()
        self.change(duration, ONE_WEEK)
        back = reverse(duration)
        self.change(back, fake.WEEK, lost=True)
        self.save_edit_permission(False)
        self.timer.pause(520)
        self.timer.connections.clear()
        pending = dict(back, action='recover')
        before = self.api.lookup()
        with patch.object(self.timer, 'read', side_effect=lambda i: fake.WEEK if i == 0 else ONE_WEEK):
            with self.assertRaisesRegex(fake.Halt, '^record-mismatch$'):
                self.panel.invoke(pending)
        # The second connection fails on its first program read, before
        # a status request. Neither connection can repeat the save.
        self.assertEqual([link.writes() for link in self.timer.connections], [[fake.REQ], []])
        reads = [p for p in self.timer.connections[1].sent if p[0] == 10]
        self.assertEqual(reads, [b'\n\r\0'])
        self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
        self.assertEqual(self.api.lookup(), before)
        self.assertEqual(self.first(), 'pending')
        self.timer.connections.clear()
        self.assertEqual(self.panel.invoke(pending), 'proposed')
        self.assertEqual([link.writes() for link in self.timer.connections], [[fake.REQ], [fake.REQ]])
        self.confirm_return(duration, (ONE_WEEK, fake.WEEK))

    def test_lost_duration_reply_reconciles_read_only_then_needs_a_new_grant_to_restore(self):
        duration = self.open_week()
        self.change(duration, ONE_WEEK, lost=True)
        self.save_edit_permission(False)
        self.timer.connections.clear()
        pending = dict(duration, action='recover')
        self.assertEqual(self.first(), 'pending')
        self.assertEqual(self.panel.invoke(pending), 'wait')
        self.assertFalse(self.timer.connections)
        self.timer.pause(520)
        self.assertEqual(self.panel.invoke(pending), 'proposed')
        self.assertEqual([link.writes() for link in self.timer.connections], [[fake.REQ], [fake.REQ]])
        self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
        self.timer.connections.clear()
        with self.assertRaisesRegex(fake.Halt, '^schedule-edits$'):
            self.panel.invoke(reverse(duration))
        self.assertFalse(self.timer.connections)
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + ONE_WEEK])
        self.save_edit_permission(True)
        self.change(reverse(duration), fake.WEEK)
        self.confirm_return(duration, (ONE_WEEK, fake.WEEK))


if __name__ == '__main__':
    unittest.main()
