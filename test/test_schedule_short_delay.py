"""One-minute Cyclic delay changes on a synthetic timer and disposable catalog."""
from datetime import date, datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_schedule_minutes import (QUERY, TemplateFixture, dashboard, fixture, minutes,
                                   program_host, program_socket, setup)
from program_change import Selection, record, short_cyclic_record
from program_enrollment import ORDER, revision
from weekly_change import Halt, scope
from weekly_journal import CHOICES, JournalError, _encode, _replay


DAY = date.fromisoformat(QUERY['date'])
LATER = date(2037, 6, 3)
WEEK = minutes(setup.WEEK, 1)
PAIR = (minutes(setup.TODAY, 1), minutes(setup.CYCLE, 1))
DEFER = dict(fixture.OPEN, field='short_delay', current=0, proposed=1, nextDay=True)
ADVANCE = dict(DEFER, current=1, proposed=0)


def sums(history):
    digest = sha256()
    result = bytearray()
    for line in history.splitlines(keepends=True):
        digest.update(line)
        result += digest.hexdigest().encode('ascii') + b'\n'
    return bytes(result)


class ShortDelay(TemplateFixture):
    def prepare(self, move=DEFER, *, original=False):
        if original:
            self.anchor()
        self.anchor('weekly-1', WEEK)
        self.timer.program = PAIR[move['current']]

    def snapshot(self):
        return tuple((self.root / path).read_bytes()
                     for path in ('weekly-1', 'receipt/history', 'receipt/checksums'))

    def lost(self, move=DEFER, *, original=False, late=False):
        self.prepare(move, original=original)
        self.timer.drop = True
        self.assertEqual(self.change(move), 'uncertain')
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + PAIR[move['proposed']]])
        recovery = dict(move, action='recover', firstWeekly=original)
        self.timer.connections.clear()
        self.assertEqual(self.invoke(recovery), 'wait')
        self.assertEqual(self.invoke(move), 'pending')
        self.assertFalse(self.timer.connections)
        self.timer.pause(86400 if late else 520)
        if late:
            recovery['date'] = LATER.isoformat()
            day = patch.object(program_host, 'calendar', return_value=LATER)
            self.day = day.start()
            self.addCleanup(day.stop)
        return recovery

    def checked(self, recovery, expected):
        self.timer.connections.clear()
        self.assertEqual(self.invoke(recovery), expected)
        self.assertEqual(len(self.timer.connections), 2)
        self.assertIsNot(*self.timer.connections)
        for link in self.timer.connections:
            self.assertEqual(link.fileno(), -1)
            self.assertEqual(link.sent.count(b'\n\r\0'), 4)
            self.assertEqual(link.sent.count(b'\n\x10\0'), 2)
            self.assertEqual([p for p in link.sent if p[0] == 18], [setup.REQ])
        self.assertEqual(len(self.timer.saves), 1)

    def settled(self, recovery, result, line):
        seed, history, _ = self.snapshot()
        self.checked(recovery, result)
        history += line + b'\n'
        self.assertEqual(self.snapshot(), (seed, history, sums(history)))
        self.assertEqual(self.invoke(recovery), 'clear')
        self.assertEqual(len(self.timer.connections), 2)

    def test_exact_byte_and_independent_storage_checks_in_both_directions(self):
        for hour in range(1, 24):
            for delay in (0, 1):
                expected = bytes([0, 1, 0, 255, 0, 255, 0, 255, 0, hour, 0, delay, 3, 0, hour] + [0]*5)
                self.assertEqual(short_cyclic_record(hour, bool(delay)), expected)
        self.prepare()
        seal = self.snapshot()[0]
        for move in (DEFER, ADVANCE):
            self.timer.connections.clear()
            self.assertEqual(self.change(move), 'stored')
            expected = PAIR[move['proposed']]
            self.assertEqual(self.timer.program, expected)
            self.assertEqual(len(self.timer.connections), 4)
            self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
            self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')
            self.assertEqual({p.name for p in self.root.iterdir()}, {'weekly-1', 'receipt'})
            self.assertEqual(self.snapshot()[0], seal)
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + p for p in reversed(PAIR)])
        _, history, checksums = self.snapshot()
        rows = history.splitlines()
        self.assertEqual(rows[2::2], [b'proposed']*2)
        receipts = [json.loads(row) for row in rows[1::2]]
        self.assertEqual([(r['field'], r['before'], r['after']) for r in receipts],
                         [('short_delay', 0, 1), ('short_delay', 1, 0)])
        self.assertNotEqual(receipts[0]['attempt'], receipts[1]['attempt'])
        old = {k: v for k, v in CHOICES.items() if k != 'short_delay'}
        with patch.dict(CHOICES, old, clear=True), self.assertRaises(JournalError):
            _replay(history, checksums)

    def test_distinct_seal_direction_day_and_claim(self):
        self.prepare(original=True)
        book = self.timer.book
        move = dashboard.directed_pair(DEFER)
        self.assertEqual((move.anchor, move.labels), ('weekly-1', ('sd-0', 'sd-1')))
        with book.inventory():
            _, proof = move.proof(book, DAY)
            _, back = dashboard.directed_pair(ADVANCE).proof(book, DAY)
            _, later = move.proof(book, LATER)
            _, switch = dashboard.directed_pair(dict(DEFER, field='short_next_cycle')).proof(book, DAY)
        self.assertEqual(proof.frames, PAIR)
        self.assertEqual(back.frames, PAIR[::-1])
        token = 'd'*48
        host = SimpleNamespace(peer=setup.PEER, day_switch=False, next_day=True, device_check=True)
        expected = sha256(b'garden-short-delay-v1\0short_delay\0' + DAY.isoformat().encode('ascii') +
                          self.snapshot()[0] + b'garden-device-v1\0garden-next-day-v1\0' +
                          bytes.fromhex(token) + setup.PEER + b''.join(PAIR)).hexdigest()
        self.assertEqual(scope(host, proof, token), expected)
        for alias in (proof.frames, back, later, switch, type(switch)(*proof)):
            self.assertNotEqual(scope(host, alias, token), expected)
        host.next_day = False
        with self.assertRaises(Halt):
            scope(host, proof, token)

    def test_exact_short_week_required_even_with_both_cycles_and_full_week(self):
        self.anchor()
        self.anchor('today-3-short', PAIR[0])
        self.anchor('tomorrow-3-short', PAIR[1])
        with patch.object(program_socket, 'serve') as serve:
            for move in (DEFER, ADVANCE):
                with self.assertRaises(Halt):
                    self.invoke(move)
            serve.assert_not_called()
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_reject_aliases_bad_flags_and_unrelated_records(self):
        self.prepare()
        self.assertNotIn('short_delay', ORDER)
        with self.assertRaises(Halt):
            record(17, 'short_delay', 1)
        with patch.object(program_socket, 'serve') as serve:
            for move in (DEFER, ADVANCE):
                for change in (dict(nextDay=False), dict(nextDay=1), dict(current=True),
                               dict(proposed=False), dict(current=move['proposed']),
                               dict(proposed=2), dict(current=1.0), dict(firstWeekly=False),
                               dict(hour=24), dict(hour=0), dict(date=LATER.isoformat())):
                    with self.subTest(change=change), self.assertRaises(Halt):
                        self.invoke(dict(move, **change))
            serve.assert_not_called()
        self.assertFalse(self.timer.connections)
        for other in (WEEK, setup.WEEK, setup.TODAY, PAIR[1], minutes(setup.FOUR, 1)):
            self.timer.program = other
            self.assertEqual(self.change(DEFER), 'blocked')
        self.assertFalse(self.timer.saves)

    def test_same_day_proposed_after_defer(self):
        request = self.lost()
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:sd-0:sd-1')
        self.settled(request, 'proposed', b'proposed')

    def test_same_day_original_after_advance(self):
        request = self.lost(ADVANCE)
        self.timer.program = PAIR[1]
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:sd-1:sd-0')
        self.settled(request, 'original', b'original')

    def test_same_day_zero_delay_is_original_after_defer(self):
        request = self.lost()
        self.timer.program = PAIR[0]
        self.settled(request, 'original', b'original')

    def test_same_day_zero_delay_is_proposed_after_advance(self):
        request = self.lost(ADVANCE)
        self.settled(request, 'proposed', b'proposed')

    def test_same_day_return_to_anchor_is_distinct_from_either_endpoint(self):
        request = self.lost(ADVANCE, original=True)
        self.timer.program = WEEK
        self.settled(request, 'weekly-short', b'anchored')

    def test_late_either_delay_remains_pending_until_two_exact_anchor_reads(self):
        request = self.lost(late=True)
        snapshot = self.snapshot()
        for program in PAIR:
            self.timer.program = program
            self.checked(request, 'cycle-pending')
            self.assertEqual(self.invoke(dict(QUERY, date=request['date'])), 'catalog2:11:2048:sd-0:sd-1')
            self.assertEqual(self.invoke(dict(DEFER, date=request['date'])), 'pending')
            self.assertEqual(self.snapshot(), snapshot)
        self.timer.program = WEEK
        self.settled(request, 'weekly-short', b'anchored')

    def test_late_advance_return_to_exact_first_full_week(self):
        request = self.lost(ADVANCE, original=True, late=True)
        for program in PAIR:
            self.timer.program = program
            self.checked(request, 'cycle-pending')
        self.timer.program = setup.WEEK
        self.settled(request, 'restored', b'restored')

    def test_no_unenrolled_full_return_inconsistent_or_nonidle_verification(self):
        request = self.lost(late=True)
        pending = self.snapshot()
        for wrong in (setup.WEEK, WEEK[:-1] + b'\x01', minutes(setup.FOUR, 1)):
            self.timer.program = wrong
            with self.assertRaisesRegex(Halt, 'record-mismatch'):
                self.invoke(request)
        self.timer.program = WEEK
        for status in (setup.MANUAL, setup.IDLE[:6] + b'\x01'):
            self.timer.status = status
            with self.assertRaisesRegex(Halt, 'not-idle'):
                self.invoke(request)
        self.timer.status = setup.IDLE
        for other in (*PAIR, WEEK[:-1] + b'\x01'):
            self.timer.connections.clear()
            with patch.object(self.timer, 'read', lambda k: other if k == 1 else WEEK), \
                    self.assertRaisesRegex(Halt, 'record-mismatch'):
                self.invoke(request)
        self.assertEqual(self.snapshot(), pending)
        self.assertEqual(len(self.timer.saves), 1)

    def test_later_full_week_capture_cannot_replace_the_first_short_week(self):
        self.prepare()
        self.anchor()
        self.timer.program = PAIR[0]
        self.timer.drop = True
        self.assertEqual(self.change(DEFER), 'uncertain')
        self.timer.pause(520)
        self.timer.program = setup.WEEK
        pending = self.snapshot()
        with self.assertRaisesRegex(Halt, 'record-mismatch'):
            self.invoke(dict(DEFER, action='recover', firstWeekly=False))
        self.assertEqual(self.snapshot(), pending)
        self.assertEqual(len(self.timer.saves), 1)

    def test_delay_cannot_evade_lead_time_or_offset_guard(self):
        self.prepare()
        # Restore the real calendar policy, keep the clock and radio simulated.
        with patch.object(program_host, 'calendar', setup.calendar), \
                patch.object(program_host, 'datetime') as clock, \
                patch.object(program_socket, 'serve') as listener:
            clock.now.return_value = datetime(2037, 6, 2, 16, 30, 1, tzinfo=timezone.utc)
            with self.assertRaisesRegex(Halt, 'too-close'):
                self.invoke(ADVANCE)
            zone = 'America/New_York'
            clock.now.return_value = datetime(2025, 3, 7, 9, tzinfo=ZoneInfo(zone))
            with self.assertRaisesRegex(Halt, 'offset'):
                self.invoke(dict(DEFER, zone=zone, date='2025-03-07'))
            listener.assert_not_called()
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_changed_date_or_seal_during_verification_leaves_history_open(self):
        request = self.lost(late=True)
        pending = self.snapshot()
        def cross(k):
            if k == 1:
                self.day.return_value = date(2037, 6, 4)
            return WEEK
        with patch.object(self.timer, 'read', cross), self.assertRaisesRegex(Halt, 'session'):
            self.invoke(request)
        self.day.return_value = LATER
        self.timer.connections.clear()
        def replace(k):
            if k == 1:
                (self.root/'weekly-1').write_bytes(pending[0])
            return WEEK
        with patch.object(self.timer, 'read', replace), self.assertRaises(Halt):
            self.invoke(request)
        self.assertEqual(self.snapshot(), pending)
        self.assertEqual(len(self.timer.saves), 1)

    def test_receipt_rejects_wrong_direction_scope_and_manual_permission(self):
        request = self.lost(original=True)
        pending = self.snapshot()
        for bad in (dict(DEFER, action='recover'), dict(request, firstWeekly=1),
                    dict(request, firstWeekly=False), dict(request, nextDay=False),
                    dict(request, field='short_next_cycle'), dict(request, field='short_cycle', nextDay=False),
                    dict(request, current=1, proposed=0)):
            with self.assertRaises(Halt):
                self.invoke(bad)
        self.timer.write(dict(setup.BLOCK, enableControl=True))
        self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
        self.assertEqual(self.invoke(dict(QUERY, action='view_catalog')), 'pending')
        with self.assertRaises(Halt):
            self.invoke(request)
        self.assertFalse(self.timer.connections)
        self.assertEqual(self.snapshot(), pending)

    def test_anchor_outcome_is_exclusive_and_duplicate_attempt_is_refused(self):
        request = self.lost()
        pending = self.snapshot()
        header, line = pending[1].splitlines(keepends=True)
        row = json.loads(line)
        for field in ('short_cycle', 'short_next_cycle', 'one_minute_mode'):
            invalid = header + _encode(dict(row, field=field)) + b'anchored\n'
            with self.assertRaises(JournalError):
                _replay(invalid, sums(invalid))
        for bad in (pending[1] + b'anchored\n' + line, pending[1] + b'weekly-short\n'):
            with self.assertRaises(JournalError):
                _replay(bad, sums(bad))
        forged = header + _encode(dict(row, field='short_next_cycle'))
        (self.root/'receipt/history').write_bytes(forged)
        (self.root/'receipt/checksums').write_bytes(sums(forged))
        for item in (QUERY, request, dict(request, field='short_next_cycle')):
            with self.assertRaisesRegex(Halt, 'binding'):
                self.invoke(item)
        self.assertFalse(self.timer.connections)
        self.assertEqual(len(self.timer.saves), 1)

    def test_review_cannot_change_direction_or_survive_a_date_change(self):
        self.prepare()
        for attack in ('direction', 'mode', 'clock'):
            def inspect(client, *args, ready, **kwargs):
                ready()
                state, key, _ = client.inspect(client.choice)
                self.assertEqual(state, 'matched')
                if attack == 'clock':
                    with patch.object(program_host, 'calendar', return_value=LATER):
                        return client.commit(key, client.choice)
                choice = (Selection('short_delay', 1, 0) if attack == 'direction'
                          else Selection('short_next_cycle', 0, 1))
                return client.commit(key, choice)
            with patch.object(program_socket, 'serve', inspect), self.assertRaises(Halt):
                self.invoke(DEFER)
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')


if __name__ == '__main__':
    unittest.main()
