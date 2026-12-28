"""Sealed one-minute references. Synthetic dashboard, calendar and timer only."""
from datetime import date
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_schedule_minutes import (QUERY, TODAY, NEXT, WEEK, TemplateFixture, dashboard,
                                   day_edit, fixture, frame, minutes, setup)
from program_enrollment import ORDER, PRESETS, revision, shape, transition
import program_host
import program_socket
from weekly_change import Halt


SHORT_WEEK = 'weekly-1'
SHORT_TODAY = 'today-3-short'
SHORT_NEXT = 'tomorrow-3-short'
DAY = date.fromisoformat(QUERY['date'])
ROWS = ((WEEK, 'weekly', SHORT_WEEK, setup.WEEK, 'wm'),
        (TODAY, 'today-3', SHORT_TODAY, setup.TODAY, 'ct'),
        (NEXT, 'tomorrow-3', SHORT_NEXT, setup.CYCLE, 'cn'))


class ShortReferences(TemplateFixture):
    def access(self, manual):
        self.timer.write(dict(setup.BLOCK, enableControl=manual))
        self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))

    def test_status_inventory_cannot_append_a_capture_even_without_a_receipt(self):
        self.anchor()
        book = self.timer.book
        with book.inventory() as (keys, pending):
            self.assertEqual((keys, pending), (('weekly',), None))
            layout, _ = book.saved('weekly')
            with self.assertRaisesRegex(Halt, 'mode'):
                book.retain(SHORT_NEXT, layout, frame(True, 1, 3))
            self.assertFalse((self.root/SHORT_NEXT).exists())
        self.assertEqual(self.invoke(QUERY), 'catalog:1:-:-')
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_delay_one_capture_only_preserves_the_existing_directions_and_mask(self):
        self.assertEqual(ORDER, (*PRESETS, SHORT_NEXT))
        self.assertEqual(ORDER.index(SHORT_NEXT), 13)
        for name in ORDER:
            for pair in ((name, SHORT_NEXT), (SHORT_NEXT, name)):
                with self.assertRaises(Halt):
                    transition(*pair)
        known = frame(True, 1, 3)
        shape(17, SHORT_NEXT, known)
        for i in range(20):
            changed = bytearray(known)
            changed[i] ^= 1
            with self.subTest(index=i), self.assertRaises(Halt):
                shape(17, SHORT_NEXT, bytes(changed))
        for wrong in (known[:-1], known+b'\0', bytearray(known), setup.CYCLE, frame(True, 1, 4)):
            with self.assertRaises(Halt):
                shape(17, SHORT_NEXT, wrong)
        self.timer.program = known
        capture = dict(fixture.BASE, name=SHORT_NEXT)
        with patch.object(self.timer, 'read', lambda i: known if not i else setup.CYCLE):
            with self.assertRaises(Halt):
                self.invoke(capture)
        self.assertFalse((self.root/SHORT_NEXT).exists())
        self.timer.connections.clear()
        self.assertEqual(self.invoke(capture), 'captured')
        self.assertEqual([c.writes() for c in self.timer.connections], [[setup.REQ], [setup.REQ]])
        self.assertEqual((self.root/SHORT_NEXT).read_bytes()[:4], b'GG2\x0d')
        self.assertEqual(self.invoke(QUERY), 'catalog2:13:8192:-:-')
        self.access(True)
        self.assertEqual(self.invoke(dict(QUERY, action='view_catalog')), 'catalog2:13:8192:-:-')
        with self.assertRaises(Halt):
            self.invoke(capture)
        self.assertFalse(self.timer.saves)

    def test_compose_in_either_order_from_only_the_short_reference(self):
        for delayed, name, initial, target, duration in (
                (False, SHORT_WEEK, 127, 42, WEEK), (True, SHORT_NEXT, 3, 6, NEXT)):
            self.anchor(name, frame(delayed, 1, initial))
            enrolled = (self.root/name).read_bytes()
            kind = 'cycle' if delayed else 'weekly'
            steps = [
                (dict(duration, current=1, proposed=17), 17, initial),
                (day_edit(kind+'_plan', delayed, initial*100+17, target*100+17), 17, target),
                (day_edit(kind+'_plan', delayed, target*100+17, target*100+1), 1, target),
                (day_edit(kind+'_days_1', delayed, target, initial), 1, initial),
            ]
            # The same path in reverse starts with a repeat change instead.
            reverse = []
            previous = (1, initial)
            for row, mins, repeat in steps:
                undo = dict(row, current=row['proposed'], proposed=row['current'])
                reverse.insert(0, (undo, *previous))
                previous = (mins, repeat)
            full = [(dict(duration, current=1, proposed=15), 15, initial),
                    (day_edit(kind+'_days', delayed, initial, target), 15, target),
                    (day_edit(kind+'_days', delayed, target, initial), 15, initial),
                    (dict(duration, current=15, proposed=1), 1, initial)]
            for row, mins, repeat in steps + reverse + full:
                with self.subTest(field=row['field'], before=row['current'], after=row['proposed']):
                    before = self.timer.program
                    self.timer.connections.clear()
                    self.timer.saves.clear()
                    self.assertEqual(self.change(row), 'stored')
                    saved = frame(delayed, mins, repeat)
                    self.assertEqual(self.timer.program, saved)
                    self.assertEqual(sum(a != b for a, b in zip(before, saved)), 1)
                    self.assertEqual(self.timer.saves, [b'\x12\r\0'+saved])
                    self.assertEqual(len(self.timer.connections), 4)
                    self.assertTrue(all(c.fileno() == -1 for c in self.timer.connections))
                    self.assertEqual((self.root/name).read_bytes(), enrolled)
                    self.assertFalse((self.root/('tomorrow-3' if delayed else 'weekly')).exists())

    def test_short_reference_must_match_delay_and_entire_observed_program(self):
        self.anchor(SHORT_TODAY, minutes(setup.TODAY, 1))
        with patch.object(program_socket, 'serve') as listener:
            for other in (NEXT, WEEK, day_edit('cycle_days_1', True, 3, 6)):
                with self.assertRaises(Halt):
                    self.invoke(other)
            listener.assert_not_called()
        self.assertFalse(self.timer.connections)
        change = dict(TODAY, current=1, proposed=17)
        for raw in (frame(True, 1, 3), setup.TODAY, minutes(setup.TODAY, 1)[:-1]+b'\x01'):
            self.timer.program = raw
            self.assertEqual(self.change(change), 'blocked')
        self.assertFalse(self.timer.saves)

    def test_short_receipt_recovery_for_both_days_and_weekly(self):
        for _, _, name, raw, _ in ROWS:
            self.anchor(name, minutes(raw, 1))
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:14336:-:-')
        for base, _, name, raw, label in ROWS:
            row = dict(base, current=1, proposed=17)
            recovery = dict(row, action='recover')
            self.timer.program = minutes(raw, 1)
            self.timer.saves.clear()
            self.timer.drop = True
            self.assertEqual(self.change(row), 'uncertain')
            self.timer.connections.clear()
            expected = f'catalog2:11:14336:{label}-1:{label}-17'
            self.assertEqual(self.invoke(QUERY), expected)
            self.assertEqual(self.invoke(recovery), 'wait')
            self.assertEqual(self.invoke(fixture.BASE), 'pending')
            self.assertEqual(self.invoke(row), 'pending')
            self.access(True)
            self.assertEqual(self.invoke(dict(QUERY, action='view_catalog')), 'pending')
            with self.assertRaises(Halt):
                self.invoke(recovery)
            self.access(False)
            self.timer.pause(86400)
            tomorrow = '2037-06-03'
            with patch.object(program_host, 'calendar', return_value=date.fromisoformat(tomorrow)):
                self.assertEqual(self.invoke(dict(QUERY, date=tomorrow)), expected)
                later = dict(recovery, date=tomorrow)
                if name == SHORT_WEEK:
                    self.assertEqual(self.invoke(later), 'proposed')
                else:
                    with self.assertRaisesRegex(Halt, 'day'):
                        self.invoke(later)
                    self.assertFalse(self.timer.connections)
            self.timer.pause(520 - 86400)
            if name != SHORT_WEEK:
                with self.assertRaises(Halt):
                    self.invoke(dict(recovery, nextDay=not row['nextDay']))
                self.assertFalse(self.timer.connections)
                self.assertEqual(self.invoke(recovery), 'proposed')
            self.assertEqual(len(self.timer.connections), 2)
            self.assertEqual(self.timer.saves, [b'\x12\r\0'+minutes(raw, 17)])
            self.assertEqual(self.invoke(QUERY), 'catalog2:11:14336:-:-')

    def test_primary_wins_and_a_changed_anchor_cannot_settle_a_pending_edit(self):
        short = frame(True, 1, 3)
        self.anchor(SHORT_NEXT, short)
        change = day_edit('cycle_days_1', True, 3, 6)
        edit = dashboard.directed_pair(change)
        with self.timer.book.inventory():
            _, short_proof = edit.proof(self.timer.book, DAY)
        self.assertTrue(short_proof.context.endswith((self.root/SHORT_NEXT).read_bytes()))
        self.anchor('tomorrow-3', setup.CYCLE)
        primary = self.root/'tomorrow-3'
        trusted = primary.read_bytes()
        with self.timer.book.inventory():
            _, full_proof = edit.proof(self.timer.book, DAY)
        self.assertTrue(full_proof.context.endswith(trusted))
        self.assertEqual(full_proof.frames, short_proof.frames)
        self.assertNotEqual(full_proof.context, short_proof.context)
        self.timer.drop = True
        recovery = dict(change, action='recover')
        for use_primary in (True, False):
            if not use_primary:
                primary.unlink()
            self.timer.program = short
            self.timer.saves.clear()
            self.assertEqual(self.change(change), 'uncertain')
            self.timer.pause(520)
            self.timer.connections.clear()
            expected = 'catalog2:13:'+('8448' if use_primary else '8192')+':cs-3:cs-6'
            self.assertEqual(self.invoke(QUERY), expected)
            # Both files have valid seals. Adding or losing a primary must not
            # change which receipt this direction describes, even in manual view.
            if use_primary:
                primary.unlink()
            else:
                primary.write_bytes(trusted)
                primary.chmod(0o600)
            for action in (QUERY, recovery):
                with self.assertRaises(Halt):
                    self.invoke(action)
            self.access(True)
            with self.assertRaises(Halt):
                self.invoke(dict(QUERY, action='view_catalog'))
            self.access(False)
            primary.write_bytes(trusted[:-1]+bytes([trusted[-1]^1]))
            primary.chmod(0o600)
            for action in (QUERY, recovery):
                with self.assertRaises(Halt):
                    self.invoke(action)
            self.assertFalse(self.timer.connections)
            if use_primary:
                primary.write_bytes(trusted)
            else:
                primary.unlink()
            self.assertEqual(self.invoke(QUERY), expected)
            self.assertEqual(self.invoke(recovery), 'proposed')
            self.assertEqual(len(self.timer.connections), 2)
            self.assertEqual(len(self.timer.saves), 1)


if __name__ == '__main__':
    unittest.main()
