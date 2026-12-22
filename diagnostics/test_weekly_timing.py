"""Synthetic status bytes and two synthetic clocks. No scheduler or transport."""
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

if __package__:
    from . import weekly_timing as timing
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import weekly_timing as timing


START = 12345 * 60
ENDS = (-90300, 60300, 345300, 715300, 980300)


def row(step, *, end=None, shift=0, start=START, seconds=None):
    """End relative to the plan in ms. Shift only the wall clock."""
    if end is None:
        end = ENDS[step - 1]
    if seconds is None:
        seconds = 900 - end // 1000 if 2 <= step <= 4 else 0
    marks = {}
    for name, lead in (('began', 8400), ('connected', 3600), ('refresh', 1600),
                       ('read', 300), ('received', 0)):
        marks[name] = [start*1000 + end - lead + shift, 800000 + end - lead]
    return dict(step=step, marks=marks, tag=[89 if seconds else 88, 0],
                seconds=seconds, reservedZero=True)


def line(item):
    return (json.dumps(item, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')


def log(*replacements, start=START):
    rows = [row(step, start=start) for step in range(1, 6)]
    for item in replacements:
        rows[item['step'] - 1] = item
    return b''.join(map(line, rows))


def receipt(raw):
    return b'observed-v1 ' + hashlib.sha256(raw).hexdigest().encode('ascii') + b'\n'


class WeeklyTiming(unittest.TestCase):
    def rejected(self, raw):
        # Even a matching completion receipt cannot repair invalid observations.
        with self.assertRaises(ValueError):
            timing.analyze(START, raw, receipt(raw))

    def test_five_observations_at_independent_starts_without_actions(self):
        for start in (START, START + 71*60, START + 123456*60):
            raw = log(start=start)
            with patch('builtins.open', side_effect=AssertionError), \
                    patch('time.time', side_effect=AssertionError), \
                    patch('time.monotonic', side_effect=AssertionError), \
                    patch('socket.socket', side_effect=AssertionError):
                result = timing.analyze(start, raw, receipt(raw))
            self.assertIs(type(result), tuple)
            self.assertEqual([(v.phase, v.seconds) for v in result],
                             [('baseline', 0), ('pending', None), ('pending', None),
                              ('estimate', 185), ('idle', 0)])
            for value, end in zip(result, ENDS):
                self.assertIs(type(value), timing.Observation)
                self.assertEqual(value.at, start + end // 1000)
                self.assertEqual((value.connection_ms, value.profile_and_checks_ms,
                                  value.sample_ms, value.total_ms), (4800, 2000, 1600, 8400))
            self.assertEqual(value._fields, ('at', 'phase', 'seconds', 'connection_ms',
                                             'profile_and_checks_ms', 'sample_ms'))

    def test_capture_wire_order_and_elapsed_measurements(self):
        session = timing.Session(START)
        calls = []

        def supply(step):
            calls.append(step)
            item = row(step)
            item['marks']['connected'][0] += 750
            item['marks']['refresh'][0] += 100
            m, s = divmod(item['seconds'], 60)
            frame = bytes(item['tag'] + [0, m, s, 45, 0])
            self.assertEqual(timing.encode(step, item['marks'], frame), line(item))
            # Live rows can arrive in wire order. The saved file cannot.
            return (json.dumps(item, separators=(',', ':')) + '\n').encode('ascii')

        for step in range(1, 6):
            self.assertFalse(session.complete)
            result = session.capture(supply)
            self.assertEqual((result.connection_ms, result.profile_and_checks_ms,
                              result.sample_ms, result.total_ms), (4800, 2000, 1600, 8400))
        self.assertTrue(session.complete)
        with self.assertRaises(ValueError):
            session.capture(supply)
        self.assertEqual(calls, [1, 2, 3, 4, 5])
        self.assertFalse(session.complete)

    def test_interruption_or_missing_attempt_ends_series_without_retry(self):
        for stop in range(1, 6):
            for error in (False, True):
                session = timing.Session(START)
                calls = []

                def supply(step):
                    calls.append(step)
                    if step == stop:
                        if error:
                            raise InterruptedError
                        return None
                    return line(row(step))

                for _ in range(stop - 1):
                    session.capture(supply)
                with self.assertRaises(InterruptedError if error else ValueError):
                    session.capture(supply)
                with self.assertRaises(ValueError):
                    session.capture(supply)
                self.assertFalse(session.complete)
                self.assertEqual(calls, list(range(1, stop + 1)))
        lines = log().splitlines(keepends=True)
        for count in range(5):
            self.rejected(b''.join(lines[:count]))
            self.rejected(b''.join(lines[:count] + lines[count+1:]))
        self.rejected(b''.join(lines + lines[-1:]))
        self.rejected(b''.join(lines[:1] + lines[2:3] + lines[1:2] + lines[3:]))
        self.rejected(b''.join(lines[:2] + lines[1:2] + lines[3:]))

    def test_earlier_windows_are_rechecked_after_drift(self):
        raw = log(row(5, shift=1999))
        self.assertEqual(timing.analyze(START, raw, receipt(raw))[-1].phase, 'idle')
        for raw in (log(row(5, shift=2000)), log(row(2, shift=-1001), row(4, shift=999)),
                    log(row(1, end=-800), row(5, shift=800)),
                    log(row(2, end=8500), row(5, shift=-101)),
                    log(row(5, end=908300, shift=1500))):
            self.rejected(raw)

    def test_final_gap_covers_both_clocks_and_late_drift(self):
        # A 1001 ms gap on the tick clock can be only 700 ms on UTC.
        self.rejected(log(row(5, end=909701, shift=-301)))
        self.rejected(log(row(5, end=910001, shift=-301)))
        self.rejected(log(row(2, shift=301), row(5, end=910001)))
        raw = log(row(5, end=910002, shift=-301))
        self.assertEqual(timing.analyze(START, raw, receipt(raw))[-1].phase, 'idle')

    def test_fractional_spacing_and_expiry_survive_whole_second_rounding(self):
        # Whole seconds suggest 30 s spacing but the true gap is 29.7 s.
        self.rejected(log(row(3, end=90000)))
        # A later receipt cannot recover a request already in flight.
        for end in (906000, 909399, 909700):
            self.rejected(log(row(5, end=end)))
        raw = log(row(5, end=909701))
        self.assertEqual(timing.analyze(START, raw, receipt(raw))[-1].seconds, 0)
        # The second countdown pushes the last possible end out by five seconds.
        self.rejected(log(row(3, seconds=560), row(5, end=914700)))
        self.rejected(log(row(3, seconds=561)))
        self.rejected(log(row(2, seconds=870), row(3, seconds=585), row(4, seconds=215)))

    def test_both_clocks_and_each_stage_must_be_valid(self):
        for axis in (0, 1):
            for name, delta in [('connected', -4800), ('refresh', -2000),
                                ('read', -101), ('received', -300)]:
                item = row(3)
                item['marks'][name][axis] += delta
                self.rejected(log(item))
        for name in timing.PHASES:
            item = row(4)
            for bad in (None, [1], [True, 1], [1, 1.0], [1, -1], [1, 2, 3]):
                item['marks'][name] = bad
                self.rejected(log(item))
            del item['marks'][name]
            self.rejected(log(item))
        item = row(2)
        item['marks']['other'] = [0, 0]
        self.rejected(log(item))

    def test_only_checked_fields_and_unique_keys_are_accepted(self):
        for change in (dict(tag=[89, 1]), dict(tag=[89, False]), dict(tag=[88, 0]),
                       dict(seconds=True), dict(reservedZero=1), dict(extra=0)):
            self.rejected(log(dict(row(2), **change)))
        first = line(row(1))
        for bad in (first[:-1], first + first, b'\xff\n', b'{}\n', b' ' * 384 + first,
                    first.replace(b'"step":1', b'"step":true'),
                    first.replace(b'"step":1', b'"step":1,"step":1'),
                    first.replace(b'"read":', b'"read":[],"read":')):
            with self.assertRaises(ValueError):
                timing.Session(START).capture(lambda _: bad)
        marks = row(1)['marks']
        packet = bytes([88, 0, 0, 0, 0, 0, 0])
        baseline = timing.encode(1, marks, packet)
        for byte in range(256):
            self.assertEqual(timing.encode(1, marks, packet[:5] + bytes([byte, 0])), baseline)
        for bad in (packet[:-1], packet + b'!', bytearray(packet), packet[:6] + b'!',
                    bytes([88, 0, 24, 0, 0, 0, 0]), bytes([88, 0, 0, 60, 0, 0, 0]),
                    bytes([88, 0, 0, 0, 60, 0, 0])):
            with self.assertRaises(ValueError):
                timing.encode(1, marks, bad)

    def test_exact_receipt_and_canonical_lines_are_both_required(self):
        raw = log()
        proof = receipt(raw)
        for bad in (b'', None, bytearray(proof), proof[:-1], proof + b'\n', proof.upper(),
                    proof.replace(b'v1', b'v2'), receipt(log(row(1, end=-92000)))):
            with self.assertRaises(ValueError):
                timing.analyze(START, raw, bad)
        for bad in (bytearray(raw), raw.decode('ascii'), None):
            with self.assertRaises(ValueError):
                timing.analyze(START, bad, proof)
        for bad in (raw[:-1], raw.replace(b'\n', b'\r\n'), raw + b'\n', b' ' + raw,
                    raw.replace(b':', b': ', 1), raw.replace(b'"tag"', b'"t\\u0061g"'),
                    raw.replace(line(row(1)), json.dumps(row(1), separators=(',', ':')).encode() + b'\n')):
            self.rejected(bad)
        for bad in (True, START + 1, float(START), -60, 2**53, START + 60):
            with self.assertRaises(ValueError):
                timing.analyze(bad, raw, proof)


if __name__ == '__main__':
    unittest.main()
