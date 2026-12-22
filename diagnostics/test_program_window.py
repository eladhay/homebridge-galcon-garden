"""Synthetic status windows only. No timer access."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parent))
from program_window import compare_window, rehearsal_trace
import program_window

START = 10000
DURATION = 600


def generated(offset=0):
    def sample(t):
        active = 0 <= t < DURATION
        return dict(at=START+t, seconds=DURATION-t+offset if active else 0,
                    tag=[93, 7] if active else [88, 0], reservedZero=True)
    return [sample(t) for t in (-100, 70, 270, 450, 690)]


def compare(samples):
    return compare_window(START, DURATION, samples)


class Rehearsal(unittest.TestCase):
    @staticmethod
    def candidate():
        data = generated()
        for x in data[1:-1]:
            x['tag'] = [89, 0]
        return data

    def test_time_relative_only(self):
        data = self.candidate()
        before = deepcopy(data)
        self.assertEqual(rehearsal_trace(START, DURATION, data),
                         [(0, 0), (170, 530), (370, 330), (550, 150), (790, 0)])
        self.assertEqual(data, before)

    def test_timing_alone_cannot_select_a_signature(self):
        for tag in ([93, 7], [91, 1], [255, 255], [89, 1]):
            data = self.candidate()
            for x in data[1:-1]:
                x['tag'] = tag
            with self.assertRaises(ValueError):
                rehearsal_trace(START, DURATION, data)

    def test_frozen_shifted_missing_malformed_and_unconfirmed(self):
        for i, change in ((1, {'reservedZero': False}), (2, {'seconds': 530}),
                          (3, {'seconds': 180}), (2, {'at': START+71}),
                          (0, {'tag': [89, 0]}), (-1, {'seconds': 1})):
            data = self.candidate()
            data[i].update(change)
            with self.assertRaises(ValueError):
                rehearsal_trace(START, DURATION, data)
        with self.assertRaises(ValueError):
            rehearsal_trace(START, DURATION, self.candidate()[:-1])

    def test_no_clamping_long_programs(self):
        data = self.candidate()
        for x in data[1:-1]:
            x['seconds'] += 10260
        data[-1]['at'] += 10260
        self.assertEqual(compare_window(START, 10860, data).result, 'timing-consistent')
        with self.assertRaises(ValueError):
            rehearsal_trace(START, 10860, data)

    def test_separate_fresh_samples_and_a_final_observed_expiry(self):
        for offset, before, after in ((0, -1, 690), (5, -100, 600)):
            data = self.candidate()
            data[0]['at'] = START+before
            data[1].update(at=START, seconds=DURATION)
            data[2]['seconds'] += offset
            data[3]['seconds'] += offset
            data[-1]['at'] = START+after
            self.assertEqual(compare(data).result, 'timing-consistent')
            with self.assertRaises(ValueError):
                rehearsal_trace(START, DURATION, data)


class Window(unittest.TestCase):
    def test_signal_only(self):
        data = generated(-3)
        original = deepcopy(data)
        self.assertEqual(tuple(compare(data)), ('timing-consistent', 3, 0, -3))
        self.assertEqual(data, original)
        self.assertEqual(compare(generated(30)).result, 'timing-consistent')
        self.assertEqual(compare(generated(31)).result, 'clock-offset')
        self.assertEqual(compare(generated(-31)).result, 'clock-offset')

    def test_quantization_and_disagreement(self):
        data = generated()
        data[2]['seconds'] += 5
        self.assertEqual(compare(data).end_spread, 5)
        data[2]['seconds'] += 1
        self.assertEqual(compare(data).result, 'inconsistent-end')
        data[2]['seconds'] = data[1]['seconds']
        self.assertEqual(compare(data).result, 'no-progress')

    def test_reject_incomplete_or_malformed(self):
        for field, value in [('tag', [True, 0]), ('tag', [1, 1, 1]), ('tag', [0, 256]),
                             ('seconds', False), ('seconds', -1), ('seconds', 1.0),
                             ('reservedZero', 1), ('reservedZero', False),
                             ('at', float('nan')), ('unwanted', 'note')]:
            data = generated()
            data[2][field] = value
            with self.assertRaises(ValueError):
                compare(data)
        for bad in [None, generated()[:4], generated()[::-1], generated()*2, generated()+[{'error':'busy'}]]:
            with self.assertRaises(ValueError):
                compare(bad)
        for duration in [True, 60, 61, 0, 86400]:
            with self.assertRaises(ValueError):
                compare_window(START, duration, generated())

    def test_reject_mixed_or_manual(self):
        for tag, label in [([89, 1], 'manual-signature'), ([91, 4], 'ambiguous-status'),
                           ([88, 0], 'ambiguous-status')]:
            data = generated()
            data[2]['tag'] = tag
            self.assertEqual(compare(data).result, label)
        for sec in (0, DURATION+1):
            data = generated()
            data[1]['seconds'] = sec
            self.assertEqual(compare(data).result, 'ambiguous-status')

    def test_bookends_and_spacing(self):
        for index, field, value, label in [(0, 'at', START-601, 'missing-bookends'),
                 (4, 'at', START+DURATION+601, 'missing-bookends'),
                 (4, 'seconds', 3, 'unconfirmed-idle'), (0, 'tag', [0, 0], 'unconfirmed-idle'),
                 (2, 'at', START+99, 'insufficient-spacing')]:
            data = generated()
            data[index][field] = value
            self.assertEqual(compare(data).result, label)

    def test_last_idle_before_start_can_contradict_all_countdowns(self):
        data = generated(-30)
        for x in data[1:-1]:
            x['tag'] = [89, 0]
        data[0]['at'] = START-3
        self.assertEqual(compare(data).result, 'late-idle')
        with self.assertRaises(ValueError):
            rehearsal_trace(START, DURATION, data)
        data[0]['at'] = START-25
        self.assertEqual(compare(data).result, 'timing-consistent')
        data[0]['at'] += 1
        self.assertEqual(compare(data).result, 'late-idle')

    def test_earliest_confirmed_idle_limits_the_estimate(self):
        data = generated(30)
        data[-2].update(at=START+DURATION-1, seconds=31)
        data.insert(-1, dict(data[-1], at=START+DURATION))
        self.assertEqual(compare(data).result, 'early-idle')
        data[-2]['at'] += 25
        self.assertEqual(compare(data).result, 'timing-consistent')


class Repeat(unittest.TestCase):
    start = 21600
    later = start + 86400

    def rows(self, start, offset=0, lag=0):
        data = generated(offset)
        for x in data:
            x['at'] += start - START + lag
        for x in data[1:-1]:
            x['tag'] = [89, 0]
            x['seconds'] -= lag
        return data

    def test_compare_independent_windows_without_sharing_clock_or_records(self):
        a = self.rows(self.start, offset=4)
        b = self.rows(self.later, offset=5, lag=2)
        copy = deepcopy([a, b])
        result = program_window.compare_repeat(self.start, a, self.later, b, DURATION)
        self.assertEqual(tuple(result), ('repeat-consistent', 6, 1, 5))
        self.assertEqual([a, b], copy)

    def test_duplicate_shifted_reversed_or_off_clock(self):
        a = self.rows(self.start)
        shifted = self.rows(self.later)
        compare_repeat = program_window.compare_repeat
        for other in (self.start, self.start-86400, self.later-3600, self.later+60, True):
            with self.assertRaises(ValueError):
                compare_repeat(self.start, a, other, shifted, DURATION)
        with self.assertRaises(ValueError):
            compare_repeat(self.start, a, self.later, shifted, DURATION)
        shifted[-1]['at'] += 1
        with self.assertRaises(ValueError):
            compare_repeat(self.start, a, self.later, shifted, DURATION)

    def test_constant_clock_shift_and_copied_subset_are_inconclusive(self):
        a = self.rows(self.start)
        b = self.rows(self.later)
        for x in b:
            x['at'] += 1
        with self.assertRaises(ValueError):
            program_window.compare_repeat(self.start, a, self.later, b, DURATION)
        for rows, start in [(a, self.start), (b, self.later)]:
            rows.insert(2, dict(rows[1], at=start+180, seconds=420))
            with self.assertRaises(ValueError):
                program_window.compare_repeat(self.start, a, self.later, b, DURATION)
            del rows[2]

    def test_receipt_jitter_does_not_make_a_copied_countdown_independent(self):
        for extra in [None, self.start, self.later]:
            a = self.rows(self.start)
            b = self.rows(self.later)
            b[2]['at'] += 1
            if extra is not None:
                rows = a if extra == self.start else b
                rows.insert(2, dict(rows[1], at=extra+180, seconds=420))
            with self.assertRaisesRegex(ValueError, 'duplicate countdown'):
                program_window.compare_repeat(self.start, a, self.later, b, DURATION)

    def test_disagreed_offsets_and_malformed_attempts_are_inconclusive(self):
        f = program_window.compare_repeat
        a = self.rows(self.start)
        b = self.rows(self.later, offset=6, lag=1)
        self.assertEqual(tuple(f(self.start, a, self.later, b, DURATION)),
                         ('repeat-disagrees', 6, 6, None))
        for field, value in [('tag', [89, 1]), ('tag', [91, 4]), ('reservedZero', 1),
                            ('at', True), ('seconds', 0)]:
            trial = deepcopy(b)
            trial[1][field] = value
            with self.assertRaises(ValueError):
                f(self.start, a, self.later, trial, DURATION)
        for invalid in [b[:-1], b[::-1], a, b[:1]+[{'error':'busy'}]+b[2:]]:
            with self.assertRaises(ValueError):
                f(self.start, a, self.later, invalid, DURATION)


if __name__ == '__main__':
    unittest.main()
