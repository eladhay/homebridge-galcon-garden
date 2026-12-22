"""Offline synthetic pairs. Positions and values are arbitrary test choices."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cycle_evidence as cycle


def pair(*changes):
    frame = bytearray(range(40, 60))
    for offset, value in changes:
        frame[offset] = value
    return (bytes(frame),) * 2


def trial(d=17, h=3):
    days = [('days', n, pair((d, n), (h, 0))) for n in (1, 13, 255, 1)]
    hours = [('hours', n, pair((d, 0), (h, n))) for n in (13, 255, 1, 13)]
    return dict(weekly=pair(), restored_weekly=pair(), days=days, hours=hours)


class SplitIntervals(unittest.TestCase):
    def reject(self, evidence):
        # A known target cannot bypass validation of either series.
        with self.assertRaises(ValueError):
            cycle.split_intervals(**evidence)
        with self.assertRaises(ValueError):
            cycle.match_split_interval(trial()['days'][0][2], **evidence)

    def test_positions_follow_the_evidence_and_label_order_is_independent(self):
        for d, h in [(17, 3), (0, 19), (19, 0)]:
            evidence = trial(d, h)
            hours = evidence['hours']
            if d == 0:
                hours = [hours[i] for i in (2, 0, 1, 2)]
            evidence['hours'] = tuple(hours)
            self.assertEqual(cycle.split_intervals(**evidence), (d, h))
            for unit in ('days', 'hours'):
                for _, count, samples in evidence[unit]:
                    self.assertEqual(cycle.match_split_interval(samples, **evidence), (unit, count))

    def test_exactly_four_labelled_pairs_per_unit(self):
        for unit in ('days', 'hours'):
            rows = trial()[unit]
            for invalid in (None, [], rows[:3], rows + rows[:1], iter(rows)):
                self.reject({**trial(), unit: invalid})
            _, n, samples = rows[1]
            for invalid in (None, list(rows[1]), (n, samples), (*rows[1], None),
                            ('minutes', n, samples), (True, n, samples), rows[0], rows[2]):
                self.reject({**trial(), unit: [rows[0], invalid, *rows[2:]]})
        self.reject({**trial(), 'hours': trial()['days'], 'days': trial()['hours']})

    def test_numbers_must_be_positive_bytes_and_the_same_three_distinct_counts(self):
        for n in (True, False, 1.0, '1', 0, -1, 256, None):
            data = trial()
            data['hours'][2] = ('hours', n, data['hours'][2][2])
            self.reject(data)
            data = trial()
            data['days'][3] = ('days', n, data['days'][0][2])
            self.reject(data)
        for n in (0, 1, 13):
            data = trial()
            data['days'][2] = ('days', n, pair((17, n), (3, 0)))
            data['hours'][1] = ('hours', n, pair((17, 0), (3, n)))
            self.reject(data)
        data = trial()
        data['hours'][1] = ('hours', 99, pair((17, 0), (3, 99)))
        self.reject(data)

    def test_full_restores_and_no_cyclic_record_equal_to_weekly(self):
        self.reject({**trial(), 'restored_weekly': pair((11, 0))})
        for unit in ('days', 'hours'):
            rows = trial()[unit]
            for _, _, samples in rows[:3]:
                self.reject({**trial(), 'weekly': samples, 'restored_weekly': samples})
            for bad in (rows[1], (unit, rows[1][1], rows[0][2]), (unit, rows[0][1], rows[1][2])):
                self.reject({**trial(), unit: rows[:3] + [bad]})

    def test_reject_unpaired_or_disagreeing_observations_and_targets(self):
        known = trial()['days'][0][2]
        for bad in (None, (bytes(19),) * 2, (bytearray(known[0]),) * 2, known[:1],
                    list(known), (known[0], pair()[0])):
            self.reject({**trial(), 'weekly': bad, 'restored_weekly': bad})
            for unit in ('days', 'hours'):
                data = trial()
                data[unit][2] = (unit, data[unit][2][1], bad)
                self.reject(data)
            with self.assertRaises(ValueError):
                cycle.match_split_interval(bad, **trial())

    def test_only_two_distinct_direct_positions_with_zero_inactive_count(self):
        for encode in (lambda n: pair((17, n), (3, 0)),             # same position
                       lambda n: pair((17, n), (3, 0), (9, 1)),    # separate unit flag
                       lambda n: pair((17, 1), (3, n)),             # inactive count retained
                       lambda n: pair((17, 0), (3, 256-n)),         # indirect count
                       lambda n: pair((17, 0), (3, n), (9, n)),    # coupled change
                       lambda n: pair((17, 0), (3, n), (9, 0))):   # another fixed difference
            data = trial()
            data['hours'] = [(unit, n, encode(n)) for unit, n, _ in data['hours']]
            self.reject(data)

    def test_only_complete_previously_observed_targets_can_match(self):
        unknown = [pair(), pair((17, 0), (3, 0)), pair((17, 1), (3, 13)),
                   pair((17, 2), (3, 0)), pair((17, 0), (3, 2))]
        unknown.extend(pair((17, 13), (3, 0), (i, 99)) for i in range(20) if i not in (17, 3))
        for samples in unknown:
            with self.assertRaises(ValueError):
                cycle.match_split_interval(samples, **trial())


if __name__ == '__main__':
    unittest.main()
