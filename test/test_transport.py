"""Synthetic peer for the same Linux controller worker used by Homebridge."""
import struct,sys,unittest
from pathlib import Path
from unittest.mock import patch
base=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(base),str(base/'diagnostics')]
from test_read import Peer,key
from transport import Timer,manual,decode,STOP
IDLE=bytes([88,0,0,0,0,70,0])
MANUAL=bytes([89,1,0,0,56,70,0])
REQ=bytes([18,33,0,1,2])
CLOSE=bytes([18,19,0,1,0,0,0,0,0,0])
OPEN=bytes([18,19,0,0,3,0,0,1,0,0])
class Link(Peer):
    status=IDLE
    deny=False
    ctl=bytes(7)
    blocking=True
    def setblocking(self,enabled):self.blocking=enabled
    def settimeout(self,seconds):
        self.blocking=True
        super().settimeout(seconds)
    # A search for declarations can span adjacent services. Keep a complete
    # attribute table so the fixture also detects a missed or misplaced entry.
    declarations = [(11+n*20+1+j*3, flags, 256*(n+1)+j+1)
                    for n,group in enumerate(((14,18,14),(12,18,12),(12,18),(14,18)))
                    for j,flags in enumerate(group)]
    def send(self,p):
        if p[0]==18 or p==bytes([10,19,0]):
            assert p in (REQ,OPEN,CLOSE,bytes([10,19,0]))
            self.sent.append(p)
            return len(p)
        return super().send(p)
    def recv(self,n):
        p=self.sent[-1]
        if p[0]==8:
            _,lo,hi,u=struct.unpack('<BHHH',p)
            assert u==0x2803
            for h,flags,k in sorted(self.declarations):
                if lo<=h<=hi:
                    if self.wrong and k==1026:flags=16
                    return b'\x09\x15'+struct.pack('<HBH',h,flags,h+1)+key(k)
            return b'\x01\x08'+struct.pack('<H',lo)+b'\x0a'
        if p==bytes([10,19,0]):return b'\x0b'+self.ctl
        if p[0]==10:return b'\x0b'+self.status
        if p[0]==18:
            if self.deny:return b'\x01\x12\x10\x00\x05'
            if p==OPEN:self.status=MANUAL
            if p==CLOSE:self.status=IDLE
            return bytes([19])
        return super().recv(n)
    def writes(self):return [x for x in self.sent if x[0]==18]

