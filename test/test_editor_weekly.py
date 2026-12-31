"""The editor helper uses a simulated peer and no real Bluetooth or service."""
from contextlib import ExitStack, contextmanager, redirect_stderr, redirect_stdout
import errno
import fcntl
from io import BytesIO, StringIO
import os
from pathlib import Path
import select
import socket
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, patch

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root/'setup'), str(root/'diagnostics'), str(root/'test')]
import editor_weekly as editor
import calendar_reader
import read_status
import weekly
from test_program import Interrupted, WeeklyDevice
from test_transport import Gapped, Link
from test_weekly_import import LINE, READS, SESSION, RequestDevice, week


REQUEST = b'{"address":"C2:01:02:03:04:05","addressType":"random"}\n'
ARGS = ['--estimate']
CYCLE = ['--cycle-days']
WEEKLY_STATUS = ['--weekly-status']
CYCLE_STATUS = ['--cycle-days-status']
PROGRAM_STATUS = ['--program-status']
REQUESTED = (WEEKLY_STATUS, CYCLE_STATUS, PROGRAM_STATUS)
IDLE = ['--time-idle']
COUNTDOWN = ['--countdown']
RAIN = ['--rain-status']
ACTIONS = (ARGS, CYCLE, IDLE, COUNTDOWN, RAIN, *REQUESTED)
VERIFIED = 'Garden idle verified'
UNCLASSIFIED = bytes((89, 0, 0, 1, 1, 12, 0))
COUNTDOWN_LINE = 'Garden countdown | unclassified | 61'
REFRESH = bytes((18, 36, 0, 1, 2))
STATUS = bytes((10, 16, 0))
PUBLIC = REQUEST.replace(b'random', b'public').replace(b'C2:', b'02:')


def cycle(code=1, days=3, *, hour=8, **kw):
    frame = week(mask=0, hour=hour, minute=0, **kw)
    return frame[:11] + bytes((code, days, 0, hour)) + bytes(5)


CYCLIC_LINE = 'Garden Cyclic estimate | 3 days | Delay 1 | 08:00 | 24 min'
ESTIMATES = ((WEEKLY_STATUS, week(), LINE), (CYCLE_STATUS, cycle(), CYCLIC_LINE),
             (PROGRAM_STATUS, week(), LINE), (PROGRAM_STATUS, cycle(), CYCLIC_LINE))


