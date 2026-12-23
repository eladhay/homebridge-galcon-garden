"""Rehearse the standalone estimate reader. Never open a real Bluetooth socket."""
import contextlib
import errno
import io
import json
from pathlib import Path
import select
import socket
import struct
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root/'setup'), str(root/'diagnostics')]
from test_program import WeeklyDevice, READS, fixture
import weekly


BINDING = dict(platform='GalconGarden', name='Garden', enabled=True, enableControl=False,
               address='C2:01:02:03:04:05', addressType='random', duration=60, maximumDuration=300)
ANSWER = 'WEEKLY 04:05'
REQUEST = 'REFRESH WEEKLY 04:05'
SESSION = b'\x12\x21\x00\x01\x02'
LINE = 'Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min'


def week(mask=42, offset=9, **options):
    raw = fixture(offset=offset, **options)
    return raw[:2]+bytes([mask])+raw[3:]


class RequestDevice(WeeklyDevice):
    """Only the identified synthetic session handle may receive the refresh."""
    def __init__(self, *, ack=b'\x13', sent=5, moved=False, **kw):
        super().__init__(kw.pop('first',week()),kw.pop('second',week()),**kw)
        self.ack=ack
        self.sent_size=sent
        self.moved=moved

    def send(self, packet):
        if packet[0]!=18:
            return super().send(packet)
        assert not self.values
        assert packet==struct.pack('<BHBB',18,34 if self.moved else 33,1,2)
        self.sent.append(packet)
        return self.sent_size

    def recv(self, size):
        if self.sent[-1][0]==18:
            if isinstance(self.ack,BaseException):
                raise self.ack
            return self.ack
        raw=super().recv(size)
        if self.moved and raw[:4]==bytes((9,21,32,0)):
            return raw[:2]+struct.pack('<HBH',33,12,34)+raw[7:]
        return raw