class Gapped(Link):
    # Four vendor primaries, three unused ranges and a finite last group.
    # Synthetic handles. Each declaration still takes its own 23-byte reply.
    def __init__(self):
        super().__init__()
        self.declarations=[(h+3*((h-11)//20),flags,k) for h,flags,k in Link.declarations]
    def send(self,p):
        if p==bytes([18,36,0,1,2]):
            self.sent.append(p)
            return len(p)
        return super().send(p)
    def recv(self,n):
        packet=self.sent[-1]
        if packet[0]!=16:return super().recv(n)
        start=int.from_bytes(packet[1:3],'little')
        if start==1:return super().recv(n)
        for group,lo in enumerate((11,34,57,80),1):
            if lo>=start:return b'\x11\x14'+struct.pack('<HH',lo,lo+19)+key(256*group)
        return b'\x01\x10'+packet[1:3]+b'\x0a'

def linux_status(data=b'CapEff:\t0\nCapPrm:\t0\n'):
    import io
    def reader(path,*args,**kwargs):
        if path=='/proc/self/status':
            if isinstance(data,OSError):raise data
            return io.BytesIO(data)
        return open(path,*args,**kwargs)
    return patch('transport.open',create=True,side_effect=reader)

def pipe_worker(mode):
    # Child process only. Real framing, profile, Timer and commands, synthetic peer.
    import os
    import transport
    def deny(event,args):
        if event.startswith('socket.'):
            raise AssertionError('Test tried to use a real socket')
    sys.addaudithook(deny)
    assert mode in ('matched','drift') and __debug__
    assert os.path.samestat(os.fstat(3),os.stat(transport.__file__))
    rd,wr=os.pipe()
    peer=Link()
    peer.fileno=lambda:rd  # Always quiet while serve() waits for the next line.
    peer.settle=lambda _:None
    def timer(link,allowed,maximum):
        assert link is peer and allowed is True and maximum==60
        return Timer(link,allowed,300 if mode=='drift' else maximum)
    try:
        with patch('transport.sys.platform','linux'),patch('transport.os.geteuid',return_value=1000), \
             linux_status(),patch('transport.socket.AF_BLUETOOTH',31,create=True), \
             patch('transport.socket.socket') as sock,patch('transport.connect_once') as opened, \
             patch('transport.Timer',side_effect=timer):
            sock.return_value.__enter__.return_value=peer
            transport.serve()
            opened.assert_called_once()
        assert peer.writes()==([REQ,OPEN,REQ,REQ,CLOSE,REQ] if mode=='matched' else [REQ])
    finally:
        os.close(rd)
        os.close(wr)

class WorkerAccount(unittest.TestCase):
    def test_require_both_zero_masks_before_options_or_a_socket(self):
        import transport
        for bad in [b'',b'CapPrm: 0',b'CapEff: 0',b'CapPrm: 0\nCapPrm: 0',
                    b'CapEff: 0\nCapEff: 0',b'CapPrm: 0\nCapEff: 0\nCapPrm: 0',
                    b'CapPrm: 0000000010000000\nCapEff: 0',b'CapPrm: 0\nCapEff: 1',
                    b'CapPrm: \nCapEff: 0',b'CapPrm: 0:1\nCapEff: 0',
                    b'CapEff: -0\nCapPrm: 0',b'CapEff: 0x0\nCapPrm: 0',
                    b'CapEff: 0\x00\nCapPrm: 0',b'CapPrm: 0_0\nCapEff: 0']:
            with self.subTest(bad=bad), linux_status(bad), \
                 patch('transport.sys.platform','linux'),patch('transport.os.geteuid',return_value=1000), \
                 patch('transport.receive_line',return_value=None) as options,patch('transport.socket.socket') as sock:
                with self.assertRaisesRegex(ValueError,'^capabilities$'):transport.serve()
                options.assert_not_called()
                sock.assert_not_called()

    def test_status_read_error_is_not_a_connection_error(self):
        import errno, transport
        with patch('transport.sys.platform','linux'),patch('transport.os.geteuid',return_value=1000), \
             linux_status(OSError(errno.EIO,'fixture')),patch('transport.receive_line') as options, \
             patch('transport.socket.socket') as sock:
            with self.assertRaisesRegex(ValueError,'^capabilities$'):transport.serve()
            options.assert_not_called()
            sock.assert_not_called()

    def test_capability_check_ignores_unrelated_non_utf8_data_and_mask_order(self):
        import transport
        zero=b'0000000000000000'
        fields=[b'CapPrm:\t'+zero,b'CapEff:\t'+zero]
        for order in [fields,fields[::-1]]:
            with linux_status(b'\n'.join([b'Name:\t\xff',b'CapBnd:\t1']+order)) as stream:
                transport.require_unprivileged()
                stream.assert_called_once_with('/proc/self/status','rb')

class Device(unittest.TestCase):
    def test_only_reader_coordination_can_fail_when_markers_are_unavailable(self):
        import errno, transport
        with patch('transport.open',create=True,side_effect=OSError()):
            with transport.worker_source() as source:
                self.assertFalse(transport.mark_worker(source))
        for code in (errno.EAGAIN,errno.EOPNOTSUPP,errno.ENOLCK,errno.ENOSYS):
            with patch('fcntl.flock',side_effect=OSError(code,'marker unavailable')):
                self.check_ready(control=True)

    def test_a_short_probe_cannot_hide_the_worker_after_discovery(self):
        for misses in (1,2):
            with patch('transport.mark_worker',side_effect=[False]*misses+[True]) as marker:
                self.check_ready(control=True)
                self.assertEqual(marker.call_count,misses+1)

    def test_marker_collision_during_pending_open_does_not_hide_a_stop_worker(self):
        import errno, fcntl, tempfile, transport
        from unittest.mock import Mock
        cfg = {'address':':'.join(['C2']*6),'addressType':'public','control':True,'maximumDuration':300}
        peer = Gapped()
        peer.fileno = lambda: 7
        peer.getsockopt = Mock(return_value=0)
        waits = []
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'only-a-lock'
            path.touch()
            with path.open('rb') as observer, path.open('rb') as marker:
                fcntl.flock(observer, fcntl.LOCK_EX | fcntl.LOCK_NB)

                def wait(read, write, errors, seconds):
                    self.assertEqual((read, write, errors), ([], [peer], []))
                    waits.append(seconds)
                    if len(waits)==1:
                        # The reader completed its brief exclusive probe.
                        fcntl.flock(observer, fcntl.LOCK_UN)
                        return [], [], []
                    self.assertEqual(len(waits), 2)
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(observer, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    return [], [peer], []

                with patch('transport.sys.platform','linux'), patch('transport.os.geteuid',return_value=1000), \
                     linux_status(), \
                     patch('transport.receive_line',side_effect=[cfg,{'action':'close'}]), \
                     patch('transport.socket.AF_BLUETOOTH',31,create=True), patch('transport.socket.socket') as sock, \
                     patch('transport.worker_source',return_value=marker), patch('ctypes.CDLL') as lib, \
                     patch('ctypes.get_errno',return_value=errno.EINPROGRESS), patch('select.select',wait), \
                     patch('transport.emit') as emit:
                    lib.return_value.bind.return_value=0
                    lib.return_value.connect.return_value=-1
                    sock.return_value.__enter__.return_value=peer
                    transport.serve()
                self.assertEqual(waits[0], .1)
                self.assertEqual(len(waits), 2)
                lib.return_value.connect.assert_called_once()
                emit.assert_called_once()
                self.assertTrue(emit.call_args.args[0]['ready'])
                self.assertEqual(peer.writes(), [])
                fcntl.flock(observer, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_worker_marker_spans_connection_and_close_even_on_error(self):
        import fcntl, transport
        opts={'address':':'.join(['C2']*6),'addressType':'public','control':True,'maximumDuration':300}
        for failed in (True,False):
            stages=[]
            with open(transport.__file__,'rb') as probe:
                def held(when):
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(probe,fcntl.LOCK_EX|fcntl.LOCK_NB)
                    stages.append(when)
                def connect(*_):
                    held('connect')
                    if failed:raise TimeoutError()
                with patch('transport.sys.platform','linux'), patch('transport.os.geteuid',return_value=1000), \
                     linux_status(), \
                     patch('transport.receive_line',side_effect=[opts,{'action':'close'}]), \
                     patch('transport.socket.AF_BLUETOOTH',31,create=True),patch('transport.socket.socket') as sock, \
                     patch('transport.connect_once',side_effect=connect),patch('transport.emit',side_effect=lambda _:held('ready')):
                    sock.return_value.__enter__.return_value=Gapped()
                    sock.return_value.__exit__.side_effect=lambda *_:held('close')
                    if failed:
                        with self.assertRaises(TimeoutError):transport.serve()
                    else:
                        transport.serve()
                self.assertEqual(stages,['connect','close'] if failed else ['connect','ready','close'])
                fcntl.flock(probe,fcntl.LOCK_EX|fcntl.LOCK_NB)

    def test_ready_carries_two_durations_without_a_new_request(self):
        for limit in (60,300,10800):
            for control in (False,True):
                with self.subTest(limit=limit,control=control):
                    self.check_ready(control,limit)

    def check_ready(self,control,limit=300):
        from transport import serve
        now = [10.0]
        class Timed(Gapped):
            def recv(self,n):
                now[0] += .125
                return super().recv(n)
        def connect(link,peer,*,guard=None):
            now[0] += 3.75
        peer=Timed()
        opts={'address':':'.join(['C2']*6),'addressType':'public','control':control,'maximumDuration':limit}
        with patch('transport.sys.platform','linux'),patch('transport.os.geteuid',return_value=1000), \
             linux_status(), \
             patch('transport.receive_line',side_effect=[opts,{'action':'close'}]), \
             patch('transport.socket.AF_BLUETOOTH',31,create=True),patch('transport.socket.socket') as sock, \
             patch('transport.time.monotonic',side_effect=lambda:now[0]), \
             patch('transport.connect_once',side_effect=connect) as opened,patch('transport.emit') as emit:
            sock.return_value.__enter__.return_value=peer
            serve()
            opened.assert_called_once()
            emit.assert_called_once_with({'ready':True,'linkMs':3750,'profileMs':2125,
                                          'manualLimit':limit if control else 0})
            self.assertEqual([p[0] for p in peer.sent],[16]*6+[8]*11)

    def test_adjacent_services_need_only_one_terminal_lookup(self):
        self.assertEqual(sum(p[0]==16 for p in self.p.sent),5)
        self.assertEqual(sum(p[0]==8 for p in self.p.sent),11)
        self.assertEqual(self.p.writes(),[])
        self.assertEqual((self.t.status,self.t.control,self.t.session),(16,19,33))

    def test_worker_measures_only_the_request_until_the_status_reply(self):
        from transport import serve
        now=[100.0]
        class Timed(Gapped):
            def recv(self,n):
                now[0]+=.125
                return super().recv(n)
        peer=Timed()
        options=dict(address=':'.join(['C2']*6),addressType='public',control=False,maximumDuration=300)
        output=[]
        def emit(record):
            output.append(record)
            now[0]+=2
        with patch('transport.sys.platform','linux'),patch('transport.os.geteuid',return_value=1000), \
             linux_status(), \
             patch('transport.receive_line',side_effect=[options,{'action':'sample'},{'action':'sample'},{'action':'close'}]), \
             patch('transport.socket.AF_BLUETOOTH',31,create=True),patch('transport.socket.socket') as sock, \
             patch('transport.time.monotonic',side_effect=lambda:now[0]),patch('transport.time.sleep',side_effect=[None,None]), \
             patch('transport.connect_once'),patch('transport.emit',side_effect=emit), \
             patch('transport.mark_worker',side_effect=[False,False,False,True]) as marker:
            sock.return_value.__enter__.return_value=peer
            serve()
        self.assertEqual(marker.call_count,4)
        self.assertEqual(output[1:],[{'mode':'idle','seconds':0,'sampleMs':250}]*2)
        self.assertEqual([p[0] for p in peer.sent],[16]*6+[8]*11+[18,10]*2)

    def test_gaps_keep_all_ten_declarations_and_only_one_end_marker(self):
        p=Gapped()
        t=Timer(p,False)
        self.assertEqual(sum(q[0]==16 for q in p.sent),6)
        self.assertEqual(sum(q[0]==8 for q in p.sent),11)
        self.assertEqual([struct.unpack('<HH',q[1:5]) for q in p.sent if q[0]==8],
                         [(12,99)]+[(h+1,99) for h,_,_ in p.declarations])
        self.assertEqual((t.status,t.control,t.session),(16,19,36))
        self.assertEqual(p.writes(),[])
        with patch('transport.time.sleep') as wait:
            self.assertEqual(t.sample(),{'mode':'idle','seconds':0})
            wait.assert_called_once_with(1.2)
        with self.assertRaises(ValueError):t.act({'action':'start','seconds':60})
        self.assertEqual(p.sent[17:],[bytes([18,36,0,1,2]),bytes([10,16,0])])

    def test_gap_handles_never_belong_to_a_characteristic(self):
        for end in (30,53,76):
            for handle in range(end,end+5):
                for move in (False,True):
                    p=Gapped()
                    row=next(row for row in p.declarations if row[0]>end)
                    if move:p.declarations.remove(row)
                    # Move a genuine declaration or insert a matching extra.
                    # Include a straddling value and the next primary handle.
                    p.declarations.append((handle,*row[1:]))
                    with self.subTest(handle=handle,move=move), self.assertRaises(ValueError):
                        Timer(p,True)
                    self.assertEqual(p.writes(),[])

    def test_gaps_never_hide_a_missing_declaration_or_wrong_properties(self):
        for i in range(10):
            for replace in (False,True):
                p=Gapped()
                h,flags,k=p.declarations.pop(i)
                if replace:p.declarations.append((h,flags^2,k))
                with self.subTest(index=i,replace=replace), self.assertRaises(ValueError):
                    Timer(p,True)
                self.assertEqual(p.writes(),[])

    def test_standard_primary_still_splits_the_declaration_walk(self):
        class Split(Link):
            def recv(self,n):
                req=self.sent[-1]
                if req[0]==16:
                    start=int.from_bytes(req[1:3],'little')
                    if start==31:return bytes.fromhex('11 06 1f00 2100 0018')
                    if start==54:return b'\x11\x14'+struct.pack('<HH',56,75)+key(0x300)
                    if start==76:return b'\x11\x14'+struct.pack('<HH',76,65535)+key(0x400)
                return super().recv(n)
        p=Split()
        p.declarations=[(h+(5 if h>50 else 3 if h>30 else 0),flags,k) for h,flags,k in p.declarations]
        t=Timer(p,False)
        self.assertEqual((t.status,t.control,t.session),(16,19,36))
        ranges=[struct.unpack('<HH',q[1:5]) for q in p.sent if q[0]==8]
        self.assertEqual(len(ranges),12)
        self.assertTrue(all(12<=a<=b==30 or 35<=a<=b==65535 for a,b in ranges))
        self.assertEqual(p.writes(),[])

    def test_a_terminal_error_must_match_the_current_request_range(self):
        for opcode in (8,16):
            class StaleEnd(Link):
                def recv(self,n):
                    req=self.sent[-1]
                    if opcode==16 and req[0]==16:
                        if req[1:3]==bytes((71,0)):
                            return b'\x11\x14'+struct.pack('<HH',71,90)+key(0x400)
                        if req[1:3]==bytes((91,0)):return bytes((1,16,1,0,10))
                    response=super().recv(n)
                    if opcode==8 and response[:2]==bytes((1,8)):return bytes((1,8,1,0,10))
                    return response
            p=StaleEnd()
            with self.subTest(opcode=opcode),self.assertRaisesRegex(ValueError,'att-error-format'):
                Timer(p,True)
            self.assertEqual(p.writes(),[])

    def test_discovery_checks_service_boundaries_and_all_declarations(self):
        for changed in ((29,12,513),(30,14,259),(31,12,513),
                        (44,12,513),(74,16,1026),(78,18,1026)):
            p=Link()
            p.declarations=list(Link.declarations)
            if changed[0] not in (44,78):
                p.declarations=[row for row in p.declarations if row[2]!=changed[2]]
            p.declarations.append(changed)
            with self.assertRaises(ValueError):Timer(p,True)
            self.assertEqual(p.writes(),[])
        for i in range(10):
            p=Link()
            p.declarations=list(p.declarations)
            p.declarations.pop(i)
            with self.assertRaises(ValueError):Timer(p,False)
            self.assertEqual(p.writes(),[])
    def test_idle_drop_beats_buffered_command(self):
        from transport import receive_line
        link=object()
        for ready in ([link],[link,sys.stdin],[]):
            with patch('select.select',return_value=(ready,[],[])):
                self.assertIsNone(receive_line(125,link))
        with patch('select.select',return_value=([sys.stdin],[],[])),patch('sys.stdin.buffer.readline',return_value=b'{"action":"sample"}\n'):
            self.assertEqual(receive_line(125,link),{'action':'sample'})
    def test_only_selected_connect_errors_can_signal_no_timer_contact(self):
        from unittest.mock import Mock
        from transport import connect_once, errno, failure
        for code in (errno.ENOTCONN,errno.EHOSTDOWN,errno.EHOSTUNREACH,errno.ETIMEDOUT,errno.EIO,
                     errno.ECONNREFUSED,errno.EACCES,errno.EPERM,errno.ENOSYS,errno.ECONNRESET):
            for stage in ('bind','connect','async'):
                lib,link=Mock(),Mock()
                lib.bind.return_value=-1 if stage=='bind' else 0
                lib.connect.return_value=-1
                link.getsockopt.return_value=code
                with self.subTest(stage=stage,code=code), patch('transport.addr',return_value=b''),\
                     patch('ctypes.CDLL',return_value=lib),patch('select.select',return_value=([],[link],[])),\
                     patch('ctypes.get_errno',return_value=errno.EINPROGRESS if stage=='async' else code):
                    with self.assertRaises(OSError) as caught:connect_once(link,None)
                    self.assertEqual(caught.exception.errno,code)
                    allowed=stage!='bind' and code in (errno.ENOTCONN,errno.EHOSTDOWN,errno.EHOSTUNREACH,errno.ETIMEDOUT)
                    self.assertEqual(failure(caught.exception)=='connect-lost',allowed)
                    pending=stage=='async' and code in (errno.ENOSYS,errno.EIO)
                    self.assertEqual(failure(caught.exception)=='pending-connect-lost',pending)
                    self.assertNotIn(failure(OSError(code,'connect')),('connect-lost','pending-connect-lost'))
                    link.send.assert_not_called()
                    self.assertEqual(lib.connect.call_count,int(stage!='bind'))
        self.assertNotEqual(failure(ValueError('connect-lost')),'connect-lost')
    def test_linux_async_enosys_is_distinct_from_a_generic_link_failure(self):
        from io import StringIO
        from unittest.mock import Mock
        from transport import connect_once, emit, errno, failure, socket
        # Replay Linux SO_ERROR directly. Darwin's errno.ENOSYS is 78.
        lib,link=Mock(),Mock()
        lib.bind.return_value=0
        lib.connect.return_value=-1
        link.getsockopt.return_value=38
        with patch('transport.addr',return_value=b''),patch('ctypes.CDLL',return_value=lib),patch.object(errno,'ENOSYS',38),\
             patch('ctypes.get_errno',return_value=errno.EINPROGRESS),\
             patch('select.select',return_value=([],[link],[])),patch('sys.stdout',new_callable=StringIO) as out:
            with self.assertRaises(OSError) as caught:connect_once(link,None)
            self.assertEqual(caught.exception.errno,38)
            emit({'error':failure(caught.exception)})
        lib.connect.assert_called_once()
        link.getsockopt.assert_called_once_with(socket.SOL_SOCKET,socket.SO_ERROR)
        link.send.assert_not_called()
        self.assertEqual(out.getvalue(),'{"error":"pending-connect-lost"}\n')
        self.assertEqual(failure(OSError(38,'later I/O')),'link-transient')

    def test_pending_connect_loss_requires_a_timely_returned_socket_error(self):
        from unittest.mock import Mock
        from transport import connect_once,errno,failure
        for code in (errno.ENOSYS,errno.EIO):
            for stage in ('wait','read','late'):
                lib,link=Mock(),Mock()
                lib.bind.return_value=0
                lib.connect.return_value=-1
                link.getsockopt.return_value=code
                if stage=='read':link.getsockopt.side_effect=OSError(code,'socket read')
                with self.subTest(stage=stage,code=code),patch('transport.addr',return_value=b''),\
                     patch('ctypes.CDLL',return_value=lib),patch('ctypes.get_errno',return_value=errno.EINPROGRESS),\
                     patch('select.select',return_value=([],[link],[]),side_effect=OSError(code,'wait') if stage=='wait' else None),\
                     patch('time.monotonic',side_effect=[0,0,13]):
                    with self.assertRaises((OSError,ValueError)) as caught:connect_once(link,None)
                    self.assertNotIn(failure(caught.exception),('connect-lost','pending-connect-lost'))
                    link.send.assert_not_called()
                    lib.connect.assert_called_once()

    def test_connect_uses_one_deadline_across_syscall_and_select(self):
        from unittest.mock import Mock
        from transport import connect_once,errno
        for async_open,elapsed,wait in [(True,3,9.99),(True,3,10),(True,13.2,0),(False,13,0)]:
            now=[0]
            lib=Mock()
            lib.bind.return_value=0
            def opening(*_):
                now[0]+=elapsed
                return -1 if async_open else 0
            def writable(_,links,errors,timeout):
                self.assertEqual(timeout,13-elapsed)
                now[0]+=wait
                return [],links,[]
            lib.connect.side_effect=opening
            link=Mock()
            link.getsockopt.return_value=0
            with self.subTest(elapsed=elapsed,wait=wait),patch('time.monotonic',lambda:now[0]),\
                 patch('transport.addr',return_value=b''),patch('ctypes.CDLL',return_value=lib),\
                 patch('ctypes.get_errno',return_value=errno.EINPROGRESS),patch('select.select',writable):
                if elapsed+wait<13:connect_once(link,None)
                else:
                    with self.assertRaisesRegex(ValueError,'connect-timeout'):connect_once(link,None)
            lib.connect.assert_called_once()

    def test_expired_reader_probe_cannot_begin_a_connection(self):
        from unittest.mock import Mock
        from transport import connect_once
        lib,link,guard=Mock(),Mock(),Mock()
        lib.bind.return_value=0
        with patch('time.monotonic',side_effect=[0,13]),patch('ctypes.CDLL',return_value=lib),\
             patch('transport.addr',return_value=b''),patch('select.select') as wait:
            with self.assertRaisesRegex(ValueError,'connect-timeout'):connect_once(link,None,guard=guard)
        guard.assert_called_once()
        lib.connect.assert_not_called()
        wait.assert_not_called()
        link.send.assert_not_called()

    def test_guarded_connect_charges_each_probe_to_the_original_deadline(self):
        from unittest.mock import Mock
        from transport import connect_once,errno
        for result in ('ready','late probe','timeout','socket error'):
            now,waits=[0],[]
            lib,link=Mock(),Mock()
            lib.bind.return_value=0
            link.getsockopt.return_value=errno.ECONNREFUSED if result=='socket error' else 0
            def opening(*_):
                now[0]+=12.8
                return -1
            lib.connect.side_effect=opening
            def guard():
                now[0]+=.03
            def wait(_,links,errors,timeout):
                self.assertEqual(links,[link])
                self.assertGreater(timeout,0)
                waits.append(timeout)
                if len(waits)==1 or result=='timeout':
                    now[0]+=timeout
                    return [],[],[]
                # A socket ready just inside the budget can be too late
                # once we know the worker has not claimed it.
                now[0]+=.02 if result=='late probe' else .005
                return [],links,[]
            with self.subTest(result=result),patch('time.monotonic',lambda:now[0]),\
                 patch('transport.addr',return_value=b''),patch('ctypes.CDLL',return_value=lib),\
                 patch('ctypes.get_errno',return_value=errno.EINPROGRESS),patch('select.select',wait):
                if result=='ready':connect_once(link,None,guard=guard)
                elif result=='socket error':
                    with self.assertRaises(OSError) as caught:connect_once(link,None,guard=guard)
                    self.assertEqual(caught.exception.errno,errno.ECONNREFUSED)
                else:
                    with self.assertRaisesRegex(ValueError,'connect-timeout'):connect_once(link,None,guard=guard)
            self.assertEqual(len(waits),2)
            self.assertEqual(waits[0],.1)
            self.assertAlmostEqual(waits[1],.04)
            self.assertEqual(link.getsockopt.call_count,int(result in ('ready','socket error')))
            lib.connect.assert_called_once()
            link.send.assert_not_called()

    def test_reader_guard_cancellation_and_wait_errors_never_retry_or_inspect_the_link(self):
        from unittest.mock import Mock
        from transport import connect_once,errno
        for stage in ('before connect','empty','ready','select'):
            lib,link=Mock(),Mock()
            lib.bind.return_value=0
            lib.connect.return_value=-1
            error=OSError(errno.EIO,'probe') if stage in ('select','before connect') else KeyboardInterrupt()
            guard=Mock(side_effect=[error] if stage=='before connect' else [None,error])
            ready=([],[link] if stage=='ready' else [],[])
            with self.subTest(stage=stage),patch('transport.addr',return_value=b''),\
                 patch('ctypes.CDLL',return_value=lib),patch('ctypes.get_errno',return_value=errno.EINPROGRESS),\
                 patch('time.monotonic',return_value=0),patch('select.select',side_effect=[error if stage=='select' else ready]) as wait:
                with self.assertRaises(type(error)) as caught:connect_once(link,None,guard=guard)
            self.assertIs(caught.exception,error)
            self.assertEqual(lib.connect.call_count,int(stage!='before connect'))
            self.assertEqual(wait.call_count,lib.connect.call_count)
            link.getsockopt.assert_not_called()
            link.send.assert_not_called()

    def setUp(self):
        t=patch('time.sleep')
        t.start()
        self.addCleanup(t.stop)
        self.p=Link()
        self.t=Timer(self.p,True)
    def test_operation(self):
        self.assertEqual(self.t.sample()['mode'],'idle')
        self.t.act({'action':'start','seconds':60})
        self.assertEqual(self.t.sample(),{'mode':'manual','seconds':56})
        self.t.act({'action':'stop'})
        self.assertEqual(self.t.sample()['mode'],'idle')
        self.assertEqual(self.p.writes(),[REQ,OPEN,REQ,CLOSE,REQ])
    def test_status_deadline_applies_to_receipt_and_decoding(self):
        # A readable socket can resume in Python after its timeout. This can
        # happen well before the independent host command deadline.
        for delay,phase in [(2.499,'socket'),(2.5,'socket'),(2.51,'socket'),(2.5,'decode')]:
            clock=[0]
            p=Link()
            t=Timer(p,True)
            t.started=True
            t.verifying='stop'
            def delayed(fn):
                def result(*args):
                    data=fn(*args)
                    if p.sent[-1][0]==10:clock[0]+=delay
                    return data
                return result
            fn=p.recv if phase=='socket' else decode
            hook=patch.object(p,'recv',delayed(fn)) if phase=='socket' else patch('transport.decode',delayed(fn))
            with self.subTest(delay=delay,phase=phase),patch('time.monotonic',lambda:clock[0]),hook:
                if delay<2.5:
                    self.assertEqual(t.sample()['mode'],'idle')
                    self.assertFalse(t.started)
                    self.assertIsNone(t.verifying)
                else:
                    with self.assertRaisesRegex(ValueError,'transaction-timeout'):t.sample()
                    self.assertIsNone(t.last)
                    self.assertTrue(t.started)
                    self.assertEqual(t.verifying,'stop')
                    with self.assertRaisesRegex(ValueError,'no-sample'):t.act(dict(action='start',seconds=60))
                self.assertEqual(p.writes(),[REQ])

    def test_oversleep_cannot_restart_the_status_budget(self):
        now=[0]
        def delayed(_):now[0]=3.71
        with patch('time.monotonic',lambda:now[0]),patch('time.sleep',delayed):
            with self.assertRaisesRegex(ValueError,'transaction-timeout'):self.t.sample()
        self.assertEqual(self.p.sent[-1],REQ)
        self.assertIsNone(self.t.last)

    def test_late_ack_is_uncertain_and_never_replays_control(self):
        for state,cmd,packet in [(IDLE,dict(action='start',seconds=60),OPEN),(MANUAL,dict(action='stop'),CLOSE)]:
            now=[0]
            p=Link()
            t=Timer(p,True)
            p.status=state
            recv=p.recv
            def late(n):
                reply=recv(n)
                if p.sent[-1]==packet:now[0]=2.2
                return reply
            with self.subTest(packet=packet),patch('time.monotonic',lambda:now[0]),patch.object(p,'recv',late):
                t.sample()
                with self.assertRaisesRegex(ValueError,'transaction-timeout'):t.act(cmd)
                self.assertIsNotNone(t.verifying)
                with self.assertRaisesRegex(ValueError,'no-sample'):t.act(cmd)
                self.assertEqual(p.writes(),[REQ,packet])

    def test_slow_discovery_step_cannot_use_the_whole_profile_budget(self):
        now=[0]
        recv=self.p.recv
        def late(n):
            now[0]=5
            return recv(n)
        with patch('time.monotonic',lambda:now[0]),patch.object(self.p,'recv',late):
            with self.assertRaisesRegex(ValueError,'transaction-timeout'):Timer(self.p,True)
        self.assertEqual(self.p.writes(),[])

    def test_expiring_during_command_preparation_does_not_send(self):
        for state,cmd,expiry in [(IDLE,dict(action='start',seconds=60),1.8),(MANUAL,dict(action='stop'),1.6)]:
            now=[0]
            p=Link()
            t=Timer(p,True)
            p.status=state
            def stalled(_):now[0]=expiry
            with self.subTest(command=cmd),patch('time.monotonic',lambda:now[0]):
                t.sample()
                with patch.object(p,'setblocking',stalled),self.assertRaisesRegex(ValueError,'stale'):
                    t.act(cmd)
                self.assertEqual(p.writes(),[REQ])

    def test_stop_with_one_second_left_requires_a_live_countdown_at_send(self):
        for delay in (.999,1,1.599):
            for stall in (False,True):
                now=[0]
                p=Link()
                t=Timer(p,True)
                p.status=bytes([89,1,0,0,1,70,0])
                def pause(_):now[0]=delay
                with self.subTest(delay=delay,stall=stall),patch('time.monotonic',lambda:now[0]):
                    t.sample()
                    if not stall:pause(None)
                    with patch.object(p,'setblocking',pause):
                        if delay<1:t.act({'action':'stop'})
                        else:
                            with self.assertRaisesRegex(ValueError,'stale'):t.act({'action':'stop'})
                    self.assertEqual(p.writes(),[REQ,CLOSE] if delay<1 else [REQ])
                    self.assertIsNone(t.last)

    def test_control_send_never_queues_for_writability_or_confirms_late(self):
        for state,cmd,packet in [(IDLE,dict(action='start',seconds=60),OPEN),(MANUAL,dict(action='stop'),CLOSE)]:
            for blocked in [True,False]:
                now=[0]
                p=Link()
                t=Timer(p,True)
                p.status=state
                send=p.send
                def slow(data):
                    if data==packet:
                        self.assertFalse(p.blocking)
                        if blocked:raise BlockingIOError()
                        now[0]+=0.4
                    return send(data)
                with self.subTest(command=cmd,blocked=blocked),patch('time.monotonic',lambda:now[0]),patch.object(p,'send',slow):
                    t.sample()
                    now[0]=1.5
                    with self.assertRaises(BlockingIOError if blocked else ValueError):t.act(cmd)
                    with self.assertRaisesRegex(ValueError,'no-sample'):t.act(cmd)
                    self.assertEqual(p.writes(),[REQ] if blocked else [REQ,packet])

    def test_receipt_time_survives_a_pause_before_decode(self):
        from transport import att
        now=[0]
        def delayed(*args,**kwargs):
            reply=att(*args,**kwargs)
            now[0]=1.95
            return reply
        with patch('time.monotonic',lambda:now[0]),patch('transport.att',delayed):
            self.assertEqual(self.t.sample()['mode'],'idle')
            with self.assertRaisesRegex(ValueError,'stale'):self.t.act(dict(action='start',seconds=60))
        self.assertEqual(self.p.writes(),[REQ])

    def test_decoding_cannot_rejuvenate_a_sample(self):
        now=[0]
        def delayed(val):
            now[0]=1.6
            return decode(val)
        with patch('time.monotonic',lambda:now[0]),patch('transport.decode',delayed):
            self.assertEqual(self.t.sample()['mode'],'idle')
            with self.assertRaisesRegex(ValueError,'stale'):self.t.act(dict(action='start',seconds=60))
        self.assertEqual(self.p.writes(),[REQ])

    def test_stalled_control_read_is_not_a_start_grant(self):
        now=[0]
        recv=self.p.recv
        def late(n):
            if self.p.sent[-1]==bytes([10,19,0]):now[0]=1.5
            return recv(n)
        with patch('time.monotonic',lambda:now[0]),patch.object(self.p,'recv',late):
            self.t.sample()
            with self.assertRaisesRegex(ValueError,'transaction-timeout'):
                self.t.act(dict(action='start',seconds=60))
        self.assertEqual(self.p.writes(),[REQ])
    def test_next_new_cycle_after_confirmed_stop(self):
        self.test_operation()
        self.t.act({'action':'start','seconds':60})
        self.assertEqual(self.p.writes(),[REQ,OPEN,REQ,CLOSE,REQ,OPEN])
    def test_future_timestamp(self):
        self.t.sample()
        self.t.last=(self.t.last[0]+1,'idle',0)
        with self.assertRaisesRegex(ValueError,'stale'):self.t.act({'action':'start','seconds':60})
        self.assertEqual(self.p.writes(),[REQ])
    def test_no_control(self):
        self.t.allowed=False
        self.t.sample()
        with self.assertRaises(ValueError):self.t.act({'action':'start','seconds':60})
        self.assertEqual(self.p.writes(),[REQ])
    def test_nonzero_indicator_cannot_prove_idle_or_reuse_a_previous_sample(self):
        from transport import failure
        for value in (1,7,255):
            with self.subTest(indicator=value):
                self.p.status=IDLE
                self.t.sample()
                self.p.status=IDLE[:-1]+bytes([value])
                with self.assertRaises(ValueError) as rejected:self.t.sample()
                self.assertEqual(failure(rejected.exception),'status-format')
                self.assertIsNone(self.t.last)
                with self.assertRaisesRegex(ValueError,'^no-sample$'):
                    self.t.act({'action':'start','seconds':60})
        self.assertEqual(self.p.writes(),[REQ]*6)
    def test_block_other_frames(self):
        for b in [b'',bytes(7),bytes([89,0,0,1,0,71,0]),bytes([89,1,0,1,0,71,255]),
                  bytes([152,0,0,0,0,71,0]),bytes([88,0,0,1,0,71,0]),bytes([89,1,0,0,0,71,0])]:
            with self.assertRaises(ValueError):decode(b)
    def test_unreadable_time_is_a_bad_status_and_cannot_reuse_a_preflight(self):
        from transport import failure
        for h,m,s in ((24,0,0),(0,60,0),(0,0,61)):
            for prior,action in ((IDLE,{'action':'start','seconds':60}),(MANUAL,{'action':'stop'})):
                with self.subTest(time=(h,m,s),action=action['action']):
                    self.p.status=prior
                    self.t.sample()
                    self.p.status=bytes([89,1,h,m,s,70,0])
                    with self.assertRaises(ValueError) as rejected:self.t.sample()
                    self.assertIsNone(self.t.last)
                    with self.assertRaisesRegex(ValueError,'^no-sample$'):self.t.act(action)
                    self.assertEqual(failure(rejected.exception),'status-format')
        self.assertEqual(self.p.writes(),[REQ]*12)
        self.assertEqual(failure(ValueError('unrelated')),'transport')
    def test_existing_manual_minute_boundary_keeps_stop_and_requires_idle(self):
        # The pilot saved only a total. Neither shape here is field evidence.
        for m,s in ((1,0),(0,60)):
            p=Link()
            timer=Timer(p,True)
            timer.sample()
            timer.act({'action':'start','seconds':60})
            p.status=bytes([89,1,0,m,s,70,0])
            self.assertEqual(timer.sample(),{'mode':'manual','seconds':60})
            timer.act({'action':'stop'})
            p.status=bytes([89,1,0,m,s,70,0])
            with self.assertRaisesRegex(ValueError,'^stop-unconfirmed$'):timer.sample()
            self.assertIsNone(timer.last)
            self.assertEqual(p.writes(),[REQ,OPEN,REQ,CLOSE,REQ])
    def test_worker_countdown_observation_is_never_a_control_sample(self):
        # The control decoder and all non-worker consumers remain strict.
        for extra in range(256):
            for previous,action in ((IDLE,{'action':'start','seconds':60}),(MANUAL,{'action':'stop'})):
                self.p.status=previous
                self.t.sample()
                self.p.status=bytes([89,0,0,3,27,extra,0])
                with self.assertRaisesRegex(ValueError,'unknown-state'):decode(self.p.status)
                self.assertEqual(self.t.sample(observe=True),dict(mode='countdown',seconds=207))
                self.assertIsNotNone(self.t.received_at)
                self.assertIsNone(self.t.last)
                self.assertIsNone(self.t.start_field)
                with self.assertRaisesRegex(ValueError,'no-sample'):self.t.act(action)
        self.assertEqual(self.p.writes(),[REQ]*(2*2*256))

    def test_observed_countdown_limits_and_invalid_replies(self):
        from transport import observe_status
        for h,m,s,n in ((0,0,1,1),(2,59,59,10799),(3,0,0,10800)):
            self.assertEqual(observe_status(bytes([89,0,h,m,s,42,0])),dict(mode='countdown',seconds=n))
        for fields in ([],[89,0,0,1,0,42],[89,0,0,1,0,42,0,0],[89,0,0,1,0,42,1],
                       [89,0,0,0,0,42,0],[89,0,0,0,60,42,0],[89,0,0,60,0,42,0],
                       [89,0,3,0,1,42,0],[89,2,0,0,10,42,0],[88,0,0,0,1,42,0]):
            with self.subTest(size=len(fields)),self.assertRaises(ValueError):
                observe_status(bytes(fields))

    def test_paused_display_reads_twice_without_creating_control_authority(self):
        status=bytes((10,16,0))
        now=[100.]
        def wait(seconds):now[0]+=seconds+.001
        monotonic=patch('transport.time.monotonic',side_effect=lambda:now[0])
        monotonic.start()
        self.addCleanup(monotonic.stop)
        self.p.settle=wait
        self.p.status=IDLE[:-1]+bytes([1])
        for action in (dict(action='start',seconds=60),dict(action='stop')):
            self.assertEqual(self.t.sample(observe=True,display=True),dict(mode='rain',seconds=0))
            self.assertEqual(self.p.sent[-3:],[REQ,status,status])
            self.assertIsNone(self.t.last)
            self.assertIsNone(self.t.start_field)
            with self.assertRaisesRegex(ValueError,'no-sample'):self.t.act(action)
        self.assertEqual(self.p.writes(),[REQ,REQ])

    def test_two_day_pause_is_display_only_after_two_equal_reads(self):
        second=IDLE[:-1]+bytes([2])
        for allow in (False,True):
            with self.subTest(allow=allow):
                p=Link()
                t=Timer(p,allow,60)
                p.status=second
                now=[100.]
                def wait(seconds):now[0]+=seconds+.001
                p.settle=wait
                with patch('transport.time.monotonic',side_effect=lambda:now[0]):
                    self.assertEqual(t.sample(observe=True,display=True),dict(mode='rain',seconds=0))
                    self.assertEqual(p.sent[-3:],[REQ,bytes((10,16,0)),bytes((10,16,0))])
                    self.assertIsNone(t.last)
                    self.assertIsNone(t.start_field)
                    for action in (dict(action='start',seconds=60),dict(action='stop')):
                        with self.assertRaisesRegex(ValueError,'no-sample'):t.act(action)
                    self.assertEqual(p.writes(),[REQ])
                    if allow:
                        with self.assertRaisesRegex(ValueError,'check-rain'):
                            t.sample(observe=True,display=True,start_check=True)
                        for pending in (60,'stop'):
                            t.verifying=pending
                            with self.assertRaisesRegex(ValueError,'check-rain'):
                                t.sample(observe=True,display=True)
                            self.assertEqual(t.verifying,pending)
                        self.assertTrue(all(x==REQ for x in p.writes()))

    def test_two_day_pause_rejects_mismatched_second_read(self):
        initial=IDLE[:-1]+bytes([2])
        for follow in (IDLE,IDLE[:-1]+bytes([1]),MANUAL,initial[:5]+bytes((69,2)),initial[:6]):
            with self.subTest(follow=follow):
                p=Link()
                t=Timer(p,True)
                frames=iter((initial,follow))
                old=p.recv
                def read(n):
                    if p.sent[-1]==bytes((10,16,0)):return bytes([11])+next(frames)
                    return old(n)
                p.recv=read
                now=[100.]
                def wait(seconds):now[0]+=seconds+.001
                p.settle=wait
                with patch('transport.time.monotonic',side_effect=lambda:now[0]):
                    with self.assertRaisesRegex(ValueError,'unknown-state'):
                        t.sample(observe=True,display=True)
                self.assertIsNone(t.last)
                self.assertEqual(p.sent[-3:],[REQ,bytes((10,16,0)),bytes((10,16,0))])
                self.assertEqual(p.writes(),[REQ])

    def test_countdown_with_indicator_two_is_not_a_paused_display(self):
        for sample in (bytes((89,0,0,1,0,70,2)),MANUAL[:-1]+bytes([2]),bytes((88,0,0,1,0,70,2))):
            with self.subTest(status=sample):
                self.p.status=sample
                with self.assertRaisesRegex(ValueError,'status-format'):
                    self.t.sample(observe=True,display=True)
                self.assertIsNone(self.t.last)
                self.assertEqual(self.p.sent[-2:],[REQ,bytes((10,16,0))])
                self.assertTrue(all(req==REQ for req in self.p.writes()))

    def test_reject_unconfirmed_or_conflicting_pause_observations(self):
        rain=IDLE[:-1]+bytes([1])
        for other in (IDLE,MANUAL,rain[:5]+bytes([69,1]),rain[:-1]+bytes([2]),rain[:6]):
            p=Link()
            t=Timer(p,True)
            read=p.recv
            frames=iter((rain,other))
            def receive(n):
                if p.sent[-1]==bytes((10,16,0)):return bytes([11])+next(frames)
                return read(n)
            p.recv=receive
            now=[100.]
            def wait(seconds):now[0]+=seconds+.001
            p.settle=wait
            with patch('transport.time.monotonic',side_effect=lambda:now[0]),self.assertRaises(ValueError) as err:
                t.sample(observe=True,display=True)
            self.assertEqual(str(err.exception),'unknown-state')
            self.assertEqual(p.sent[-3:],[REQ,bytes((10,16,0)),bytes((10,16,0))])
            self.assertIsNone(t.last)
            self.assertEqual(p.writes(),[REQ])
        for value in range(3,256):
            self.p.status=IDLE[:-1]+bytes([value])
            with self.assertRaisesRegex(ValueError,'check-rain'):self.t.sample(observe=True,display=True)
        self.p.status=rain
        with self.assertRaises(ValueError):self.t.sample(observe=True,start_check=True,display=True)
        for pending in ('stop',60):
            self.t.verifying=pending
            with self.assertRaises(ValueError):self.t.sample(observe=True,display=True)
            self.assertEqual(self.t.verifying,pending)
        self.assertIsNone(self.t.last)
        self.assertTrue(all(r==REQ for r in self.p.writes()))

    def test_early_status_request_cannot_be_rescued_by_a_slow_reply(self):
        now=[123.]
        def wake(seconds):now[0]+=.9 if seconds==1.2 else seconds+.001
        read=self.p.recv
        def reply(size):
            if self.p.sent[-1]==bytes((10,16,0)):now[0]+=.5
            return read(size)
        self.p.status=IDLE[:-1]+bytes([1])
        self.p.settle=wake
        self.p.recv=reply
        with patch('transport.time.monotonic',side_effect=lambda:now[0]),self.assertRaises(ValueError):
            self.t.sample(observe=True,display=True)
        self.assertEqual(self.p.sent[-2:],[REQ,bytes((10,16,0))])
        self.assertIsNone(self.t.last)

    def test_rain_display_requires_real_settling_before_confirmation(self):
        for elapsed in (0.,.59,2.6):
            self.p.status=IDLE[:-1]+bytes([1])
            now=[100.]
            def wait(seconds):now[0]+=1.201 if seconds==1.2 else elapsed
            self.p.settle=wait
            start=len(self.p.sent)
            with patch('transport.time.monotonic',side_effect=lambda:now[0]),self.assertRaises(ValueError):
                self.t.sample(observe=True,display=True)
            self.assertEqual(self.p.sent[start:],[REQ,bytes((10,16,0))])
            self.assertIsNone(self.t.last)

    def test_rain_clearance_requires_a_new_preflight_and_unchanged_control(self):
        now=[100.]
        def wait(seconds):now[0]+=seconds+.001
        command=dict(action='start',seconds=60)
        clear=bytes(7)
        retained=bytes((0,0,2,0,0,0,0))
        rain=IDLE[:-1]+bytes([1])
        for field,again in [(clear,clear),(retained,retained),(retained,clear),(clear,retained)]:
            p=Link()
            t=Timer(p,True,60)
            p.status=rain
            p.settle=wait
            with patch('transport.time.monotonic',side_effect=lambda:now[0]):
                self.assertEqual(t.sample(observe=True,display=True)['mode'],'rain')
                p.status=IDLE
                with self.assertRaisesRegex(ValueError,'no-sample'):t.act(command)
                p.ctl=field
                self.assertEqual(t.sample(observe=True,start_check=True)['mode'],'idle')
                p.ctl=again
                if field==again==clear:
                    t.act(command)
                    self.assertEqual(p.writes(),[REQ,REQ,OPEN])
                    self.assertEqual(t.sample(observe=True)['mode'],'manual')
                    t.act(dict(action='stop'))
                    self.assertEqual(t.sample(observe=True)['mode'],'idle')
                    self.assertEqual(p.writes(),[REQ,REQ,OPEN,REQ,CLOSE,REQ])
                else:
                    with self.assertRaisesRegex(ValueError,'busy'):t.act(command)
                    self.assertEqual(p.writes(),[REQ,REQ])
                with self.assertRaises(ValueError):t.act(dict(action='stop'))

    def test_retained_cancel_field_does_not_permit_a_new_start(self):
        self.p.ctl=bytes((0,0,2,0,0,0,0))
        self.t.sample(start_check=True)
        with self.assertRaisesRegex(ValueError,'busy'):self.t.act(dict(action='start',seconds=60))
        self.assertEqual(self.p.writes(),[REQ])

    def test_possible_pause_is_a_specific_worker_refusal_only(self):
        from transport import failure
        for value in range(1,256):
            self.p.status=IDLE
            self.t.sample()
            self.p.status=IDLE[:-1]+bytes([value])
            with self.assertRaises(ValueError) as rejected:self.t.sample(observe=True)
            self.assertEqual(failure(rejected.exception),'check-rain')
            self.assertIsNone(self.t.last)
            self.assertIsNone(self.t.received_at)
            with self.assertRaisesRegex(ValueError,'no-sample'):
                self.t.act({'action':'start','seconds':60})
        self.assertEqual(self.p.writes(),[REQ]*510)
        for mixed in (MANUAL[:-1]+b'X',bytes((88,0,0,0,1,56,8)),IDLE+b'X'):
            self.p.status=mixed
            with self.assertRaises(ValueError) as bad:self.t.sample(observe=True)
            self.assertEqual(failure(bad.exception),'status-format')

    def test_read_only_count_never_completes_a_dispatched_command(self):
        for previous,action in ((IDLE,{'action':'start','seconds':60}),(MANUAL,{'action':'stop'})):
            p=Link()
            t=Timer(p,True)
            p.status=previous
            t.sample()
            t.act(action)
            expected=t.verifying
            self.assertIsNotNone(expected)
            p.status=bytes((89,0,0,0,27,10,0))
            self.assertEqual(t.sample(observe=True),dict(mode='countdown',seconds=27))
            self.assertIsNone(t.last)
            self.assertEqual(t.verifying,expected)
            with self.assertRaisesRegex(ValueError,'no-sample'):t.act(action)

    def test_unclassified_countdown_retires_the_previous_control_sample(self):
        # Synthetic only. The observation logs omit the sixth byte. No
        # value there may turn this pattern into an idle or manual grant.
        for previous,action in ((IDLE,{'action':'start','seconds':60}),
                                (MANUAL,{'action':'stop'})):
            for extra in range(256):
                self.p.status=previous
                self.t.sample()
                self.assertIsNotNone(self.t.last)
                self.p.status=bytes([89,0,0,3,27,extra,0])
                with self.assertRaisesRegex(ValueError,'^unknown-state$'):
                    self.t.sample()
                self.assertIsNone(self.t.last)
                with self.assertRaisesRegex(ValueError,'^no-sample$'):
                    self.t.act(action)
        self.assertEqual(self.p.writes(),[REQ]*(2*2*256))
    def test_denied(self):
        self.p.deny=True
        with self.assertRaises(ValueError):self.t.sample()
        self.assertEqual(self.p.writes(),[REQ])
    def test_changed_profile(self):
        other=Link(wrong=True)
        with self.assertRaises(ValueError):Timer(other,True)
        self.assertEqual(other.writes(),[])
    def test_hours_rollover_and_cap(self):
        for total,h,m in [(6,0,6),(59,0,59),(60,1,0),(61,1,1),(90,1,30),
                          (120,2,0),(179,2,59),(180,3,0)]:
            self.assertEqual(manual(total*60,10800),bytes([0,3,0,h,m,0,0]))
            self.assertEqual(decode(bytes([89,1,h,m,0,70,0])),dict(mode='manual',seconds=total*60))
            with self.assertRaises(ValueError):manual(total*60)
            with self.assertRaises(ValueError):self.t.put(19,manual(total*60,10800))
        for bad in [0,59,61,10801,10860,10800.0,None,True,'3600']:
            with self.assertRaises(ValueError):manual(60,bad)
            with self.assertRaises(ValueError):manual(bad,10800)
        with self.assertRaises(ValueError):decode(bytes([89,1,3,0,1,70,0]))
        self.assertEqual(self.p.writes(),[])

    def test_extended_session_never_rolls_or_repeats(self):
        expected=bytes([18,19,0,0,3,0,3,0,0,0])
        class LongPeer(Link):
            def send(self,p):
                if p==expected:
                    self.sent.append(p)
                    self.status=bytes([89,1,2,59,59,70,0])
                    return len(p)
                return super().send(p)
        peer=LongPeer()
        timer=Timer(peer,True,10800)
        for bad in [[0,3,0,3,1,0,0],[0,3,0,1,60,0,0],[0,3,0,2,0,1,0],[0,3,1,2,0,0,0],[0,3,0,0,0,0,0]]:
            with self.assertRaises(ValueError):timer.put(19,bytes(bad))
        timer.sample()
        timer.act(dict(action='start',seconds=10800))
        self.assertEqual(timer.sample()['seconds'],10799)
        with self.assertRaises(ValueError):timer.act(dict(action='start',seconds=10800))
        timer.sample()
        timer.act(dict(action='stop'))
        self.assertEqual(timer.sample()['mode'],'idle')
        self.assertEqual(peer.writes(),[REQ,expected,REQ,REQ,CLOSE,REQ])

    def test_guard(self):
        for n in (True,0,1,59,61,299,301,-1,1.25,'3',None):
            with self.assertRaises(ValueError):manual(n)
        self.assertEqual(manual(300),bytes([0,3,0,0,5,0,0]))
        for h,payload in [(19,bytes(7)),(19,bytes([0,1,0,0,0,0,0])),(16,STOP),(33,b'\x00'),(19,bytes([0,3,0,0,5,1,0]))]:
            with self.assertRaises(ValueError):self.t.put(h,payload)
        self.assertEqual(self.p.writes(),[])
    def test_stale_or_unknown_control(self):
        self.t.sample()
        self.t.last=(self.t.last[0]-3,'idle',0)
        with self.assertRaises(ValueError):self.t.act({'action':'start','seconds':60})
        self.p.ctl=bytes([0,3,0,0,1,0,0])
        self.t.sample()
        with self.assertRaises(ValueError):self.t.act({'action':'start','seconds':60})
        self.assertEqual(self.p.writes(),[REQ,REQ])
    def test_new_start_after_one_minute_auto_expiry_requires_two_idles(self):
        self.p.ctl=manual(60)
        cmd=dict(action='start',seconds=60)
        ctl=bytes([10,19,0])
        status=bytes([10,16,0])
        self.t.sample()
        self.assertNotIn(ctl,self.p.sent)
        self.t.sample(start_check=True)
        self.t.act(cmd)
        self.assertEqual(self.p.sent[-7:],[REQ,status,ctl,REQ,status,ctl,OPEN])
        self.assertEqual(self.p.writes(),[REQ,REQ,REQ,OPEN])
        with self.assertRaises(ValueError):self.t.act(cmd)
        self.assertEqual(self.t.sample()['mode'],'manual')
        self.t.act(dict(action='stop'))
        self.assertEqual(self.t.sample()['mode'],'idle')
        self.assertEqual(self.p.writes()[-3:],[REQ,CLOSE,REQ])
    def test_echo_proof_cannot_survive_an_intervening_read_or_changed_field(self):
        cmd=dict(action='start',seconds=60)
        for changed in [STOP,bytes(7),manual(120),b'',None]:
            p=Link()
            t=Timer(p,True)
            p.ctl=manual(60)
            t.sample(start_check=True)
            if changed is None:t.sample()
            else:p.ctl=changed
            with self.subTest(changed=changed),self.assertRaises(ValueError):t.act(cmd)
            self.assertTrue(all(w==REQ for w in p.writes()))
    def test_echo_never_substitutes_for_a_valid_second_idle(self):
        for changed in [MANUAL,b'',bytes([0x59,1,0,0,0,70,0])]:
            p=Link()
            t=Timer(p,True)
            p.ctl=manual(60)
            orig=p.recv
            def switch(n):
                data=orig(n)
                if p.sent[-1]==bytes([10,19,0]):p.status=changed
                return data
            with self.subTest(changed=changed),patch.object(p,'recv',switch),self.assertRaises(ValueError):
                t.sample(start_check=True)
                t.act(dict(action='start',seconds=60))
            self.assertEqual(p.writes(),[REQ,REQ])
    def test_overtaking_manual_status_keeps_the_link_for_a_fresh_stop(self):
        self.p.ctl=manual(60)
        orig=self.p.recv
        def switch(n):
            data=orig(n)
            if self.p.sent[-1]==bytes([10,19,0]):self.p.status=MANUAL
            return data
        with patch.object(self.p,'recv',switch):
            self.assertEqual(self.t.sample(start_check=True)['mode'],'manual')
        self.assertEqual(self.t.sample()['mode'],'manual')
        self.t.act(dict(action='stop'))
        self.assertEqual(self.t.sample()['mode'],'idle')
        self.assertEqual(self.p.writes(),[REQ,REQ,REQ,CLOSE,REQ])
    def test_start_probe_never_clears_other_values_or_relaxes_deadlines(self):
        for value in [manual(120),manual(300),bytes([0,3,0,0,1,0,1]),bytes(6),b'']:
            p=Link()
            t=Timer(p,True)
            p.ctl=value
            with self.subTest(value=value),self.assertRaises(ValueError):
                t.sample(start_check=True)
                t.act(dict(action='start',seconds=60))
            self.assertEqual(p.writes(),[REQ])
        self.p.ctl=manual(60)
        self.t.sample(start_check=True)
        with patch('time.monotonic',return_value=self.t.last[0]+1.61),self.assertRaisesRegex(ValueError,'stale'):
            self.t.act(dict(action='start',seconds=60))
        self.assertEqual(self.p.writes(),[REQ,REQ])
    def test_only_explicit_control_enabled_start_can_probe(self):
        with self.assertRaises(ValueError):Timer(Link(),False).sample(start_check=True)
        self.p.status=MANUAL
        self.assertEqual(self.t.sample(start_check=True)['mode'],'manual')
        self.assertNotIn(bytes([10,19,0]),self.p.sent)
        self.t.act(dict(action='stop'))
        self.assertEqual(self.t.sample()['mode'],'idle')
        self.assertNotIn(bytes([10,19,0]),self.p.sent)
    def test_readback_denied(self):
        self.t.sample()
        self.t.act({'action':'start','seconds':60})
        self.p.status=IDLE
        with self.assertRaises(ValueError):self.t.sample()
        with self.assertRaises(ValueError):self.t.act({'action':'start','seconds':60})
        self.assertEqual(self.p.writes(),[REQ,OPEN,REQ])
if __name__=='__main__':unittest.main()