class EditorWeekly(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        enter = self.stack.enter_context
        self.device = WeeklyDevice(week(), week())
        self.link = MagicMock()
        self.connect = enter(patch.object(weekly, 'connect_once'))
        self.refresh = enter(patch.object(weekly, 'refresh_once', wraps=weekly.refresh_once))
        self.scan = enter(patch('find_timer.find', side_effect=AssertionError))
        self.local_socket = socket.socket
        self.unexpected = enter(patch('socket.socket', side_effect=AssertionError))
        enter(patch.object(weekly, 'socket', SimpleNamespace(
            AF_BLUETOOTH=31, SOCK_SEQPACKET=5, socket=self.link)))
        self.sleep = enter(patch('read_status.time.sleep'))
        self.account = enter(patch.object(editor, 'ordinary_account', return_value=True))
        self.stdin = SimpleNamespace(isatty=Mock(return_value=False))
        self.stdout = SimpleNamespace(isatty=Mock(return_value=False), fileno=lambda: 1)
        self.host = SimpleNamespace(platform='linux', version_info=(3, 8), stdin=self.stdin,
                                    stdout=self.stdout, flags=SimpleNamespace(isolated=1, no_site=1))
        enter(patch.object(editor, 'sys', self.host))
        self.write = Mock(side_effect=lambda fd, data: len(data))
        enter(patch.object(editor, 'os', SimpleNamespace(write=self.write)))
        self.real_poll = select.poll
        self.pipe = enter(patch('select.poll')).return_value
        self.pipe.poll.return_value = [(1, select.POLLOUT)]

    def tearDown(self):
        self.scan.assert_not_called()
        self.unexpected.assert_not_called()

    def check(self, data=REQUEST, *, args=ARGS, output=None, opened=False, busy=False, lost=False,
              unconfirmed=False):
        self.link.reset_mock()
        self.link.return_value.__enter__.return_value = self.device
        self.connect.reset_mock()
        self.refresh.reset_mock()
        self.write.reset_mock()
        self.stdin.buffer = BytesIO(data)
        with redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
            code = editor.main(args)
        self.assertEqual((out.getvalue(), err.getvalue()), ('', ''))
        expected = 75 if busy else 76 if lost else int(output is None)
        self.assertEqual(code, 77 if unconfirmed else expected)
        if args in REQUESTED:
            self.assertLessEqual(self.refresh.call_count, 1)
            if output is not None:
                self.refresh.assert_called_once()
        else:
            self.refresh.assert_not_called()
        if output is None:
            self.write.assert_not_called()
        else:
            self.write.assert_called_once_with(1, (output + '\n').encode('ascii'))
        self.assertLessEqual(self.stdin.buffer.tell(), len(REQUEST) + 1)
        self.assertEqual(self.link.call_count, int(opened))
        self.assertEqual(self.connect.call_count, int(opened))
        self.assertEqual(self.link.return_value.__exit__.call_count, int(opened))
        if opened:
            self.link.assert_called_once_with(31, 5, 0)
            address = (2, 1) if data == PUBLIC else (194, 2)
            guard = self.connect.call_args.kwargs['guard']
            self.assertTrue(callable(guard))
            self.connect.assert_called_once_with(self.device, bytes((5, 4, 3, 2, 1, *address)), guard=guard)
            if args in (IDLE, COUNTDOWN, RAIN) or args in REQUESTED:
                values = [p for p in self.device.sent if p[0] not in (8, 16)]
                refresh = REFRESH if isinstance(self.device, Gapped) else SESSION
                if getattr(self.device, 'moved', False):
                    refresh = bytes((18, 34, 0, 1, 2))
                expected = [refresh] + (READS if args in REQUESTED else [STATUS] * (2 if args == RAIN else 1))
                self.assertEqual(values, expected[:len(values)])
            else:
                self.assertTrue(all(packet[0] in (8, 10, 16) for packet in self.device.sent))

    def test_random_cached_idle_before_and_after_two_equal_program_samples(self):
        self.check(output=LINE, opened=True)
        self.assertEqual(self.device.values, READS)
        self.sleep.assert_called_once_with(1.4)

    def status_clock(self):
        self.now = 0
        self.stack.enter_context(patch('time.monotonic', side_effect=lambda: self.now/1000))
        self.sleep.side_effect = lambda seconds: self.advance(round(seconds*1000))

    def advance(self, milliseconds):
        self.now += milliseconds

    def test_requested_estimate_uses_one_discovered_session_then_idle_and_matching_pair(self):
        self.status_clock()
        for args, frame, line in ESTIMATES:
            for data, moved in ((REQUEST, False), (PUBLIC, True)):
                with self.subTest(args=args, moved=moved):
                    self.now = 0
                    self.device = RequestDevice(first=frame, second=frame, moved=moved)
                    self.sleep.reset_mock()
                    self.check(data, args=args, opened=True, output=line)
                    self.assertEqual([p[0] for p in self.device.sent], [16]*5 + [8]*11 + [18, 10, 10, 10, 10])
                    self.assertEqual([call.args for call in self.sleep.call_args_list], [(1.2,), (1.4,)])
                    self.assertFalse(self.device.queue)

    def test_requested_estimate_refuses_short_send_unconfirmed_idle_or_wrong_program(self):
        self.status_clock()
        for args, frame, _ in ESTIMATES:
            with patch.object(weekly, 'refresh_once', None):
                self.check(args=args)
            other = week() if args == CYCLE_STATUS else cycle()
            if args == PROGRAM_STATUS:
                other = frame[:-1] + b'\x01'
            for options, expected in (
                (dict(sent=4), []), (dict(ack=b'\x01\x12\x21\x00\x05'), []),
                (dict(status=bytes(7)), [STATUS]), (dict(status=UNCLASSIFIED), [STATUS]),
                (dict(status=bytes((89, 1, 0, 0, 1, 12, 0))), [STATUS]),
                (dict(status=bytes((88, 0, 0, 1, 0, 12, 1))), [STATUS]),
                (dict(status=bytes(6)), [STATUS]),
                (dict(second=frame[:-1]), READS[:3]), (dict(second=frame[:1]+b'\x17'+frame[2:]), READS[:3]),
                (dict(first=other, second=other), READS[:2] if args == WEEKLY_STATUS else READS),
            ):
                with self.subTest(args=args, options=options):
                    self.now = 0
                    self.device = RequestDevice(**{'first': frame, 'second': frame, **options})
                    self.check(args=args, opened=True)
                    self.assertEqual(self.device.values, [SESSION] + expected)

    def test_unconfirmed_status_is_distinct_only_for_program_reads(self):
        self.status_clock()
        for args in ACTIONS:
            for opaque, tail in ((0, 1), (29, 137), (255, 255)):
                with self.subTest(args=args, opaque=opaque, tail=tail):
                    self.now = 0
                    status = bytes((88, 0, 0, 0, 0, opaque, tail))
                    program = args not in (IDLE, COUNTDOWN, RAIN)
                    self.device = RequestDevice() if program else Gapped()
                    self.device.status = status
                    self.sleep.reset_mock()
                    line = f'Garden rain indicator | {tail}' if args == RAIN else None
                    self.check(args=args, opened=True, unconfirmed=program, output=line)
                    if program:
                        self.link.return_value.__exit__.assert_called_once_with(None, None, None)
                    sent = [p for p in self.device.sent if p[0] not in (8, 16)]
                    if args in (ARGS, CYCLE):
                        self.assertEqual(sent, [STATUS])
                        self.sleep.assert_not_called()
                    elif args == RAIN:
                        self.assertEqual(sent, [REFRESH, STATUS, STATUS])
                        self.assertEqual([call.args for call in self.sleep.call_args_list], [(1.2,), (0.6,)])
                    else:
                        self.assertEqual(sent, [SESSION if program else REFRESH, STATUS])
                        self.sleep.assert_called_once_with(1.2)

    def test_rain_indicator_needs_two_matching_quiet_packets_and_exposes_only_the_last_number(self):
        self.status_clock()
        for data, tail in ((PUBLIC, 0), (REQUEST, 7), (PUBLIC, 255)):
            self.now = 0
            self.device = Gapped()
            self.device.status = bytes((88, 0, 0, 0, 0, 179, tail))
            self.check(data, args=RAIN, opened=True, output=f'Garden rain indicator | {tail}')
            self.assertEqual(self.device.sent[-3:], [REFRESH, STATUS, STATUS])
            self.assertEqual(self.now, 1800)

        quiet = bytes((88, 0, 0, 0, 0, 179, 1))
        for changed in (quiet[:-1], quiet + b'\x00', bytes(7), UNCLASSIFIED,
                        *(quiet[:i] + bytes([quiet[i] ^ 1]) + quiet[i+1:] for i in range(7))):
            for initial in (False, True):
                # Equal but unknown tags, modes or countdowns are invalid.
                if initial and len(changed) == 7 and changed[:5] == quiet[:5]:
                    continue
                with self.subTest(initial=initial, changed=changed):
                    self.now = 0
                    self.device = Gapped()
                    self.device.status = changed if initial else quiet
                    receive = self.device.recv
                    def reply(size):
                        packet = receive(size)
                        if self.device.sent[-1] == STATUS:
                            self.device.status = changed
                        return packet
                    self.device.recv = reply
                    self.check(args=RAIN, opened=True)
                    self.assertEqual(self.device.sent.count(STATUS), 1 if initial else 2)

    def test_rain_indicator_cannot_shorten_the_gap_or_renew_the_deadline(self):
        self.status_clock()
        for ack, first, wait, second, close, reads, ok in (
            (0, 0, 599, 0, 0, 1, False), (0, 0, 600, 0, 0, 2, True),
            (0, 0, 2500, 0, 0, 1, False), (0, 1900, 600, 0, 0, 1, False),
            (0, 1600, 600, 299, 0, 2, True), (0, 1600, 600, 300, 0, 2, False),
            (2100, 0, 600, 1400, 0, 2, False), (0, 0, 600, 0, 3000, 2, False)
        ):
            with self.subTest(ack=ack, first=first, wait=wait, second=second, close=close):
                self.now = 0
                self.device = Gapped()
                receive = self.device.recv
                def reply(size):
                    if self.device.sent[-1] == REFRESH:
                        self.advance(ack)
                    if self.device.sent[-1] == STATUS:
                        self.advance(first if self.device.sent.count(STATUS) == 1 else second)
                    return receive(size)
                self.device.recv = reply
                self.sleep.side_effect = lambda seconds: self.advance(1200 if seconds == 1.2 else wait)
                self.link.return_value.__exit__.side_effect = lambda *_: self.advance(close)
                self.check(args=RAIN, opened=True, output='Garden rain indicator | 0' if ok else None)
                self.assertEqual(self.device.sent.count(STATUS), reads)

    def test_rain_indicator_withholds_result_on_late_conflict_cancel_or_failure(self):
        self.status_clock()
        for stage in ('gap', 'second', 'close'):
            for fault in ('bridge', 'editor', 'error'):
                with self.subTest(stage=stage, fault=fault), open(weekly.transport.__file__, 'rb') as worker:
                    self.now = 0
                    self.device = Gapped()
                    self.pipe.poll.return_value = [(1, select.POLLOUT)]
                    def fail(at):
                        if at == stage:
                            if fault == 'bridge':
                                self.assertTrue(weekly.transport.mark_worker(worker))
                            elif fault == 'editor':
                                self.pipe.poll.return_value = [(1, select.POLLOUT | select.POLLERR)]
                            else:
                                raise OSError('private')
                    def settle(seconds):
                        self.advance(round(1000*seconds))
                        if seconds == 0.6:
                            fail('gap')
                    receive = self.device.recv
                    def reply(size):
                        if self.device.sent.count(STATUS) == 2:
                            fail('second')
                        return receive(size)
                    self.device.recv = reply
                    self.sleep.side_effect = settle
                    self.link.return_value.__exit__.side_effect = lambda *_: fail('close')
                    self.check(args=RAIN, opened=True, busy=fault == 'bridge')
                    self.assertEqual(self.device.sent.count(STATUS), 1 if stage == 'gap' else 2)

    def test_estimates_require_idle_after_the_pair_even_when_the_program_never_changes(self):
        self.status_clock()
        # Only the opaque field may drift. A busy or malformed status never
        # identifies a suspension, even if its last byte is also nonzero.
        for args, frame, line in ((ARGS, week(), LINE), (CYCLE, cycle(), CYCLIC_LINE), *ESTIMATES):
            for final, ok, unconfirmed in (
                (bytes((88, 0, 0, 0, 0, 63, 0)), True, False),
                (bytes((88, 0, 0, 0, 0, 64, 1)), False, True),
                (bytes((88, 0, 0, 0, 0, 31, 255)), False, True),
                (bytes((89, 1, 0, 0, 8, 64, 0)), False, False),
                (bytes((89, 0, 0, 0, 8, 64, 1)), False, False),
                (bytes((88, 0, 0, 0, 0, 64)), False, False),
                (bytes((88, 0, 0, 0, 0, 64, 1, 0)), False, False),
            ):
                with self.subTest(args=args, line=line, final=final):
                    self.now = 0
                    self.device = RequestDevice(first=frame, second=frame, final_status=final)
                    self.check(args=args, opened=True, output=line if ok else None, unconfirmed=unconfirmed)
                    self.assertEqual(self.device.values, ([SESSION] if args in REQUESTED else []) + READS)
                    self.assertFalse(self.device.queue)

    def test_unconfirmed_status_requires_normal_close_and_a_live_editor(self):
        self.status_clock()
        status = bytes((88, 0, 0, 0, 0, 17, 3))
        for args in (ARGS, CYCLE, *REQUESTED):
            for fault in ('close', 'busy', 'client'):
                with self.subTest(args=args, fault=fault):
                    self.now = 0
                    self.device = RequestDevice(status=status)
                    self.pipe.poll.return_value = [(1, select.POLLOUT)]
                    def finish(kind, error, trace):
                        if fault == 'busy':
                            raise weekly.ReaderBusy()
                        if fault == 'close':
                            raise OSError('private')
                        self.pipe.poll.return_value = [(1, select.POLLERR)]
                    self.link.return_value.__exit__.side_effect = finish
                    self.check(args=args, opened=True)
                    self.assertEqual(self.device.values, ([SESSION] if args in REQUESTED else []) + [STATUS])

    def test_program_status_decodes_only_the_one_pair_on_this_link(self):
        self.status_clock()
        for frame, line in (
            (week(mask=65, offset=3, hour=0, minute=0, duration=1),
             'Garden Weekly estimate | Sun Sat | Start 1 | 00:00 | 1 min'),
            *((cycle(code, count, hour=23, duration=59),
               f'Garden Cyclic estimate | {count} days | Delay {code} | 23:00 | 59 min')
              for code, count in ((0, 3), (1, 3), (1, 4), (1, 6))),
        ):
            with self.subTest(line=line), \
                    patch.object(calendar_reader, 'weekly_estimate', wraps=calendar_reader.weekly_estimate) as plan, \
                    patch.object(calendar_reader, 'cycle_settings_estimate',
                                 wraps=calendar_reader.cycle_settings_estimate) as settings:
                self.now = 0
                self.device = RequestDevice(first=frame, second=frame)
                self.check(args=PROGRAM_STATUS, opened=True, output=line)
                self.assertEqual(self.device.values, [SESSION] + READS)
                plan.assert_called_once_with((frame, frame), day_bits=tuple(range(7)))
                settings.assert_called_once_with((frame, frame))

    def test_cyclic_counter_notice_only_for_an_exact_idle_stored_pair(self):
        self.status_clock()
        value = cycle(3, 3, duration=1)
        for frame in (value, cycle(3, 3, hour=23, duration=1)):
            self.now = 0
            self.device = RequestDevice(first=frame, second=frame)
            self.check(args=PROGRAM_STATUS, opened=True, output='Garden Cyclic counter | 3')
            self.assertEqual(self.device.values, [SESSION] + READS)
            with self.assertRaises(ValueError):
                calendar_reader.cycle_settings_estimate((frame, frame))
        for args in (CYCLE_STATUS, WEEKLY_STATUS):
            self.now = 0
            self.device = RequestDevice(first=value, second=value)
            self.check(args=args, opened=True)
        for other in (cycle(3, 4, duration=1), cycle(3, 3, duration=2),
                      cycle(2, 3, duration=1), cycle(3, 3, hour=0, duration=1),
                      value[:14] + bytes([10]) + value[15:], value[:-1] + bytes([1])):
            for first in (value, other):
                self.now = 0
                self.device = RequestDevice(first=first, second=other)
                self.check(args=PROGRAM_STATUS, opened=True)
        for final, unconfirmed in ((UNCLASSIFIED, False), (bytes((88, 0, 0, 0, 0, 63, 2)), True)):
            self.now = 0
            self.device = RequestDevice(first=value, second=value, final_status=final)
            self.check(args=PROGRAM_STATUS, opened=True, unconfirmed=unconfirmed)
            self.assertEqual(self.device.values, [SESSION] + READS)

    def test_program_status_refuses_leftovers_unknown_shapes_and_mixed_pairs_without_retry(self):
        self.status_clock()
        for frame in (bytes(20), week(mask=0), week(mask=128), week(duration=60),
                      week()[:3] + b'\x07\x00' + week()[5:], week()[:11] + cycle()[11:],
                      cycle(0, 4), cycle(0, 6), cycle(1, 5), cycle(hour=0), cycle(offset=7),
                      cycle()[:14] + b'\x09' + cycle()[15:], cycle()[:-1] + b'\x01'):
            with self.subTest(frame=frame):
                self.now = 0
                self.device = RequestDevice(first=frame, second=frame)
                self.check(args=PROGRAM_STATUS, opened=True)
                self.assertEqual(self.device.values, [SESSION] + READS)
        for first, second in ((week(), cycle()), (cycle(), week()), (cycle(), cycle()+b'\x00'),
                              (week()[:-1], week()), (cycle()+b'\x00', cycle())):
            with self.subTest(first=first, second=second):
                self.now = 0
                self.device = RequestDevice(first=first, second=second)
                self.check(args=PROGRAM_STATUS, opened=True)
                self.assertEqual(self.device.values, [SESSION] + READS[:3 if len(first) == 20 else 2])

    def test_program_status_refuses_overlapping_decoders(self):
        self.status_clock()
        # Future changes to either decoder must not turn two matches into
        # a preference for one format or a second trip to the timer.
        with patch.object(calendar_reader, 'cycle_settings_estimate',
                          return_value=dict(days=3, delay=1, at='08:00', minutes=24)):
            self.device = RequestDevice()
            self.check(args=PROGRAM_STATUS, opened=True)
            self.assertEqual(self.device.values, [SESSION] + READS)

    def test_program_status_requires_one_complete_bounded_result(self):
        proof = dict(verified=False, layout=True, matches=4, chars=10, step='program', reads=2)
        plan = dict(mode='weekly', days=[1], starts=['12:34', None, None, None], minutes=15)
        settings = dict(days=3, delay=1, at='08:00', minutes=24)
        cyclic = dict(cycle_days=3, cycle_settings=settings)
        for fields in (dict(cycle_counter=True), dict(cycle_counter=3.0), dict(cycle_counter=2),
                       dict(cycle_counter=3, program=plan), dict(cycle_counter=3, **cyclic),
                       dict(cycle_counter=3, layout=1), {}, dict(program=plan, **cyclic), dict(program=plan, cycle_days=3),
                       dict(cycle_days=3), dict(cycle_settings=settings),
                       dict(program=plan, raw='private'), dict(**cyclic, extra=True),
                       dict(program=dict(plan, extra=True)), dict(program=dict(plan, minutes=True)),
                       dict(program=dict(plan, starts=['12:34\n', None, None, None])),
                       dict(cycle_days=3, cycle_settings=dict(settings, extra=True)),
                       dict(cycle_days=3, cycle_settings=dict(settings, days=4)),
                       dict(cycle_days=3, cycle_settings=dict(settings, at='08:00\n')),
                       dict(**cyclic, reads=2.0), dict(program=plan, verified=0)):
            with self.subTest(fields=fields), \
                    patch.object(read_status, 'read_stored_program', return_value={**proof, **fields}):
                self.check(args=PROGRAM_STATUS, opened=True)

    def test_requested_estimate_closed_pipe_before_open_at_send_and_after_replies(self):
        self.status_clock()
        with patch.object(select, 'poll', self.real_poll):
            for args, frame, _ in ESTIMATES:
                for stage, expected in (('open', []), ('arming', []), ('ack', [SESSION]),
                                        ('first', [SESSION]+READS[:2]), ('close', [SESSION]+READS)):
                    with self.subTest(args=args, stage=stage):
                        self.now = 0
                        self.device = RequestDevice(first=frame, second=frame)
                        read_fd, write_fd = os.pipe()
                        with os.fdopen(read_fd, 'rb') as reader, os.fdopen(write_fd, 'wb') as writer:
                            self.stdout.fileno = writer.fileno
                            if stage == 'open':
                                reader.close()
                            def arm(_):
                                if stage == 'arming' and self.refresh.called and not self.device.values:
                                    reader.close()
                            receive = self.device.recv
                            def reply(size):
                                value = receive(size)
                                if stage in ('ack', 'first') and self.device.values == expected:
                                    reader.close()
                                return value
                            self.device.settimeout, self.device.recv = arm, reply
                            self.link.return_value.__exit__.side_effect = (
                                (lambda *_: reader.close()) if stage == 'close' else None)
                            self.check(args=args, opened=stage != 'open')
                            self.assertTrue(reader.closed)
                            self.assertEqual(self.device.values, expected)

    def test_requested_estimate_keeps_original_refresh_and_status_deadlines(self):
        self.status_clock()
        for args, frame, _ in ESTIMATES:
            for stage, expected in (('pipe', []), ('ack', [SESSION]), ('status', [SESSION, STATUS])):
                with self.subTest(args=args, stage=stage):
                    self.now = 0
                    self.device = RequestDevice(first=frame, second=frame)
                    def ready(_):
                        if stage == 'pipe' and self.refresh.called and not self.device.values:
                            self.advance(2200)
                        return [(1, select.POLLOUT)]
                    self.pipe.poll.side_effect = ready
                    receive = self.device.recv
                    def reply(size):
                        value = receive(size)
                        if stage == 'ack' and self.device.values == [SESSION]:
                            self.advance(2200)
                        if stage == 'status' and self.device.values == [SESSION, STATUS]:
                            self.advance(2500)
                        return value
                    self.device.recv = reply
                    self.check(args=args, opened=True)
                    self.assertEqual(self.device.values, expected)

    def test_post_ack_pipe_delay_cannot_extend_the_status_window(self):
        self.status_clock()
        for args, frame, line in ESTIMATES:
            for delay in (499, 500, 1000):
                with self.subTest(args=args, delay=delay):
                    self.now = 0
                    self.device = RequestDevice(first=frame, second=frame)
                    received = False
                    def ready(_):
                        nonlocal received
                        if self.device.values == [SESSION] and self.device.acked and not received:
                            received = True
                            self.advance(2000)
                        return [(1, select.POLLOUT)]
                    self.pipe.poll.side_effect = ready
                    receive = self.device.recv
                    self.device.acked = False
                    def reply(size):
                        value = receive(size)
                        if self.device.values == [SESSION]:
                            self.device.acked = True
                        elif self.device.values == [SESSION, STATUS]:
                            self.advance(delay)
                        return value
                    self.device.recv = reply
                    timely = delay < 500
                    self.check(args=args, opened=True, output=line if timely else None)
                    self.assertTrue(received)
                    self.assertEqual(self.device.values, [SESSION] + (READS if timely else [STATUS]))

    def test_idle_refresh_only_once_on_the_discovered_session(self):
        self.status_clock()
        with patch.object(weekly.transport.Timer, 'act', side_effect=AssertionError) as act:
            for data, device in ((REQUEST, Gapped()), (PUBLIC, Link())):
                self.device = device
                self.sleep.reset_mock()
                self.check(data, args=IDLE, opened=True, output=VERIFIED)
                self.assertEqual([p[0] for p in device.sent],
                                 [16]*(6 if data == REQUEST else 5) + [8]*11 + [18, 10])
                self.sleep.assert_called_once_with(1.2)
                self.assertEqual(device.sent[-1], STATUS)
                self.assertEqual(len(device.writes()), 1)
            act.assert_not_called()

    def test_idle_connect_loss_from_transport_has_no_packet_output_or_retry(self):
        self.connect.side_effect = weekly.transport.connect_once
        for stage, number, lost in (
            ('connect', errno.ENOTCONN, True), ('pending', errno.EIO, True),
            ('pending', errno.ENOSYS, True), ('connect', errno.EIO, False),
            ('bind', errno.ENOTCONN, False), ('pending', errno.ECONNREFUSED, False),
        ):
            with self.subTest(stage=stage, number=number), patch('ctypes.CDLL') as lib, \
                    patch('socket.AF_BLUETOOTH', 31, create=True), \
                    patch('ctypes.get_errno', return_value=errno.EINPROGRESS if stage == 'pending' else number), \
                    patch('select.select') as wait:
                self.device = Gapped()
                self.device.fileno = lambda: 7
                self.device.getsockopt = Mock(return_value=number)
                lib.return_value.bind.return_value = -1 if stage == 'bind' else 0
                lib.return_value.connect.return_value = -1
                wait.return_value = [], [self.device], []
                self.check(args=IDLE, opened=True, lost=lost)
                lib.return_value.bind.assert_called_once()
                self.assertEqual(lib.return_value.connect.call_count, int(stage != 'bind'))
                self.assertEqual(wait.call_count, int(stage == 'pending'))
                self.assertEqual(self.device.getsockopt.call_count, int(stage == 'pending'))
                self.assertFalse(self.device.sent)
                self.sleep.assert_not_called()

    def test_only_idle_or_exhausted_stored_or_rain_connections_report_loss(self):
        class OtherLoss(weekly.transport.ConnectLost):
            pass

        self.status_clock()
        for args in ACTIONS:
            for failure, number, lost in (
                (weekly.transport.ConnectLost, errno.EHOSTUNREACH, True),
                (weekly.transport.PendingConnectLost, errno.EIO, True),
                (OtherLoss, errno.EHOSTUNREACH, False), (OSError, errno.EHOSTUNREACH, False),
            ):
                with self.subTest(args=args, failure=failure):
                    self.sleep.reset_mock()
                    if args in (PROGRAM_STATUS, RAIN) and lost:
                        def fail(*_):
                            raise failure(number, 'connect')
                        devices = self.program_attempt(fail, outcome=76, rain=args == RAIN)
                        self.assertEqual(len(devices), 2)
                        self.assertTrue(all(not d.sent for d in devices))
                    else:
                        self.connect.side_effect = failure(number, 'connect')
                        self.check(args=args, opened=True, lost=lost and args == IDLE)
                        self.assertFalse(self.device.sent)
                        self.sleep.assert_not_called()

    def program_attempt(self, connect, *, outcome=1, frame=None, closing=None, rain=False):
        """Distinct, exhaustible socket lifetimes and real reader locks."""
        self.now = 0
        self.pipe.poll.return_value = [(1, select.POLLOUT)]
        self.connect.reset_mock()
        self.refresh.reset_mock()
        self.write.reset_mock()
        self.stdin.buffer = BytesIO(REQUEST)
        self.sleep.reset_mock()
        events, devices = [], []

        def opening(*args):
            self.assertEqual(args, (31, 5, 0))
            self.assertLess(len(devices), 2)
            self.assertTrue(all(d.fileno() < 0 for d in devices))
            index = len(devices)
            raw = frame or week()
            device = Gapped() if rain else RequestDevice(first=raw, second=raw)
            device.fileno = Mock(return_value=10 + index)
            device.setblocking = Mock()
            devices.append(device)
            events.append('open')
            def close(*_):
                events.append('close')
                device.fileno.return_value = -1
                if closing:
                    return closing(index, device)
            cm = MagicMock()
            cm.__enter__.return_value = device
            cm.__exit__.side_effect = close
            return cm

        def attempt(device, peer, *, guard):
            self.assertEqual(peer, bytes([5, 4, 3, 2, 1, 194, 2]))
            self.assertIs(device, devices[-1])
            events.append('connect')
            return connect(len(devices) - 1, device, peer, guard)

        with patch.object(weekly.socket, 'socket', side_effect=opening), \
                patch.object(weekly, 'connect_once', side_effect=attempt), \
                redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
            code = editor.main(RAIN if rain else PROGRAM_STATUS)
        self.assertEqual((out.getvalue(), err.getvalue()), ('', ''))
        self.assertEqual(code, outcome)
        if code:
            self.write.assert_not_called()
        else:
            line = 'Garden rain indicator | 7' if rain else (CYCLIC_LINE if frame else LINE)
            self.write.assert_called_once_with(1, (line + '\n').encode())
        self.assertEqual(events, ['open', 'connect', 'close'] * len(devices))
        self.assertLessEqual(self.refresh.call_count, 1)
        self.assertTrue(all(not d.sent for d in devices[:-1]))
        return devices

    def test_rain_open_can_recover_before_discovery_and_refreshes_only_once(self):
        self.status_clock()
        with open(weekly.__file__, 'rb') as other:
            def held():
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            def attempt(index, device, peer, guard):
                held()
                guard()
                if not index:
                    self.advance(10800)
                    raise weekly.transport.PendingConnectLost(errno.EIO, 'lost')
                device.status = bytes((88, 0, 0, 0, 0, 179, 7))
            first, second = self.program_attempt(attempt, rain=True, outcome=0, closing=lambda *_: held())
            self.assertFalse(first.sent)
            self.assertEqual([p for p in second.sent if p[0] not in (8, 16)], [REFRESH, STATUS, STATUS])
            fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_rain_open_stops_on_expiry_client_loss_worker_or_any_communication(self):
        self.status_clock()
        for stage in ('deadline', 'cancelled', 'busy', 'after-open', 'discovery', 'refresh', 'status'):
            with self.subTest(stage=stage), open(weekly.transport.__file__, 'rb') as worker:
                def fail():
                    raise weekly.transport.ConnectLost(errno.ETIMEDOUT, 'lost')
                def attempt(index, device, peer, guard):
                    guard()
                    if stage == 'deadline':
                        self.advance(13000)
                        fail()
                    if stage == 'cancelled':
                        self.pipe.poll.return_value = []
                        fail()
                    if stage == 'busy':
                        self.assertTrue(weekly.transport.mark_worker(worker))
                        fail()
                    if stage == 'after-open':
                        self.pipe.poll.return_value = []
                        return
                    reply = device.recv
                    def receive(size):
                        last = device.sent[-1]
                        if stage == 'discovery' or last == (REFRESH if stage == 'refresh' else STATUS):
                            fail()
                        return reply(size)
                    device.recv = receive
                # Only the opening deadline qualifies. Discovery and later failures stay unknown.
                outcome = {'deadline': 76, 'busy': 75}.get(stage, 1)
                devices = self.program_attempt(attempt, rain=True, outcome=outcome)
                self.assertEqual(len(devices), 1)
                sent = devices[0].sent
                self.assertEqual(sent.count(REFRESH), int(stage in ('refresh', 'status')))
                self.assertEqual(sent.count(STATUS), int(stage == 'status'))
                self.assertEqual(bool(sent), stage in ('discovery', 'refresh', 'status'))

    def test_stored_reopens_once_before_discovery_with_original_reader_lock(self):
        self.status_clock()
        for failure, ms, frame in ((weekly.transport.ConnectLost, 5738, None),
                                   (weekly.transport.PendingConnectLost, 9694, cycle())):
            with self.subTest(failure=failure), open(weekly.__file__, 'rb') as other:
                def locked():
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
                def attempt(index, device, peer, guard):
                    locked()
                    guard()
                    if not index:
                        self.advance(ms)
                        raise failure(errno.EIO if frame else errno.EHOSTUNREACH, 'connect')
                    self.assertGreater(self.now, ms)
                    self.advance(2400)
                def sleep(seconds):
                    locked()
                    self.advance(round(seconds*1000))
                self.sleep.side_effect = sleep
                devices = self.program_attempt(attempt, outcome=0, frame=frame,
                                               closing=lambda *_: locked())
                self.assertEqual(len(devices), 2)
                self.assertEqual([p[0] for p in devices[1].sent], [16]*5 + [8]*11 + [18, 10, 10, 10, 10])
                self.assertEqual(devices[1].values, [SESSION] + READS)
                self.assertFalse(devices[1].queue)
                self.assertEqual(self.refresh.call_count, 1)
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_stored_real_connect_recovers_pending_only_and_never_binds_twice_on_other_errors(self):
        self.status_clock()
        for where, error, recover in [('bind', errno.ENOTCONN, False), ('connect', errno.EIO, False),
                                      ('pending', errno.ECONNREFUSED, False), ('pending', errno.ENOSYS, True),
                                      ('pending', errno.EIO, True), ('connect', errno.ETIMEDOUT, True)]:
            with self.subTest(where=where, error=error), patch('ctypes.CDLL') as lib, \
                    patch('socket.AF_BLUETOOTH', 31, create=True), \
                    patch('ctypes.get_errno', return_value=errno.EINPROGRESS if where == 'pending' else error), \
                    patch('select.select', side_effect=lambda r, w, x, t: ([], w, [])):
                def attempt(index, device, peer, guard):
                    lib.return_value.bind.return_value = -1 if where == 'bind' else 0
                    lib.return_value.connect.return_value = -1 if not index or where == 'pending' else 0
                    device.getsockopt = Mock(return_value=0 if index else error)
                    weekly.transport.connect_once(device, peer, guard=guard)
                devices = self.program_attempt(attempt, outcome=int(not recover))
                self.assertEqual(len(devices), 2 if recover else 1)
                self.assertEqual(lib.return_value.bind.call_count, len(devices))
                self.assertEqual(lib.return_value.connect.call_count, 0 if where == 'bind' else len(devices))
                self.assertTrue(all(d.getsockopt.call_count == int(where == 'pending') for d in devices))
                self.assertEqual(devices[-1].values, [SESSION] + READS if recover else [])

    def test_stored_second_connect_requires_exact_transport_loss_and_empty_result(self):
        self.status_clock()
        for stage, error, outcome in [
            ('connect', errno.ENOTCONN, 76), ('connect', errno.EHOSTUNREACH, 76),
            ('connect', errno.ETIMEDOUT, 76), ('connect', errno.EHOSTDOWN, 76),
            ('pending', errno.ENOSYS, 76), ('pending', errno.EIO, 76),
            ('pending', errno.ECONNREFUSED, 1), ('connect', errno.EIO, 1),
            ('connect', errno.ENOSYS, 1), ('bind', errno.ENOTCONN, 1),
            ('inspection', errno.ENOTCONN, 1),
        ]:
            with self.subTest(stage=stage, error=error), patch('ctypes.CDLL') as lib, \
                    patch('socket.AF_BLUETOOTH', 31, create=True), \
                    patch('ctypes.get_errno', return_value=errno.EINPROGRESS
                          if stage in ('pending', 'inspection') else error), \
                    patch('select.select', side_effect=lambda r, w, x, t: ([], w, [])):
                def attempt(index, device, peer, guard):
                    if not index:
                        raise weekly.transport.PendingConnectLost(errno.EIO, 'connect')
                    lib.return_value.bind.return_value = -1 if stage == 'bind' else 0
                    lib.return_value.connect.return_value = -1
                    device.getsockopt = Mock(return_value=error)
                    if stage == 'inspection':
                        device.getsockopt.side_effect = OSError(error, 'inspection')
                    weekly.transport.connect_once(device, peer, guard=guard)

                devices = self.program_attempt(attempt, outcome=outcome)
                self.assertEqual(len(devices), 2)
                self.assertTrue(all(not d.sent for d in devices))
                self.assertEqual(lib.return_value.connect.call_count, int(stage != 'bind'))
                self.assertEqual(devices[1].getsockopt.call_count, int(stage in ('pending', 'inspection')))

    def test_stored_deadline_requires_a_pending_connect_and_an_intact_client(self):
        self.status_clock()
        for stage in ('before', 'pending', 'cancel', 'worker', 'cleanup', 'returned', 'generic', 'late-error'):
            with self.subTest(stage=stage), open(weekly.transport.__file__, 'rb') as worker:
                def attempt(index, device, peer, guard):
                    if stage != 'before':
                        guard()
                    self.now = 13000
                    if stage == 'returned':
                        return
                    if stage == 'generic':
                        raise ValueError('connect-timeout')
                    if stage == 'late-error':
                        raise TimeoutError(errno.ETIMEDOUT, 'connect')
                    guard()

                def close(index, device):
                    if stage == 'cancel':
                        self.pipe.poll.return_value = []
                    if stage == 'worker':
                        self.assertTrue(weekly.transport.mark_worker(worker))
                    if stage == 'cleanup':
                        raise weekly.transport.ConnectLost(errno.ENOTCONN, 'cleanup')

                outcome = {'pending': 76, 'worker': 75}.get(stage, 1)
                devices = self.program_attempt(attempt, closing=close, outcome=outcome)
                self.assertEqual(len(devices), 1)
                self.assertFalse(devices[0].sent)
                self.sleep.assert_not_called()

    def test_stored_loss_must_survive_final_guards_and_socket_cleanup(self):
        self.status_clock()
        for stage in ('client', 'worker', 'guard', 'reader', 'clock', 'descriptor', 'close', 'second-guard'):
            with self.subTest(stage=stage), open(weekly.transport.__file__, 'rb') as worker, \
                    patch.object(weekly, 'check_reader', wraps=weekly.check_reader) as probe:
                def attempt(index, device, peer, guard):
                    if index and stage == 'second-guard':
                        probe.side_effect = weekly.transport.ConnectLost(errno.ENOTCONN, 'guard')
                        guard()
                    guard()
                    self.advance(100)
                    raise weekly.transport.ConnectLost(errno.ENOTCONN, 'connect')

                def close(index, device):
                    if not index:
                        return
                    if stage == 'client':
                        self.pipe.poll.return_value = [(1, select.POLLOUT | select.POLLERR)]
                    if stage == 'worker':
                        self.assertTrue(weekly.transport.mark_worker(worker))
                    if stage == 'guard':
                        probe.side_effect = weekly.transport.PendingConnectLost(errno.EIO, 'guard')
                    if stage == 'reader':
                        probe.call_args.args[0].close()
                    if stage == 'clock':
                        self.now -= 1
                    if stage == 'descriptor':
                        device.fileno.return_value = 11
                    if stage == 'close':
                        raise weekly.transport.ConnectLost(errno.ENOTCONN, 'cleanup')

                devices = self.program_attempt(attempt, closing=close, outcome=75 if stage == 'worker' else 1)
                self.assertEqual(len(devices), 2)
                self.assertTrue(all(not d.sent for d in devices))

    def test_stored_release_can_still_veto_loss(self):
        self.status_clock()
        for stage in ('client', 'worker', 'close', 'clock', 'suppressed'):
            with self.subTest(stage=stage), open(weekly.transport.__file__, 'rb') as worker:
                @contextmanager
                def opener(path, mode):
                    with open(path, mode) as reference:
                        yield reference
                    if path == weekly.__file__:
                        if stage == 'worker':
                            self.assertTrue(weekly.transport.mark_worker(worker))
                        if stage == 'client':
                            self.pipe.poll.return_value = []
                        if stage == 'close':
                            raise weekly.transport.ConnectLost(errno.ENOTCONN, 'release')
                        if stage == 'clock':
                            self.now -= 1

                def attempt(index, device, peer, guard):
                    if stage == 'suppressed':
                        raise OSError(errno.ENOTCONN, 'generic')
                    raise weekly.transport.ConnectLost(errno.ENOTCONN, 'connect')

                with patch.object(weekly, 'open', opener, create=True):
                    devices = self.program_attempt(attempt, closing=lambda *_: stage == 'suppressed',
                                                   outcome=75 if stage == 'worker' else 1)
                self.assertEqual(len(devices), 1 if stage == 'suppressed' else 2)
                self.assertTrue(all(not d.sent for d in devices))

    def test_stored_slow_second_open_still_refreshes_just_once(self):
        self.status_clock()

        def attempt(index, device, peer, guard):
            guard()
            if not index:
                self.advance(4700)
                raise weekly.transport.ConnectLost(errno.ENOTCONN, 'connect')
            self.assertEqual(self.now, 4900)
            self.advance(9600)
            guard()

        first, second = self.program_attempt(attempt, outcome=0)
        self.assertFalse(first.sent)
        self.assertEqual(second.values, [SESSION] + READS)
        self.refresh.assert_called_once()

    def test_early_loss_does_not_buy_a_longer_second_socket(self):
        self.status_clock()

        def attempt(index, device, peer, guard):
            if not index:
                self.advance(1000)
                raise weekly.transport.ConnectLost(errno.ENOTCONN, 'connect')
            self.advance(13001)

        devices = self.program_attempt(attempt)
        self.assertEqual(len(devices), 2)
        self.assertFalse(any(device.sent for device in devices))

    def test_stored_respects_first_and_combined_open_deadlines(self):
        self.status_clock()
        for stage in ('first', 'first-close', 'delay', 'second', 'post-connect', 'guard'):
            with self.subTest(stage=stage):
                def close(index, device):
                    if not index and stage == 'first-close':
                        self.now = 13000
                def attempt(index, device, peer, guard):
                    if not index:
                        self.now = {'first':13000, 'delay':12999}.get(stage, 9694)
                        raise weekly.transport.ConnectLost(errno.ENOTCONN, 'connect')
                    if stage == 'post-connect':
                        def late(_):
                            self.now = 18000
                            return [(1, select.POLLOUT)]
                        self.pipe.poll.side_effect = late
                    else:
                        self.now = 18000
                        if stage == 'guard':
                            guard()
                outcome = 76 if stage in ('first', 'first-close', 'delay') else 1
                devices = self.program_attempt(attempt, closing=close, outcome=outcome)
                self.pipe.poll.side_effect = None
                self.assertEqual(len(devices), 1 if stage in ('first', 'first-close', 'delay') else 2)
                self.assertTrue(all(not d.sent for d in devices))

    def test_stored_cancel_worker_or_close_error_prevents_another_socket(self):
        self.status_clock()
        for stage in ('cancel', 'worker', 'cleanup', 'not-closed', 'guard', 'moved', 'backoff'):
            with self.subTest(stage=stage), open(weekly.transport.__file__, 'rb') as worker, \
                    patch.object(weekly.os.path, 'samefile', wraps=weekly.os.path.samefile) as samefile:
                def fail():
                    raise weekly.transport.PendingConnectLost(errno.EIO, 'connect')
                def attempt(index, device, peer, guard):
                    if stage == 'guard':
                        self.pipe.poll.side_effect = lambda _: fail()
                        guard()
                    fail()
                def close(index, device):
                    if stage == 'cancel':
                        self.pipe.poll.return_value = []
                    if stage == 'worker':
                        self.assertTrue(weekly.transport.mark_worker(worker))
                    if stage == 'cleanup':
                        fail()
                    if stage == 'not-closed':
                        device.fileno.return_value = 10
                    if stage == 'moved':
                        samefile.return_value = False
                def delay(seconds):
                    self.advance(round(seconds * 1000))
                    if stage == 'backoff':
                        self.pipe.poll.return_value = []
                self.sleep.side_effect = delay
                outcome = 75 if stage in ('worker', 'moved') else 1
                devices = self.program_attempt(attempt, closing=close, outcome=outcome)
                self.pipe.poll.side_effect = None
                self.assertEqual(len(devices), 1)
                self.assertFalse(devices[0].sent)

    def test_stored_closed_descriptors_or_typed_failures_outside_connect_abort(self):
        self.status_clock()
        for stage in ('reader', 'worker', 'guard', 'post-connect', 'final-close'):
            with self.subTest(stage=stage), \
                    patch.object(weekly, 'check_reader', wraps=weekly.check_reader) as probe:
                def attempt(index, device, peer, guard):
                    if stage == 'final-close':
                        return
                    if stage in ('reader', 'worker'):
                        probe.call_args.args[int(stage == 'worker')].close()
                        raise weekly.transport.PendingConnectLost(errno.EIO, 'connect')
                    probe.side_effect = weekly.transport.ConnectLost(errno.ENOTCONN, 'guard')
                    if stage == 'guard':
                        guard()

                def close(index, device):
                    if stage == 'final-close':
                        raise weekly.transport.PendingConnectLost(errno.EIO, 'cleanup')

                devices = self.program_attempt(attempt, closing=close)
                self.assertEqual(len(devices), 1)
                self.assertEqual(devices[0].values, [SESSION] + READS if stage == 'final-close' else [])
                self.assertEqual(self.refresh.call_count, int(stage == 'final-close'))
                if stage != 'final-close':
                    self.sleep.assert_not_called()

    def test_stored_worker_or_detached_client_during_second_pending_connect(self):
        self.status_clock()
        for stage in ('worker', 'cancel', 'timeout', 'near-end', 'late-writable', 'clock-backwards'):
            with self.subTest(stage=stage), open(weekly.transport.__file__, 'rb') as worker, \
                    patch('ctypes.CDLL') as lib, patch('socket.AF_BLUETOOTH', 31, create=True), \
                    patch('ctypes.get_errno', return_value=errno.EINPROGRESS), \
                    patch('select.select') as wait:
                def pending(r, w, x, seconds):
                    self.assertLessEqual(self.now + round(seconds * 1000), 18000)
                    self.assertEqual(wait.call_count, 1)
                    if stage == 'worker':
                        self.assertTrue(weekly.transport.mark_worker(worker))
                    if stage == 'cancel':
                        self.pipe.poll.return_value = []
                    if stage == 'timeout':
                        self.now = 18000
                    if stage == 'near-end':
                        self.now = 17999
                        return [], [], []
                    if stage == 'late-writable':
                        # Writability 50 ms before cutoff still precedes SO_ERROR.
                        self.advance(100)
                    if stage == 'clock-backwards':
                        self.now -= 1
                    return [], w, []

                def attempt(index, device, peer, guard):
                    if not index:
                        self.advance(9694)
                        raise weekly.transport.PendingConnectLost(errno.EIO, 'connect')
                    lib.return_value.bind.return_value = 0
                    lib.return_value.connect.return_value = -1
                    device.getsockopt = Mock(return_value=0)
                    if stage == 'late-writable':
                        self.now = 17850
                    weekly.transport.connect_once(device, peer, guard=guard)

                wait.side_effect = pending
                outcome = {'worker': 75, 'timeout': 76, 'near-end': 76, 'late-writable': 76}.get(stage, 1)
                devices = self.program_attempt(attempt, outcome=outcome)
                self.assertEqual(len(devices), 2)
                self.assertFalse(devices[1].sent)
                devices[1].getsockopt.assert_not_called()
                if stage == 'late-writable':
                    self.assertEqual(self.now, 17950)
                    self.refresh.assert_not_called()
                self.assertEqual(wait.call_count, 1)

    def test_stored_typed_loss_never_reopens_after_connect_or_replays_a_refresh(self):
        self.status_clock()
        for index in (0, 1, 16, 17, 18, 19, 20, 21):
            with self.subTest(index=index):
                def attempt(number, device, peer, guard):
                    if not index and not number:
                        raise weekly.transport.ConnectLost(errno.ENOTCONN, 'connect')
                    if not index:
                        raise weekly.transport.PendingConnectLost(errno.EIO, 'connect')
                    receive = device.recv
                    def fail(size):
                        if len(device.sent) == index:
                            raise weekly.transport.ConnectLost(errno.ENOTCONN, 'connect')
                        return receive(size)
                    device.recv = fail
                devices = self.program_attempt(attempt, outcome=1 if index else 76)
                self.assertEqual(len(devices), 1 if index else 2)
                self.assertEqual(len(devices[-1].sent), index)
                self.assertEqual(devices[-1].values, ([SESSION]+READS)[:max(0,index-16)])

    def test_idle_guards_and_cleanup_cannot_report_connection_loss(self):
        failure = weekly.transport.ConnectLost
        with patch.object(self.pipe, 'poll', side_effect=failure):
            self.check(args=IDLE)
        self.connect.side_effect = lambda *_, guard: guard()
        for n in range(3):  # before the socket, inside connect, after connect
            with self.subTest(check=n), patch.object(weekly, 'check_reader', side_effect=[None]*n+[failure]):
                self.check(args=IDLE, opened=n > 0)
                self.assertFalse(self.device.sent)
        self.connect.side_effect = failure
        self.link.return_value.__exit__.side_effect = weekly.transport.PendingConnectLost
        self.check(args=IDLE, opened=True)
        self.assertFalse(self.device.sent)
        self.connect.side_effect = None
        self.status_clock()
        self.device = Gapped()
        self.check(args=IDLE, opened=True)
        self.assertEqual(self.device.sent[-2:], [REFRESH, STATUS])

    def test_idle_loss_during_profile_refresh_or_status_stays_unavailable(self):
        self.status_clock()
        for packet in (16, 18, 10):
            with self.subTest(packet=packet):
                self.device = Gapped()
                receive = self.device.recv
                def reply(size):
                    if self.device.sent[-1][0] == packet:
                        raise weekly.transport.PendingConnectLost(errno.EIO, 'connect')
                    return receive(size)
                self.device.recv = reply
                self.check(args=IDLE, opened=True)
                self.assertEqual(self.device.sent[-1][0], packet)
                self.assertEqual(self.device.writes(), [] if packet == 16 else [REFRESH])

    def test_countdown_one_refresh_and_read_only_for_each_tag_and_profile(self):
        self.status_clock()
        with patch.object(weekly.transport.Timer, 'act', side_effect=AssertionError) as act, \
                patch.object(weekly, 'read_weekly', side_effect=AssertionError) as program:
            for data, peer, tag, label in ((REQUEST, Gapped, 0, 'unclassified'), (PUBLIC, Link, 1, 'manual')):
                for h, m, s, opaque, seconds in (
                    (0, 0, 1, 0, 1), (0, 1, 1, 255, 61), (2, 59, 59, 127, 10799), (3, 0, 0, 12, 10800)
                ):
                    with self.subTest(tag=tag, seconds=seconds):
                        self.now = 0
                        self.device = peer()
                        self.device.status = bytes((89, tag, h, m, s, opaque, 0))
                        self.sleep.reset_mock()
                        self.check(data, args=COUNTDOWN, opened=True,
                                   output=f'Garden countdown | {label} | {seconds}')
                        self.assertEqual([p[0] for p in self.device.sent],
                                         [16]*(6 if data == REQUEST else 5) + [8]*11 + [18, 10])
                        self.sleep.assert_called_once_with(1.2)
            act.assert_not_called()
            program.assert_not_called()

    def test_countdown_rejects_idle_unknown_zero_malformed_or_noncanonical_time(self):
        self.status_clock()
        for status in (Link.status, bytes(7), UNCLASSIFIED[:-1], UNCLASSIFIED+b'\x00',
                       bytes((88, 0, 0, 1, 1, 12, 0)), bytes((89, 2, 0, 1, 1, 12, 0)),
                       bytes((90, 1, 0, 1, 1, 12, 0)), UNCLASSIFIED[:-1]+b'\x01'):
            with self.subTest(status=status):
                self.now = 0
                self.device = Gapped()
                self.device.status = status
                self.check(args=COUNTDOWN, opened=True)
                self.assertEqual(self.device.sent[-2:], [REFRESH, STATUS])
        for tag in (0, 1):
            for h, m, s in ((0, 0, 0), (0, 0, 60), (0, 60, 0), (3, 0, 1), (24, 0, 0)):
                with self.subTest(tag=tag, h=h, m=m, s=s):
                    self.now = 0
                    self.device = Gapped()
                    self.device.status = bytes((89, tag, h, m, s, 12, 0))
                    self.check(args=COUNTDOWN, opened=True)
                    self.assertEqual(self.device.sent[-2:], [REFRESH, STATUS])
        # Recognizing a diagnostic tag must not make it a Home worker state.
        with self.assertRaises(ValueError):
            weekly.transport.decode(UNCLASSIFIED)

    def test_countdown_cancelled_at_ack_or_receipt_and_wrong_status_opcode(self):
        self.status_clock()
        for failure in ('ack', 'receipt', 'opcode'):
            with self.subTest(failure=failure):
                self.now = 0
                self.device = Gapped()
                self.device.status = UNCLASSIFIED
                self.pipe.poll.return_value = [(1, select.POLLOUT)]
                recv = self.device.recv
                def reply(size):
                    packet = self.device.sent[-1]
                    if (packet == REFRESH and failure == 'ack') or (packet == STATUS and failure == 'receipt'):
                        self.pipe.poll.return_value = [(1, select.POLLOUT | select.POLLERR)]
                    if packet == STATUS and failure == 'opcode':
                        return b'\x13' + UNCLASSIFIED
                    return recv(size)
                self.device.recv = reply
                self.check(args=COUNTDOWN, opened=True)
                self.assertEqual(self.device.sent[-1], REFRESH if failure == 'ack' else STATUS)

    def test_status_checks_require_matching_profile_and_ack(self):
        self.status_clock()
        for args in (IDLE, COUNTDOWN, RAIN, *REQUESTED):
            self.check_profile_and_ack(args)

    def check_profile_and_ack(self, args):
        self.device = Gapped()
        self.device.wrong = True
        self.check(args=args, opened=True)
        self.assertFalse(self.device.writes())
        self.device = Gapped()
        self.device.declarations.pop()
        self.check(args=args, opened=True)
        self.assertFalse(self.device.writes())
        for reply in (b'', b'\x13\x00', b'\x12', TimeoutError('private')):
            self.device = Gapped()
            recv = self.device.recv
            def invalid(size):
                if self.device.sent[-1] != REFRESH:
                    return recv(size)
                if isinstance(reply, Exception):
                    raise reply
                return reply
            self.device.recv = invalid
            self.check(args=args, opened=True)
            self.assertEqual(self.device.sent[-1], REFRESH)
        self.sleep.assert_not_called()

    def test_idle_requires_idle_with_no_fallback(self):
        self.status_clock()
        for status in (bytes(7), bytes((89, 1, 0, 1, 0, 12, 0)), bytes((89, 0, 0, 1, 0, 12, 0)),
                       bytes((88, 0, 0, 0, 0, 12, 1)), bytes((88, 0, 0, 0, 1, 12, 0)), bytes(6)):
            self.now = 0
            self.device = Gapped()
            self.device.status = status
            self.check(args=IDLE, opened=True)
            self.assertEqual(self.device.sent[-2:], [REFRESH, STATUS])

    def test_expired_opening_profile_and_refresh_never_continue(self):
        self.status_clock()
        self.check_early_cutoffs(IDLE)
        self.check_early_cutoffs(COUNTDOWN)
        self.check_early_cutoffs(RAIN)

    def check_early_cutoffs(self, args):
        for stage in ('opening', 'profile', 'arming', 'short send', 'late ack'):
            with self.subTest(args=args, stage=stage):
                self.now = 0
                self.device = Gapped()
                self.connect.side_effect = lambda *_, guard: self.advance(15000 if stage == 'opening' else 0)
                send, receive = self.device.send, self.device.recv
                def arm(_):
                    if stage == 'arming' and len(self.device.sent) == 17:
                        self.advance(2200)
                def transmit(packet):
                    count = send(packet)
                    if packet == REFRESH:
                        if stage == 'short send':
                            return count-1
                        if stage == 'late ack':
                            self.advance(1000)
                    return count
                def reply(size):
                    if stage == 'profile':
                        self.advance(1000)
                    if stage == 'late ack' and self.device.sent[-1] == REFRESH:
                        self.advance(1200)
                    return receive(size)
                self.device.settimeout, self.device.send, self.device.recv = arm, transmit, reply
                self.check(args=args, opened=True)
                self.assertEqual(self.device.writes(), [REFRESH] if stage in ('short send', 'late ack') else [])
                self.assertNotIn(STATUS, self.device.sent)
                self.sleep.assert_not_called()

    def test_absolute_status_and_delivery_deadlines(self):
        self.status_clock()
        self.check_deadlines(IDLE, Link.status, VERIFIED)
        self.check_deadlines(COUNTDOWN, UNCLASSIFIED, COUNTDOWN_LINE)

    def check_deadlines(self, args, status, line):
        # Milliseconds spent waiting for ACK, settling, reading and closing.
        for ack, wait, read, close, good in (
            (0, 1199, 0, 0, False), (0, 1200, 2499, 0, True), (0, 1200, 2500, 0, False),
            (0, 3200, 499, 0, True), (0, 3200, 500, 0, False), (0, 3700, 0, 0, False),
            (2000, 1200, 2099, 0, True), (2000, 1200, 2100, 0, False),
            (0, 1200, 0, 2999, True), (0, 1200, 0, 3000, False),
        ):
            with self.subTest(args=args, ack=ack, wait=wait, read=read, close=close):
                self.now = 0
                self.device = Gapped()
                self.device.status = status
                receive = self.device.recv
                def reply(size):
                    self.advance({REFRESH: ack, STATUS: read}.get(self.device.sent[-1], 0))
                    return receive(size)
                self.device.recv = reply
                self.sleep.side_effect = lambda _: self.advance(wait)
                self.link.return_value.__exit__.side_effect = lambda *_: self.advance(close)
                self.check(args=args, opened=True, output=line if good else None)
                self.assertEqual(self.device.writes(), [REFRESH])
                self.assertEqual(STATUS in self.device.sent, 1200 <= wait < 3700)

    def test_status_checks_yield_to_worker_during_connect_refresh_ack_wait_or_read(self):
        self.status_clock()
        for args in (IDLE, COUNTDOWN, RAIN, *REQUESTED):
            self.check_priority(args)

    def check_priority(self, args):
        for stage in ('connect', 'arming', 'pipe', 'ack', 'settle', 'receipt'):
            with self.subTest(args=args, stage=stage), open(weekly.transport.__file__, 'rb') as ref:
                self.now = 0
                self.device = Gapped()
                if args == COUNTDOWN:
                    self.device.status = UNCLASSIFIED
                self.sleep.reset_mock()
                def arrive(when):
                    if stage == when:
                        self.assertTrue(weekly.transport.mark_worker(ref))
                self.connect.side_effect = lambda *_, guard: arrive('connect')
                self.sleep.side_effect = lambda _: (self.advance(1200), arrive('settle'))
                receive = self.device.recv
                def reply(size):
                    result = receive(size)
                    if self.device.sent[-1] == REFRESH:
                        arrive('ack')
                    if self.device.sent[-1] == STATUS:
                        arrive('receipt')
                    return result
                def arm(_):
                    if len(self.device.sent) == 17:
                        arrive('arming')
                def ready(_):
                    if len(self.device.sent) == 17:
                        arrive('pipe')
                    return [(1, select.POLLOUT)]
                self.pipe.poll.side_effect = ready
                self.device.recv, self.device.settimeout = reply, arm
                self.check(args=args, opened=True, busy=True)
                self.assertEqual(self.device.writes(), [] if stage in ('connect', 'arming', 'pipe') else [REFRESH])
                self.assertEqual(STATUS in self.device.sent, stage == 'receipt')
                self.assertEqual(self.sleep.call_count, int(stage in ('settle', 'receipt')))

    def test_idle_post_receive_marker_cost_cannot_renew_ack_or_delivery_time(self):
        self.status_clock()
        original = weekly.check_reader
        for pause_at in (REFRESH, STATUS):
            with self.subTest(packet=pause_at):
                self.now = 0
                self.device = Gapped()
                received = []
                recv = self.device.recv
                def receive(size):
                    received.append(self.device.sent[-1])
                    return recv(size)
                def check(*args):
                    if received and received.pop() == pause_at:
                        self.advance(1500)
                    original(*args)
                self.device.recv = receive
                if pause_at == REFRESH:
                    self.sleep.side_effect = lambda _: self.advance(2200)
                    self.link.return_value.__exit__.side_effect = None
                else:
                    self.sleep.side_effect = lambda _: self.advance(1200)
                    self.link.return_value.__exit__.side_effect = lambda *_: self.advance(1500)
                with patch.object(weekly, 'check_reader', check):
                    self.check(args=IDLE, opened=True)
                self.assertEqual(self.device.sent[-1], pause_at)

    def test_idle_disconnected_ui_close_and_link_errors_do_not_retry(self):
        self.status_clock()
        gone = [(1, select.POLLOUT | select.POLLERR)]
        self.pipe.poll.return_value = gone
        self.check(args=IDLE)
        self.pipe.poll.return_value = [(1, select.POLLOUT)]
        self.device = Gapped()
        def arm(_):
            if len(self.device.sent) == 17:
                self.pipe.poll.return_value = gone
        self.device.settimeout = arm
        self.check(args=IDLE, opened=True)
        self.assertFalse(self.device.writes())
        self.assertEqual(len(self.device.sent), 17)
        self.pipe.poll.return_value = [(1, select.POLLOUT)]
        self.device = Gapped()
        self.connect.side_effect = TimeoutError('private')
        self.check(args=IDLE, opened=True)
        self.assertFalse(self.device.sent)
        self.connect.side_effect = None
        self.link.return_value.__exit__.side_effect = OSError('private')
        self.check(args=IDLE, opened=True)
        self.assertEqual(self.device.sent[-2:], [REFRESH, STATUS])

    def test_both_estimates_use_the_verified_ranges_of_the_home_worker(self):
        # Reuse the Home worker's synthetic service table. Value reads still
        # belong to the editor, which may only ask for status and the program.
        class Table(WeeklyDevice):
            def __init__(self, frame):
                super().__init__(frame, frame)
                self.table = Gapped()

            def recv(self, size):
                if self.sent[-1][0] == 10:
                    return super().recv(size)
                self.table.send(self.sent[-1])
                return self.table.recv(size)

        class Separate(Gapped):
            def recv(self, size):
                if self.sent[-1][:3] == bytes((16, 31, 0)):
                    return bytes.fromhex('11 06 1f00 2100 0018')
                return super().recv(size)

        for args, frame, line in ((ARGS, week(), LINE), (CYCLE, cycle(), 'Garden Cyclic estimate | 3 days | Delay 1 | 08:00 | 24 min')):
            self.device = Table(frame)
            self.check(args=args, output=line, opened=True)
            self.assertEqual([p[0] for p in self.device.sent], [16]*6 + [8]*11 + [10]*4)
            self.assertEqual(self.device.values, READS)
            self.device = Table(frame)
            self.device.table = Separate()
            self.check(args=args, output=line, opened=True)
            ranges = [(int.from_bytes(p[1:3], 'little'), int.from_bytes(p[3:5], 'little'))
                      for p in self.device.sent if p[0] == 8]
            self.assertEqual(len(ranges), 12)
            self.assertTrue(all(12 <= lo <= hi == 30 or 35 <= lo <= hi == 99 for lo, hi in ranges))
            self.assertEqual(self.device.values, READS)
            for gap in (31,54,77):
                for move in (False, True):
                    self.device = Table(frame)
                    declarations = self.device.table.declarations
                    if move:
                        # Leave every UUID and property intact but change the owner.
                        declarations.remove(next(d for d in declarations if d[2] == 0x302))
                    self.device.table.declarations = declarations + [(gap, 18, 0x302)]
                    self.check(args=args, opened=True)
                    self.assertEqual(self.device.values, [])

    def test_late_matching_confirmation_never_reaches_the_editor(self):
        for args, frame in ((ARGS, week()), (CYCLE, cycle())):
            for operation in ('send', 'recv'):
                with self.subTest(args=args, operation=operation):
                    self.device = WeeklyDevice(frame, frame)
                    original = getattr(self.device, operation)
                    with patch.object(read_status.time, 'monotonic', return_value=0) as clock:
                        self.sleep.side_effect = lambda t: setattr(clock, 'return_value', t)
                        def paused(value):
                            result = original(value)
                            if self.device.values == READS[:3]:
                                clock.return_value += 5.1
                            return result
                        with patch.object(self.device, operation, paused):
                            self.check(args=args, opened=True)
                    self.assertEqual(self.device.values, READS[:3])
                    self.assertEqual(len(self.device.queue), int(operation == 'send'))

    def test_public_and_each_start_row(self):
        for row in range(1, 5):
            frame = week(mask=65, offset=1+2*row, hour=0, minute=0, duration=1)
            self.device = WeeklyDevice(frame, frame)
            self.check(PUBLIC, opened=True,
                       output=f'Garden Weekly estimate | Sun Sat | Start {row} | 00:00 | 1 min')
            self.assertEqual(self.device.values, READS)

    def test_full_week_and_upper_bounds(self):
        frame = week(mask=127, hour=23, minute=59, duration=59)
        self.device = WeeklyDevice(frame, frame)
        self.check(opened=True,
                   output='Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 23:59 | 59 min')

    def test_cyclic_reports_stored_fields_from_the_same_channel(self):
        for code, count in ((0, 3), (1, 3), (1, 4), (1, 6)):
            frame = cycle(code, count)
            self.device = WeeklyDevice(frame, frame)
            self.sleep.reset_mock()
            self.check(PUBLIC if count == 4 else REQUEST, args=CYCLE, opened=True,
                       output=f'Garden Cyclic estimate | {count} days | Delay {code} | 08:00 | 24 min')
            self.assertEqual(self.device.values, READS)
            self.sleep.assert_called_once_with(1.4)
            self.assertFalse(self.device.queue)

    def test_cyclic_uses_full_profile_and_cached_idle_before_any_program_read(self):
        frame = cycle()
        self.device = WeeklyDevice(frame, frame, wrong=True)
        self.check(args=CYCLE, opened=True)
        self.assertEqual(self.device.values, [])
        for status in (bytes(7), bytes((89, 1, 0, 1, 0, 12, 0)), bytes((88, 1, 0, 0, 0, 12, 1))):
            self.device = WeeklyDevice(frame, frame, status=status)
            self.check(args=CYCLE, opened=True)
            self.assertEqual(self.device.values, READS[:1])
        self.sleep.assert_not_called()
        peer = WeeklyDevice(frame, frame, relocated=True)
        self.assertEqual(read_status.read_cycle_days(peer), dict(
            verified=False, matches=4, chars=10, layout=True, step='program', reads=2, cycle_days=3))
        self.assertEqual(peer.values, [STATUS] + [bytes((10, 14, 0))] * 2 + [STATUS])

    def test_cyclic_refuses_unsupported_patterns_or_disagreement_without_fallback(self):
        for bad in (week(), week(mask=0), cycle(0, 4), cycle(0, 6), cycle(2, 3),
                    cycle(1, 7), cycle(hour=0), cycle(offset=7)):
            self.device = WeeklyDevice(bad, bad)
            self.check(args=CYCLE, opened=True)
            self.assertEqual(self.device.values, READS)
        frame = cycle()
        for second in (frame[:-1], cycle(1, 4), cycle(0, 3), cycle(duration=23)):
            self.device = WeeklyDevice(frame, second)
            self.check(args=CYCLE, opened=True)
            self.assertEqual(self.device.values, READS[:3])
        self.device = WeeklyDevice(frame, frame)
        self.check(args=ARGS, opened=True)
        self.assertEqual(self.device.values, READS[:2])

    def test_cyclic_interrupted_timeout_and_close_failure_are_silent(self):
        for step in (1, 2, 3, 4):
            self.device = Interrupted(step, TimeoutError('private'))
            self.check(args=CYCLE, opened=True)
            self.assertEqual(self.device.values, READS[:step])
        frame = cycle()
        self.device = WeeklyDevice(frame, frame)
        with patch.object(read_status.time, 'monotonic', return_value=0) as clock:
            self.sleep.side_effect = lambda _: setattr(clock, 'return_value', 20)
            self.check(args=CYCLE, opened=True)
            self.assertEqual(self.device.values, READS[:2])
        self.sleep.side_effect = None
        self.device = WeeklyDevice(frame, frame)
        self.link.return_value.__exit__.side_effect = OSError('private')
        self.check(args=CYCLE, opened=True)
        self.assertEqual(self.device.values, READS)

    def test_cyclic_output_is_bounded_independently_of_the_reader(self):
        good = dict(verified=False, layout=True, matches=4, chars=10, step='program', reads=2, cycle_days=3,
                    cycle_settings=dict(days=3, delay=1, at='08:00', minutes=24))
        for value in (dict(days=4), dict(days=3.0), dict(delay=True), dict(delay=2), dict(at='00:00'),
                      dict(at='25:00'), dict(at='08:01'), dict(at='08:00\n'), dict(minutes=True),
                      dict(minutes=0), dict(minutes=60), dict(minutes='2')):
            invalid = {**good, 'cycle_settings': {**good['cycle_settings'], **value}}
            with patch.object(read_status, 'read_cycle_days', return_value=invalid):
                self.check(args=CYCLE, opened=True)
        for change in (dict(verified=True), dict(layout=False), dict(matches=3), dict(chars=9),
                       dict(step='read'), dict(reads=1), dict(cycle_days=True), dict(cycle_days=3.0),
                       dict(cycle_days='3\nprivate'), dict(cycle_days=5)):
            with patch.object(read_status, 'read_cycle_days', return_value={**good, **change}):
                self.check(args=CYCLE, opened=True)

    def test_no_default_refresh_or_extra_flag(self):
        for args in ([], ['--read'], ['--request-status'], ARGS+ARGS, ARGS+['--read'],
                     ['--estimate', 'private'], ['--help'], ARGS+CYCLE, CYCLE+ARGS, CYCLE+CYCLE,
                     CYCLE+['--request-status'], ['--cycle'], ['--cycle-hours'],
                     IDLE+IDLE, IDLE+ARGS, CYCLE+IDLE, IDLE+['--request-status'],
                     COUNTDOWN+COUNTDOWN, COUNTDOWN+IDLE, ARGS+COUNTDOWN, COUNTDOWN+CYCLE):
            self.check(args=args)
            self.assertEqual(self.stdin.buffer.tell(), 0)
        for args in (*REQUESTED, RAIN):
            for extra in (*ACTIONS, ['--request-status'], ['private']):
                self.check(args=args+extra)
                self.check(args=extra+args)
                self.assertEqual(self.stdin.buffer.tell(), 0)
        self.account.assert_not_called()

    def test_platform_isolation_account_and_terminal_fail_before_input(self):
        for obj, key, value in (
            (self.host, 'platform', 'darwin'), (self.host, 'version_info', (3, 7)),
            (self.host.flags, 'isolated', 0), (self.host.flags, 'no_site', 0),
            (self.stdin.isatty, 'return_value', True), (self.stdout.isatty, 'return_value', True),
            (self.account, 'return_value', False), (self.account, 'side_effect', OSError('private'))
        ):
            with patch.object(obj, key, value):
                for args in ACTIONS:
                    self.check(args=args)
                    self.assertEqual(self.stdin.buffer.tell(), 0)

    def test_reject_noncanonical_or_multiple_messages(self):
        for data in (
            b'', b'\n', b'{}\n', REQUEST[:-1], REQUEST[:-1]+b'\r\n', REQUEST*2,
            REQUEST+b' ', REQUEST+b'x'*10000, b' '+REQUEST, b'\xef\xbb\xbf'+REQUEST,
            REQUEST.replace(b'C2', b'c2'), REQUEST.replace(b'C2', b'\xff2'),
            REQUEST.replace(b'C2', b'\\u00432'), REQUEST.replace(b'05', b'5 '),
            REQUEST.replace(b'random', b'public'.upper()), REQUEST.replace(b'random', b'other '),
            REQUEST.replace(b'addressType', b'addressKind'), REQUEST.replace(b'C2:', b'C2-'),
            REQUEST.replace(b'}', b',"addressType":"public"}'),
            REQUEST.replace(b'}', b',"enableControl":false}'),
            b'{"addressType":"random","address":"C2:01:02:03:04:05"}\n',
            b'{"address":0,"addressType":true}\n',
        ):
            for args in ACTIONS:
                self.check(data, args=args)

    def test_reject_nonstatic_and_reserved_addresses(self):
        for bad in (b'00:00:00:00:00:00', b'FF:FF:FF:FF:FF:FF', b'C0:00:00:00:00:00',
                    b'02:01:02:03:04:05', b'42:01:02:03:04:05', b'82:01:02:03:04:05'):
            for args in ACTIONS:
                self.check(REQUEST.replace(b'C2:01:02:03:04:05', bad), args=args)
        for bad in (b'00:00:00:00:00:00', b'FF:FF:FF:FF:FF:FF'):
            for args in ACTIONS:
                self.check(PUBLIC.replace(b'02:01:02:03:04:05', bad), args=args)

    def test_connect_or_close_failure_is_silent_and_no_retry(self):
        self.connect.side_effect = OSError('private')
        self.check(opened=True)
        self.assertEqual(self.device.sent, [])
        self.connect.side_effect = None
        self.link.return_value.__exit__.side_effect = OSError('private')
        self.check(opened=True)
        self.assertEqual(self.device.values, READS)

    def test_wrong_profile_busy_or_unrecognized_cached_status(self):
        self.device = WeeklyDevice(week(), week(), wrong=True)
        self.check(opened=True)
        self.assertEqual(self.device.values, [])
        for status in (bytes(7), bytes([89, 1, 0, 1, 0, 64, 0]),
                       bytes([89, 0, 0, 0, 0, 64, 1]), bytes(6)):
            self.device = WeeklyDevice(week(), week(), status=status)
            self.check(opened=True)
            self.assertEqual(self.device.values, READS[:1])
        self.sleep.assert_not_called()

    def test_unknown_or_inconsistent_program_and_interrupted_read(self):
        for first, second in ((week(0), week(0)), (week(duration=60), week()),
                              (week(), week(7)), (week(), week()[:-1])):
            self.device = WeeklyDevice(first, second)
            self.check(opened=True)
            self.assertEqual(self.device.values, READS[:2 if first != week() else 3])
        for step in (1, 2, 3, 4):
            self.device = Interrupted(step, TimeoutError('private'))
            self.check(opened=True)
            self.assertEqual(self.device.values, READS[:step])

    def test_malformed_internal_estimate_is_never_emitted(self):
        plan = dict(mode='weekly', days=[1], starts=['12:34', None, None, None], minutes=15)
        good = dict(program=plan, verified=False, layout=True, matches=4, chars=10, step='program', reads=2)
        for change in (dict(verified=True), dict(layout=False), dict(reads=1),
                       dict(program=dict(plan, days=[1, 1])), dict(program=dict(plan, days=[-1])),
                       dict(program=dict(plan, minutes=True)),
                       dict(program=dict(plan, starts=['12:34\nprivate', None, None, None]))):
            with patch.object(weekly, 'read_weekly', return_value={**good, **change}):
                self.check(opened=True)

    def test_other_window_holds_reference_and_release_after_success_or_error(self):
        with open(weekly.__file__, 'rb') as ref:
            fcntl.flock(ref.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            for args in ACTIONS:
                self.check(args=args, busy=True)
        self.device = WeeklyDevice(cycle(), cycle())
        self.check(args=CYCLE, opened=True, output='Garden Cyclic estimate | 3 days | Delay 1 | 08:00 | 24 min')
        self.device = WeeklyDevice(week(), week())
        self.check(output=LINE, opened=True)
        self.device = WeeklyDevice(week(), week(1))
        self.check(opened=True)
        self.device = WeeklyDevice(week(), week())
        self.check(output=LINE, opened=True)

    def test_lock_covers_connect_through_close_before_output(self):
        observations = []
        def probe(stage):
            with open(weekly.__file__, 'rb') as ref:
                try:
                    fcntl.flock(ref.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    observations.append((stage, 'busy'))
                else:
                    observations.append((stage, 'free'))

        self.connect.side_effect = lambda *_, guard: probe('connect')
        self.sleep.side_effect = lambda *args: probe('between samples')
        self.link.return_value.__exit__.side_effect = lambda *args: probe('close')
        self.write.side_effect = lambda fd, data: probe('output') or len(data)
        self.check(output=LINE, opened=True)
        self.assertEqual(observations, [('connect', 'busy'), ('between samples', 'busy'),
                                        ('close', 'busy'), ('output', 'free')])

    def test_bridge_announcement_blocks_both_programs_before_any_socket(self):
        with open(weekly.transport.__file__, 'rb') as first, open(weekly.transport.__file__, 'rb') as second:
            self.assertTrue(weekly.transport.mark_worker(first))
            self.assertTrue(weekly.transport.mark_worker(second))
            self.check(busy=True)
            first.close()
            for args in (CYCLE, IDLE, COUNTDOWN, RAIN, *REQUESTED):
                self.check(args=args, busy=True)
        self.check(output=LINE, opened=True)

    def test_pending_connection_yields_to_late_worker_even_without_writability(self):
        self.status_clock()
        self.connect.side_effect = weekly.transport.connect_once
        for args in ACTIONS:
            with self.subTest(args=args), open(weekly.transport.__file__, 'rb') as marker, \
                    patch('socket.AF_BLUETOOTH', 31, create=True), patch('ctypes.CDLL') as lib, \
                    patch('ctypes.get_errno', return_value=errno.EINPROGRESS):
                self.now = 0
                self.device = Gapped()
                self.device.fileno = lambda: 7
                self.device.getsockopt = Mock(return_value=0)
                lib.return_value.bind.return_value = 0
                lib.return_value.connect.return_value = -1
                def waiting(read, write, errors, timeout):
                    self.assertEqual((read, write, errors), ([], [self.device], []))
                    self.assertTrue(0 < timeout <= .1)
                    self.advance(round(timeout*1000))
                    self.assertTrue(weekly.transport.mark_worker(marker))
                    return [], [], []
                with patch('select.select', side_effect=waiting) as wait:
                    self.check(args=args, opened=True, busy=True)
                wait.assert_called_once()
                lib.return_value.connect.assert_called_once()
                self.device.getsockopt.assert_not_called()
                self.assertFalse(self.device.sent)
                self.sleep.assert_not_called()

    def test_bridge_takes_priority_between_samples_or_during_connect(self):
        for args in (ARGS,CYCLE):
            for after_connect in (True,False):
                self.device = WeeklyDevice(week(),week()) if args == ARGS else WeeklyDevice(cycle(),cycle())
                with open(weekly.transport.__file__, 'rb') as worker:
                    def arrive(*_, guard=None):
                        self.assertTrue(weekly.transport.mark_worker(worker))
                    self.connect.side_effect = arrive if after_connect else None
                    self.sleep.side_effect = None if after_connect else arrive
                    self.check(args=args, busy=True, opened=True)
                    self.assertEqual(self.device.values, [] if after_connect else READS[:2])

    def test_worker_at_first_reply_drops_the_link_before_the_settling_wait(self):
        for args, raw, _ in ((ARGS, week(), LINE), (CYCLE, cycle(), CYCLIC_LINE), *ESTIMATES):
            with self.subTest(args=args), open(weekly.transport.__file__, 'rb') as marker:
                self.device = RequestDevice(first=raw, second=raw)
                first = ([SESSION] if args in REQUESTED else []) + READS[:2]
                self.sleep.reset_mock()
                receive = self.device.recv
                def arriving(size):
                    result = receive(size)
                    if self.device.values == first:
                        self.assertTrue(weekly.transport.mark_worker(marker))
                    return result
                self.device.recv = arriving
                self.check(args=args, busy=True, opened=True)
                self.assertEqual(self.device.values, first)
                if args in REQUESTED:
                    self.sleep.assert_called_once_with(1.2)
                else:
                    self.sleep.assert_not_called()

    def test_replacement_during_a_comparison_discredits_the_open_marker(self):
        for module in (weekly, weekly.transport):
            with self.subTest(source=module.__name__), tempfile.TemporaryDirectory() as temp:
                path = Path(temp)/'source.py'
                path.write_bytes(b'# fixture')
                def replace(_):
                    other = path.with_name('new.py')
                    other.write_bytes(path.read_bytes())
                    other.replace(path)
                self.device = WeeklyDevice(week(),week())
                self.sleep.side_effect = replace
                with patch.object(module,'__file__',str(path)):
                    self.check(busy=True,opened=True)
                self.assertEqual(self.device.values, READS[:2])

    def test_lock_error_is_unavailable_and_a_device_error_is_not_a_busy_marker(self):
        with patch('weekly.fcntl.flock',side_effect=OSError('private')):
            self.check()
        self.connect.side_effect = BlockingIOError('private')
        self.check(opened=True)

    def connected_pair(self, stack):
        # socketpair wraps both local descriptors using socket.socket.
        # Reinstate the no-new-sockets guard before the code under test.
        with patch.object(socket, 'socket', self.local_socket):
            raw, peer = map(stack.enter_context, socket.socketpair())
        peer.setblocking(False)
        self.link.return_value.__enter__.return_value = raw
        return raw, peer

    def test_all_editor_reads_over_connected_sockets_and_yield_during_settling(self):
        for args in ACTIONS:
            for yield_to_bridge in (False, True):
                with self.subTest(args=args, busy=yield_to_bridge), ExitStack() as stack:
                    marker = stack.enter_context(open(weekly.transport.__file__, 'rb'))
                    raw, peer = self.connected_pair(stack)
                    program = args in (ARGS, CYCLE, *REQUESTED)
                    cycle_days = args in (CYCLE, CYCLE_STATUS)
                    if program:
                        frame = cycle() if cycle_days else week()
                        device = RequestDevice(first=frame,second=frame)
                        expected = ESTIMATES[int(cycle_days)][2]
                    else:
                        device = Gapped()
                        if args == COUNTDOWN:
                            device.status = UNCLASSIFIED
                        if args == RAIN:
                            device.status = bytes((88, 0, 0, 0, 0, 29, 4))
                            expected = 'Garden rain indicator | 4'
                        else:
                            expected = VERIFIED if args == IDLE else COUNTDOWN_LINE
                    # Respond to each real local packet using the same
                    # synthetic profile as the in-memory tests.
                    select_io = select.select
                    def respond(read, write, errors, seconds):
                        if read:
                            packet = peer.recv(64)
                            self.assertEqual(device.send(packet), len(packet))
                            reply = device.recv(64)
                            self.assertEqual(peer.send(reply), len(reply))
                        return select_io(read, write, errors, seconds)
                    elapsed = [0.]
                    def settle(seconds):
                        self.assertTrue(0 < seconds <= .1)
                        elapsed[0] += seconds
                        if yield_to_bridge:
                            self.assertTrue(weekly.transport.mark_worker(marker))
                    stack.enter_context(patch('time.monotonic', lambda: elapsed[0]))
                    stack.enter_context(patch('select.select', side_effect=respond))
                    self.sleep.side_effect = settle
                    def lookup():
                        if program:
                            return editor.estimate(weekly, REQUEST, 1, **editor.ESTIMATES[args[0]])
                        return editor.status_check(weekly, REQUEST, 1, countdown=args==COUNTDOWN, rain=args==RAIN)
                    if yield_to_bridge:
                        with self.assertRaises(weekly.ReaderBusy):
                            lookup()
                        self.assertAlmostEqual(elapsed[0], .1)
                    else:
                        self.assertEqual(lookup(), (expected+'\n').encode('ascii'))
                        self.assertAlmostEqual(elapsed[0], (1.4 if program else 0) + (0.6 if args == RAIN else 0) +
                                               (1.2 if args not in (ARGS,CYCLE) else 0))
                    self.assertEqual(raw.gettimeout(), 0)
                    refresh = [] if args in (ARGS,CYCLE) else [SESSION if program else REFRESH]
                    reads = READS if program else [STATUS] * (2 if args == RAIN else 1)
                    if yield_to_bridge:
                        reads = [] if refresh else READS[:2]
                    self.assertEqual([p for p in device.sent if p[0] not in (8,16)], refresh + reads)
                    with self.assertRaises(BlockingIOError):
                        peer.recv(64)

    def test_ready_profile_packet_still_yields_to_bridge_or_closed_editor(self):
        for args in (IDLE, COUNTDOWN, RAIN, *REQUESTED):
            for arrival in ('bridge', 'closed'):
                with self.subTest(action=args, arrival=arrival), ExitStack() as stack:
                    marker = stack.enter_context(open(weekly.transport.__file__, 'rb'))
                    raw, peer = self.connected_pair(stack)
                    ready = []
                    select_io = select.select
                    def writable(read, write, errors, seconds):
                        self.assertEqual(write, [raw])
                        ready.append(True)
                        return select_io(read, write, errors, seconds)
                    def poll(_):
                        if ready:
                            if arrival == 'closed':
                                return [(1, select.POLLERR)]
                            self.assertTrue(weekly.transport.mark_worker(marker))
                        return [(1, select.POLLOUT)]
                    self.pipe.poll.side_effect = poll
                    stack.enter_context(patch('select.select', side_effect=writable))
                    error = weekly.ReaderBusy if arrival=='bridge' else ValueError
                    with self.assertRaises(error):
                        if args in REQUESTED:
                            editor.estimate(weekly, REQUEST, 1, **editor.ESTIMATES[args[0]])
                        else:
                            editor.status_check(weekly, REQUEST, 1, countdown=args==COUNTDOWN, rain=args==RAIN)
                    self.assertEqual(ready, [True])
                    with self.assertRaises(BlockingIOError):
                        peer.recv(64)

    def test_guard_does_not_renew_an_expired_packet_timeout(self):
        with open(weekly.transport.__file__, 'rb') as worker:
            sock=Mock()
            link=weekly.ProgramLink(sock,worker)
            with patch('weekly.time.monotonic',side_effect=[10,10.25,10.3,20,21]):
                link.settimeout(1)
                link.send(b'check')
                sock.settimeout.assert_called_once_with(.75)
                link.settimeout(1)
                with self.assertRaises(ValueError):
                    link.recv(23)
                sock.recv.assert_not_called()

    def test_arming_delay_cannot_authorize_an_expired_packet(self):
        for action, value in (('send', b'check'), ('recv', 23)):
            with self.subTest(action=action), open(weekly.transport.__file__, 'rb') as worker:
                sock = Mock()
                link = weekly.ProgramLink(sock,worker)
                with patch('weekly.time.monotonic',side_effect=[10,10.25,11]):
                    link.settimeout(1)
                    with self.assertRaises(ValueError):
                        getattr(link,action)(value)
                sock.settimeout.assert_called_once_with(.75)
                sock.send.assert_not_called()
                sock.recv.assert_not_called()

    def test_broken_output_pipe_never_reconnects_or_logs(self):
        self.write.side_effect = BrokenPipeError('private')
        self.stdin.buffer = BytesIO(REQUEST)
        self.link.return_value.__enter__.return_value = self.device
        with redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
            self.assertEqual(editor.main(ARGS), 1)
        self.assertEqual((out.getvalue(), err.getvalue()), ('', ''))
        self.assertEqual(self.link.call_count, 1)
        self.refresh.assert_not_called()
        self.assertEqual(self.write.call_count, 1)
        self.assertEqual(self.device.values, READS)


class Account(unittest.TestCase):
    status = (b'Uid:\t1000\t1000\t1000\t1000\nGid:\t1001\t1001\t1001\t1001\n'
              b'CapInh:\t00000000\nCapPrm:\t00000000\nCapEff:\t00000000\n'
              b'CapBnd:\tffffffffff\nCapAmb:\t00000000\n')

    def ordinary(self, status, *, uid=1000, gid=1001, groups=(1001,)):
        ids = SimpleNamespace(getuid=lambda: uid, getgid=lambda: gid, getgroups=lambda: groups)
        with patch.object(editor, 'os', ids), patch.object(Path, 'read_bytes', return_value=status):
            return editor.ordinary_account()

    def test_real_effective_saved_filesystem_and_group_checks(self):
        self.assertTrue(self.ordinary(self.status))
        self.assertFalse(self.ordinary(self.status, uid=0))
        self.assertFalse(self.ordinary(self.status, gid=0))
        self.assertFalse(self.ordinary(self.status, groups=(1001, 0)))
        for number in [b'1000', b'1001']:
            for column in range(4):
                row = b'\t'.join([number]*4)
                altered = row.split(b'\t')
                altered[column] = b'0'
                self.assertFalse(self.ordinary(self.status.replace(row, b'\t'.join(altered))))

    def test_capabilities_missing_duplicate_or_malformed_fields(self):
        for name in (b'CapInh', b'CapPrm', b'CapEff', b'CapAmb'):
            key = name+b':\t00000000\n'
            for bad in (b'', key+key, key.replace(b'00\n', b'01\n'), key.replace(b'00\n', b'x0\n')):
                self.assertFalse(self.ordinary(self.status.replace(key, bad)))


if __name__ == '__main__':
    unittest.main()
