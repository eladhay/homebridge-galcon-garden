"""Fictional observations. No system clock, radio or accessory."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from weekly_progress import WeeklyProgress, Reading

START = 18000
DURATION = 720


def sample(t, *, offset=0, tag=None, left=None, zero=True):
    active = 0 <= t < DURATION
    if left is None:
        left = DURATION - t + offset if active else 0
    if tag is None:
        tag = [89, 0] if active else [88, 0]
    return dict(at=START+t, seconds=left, tag=tag, reservedZero=zero)


def series(*rows):
    trial = WeeklyProgress(START, DURATION)
    for i, row in enumerate(rows, 1):
        trial.add(i, row)
    return trial


class Prefix(unittest.TestCase):
    def refused(self, trial, position, bad, **kw):
        with self.assertRaises(ValueError):
            trial.add(position, bad, **kw)
        # Corrected input cannot resume this failed observation.
        with self.assertRaisesRegex(ValueError, 'closed'):
            trial.add(5, sample(350))

    def test_first_estimate_needs_three_readings_and_no_future_idle(self):
        trial = WeeklyProgress(START, DURATION)
        self.assertEqual(trial.add(1, sample(-120)), Reading('baseline', 0))
        self.assertEqual(trial.add(2, sample(75)), Reading('pending'))
        self.assertEqual(trial.add(3, sample(105)), Reading('pending'))
        self.assertEqual(trial.add(4, sample(135)), Reading('estimate', 585))
        self.assertEqual(trial.add(5, sample(166, offset=2)), Reading('estimate', 556))
        # Receipt time alone cannot say when this check began.
        self.assertEqual(trial.add(6, sample(780)), Reading('idle-receipt'))
        with self.assertRaisesRegex(ValueError, 'closed'):
            trial.add(7, sample(810))

    def test_idle_needs_a_new_request_after_the_latest_estimate(self):
        rows = [sample(-120),sample(5),sample(120,offset=5),sample(180)]
        for finish, began in [(724, None), (730, 724), (730, 725), (730, 731), (1321, 1320)]:
            self.refused(series(*rows), 5, sample(finish),
                         began=None if began is None else START+began)
        self.assertEqual(series(*rows).add(5, sample(730), began=START+726),
                         Reading('idle', 0))

    def test_no_candidate_from_sparse_early_or_missing_information(self):
        self.refused(series(), 1, sample(100))
        self.refused(series(), 1, sample(-601))
        self.refused(series(sample(-15)), 2, sample(-10))
        self.refused(series(sample(-1)), 2, sample(1))
        self.refused(series(sample(-60), sample(90)), 3, sample(119))
        self.refused(series(sample(-60), sample(90), sample(220)), 4, sample(780))
        self.refused(series(sample(-60)), 2, sample(90), began=START-1)
        self.refused(series(sample(-60), sample(90)), 3, sample(150), began=START+89)
        trial = series(sample(-600),sample(60),sample(90))
        self.assertEqual(trial.add(4, sample(120)), Reading('estimate', 600))

    def test_unchanged_global_finish_envelope_and_planned_limits(self):
        for offset in [-30, 30]:
            rows = [sample(-240), sample(90,offset=offset), sample(170,offset=offset)]
            result = series(*rows).add(4, sample(260,offset=offset))
            self.assertEqual(result, Reading('estimate', 460+offset))
        for offset in [-31, 31]:
            self.refused(series(sample(-120)), 2, sample(60,offset=offset))
        self.refused(series(sample(-100),sample(60),sample(90,offset=3)), 4, sample(120,offset=6))
        self.refused(series(sample(-3)), 2, sample(30,offset=-10))
        self.refused(series(sample(-60)), 2, sample(5,offset=6))

    def test_no_recovery_from_loss_drift_manual_or_wrong_mode(self):
        rows = [sample(-80), sample(90), sample(120), sample(150)]
        bad = [None, {}, sample(100),sample(150),sample(180,left=570),sample(180,left=571),
               sample(180,left=0),sample(180,left=True),sample(180,tag=[89,1]),
               sample(180,tag=[91,0]),sample(180,tag=[89,False]),sample(180,zero=1),
               sample(180,offset=6),sample(180,left=0,tag=[88,0]),sample(720,left=1,tag=[89,0])]
        for row in bad:
            with self.subTest(row=row):
                self.refused(series(*rows), 5, row)
        for n in [True, 4, 6, 5.0]:
            self.refused(series(*rows), n, sample(180))

    def test_mutating_an_earlier_input_cannot_change_a_later_result(self):
        a = sample(50)
        trial = series(sample(-100), a, sample(150))
        a['tag'][0] = 17
        a['at'] += 2000
        a['seconds'] = 0
        self.assertEqual(trial.add(4,sample(210)), Reading('estimate',510))

    def test_frames_use_only_checked_fields(self):
        for omitted in range(256):
            trial = WeeklyProgress(START, DURATION)
            def frame(i, t, minutes):
                tag = 89 if minutes else 88
                packet = bytes([tag, 0, 0, minutes, 0, omitted, 0])
                return trial.add_frame(i, START+t, packet, began=START+t-2)
            self.assertEqual(frame(1,-45,0), Reading('baseline',0))
            self.assertEqual(frame(2,60,11), Reading('pending'))
            self.assertEqual(frame(3,120,10), Reading('pending'))
            self.assertEqual(frame(4,180,9), Reading('estimate',540))
            self.assertEqual(frame(5,750,0), Reading('idle',0))

    def test_invalid_frame_ends_the_series(self):
        ok = bytes([89, 0, 0, 9, 0, 0, 0])
        for value in [ok[:-1], ok+b'!', bytearray(ok), None, bytes(7)] + [
            ok[:i]+bytes([byte])+ok[i+1:] for i, byte in
            [(0,88),(1,1),(2,24),(3,60),(4,60),(6,1)]]:
            trial = series(sample(-100),sample(60),sample(90))
            with self.assertRaises(ValueError):
                trial.add_frame(4, START+180, value)
            with self.assertRaisesRegex(ValueError, 'closed'):
                trial.add_frame(4, START+180, ok)

    def test_bounds_and_clock_types(self):
        for start, duration in [(0,60),(0,10860),(1,900),(True,900),(0,900.0),
                                (2**53,900),(0,121)]:
            with self.assertRaises(ValueError):
                WeeklyProgress(start, duration)
        self.refused(series(), 1, sample(-90), began=True)
        self.refused(series(), 1, sample(-90,tag=[88,1]))
        self.refused(series(), 1, dict(sample(-90),at=0.0))
        self.refused(series(), 1, dict(sample(-90),other=None))


if __name__ == '__main__':
    unittest.main()
