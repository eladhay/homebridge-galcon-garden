"""One-minute Weekly start changes with a synthetic timer and a real on-disk journal."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_schedule_minutes import QUERY, TemplateFixture, fixture, minutes, program_socket, setup
from program_change import record
from weekly_change import Halt

WEEK = minutes(setup.WEEK, 1)
FIVE = WEEK[:10] + bytes([5]) + WEEK[11:]
LATER = dict(fixture.OPEN, field='weekly_start_1', current=0, proposed=5, nextDay=False)
EARLIER = dict(LATER, current=5, proposed=0)


class Start(TemplateFixture):
    def test_preserve_every_other_byte_and_round_trip_in_four_connections_per_change(self):
        self.anchor('weekly-1', WEEK)
        original = (self.root / 'weekly-1').read_bytes()
        self.assertEqual([i for i,(x,y) in enumerate(zip(WEEK,FIVE)) if x != y], [10])
        for choice, expected in ((LATER, FIVE), (EARLIER, WEEK)):
            self.timer.connections.clear()
            self.assertEqual(self.change(choice), 'stored')
            self.assertEqual(self.timer.program, expected)
            self.assertEqual(len(self.timer.connections), 4)
            self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
            self.assertEqual((self.root / 'weekly-1').read_bytes(), original)
            self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + p for p in (FIVE, WEEK)])

    def test_refuse_longer_reference_without_short_capture(self):
        self.anchor()
        self.anchor('weekly-05', record(17, 'minute', 5))
        self.timer.program = WEEK
        with patch.object(program_socket, 'serve') as listener:
            for choice in (LATER, EARLIER):
                with self.assertRaises(Halt):
                    self.invoke(choice)
            listener.assert_not_called()
        self.assertFalse(self.timer.saves or self.timer.connections)

    def test_only_two_values_and_weekly_direction(self):
        self.anchor('weekly-1', WEEK)
        with patch.object(program_socket, 'serve') as listener:
            for bad in [dict(LATER, current=5), dict(LATER, nextDay=True), dict(LATER, nextDay=0),
                        dict(LATER, firstWeekly=False), dict(LATER, proposed=0)] + [
                        dict(LATER, **{k:v}) for k in ('current','proposed')
                        for v in (False, True, -1, 1, 4, 6, 15, 59, 0.0, 5.0, '05', None)]:
                with self.subTest(bad=bad), self.assertRaises(Halt):
                    self.invoke(bad)
            listener.assert_not_called()
        self.assertFalse(self.timer.saves or self.timer.connections)

    def test_each_current_byte_is_checked_before_save_in_both_directions(self):
        self.anchor('weekly-1', WEEK)
        for action, program in [(LATER, WEEK), (EARLIER, FIVE)]:
            for i in range(20):
                value = bytearray(program)
                value[i] ^= 1
                self.timer.program = bytes(value)
                with self.subTest(index=i, current=action['current']):
                    self.assertEqual(self.change(action), 'blocked')
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')

    def test_lost_reply_and_exact_proposed_pair_never_replays(self):
        self.anchor()
        self.anchor('weekly-1', WEEK)
        self.timer.drop = True
        self.assertEqual(self.change(LATER), 'uncertain')
        self.assertEqual(self.timer.saves, [b'\x12\r\0'+FIVE])
        self.assertEqual(self.invoke(QUERY), 'catalog:2049:st-0:st-5')
        self.timer.connections.clear()
        recover = dict(LATER, action='recover')
        self.assertEqual(self.invoke(recover), 'wait')
        self.assertEqual(self.invoke(EARLIER), 'pending')
        self.assertFalse(self.timer.connections)
        self.timer.pause(520)
        for bad in [dict(recover, field='minute'),dict(recover, nextDay=True),dict(EARLIER,action='recover')]:
            with self.assertRaises(Halt):
                self.invoke(bad)
        self.assertFalse(self.timer.connections)
        self.assertEqual(self.invoke(recover), 'proposed')
        self.assertEqual(len(self.timer.connections), 2)
        self.assertEqual(self.invoke(QUERY), 'catalog:2049:-:-')
        self.assertEqual(self.timer.saves, [b'\x12\r\0'+FIVE])

    def test_only_exact_original_or_proposed_can_settle(self):
        self.anchor('weekly-1', WEEK)
        self.timer.program = FIVE
        self.timer.drop = True
        self.assertEqual(self.change(EARLIER), 'uncertain')
        self.timer.pause(520)
        recover = dict(EARLIER, action='recover')
        for candidate in (setup.WEEK, setup.SHORT, setup.CYCLE, WEEK[:-1]+bytes([1])):
            self.timer.program = candidate
            with self.assertRaises(Halt):
                self.invoke(recover)
            self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:st-5:st-0')
        self.timer.program = FIVE
        self.assertEqual(self.invoke(recover), 'original')
        self.assertEqual(self.timer.saves, [b'\x12\r\0'+WEEK])


if __name__ == '__main__':
    unittest.main()
