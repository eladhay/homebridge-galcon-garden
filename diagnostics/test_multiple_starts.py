"""Synthetic two-start evidence only. No transport or captured settings."""
from itertools import permutations
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from multiple_starts import compare_two_starts


ORDER = (3, 5, 7, 9)
DAYS = tuple(range(7))
CLOCK = (10, 23)


def pair(*slots, mask=127):
    frame = bytearray([0, 20, mask] + [255, 0]*4 + [0]*9)
    for offset, clock in slots:
        frame[offset:offset+2] = bytes(clock)
    return (bytes(frame),)*2


def observation(rows=(2, 4), slots=(5, 9), times=((16, 52), (6, 31)), reverse=False, mask=127):
    labels = tuple(zip(rows, times))
    return labels, pair(*zip(slots, times[::-1] if reverse else times), mask=mask)


BASE = pair((9, CLOCK))
FIRST = observation()
CHECK = observation((1, 3), (3, 7), ((18, 41), (4, 15)))


def compare(first=FIRST, held=CHECK, *, original=BASE, restored=BASE, order=ORDER, days=DAYS):
    return compare_two_starts(original, 4, CLOCK, [first], held, restored,
                              day_bits=days, row_offsets=order)


class TwoStartTests(unittest.TestCase):
    def test_distinguishes_four_layouts_without_exposing_times(self):
        for name, first, last, reverse in [
                ('preserved', (5, 9), (3, 7), False),
                ('sorted_rows', (5, 9), (3, 7), True),
                ('compact_rows', (3, 5), (3, 5), False),
                ('compact_sorted_rows', (3, 5), (3, 5), True)]:
            initial = observation(slots=first, reverse=reverse)
            held = observation((1, 3), last, ((18, 41), (4, 15)), reverse)
            self.assertEqual(compare((initial[0][::-1], initial[1]), held),
                             ('candidate', 'independent-match', (name,)))

    def test_permuted_row_calibration_never_misclassifies_preservation(self):
        for order in permutations(ORDER):
            base = pair((order[3], CLOCK))
            first = observation(slots=(order[1], order[3]))
            held = observation((1, 3), (order[0], order[2]), ((18, 41), (4, 15)))
            result = compare(first, held, original=base, restored=base, order=order)
            self.assertIn('preserved', result.hypotheses)
            if result.status == 'candidate':
                self.assertEqual(result.hypotheses, ('preserved',))
            else:
                self.assertEqual(result.reason, 'ambiguous')

    def test_physical_order_can_differ_from_app_order(self):
        base = pair((5, CLOCK))
        for expected, slots, other, reverse in [
                ('sorted_offsets', (9, 5), (7, 3), True),
                ('compact_offsets', (3, 5), (3, 5), False),
                ('compact_sorted_offsets', (3, 5), (3, 5), True)]:
            ascending = expected == 'sorted_offsets'
            a = ((1, 8), (13, 1))
            b = ((6, 9), (18, 2))
            first = observation(slots=slots, times=a if ascending else a[::-1], reverse=reverse)
            held = observation((1, 3), other, b if ascending else b[::-1], reverse)
            result = compare(first, held, original=base, restored=base, order=(7, 9, 3, 5))
            self.assertEqual(result, ('candidate', 'independent-match', (expected,)))

    def test_check_does_not_fit_or_resolve_an_ambiguous_model(self):
        ordered = observation(times=((2, 18), (14, 19)))
        compact = observation((1, 2), (3, 5))
        for first, held in [(ordered, CHECK), (compact, CHECK), (FIRST, ordered), (FIRST, compact)]:
            result = compare(first, held)
            self.assertEqual((result.status, result.reason), ('inconclusive', 'ambiguous'))
            self.assertGreater(len(result.hypotheses), 1)
        self.assertEqual(compare(held=observation(times=((14, 17), (5, 29)), reverse=True)),
                         ('inconclusive', 'disagreement', ()))

    def test_every_initial_observation_must_agree(self):
        for reverse, reason in [(False, 'independent-match'), (True, 'disagreement')]:
            second = observation(times=((14, 17), (5, 29)), reverse=reverse)
            result = compare_two_starts(BASE, 4, CLOCK, [FIRST, second], CHECK, BASE,
                                        day_bits=DAYS, row_offsets=ORDER)
            self.assertEqual(result.reason, reason)

    def test_duplicate_check_or_missing_evidence_is_refused(self):
        for check in [(FIRST[0][::-1], CHECK[1]), (CHECK[0], FIRST[1]), FIRST, None]:
            with self.assertRaises(ValueError):
                compare(held=check)
        with self.assertRaises(ValueError):
            compare_two_starts(BASE, 4, CLOCK, [], CHECK, BASE, day_bits=DAYS, row_offsets=ORDER)

    def test_calendar_overlap_including_week_boundary(self):
        days = (2, 1, 0, 3, 4, 5, 6)
        mask = 68  # Saturday and Sunday with this calibration.
        base = pair((9, CLOCK), mask=mask)
        check = observation((1, 3), (3, 7), mask=mask)
        for times, expected in [(((1, 18), (1, 0)), 'overlap'),
                                (((23, 50), (0, 9)), 'overlap'),
                                (((23, 50), (0, 10)), 'independent-match')]:
            first = observation(times=times, mask=mask)
            result = compare(first, check, original=base, restored=base, days=days)
            self.assertEqual(result.reason, expected)

    def test_other_fields_and_unsupported_pairings_never_count(self):
        for i in (0, 1, 2, *range(11, 20)):
            changed = bytearray(CHECK[1][0])
            changed[i] ^= 1
            self.assertEqual(compare(held=(CHECK[0], (bytes(changed),)*2)),
                             ('inconclusive', 'other-fields', ()))
        for wrong in [BASE, pair((3, CLOCK), (9, (21, 15))),
                      pair((3, CLOCK), (7, (22, 13)), (9, (16, 10))),
                      pair((3, (255, 5)), (7, CLOCK))]:
            self.assertEqual(compare((FIRST[0], wrong)), ('inconclusive', 'unsupported', ()))

    def test_strict_labels_and_calibrations(self):
        for row in [(True, CLOCK), (0, CLOCK), (5, CLOCK), [1, CLOCK], (2, (8, 19)),
                    (4, (24, 0)), (4, (0, 60)), (4, (False, 1)), (4, (8, 1.0)),
                    (4, FIRST[0][0][1]), (4, 'sensitive')]:
            with self.assertRaises(ValueError) as raised:
                compare(((FIRST[0][0], row), FIRST[1]))
            self.assertNotIn('sensitive', str(raised.exception))
        for bad in [list(ORDER), (3, 5, 7, 7), (3, 5, 7, 9.0), ORDER[::-1]]:
            with self.assertRaises(ValueError):
                compare(order=bad)
        with self.assertRaises(ValueError):
            compare(days=(False, 1, 2, 3, 4, 5, 6))

    def test_require_agreeing_pairs_and_full_restore(self):
        for bad in [(bytes(19),)*2, (bytearray(20),)*2, (BASE[0], CHECK[1][0]), (BASE[0],)]:
            for args in [dict(original=bad), dict(restored=bad), dict(first=(FIRST[0], bad)),
                         dict(held=(CHECK[0], bad))]:
                with self.assertRaises(ValueError):
                    compare(**args)
        for index in range(20):
            changed = bytearray(BASE[0])
            changed[index] ^= 1
            with self.assertRaises(ValueError):
                compare(restored=(bytes(changed),)*2)


if __name__ == '__main__':
    unittest.main()
