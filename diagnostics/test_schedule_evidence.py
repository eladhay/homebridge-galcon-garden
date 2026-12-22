"""Synthetic program comparisons only."""
import itertools
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from schedule_evidence import field_offset, start_row_offsets, weekday_bits, WEEK

BASE = bytes([0, 21, 127, 255, 0, 8, 11, 255, 0, 255, 0] + [0]*9)


def pair(index=2, value=127):
    b = BASE[:index] + bytes([value]) + BASE[index+1:]
    return (b, b)


def observed(order=tuple(range(7))):
    subsets = [('Mon', 'Wed', 'Fri'), ('Sun', 'Wed', 'Thu'), ('Sun', 'Mon', 'Tue'), WEEK[1:]]
    return [(days, pair(2, sum(1 << order[WEEK.index(day)] for day in days))) for days in subsets]


def at(offset, clock=(8, 11)):
    frame = bytearray(BASE)
    frame[3:11] = bytes([255, 0] * 4)
    frame[offset:offset + 2] = bytes(clock)
    return (bytes(frame),) * 2


class ScheduleEvidence(unittest.TestCase):
    def test_all_start_orders_with_the_fourth_observation_held_out(self):
        for order in itertools.permutations((3, 5, 7, 9)):
            for clock in ((0, 0), (8, 11), (23, 59)):
                records = [at(i, clock) for i in order]
                a, b, c, d = records
                self.assertEqual(start_row_offsets(d, 4, clock, [(2, b), (1, a)], (3, c), d),
                                 order)

    def test_reject_reordering_or_ambiguous_app_rows(self):
        a, b, c, d = map(at, (3, 5, 7, 9))
        for edits, confirmation in [
                ([(1, a)], (3, c)), ([(1, a), (2, b), (3, c)], (3, c)),
                ([(1, d), (2, d)], (3, d)), ([(1, a), (1, b)], (3, c)),
                ([(1, a), (2, b)], (2, c)), ([(1, a), (2, b)], (3, b)),
                ([(True, a), (2, b)], (3, c)), ([(1, a), (2, b)], (0, c))]:
            with self.assertRaises(ValueError):
                start_row_offsets(d, 4, (8, 11), edits, confirmation, d)

    def test_reject_drift_unsupported_times_and_failed_restores(self):
        a, b, c, d = map(at, (3, 5, 7, 9))
        edits = [(1, a), (2, b)]
        for clock in (None, (8, 12), (8, 60), (True, 0), (24, 0), [8, 11]):
            with self.assertRaises(ValueError):
                start_row_offsets(d, 4, clock, edits, (3, c), d)
        for i in range(20):
            frame = bytearray(c[0])
            frame[i] ^= 1
            changed = (bytes(frame),) * 2
            with self.assertRaises(ValueError):
                start_row_offsets(d, 4, (8, 11), edits, (3, changed), d)
        for bad in ((c[0], b[0]), (c[0],), pair(3, 12), pair(5, 255), None):
            with self.assertRaises(ValueError):
                start_row_offsets(d, 4, (8, 11), edits, (3, bad), d)
        with self.assertRaises(ValueError):
            start_row_offsets(d, 4, (8, 11), edits, (3, c), b)

    def test_every_bit_permutation(self):
        for order in itertools.permutations(range(7)):
            a, b, c, check = observed(order)
            self.assertEqual(weekday_bits(pair(), [a, b, c], check, pair()), order)

    def test_unresolved_or_reused_patterns(self):
        a, b, c, check = observed()
        for rows, confirmation in (([a, b], check), ([a, b, b], check), ([a, b, c], a),
                                   ([a, b, c], (check[0], pair(2, 125)))):
            with self.assertRaises(ValueError):
                weekday_bits(pair(), rows, confirmation, pair())

    def test_other_modes_and_mislabelled_days(self):
        a, b, c, check = observed()
        for edit in [(['Sun', 'Sun', 'Wed'], a[1]), (['Sun', 'Fri', 'Day'], b[1]),
                     (a[0], pair(2, 128)), (a[0], pair(2, 1)), (a[0], pair(3, 6)),
                     (a[0], b[1]), ([], pair(2, 0)), (WEEK, pair())]:
            with self.assertRaises(ValueError):
                weekday_bits(pair(), [edit, b, c], check, pair())

    def test_identify_numeric_fields_without_a_layout_assumption(self):
        for offset in [1, 5, 6, 12, 19]:
            edits = [(n, pair(offset, n)) for n in (7, 19, 23)]
            self.assertEqual(field_offset(pair(), BASE[offset], edits, pair()), offset)

    def test_no_direct_match(self):
        for value, cases in ((21, [(17, pair(1, 18))]), (8, [(12, pair(1, 12))]),
                             (0, [(1, pair(11, 1)), (2, pair(12, 2))]),
                             (21, [(21, pair())]), (0, [(True, pair(12, 1))]),
                             (21, [(14, (bytes(20),)*2)]), (21, [])):
            with self.assertRaises(ValueError):
                field_offset(pair(), value, cases, pair())

    def test_reads_and_restore_must_match_in_full(self):
        a, b, c, check = observed()
        for bad in [pair(19, 1), (BASE, pair(19, 1)[0]), (BASE,), (BASE[:-1],)*2,
                    (bytearray(BASE),)*2, (BASE+b'x',)*2]:
            with self.assertRaises(ValueError):
                weekday_bits(pair(), [a, b, c], check, bad)
            with self.assertRaises(ValueError):
                field_offset(pair(), 21, [(20, pair(1, 20))], bad)
        with self.assertRaises(ValueError):
            field_offset(pair(), 21, [(20, (BASE, pair(1, 20)[0]))], pair())

    def test_malformed_input_is_never_echoed(self):
        for bad in ['sensitive', ('sensitive', pair()), (['sensitive'], pair()), None]:
            with self.assertRaises(ValueError) as raised:
                weekday_bits(pair(), [bad], None, pair())
            self.assertNotIn('sensitive', str(raised.exception))


if __name__ == '__main__':
    unittest.main()
