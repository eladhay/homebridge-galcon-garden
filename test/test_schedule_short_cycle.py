"""One sealed short week, one explicit mode change. Simulated timer only."""
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_schedule_minutes import (QUERY, TemplateFixture, dashboard, fixture, minutes,
                                   program_host, program_socket, setup)
from program_change import Selection, record
from program_enrollment import DirectEdit, ORDER, revision
from weekly_change import Halt, scope
from weekly_journal import CHOICES, JournalError, _encode, _replay


WEEK = minutes(setup.WEEK, 1)
CYCLE = minutes(setup.TODAY, 1)
PLANS = (WEEK, CYCLE)
OUT = dict(fixture.OPEN, field='short_cycle', current=0, proposed=1)
BACK = dict(OUT, current=1, proposed=0)
NEXT_CYCLE = minutes(setup.CYCLE, 1)
NEXT_OUT = dict(OUT, field='short_next_cycle', nextDay=True)
NEXT_BACK = dict(NEXT_OUT, current=1, proposed=0)
DAY = date.fromisoformat(QUERY['date'])


class ShortCycle(TemplateFixture):
    def remember(self):
        self.anchor('weekly-1', WEEK)

    def test_both_directions_exact_packets_without_creating_another_capture(self):
        self.remember()
        seal = (self.root/'weekly-1').read_bytes()
        self.assertEqual([i for i, (x, y) in enumerate(zip(WEEK, CYCLE)) if x != y], [2, 12, 14])
        for n, item in enumerate((OUT, BACK)):
            self.timer.connections.clear()
            self.assertEqual(self.change(item), 'stored')
            expected = PLANS[item['proposed']]
            self.assertEqual(self.timer.program, expected)
            self.assertEqual(len(self.timer.connections), 4)
            self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
            self.assertEqual(self.timer.saves[n:], [b'\x12\r\0' + expected])
            self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')
            self.assertEqual({p.name for p in self.root.iterdir()}, {'weekly-1', 'receipt'})
            self.assertEqual((self.root/'weekly-1').read_bytes(), seal)
        rows = (self.root/'receipt/history').read_bytes().splitlines()
        self.assertEqual(rows[2::2], [b'proposed', b'proposed'])
        receipts = [json.loads(row) for row in rows[1::2]]
        self.assertEqual([(r['field'], r['before'], r['after']) for r in receipts],
                         [('short_cycle', 0, 1), ('short_cycle', 1, 0)])
        self.assertNotEqual(receipts[0]['attempt'], receipts[1]['attempt'])

    def test_short_seal_is_required_and_named_switch_still_needs_both(self):
        self.anchor()
        self.anchor('today-3-short', CYCLE)
        self.anchor('tomorrow-3-short', minutes(setup.CYCLE, 1))
        self.timer.program = WEEK
        with patch.object(program_socket, 'serve') as listener:
            for item in (OUT, BACK, dict(OUT, field='one_minute_mode')):
                with self.assertRaises(Halt):
                    self.invoke(item)
            listener.assert_not_called()
        self.assertFalse(self.timer.connections or self.timer.saves)
        self.remember()
        # Both fields can now be reviewed. Their receipt scopes must remain distinct.
        self.assertEqual(self.change(OUT), 'stored')
        self.assertEqual(self.change(dict(BACK, field='one_minute_mode')), 'stored')
        self.assertEqual(self.timer.program, WEEK)

    def test_exact_anchor_with_both_lengths_and_no_alias_for_any_other_receipt(self):
        self.anchor()
        self.remember()
        token = 'a'*48
        book = self.timer.book
        direct = dashboard.directed_pair(OUT)
        self.assertIs(type(direct), DirectEdit)
        self.assertEqual(direct.anchor, 'weekly-1')
        self.assertEqual(direct.labels, ('sc-0', 'sc-1'))
        with book.inventory():
            _, proof = direct.proof(book, DAY)
            _, reverse = dashboard.directed_pair(BACK).proof(book, DAY)
            _, later = direct.proof(book, date(2037, 6, 3))
        host = SimpleNamespace(device_check=True, day_switch=False, next_day=False, peer=setup.PEER)
        self.assertEqual(proof.frames, (WEEK, CYCLE))
        self.assertEqual(reverse.frames, (CYCLE, WEEK))
        seal = (self.root/'weekly-1').read_bytes()
        expected = sha256(b'garden-short-cycle-v1\0short_cycle\0' + DAY.isoformat().encode('ascii') +
                          seal + b'garden-device-v1\0' + bytes.fromhex(token) +
                          setup.PEER + WEEK + CYCLE).hexdigest()
        self.assertEqual(scope(host, proof, token), expected)
        for other in (reverse, later, proof.frames):
            self.assertNotEqual(scope(host, other, token), expected)
        self.assertNotEqual(scope(host, proof, 'b'*48), expected)
        host.day_switch = True
        self.assertNotEqual(scope(host, proof.frames, token), expected)
        with self.assertRaises(Halt):
            scope(host, proof, token)
        host.day_switch, host.next_day = False, True
        with self.assertRaises(Halt):
            scope(host, proof, token)

    def test_only_canonical_receipts_and_explicit_same_day_switches(self):
        self.remember()
        self.assertNotIn('short_cycle', ORDER)
        self.assertEqual(len(ORDER), 14)
        with self.assertRaises(Halt):
            record(17, 'short_cycle', 1)
        with patch.object(program_socket, 'serve') as listener:
            for key in ('current', 'proposed'):
                for value in (False, True, None, -1, 2, 0.0, 1.0, '1', {}, [], OUT['proposed' if key == 'current' else 'current']):
                    bad = dict(OUT, **{key: value})
                    with self.subTest(key=key, value=value), self.assertRaises(Halt):
                        self.invoke(bad)
                    row = dict(attempt='a'*48, binding='b'*64, created=1800000000,
                               field='short_cycle', before=bad['current'], after=bad['proposed'])
                    with self.assertRaises(JournalError):
                        _encode(row)
            for item in (dict(OUT, field='one_minute_mode'), dict(OUT, nextDay=True),
                         dict(OUT, nextDay=0), dict(OUT, packet='extra'),
                         dict(OUT, name='today-3-short'), dict(fixture.BASE, name='sc-1')):
                with self.assertRaises(Halt):
                    self.invoke(item)
            listener.assert_not_called()
        self.assertFalse(self.timer.connections or self.timer.saves)
        row = _encode(dict(attempt='a'*48, binding='b'*64, created=1800000000,
                           field='short_cycle', before=0, after=1))
        history = b'weekly-1\n' + row + b'proposed\n' + row
        digest = sha256()
        checksums = bytearray()
        for line in history.splitlines(keepends=True):
            digest.update(line)
            checksums += digest.hexdigest().encode('ascii') + b'\n'
        with self.assertRaises(JournalError):
            _replay(history, bytes(checksums))

    def test_lost_reply_requires_exact_pending_approval_and_two_reads_never_replays(self):
        self.remember()
        self.timer.drop = True
        for i, (item, other) in enumerate(((OUT, BACK), (BACK, OUT))):
            self.assertEqual(self.change(item), 'uncertain')
            self.assertEqual(self.invoke(QUERY), f'catalog2:11:2048:sc-{i}:sc-{1-i}')
            self.assertEqual(self.invoke(other), 'pending')
            self.assertEqual(self.invoke(dict(fixture.BASE, name='today-3-short')), 'pending')
            self.timer.connections.clear()
            recover = dict(item, action='recover', firstWeekly=False)
            self.assertEqual(self.invoke(recover), 'wait')
            self.timer.pause(520)
            for bad in (dict(other, action='recover', firstWeekly=False), dict(recover, field='one_minute_mode'),
                        dict(recover, nextDay=True), dict(recover, firstWeekly=True)):
                with self.assertRaises(Halt):
                    self.invoke(bad)
            self.assertFalse(self.timer.connections)
            self.assertEqual(self.invoke(recover), 'proposed')
            self.assertEqual(len(self.timer.connections), 2)
            self.assertTrue(all(c.fileno() == -1 for c in self.timer.connections))
            self.assertEqual(len(self.timer.saves), i + 1)
            self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')

    def test_recovery_cannot_use_a_named_receipt_with_the_same_frames(self):
        self.anchor('today-3-short', CYCLE)
        self.remember()
        self.timer.drop = True
        for item, other, labels in ((OUT, 'one_minute_mode', 'sc-0:sc-1'),
                                    (dict(BACK, field='one_minute_mode'), 'short_cycle', 'today-3-short:weekly-1')):
            self.assertEqual(self.change(item), 'uncertain')
            self.assertEqual(self.invoke(QUERY), 'catalog2:12:6144:' + labels)
            self.timer.connections.clear()
            self.timer.pause(520)
            with self.assertRaises(Halt):
                alias = dict(item, field=other, action='recover')
                if other == 'short_cycle':
                    alias['firstWeekly'] = False
                self.invoke(alias)
            self.assertFalse(self.timer.connections)
            check = dict(item, action='recover')
            if item['field'] == 'short_cycle':
                check['firstWeekly'] = False
            self.assertEqual(self.invoke(check), 'proposed')

    def _lost_switch(self, item, first_weekly=False, cycle=CYCLE):
        self.remember()
        plans = (WEEK, cycle)
        self.timer.program = plans[item['current']]
        self.timer.drop = True
        self.assertEqual(self.change(item), 'uncertain')
        self.timer.connections.clear()
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + plans[item['proposed']]])
        self.timer.pause(86400)
        return dict(item, action='recover', date='2037-06-03', firstWeekly=first_weekly)

    def _records(self):
        return tuple((self.root/name).read_bytes()
                     for name in ('weekly-1', 'receipt/history', 'receipt/checksums'))

    def _late_weekly(self, item, expected, cycle=CYCLE, prefix='sc'):
        request = self._lost_switch(item, cycle=cycle)
        self.timer.program = WEEK
        seal, history, checksums = self._records()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            query = dict(QUERY, date=request['date'])
            label = f"{prefix}-{item['current']}:{prefix}-{item['proposed']}"
            self.assertEqual(self.invoke(query), 'catalog2:11:2048:' + label)
            self.assertEqual(self.invoke(request), expected)
            self.assertEqual(self.invoke(query), 'catalog2:11:2048:-:-')
            self.assertEqual(self.invoke(request), 'clear')
        saved, after, sums = self._records()
        self.assertEqual(saved, seal)
        self.assertEqual(after, history + expected.encode('ascii') + b'\n')
        self.assertEqual(sums, checksums + sha256(after).hexdigest().encode('ascii') + b'\n')
        self.assertEqual(self.timer.program, WEEK)
        self.assertEqual(len(self.timer.saves), 1)
        self._checked_twice()

    def test_later_weekly_matches_original_after_interrupted_switch_to_cyclic(self):
        self._late_weekly(OUT, 'original')

    def test_later_weekly_matches_proposal_after_interrupted_return(self):
        self._late_weekly(BACK, 'proposed')

    def _late_cyclic(self, item):
        request = self._lost_switch(item)
        self.timer.program = CYCLE
        pending = self._records()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            self.assertEqual(self.invoke(request), 'cycle-pending')
            label = f"sc-{item['current']}:sc-{item['proposed']}"
            self.assertEqual(self.invoke(dict(QUERY, date=request['date'])), 'catalog2:11:2048:' + label)
        self.assertEqual(self._records(), pending)
        self.assertEqual(len(self.timer.saves), 1)
        self._checked_twice()

    def _checked_twice(self):
        self.assertEqual(len(self.timer.connections), 2)
        self.assertIsNot(*self.timer.connections)
        for link in self.timer.connections:
            self.assertEqual(link.fileno(), -1)
            self.assertEqual(link.sent.count(b'\n\r\0'), 4)
            self.assertEqual(link.sent.count(b'\n\x10\0'), 2)
            self.assertEqual([p for p in link.sent if p[0] == 18], [setup.REQ])

    def _full_return(self, item, cycle=CYCLE):
        self.anchor()
        base = (self.root/'weekly').read_bytes()
        request = self._lost_switch(item, first_weekly=True, cycle=cycle)
        seal, history, checksums = self._records()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            self.timer.program = cycle
            self.assertEqual(self.invoke(request), 'cycle-pending')
            self._checked_twice()
            self.assertEqual(self._records(), (seal, history, checksums))
            self.assertEqual(self.invoke(dict(item, date=request['date'])), 'pending')
            self.timer.connections.clear()
            # Model a separate restoration outside the editor, then verify it.
            self.timer.program = setup.WEEK
            self.assertEqual(self.invoke(request), 'restored')
            self._checked_twice()
            self.assertEqual(self.invoke(dict(QUERY, date=request['date'])), 'catalog:2049:-:-')
            self.assertEqual(self.invoke(request), 'clear')
        after = history + b'restored\n'
        self.assertEqual(self._records(),
                         (seal, after, checksums + sha256(after).hexdigest().encode('ascii') + b'\n'))
        self.assertEqual((self.root/'weekly').read_bytes(), base)
        self.assertEqual(self.timer.program, setup.WEEK)
        self.assertEqual(len(self.timer.saves), 1)

    def test_complete_first_week_back_after_interrupted_outbound_switch(self):
        self._full_return(OUT)

    def test_complete_first_week_back_after_interrupted_inbound_switch(self):
        self._full_return(BACK)

    def test_next_day_exact_bidirectional_switch_needs_only_the_short_week_seal(self):
        self.remember()
        seal = (self.root/'weekly-1').read_bytes()
        self.assertEqual([i for i in range(20) if WEEK[i] != NEXT_CYCLE[i]], [2, 11, 12, 14])
        self.assertEqual(NEXT_CYCLE, CYCLE[:11] + b'\x01' + CYCLE[12:])
        for item, expected in ((NEXT_OUT, NEXT_CYCLE), (NEXT_BACK, WEEK)):
            self.timer.connections.clear()
            self.assertEqual(self.change(item), 'stored')
            self.assertEqual(len(self.timer.connections), 4)
            self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
            self.assertEqual(self.timer.program, expected)
            self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')
            self.assertEqual({p.name for p in self.root.iterdir()}, {'weekly-1', 'receipt'})
            self.assertEqual((self.root/'weekly-1').read_bytes(), seal)
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + plan for plan in (NEXT_CYCLE, WEEK)])
        rows = (self.root/'receipt/history').read_bytes().splitlines()
        self.assertEqual(rows[2::2], [b'proposed', b'proposed'])
        self.assertEqual([(r['field'], r['before'], r['after']) for r in map(json.loads, rows[1::2])],
                         [('short_next_cycle', 0, 1), ('short_next_cycle', 1, 0)])
        # An older journal reader must refuse even a settled unknown field.
        _, history, sums = self._records()
        old = {k: v for k, v in CHOICES.items() if k != 'short_next_cycle'}
        with patch.dict(CHOICES, old, clear=True), self.assertRaises(JournalError):
            _replay(history, sums)
        self.assertEqual(self._records(), (seal, history, sums))

    def test_next_day_proof_is_bound_to_delay_day_direction_and_exact_short_week(self):
        self.anchor()
        self.anchor('tomorrow-3-short', NEXT_CYCLE)
        with patch.object(program_socket, 'serve') as listener:
            for item in (NEXT_OUT, NEXT_BACK):
                with self.assertRaises(Halt):
                    self.invoke(item)
            listener.assert_not_called()
        self.remember()
        book = self.timer.book
        direct = dashboard.directed_pair(NEXT_OUT)
        self.assertEqual((direct.anchor, direct.labels), ('weekly-1', ('sn-0', 'sn-1')))
        with book.inventory():
            _, proof = direct.proof(book, DAY)
            _, same_day = dashboard.directed_pair(OUT).proof(book, DAY)
            _, reverse = dashboard.directed_pair(NEXT_BACK).proof(book, DAY)
            _, later = direct.proof(book, date(2037, 6, 3))
        self.assertEqual(proof.frames, (WEEK, NEXT_CYCLE))
        self.assertEqual(reverse.frames, (NEXT_CYCLE, WEEK))
        token = 'b'*48
        host = SimpleNamespace(device_check=True, day_switch=False, next_day=True, peer=setup.PEER)
        seal = (self.root/'weekly-1').read_bytes()
        expected = sha256(b'garden-short-next-cycle-v1\0short_next_cycle\0' + DAY.isoformat().encode('ascii') +
                          seal + b'garden-device-v1\0garden-next-day-v1\0' + bytes.fromhex(token) +
                          setup.PEER + WEEK + NEXT_CYCLE).hexdigest()
        self.assertEqual(scope(host, proof, token), expected)
        for other in (reverse, later, proof.frames):
            self.assertNotEqual(scope(host, other, token), expected)
        with self.assertRaises(Halt):
            scope(host, same_day, token)
        host.next_day = False
        with self.assertRaises(Halt):
            scope(host, proof, token)
        self.assertNotEqual(scope(host, same_day, token), expected)

    def test_next_day_requires_explicit_delay_and_valid_choice_without_aliases(self):
        self.remember()
        with patch.object(program_socket, 'serve') as listener:
            for bad in (dict(NEXT_OUT, nextDay=False), dict(NEXT_BACK, nextDay=1),
                        dict(NEXT_OUT, current=False), dict(NEXT_OUT, proposed=True),
                        dict(NEXT_OUT, proposed=2), dict(NEXT_BACK, proposed=1),
                        dict(NEXT_OUT, firstWeekly=False), dict(NEXT_OUT, field='one_minute_mode'),
                        dict(fixture.BASE, name='sn-1')):
                with self.assertRaises(Halt):
                    self.invoke(bad)
            listener.assert_not_called()
        self.assertFalse(self.timer.connections)
        with self.assertRaises(Halt):
            record(17, 'short_next_cycle', 1)
        # A timer already on the zero-delay variant cannot enter this return.
        self.timer.program = CYCLE
        self.assertEqual(self.change(NEXT_BACK), 'blocked')
        self.assertFalse(self.timer.saves)

    def test_next_day_lost_reply_never_accepts_todays_receipt_or_changed_delay(self):
        self.remember()
        self.timer.drop = True
        for i, (item, alias) in enumerate(((NEXT_OUT, OUT), (NEXT_BACK, BACK))):
            self.assertEqual(self.change(item), 'uncertain')
            label = f'catalog2:11:2048:sn-{i}:sn-{1-i}'
            self.assertEqual(self.invoke(QUERY), label)
            self.timer.connections.clear()
            recover = dict(item, action='recover', firstWeekly=False)
            self.assertEqual(self.invoke(recover), 'wait')
            self.timer.pause(520)
            for bad in (dict(alias, action='recover', firstWeekly=False),
                        dict(item, action='recover'), dict(recover, nextDay=False),
                        dict(recover, firstWeekly=0), dict(recover, firstWeekly=True),
                        dict(recover, current=1-i, proposed=i)):
                with self.assertRaises(Halt):
                    self.invoke(bad)
            self.assertFalse(self.timer.connections)
            pending = self._records()
            for n in (0, 1):
                self.timer.connections.clear()
                with patch.object(self.timer, 'read', lambda j: CYCLE if j == n else self.timer.program), \
                        self.assertRaisesRegex(Halt, 'record-mismatch'):
                    self.invoke(recover)
                self.assertEqual(self._records(), pending)
            self.timer.connections.clear()
            self.assertEqual(self.invoke(recover), 'proposed')
            self._checked_twice()
            self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')
            self.assertEqual(len(self.timer.saves), i + 1)

    def test_relabelled_next_day_receipt_is_refused_even_with_recomputed_checksums(self):
        self.remember()
        self.timer.drop = True
        self.assertEqual(self.change(NEXT_OUT), 'uncertain')
        self.timer.pause(520)
        self.timer.connections.clear()
        _, history, sums = self._records()
        header, line = history.splitlines(keepends=True)
        row = dict(json.loads(line), field='short_cycle')
        altered = header + _encode(row)
        (self.root/'receipt/history').write_bytes(altered)
        (self.root/'receipt/checksums').write_bytes(
            sums.splitlines(keepends=True)[0] + sha256(altered).hexdigest().encode('ascii') + b'\n')
        changed = self._records()
        for request in (QUERY, dict(OUT, action='recover', firstWeekly=False),
                        dict(NEXT_OUT, action='recover', firstWeekly=False)):
            with self.assertRaises(Halt):
                self.invoke(request)
        self.assertEqual(self._records(), changed)
        self.assertFalse(self.timer.connections)
        self.assertEqual(len(self.timer.saves), 1)

    def test_next_day_pending_does_not_grant_access_or_consume_a_same_day_receipt(self):
        self.remember()
        self.timer.drop = True
        self.assertEqual(self.change(OUT), 'uncertain')
        self.timer.connections.clear()
        self.timer.pause(520)
        pending = self._records()
        with self.assertRaises(Halt):
            self.invoke(dict(NEXT_OUT, action='recover', firstWeekly=False))
        self.assertEqual(self._records(), pending)
        self.assertFalse(self.timer.connections)
        self.assertEqual(self.invoke(dict(OUT, action='recover', firstWeekly=False)), 'proposed')
        self.assertEqual(self.change(BACK), 'uncertain')
        self.timer.pause(520)
        self.assertEqual(self.invoke(dict(BACK, action='recover', firstWeekly=False)), 'proposed')
        self.assertEqual(self.change(NEXT_OUT), 'uncertain')
        self.timer.connections.clear()
        self.timer.pause(520)
        self.timer.write(dict(setup.BLOCK, enableControl=True))
        self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
        pending = self._records()
        self.assertEqual(self.invoke(dict(QUERY, action='view_catalog')), 'pending')
        with self.assertRaises(Halt):
            self.invoke(dict(NEXT_OUT, action='recover', firstWeekly=False))
        self.assertEqual(self._records(), pending)
        self.assertFalse(self.timer.connections)
        self.assertEqual(len(self.timer.saves), 3)

    def test_next_day_late_weekly_original(self):
        self._late_weekly(NEXT_OUT, 'original', NEXT_CYCLE, 'sn')

    def test_next_day_late_weekly_proposed(self):
        self._late_weekly(NEXT_BACK, 'proposed', NEXT_CYCLE, 'sn')

    def test_next_day_late_cyclic_pending_then_independent_first_week_restored(self):
        self._full_return(NEXT_OUT, NEXT_CYCLE)

    def test_next_day_late_cyclic_pending_then_independent_first_week_restored_inbound(self):
        self._full_return(NEXT_BACK, NEXT_CYCLE)

    def test_next_day_after_rollover_never_interprets_a_shorter_delay(self):
        request = self._lost_switch(NEXT_OUT, cycle=NEXT_CYCLE)
        pending = self._records()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            self.timer.program = CYCLE
            with self.assertRaisesRegex(Halt, 'record-mismatch'):
                self.invoke(request)
            self.timer.program = NEXT_CYCLE
            self.timer.connections.clear()
            self.assertEqual(self.invoke(request), 'cycle-pending')
            self._checked_twice()
            self.assertEqual(self.invoke(dict(QUERY, date=request['date'])), 'catalog2:11:2048:sn-0:sn-1')
        self.assertEqual(self._records(), pending)
        self.assertEqual(len(self.timer.saves), 1)

    def test_same_day_restored_is_not_a_claim_about_the_attempt(self):
        self.anchor()
        self.remember()
        self.timer.drop = True
        self.assertEqual(self.change(OUT), 'uncertain')
        self.timer.pause(520)
        self.timer.connections.clear()
        self.timer.program = setup.WEEK
        old = dict(OUT, action='recover')
        pending = self._records()
        for bad in (old, *(dict(old, firstWeekly=v) for v in (False, 1, 0, 'true', None))):
            with self.assertRaises(Halt):
                self.invoke(bad)
            self.assertFalse(self.timer.connections)
            self.assertEqual(self._records(), pending)
        self.assertEqual(self.invoke(dict(old, firstWeekly=True)), 'restored')
        self._checked_twice()
        self.assertEqual(len(self.timer.saves), 1)
        self.assertEqual(self._records()[1].splitlines()[-1], b'restored')

    def _reject_unproven_return(self):
        request = self._lost_switch(BACK)
        pending = self._records()
        self.timer.program = setup.WEEK
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            with self.assertRaisesRegex(Halt, 'record-mismatch'):
                self.invoke(request)
        self.assertEqual(self._records(), pending)
        self.assertEqual(len(self.timer.saves), 1)

    def test_missing_first_week_cannot_be_inferred(self):
        self._reject_unproven_return()

    def test_a_subsequent_capture_cannot_replace_the_first_plan(self):
        self.remember()
        self.anchor()
        self._reject_unproven_return()

    def test_late_return_or_cycle_rejects_every_changed_byte_on_either_connection(self):
        self.anchor()
        request = self._lost_switch(OUT, first_weekly=True)
        pending = self._records()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            for plan in (setup.WEEK, CYCLE):
                for i in range(20):
                    changed = bytearray(plan)
                    changed[i] ^= 1
                    for n in (0, 1):
                        self.timer.connections.clear()
                        with self.subTest(plan=plan[1], byte=i, link=n), \
                                patch.object(self.timer, 'read', lambda k: bytes(changed) if k == n else plan):
                            with self.assertRaisesRegex(Halt, 'record-mismatch'):
                                self.invoke(request)
                            self.assertEqual(len(self.timer.connections), n + 1)
                            self.assertTrue(all(c.fileno() == -1 for c in self.timer.connections))
                            self.assertEqual(self._records(), pending)
            for pair in ((setup.WEEK, WEEK), (CYCLE, setup.WEEK), (WEEK, CYCLE)):
                self.timer.connections.clear()
                with patch.object(self.timer, 'read', lambda k: pair[k]), \
                        self.assertRaisesRegex(Halt, 'record-mismatch'):
                    self.invoke(request)
                self.assertEqual(self._records(), pending)
        self.assertEqual(len(self.timer.saves), 1)

    def test_return_rejects_changed_base_between_connections(self):
        self.anchor()
        request = self._lost_switch(BACK, first_weekly=True)
        pending = self._records()
        base = self.root/'weekly'
        def alter(index):
            if index == 1:
                base.write_bytes(base.read_bytes())
            return setup.WEEK
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)), \
                patch.object(self.timer, 'read', alter), self.assertRaises(Halt):
            self.invoke(request)
        self.assertEqual(self._records(), pending)
        self.assertEqual(len(self.timer.saves), 1)
        self.assertTrue(all(c.fileno() == -1 for c in self.timer.connections))

    def test_later_cyclic_cannot_establish_a_proposed_first_day(self):
        self._late_cyclic(OUT)

    def test_later_cyclic_cannot_establish_an_original_first_day(self):
        self._late_cyclic(BACK)

    def test_later_weekly_rejects_every_changed_byte_on_either_connection(self):
        request = self._lost_switch(BACK)
        pending = self._records()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            for i in range(20):
                bad = bytearray(WEEK)
                bad[i] ^= 1
                for n in (0, 1):
                    self.timer.connections.clear()
                    with self.subTest(byte=i, connection=n), \
                            patch.object(self.timer, 'read', lambda index: bytes(bad) if index == n else WEEK):
                        with self.assertRaisesRegex(Halt, 'record-mismatch'):
                            self.invoke(request)
                        self.assertEqual(len(self.timer.connections), n + 1)
                        self.assertTrue(all(c.fileno() == -1 for c in self.timer.connections))
                        self.assertEqual(self._records(), pending)
        self.assertEqual(len(self.timer.saves), 1)

    def test_later_weekly_rejects_lost_access_wrong_direction_and_changed_receipt_date(self):
        request = self._lost_switch(BACK)
        pending = self._records()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            for wrong in (dict(request, current=0, proposed=1), dict(request, date=QUERY['date']),
                          dict(request, field='one_minute_mode'), dict(request, nextDay=True)):
                with self.assertRaises(Halt):
                    self.invoke(wrong)
            self.timer.write(dict(setup.BLOCK, enableControl=True))
            self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
            with self.assertRaises(Halt):
                self.invoke(request)
            self.assertEqual(self._records(), pending)
            self.timer.write(setup.BLOCK)
            self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
            # Keep valid file checksums but substitute another creation date.
            header, line = pending[1].splitlines(keepends=True)
            row = json.loads(line)
            row['created'] -= 86400
            history = header + _encode(row)
            (self.root/'receipt/history').write_bytes(history)
            (self.root/'receipt/checksums').write_bytes(
                pending[2].splitlines(keepends=True)[0] + sha256(history).hexdigest().encode('ascii') + b'\n')
            changed = self._records()
            with self.assertRaisesRegex(Halt, 'binding'):
                self.invoke(request)
            self.assertEqual(self._records(), changed)
        self.assertFalse(self.timer.connections)
        self.assertEqual(len(self.timer.saves), 1)

    def test_later_weekly_needs_idle_and_one_uninterrupted_verification_date(self):
        request = self._lost_switch(BACK)
        pending = self._records()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)) as day:
            for status in (setup.MANUAL, setup.IDLE[:6] + b'\x01'):
                self.timer.status = status
                with self.assertRaisesRegex(Halt, 'not-idle'):
                    self.invoke(request)
                self.assertEqual(self._records(), pending)
            self.timer.status = setup.IDLE
            self.timer.connections.clear()
            def cross(index):
                if index == 1:
                    day.return_value = date(2037, 6, 4)
                return WEEK
            with patch.object(self.timer, 'read', cross), self.assertRaisesRegex(Halt, 'session'):
                self.invoke(request)
        self.assertEqual(len(self.timer.connections), 2)
        self.assertEqual(self._records(), pending)
        self.assertEqual(len(self.timer.saves), 1)

    def test_manual_permission_never_opens_a_session_or_clears_pending(self):
        self.remember()
        self.timer.drop = True
        self.assertEqual(self.change(OUT), 'uncertain')
        self.timer.write(dict(setup.BLOCK, enableControl=True))
        self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
        self.timer.connections.clear()
        self.timer.pause(520)
        self.assertEqual(self.invoke(dict(QUERY, action='view_catalog')), 'pending')
        for item in (OUT, BACK, QUERY, dict(OUT, action='recover', firstWeekly=False)):
            with self.assertRaises(Halt):
                self.invoke(item)
        self.assertFalse(self.timer.connections)
        self.assertEqual(len(self.timer.saves), 1)

    def test_every_current_byte_is_compared_and_unchanged_on_mismatch(self):
        self.remember()
        for request, current in zip((OUT, BACK), PLANS):
            for index in range(20):
                with self.subTest(before=request['current'], byte=index):
                    bad = bytearray(current)
                    bad[index] ^= 1
                    self.timer.program = bytes(bad)
                    self.assertEqual(self.change(request), 'blocked')
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')

    def test_corrupt_or_missing_short_anchor_cannot_fall_back_to_the_long_week(self):
        self.anchor()
        self.remember()
        path = self.root/'weekly-1'
        data = path.read_bytes()
        path.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
        with patch.object(program_socket, 'serve') as listener:
            for bad in (OUT, BACK, QUERY):
                with self.assertRaises(Halt):
                    self.invoke(bad)
            path.unlink()
            for bad in (OUT, BACK):
                with self.assertRaises(Halt):
                    self.invoke(bad)
            listener.assert_not_called()
        self.assertFalse(self.timer.saves or self.timer.connections)

    def test_seal_replacement_after_review_revokes_the_save(self):
        self.remember()
        path = self.root/'weekly-1'
        def replace(client, *args, ready, **kwargs):
            ready()
            choice = client.choice
            state, key, _ = client.inspect(choice)
            self.assertEqual(state, 'matched')
            seal = path.read_bytes()
            path.unlink()
            path.write_bytes(seal)
            path.chmod(0o600)
            return client.commit(key, choice)
        with patch.object(program_socket, 'serve', replace), self.assertRaises(Halt):
            self.invoke(OUT)
        self.assertFalse(self.timer.saves)
        self.assertEqual(len(self.timer.connections), 1)
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')

    def test_invalid_approval_or_late_review_cannot_send(self):
        self.remember()
        for attack in ('challenge', 'direction', 'field', 'expiry', 'date'):
            def intervene(client, *args, ready, **kwargs):
                ready()
                state, key, _ = client.inspect(client.choice)
                self.assertEqual(state, 'matched')
                choice = client.choice
                if attack == 'challenge':
                    key = ('a' if key[0] != 'a' else 'b') + key[1:]
                if attack == 'direction':
                    choice = Selection('short_cycle', 1, 0)
                if attack == 'field':
                    choice = Selection('one_minute_mode', 0, 1)
                if attack == 'expiry':
                    self.timer.pause(75)
                if attack == 'date':
                    with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
                        return client.commit(key, choice)
                return client.commit(key, choice)
            with self.subTest(attack=attack), patch.object(program_socket, 'serve', intervene), self.assertRaises(Halt):
                self.invoke(OUT)
        self.assertFalse(self.timer.saves)
        self.assertEqual(len(self.timer.connections), 5)
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:-:-')

    def test_late_conflict_preserves_original_and_final_disagreement_preserves_intent(self):
        self.remember()
        reads = []
        def conflict(index):
            reads.append(index)
            if index == 1 and reads.count(index) == 5:
                return setup.SHORT
            return self.timer.program
        with patch.object(self.timer, 'read', conflict):
            self.assertEqual(self.change(OUT), 'unsent')
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:sc-0:sc-1')
        recovery = dict(OUT, action='recover', firstWeekly=False)
        self.timer.pause(520)
        self.assertEqual(self.invoke(recovery), 'original')
        self.timer.connections.clear()
        with patch.object(self.timer, 'read', lambda i: WEEK if i == 3 else self.timer.program):
            self.assertEqual(self.change(OUT), 'uncertain')
        self.assertEqual(len(self.timer.connections), 4)
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:sc-0:sc-1')
        self.timer.pause(520)
        self.timer.connections.clear()
        with patch.object(self.timer, 'read', lambda i: WEEK if i == 1 else self.timer.program):
            with self.assertRaises(Halt):
                self.invoke(recovery)
        self.assertEqual(self.invoke(QUERY), 'catalog2:11:2048:sc-0:sc-1')
        self.assertEqual(self.invoke(recovery), 'proposed')
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + CYCLE])


if __name__ == '__main__':
    unittest.main()
