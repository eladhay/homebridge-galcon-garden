"""Synthetic ATT packets. These are not captures of the owner's timer."""
import struct
import sys
import time
import unittest
from pathlib import Path

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import read_status
from read_status import SERVICE, select_one, read_once
pack = struct.pack
def key(n):
    return bytes.fromhex(('e868%04x'%n)+'9c4b11e4b5f70002a5d5c51b')[::-1]
class Peer:
    def __init__(self,reply=b'\x0b\x98\0\0\0\0\x47\0',wrong=False):
        self.sent=[]
        self.reply=reply
        self.wrong=wrong
    def settimeout(self,t):assert 0<t<=5
    def send(self,p):
        assert p[0] in (8,16,10)
        self.sent.append(p)
        return len(p)
    def recv(self,n):
        p=self.sent[-1]
        if p[0]==10:
            assert p==b'\x0a\x10\0'
            return self.reply
        op,start,stop,u=struct.unpack('<BHHH',p)
        if op==16:
            assert u==0x2800 and stop==65535
            if start==1:return bytes.fromhex('11 06 0100 0500 0018 0600 0a00 0118')
            i=(start-11)//20+1
            return b'\x11\x14'+pack('<HH',start,65535 if i==4 else start+19)+key(i*256)
        assert u==0x2803
        for i,group in enumerate(((14,18,14),(12,18,12),(12,18),(14,18)),1):
            for j,props in enumerate(group,1):
                h=11+(i-1)*20+3*j-2
                if not start<=h<=stop:continue
                if self.wrong and i==4 and j==2:props=16
                return b'\x09\x15'+pack('<HBH',h,props,h+1)+key(i*256+j)
        return b'\x01\x08'+pack('<H',start)+b'\x0a'

def advertised(name='GL7001A--ABC1234'):
    text = name.encode('ascii')
    return b'\x11\x07' + SERVICE + bytes([len(text)+1,9]) + text

class ReaderTests(unittest.TestCase):
    expected = 'GL7001A--ABC1234'
    def test_single_match(self):
        report=(b'one',advertised(),True)
        self.assertEqual(select_one([report,report],self.expected),b'one')

    def test_wrong_name_or_incomplete_frame(self):
        for payload in (advertised('GL7001A--AAAAAAA'),advertised()[:-1],
                        advertised()[:18],advertised()[18:],
                        advertised().replace(b'\x11\x09',b'\x11\x08'),
                        advertised()+b'\x02\x09!'):
            with self.assertRaisesRegex(ValueError,'missing'):
                select_one([(b'one',payload,True)],self.expected)
        with self.assertRaisesRegex(ValueError,'missing'):
            select_one([(b'one',advertised()[:18],True),
                        (b'one',advertised()[18:],True)],self.expected)
        with self.assertRaisesRegex(ValueError,'name-format'):
            select_one([], 'GL7001A')

    def test_ambiguous_or_unavailable(self):
        with self.assertRaisesRegex(ValueError,'ambiguous'):
            select_one([(b'a',advertised(),True),(b'b',advertised(),False)],self.expected)
        with self.assertRaisesRegex(ValueError,'unavailable'):
            select_one([(b'a',advertised(),False)],self.expected)

    def test_exactly_one_read(self):
        p=Peer(b'\x0b'+bytes(7))
        result=read_once(p)
        self.assertEqual((result['matches'],result['chars'],result['size']),(4,10,7))
        self.assertTrue(result['all_zero'])
        self.assertFalse(result['verified'] or result['valid_shape'])
        self.assertNotIn('candidate_on',result)
        self.assertEqual([x for x in p.sent if x[0] not in (8,16)],[b'\x0a\x10\0'])

    def test_mismatch_aborts_before_read(self):
        p=Peer(wrong=True)
        with self.assertRaisesRegex(ValueError,'characteristic-mismatch'):
            read_once(p)
        self.assertFalse(any(q[0]==10 for q in p.sent))

    def test_denied_stops(self):
        p=Peer(b'\x01\x0a\x10\0\x05')
        with self.assertRaisesRegex(ValueError,'att-denied'):
            read_once(p)
        self.assertEqual(sum(q[0]==10 for q in p.sent),1)

    def test_malformed_or_unrelated(self):
        for reply in (b'',bytes(24),b'\x1b\x10\x00\x01',b'\x01\x12\x10\0\x05'):
            with self.assertRaises(ValueError):
                read_once(Peer(reply))
        for raw in (b'?',bytes(22),bytes([1,1,0,0,0,0,0])):
            result=read_once(Peer(b'\x0b'+raw))
            self.assertFalse(result['verified'] or result['valid_shape'])

    def test_separate_read_results(self):
        # A plausible duration cannot establish that the sample is fresh.
        r=read_once(Peer(b'\x0b'+bytes([1,1,0,1,56,0,0])))
        self.assertEqual(r['candidate_seconds'],116)
        self.assertFalse(r['verified'])
        self.assertNotIn('candidate_seconds',read_once(Peer(b'\x0b'+bytes(7))))

    def test_nonzero_tail_cannot_describe_a_valve_or_countdown(self):
        for prefix in ((88,0,0,0,0), (89,1,0,1,0), (89,0,0,0,9)):
            for opaque, tail in ((0,1), (255,255)):
                peer=Peer(b'\x0b'+bytes((*prefix,opaque,tail)))
                report=read_once(peer)
                self.assertFalse(report['valid_shape'] or report['verified'])
                self.assertFalse(any(key.startswith('candidate_') for key in report))
                self.assertEqual([p for p in peer.sent if p[0]==10],[b'\x0a\x10\0'])

    def test_only_an_exact_status_prefix_with_an_unexpected_tail_has_its_own_refusal(self):
        raw=bytes((88,0,0,0,0,37,219))
        others=[raw[:i]+bytes([raw[i]^1])+raw[i+1:] for i in range(5)]
        for status in [raw,raw[:-1],raw+b'\x00',*others]:
            peer=Peer(b'\x0b'+status)
            with self.assertRaisesRegex(ValueError,'^busy$') as caught:
                read_status.read_weekly(peer,day_bits=tuple(range(7)))
            self.assertIs(type(caught.exception),read_status.UnconfirmedStatus if status==raw else ValueError)
            self.assertEqual([p for p in peer.sent if p[0]==10],[b'\x0a\x10\0'])

if __name__=='__main__':
    unittest.main()
