"""All events are synthetic. No Bluetooth sockets."""
from pathlib import Path
from contextlib import nullcontext,redirect_stdout
from io import StringIO
from types import SimpleNamespace
import json,struct,sys,unittest,socket
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'setup'))
import find_timer as D

pack=struct.pack
name=b'GL7001A--'+b'B'*7
sibling=b'GL7001A--'+b'A'*7
def field(tag,body):
    return bytes([len(body)+1,tag])+body
def report(raw=None,addr=None,mode=1,flags=0):
    if addr is None:addr=bytes([193,2,8,3,4,129])
    if raw is None:raw=field(7,D.SERVICE)+field(9,name)
    return addr[::-1]+pack('<BbIH',mode,-72,flags,len(raw))+raw
def packet(kind,body=b'',idx=0):
    return pack('<HHH',kind,idx,len(body))+body

class Radio:
    def __init__(self,events=None,powered=513,fail=0):
        self.events=events or []
        self.sent=[]
        self.replies=[]
        self.mask=powered
        self.fail=fail
    def settimeout(self,n):
        assert 0<n<=4 or n<=12
    def send(self,p):
        op,adapter,n=struct.unpack_from('<HHH',p)
        assert adapter==0 and n==len(p)-6
        assert op in (4,58,36)
        self.sent.append(op)
        if op==4:payload=bytes(9)+pack('<II',513,self.mask)+bytes(263)
        elif op==58:
            assert p[6:]==bytes([6,127,1,0])+D.SERVICE
            payload=D.LE
        else:
            assert p[6:]==D.LE
            payload=D.LE
        self.replies.append(packet(1,pack('<HB',op,int(self.fail==op))+payload))
        if op==58:self.replies.extend(self.events)
        return len(p)
    def recv(self,size):
        if not self.replies:raise socket.timeout()
        out=self.replies.pop(0)
        if isinstance(out,Exception):raise out
        return out

