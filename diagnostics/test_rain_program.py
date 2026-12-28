"""Exercise the stored-program editor entry point with a simulated peer only."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'test'))
import test_editor_weekly as fixture


PROGRAMS = (('Weekly', fixture.week(), fixture.LINE),
            ('Cyclic', fixture.cycle(), fixture.CYCLIC_LINE))
IDLE = bytes((88, 0, 0, 0, 0, 64, 0))


class RainProgram(unittest.TestCase):
    def setUp(self):
        # Reuse the editor's ordinary-account, socket, clock and pipe fakes.
        reader = self.reader = fixture.EditorWeekly()
        self.addCleanup(reader.doCleanups)
        reader.setUp()
        self.addCleanup(reader.tearDown)
        reader.status_clock()

    def check_program(self, first, initial, final, reads, *, second=None,
                      output=None, unconfirmed=False):
        reader = self.reader
        reader.now = 0
        reader.sleep.reset_mock()
        reader.pipe.poll.reset_mock()
        fixture.read_status.time.monotonic.reset_mock()
        reader.device = fixture.RequestDevice(
            first=first, second=first if second is None else second,
            status=initial, final_status=final)
        # check() requires one connection and close, exact exit code and output.
        reader.check(args=['--program-status'], opened=True, output=output,
                     unconfirmed=unconfirmed)
        reader.refresh.assert_called_once()
        self.assertEqual(reader.device.values, [fixture.SESSION] + fixture.READS[:reads])
        self.assertEqual([c.args for c in reader.sleep.call_args_list],
                         [(1.2,)] if reads == 1 else [(1.2,), (1.4,)])

    def test_zero_tail_allows_only_matching_records(self):
        for mode, frame, line in PROGRAMS:
            with self.subTest(mode=mode):
                self.check_program(frame, IDLE, IDLE, 4, output=line)
                # The penultimate byte may vary between idle samples.
                self.check_program(frame, IDLE, IDLE[:5] + bytes((62, 0)), 4, output=line)
                other = fixture.cycle() if mode == 'Weekly' else fixture.week()
                self.check_program(frame, IDLE, IDLE, 3, second=other)

    def test_every_nonzero_tail_withholds_both_estimates(self):
        for mode, frame, _ in PROGRAMS:
            for tail in range(1, 256):
                status = IDLE[:-1] + bytes((tail,))
                with self.subTest(mode=mode, tail=tail, position='initial'):
                    self.check_program(frame, status, IDLE, 1, unconfirmed=True)
                with self.subTest(mode=mode, tail=tail, position='final'):
                    self.check_program(frame, IDLE, status, 4, unconfirmed=True)

    def test_other_status_failures_are_not_classified_by_tail(self):
        for mode, frame, _ in PROGRAMS:
            for status in (bytes((89, 1, 0, 0, 8, 64, 0)), fixture.UNCLASSIFIED,
                           bytes((88, 0, 0, 1, 0, 64, 1)), IDLE[:-1], IDLE + b'\x01'):
                with self.subTest(mode=mode, status=status):
                    self.check_program(frame, status, IDLE, 1)
                    self.check_program(frame, IDLE, status, 4)


if __name__ == '__main__':
    unittest.main()
