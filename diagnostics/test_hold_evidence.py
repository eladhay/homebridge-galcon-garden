"""Synthetic Rain Off comparisons. No captured records or timer access."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hold_evidence import Comparison, check_sample, compare_hold


def sample(*changes, program=None):
    frame = bytearray(range(20))
    if program is not None:
        frame[program] ^= 1
    status = bytearray((88, 0, 0, 0, 0, 37, 0))
    for position, value in changes:
        status[position] = value
    return (bytes(frame), bytes(frame)), (bytes(status), bytes(status))


def series(*changes):
    return [sample(*changes) if i in (1, 4) else sample() for i in range(6)]


class HoldEvidence(unittest.TestCase):
    def test_single_candidate_without_interpreting_values_or_days(self):
        for position, value in ((0, 14), (1, 247), (6, 2)):
            rows = series((position, value))
            for days in (1, 8, 99):
                for data in (rows, tuple(rows)):
                    result = compare_hold(days, data)
                    self.assertEqual(result, Comparison('repeatable', (), (position,)))
                    self.assertEqual(result._fields, ('outcome', 'program_offsets', 'status_offsets'))
        self.assertIsNone(check_sample(sample(), held=False))
        self.assertIsNone(check_sample(sample((1, 3)), held=True))

    def test_unchanged_battery_or_multiple_offsets(self):
        self.assertEqual(compare_hold(4, series()), Comparison('unchanged', (), ()))
        self.assertEqual(compare_hold(4, series((5, 0))), Comparison('battery_only', (), (5,)))
        for changes, offsets in [(((6, 4), (0, 12)), (0, 6)),
                                 (((5, 255), (1, 35)), (1, 5))]:
            self.assertEqual(compare_hold(4, series(*changes)), Comparison('coupled', (), offsets))
        for byte in (0, 255):
            self.assertIsNone(check_sample(sample((5, byte)), held=False))

    def test_complete_restoration_and_cross_trial_agreement(self):
        for i in range(6):
            rows = series((1, 9))
            if i in (1, 4):
                rows[i] = sample((1, 11))
                offsets = (1,)
            else:
                rows[i] = sample((5, 30))
                offsets = (1, 5)
            self.assertEqual(compare_hold(6, rows), Comparison('drift', (), offsets))
        rows = series((1, 9))
        rows[4] = sample((6, 9))
        self.assertEqual(compare_hold(6, rows), Comparison('drift', (), (1, 6)))
        # A change between two individually consistent trials still matters.
        rows = series((1, 9))
        rows[3:] = [sample((5, 8)), sample((1, 9), (5, 8)), sample((5, 8))]
        self.assertEqual(compare_hold(6, rows), Comparison('drift', (), (1, 5)))

    def test_program_differences_at_every_stage(self):
        for stage in range(6):
            for offset in range(20):
                rows = series((6, 1))
                rows[stage] = sample((6, int(stage in (1, 4))), program=offset)
                self.assertEqual(compare_hold(1, rows), Comparison('program_changed', (offset,), (6,)))
        rows = series()
        rows[1] = sample(program=17)
        rows[4] = sample(program=3)
        self.assertEqual(compare_hold(1, rows), Comparison('program_changed', (3, 17), ()))

    def test_days_are_independent_finite_labels(self):
        for invalid in (False, True, 0, -1, 100, 1.0, '2', 'unlimited', None):
            with self.assertRaises(ValueError):
                compare_hold(invalid, series((6, 2)))
        for invalid in (0, 1, None, 'held'):
            with self.assertRaises(ValueError):
                check_sample(sample(), held=invalid)

    def test_six_separate_stages_in_order(self):
        rows = series((1, 5))
        for bad in (None, [], rows[:-1], rows + [sample()], iter(rows), rows[:3] * 2,
                    rows[:3] + [rows[2]] + rows[4:], rows[1:] + rows[:1]):
            with self.assertRaises(ValueError):
                compare_hold(5, bad)
        for i in range(6):
            with self.assertRaises(ValueError):
                compare_hold(5, rows[:i] + rows[i+1:])

    def test_busy_countdown_and_invalid_baselines(self):
        for stage in range(6):
            for change in ((0, 89), (0, 1), (2, 1), (3, 1), (4, 1)):
                rows = series((1, 9))
                rows[stage] = sample(change)
                with self.assertRaises(ValueError):
                    compare_hold(9, rows)
        for change in ((0, 86), (1, 2), (6, 1)):
            with self.assertRaises(ValueError):
                check_sample(sample(change), held=False)
            self.assertIsNone(check_sample(sample(change), held=True))

    def test_malformed_missing_empty_or_inconsistent_pairs(self):
        for invalid in (None, (), [], list(sample()), sample()[:1], sample() + (None,)):
            with self.assertRaises(ValueError):
                check_sample(invalid, held=True)
        for index, size in ((0, 20), (1, 7)):
            raw = b'X' * size
            for bad in (None, (raw,), (raw,) * 3, [raw, raw], (raw, b'Y' * size),
                        (bytearray(raw), raw), (raw, memoryview(raw)), (raw[:-1],) * 2,
                        (raw + b'X',) * 2, (bytes(size),) * 2, (b'\xff' * size,) * 2):
                row = list(sample())
                row[index] = bad
                with self.assertRaises(ValueError) as error:
                    check_sample(tuple(row), held=True)
                self.assertNotIn('XXXX', str(error.exception))
                rows = series()
                rows[4] = tuple(row)
                with self.assertRaises(ValueError):
                    compare_hold(1, rows)


if __name__ == '__main__':
    unittest.main()
