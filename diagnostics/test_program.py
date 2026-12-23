"""Synthetic weekly-format and ATT checks. No hardware or personal schedule."""
import struct
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from read_status import UnconfirmedStatus, _read, read_program, read_weekly, weekly_candidate
from test_read import Peer


def fixture(offset=5, hour=6, minute=37, duration=24):
    frame = bytearray([0, duration, 127] + [255, 0]*4 + [0]*9)
    frame[offset:offset+2] = bytes((hour, minute))
    return bytes(frame)


class Scheduled(Peer):
    def __init__(self, *frames, wrong=False, relocated=False):
        super().__init__(wrong=wrong)
        self.queue = list(frames)
        self.relocated = relocated

    def recv(self, size):
        req = self.sent[-1]
        if req[0] == 10:
            assert req == struct.pack('<BH', 10, 14 if self.relocated else 13)
            return self.queue.pop(0)
        reply = super().recv(size)
        if self.relocated and req[0]==8 and reply[:4]==bytes((9,21,12,0)):
            return reply[:2]+struct.pack('<HBH',13,14,14)+reply[7:]
        return reply

    @property
    def values(self):
        return [p for p in self.sent if p[0] not in (8,16)]


def accepted(frame):
    return bytes([11]) + frame


class WeeklyDevice(Scheduled):
    def __init__(self, first, second, *, status=bytes([88,0,0,0,0,64,0]), final_status=None, **kw):
        super().__init__(accepted(first), accepted(second), **kw)
        self.status=status
        self.final_status=final_status

    def recv(self, size):
        if self.sent[-1]==bytes([10,16,0]):
            if not self.queue and self.final_status is not None:
                return accepted(self.final_status)
            return accepted(self.status)
        return super().recv(size)


ORDER = tuple(range(7))
READS = [bytes((10, 16, 0)), bytes((10, 13, 0)), bytes((10, 13, 0)), bytes((10, 16, 0))]


class Interrupted(WeeklyDevice):
    """Replace one reply in the status, program, confirmation, status sequence."""
    def __init__(self, step, fault):
        super().__init__(fixture(), fixture())
        self.step = step
        self.fault = fault

    def recv(self, size):
        if self.sent[-1][0] == 10 and len(self.values) == self.step:
            if isinstance(self.fault, Exception):
                raise self.fault
            return self.fault
        return super().recv(size)