class Discovery(unittest.TestCase):
    def test_random_part_needs_at_least_one_set_and_one_clear_bit(self):
        base=bytes([192])+bytes(5)
        self.assertFalse(D.candidate(report(addr=base,mode=2))[2])
        self.assertTrue(D.candidate(report(addr=base,mode=1))[2])
        self.assertTrue(D.candidate(report(addr=base[:-1]+b'\x01',mode=2))[2])

    def test_selection_preserves_last_available_sighting_for_each_timer(self):
        other=report(field(9,sibling)+field(7,D.SERVICE),bytes([199])*6)
        radio=Radio([packet(18,b) for b in (report(),other,report(),report(flags=4))])
        with patch.object(D.time,'time',side_effect=[1000,1002,1004,1006]):
            options=D.find(radio)
        with patch.object(D.time,'time',return_value=1060):
            self.assertEqual(D.proposed(options,name.decode())['seenAt'],1004)
            self.assertEqual(D.proposed(options,sibling.decode())['seenAt'],1002)
        for when in (1003,1094):
            with patch.object(D.time,'time',return_value=when):
                with self.assertRaisesRegex(ValueError,'selection-expired'):
                    D.proposed(options,name.decode())

    def test_late_advertisement_cannot_be_selected_and_our_scan_is_released(self):
        radio=Radio([packet(18,report())])
        receive=radio.recv
        with patch.object(D.time,'monotonic',return_value=0) as clock:
            def delayed(size):
                msg=receive(size)
                if msg[0]==18:clock.return_value=12
                return msg
            radio.recv=delayed
            self.assertEqual(D.find(radio),{})
        self.assertEqual(radio.sent,[4,58,36])

    def test_request_deadline_includes_send_and_receive(self):
        for blocking in ('send','recv'):
            radio=Radio()
            original=getattr(radio,blocking)
            with patch.object(D.time,'monotonic',return_value=0) as clock:
                def late(value):
                    result=original(value)
                    clock.return_value=4
                    return result
                setattr(radio,blocking,late)
                with self.assertRaises(socket.timeout):D.find(radio)
            self.assertEqual(radio.sent,[4])

    def test_late_start_ack_only_authorizes_cleanup_of_confirmed_ownership(self):
        for failed in (False,True):
            radio=Radio(fail=58 if failed else 0)
            receive=radio.recv
            with patch.object(D.time,'monotonic',return_value=0) as clock:
                def delayed(size):
                    msg=receive(size)
                    if radio.sent[-1]==58:clock.return_value=4
                    return msg
                radio.recv=delayed
                with self.assertRaises(socket.timeout):D.find(radio)
            self.assertEqual(radio.sent,[4,58] if failed else [4,58,36])

    def test_late_end_event_does_not_cause_a_second_stop(self):
        radio=Radio([packet(19,D.LE+b'\0')])
        receive=radio.recv
        with patch.object(D.time,'monotonic',return_value=0) as clock:
            def delayed(size):
                msg=receive(size)
                if msg[0]==19:clock.return_value=12
                return msg
            radio.recv=delayed
            self.assertEqual(D.find(radio),{})
        self.assertEqual(radio.sent,[4,58])

    def test_exact_model_service_and_properties_in_one_report(self):
        valid=field(9,name)+field(7,D.SERVICE)
        self.assertEqual(D.advertised(valid),name.decode())
        self.assertEqual(D.advertised(field(6,bytes(16)+D.SERVICE)+field(9,name)),name.decode())
        self.assertEqual(D.advertised(field(0x21,D.SERVICE)+field(9,name)),name.decode())
        for bad in [valid[:-1],valid+field(9,name),valid+b'\x00\x05',field(9,name),field(7,D.SERVICE),
                    field(8,name)+field(7,D.SERVICE),field(9,name)+field(7,D.SERVICE+b'\x00'),
                    field(9,name.replace(b'7001',b'9001'))+field(7,D.SERVICE)]:
            self.assertIsNone(D.advertised(bad))
    def test_unusable_addresses_and_non_connectable(self):
        for addr in [bytes(6),b'\xff'*6]:
            self.assertFalse(D.candidate(report(addr=addr))[2])
        for args in [{'mode':2,'addr':bytes([20])*6},{'flags':4}]:
            self.assertFalse(D.candidate(report(**args))[2])
        self.assertTrue(D.candidate(report(mode=2))[2])
        self.assertIsNone(D.candidate(report(mode=0)))
        self.assertIsNone(D.candidate(report()[:-1]))
    def test_unambiguous_selection_and_address_round_trip(self):
        x=D.candidate(report())
        y=D.candidate(report(field(9,sibling)+field(7,D.SERVICE),bytes([199])*6))
        options=D.choices([x,x,y])
        self.assertEqual(len(options),2)
        answer=D.proposed(options,name.decode())
        self.assertEqual(bytes.fromhex(answer['address'].replace(':','')),report()[:6][::-1])
        self.assertEqual(answer['addressType'],'public')
        self.assertEqual(set(answer),{'address','addressType','name','seenAt'})
        with self.assertRaises(ValueError):D.proposed(options,'unknown')
    def test_collision_excludes_even_a_weaker_or_unavailable_device(self):
        x=D.candidate(report())
        for y in [D.candidate(report(addr=bytes([207])*6)),D.candidate(report(flags=4,addr=bytes([202])*6)),
                  D.candidate(report(field(9,sibling)+field(7,D.SERVICE)))]:
            with self.assertRaisesRegex(ValueError,'ambiguous'):D.choices([x,y])
    def test_scan_ignores_unrelated_events_and_stops_its_own_discovery(self):
        radio=Radio([packet(18,report(),1),packet(19,b'junk'),packet(18,b''),packet(18,report())])
        self.assertEqual(len(D.find(radio)),1)
        self.assertEqual(radio.sent,[4,58,36])
    def test_early_end_without_a_match_never_stops_twice(self):
        radio=Radio([packet(19,D.LE+b'\0')])
        with self.assertRaisesRegex(ValueError,'early-stop'):D.find(radio)
        self.assertEqual(radio.sent,[4,58])
    def test_failure_to_start_never_stops_foreign_discovery(self):
        radio=Radio(fail=58)
        with self.assertRaisesRegex(ValueError,'permission-or-busy'):D.find(radio)
        self.assertEqual(radio.sent,[4,58])
        off=Radio(powered=0)
        with self.assertRaisesRegex(ValueError,'radio-off'):D.find(off)
        self.assertEqual(off.sent,[4])
    def test_release_even_on_cancel_or_error(self):
        broken=Radio([OSError('sample')])
        with self.assertRaises(OSError):D.find(broken)
        self.assertEqual(broken.sent,[4,58,36])
        radio=Radio()
        with self.assertRaisesRegex(ValueError,'cancelled'):D.find(radio,lambda:len(radio.sent)>=2)
        self.assertEqual(radio.sent,[4,58,36])
        radio=Radio([packet(18,report())],fail=36)
        with self.assertRaisesRegex(ValueError,'permission-or-busy'):D.find(radio)
    def test_no_channel_on_implicit_execution(self):
        with patch.object(D,'channel',side_effect=AssertionError),patch.object(sys,'argv',['tool']):
            with redirect_stdout(StringIO()) as out:D.main()
            self.assertIn('No discovery started',out.getvalue())
