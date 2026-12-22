"""Only fictional Weekly records and completed in-memory observations."""
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

if __package__:
    from .rain_following import compare_following, compare_near_expiry
    from .test_weekly_timing import log, receipt, row
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from rain_following import compare_following, compare_near_expiry
    from test_weekly_timing import log, receipt, row


DAY = 86_400_000
START = 1_798_872_000  # 2027-01-02 06:40 UTC
FRAME = bytes([0, 15, 127, 255, 0, 255, 0, 255, 0, 6, 40]) + bytes(9)


def pair(frame=FRAME):
    return frame, frame


def window():
    following = START * 1000
    target = following - DAY
    program = dict(mode='weekly', zone='UTC', minutes=15,
                   plan=dict(days=list(range(7)), starts=[None, None, None, '06:40']))
    return dict(program=program, target=target, until=target+3_600_000,
                releasedBy=target+3_600_050, following=following)


def check(scope=None, *, raw=None, proof=None, before=None, after=None):
    raw = log(start=START) if raw is None else raw
    return compare_following(window() if scope is None else scope, raw,
                             receipt(raw) if proof is None else proof,
                             before=pair() if before is None else before,
                             after=pair() if after is None else after)


class FollowingRun(unittest.TestCase):
    def test_limited_result_from_complete_trace(self):
        scope = window()
        saved = deepcopy(scope)
        with patch('socket.socket', side_effect=AssertionError), \
                patch('time.time', side_effect=AssertionError), \
                patch('time.monotonic', side_effect=AssertionError):
            result = check(scope)
        self.assertEqual(result, ('timing-consistent', 3, 0, 0))
        self.assertEqual(scope, saved)

    def test_complete_matching_program_reads_before_and_after(self):
        first = pair()
        with self.assertRaises(ValueError):
            check(before=first, after=first)
        for side in ('before', 'after'):
            for i in range(20):
                changed = bytearray(FRAME)
                changed[i] ^= 1
                for value in (pair(bytes(changed)), (FRAME, bytes(changed))):
                    with self.assertRaises(ValueError):
                        check(**{side: value})
            for value in ((FRAME,), list(pair()), (FRAME, FRAME[:-1]), pair(bytearray(FRAME))):
                with self.assertRaises(ValueError):
                    check(**{side: value})
        # Two consistent but wrong readings cannot replace the reviewed plan.
        other = FRAME[:2] + bytes([126]) + FRAME[3:]
        with self.assertRaises(ValueError):
            check(before=pair(other), after=pair(other))

    def test_use_the_exact_following_slot_and_observed_release(self):
        scope = window()
        for change in (dict(target=True), dict(target=scope['target'] - DAY),
                       dict(until=scope['target'] + 899_999),
                       dict(releasedBy=scope['until'] - 1), dict(releasedBy=scope['following']),
                       dict(following=scope['following'] + 1), dict(extra=1)):
            with self.assertRaises(ValueError):
                check(dict(scope, **change))
        for key in scope:
            with self.assertRaises(ValueError):
                check({k:v for k,v in scope.items() if k != key})
        for start in (START-86400, START+60, START+86400):
            with self.assertRaises(ValueError):
                check(raw=log(start=start))

    def test_plan_and_clock_must_match(self):
        for field, bad in [('mode','cyclic'), ('zone','Etc/GMT+1'), ('zone','Unknown'),
                           ('minutes',15.0), ('minutes',14), ('extra',0)]:
            scope = window()
            scope['program'][field] = bad
            with self.assertRaises(ValueError):
                check(scope)
        for field, bad in [('starts',['06:40',None,None,None]), ('days',[0,True,2,3,4,5,6]),
                           ('days',[0,1,2,3,4,5]), ('days',[0,0,1,2,3,4,5,6])]:
            scope = window()
            scope['program']['plan'][field] = bad
            with self.assertRaises(ValueError):
                check(scope)

    def test_a_gap_in_the_week_is_allowed_only_when_no_earlier_slot_was_due(self):
        scope = window()
        # Friday to Monday at 12:25 in Kathmandu. The UTC date stays the same.
        scope['following'] += 2*DAY
        scope['program']['zone'] = 'Asia/Kathmandu'
        scope['program']['plan'] = dict(days=[5, 1], starts=[None, None, None, '12:25'])
        raw = log(start=START + 2*86400)
        for include_sunday in (False, True):
            mask = 34 + int(include_sunday)
            frame = FRAME[:2] + bytes([mask]) + FRAME[3:9] + bytes([12, 25]) + FRAME[11:]
            if include_sunday:
                scope['program']['plan']['days'].append(0)
                with self.assertRaises(ValueError):
                    check(scope, raw=raw, before=pair(frame), after=pair(frame))
            else:
                self.assertEqual(check(scope, raw=raw, before=pair(frame),
                                       after=pair(frame)).result, 'timing-consistent')

    def test_changed_offset_and_repeated_minutes_stay_inconclusive(self):
        scope = window()
        scope['program']['zone'] = 'America/New_York'
        scope['program']['plan']['starts'][3] = '01:40'
        frame = FRAME[:9] + bytes([1]) + FRAME[10:]
        # Spring changes the offset between occurrences. In autumn the first
        # 01:40 has the expected offset but a second 01:40 makes it ambiguous.
        for month, day, hour, interval in [(3, 14, 6, 23), (11, 6, 5, 24)]:
            target = int(datetime(2027, month, day, hour, 40, tzinfo=timezone.utc).timestamp())
            following = target + interval*3600
            scope.update(target=target*1000, until=(target+960)*1000,
                         releasedBy=(target+962)*1000, following=following*1000)
            with self.assertRaises(ValueError):
                check(scope, raw=log(start=following), before=pair(frame), after=pair(frame))

    def test_release_must_precede_first_request_even_with_later_clock_drift(self):
        # Initial receipt is at -90.3 s, but the request began at -98.7 s.
        first = START*1000 - 98700
        scope = dict(window(), releasedBy=first-1)
        self.assertEqual(check(scope).result, 'timing-consistent')
        with self.assertRaises(ValueError):
            check(dict(scope, releasedBy=first))
        raw = log(row(5, start=START, shift=-1), start=START)
        with self.assertRaises(ValueError):
            check(scope, raw=raw)
        self.assertEqual(check(dict(scope, releasedBy=first-2), raw=raw).points, 3)

    def test_receipt_missing_attempt_manual_override_and_false_idle(self):
        raw = log(start=START)
        with self.assertRaises(ValueError):
            check(proof=receipt(raw + b' '))
        lines = raw.splitlines(keepends=True)
        for i in range(5):
            with self.assertRaises(ValueError):
                check(raw=b''.join(lines[:i] + lines[i+1:]))
        for edit in (dict(row(2, start=START), tag=[89, 1]), row(3, start=START, seconds=840),
                     row(4, start=START, seconds=0), row(5, start=START, end=906000),
                     row(1, start=START, end=1000)):
            with self.assertRaises(ValueError):
                check(raw=log(edit, start=START))


