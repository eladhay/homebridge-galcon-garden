"""Offline synthetic observations. Offsets are arbitrary fixture choices."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cycle_evidence import (CyclicPicker, cycle_entry, cycle_field, cycle_trial, match_delay,
                            match_interval, match_picker)


def pair(*changes):
    frame = bytearray(range(20))
    for i, value in changes:
        frame[i] = value
    return (bytes(frame),) * 2


BASE = pair()


class PickerEvidence(unittest.TestCase):
    def steps(self, control='every', values=(3, 4, 12, 3), **settings):
        picker = CyclicPicker(every=3, unit='days', start_in_days=1, start_at_enabled=True,
                              hour=0, minute=0, duration_minutes=1)._replace(**settings)
        return [(picker._replace(**{control: n}), pair((16, n), (19, 88))) for n in values]

    def match(self, steps, target=None, restored=BASE):
        samples = pair((16, 3), (19, 88)) if target is None else target
        return match_picker(samples, weekly=BASE, restored_weekly=restored, steps=steps)

    def test_picker_matches_only_observed_intervals_or_delays(self):
        for unit, duration in [('hours', 179), ('days', 1439)]:
            for key, values, field in [('every', (3, 4, 12, 3), 'interval_' + unit),
                                       ('start_in_days', (1, 0, 6, 1), 'start_in_days')]:
                steps = self.steps(key, values, unit=unit, duration_minutes=duration,
                                   hour=23, minute=59)
                for value, (_, samples) in zip(values, steps):
                    self.assertEqual(self.match(tuple(steps), samples), (field, value))
                for unknown in [BASE, pair((16, 5), (19, 88)), pair((16, values[0]), (19, 87))]:
                    with self.assertRaises(ValueError):
                        self.match(steps, unknown)

    def test_picker_rejects_unit_switches_and_other_control_drift_at_any_step(self):
        for i in range(4):
            for change in [dict(unit='hours'), dict(start_in_days=2), dict(hour=1),
                           dict(minute=1), dict(duration_minutes=2), dict(start_at_enabled=1),
                           dict(start_in_days=True), dict(hour=False), dict(duration_minutes=True)]:
                steps = self.steps()
                picker, samples = steps[i]
                steps[i] = (picker._replace(**change), samples)
                with self.subTest(step=i, change=change), self.assertRaises(ValueError):
                    self.match(steps)
        steps = self.steps('start_in_days', (0, 1, 2, 0))
        picker, samples = steps[2]
        steps[2] = (picker._replace(every=4), samples)
        with self.assertRaises(ValueError):
            self.match(steps, steps[0][1])

    def test_picker_limits_are_local_to_this_app_comparison(self):
        for change in [dict(unit='minutes'), dict(unit=None), dict(start_at_enabled=False),
                       dict(start_in_days=-1), dict(start_in_days=7), dict(hour=24),
                       dict(minute=60), dict(minute=0.0), dict(duration_minutes=0),
                       dict(duration_minutes=1440), dict(unit='hours', duration_minutes=180)]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.match(self.steps(**change))
        for steps in [self.steps(values=(3, 2, 6, 3)), self.steps(values=(3, 4, 13, 3)),
                      self.steps('start_in_days', (0, 1, 255, 0))]:
            with self.assertRaises(ValueError):
                self.match(steps, steps[0][1])
        # Generic byte comparisons stay independent of the reported picker range.
        a, b, c, d = [p for _, p in self.steps('start_in_days', (0, 1, 255, 0))]
        self.assertEqual(match_delay(c, weekly=BASE, restored_weekly=BASE, cyclic=a,
                                     restored_cyclic=d, field='start_in_days', label=0,
                                     edit=(1, b), check=(255, c)), ('start_in_days', 255))

    def test_picker_requires_complete_records_a_new_check_and_both_restores(self):
        a, b, c, d = self.steps()
        for steps in [None, [a, b, c], [a, b, c, d, d], [a, b, b, d], [a, b, c, b],
                      [a, b, c, (a[0], b[1])], [a, b, c, (b[0], a[1])],
                      [a, b, (c[0], b[1]), d], [a, b, (c[0], BASE), d],
                      [a, b, (c[0], (c[1][0], a[1][0])), d], [a, (b[0],), c, d],
                      [a, (tuple(b[0]), b[1]), c, d], [a, (b[0]._asdict(), b[1]), c, d]]:
            with self.assertRaises(ValueError):
                self.match(steps)
        with self.assertRaises(ValueError):
            self.match(self.steps(), restored=a[1])


class CycleEvidence(unittest.TestCase):
    def test_interval_match_is_limited_to_app_labelled_records(self):
        # Use arbitrary positions. The match must use the supplied observations.
        for field, offset in [('interval_days', 16), ('interval_hours', 8)]:
            def seen(value):
                return pair((2, 0), (offset, value), (9, 243))
            trial=dict(weekly=BASE, cyclic=seen(5), restored_cyclic=seen(5),
                       restored_weekly=BASE, field=field, label=5,
                       edit=(7, seen(7)), check=(9, seen(9)))
            for target in [5, 7, 9]:
                self.assertEqual(match_interval(seen(target), **trial), (field, target))
            for unknown in [BASE, seen(0), seen(8), (seen(7)[0], seen(9)[0]),
                            (seen(7)[0],), (bytes(19),)*2]:
                with self.assertRaises(ValueError):
                    match_interval(unknown, **trial)
            for pos in range(20):
                if pos == offset:
                    continue
                changed=bytearray(seen(7)[0])
                changed[pos] ^= 1
                with self.assertRaises(ValueError):
                    match_interval((bytes(changed),)*2, **trial)

    def test_interval_match_refuses_incomplete_or_inconsistent_calibration(self):
        before=pair((2, 0), (16, 5))
        after=pair((2, 0), (16, 7))
        trial=dict(weekly=BASE, cyclic=before, restored_cyclic=before,
                   restored_weekly=BASE, field='interval_days', label=5,
                   edit=(7, after), check=(9, pair((2, 0), (16, 9))))
        for changes in [{'field':'start_in_days'}, {'restored_weekly':after},
                        {'restored_cyclic':BASE}, {'check':None}, {'check':(9, after)},
                        {'check':(9, pair((2, 0), (16, 9), (11, 27)))},
                        {'label':False}, {'edit':(7, BASE)}]:
            with self.assertRaises(ValueError):
                match_interval(after, **{**trial, **changes})

    def test_moved_count_and_retained_delay_do_not_identify_an_interval(self):
        # The same count at a different position can have different units.
        # A Weekly return with a single leftover value is incomplete, too.
        def synthetic(delay, days, adjacent):
            return pair((2, 0), (7, delay), (8, days), (9, adjacent))
        weekly = pair((7, 0), (8, 0), (9, 0))
        reference = synthetic(1, 5, 0)
        trial = dict(weekly=weekly, cyclic=reference, restored_cyclic=reference,
                     restored_weekly=weekly, field='interval_days', label=5,
                     edit=(7, synthetic(1, 7, 0)), check=(9, synthetic(1, 9, 0)))
        self.assertEqual(match_interval(reference, **trial), ('interval_days', 5))
        for other in (synthetic(0, 0, 5), synthetic(1, 5, 5), synthetic(0, 5, 0)):
            with self.assertRaises(ValueError):
                match_interval(other, **trial)
        trial['restored_weekly'] = pair((7, 1), (8, 0), (9, 0))
        with self.assertRaises(ValueError):
            match_interval(reference, **trial)

    def test_two_equal_values_must_track_the_same_position_on_both_edits(self):
        reference = pair((8, 5), (9, 5))
        edit = (7, pair((8, 7), (9, 5)))
        check = (9, pair((8, 5), (9, 9)))
        with self.assertRaises(ValueError):
            match_interval(reference, weekly=BASE, cyclic=reference,
                           restored_cyclic=reference, restored_weekly=BASE,
                           field='interval_days', label=5, edit=edit, check=check)

    def test_delay_match_requires_an_exact_app_labelled_pair(self):
        for offset in (0, 19):
            def sample(days):
                return pair((8, 77), (offset, days))
            trial = dict(weekly=BASE, cyclic=sample(0), restored_cyclic=sample(0),
                         restored_weekly=BASE, field='start_in_days', label=0,
                         edit=(1, sample(1)), check=(3, sample(3)))
            for days in (0, 1, 3):
                self.assertEqual(match_delay(sample(days), **trial), ('start_in_days', days))
            for unknown in (BASE, sample(2), pair((8, 76), (offset, 1)),
                            (sample(1)[0], sample(3)[0]), (sample(1)[0],), (bytes(19),) * 2):
                with self.assertRaises(ValueError):
                    match_delay(unknown, **trial)

    def test_delay_match_rechecks_the_whole_trial_even_for_a_known_pair(self):
        first = pair((8, 77), (13, 1))
        changed = pair((8, 77), (13, 2))
        held = pair((8, 77), (13, 0))
        trial = dict(weekly=BASE, cyclic=first, restored_cyclic=first, restored_weekly=BASE,
                     field='start_in_days', label=1, edit=(2, changed), check=(0, held))
        self.assertEqual(match_delay(held, **trial), ('start_in_days', 0))
        for changes in [
                {'field': 'interval_days', 'check': (3, pair((8, 77), (13, 3)))},
                {'field': 'hour'}, {'label': True}, {'check': None}, {'check': (2, changed)},
                {'check': (3, held)}, {'check': (0, pair((8, 77), (13, 0), (12, 3)))},
                {'check': (0, pair((8, 77), (13, 1), (12, 0)))}, {'edit': (2, BASE)},
                {'restored_cyclic': changed}, {'restored_weekly': pair((13, 0))},
                {'restored_weekly': (BASE[0],)}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                match_delay(first, **{**trial, **changes})

    def test_relative_delay_accepts_zero_as_a_label_or_a_distinct_check(self):
        def sample(days):
            return pair((8, 77), (13, days))
        for initial, changed, held in [(0, 1, 3), (3, 0, 1), (1, 3, 0)]:
            baseline = sample(initial)
            edit = (changed, sample(changed))
            single = cycle_field('start_in_days', baseline, initial, [edit], baseline)
            self.assertEqual(single, ('candidate', 13, ((13,),)))
            _, result = cycle_trial(BASE, baseline, baseline, BASE, field='start_in_days',
                                    label=initial, edit=edit, check=(held, sample(held)))
            self.assertEqual(result, ('checked', 13, ((13,), (13,))))
        with self.assertRaises(ValueError):
            cycle_trial(BASE, sample(0), sample(0), BASE, field='start_in_days',
                        label=0, edit=(1, sample(1)), check=None)
        packed = cycle_field('start_in_days', sample(128), 0, [(1, sample(129))], sample(128))
        self.assertEqual(packed, ('unexplained', None, ((13,),)))

    def test_relative_delay_never_makes_off_or_zero_a_repeat_interval(self):
        for field in ['start_in_days', 'interval_days', 'interval_hours']:
            invalid = [False, True, -1, 256, 1.0, 'OFF', 'Sun', None]
            if field != 'start_in_days':
                invalid.append(0)
            for value in invalid:
                for initial, changed in [(value, 2), (2, value)]:
                    with self.assertRaises(ValueError):
                        cycle_field(field, BASE, initial, [(changed, pair((2, 3)))], BASE)

    def test_toggle_reports_an_isolated_change_without_assigning_any_binary_encoding(self):
        for enabled, before, after in [(False, 0, 1), (True, 1, 0), (True, 0, 1),
                                       (False, 72, 76), (True, 239, 15)]:
            baseline = pair((4, 31), (12, before))
            changed = pair((4, 31), (12, after))
            entry, result = cycle_trial(BASE, baseline, baseline, BASE, field='start_at_enabled',
                                        label=enabled, edit=(not enabled, changed), check=None)
            self.assertEqual(entry.varying_in_cycle, (12,))
            self.assertEqual(result, ('isolated', None, ((12,),)))

    def test_toggle_has_only_one_opposite_boolean_and_no_third_label(self):
        baseline = pair((1, 0))
        for value in (0, 1, 'off', None, 0.0):
            for initial, changed in [(True, value), (value, False)]:
                with self.assertRaises(ValueError):
                    cycle_field('start_at_enabled', baseline, initial, [(changed, BASE)], baseline)
        edit = (False, BASE)
        for edits, check in [([(True, BASE)], None), ([], None), ([edit, edit], None),
                             ([edit], edit), ([edit], (True, baseline)), ([edit], (2, BASE))]:
            with self.assertRaises(ValueError):
                cycle_field('start_at_enabled', baseline, True, edits, baseline, check=check)

    def test_toggle_requires_paired_restores_and_preserves_ambiguous_evidence(self):
        baseline = pair((8, 65))
        alternate = pair((8, 65), (15, 99))
        def compare(frame, cyclic_return=baseline, weekly_return=BASE):
            return cycle_trial(BASE, baseline, cyclic_return, weekly_return,
                               field='start_at_enabled', label=False, edit=(True, frame), check=None)[1]
        self.assertEqual(compare(baseline), ('unchanged', None, ((),)))
        self.assertEqual(compare(pair((8, 65), (10, 33), (14, 62))),
                         ('coupled', None, ((10, 14),)))
        for changed, cyclic, weekly in [(BASE, baseline, BASE), (alternate, alternate, BASE),
                                        (alternate, baseline, alternate),
                                        ((baseline[0], alternate[0]), baseline, BASE),
                                        (alternate, (baseline[0], BASE[0]), BASE),
                                        (alternate, baseline, (BASE[0],))]:
            with self.assertRaises(ValueError):
                compare(changed, cyclic, weekly)

    def test_full_trial_checks_the_reference_and_both_returns(self):
        def trial(n):
            return pair((9, 230), (17, n))
        baseline = trial(0)
        options = dict(field='minute', label=0, edit=(8, trial(8)), check=(59, trial(59)))
        entry, result = cycle_trial(BASE, baseline, baseline, BASE, **options)
        self.assertEqual(entry.fixed_entry_changes, (9,))
        self.assertEqual(result, ('checked', 17, ((17,), (17,))))
        for r_cycle, r_week in ((trial(1), BASE), (baseline, pair((19, 10))),
                                (None, BASE), (baseline, (BASE[0], baseline[0]))):
            with self.assertRaises(ValueError):
                cycle_trial(BASE, baseline, r_cycle, r_week, **options)
        for key, value in [('label', False), ('label', -1), ('check', (60, trial(60))),
                           ('edit', (8, BASE)), ('check', (59, BASE)), ('check', None),
                           ('check', (8, trial(8))), ('check', (9, (trial(9)[0], trial(8)[0])))]:
            with self.assertRaises(ValueError):
                cycle_trial(BASE, baseline, baseline, BASE, **{**options, key: value})
        with self.assertRaises(ValueError):
            cycle_trial(BASE, BASE, BASE, BASE, **options)

    def test_trial_never_promotes_a_coupled_field_or_mismatched_prediction(self):
        first = pair((0, 1))
        for check, status in [(pair((0, 1), (3, 7), (18, 1)), 'coupled'),
                              (pair((0, 1), (3, 6)), 'unexplained')]:
            _, result = cycle_trial(BASE, first, first, BASE, field='interval_days', label=3,
                                    edit=(4, pair((0, 1), (3, 4))), check=(7, check))
            self.assertEqual(result.status, status)
            self.assertIsNone(result.direct_offset)

    def test_entry_separates_later_changes(self):
        first = pair((8, 40), (5, 31))
        later = pair((8, 40), (5, 11), (0, 57))
        r = cycle_entry(BASE, first, BASE, observations=[later, first])
        self.assertEqual(r.changed_at_entry, (5, 8))
        self.assertEqual(r.fixed_entry_changes, (8,))
        self.assertEqual(r.varying_in_cycle, (0, 5))
        self.assertEqual(r.unchanged_throughout, tuple(i for i in range(20) if i not in (0, 5, 8)))

    def test_no_variation_never_proves_a_constant(self):
        self.assertEqual(cycle_entry(BASE, BASE, BASE).changed_at_entry, ())
        cyclic = pair((0, 9))
        for samples in [[], [cyclic]]:
            self.assertEqual(cycle_entry(BASE, cyclic, BASE, observations=samples).fixed_entry_changes, ())

    def test_numeric_candidates_need_a_separate_check(self):
        for field, index in [('hour', 0), ('interval_hours', 3), ('interval_days', 19)]:
            edits = [(6, pair((index, 6)))]
            single = cycle_field(field, BASE, index, edits, BASE)
            self.assertEqual(single, ('candidate', index, ((index,),)))
            result = cycle_field(field, BASE, index, edits, BASE, check=(12, pair((index, 12))))
            self.assertEqual(result, ('checked', index, ((index,), (index,))))

    def test_weekdays_need_an_explicit_hypothesis(self):
        args = ('start_weekday', BASE, 'Mon', [('Wed', pair((1, 3)))], BASE)
        self.assertEqual(cycle_field(*args).status, 'unexplained')
        self.assertEqual(cycle_field(*args, weekday_codes=tuple(range(1, 8))).status, 'unexplained')
        r = cycle_field(*args, weekday_codes=tuple(range(7)), check=('Sat', pair((1, 6))))
        self.assertEqual(r, ('checked', 1, ((1,), (1,))))

    def test_coupled_or_unexplained_offsets_are_retained_without_inference(self):
        for edited, reason, offsets in [
                (pair((5, 6), (19, 7)), 'coupled', (5, 19)),
                (pair((5, 38)), 'unexplained', (5,)),
                (pair((0, 6)), 'unexplained', (0,)),
                (BASE, 'unchanged', ())]:
            result = cycle_field('hour', BASE, 5, [(6, edited)], BASE)
            self.assertEqual(result, (reason, None, (offsets,)))

    def test_conflicting_check_removes_candidate(self):
        args = ('hour', BASE, 10, [(11, pair((10, 11)))], BASE)
        for frame, status in [(BASE, 'inconsistent'), (pair((1, 12)), 'inconsistent'),
                              (pair((10, 13)), 'unexplained'), (pair((10, 12), (5, 9)), 'coupled')]:
            result = cycle_field(*args, check=(12, frame))
            self.assertEqual(result.status, status)
            self.assertIsNone(result.direct_offset)
        with self.assertRaises(ValueError):
            cycle_field(*args, check=(11, pair((10, 11))))

    def test_pair_integrity_and_full_restoration(self):
        for bad in [(bytes(19),) * 2, (bytearray(20),) * 2, (BASE[0], pair((19, 4))[0]), None]:
            with self.assertRaises(ValueError):
                cycle_entry(BASE, BASE, BASE, observations=[bad])
            with self.assertRaises(ValueError):
                cycle_field('hour', BASE, 5, [(6, pair((5, 6)))], BASE, check=(7, bad))
        with self.assertRaises(ValueError):
            cycle_entry(BASE, BASE, pair((19, 0)))
        with self.assertRaises(ValueError):
            cycle_field('hour', BASE, 5, [(6, pair((5, 6)))], pair((19, 0)))

    def test_invalid_labels_do_not_leak_input(self):
        for field, label, value in [('private', 1, 2), ('hour', 1, True), ('hour', 1, 24),
                                    ('interval_days', 1, 0), ('interval_hours', 3, 3),
                                    ('start_weekday', 'Mon', 'private')]:
            with self.assertRaises(ValueError) as raised:
                cycle_field(field, BASE, label, [(value, BASE)], BASE)
            self.assertNotIn('private', str(raised.exception))
        with self.assertRaises(ValueError):
            cycle_field('start_weekday', BASE, 'Sun', [('Fri', BASE)], BASE, weekday_codes=(0,) * 7)


if __name__ == '__main__':
    unittest.main()
