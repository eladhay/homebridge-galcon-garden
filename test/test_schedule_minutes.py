"""Exercise single-reference changes against a synthetic, previously linked timer."""
from datetime import date
import json
import os
from pathlib import Path
import select
import socket
import struct
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_schedule_dashboard as fixture
import test_schedule_setup as setup
import program_dashboard as dashboard
import program_host
import program_socket
from program_change import Selection, permits_choice, record

from program_enrollment import PRESETS, revision
from weekly_change import Halt, MinuteProof, scope
from weekly_journal import JournalError, _encode


WEEK = dict(fixture.OPEN, field='weekly_minutes', proposed=1)
TODAY = dict(WEEK, field='cycle_minutes')
NEXT = dict(TODAY, nextDay=True)
ROUTES = ((WEEK, 'weekly', setup.WEEK, 'wm'),
          (TODAY, 'today-3', setup.TODAY, 'ct'),
          (NEXT, 'tomorrow-3', setup.CYCLE, 'cn'))
QUERY = dict(fixture.LINK, action='catalog')


def minutes(template, value):
    return template[:1] + bytes([value]) + template[2:]


class TemplateFixture(unittest.TestCase):
    def setUp(self):
        self.f = fixture.Dashboard()
        self.addCleanup(self.f.doCleanups)
        self.f.setUp()
        self.timer = self.f.timer
        self.invoke = self.f.invoke
        self.root = self.timer.book.root

    def anchor(self, name='weekly', template=setup.WEEK):
        self.timer.program = template
        self.assertEqual(self.invoke(dict(fixture.BASE, name=name)), 'captured')
        self.timer.connections.clear()

    def review(self, client, directory, address, kind, *, ready, on_closing):
        ready()
        stream = Mock()
        stream.getsockopt.return_value = struct.pack('=iII', os.getppid(), os.geteuid(), os.getegid())
        basis = program_socket._context(client)
        fields = client.choice._asdict()

        def reply(size):
            if stream.recv.call_count == 1:
                return fixture.wire(dict(basis, action='review', **fields))
            supplied = json.loads(stream.sendall.call_args_list[0].args[0])
            self.assertEqual(supplied['state'], 'matched')
            return fixture.wire(dict(action='save', challenge=supplied['challenge'], **fields))

        stream.recv.side_effect = reply
        with patch.object(socket, 'SO_PEERCRED', 17, create=True), \
                patch.object(select, 'select', return_value=([], [], [])):
            result = program_socket._visit(stream, program_socket.Panel(client),
                                           lambda: None, basis, client.check_until)
        if result == 'stored':
            self.assertEqual(stream.recv.call_count, 2)
            self.assertIsNone(client.offer)
            with self.assertRaises(Halt):
                client.commit(client.review.challenge, client.choice)
        return result

    def change(self, selection):
        with patch.object(program_socket, 'serve', self.review):
            return self.invoke(selection)