class NearExpiry(unittest.TestCase):
    def setUp(self):
        scope = window()
        self.end = scope['until']
        self.observed = dict(scope=scope, heldFrom=self.end-60_000, heldThrough=self.end-59_950,
                             unheldFrom=self.end, unheldThrough=scope['releasedBy'])

    def compare(self, observations, *, raw=None, after=None):
        raw = log(start=START) if raw is None else raw
        return compare_near_expiry(observations, raw, receipt(raw), before=pair(),
                                   after=pair() if after is None else after)

    def test_near_expiry_is_separate_from_the_original_comparison(self):
        saved = deepcopy(self.observed)
        with patch('socket.socket', side_effect=AssertionError), \
                patch('time.time', side_effect=AssertionError), \
                patch('time.monotonic', side_effect=AssertionError):
            result = self.compare(self.observed)
        self.assertEqual(result.readings, 'held-then-unheld-near-expiry')
        self.assertEqual(result.following, check())
        self.assertEqual(saved, self.observed)
        with self.assertRaises(ValueError):
            check(self.observed)
        with self.assertRaises(ValueError):
            self.compare(saved['scope'])

    def test_revalidate_each_bound_and_its_relation_to_the_release(self):
        at = self.end
        for edits in [dict(heldFrom=at-60_001), dict(heldFrom=at-59_949),
                      dict(heldFrom=at-10, heldThrough=at), dict(unheldFrom=at-1),
                      dict(unheldFrom=at+51), dict(unheldThrough=at+49),
                      dict(heldThrough=at-58_500), dict(scope=None), dict(extra=True)]:
            with self.subTest(edits=edits), self.assertRaises(ValueError):
                self.compare(dict(self.observed, **edits))
        for key in self.observed:
            with self.assertRaises(ValueError):
                self.compare({k: v for k, v in self.observed.items() if k != key})
            if key != 'scope':
                for bad in (True, 1.0*self.observed[key], None, 'unknown'):
                    with self.assertRaises(ValueError):
                        self.compare(dict(self.observed, **{key: bad}))
        for start, end in [(0, 1499), (58_500, 59_999), (0, 1500), (59_950, 60_000),
                           (72_000_000, 72_000_050)]:
            scope = dict(window(), releasedBy=at+end)
            item = dict(self.observed, scope=scope, unheldFrom=at+start, unheldThrough=at+end)
            if end < 60_000 and end-start < 1500:
                self.assertEqual(self.compare(item).following.points, 3)
            else:
                self.assertEqual(check(scope).result, 'timing-consistent')
                with self.assertRaises(ValueError):
                    self.compare(item)

    def test_boundaries_cannot_replace_the_weekly_program_and_complete_trace(self):
        for key, value in [('target', self.end), ('following', START*1000 + DAY),
                           ('releasedBy', self.end + 49), ('until', self.end + 60000)]:
            scope = dict(window(), **{key: value})
            with self.assertRaises(ValueError):
                self.compare(dict(self.observed, scope=scope))
        with self.assertRaises(ValueError):
            self.compare(self.observed, after=pair(FRAME[:-1] + bytes([1])))
        with self.assertRaises(ValueError):
            self.compare(self.observed, raw=log(dict(row(2, start=START), tag=[89, 1]), start=START))

    def test_a_held_request_must_stay_on_one_side_of_the_run_end(self):
        scope = window()
        finish = scope['target'] + 900_000
        # A preset can expire between minute marks.
        scope.update(until=finish+1000, releasedBy=finish+1050)
        sample = dict(scope=scope, heldFrom=finish-50, heldThrough=finish,
                      unheldFrom=finish+1000, unheldThrough=finish+1050)
        with self.assertRaises(ValueError):
            self.compare(sample)
        self.assertEqual(self.compare(dict(sample, heldThrough=finish-1)).following.points, 3)
        later = dict(sample, heldFrom=finish, heldThrough=finish+50)
        self.assertEqual(self.compare(later).following.points, 3)


if __name__ == '__main__':
    unittest.main()