class ProgramTests(unittest.TestCase):
    def setUp(self):
        wait = patch('read_status.time.sleep')
        self.wait = wait.start()
        self.addCleanup(wait.stop)

    def test_calibrated_weekly_accepts_all_nonempty_masks(self):
        for mask in range(1,128):
            first=fixture()[:2]+bytes([mask])+fixture()[3:]
            order=(6,5,4,3,2,1,0)
            peer=WeeklyDevice(first,first,relocated=True)
            result=read_weekly(peer,day_bits=order)
            expected=dict(days=[j for j in range(7) if mask&(1<<order[j])],
                          minutes=24,starts=[None,'06:37',None,None],mode='weekly')
            self.assertEqual(result,dict(verified=False,program=expected,layout=True,
                                        chars=10,matches=4,step='program',reads=2))
            self.assertEqual(peer.values,[READS[0]]+[bytes([10,14,0])]*2+[READS[-1]])
            self.assertTrue(all(frame[0] in (8,10,16) for frame in peer.sent))

    def test_calibrated_weekly_refuses_unknown_state_before_program(self):
        for status in [bytes(7),bytes([89,1,0,0,1,64,0]),bytes([88,0,0,0,0,64,1]),bytes(6)]:
            peer=WeeklyDevice(fixture(),fixture(),status=status)
            with self.assertRaisesRegex(ValueError,'busy'):
                read_weekly(peer,day_bits=tuple(range(7)))
            self.assertEqual(peer.values,[bytes([10,16,0])])

    def test_calibrated_weekly_must_match_and_have_a_known_order(self):
        peer=WeeklyDevice(fixture(),fixture(minute=21))
        for order in (None,(1,2),(False,1,2,3,4,5,6),(1,1,2,3,4,5,6)):
            with self.assertRaisesRegex(ValueError,'weekday-order'):
                read_weekly(peer,day_bits=order)
            self.assertFalse(peer.sent)
        with self.assertRaisesRegex(ValueError,'inconsistent-program'):
            read_weekly(peer,day_bits=tuple(range(7)))
        self.assertEqual(len(peer.values),3)

    def assert_weekly_stops(self, peer, step, error, reason=None):
        self.wait.reset_mock()
        with self.assertRaises(error) as raised:
            read_weekly(peer, day_bits=ORDER)
        if reason is not None:
            self.assertEqual(str(raised.exception), reason)
        self.assertEqual(peer.values, READS[:step])
        self.assertEqual(peer.sent[-step:], READS[:step])
        self.assertEqual(self.wait.call_count, int(step >= 3))

    def test_pair_observer_receives_nothing_until_the_final_idle_check(self):
        for tail in (1, 4, 255):
            with self.subTest(tail=tail):
                peer = WeeklyDevice(fixture(), fixture(), final_status=bytes((88, 0, 0, 0, 0, 63, tail)))
                observed = []
                with self.assertRaises(UnconfirmedStatus):
                    _read(peer, program=True, observe_pair=observed.append)
                self.assertEqual(peer.values, READS)
                self.assertEqual(observed, [])

    def test_weekly_denied_discovery_or_wrong_profile_prevents_value_reads(self):
        peer = WeeklyDevice(fixture(), fixture())
        with patch.object(peer, 'recv', return_value=bytes((1, 16, 1, 0, 5))):
            with self.assertRaisesRegex(ValueError, 'att-denied'):
                read_weekly(peer, day_bits=ORDER)
        self.assertEqual(peer.sent, [struct.pack('<BHHH', 16, 1, 65535, 0x2800)])
        peer = WeeklyDevice(fixture(), fixture(), wrong=True)
        with self.assertRaisesRegex(ValueError, 'characteristic-mismatch'):
            read_weekly(peer, day_bits=ORDER)
        self.assertEqual(peer.values, [])
        self.wait.assert_not_called()

    def test_discovery_end_must_belong_to_the_current_range(self):
        class Terminated(WeeklyDevice):
            stale = None

            def recv(self, size):
                req = self.sent[-1]
                # Leave a final service search starting at handle 91.
                if req[:3] == bytes((16, 91, 0)):
                    reply = bytes((1, 16, 91, 0, 10))
                else:
                    reply = super().recv(size)
                    if req[:3] == bytes((16, 71, 0)):
                        return reply[:4] + bytes((90, 0)) + reply[6:]
                if reply[0] == 1 and reply[1] == self.stale:
                    return bytes((1, self.stale, 1, 0, 10))
                return reply

        for opcode in (16, 8):
            with self.subTest(opcode=opcode):
                peer = Terminated(fixture(), fixture())
                peer.stale = opcode
                with self.assertRaisesRegex(ValueError, 'att-error-format'):
                    read_weekly(peer, day_bits=ORDER)
                self.assertEqual(peer.values, [])
                self.wait.assert_not_called()
        peer = Terminated(fixture(), fixture())
        self.assertEqual(read_weekly(peer, day_bits=ORDER)['reads'], 2)
        self.assertEqual(peer.values, READS)

    def test_weekly_denial_disconnect_and_timeout_at_each_read(self):
        for step, request in enumerate(READS, 1):
            denied = bytes((1,)) + request + bytes((5,))
            for fault, error, reason in (
                    (denied, ValueError, 'att-denied'),
                    (b'', ValueError, 'response-size'),
                    (ConnectionResetError(), ConnectionResetError, None),
                    (TimeoutError(), TimeoutError, None)):
                with self.subTest(step=step, fault=type(fault).__name__, reason=reason):
                    self.assert_weekly_stops(Interrupted(step, fault), step, error, reason)

    def test_weekly_malformed_or_unrelated_replies_never_supply_a_sample(self):
        for step, request in enumerate(READS, 1):
            valid = accepted(bytes((88, 0, 0, 0, 0, 64, 0)) if request == READS[0] else fixture())
            for bad in (b'\x01\x0a', b'\x01\x12\x10\x00\x05', b'\x1b\x10\x00',
                        bytes(24), valid[:-1], valid + b'\x00', bytearray(valid), None):
                with self.subTest(step=step, kind=type(bad).__name__):
                    self.assert_weekly_stops(Interrupted(step, bad), step, ValueError)

    def test_weekly_unsupported_first_frame_never_triggers_confirmation(self):
        frame = fixture()
        for bad in (bytes(20), frame[:2]+b'\x80'+frame[3:], frame[:-1]+b'\x01',
                    fixture(minute=60), fixture(duration=0), frame[:3]+b'\x01\x00'+frame[5:]):
            self.assert_weekly_stops(WeeklyDevice(bad, bad), 2, ValueError)

    def test_old_start_slots_are_not_a_weekly_schedule_after_a_mode_change(self):
        # Synthetic times. A clock can remain in the old slots after switching modes.
        frame = fixture(hour=9, minute=34)
        tail = bytes([2, 6, 0, 7, 23, 0, 0, 0, 0])
        # The app can display Weekly again while one trailing value remains.
        retained = bytes([1]) + bytes(8)
        for mask, extra in ((0, tail), (127, tail), (0, bytes(9)), (127, retained)):
            other = frame[:2] + bytes([mask]) + frame[3:11] + extra
            self.assert_weekly_stops(WeeklyDevice(other, other), 2, ValueError)
            peer = Scheduled(accepted(other), accepted(other))
            with self.assertRaises(ValueError):
                read_program(peer)
            self.assertEqual(peer.values, READS[1:2])

    def test_weekly_unavailable_or_stale_confirmation_cannot_reuse_prior_result(self):
        for last in (b'', accepted(fixture())):
            peer = WeeklyDevice(fixture(), fixture())
            self.assertIs(read_weekly(peer, day_bits=ORDER)['verified'], False)
            trace = peer.sent.copy()
            peer.queue = [accepted(fixture(minute=41)), last]
            with self.assertRaises(ValueError):
                read_weekly(peer, day_bits=ORDER)
            self.assertEqual(peer.sent, trace + trace[:-1])  # Mismatch stops before the last status.

    def test_weekly_deadline_during_wait_prevents_another_request(self):
        peer = WeeklyDevice(fixture(), fixture())
        with patch('read_status.time.monotonic', return_value=0) as clock:
            self.wait.side_effect = lambda _: setattr(clock, 'return_value', 20)
            with self.assertRaisesRegex(ValueError, 'transaction-timeout'):
                read_weekly(peer, day_bits=ORDER)
        self.assertEqual(peer.values, READS[:2])
        self.wait.assert_called_once_with(1.4)

    def test_separate_socket_limits_through_discovery_idle_and_both_samples(self):
        reference = WeeklyDevice(fixture(), fixture())
        read_weekly(reference, day_bits=ORDER)

        class Paused(WeeklyDevice):
            now = received = 0

            def send(self, packet):
                count = super().send(packet)
                if len(self.sent) == step:
                    self.now += send_delay
                return count

            def recv(self, size):
                reply = super().recv(size)
                self.received += 1
                if self.received == step:
                    self.now += recv_delay
                return reply

        # Model a successful socket call returning to Python late, well
        # inside the overall 20 s budget. No subsequent operation is allowed.
        for step in range(1, len(reference.sent) + 1):
            for send_delay, recv_delay in ((4.999, 4.999), (5, 0), (0, 5)):
                with self.subTest(step=step, send=send_delay, recv=recv_delay):
                    peer = Paused(fixture(), fixture())
                    with patch('read_status.time.monotonic', lambda: peer.now):
                        if max(send_delay, recv_delay) < 5:
                            self.assertEqual(read_weekly(peer, day_bits=ORDER)['reads'], 2)
                            self.assertEqual(peer.sent, reference.sent)
                        else:
                            with self.assertRaisesRegex(ValueError, 'transaction-timeout'):
                                read_weekly(peer, day_bits=ORDER)
                            self.assertEqual(peer.sent, reference.sent[:step])
                            self.assertEqual(peer.received, step - int(send_delay == 5))

    def test_weekly_matching_confirmation_arriving_after_deadline_is_refused(self):
        peer = WeeklyDevice(fixture(), fixture())
        receive = peer.recv
        with patch('read_status.time.monotonic', return_value=0) as clock:
            self.wait.side_effect = lambda _: setattr(clock, 'return_value', 19.99)
            def delayed(size):
                reply = receive(size)
                if len(peer.values) == 3:
                    clock.return_value = 20.01
                return reply
            peer.recv = delayed
            self.assert_weekly_stops(peer, 3, ValueError, 'transaction-timeout')

    def test_final_status_shares_the_original_deadline(self):
        peer = WeeklyDevice(fixture(), fixture())
        receive = peer.recv
        with patch('read_status.time.monotonic', return_value=0) as clock:
            self.wait.side_effect = lambda _: setattr(clock, 'return_value', 19.99)
            def delayed(size):
                reply = receive(size)
                if peer.values == READS:
                    clock.return_value = 20
                return reply
            peer.recv = delayed
            self.assert_weekly_stops(peer, 4, ValueError, 'transaction-timeout')

    def test_synthetic_read_has_no_control_path(self):
        good = accepted(fixture())
        peer = Scheduled(good, good)
        read = read_program(peer)
        self.assertEqual(peer.values, [bytes((10, 13, 0))]*2)
        self.wait.assert_called_once()
        self.assertEqual(read, dict(verified=False, mode_candidate='daily',
            start_candidate='06:37', start_offset=5, duration_minutes_candidate=24,
            step='program', layout=True, reads=2, matches=4, chars=10))

    def test_discovered_handle_not_an_assumed_offset(self):
        good = accepted(fixture())
        peer = Scheduled(good, good, relocated=True)
        self.assertEqual(read_program(peer)['reads'], 2)
        self.assertEqual(peer.values, [bytes((10, 14, 0))]*2)

    def test_bad_profile_rejected_before_reading(self):
        peer = Scheduled(wrong=True)
        with self.assertRaisesRegex(ValueError, 'characteristic-mismatch'):
            read_program(peer)
        self.assertEqual(peer.values, [])

    def test_att_error_and_bad_pdu_stop_without_retry(self):
        for reply in (b'', bytes([1,10,13,0,5]), bytes([27,13,0]), bytes(24),
                      accepted(bytes(20)), accepted(fixture()[:-1])):
            peer = Scheduled(reply)
            with self.assertRaises(ValueError):
                read_program(peer)
            self.assertEqual(len(peer.values), 1)

    def test_mismatched_samples_suppress_candidate(self):
        for reply in (accepted(fixture(minute=38)), accepted(fixture()[:-1])):
            peer = Scheduled(accepted(fixture()), reply)
            with self.assertRaisesRegex(ValueError, 'inconsistent-program'):
                read_program(peer)
            self.assertEqual(len(peer.values), 2)

    def test_reports_physical_offsets_without_guessing_ui_number(self):
        for offset in (3, 5, 7, 9):
            for h,m in ((0,0),(0,59),(23,59),(16,18)):
                result = weekly_candidate(fixture(offset,h,m))
                self.assertEqual(result['start_offset'], offset)
                self.assertEqual(result['start_candidate'], '%02d:%02d'%(h,m))
                self.assertIs(result['verified'], False)

    def test_disabled_sentinel_and_bad_times(self):
        for h,m in ((255,3), (255,0), (24,0), (0,60), (128,0)):
            with self.assertRaises(ValueError):
                weekly_candidate(fixture(hour=h, minute=m))
        with self.assertRaisesRegex(ValueError, 'count'):
            weekly_candidate(fixture()[:7]+bytes([9,12])+fixture()[9:])

    def test_refuse_partial_days_cyclic_and_no_days(self):
        for bits in range(256):
            if bits!=127:
                with self.assertRaisesRegex(ValueError, 'days-or-mode'):
                    weekly_candidate(fixture()[:2]+bytes([bits])+fixture()[3:])

    def test_unknown_extension_never_labeled_daily(self):
        for i in range(11, 20):
            with self.assertRaisesRegex(ValueError, 'extension'):
                weekly_candidate(fixture()[:i]+bytes([1])+fixture()[i+1:])

    def test_refuse_unsupported_hours_durations_and_short_inputs(self):
        for bad in (None, bytearray(fixture()), fixture()+bytes(1), bytes(19),
                    bytes([1])+fixture()[1:], fixture(duration=0), fixture(duration=60)):
            with self.assertRaises(ValueError):
                weekly_candidate(bad)


if __name__ == '__main__':
    unittest.main()
