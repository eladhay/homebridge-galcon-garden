"""Read-only assessment against the existing synthetic Bluetooth peer."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent))
import test_editor_weekly as fixture

REVIEW=['--rain-plan-status']
STATUS=bytes((10,16,0))
PROGRAM=bytes((10,13,0))
FIELD=bytes((10,19,0))
READS=[STATUS,PROGRAM,FIELD,FIELD,PROGRAM,STATUS]
CLEAR=bytes(7)
IDLE=bytes((88,0,0,0,0,64,0))


class RainDevice(fixture.RequestDevice):
    def __init__(self, first, second, fields, **options):
        super().__init__(first=first, second=second, **options)
        self.fields=list(fields)

    def send(self,packet):
        if packet==FIELD:
            self.sent.append(packet)
            return len(packet)
        return super().send(packet)

    def recv(self,size):
        if self.sent[-1]==FIELD:
            row=self.fields.pop(0)
            if isinstance(row,Exception):
                raise row
            return bytes((11,))+row
        return super().recv(size)


class RainReview(unittest.TestCase):
    def setUp(self):
        self.reader=fixture.EditorWeekly()
        self.addCleanup(self.reader.doCleanups)
        self.reader.setUp()
        self.addCleanup(self.reader.tearDown)
        self.reader.status_clock()

    def visit(self,program,fields=(CLEAR,CLEAR),*,line=None,unconfirmed=False,second=None,**kwargs):
        r=self.reader
        r.now=0
        r.sleep.reset_mock()
        r.device=RainDevice(program,program if second is None else second,fields,**kwargs)
        expected='Rain fields clear | '+line if line else None
        with patch.object(fixture,'REQUESTED',(*fixture.REQUESTED,REVIEW)),patch.object(fixture,'READS',READS):
            r.check(args=REVIEW,opened=True,output=expected,unconfirmed=unconfirmed)
        self.assertEqual(r.refresh.call_count,1)
        if expected:
            self.assertEqual(r.device.values,[fixture.SESSION,*READS])
            self.assertGreaterEqual(r.now,2600)

    def test_only_control_reads_are_added(self):
        self.visit(fixture.week(),line=fixture.LINE)
        self.visit(fixture.cycle(),line=fixture.CYCLIC_LINE)

    def test_every_control_position_is_checked_on_both_reads(self):
        for source in (fixture.week(),fixture.cycle()):
            for index in range(7):
                for sample in range(2):
                    fields=[CLEAR,CLEAR]
                    fields[sample]=bytes(index)+bytes([1])+bytes(6-index)
                    with self.subTest(position=index,sample=sample):
                        self.visit(source,fields,unconfirmed=True)
                        self.assertEqual(self.reader.device.values,[fixture.SESSION,*READS[:3+sample]])

    def test_no_output_after_missing_or_changed_evidence(self):
        for value in [bytes(6),bytes(8),TimeoutError()]:
            self.visit(fixture.week(),(CLEAR,value))
        self.visit(fixture.week(),second=fixture.cycle())
        self.visit(fixture.week(),final_status=IDLE[:5]+bytes([60,0]))
        self.visit(fixture.week(),final_status=IDLE[:-1]+bytes([1]),unconfirmed=True)
        self.visit(fixture.week(),status=IDLE[:-1]+bytes([2]),unconfirmed=True)
        self.visit(fixture.cycle(3,3,duration=1))

    def test_short_wait_or_oversleep_cannot_produce_a_match(self):
        for index in range(3):
            for drift in (-50,5000):
                events=[]
                def adjust(seconds):
                    events.append(seconds)
                    self.reader.advance(round(seconds*1000)+(drift if len(events)==index+1 else 0))
                self.reader.sleep.side_effect=adjust
                self.visit(fixture.week())


if __name__=='__main__':
    unittest.main()