class Minutes(TemplateFixture):
    def test_weekly_and_both_cycles_only_change_minute_and_never_create_an_enrollment(self):
        for row, name, raw, label in ROUTES:
            self.anchor(name, raw)
            entries = {key: (self.root / key).read_bytes() for key in PRESETS if (self.root/key).exists()}
            for current, proposed in ((15, 1), (1, 59), (59, 14), (14, 15)):
                with self.subTest(kind=label, current=current, proposed=proposed):
                    self.timer.connections.clear()
                    self.timer.saves.clear()
                    self.assertEqual(self.change(dict(row, current=current, proposed=proposed)), 'stored')
                    self.assertEqual(self.timer.saves, [b'\x12\r\0' + minutes(raw, proposed)])
                    self.assertEqual(self.timer.program, minutes(raw, proposed))
                    self.assertEqual(len(self.timer.connections), 4)
                    self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
                    self.assertEqual(set(os.listdir(self.root)), set(entries) | {'receipt'})
                    self.assertEqual({k: (self.root/k).read_bytes() for k in entries}, entries)
                    self.assertTrue(self.invoke(QUERY).endswith(':-:-'))
            self.assertEqual(self.timer.program, raw)

    def test_reject_wrong_values_extra_inputs_and_missing_anchor(self):
        self.anchor('weekly-14', setup.SHORT)
        invalid = [dict(WEEK, **{k: x}) for k in ('current', 'proposed')
                   for x in (None, True, 1.0, '15', 0, -1, 60, 999)]
        invalid.extend((WEEK, TODAY, NEXT, dict(WEEK, nextDay=True), dict(WEEK, nextDay=0),
                        dict(TODAY, nextDay=1), dict(TODAY, proposed=15), dict(WEEK, packet='bad'),
                        dict(fixture.BASE, name='wm-14')))
        with patch.object(program_socket, 'serve') as listener:
            for item in invalid:
                with self.subTest(item=item), self.assertRaises(Halt):
                    self.invoke(item)
            listener.assert_not_called()
        self.assertFalse(self.timer.saves or self.timer.connections)

    def test_lost_reply_blocks_all_edits_and_pending_status_is_independent_of_other_captures(self):
        for item, name, raw, label in ROUTES:
            self.anchor(name, raw)
        for item, name, raw, label in ROUTES:
            self.timer.program = raw
            self.timer.saves.clear()
            self.timer.drop = True
            self.assertEqual(self.change(item), 'uncertain')
            self.assertEqual(self.invoke(QUERY), f'catalog:385:{label}-15:{label}-1')
            self.assertEqual(self.invoke(WEEK), 'pending')
            self.assertEqual(self.invoke(fixture.OPEN), 'pending')
            recovery = dict(item, action='recover')
            self.assertEqual(self.invoke(recovery), 'wait')
            self.timer.pause(520)
            self.timer.connections.clear()
            for wrong in (dict(recovery, nextDay=not item['nextDay']),
                          dict(recovery, current=1, proposed=15), dict(recovery, proposed=14)):
                with self.assertRaises(Halt):
                    self.invoke(wrong)
            self.assertFalse(self.timer.connections)
            self.assertEqual(self.invoke(recovery), 'proposed')
            self.assertEqual(len(self.timer.connections), 2)
            self.assertEqual(len(self.timer.saves), 1)
            self.assertEqual(self.invoke(QUERY), 'catalog:385:-:-')


    def test_no_practice_or_wrong_launcher(self):
        self.anchor()
        for row, _, _, _ in ROUTES:
            change = Selection(row['field'], 15, 1)
            self.assertFalse(permits_choice(SimpleNamespace(practice=True), change))
            with self.assertRaises(Halt):
                record(17, change.field, 1)
        with patch.object(program_socket, '_peer_uid', return_value=-1):
            self.assertEqual(self.change(WEEK), 'blocked')
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_all_twenty_current_bytes_are_required(self):
        self.anchor()
        for index in range(20):
            with self.subTest(index=index):
                raw = bytearray(setup.WEEK)
                raw[index] ^= 1
                self.timer.program = bytes(raw)
                self.assertEqual(self.change(WEEK), 'blocked')
                self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(QUERY), 'catalog:1:-:-')

    def test_last_writer_comparison_and_second_independent_confirmation_cannot_be_skipped(self):
        self.anchor()
        calls = []
        def conflict(index):
            calls.append(index)
            if index == 1 and calls.count(index) == 5:
                return setup.SHORT
            return self.timer.program
        with patch.object(self.timer, 'read', conflict):
            self.assertEqual(self.change(WEEK), 'unsent')
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.invoke(QUERY), 'catalog:1:wm-15:wm-1')
        self.timer.pause(520)
        self.assertEqual(self.invoke(dict(WEEK, action='recover')), 'original')
        self.timer.connections.clear()
        with patch.object(self.timer, 'read', lambda i: setup.WEEK if i == 3 else self.timer.program):
            self.assertEqual(self.change(WEEK), 'uncertain')
        self.assertEqual(len(self.timer.connections), 4)
        self.assertEqual(len(self.timer.saves), 1)
        self.assertEqual(self.invoke(QUERY), 'catalog:1:wm-15:wm-1')
        self.timer.pause(520)
        self.assertEqual(self.invoke(dict(WEEK, action='recover')), 'proposed')
        self.assertEqual(len(self.timer.saves), 1)

    def test_manual_mode_reports_pending_without_offering_recovery(self):
        self.anchor('today-3', setup.TODAY)
        self.timer.drop = True
        self.assertEqual(self.change(TODAY), 'uncertain')
        self.assertEqual(self.invoke(QUERY), 'catalog2:7:128:ct-15:ct-1')
        self.timer.write(dict(setup.BLOCK, enableControl=True))
        self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
        self.timer.pause(520)
        self.timer.connections.clear()
        self.assertEqual(self.invoke(dict(QUERY, action='view_catalog')), 'pending')
        for item in (QUERY, TODAY, dict(TODAY, action='recover')):
            with self.assertRaises(Halt):
                self.invoke(item)
        self.assertFalse(self.timer.connections)
        self.assertEqual(len(self.timer.saves), 1)

    def test_cross_day_receipt_remains_identifiable_but_both_cyclic_directions_fail_closed(self):
        for item, name, raw, label in ROUTES[1:]:
            self.anchor(name, raw)
            for start, end in ((15, 1), (1, 15)):
                self.timer.drop = True
                self.timer.program = minutes(raw, start)
                change = dict(item, current=start, proposed=end)
                self.assertEqual(self.change(change), 'uncertain')
                recovery = dict(change, action='recover')
                self.timer.connections.clear()
                self.timer.pause(86400)
                tomorrow = '2037-06-03'
                with patch.object(program_host, 'calendar', return_value=date.fromisoformat(tomorrow)):
                    self.assertTrue(self.invoke(dict(QUERY, date=tomorrow)).endswith(
                        f':{label}-{start}:{label}-{end}'))
                    with self.assertRaisesRegex(Halt, 'day'):
                        self.invoke(dict(recovery, date=tomorrow))
                    self.assertFalse(self.timer.connections)
                # Restore the synthetic clock to exercise same-day resolution.
                self.timer.pause(520 - 86400)
                self.assertEqual(self.invoke(recovery), 'proposed')
        self.assertEqual(len(self.timer.saves), 4)

    def test_direct_receipts_exclude_legacy_directions_and_other_dates(self):
        self.anchor()
        host = SimpleNamespace(peer=setup.PEER, device_check=True, day_switch=False, next_day=False)
        attempt = 'a' * 48
        today = date(2037, 6, 2)
        with self.timer.book.inventory():
            for n in (1, 14):
                edit = dashboard.directed_pair(dict(WEEK, proposed=n))
                reverse = dashboard.directed_pair(dict(WEEK, current=n, proposed=15))
                _, proof = edit.proof(self.timer.book, today)
                _, other = edit.proof(self.timer.book, date(2037, 6, 3))
                _, back = reverse.proof(self.timer.book, today)
                legacy = tuple(sorted(proof.frames))
                self.assertEqual(len({scope(host, x, attempt) for x in (proof, other, back, legacy)}), 4)

    def test_weekly_recovery_can_recheck_full_bytes_after_midnight(self):
        self.anchor()
        self.timer.drop = True
        self.assertEqual(self.change(WEEK), 'uncertain')
        self.timer.pause(86400)
        self.timer.connections.clear()
        with patch.object(program_host, 'calendar', return_value=date(2037, 6, 3)):
            self.assertEqual(self.invoke(dict(WEEK, action='recover', date='2037-06-03')), 'proposed')
        self.assertEqual(len(self.timer.connections), 2)
        self.assertEqual(len(self.timer.saves), 1)