class TerminalScan(unittest.TestCase):
    def scan(self,forward,events,reason=None):
        # Exercise both terminal entry points. No real terminal, adapter or
        # descriptor 3. The clock advances only as the scripted events arrive.
        tty=SimpleNamespace(isatty=lambda:True)
        args=['find_timer.py','--find']+(['--to-status'] if forward else [])
        system=SimpleNamespace(argv=args,platform='linux',stdin=tty,stdout=tty,
            flags=SimpleNamespace(isolated=True,no_site=True),path=sys.path.copy())
        host=SimpleNamespace(regular_account=lambda:True,check=lambda:{'result':'check-discovery'})
        radio=Radio([data for _,data in events])
        times=iter(at for at,_ in events)
        clock=[0]
        recv=radio.recv
        def answer(question):
            if 'FIND' in question:
                self.assertEqual('--from-scanner' in output.getvalue(),not forward)
                return 'FIND'
            return name.decode()
        def receive(size):
            if not radio.replies:clock[0]=12
            data=recv(size)
            if data[0] in (18,19):clock[0]=next(times)
            return data
        with patch.object(D,'sys',system),patch.dict(sys.modules,{'check_host':host}), \
             patch.object(D.os,'getuid',return_value=1000),patch.object(D.os,'geteuid',return_value=1000), \
             patch.dict(D.os.environ,{'GARDEN_SETUP_END_MS':'1090000'}), \
             patch.object(Path,'glob',return_value=[Path('hci0')]), \
             patch.object(D.time,'monotonic',side_effect=lambda:clock[0]), \
             patch.object(D.time,'time',side_effect=lambda:1000+clock[0]), \
             patch.object(D,'channel',return_value=nullcontext(radio)),patch.object(radio,'recv',receive), \
             patch.object(D.socket,'socket') as socket_call,redirect_stdout(StringIO()) as output, \
             patch('builtins.input',side_effect=answer) as prompt:
            pipe=socket_call.return_value.__enter__.return_value
            pipe.family,pipe.type=socket.AF_UNIX,socket.SOCK_STREAM
            pipe.getsockname.return_value=pipe.getpeername.return_value=''
            if reason:
                with self.assertRaisesRegex(ValueError,reason):D.main()
                self.assertEqual(prompt.call_count,1)
                self.assertNotIn(name.decode(),output.getvalue())
                self.assertNotIn('seenAt',output.getvalue())
                pipe.sendall.assert_not_called()
            else:
                D.main()
                if forward:
                    pipe.sendall.assert_called_once()
                    line=pipe.sendall.call_args[0][0].decode('ascii')
                    self.assertNotIn('seenAt',output.getvalue())
                else:
                    socket_call.assert_not_called()
                    line=output.getvalue().splitlines()[-1]
                expected=dict(name=name.decode(),address=report()[:6][::-1].hex(':').upper(),
                              addressType='public',seenAt=1001)
                self.assertEqual(line,json.dumps(expected,separators=(',',':')))
        return radio.sent

    def test_standalone_checks_direct_access_before_asking_for_a_search(self):
        tty=SimpleNamespace(isatty=lambda:True)
        system=SimpleNamespace(argv=['find_timer.py','--find'],platform='linux',stdin=tty,stdout=tty,
            flags=SimpleNamespace(isolated=True,no_site=True),path=sys.path.copy())
        for result,reason in [('selection-needed','BlueZ'),('radio-unavailable','access result')]:
            with self.subTest(result=result), patch.object(D,'sys',system), \
                 patch.dict(sys.modules,{'check_host':SimpleNamespace(regular_account=lambda:True,
                       check=lambda:{'result':result})}), \
                 patch.object(D.os,'getuid',return_value=1000),patch.object(D.os,'geteuid',return_value=1000), \
                 patch.object(D,'select_timer') as prompt,patch.object(D,'channel') as radio, \
                 redirect_stdout(StringIO()) as output:
                with self.assertRaisesRegex(SystemExit,reason):
                    D.run(D.main)
                self.assertEqual(output.getvalue(),'')
                prompt.assert_not_called()
                radio.assert_not_called()

    def test_no_terminal_selection_from_an_early_end_or_late_collision(self):
        first=(1,packet(18,report()))
        for forward in (False,True):
            with self.subTest(forward=forward):
                # A normal kernel LE discovery can end at 10.24 s, before
                # the complete observation window needed for selection.
                for seconds in (10.24,11.999):
                    early=(seconds,packet(19,D.LE+b'\0'))
                    self.assertEqual(self.scan(forward,[first,early],'early-stop'),[4,58])
                conflict=(11.999,packet(18,report(addr=bytes([207])*6,flags=4)))
                self.assertEqual(self.scan(forward,[first,conflict],'ambiguous'),[4,58,36])

    def test_deadline_event_cannot_renew_the_sighting_or_stop_twice(self):
        first=(1,packet(18,report()))
        for forward in (False,True):
            with self.subTest(forward=forward):
                self.assertEqual(self.scan(forward,[first,(12,packet(19,D.LE+b'\0'))]),[4,58])
                self.assertEqual(self.scan(forward,[first,(12,packet(18,report()))]),[4,58,36])

