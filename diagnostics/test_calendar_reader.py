"""Synthetic observations for the pilot read-only display."""
from pathlib import Path
import itertools,sys,unittest
sys.path.insert(0,str(Path(__file__).resolve().parent))
from calendar_reader import cycle_days_estimate, weekly_estimate, weekly_observation
from schedule_evidence import WEEK, weekday_bits

def fixture(mask=127,minutes=23,times=((6,17),)):
    return bytes([0,minutes,mask]+[n for pair in times for n in pair]+
                 [255,0]*(4-len(times))+[0]*9)

bits=tuple(range(7))


class CycleDaysTests(unittest.TestCase):
    @staticmethod
    def record(code=1, days=4, hour=8, minutes=23, row=4):
        times = [(255, 0)] * 4
        times[row - 1] = (hour, 0)
        return fixture(0, minutes, times)[:11] + bytes((code, days, 0, hour)) + bytes(5)

    def test_only_compared_combinations_return_a_number(self):
        for code, days in ((0, 3), (1, 3), (1, 4), (1, 6)):
            for hour, minutes in ((1, 1), (8, 23), (23, 59)):
                frame = self.record(code, days, hour, minutes)
                count = cycle_days_estimate((frame, frame))
                self.assertIs(type(count), int)
                self.assertEqual(count, days)
                with self.assertRaises(ValueError):
                    weekly_estimate((frame, frame), day_bits=bits)

    def test_pair_and_all_fields_are_checked(self):
        f = self.record()
        for bad in (f, (f,), [f, f], (f, f, f), (f, bytearray(f)), (f, self.record(1, 6)),
                    (f, self.record(minutes=24)), (f, self.record(hour=9))):
            with self.assertRaises(ValueError):
                cycle_days_estimate(bad)
        for bad in (f[:-1], f+b'\x00', bytes(20), fixture(), self.record(hour=0),
                    self.record(hour=24), self.record(0, 4), self.record(0, 6),
                    self.record(2, 3), self.record(1, 5), self.record(minutes=0),
                    self.record(minutes=60), *(self.record(row=n) for n in (1, 2, 3))):
            with self.assertRaises(ValueError):
                cycle_days_estimate((bad, bad))
        # Any one-field change other than a supported duration or day count
        # must fail. This includes an hours-like extension and stale rows.
        for offset in range(20):
            if offset in (1, 12):
                continue
            changed = f[:offset] + bytes((f[offset] ^ 1,)) + f[offset+1:]
            with self.subTest(offset=offset), self.assertRaises(ValueError):
                cycle_days_estimate((changed, changed))


class WeeklyObservationTests(unittest.TestCase):
    def test_calibrated_pair(self):
        def pair(mask):
            return (fixture(mask),) * 2
        edits=[(('Mon','Wed','Fri'),pair(42)),(('Sun','Wed','Thu'),pair(25)),
               (('Sun','Mon','Tue'),pair(7))]
        order=weekday_bits(pair(127),edits,(WEEK[1:],pair(126)),pair(127))
        estimate=weekly_estimate(pair(81),day_bits=order)
        self.assertEqual(estimate['days'],[0,4,6])
        self.assertEqual(estimate['minutes'],23)
        self.assertEqual(estimate['starts'],['06:17',None,None,None])
        for bad in ((fixture(9),fixture(10)),(fixture(),), (fixture(times=((7,0),(9,0))),)*2):
            with self.assertRaises(ValueError):
                weekly_estimate(bad,day_bits=order)
        with self.assertRaises(ValueError):
            weekly_observation(fixture(),day_bits=order,start_counts=(True,))

    def test_each_mask_and_permuted_mapping(self):
        for order in [bits,(6,0,1,2,3,4,5),bits[::-1]]:
            for mask in range(1,128):
                wanted=[i for i in range(7) if mask & (1<<order[i])]
                observed=weekly_observation(fixture(mask=mask),day_bits=order)
                self.assertEqual(observed,dict(mode='weekly',minutes=23,days=wanted,starts=['06:17',None,None,None]))
    def test_malformed_or_unconfirmed(self):
        original=fixture()
        for sample in (original[:-1],bytearray(original),bytes(20),fixture(mask=128),fixture(mask=0),
                       fixture(minutes=60),fixture(minutes=0),fixture(times=()),
                       fixture(times=((255,4),)),fixture(times=((24,0),)),fixture(times=((0,60),)),
                       bytes([1])+original[1:],fixture(times=((8,0),(10,0)))):
            with self.assertRaises(ValueError):
                weekly_observation(sample,day_bits=bits)
        for i in range(11,20):
            with self.assertRaises(ValueError):
                weekly_observation(original[:i]+b'\x01'+original[i+1:],day_bits=bits)
        for unknown in (None,bits[1:],tuple([0]+list(bits[:-1])),(False,)+bits[1:]):
            with self.assertRaises(ValueError):
                weekly_observation(original,day_bits=unknown)
    def test_multi_start_and_overlap(self):
        for n in range(1,5):
            for rows in itertools.combinations(range(4),n):
                times=[(i+1,i+3) if i in rows else (255,0) for i in range(4)]
                sample=weekly_observation(fixture(times=times),day_bits=bits,start_counts=(n,))
                self.assertEqual(sample['starts'],['%02d:%02d'%(i+1,i+3) if i in rows else None for i in range(4)])
        for times in [((8,0),(8,10)),((23,50),(0,7)),((9,15),(9,15))]:
            with self.assertRaisesRegex(ValueError,'overlap'):
                weekly_observation(fixture(mask=65,times=times),day_bits=bits,start_counts=(2,))
if __name__=='__main__':
    unittest.main()