class PendingReader(unittest.TestCase):
    def test_late_bridge_worker_interrupts_the_program_reader_before_profile(self):
        # Use two independent file descriptions in different processes.
        # Only the lock is real. The simulated Bluetooth socket never connects.
        mark = '''
import sys
sys.path.insert(0, sys.argv[1])
from transport import mark_worker
with open(sys.argv[2], 'rb') as worker:
    assert sys.stdin.buffer.read(1) == b'!' and mark_worker(worker)
    print('marked', flush=True)
    assert sys.stdin.buffer.read() == b''
'''
        with tempfile.TemporaryDirectory() as directory:
            reader = Path(directory)/'reader'
            worker = Path(directory)/'worker'
            reader.touch()
            worker.touch()
            lib, link = Mock(), Mock()
            lib.bind.return_value = 0
            lib.connect.return_value = -1
            intervals, closed = [], []

            @contextlib.contextmanager
            def opening(*args):
                self.assertEqual(args, (31, 5, 0))
                try:
                    yield link
                finally:
                    closed.append(True)

            def pending(read, write, errors, seconds):
                self.assertEqual((read, write, errors), ([], [link], []))
                self.assertFalse(intervals, 'Reader waited again after the worker arrived')
                intervals.append(seconds)
                child.stdin.write(b'!')
                child.stdin.flush()
                ready = select.poll()
                ready.register(child.stdout, select.POLLIN)
                self.assertTrue(ready.poll(5000))
                self.assertEqual(child.stdout.readline(), b'marked\n')
                return [], [], []

            fake = SimpleNamespace(AF_BLUETOOTH=31, SOCK_SEQPACKET=5, socket=opening)
            with subprocess.Popen([sys.executable, '-ISB', '-c', mark, str(root), str(worker)],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
                try:
                    with patch.object(weekly, '__file__', str(reader)), \
                         patch.object(weekly.transport, '__file__', str(worker)), \
                         patch.object(weekly, 'socket', fake), \
                         patch('transport.addr', return_value=b''), patch('ctypes.CDLL', return_value=lib), \
                         patch('ctypes.get_errno', return_value=errno.EINPROGRESS), \
                         patch('select.select', side_effect=pending), self.assertRaises(weekly.ReaderBusy):
                        with weekly.channel(bytes(7)):
                            self.fail('Reader reached the profile')
                finally:
                    out, err = child.communicate(timeout=5)
                    self.assertEqual((child.returncode, out, err), (0, b'', b''))
            self.assertEqual(len(intervals), 1)
            self.assertTrue(0 < intervals[0] <= 0.25)
            self.assertEqual(closed, [True])
            lib.connect.assert_called_once()
            link.getsockopt.assert_not_called()
            link.send.assert_not_called()
            with reader.open('rb') as r, worker.open('rb') as w:
                weekly.check_reader(r, w)


class PacketWait(unittest.TestCase):
    """A connected reader shares the same lock protocol as the pending reader."""
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        for name in ('reader','worker'):
            (folder/name).touch()
        ref = lambda name: stack.enter_context((folder/name).open('rb'))
        self.marker = ref('worker')
        self.raw, self.peer = map(stack.enter_context, socket.socketpair())
        self.link = weekly.ProgramLink(self.raw, ref('worker'), ref('reader'))
        self.peer.setblocking(False)
        self.link.settimeout(1)

    def test_worker_replaced_during_last_probe_blocks_ready_send(self):
        self.replace_during_probe(self.link.worker, 2, lambda: self.link.send(SESSION))
        with self.assertRaises(BlockingIOError):
            self.peer.recv(64)

    def test_reader_replaced_during_last_probe_leaves_reply_queued(self):
        self.peer.send(b'reply')
        self.replace_during_probe(self.link.reader, 2, lambda: self.link.recv(64))
        self.assertIn(self.raw, select.select([self.raw], [], [], 0)[0])
        self.assertEqual(self.raw.recv(64), b'reply')

    def test_replacement_during_final_reply_check_discards_result(self):
        self.peer.send(b'reply')
        self.replace_during_probe(self.link.worker, 3, lambda: self.link.recv(64))
        with self.assertRaises(BlockingIOError):
            self.raw.recv(64)

    def replace_during_probe(self, reference, when, action):
        # A ready packet passes an initial check and another after select.
        # A receive has one more check after the bytes leave the socket.
        path = Path(reference.name)
        replacement = path.with_suffix('.new')
        replacement.touch()
        original = weekly.check_worker
        calls = 0

        def check(worker):
            nonlocal calls
            original(worker)
            calls += 1
            if calls == when:
                replacement.replace(path)

        with patch.object(weekly, 'check_worker', check), self.assertRaises(weekly.ReaderBusy):
            action()
        self.assertEqual(calls, when)
        self.assertFalse(replacement.exists())

    def test_new_worker_has_priority_even_when_the_packet_is_ready(self):
        for sending in (False, True):
            for ready in (False, True):
                with self.subTest(sending=sending, ready=ready):
                    def signal(read, write, errors, wait):
                        self.assertEqual((read, write, errors), ([], [self.raw], []) if sending
                                         else ([self.raw], [], []))
                        self.assertTrue(0 < wait <= .1)
                        self.assertTrue(weekly.transport.mark_worker(self.marker))
                        return (read, write, []) if ready else ([], [], [])
                    self.peer.send(b'reply')
                    with patch('select.select', side_effect=signal) as poll, self.assertRaises(weekly.ReaderBusy):
                        if sending:
                            self.link.send(SESSION)
                        else:
                            self.link.recv(64)
                    self.assertEqual(poll.call_count, 1)
                    weekly.fcntl.flock(self.marker, weekly.fcntl.LOCK_UN)
                    self.assertEqual(self.raw.recv(64), b'reply')
                    with self.assertRaises(BlockingIOError):
                        self.peer.recv(64)

    def test_packet_wait_keeps_the_original_deadline(self):
        for sending in (False, True):
            with self.subTest(sending=sending):
                now = [0.]
                waits = []
                def stalled(read, write, errors, wait):
                    waits.append(wait)
                    self.assertLessEqual(len(waits), 3)
                    now[0] += wait
                    return (read, write, []) if len(waits)==3 else ([], [], [])
                self.link.set_deadline(.25)
                self.peer.send(b'expired')
                with patch('select.select', side_effect=stalled), patch('time.monotonic', lambda: now[0]), \
                     self.assertRaises(ValueError):
                    if sending:
                        self.link.send(SESSION)
                    else:
                        self.link.recv(64)
                self.assertEqual([round(wait,3) for wait in waits], [.1, .1, .05])
                self.assertEqual(self.raw.recv(64), b'expired')
                with self.assertRaises(BlockingIOError):
                    self.peer.recv(64)

    def test_stream_does_not_repeat_a_request_while_waiting_for_a_reply(self):
        self.assertEqual(self.link.send(SESSION), len(SESSION))
        self.assertEqual(self.peer.recv(64), SESSION)
        select_io = select.select
        def answer(read, write, errors, wait):
            if poll.call_count == 1:
                return [], [], []
            self.assertEqual(poll.call_count, 2)
            self.peer.send(b'\x13')
            return select_io(read,write,errors,wait)
        with patch('select.select', side_effect=answer) as poll:
            self.assertEqual(self.link.recv(64), b'\x13')
        self.assertEqual(self.raw.gettimeout(), 0)
        with self.assertRaises(BlockingIOError):
            self.peer.recv(64)

    def test_queued_packets_stay_separate_when_a_worker_interrupts_the_reader(self):
        # Linux provides local sequenced packets. macOS only supports the
        # datagram form of this local message-boundary test.
        kind = socket.SOCK_SEQPACKET if sys.platform == 'linux' else socket.SOCK_DGRAM
        raw, peer = socket.socketpair(socket.AF_UNIX, kind)
        with raw, peer:
            peer.setblocking(False)
            link = weekly.ProgramLink(raw, self.link.worker, self.link.reader)
            link.settimeout(2)
            packets = (b'one', b'two-two', b'three')
            for packet in packets:
                self.assertEqual(link.send(packet), len(packet))
            for packet in packets:
                self.assertEqual(peer.recv(64), packet)
                self.assertEqual(peer.send(packet), len(packet))
            self.assertEqual(link.recv(64), packets[0])
            self.assertEqual(link.recv(64), packets[1])

            # The last reply is already queued. The worker wins and the
            # abandoned helper must neither consume it nor send again.
            self.assertTrue(weekly.transport.mark_worker(self.marker))
            with self.assertRaises(weekly.ReaderBusy):
                link.recv(64)
            with self.assertRaises(weekly.ReaderBusy):
                link.send(b'again')
            raw.setblocking(False)
            self.assertEqual(raw.recv(64), packets[2])
            for endpoint in (raw, peer):
                with self.assertRaises(BlockingIOError):
                    endpoint.recv(64)

    def test_late_packet_setup_sends_nothing_in_both_discovery_paths(self):
        for discovery in (weekly.transport.identify, lambda link: weekly.read_weekly(link, day_bits=tuple(range(7)))):
            now = [0.]
            def delay(arm):
                def paused(value):
                    now[0] += 5.01
                    arm(value)
                return paused
            with self.subTest(discovery=discovery.__name__), patch('time.monotonic', lambda: now[0]), \
                 patch.object(self.link, 'settimeout', delay(self.link.settimeout)), \
                 patch.object(self.link, 'set_deadline', delay(self.link.set_deadline)), self.assertRaises(ValueError):
                discovery(self.link)
            with self.assertRaises(BlockingIOError):
                self.peer.recv(64)

    def test_settling_checks_bridge_without_shortening_the_interval(self):
        now = [0.]
        def sleep(seconds):
            self.assertTrue(0 < seconds <= .1)
            now[0] += seconds
        with patch('time.monotonic', lambda: now[0]), patch('time.sleep', sleep):
            self.link.settle(1.4)
            self.assertAlmostEqual(now[0], 1.4)
            def announce(seconds):
                sleep(seconds)
                self.assertTrue(weekly.transport.mark_worker(self.marker))
            with patch('time.sleep', announce), self.assertRaises(weekly.ReaderBusy):
                self.link.settle(1.2)
            self.assertAlmostEqual(now[0], 1.5)


class WeeklyImport(unittest.TestCase):
    def setUp(self):
        self.entered = []
        self.closed = 0
        self.device = WeeklyDevice(week(), week())
        sleep = patch('read_status.time.sleep')
        sleep.start()
        self.addCleanup(sleep.stop)

    @contextlib.contextmanager
    def channel(self, peer):
        self.entered.append(peer)
        try:
            yield self.device
        finally:
            self.closed += 1

    def check(self, text=json.dumps(BINDING, indent=2), reply=ANSWER):
        answers = iter(text.splitlines()+[reply])
        return weekly.estimate(lambda _: next(answers, ''), self.channel)

    def requested(self, reply=REQUEST, history=BINDING):
        answers = iter([json.dumps(history),reply])
        return weekly.estimate(lambda _:next(answers,''),self.channel,request_status=True)

    def test_opt_in_request_only_after_its_own_confirmation(self):
        self.device=RequestDevice()
        for reply in (ANSWER,'STATUS 04:05','',REQUEST+' ','REFRESH WEEKLY 04:06'):
            with self.assertRaises(ValueError):
                self.requested(reply)
        with self.assertRaises(ValueError):
            self.check(reply=REQUEST)
        with self.assertRaises(ValueError):
            self.requested(history=dict(BINDING,enableControl=True))
        self.assertEqual(self.entered,[])
        self.assertEqual(self.device.sent,[])

    def test_session_request_uses_full_discovery_and_same_estimate_format(self):
        for moved in (False,True):
            self.device=RequestDevice(moved=moved)
            before=self.closed
            with patch('read_status.time.sleep') as wait:
                self.assertEqual(self.requested(),LINE)
            refresh=b'\x12\x22\x00\x01\x02' if moved else SESSION
            self.assertEqual(self.device.values,[refresh]+READS)
            self.assertEqual([c.args for c in wait.call_args_list],[(1.2,),(1.4,)])
            self.assertEqual(self.closed,before+1)
            self.assertEqual(len(self.entered),self.closed)

    def test_request_declines_changed_profile_before_any_value(self):
        class Swapped(RequestDevice):
            def recv(self,size):
                data=super().recv(size)
                # Exchange two declarations without dropping a UUID or property.
                if data[:4]==bytes((9,21,15,0)):
                    return data[:4]+bytes((14,))+data[5:7]+bytes.fromhex('e86801039c4b11e4b5f70002a5d5c51b')[::-1]
                if data[:4]==bytes((9,21,18,0)):
                    return data[:4]+bytes((18,))+data[5:7]+bytes.fromhex('e86801029c4b11e4b5f70002a5d5c51b')[::-1]
                return data
        for device,reason in ((RequestDevice(wrong=True),'characteristic-mismatch'),(Swapped(),'layout')):
            self.device=device
            with self.assertRaisesRegex(ValueError,reason):
                self.requested()
            self.assertEqual(self.device.values,[])
            self.assertEqual(self.closed,len(self.entered))

    def test_short_send_or_missing_confirmation_never_repeats(self):
        for case in [dict(sent=4)]+[dict(ack=x) for x in (
                b'',b'\x13\x00',b'\x01\x12\x21\x00\x05',b'\x0b',None,
                bytearray([19]),TimeoutError(),OSError())]:
            self.device=RequestDevice(**case)
            with self.assertRaises((ValueError,OSError)):
                self.requested()
            self.assertEqual(self.device.values,[SESSION])
            self.assertEqual(self.closed,len(self.entered))

    def test_no_program_access_on_unconfirmed_idle_after_request(self):
        for raw in (bytes(7),bytes((89,1,0,1,0,64,0)),bytes((88,0,0,1,0,64,0)),bytes((88,0,0,0,0,64,1))):
            self.device=RequestDevice(status=raw)
            with self.assertRaisesRegex(ValueError,'busy'):
                self.requested()
            self.assertEqual(self.device.values,[SESSION,READS[0]])
            self.assertEqual(len(self.entered),self.closed)

    def test_matching_weekly_reads_still_required_after_request(self):
        for frame in (week(0),week()[:11]+bytes([1])+bytes(8),week(2)):
            self.device=RequestDevice(second=frame)
            with self.assertRaisesRegex(ValueError,'inconsistent-program'):
                self.requested()
            self.assertEqual(self.device.values,[SESSION]+READS[:3])
            self.assertEqual(len(self.entered),self.closed)
        self.device=RequestDevice(first=week(0))
        with self.assertRaises(ValueError):
            self.requested()
        self.assertEqual(self.device.values,[SESSION]+READS[:2])

    def test_too_late_to_send_or_accept_ack_stops_without_more_traffic(self):
        for after,elapsed in ((False,17.5),(True,2.3)):
            self.device=RequestDevice()
            receive=self.device.recv
            with patch('read_status.time.monotonic',return_value=0) as clock:
                def delayed(size):
                    packet=receive(size)
                    if (after and self.device.values) or (not after and packet[:2]==b'\x01\x08'):
                        clock.return_value=elapsed
                    return packet
                self.device.recv=delayed
                with self.assertRaises(ValueError):
                    self.requested()
            self.assertEqual(self.device.values,[SESSION] if after else [])
            self.assertEqual(len(self.entered),self.closed)

    def test_single_private_line_matches_the_planner(self):
        self.assertEqual(self.check(), LINE)
        self.assertEqual(self.entered, [bytes((5,4,3,2,1,194,2))])
        self.assertEqual(self.device.values, READS)
        self.assertEqual(self.closed, 1)

    def test_refresh_age_includes_waiting_for_the_process_to_wake_up(self):
        # The 20 second discovery budget cannot extend the first post-ACK
        # status window. A valid status still leaves time for the second read.
        for over, delay in ((0,2499),(0,2500),(2000,499),(2000,500),(2500,0),(7000,0)):
            with self.subTest(oversleep=over,delay=delay):
                self.device=RequestDevice()
                now=0
                def sleep(seconds):
                    nonlocal now
                    now+=round(seconds*1000)+(over if seconds==1.2 else 0)
                receive=self.device.recv
                def delayed(size):
                    nonlocal now
                    packet=receive(size)
                    if self.device.sent[-1]==READS[0]:
                        now+=delay
                    return packet
                self.device.recv=delayed
                with patch('time.monotonic',side_effect=lambda:now/1000),patch('time.sleep',side_effect=sleep):
                    if over+delay<2500:
                        self.assertEqual(self.requested(),LINE)
                        self.assertEqual(self.device.values,[SESSION]+READS)
                    else:
                        with self.assertRaises(ValueError):
                            self.requested()
                        self.assertEqual(self.device.values,[SESSION]+([] if over>=2500 else READS[:1]))
                self.assertEqual(self.closed,len(self.entered))

    def cycle_check(self, options, reply):
        data=io.StringIO(json.dumps(BINDING)+'\n'+reply+'\n')
        output,errors=io.StringIO(),io.StringIO()
        data.isatty=output.isatty=lambda:True
        with patch.object(weekly,'regular_account',return_value=True), \
                patch.object(weekly.sys,'platform','linux'),patch.object(weekly.sys,'stdin',data), \
                patch.object(weekly,'channel',self.channel),contextlib.redirect_stdout(output), \
                contextlib.redirect_stderr(errors):
            code=weekly.main(options)
        transcript=output.getvalue()+errors.getvalue()
        self.assertNotIn(BINDING['address'],transcript)
        self.assertEqual(self.closed,len(self.entered))
        return code,transcript

    def test_cli_names_local_contention_without_refresh_or_identity(self):
        with open(weekly.transport.__file__,'rb') as ref,patch.object(self,'channel',weekly.channel), \
                patch.object(weekly,'connect_once') as connect,patch.object(weekly,'refresh_once') as refresh:
            self.assertTrue(weekly.transport.mark_worker(ref))
            for options,reply in ((['--read'],ANSWER),(['--request-status'],REQUEST),
                                  (['--cycle-days','--read'],'CYCLIC DAYS 04:05'),
                                  (['--cycle-days','--request-status'],'REFRESH CYCLIC DAYS 04:05')):
                code,transcript=self.cycle_check(options,reply)
                self.assertEqual(code,1)
                self.assertIn('Timer reader busy',transcript)
                self.assertNotIn('Both samples matched',transcript)
            connect.assert_not_called()
            refresh.assert_not_called()

    def test_worker_arrives_before_the_explicit_status_request(self):
        device=RequestDevice()
        with open(weekly.transport.__file__,'rb') as ref,open(weekly.transport.__file__,'rb') as probe:
            link=weekly.ProgramLink(device,probe)
            def before_status(link,session,deadline):
                self.assertTrue(weekly.transport.mark_worker(ref))
                weekly.refresh_once(link,session,deadline)
            with self.assertRaises(weekly.ReaderBusy):
                weekly.read_weekly(link,day_bits=tuple(range(7)),before_status=before_status)
        self.assertTrue(device.sent)
        self.assertEqual(device.values,[])
        self.assertNotIn(SESSION,device.sent)

    def test_original_ack_deadline_survives_a_pause_while_arming(self):
        for when in ('before', 'during'):
            with self.subTest(when=when), open(weekly.transport.__file__, 'rb') as marker:
                device = RequestDevice()
                link = weekly.ProgramLink(device,marker)
                # The entire 2.2 s budget has elapsed by the time the
                # socket is ready, even if both individual pauses are shorter.
                now = [0.]
                initial = [0., 0.]
                def clock():
                    if initial:
                        return initial.pop()
                    return 11. if when == 'before' else 2. + now[0]
                def pause(_):
                    now[0] = .2
                with patch.object(device,'settimeout',pause), patch('time.monotonic',clock), \
                     self.assertRaises(ValueError):
                    weekly.refresh_once(link,33,10)
                self.assertEqual(device.sent,[])

    def test_worker_claims_link_during_setup_of_status_request_or_reply(self):
        for request_sent in (False, True):
            with self.subTest(sent=request_sent), open(weekly.transport.__file__, 'rb') as marker, \
                 open(weekly.transport.__file__, 'rb') as probe:
                device = RequestDevice()
                def arm(_):
                    if bool(device.sent) == request_sent:
                        self.assertTrue(weekly.transport.mark_worker(marker))
                link = weekly.ProgramLink(device,probe)
                with patch.object(device,'settimeout',arm), patch.object(device,'recv',wraps=device.recv) as recv, \
                     patch('time.monotonic',return_value=1), self.assertRaises(weekly.ReaderBusy):
                    weekly.refresh_once(link,33,10)
                self.assertEqual(device.sent,[SESSION] if request_sent else [])
                recv.assert_not_called()

    def test_cycle_confirmation_distinguishes_mode_and_refresh_before_connecting(self):
        read=['--cycle-days','--read']
        refresh=['--cycle-days','--request-status']
        for options,answer in ((read,ANSWER),(refresh,REQUEST),(read,'REFRESH CYCLIC DAYS 04:05'),
                               (refresh,'CYCLIC DAYS 04:05'),(refresh,'REFRESH CYCLIC DAYS 04:06'),
                               (['--cycle-days'],'CYCLIC DAYS 04:05'),(read+['--request-status'],REQUEST),
                               (['--request-status'],'REFRESH CYCLIC DAYS 04:05')):
            code,transcript=self.cycle_check(options,answer)
            self.assertEqual(code,1)
            self.assertNotIn('estimate |',transcript)
        self.assertEqual(self.entered,[])

    def test_cycle_cached_and_requested_produce_only_a_day_count(self):
        for code,days in ((0,3),(1,3),(1,4),(1,6)):
            raw=week(mask=0,hour=8,minute=0)[:11]+bytes((code,days,0,8))+bytes(5)
            for flag,answer in (('--read','CYCLIC DAYS 04:05'),('--request-status','REFRESH CYCLIC DAYS 04:05')):
                self.device=RequestDevice(first=raw,second=raw)
                before=self.closed
                result,transcript=self.cycle_check(['--cycle-days',flag],answer)
                self.assertEqual(result,0)
                self.assertEqual(transcript.splitlines()[-1],f'Garden Cyclic estimate | {days} days')
                self.assertNotIn('Start 4',transcript)
                self.assertEqual('one session write' in transcript,flag=='--request-status')
                self.assertEqual(self.device.values,([SESSION] if flag=='--request-status' else [])+READS)
                self.assertEqual(self.closed,before+1)

    def test_cli_withholds_each_estimate_if_idle_is_lost_after_matching_programs(self):
        raw=week(mask=0,hour=8,minute=0)[:11]+bytes((1,3,0,8))+bytes(5)
        for frame, options, answer in ((week(), [], ANSWER), (raw, ['--cycle-days'], 'CYCLIC DAYS 04:05')):
            for refresh in (False, True):
                with self.subTest(options=options, refresh=refresh):
                    self.device=RequestDevice(first=frame, second=frame, final_status=bytes((88,0,0,0,0,64,1)))
                    code,transcript=self.cycle_check(options + ['--request-status' if refresh else '--read'],
                                                     ('REFRESH ' if refresh else '') + answer)
                    self.assertEqual(code,1)
                    self.assertNotIn('estimate |',transcript)
                    self.assertEqual(self.device.values,([SESSION] if refresh else [])+READS)

    def test_no_cycle_result_on_lost_ack_changed_layout_unknown_idle_or_other_program(self):
        raw=week(mask=0,hour=8,minute=0)[:11]+bytes((1,3,0,8))+bytes(5)
        hours=raw[:12]+bytes((0,3))+raw[14:]
        for opts,expected in ((dict(wrong=True),[]),(dict(ack=b''),[SESSION]),
                              (dict(status=bytes(7)),[SESSION,READS[0]]),
                              (dict(first=raw,second=hours),[SESSION]+READS[:3]),
                              (dict(first=hours,second=hours),[SESSION]+READS),({},[SESSION]+READS)):
            self.device=RequestDevice(**opts)
            before=self.closed
            result,transcript=self.cycle_check(['--cycle-days','--request-status'],'REFRESH CYCLIC DAYS 04:05')
            self.assertEqual(result,1)
            self.assertNotIn('estimate |',transcript)
            self.assertEqual(self.device.values,expected)
            self.assertEqual(self.closed,before+1)

    def test_days_midnight_and_row(self):
        for n in range(4):
            data = week(mask=65, offset=3+n*2, hour=0, minute=0, duration=1)
            self.device = WeeklyDevice(data, data)
            self.assertEqual(self.check(json.dumps(dict(BINDING, addressType='public'))),
                             f'Garden Weekly estimate | Sun Sat | Start {n+1} | 00:00 | 1 min')
            self.assertEqual(self.entered[-1][-1], 1)

    def test_require_expected_status_only_shape_and_confirmation(self):
        for patch_data in [dict(address='C0:00:00:00:00:00'), dict(address='00:00:00:00:00:00'),
                           dict(address='00:00:00:00:00:01'), dict(addressType='other'),
                           dict(address=BINDING['address']+'\n'), dict(platform='Extra'),
                           dict(enableControl=True), dict(enableControl=0), dict(enabled=1),
                           dict(duration=60.0), dict(seconds=60), dict(maximumDuration=10800)]:
            with self.assertRaises(ValueError):
                self.check(json.dumps({**BINDING, **patch_data}))
        for text in ['{}', '', '{', '[0]', ' ' * 1025 + json.dumps(BINDING),
                     '{"enabled":true,'+json.dumps(BINDING)[1:]]:
            with self.assertRaises(ValueError):
                self.check(text)
        for answer in ('','WEEKLY','WEEKLY 04:04','STATUS 04:05'):
            with self.assertRaises(ValueError):
                self.check(reply=answer)
        self.assertEqual(self.entered, [])

    def test_unusable_replies_always_close_without_estimate_or_retry(self):
        leftover=week()[:11]+bytes([1])+bytes(8)
        for device in [WeeklyDevice(week(),week(2)), WeeklyDevice(week(),week(),wrong=True),
                       WeeklyDevice(week(),week(),status=bytes(7)),
                       WeeklyDevice(week(),week(),status=bytes([89,1,0,4,0,60,0])),
                       WeeklyDevice(leftover,leftover), WeeklyDevice(week(0),week(0))]:
            self.device=device
            count=self.closed
            with self.assertRaises(ValueError):
                self.check()
            self.assertEqual(self.closed,count+1)
            self.assertEqual(len(self.entered),self.closed)
            self.assertTrue(all(p[0] in (8,10,16) for p in device.sent))

    def test_no_io_for_default_or_unattended_entry(self):
        for args in [[], ['--read','extra'], ['--read'], ['--request-status'], ['--read','--request-status']]:
            with patch.object(weekly.sys,'stdin',io.StringIO()), patch.object(weekly,'estimate') as check:
                with contextlib.redirect_stdout(io.StringIO()),contextlib.redirect_stderr(io.StringIO()):
                    result=weekly.main(args)
                check.assert_not_called()
                if args:
                    self.assertEqual(result,1)

    def test_interactive_flags_select_only_the_confirmed_mode(self):
        for mode,reply,code in (('--read',ANSWER,0),('--request-status',REQUEST,0),
                                ('--read',REQUEST,1),('--request-status',ANSWER,1)):
            self.device=RequestDevice()
            data=io.StringIO(json.dumps(BINDING)+'\n'+reply+'\n')
            output,errors=io.StringIO(),io.StringIO()
            data.isatty=output.isatty=lambda:True
            with patch.object(weekly,'regular_account',return_value=True), \
                    patch.object(weekly.sys,'platform','linux'), \
                    patch.object(weekly.sys,'stdin',data), patch.object(weekly,'channel',self.channel), \
                    contextlib.redirect_stdout(output),contextlib.redirect_stderr(errors):
                self.assertEqual(weekly.main([mode]),code)
            transcript=output.getvalue()+errors.getvalue()
            self.assertNotIn(BINDING['address'],transcript)
            self.assertEqual('one session write' in transcript,mode=='--request-status')
            self.assertEqual(LINE in transcript,code==0)
            expected=([SESSION] if mode=='--request-status' else [])+READS
            self.assertEqual(self.device.values,[] if code else expected)

    def test_interrupted_or_lost_ack_closes_the_actual_interactive_reader(self):
        for problem in (KeyboardInterrupt(),OSError('private detail')):
            self.device=RequestDevice(ack=problem)
            data=io.StringIO(json.dumps(BINDING)+'\n'+REQUEST+'\n')
            output,errors=io.StringIO(),io.StringIO()
            data.isatty=output.isatty=lambda:True
            before=self.closed
            with patch.object(weekly,'regular_account',return_value=True), \
                    patch.object(weekly.sys,'platform','linux'), \
                    patch.object(weekly.sys,'stdin',data), patch.object(weekly,'channel',self.channel), \
                    contextlib.redirect_stdout(output),contextlib.redirect_stderr(errors):
                self.assertEqual(weekly.main(['--request-status']),1)
            self.assertEqual(self.device.values,[SESSION])
            self.assertEqual(len(self.entered),before+1)
            self.assertEqual(self.closed,before+1)
            self.assertIn('Weekly estimate unavailable',errors.getvalue())
            for value in (LINE,'private detail',BINDING['address']):
                self.assertNotIn(value,output.getvalue()+errors.getvalue())

    def test_refuse_privileged_account_and_isolate_errors(self):
        for regular,mode in ((r,m) for r in (False,True) for m in ('--read','--request-status')):
            with patch.object(weekly,'regular_account',return_value=regular), \
                    patch.object(weekly.sys,'platform','linux'), \
                    patch.object(weekly,'estimate',side_effect=ValueError('private')) as check:
                outs=[io.StringIO() for _ in range(3)]
                for stream in outs:
                    stream.isatty=lambda:True
                with patch.object(weekly.sys,'stdin',outs[0]),contextlib.redirect_stdout(outs[1]), \
                        contextlib.redirect_stderr(outs[2]):
                    self.assertEqual(weekly.main([mode]),1)
                self.assertEqual(check.call_count,int(regular))
                self.assertNotIn('private',''.join(s.getvalue() for s in outs))

if __name__=='__main__':
    unittest.main()