class GuidedSelection(unittest.TestCase):
    @patch.object(D.time,'time',return_value=1000)
    def test_no_search_after_shared_cutoff(self,_clock):
        for end in ('','-1','INVALID','999999','1000000'):
            with patch.dict(D.os.environ,{'GARDEN_SETUP_END_MS':end}),redirect_stdout(StringIO()), \
                 patch('builtins.input',side_effect=AssertionError('expired before prompt')):
                with self.assertRaises(ValueError):
                    D.select_timer(lambda _:self.fail('unexpected scan'),'test',True)

    def test_both_selection_limits(self):
        # Confirm at +29 s, spend 12 s searching. The 90 s launch limit
        # wins over the 60 s identifier window. Neither endpoint is inclusive.
        for initial,returned in ((29,90),(29,96),(0,72)):
            clock=[0]
            def answer(prompt):
                clock[0]=initial if 'FIND' in prompt else returned
                return 'FIND' if 'FIND' in prompt else name.decode()
            def search(cancelled):
                clock[0]+=12
                return {name.decode():((bytes(6),'public'),1000)}
            with patch.dict(D.os.environ,{'GARDEN_SETUP_END_MS':'1090000'}), \
                 patch.object(D.time,'time',return_value=1000), \
                 patch.object(D.time,'monotonic',side_effect=lambda:clock[0]), \
                 patch('builtins.input',side_effect=answer),redirect_stdout(StringIO()), \
                 patch.object(D,'proposed',side_effect=AssertionError('late handoff')):
                with self.assertRaisesRegex(ValueError,'selection-expired'):
                    D.select_timer(search,'test',True)

    def test_expiry_before_and_after_discovery_start(self):
        for during,expected in ((D.READ,[D.READ]),(D.START,[D.READ,D.START,D.STOP])):
            radio=Radio()
            clock=[0]
            recv=radio.recv
            def delayed(size):
                if radio.sent[-1]==during:
                    clock[0]=1
                return recv(size)
            with patch.dict(D.os.environ,{'GARDEN_SETUP_END_MS':'1001000'}), \
                 patch.object(D.time,'time',return_value=1000), \
                 patch.object(D.time,'monotonic',side_effect=lambda:clock[0]), \
                 patch.object(radio,'recv',side_effect=delayed), \
                 patch('builtins.input',return_value='FIND'),redirect_stdout(StringIO()):
                with self.assertRaisesRegex(ValueError,'selection-expired'):
                    D.select_timer(lambda stop:D.find(radio,stop),'test',True)
                self.assertEqual(radio.sent,expected)

    def test_no_late_search_or_implicit_consent(self):
        for answer,elapsed in [('FIND',30),('FIND',101),('find',1),('',0)]:
            clock=[0]
            def respond(prompt):
                clock[0]=elapsed
                return answer
            with patch('builtins.input',side_effect=respond),redirect_stdout(StringIO()), \
                 patch.dict(D.os.environ,{'GARDEN_SETUP_END_MS':'1090000'}), \
                 patch.object(D.time,'time',return_value=1000), \
                 patch.object(D.time,'monotonic',side_effect=lambda:clock[0]):
                with self.assertRaises(ValueError):
                    D.select_timer(lambda _: self.fail('unexpected scan'),'test',True)

    def test_no_search_with_invalid_output_channel(self):
        with patch.object(sys,'argv',['find_timer.py','--find','--to-status']), \
             patch.object(D.socket,'socket',side_effect=OSError), \
             patch('builtins.input',side_effect=AssertionError('unexpected prompt')):
            with self.assertRaises(OSError):
                D.to_status()

if __name__=='__main__':unittest.main()