DAY_EDITS = (
    ('weekly_days', False, 15, 'wd'), ('weekly_days_1', False, 1, 'ws'),
    ('cycle_days', True, 15, 'cd'), ('cycle_days_1', True, 1, 'cs'),
)


def day_edit(field, delayed, before, after):
    return dict(fixture.OPEN, field=field, nextDay=delayed, current=before, proposed=after)


def frame(delayed, duration, value):
    # Independent synthetic layout at the fixture's whole-hour start.
    head = [0, duration, 0 if delayed else value, 255, 0, 255, 0, 255, 0, 17, 0]
    return bytes(head + ([1, value, 0, 17] if delayed else [0]*4) + [0]*5)


class Days(TemplateFixture):
    def references(self):
        self.anchor()
        self.anchor('tomorrow-3', setup.CYCLE)

    def test_every_week_mask_and_cyclic_interval_both_directions(self):
        self.references()
        today = date(2037, 6, 2)
        with self.timer.book.inventory():
            for field, delayed, duration, prefix in DAY_EDITS:
                values = (3, 4, 6) if delayed else range(1, 128)
                host = SimpleNamespace(peer=setup.PEER, device_check=True, day_switch=False, next_day=delayed)
                for current in values:
                    for proposed in values if delayed else (127 if current != 127 else 1,):
                        if current == proposed:
                            continue
                        scopes = set()
                        for a, b in ((current, proposed), (proposed, current)):
                            edit = dashboard.directed_pair(day_edit(field, delayed, a, b))
                            self.assertEqual(edit.labels, (f'{prefix}-{a}', f'{prefix}-{b}'))
                            self.assertEqual(edit.anchor, 'tomorrow-3' if delayed else 'weekly')
                            layout, proof = edit.proof(self.timer.book, today)
                            self.assertEqual(layout, (13, 16, 19, 33))
                            self.assertEqual(proof.frames, (frame(delayed, duration, a), frame(delayed, duration, b)))
                            left, right = proof.frames
                            self.assertEqual([i for i in range(20) if left[i] != right[i]], [12 if delayed else 2])
                            for bound in (proof, proof.frames, MinuteProof(*proof)):
                                scopes.add(scope(host, bound, 'a'*48))
                        self.assertEqual(len(scopes), 6)
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_on_wire_only_requested_byte_changes_with_no_new_capture_or_second_save(self):
        self.references()
        captures = {name: (self.root/name).read_bytes() for name in ('weekly', 'tomorrow-3')}
        for field, delayed, duration, prefix in DAY_EDITS:
            route = (3, 6, 4, 3) if delayed else (127, 1, 98, 127)
            self.timer.program = frame(delayed, duration, route[0])
            for before, after in zip(route, route[1:]):
                with self.subTest(field=field, before=before, after=after):
                    self.timer.saves.clear()
                    self.timer.connections.clear()
                    self.assertEqual(self.change(day_edit(field, delayed, before, after)), 'stored')
                    expected = frame(delayed, duration, after)
                    self.assertEqual(self.timer.saves, [b'\x12\r\0' + expected])
                    self.assertEqual(self.timer.program, expected)
                    self.assertEqual(len(self.timer.connections), 4)
                    self.assertTrue(all(s.fileno() == -1 for s in self.timer.connections))
                    self.assertEqual(self.invoke(QUERY), 'catalog:257:-:-')
                    self.assertEqual(set(os.listdir(self.root)), set(captures) | {'receipt'})
                    self.assertEqual({k: (self.root/k).read_bytes() for k in captures}, captures)

    def test_unavailable_references_wrong_day_or_duration_and_malformed_receipts(self):
        self.anchor('weekly-14', setup.SHORT)
        self.anchor('today-3', setup.TODAY)
        self.anchor('tomorrow-4', setup.FOUR)
        with patch.object(program_socket, 'serve') as listener:
            for field, delayed, duration, prefix in DAY_EDITS:
                row = day_edit(field, delayed, 3, 4)
                invalid = [row, dict(row, nextDay=not delayed), dict(row, nextDay=int(delayed)),
                           dict(row, proposed=3), dict(row, duration=duration), dict(row, raw=''),
                           dict(fixture.BASE, name=f'{prefix}-3')]
                for n in (None, False, True, 0, -1, 128, '3', 3.0, [], {}) + ((1, 2, 5, 7, 12) if delayed else ()):
                    for key, side in (('current', 'before'), ('proposed', 'after')):
                        invalid.append(dict(row, **{key: n}))
                        receipt = dict(field=field, before=3, after=4, created=1,
                                       attempt='b'*48, binding='c'*64)
                        receipt[side] = n
                        with self.assertRaises(JournalError):
                            _encode(receipt)
                for item in invalid:
                    with self.subTest(item=item), self.assertRaises(Halt):
                        self.invoke(item)
                with self.assertRaises(Halt):
                    record(17, field, 3)
            listener.assert_not_called()
        with self.assertRaises(Halt):
            Selection('weekdays', 127, 1)
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_exact_live_shape_on_both_sides_and_late_conflict_preserves_receipt(self):
        self.references()
        for field, delayed, duration, prefix in DAY_EDITS:
            row = day_edit(field, delayed, 3, 4)
            before = frame(delayed, duration, 3)
            for index in (1, 2, 3, 9, 10, 11, 12, 14, 19):
                changed = bytearray(before)
                changed[index] ^= 1
                if index == 1:
                    changed[index] = 15 if duration == 1 else 1
                self.timer.program = bytes(changed)
                self.assertEqual(self.change(row), 'blocked')
                self.assertFalse(self.timer.saves)
            self.timer.program = before
            self.timer.connections.clear()
            calls = []
            def conflict(index):
                calls.append(index)
                if index == 1 and calls.count(index) == 5:
                    return before[:-1] + b'\1'
                return before
            with patch.object(self.timer, 'read', conflict):
                self.assertEqual(self.change(row), 'unsent')
            self.assertFalse(self.timer.saves)
            self.assertEqual(self.invoke(QUERY), f'catalog:257:{prefix}-3:{prefix}-4')
            self.timer.pause(520)
            self.assertEqual(self.invoke(dict(row, action='recover')), 'original')
            self.assertFalse(self.timer.saves)

    def test_uncertain_receipt_requires_exact_scope_and_never_replays(self):
        self.references()
        for field, delayed, duration, prefix in DAY_EDITS:
            row = day_edit(field, delayed, 3, 4)
            self.timer.program = frame(delayed, duration, 3)
            self.timer.saves.clear()
            self.timer.drop = True
            self.assertEqual(self.change(row), 'uncertain')
            self.assertEqual(self.invoke(QUERY), f'catalog:257:{prefix}-3:{prefix}-4')
            self.assertEqual(self.invoke(row), 'pending')
            self.assertEqual(self.invoke(WEEK), 'pending')
            recover = dict(row, action='recover')
            self.assertEqual(self.invoke(recover), 'wait')
            self.timer.pause(520)
            self.timer.connections.clear()
            for other in [dict(recover, current=4, proposed=3), dict(recover, proposed=6),
                          dict(recover, nextDay=not delayed), dict(recover, field='interval', nextDay=True),
                          dict(recover, field='cycle_minutes', nextDay=True),
                          *(dict(recover, field=f, nextDay=d) for f, d, _, _ in DAY_EDITS if f != field)]:
                with self.subTest(field=field, other=other), self.assertRaises(Halt):
                    self.invoke(other)
            self.assertFalse(self.timer.connections)
            # Only status-only access may read recovery details.
            self.timer.write(dict(setup.BLOCK, enableControl=True))
            self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
            self.assertEqual(self.invoke(dict(QUERY, action='view_catalog')), 'pending')
            with self.assertRaises(Halt):
                self.invoke(recover)
            self.timer.write(setup.BLOCK)
            self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
            self.assertFalse(self.timer.connections)
            self.assertEqual(self.invoke(recover), 'proposed')
            self.assertEqual(len(self.timer.connections), 2)
            self.assertEqual(len(self.timer.saves), 1)
            self.assertEqual(self.invoke(QUERY), 'catalog:257:-:-')

    def test_rollover_keeps_delayed_receipts_visible_but_blocks_cyclic_recovery(self):
        self.references()
        for field, delayed, duration, prefix in DAY_EDITS:
            row = day_edit(field, delayed, 6, 3)
            self.timer.program = frame(delayed, duration, 6)
            self.timer.saves.clear()
            self.timer.drop = True
            self.assertEqual(self.change(row), 'uncertain')
            self.timer.pause(86400)
            self.timer.connections.clear()
            tomorrow = '2037-06-03'
            recover = dict(row, action='recover')
            with patch.object(program_host, 'calendar', return_value=date.fromisoformat(tomorrow)):
                self.assertEqual(self.invoke(dict(QUERY, date=tomorrow)), f'catalog:257:{prefix}-6:{prefix}-3')
                if delayed:
                    with self.assertRaisesRegex(Halt, 'day'):
                        self.invoke(dict(recover, date=tomorrow))
                    self.assertFalse(self.timer.connections)
                else:
                    self.assertEqual(self.invoke(dict(recover, date=tomorrow)), 'proposed')
            self.timer.pause(520 - 86400)
            if delayed:
                self.assertEqual(self.invoke(recover), 'proposed')
            self.assertEqual(len(self.timer.connections), 2)
            self.assertEqual(len(self.timer.saves), 1)


if __name__ == '__main__':
    unittest.main()
