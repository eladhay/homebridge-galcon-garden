"""Synthetic timer checks for composing two single-field edits in either order."""
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_schedule_minutes as fixture
from test_schedule_minutes import QUERY, TemplateFixture, dashboard, day_edit, frame, setup
from program_change import Selection, record
from program_enrollment import revision
import program_host
import program_socket
from weekly_change import DaysProof, Halt, MinuteProof, PlanProof, scope
from weekly_journal import CHOICES, JournalError, _encode, _replay


def plan(delayed, before, after):
    return day_edit('cycle_plan' if delayed else 'weekly_plan', delayed, before, after)


def program(delayed, encoded):
    repeat, minutes = divmod(encoded, 100)
    return frame(delayed, minutes, repeat)


def receipt(field, before, after):
    return dict(attempt='a'*48, binding='b'*64, created=1800000000,
                field=field, before=before, after=after)


class PlanValues(unittest.TestCase):
    def test_independent_repeat_and_duration_bounds(self):
        for field, repeats in [('weekly_plan', range(1, 128)), ('cycle_plan', (3, 4, 6))]:
            valid = {100 * r + m for r in repeats for m in range(1, 60)}
            self.assertEqual(CHOICES[field], valid)
            # Cover every valid endpoint in both directions, including 1 and
            # 59 minutes and the boundary between the old and new routes.
            base = 127 if field == 'weekly_plan' else 3
            for value in valid:
                repeat, minutes = divmod(value, 100)
                if repeat == base and minutes in (1, 15):
                    continue  # Both edits here use the existing routes.
                other = (repeat*100 + (1 if minutes != 1 else 59)
                         if repeat != base else 400 + minutes)
                for a, b in ((value, other), (other, value)):
                    self.assertEqual(Selection(field, a, b)[1:], (a, b))
                    row = receipt(field, a, b)
                    self.assertEqual(json.loads(_encode(row)), row)

    def test_only_one_component_and_one_canonical_field_even_during_replay(self):
        for delayed in (False, True):
            field = 'cycle_plan' if delayed else 'weekly_plan'
            base = 3 if delayed else 127
            invalid = [(417, 417), (417, 618), (401, 601), (415, 615),
                       (base*100+1, base*100+59), (base*100+15, base*100+2)]
            bad = [True, False, None, [], {}, '418', 418.0, 0, -1, 17, 400, 460, 499, 12817]
            if delayed:
                bad.extend((117, 217, 517, 717, 12717))
            invalid.extend((417, value) for value in bad)
            for before, after in invalid:
                for a, b in ((before, after), (after, before)):
                    with self.subTest(field=field, before=a, after=b):
                        with self.assertRaises(Halt):
                            dashboard.directed_pair(plan(delayed, a, b))
                        row = receipt(field, a, b)
                        with self.assertRaises(JournalError):
                            _encode(row)
                        # Valid cumulative checksums must not rescue a row
                        # that could never have been selected.
                        header = b'weekly-1\n'
                        history = header + (json.dumps(row, sort_keys=True,
                                            separators=(',', ':')) + '\n').encode('ascii')
                        sums = b''.join(sha256(data).hexdigest().encode('ascii') + b'\n'
                                        for data in (header, history))
                        with self.assertRaises(JournalError):
                            _replay(history, sums)
            with self.assertRaises(Halt):
                record(17, field, 417)
            for wrong in (None, 0, 1, 'true', not delayed):
                with self.assertRaises(Halt):
                    dashboard.directed_pair(dict(plan(delayed, 417, 418), nextDay=wrong))


class PlanEdits(TemplateFixture):
    def references(self):
        self.anchor()
        self.anchor('tomorrow-3', setup.CYCLE)

    def test_full_records_labels_and_scopes_bind_both_components_and_direction(self):
        self.references()
        attempt = 'c' * 48
        day = date(2037, 6, 2)
        seen = set()
        with self.timer.book.inventory():
            for delayed, prefix in ((False, 'wp'), (True, 'cp')):
                host = SimpleNamespace(peer=setup.PEER, device_check=True, day_switch=False,
                                       next_day=delayed)
                for a, b in ((417, 617), (617, 417), (417, 459), (459, 417), (418, 618)):
                    change = dashboard.directed_pair(plan(delayed, a, b))
                    labels = (f'{prefix}-{a}', f'{prefix}-{b}')
                    self.assertEqual(change.labels, labels)
                    self.assertEqual(change.anchor, 'tomorrow-3' if delayed else 'weekly')
                    layout, proof = change.proof(self.timer.book, day)
                    self.assertEqual(layout, (13, 16, 19, 33))
                    self.assertIs(type(proof), PlanProof)
                    self.assertEqual(proof.frames, (program(delayed, a), program(delayed, b)))
                    self.assertTrue(proof.context.endswith('\0'.join(labels).encode('ascii')))
                    _, tomorrow = change.proof(self.timer.book, date(2037, 6, 3))
                    for bound in (proof, tomorrow, DaysProof(*proof), MinuteProof(*proof), proof.frames):
                        digest = scope(host, bound, attempt)
                        self.assertNotIn(digest, seen)
                        seen.add(digest)
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_composition_in_either_order_using_only_one_reference_per_mode(self):
        for delayed in (False, True):
            name, raw, base, prefix = (('tomorrow-3', setup.CYCLE, 3, 'cycle') if delayed else
                                       ('weekly', setup.WEEK, 127, 'weekly'))
            self.anchor(name, raw)
            captures = {p.name: p.read_bytes() for p in self.root.iterdir() if p.is_file()}
            cases = (
                # Repeat first, duration second, another repeat, then back.
                ('days', base, 4, 415), ('plan', 415, 459, 459), ('plan', 459, 659, 659),
                ('plan', 659, 601, 601), ('days_1', 6, base, base*100+1),
                ('minutes', 1, 15, base*100+15),
                # Duration first, repeat second, then restore.
                ('minutes', 15, 2, base*100+2), ('plan', base*100+2, 602, 602),
                ('plan', 602, 615, 615), ('days', 6, base, base*100+15),
            )
            for suffix, current, proposed, result in cases:
                with self.subTest(mode=prefix, edit=suffix, before=current, after=proposed):
                    before = self.timer.program
                    self.timer.connections.clear()
                    self.timer.saves.clear()
                    item = day_edit(prefix+'_'+suffix, delayed, current, proposed)
                    self.assertEqual(self.change(item), 'stored')
                    expected = program(delayed, result)
                    self.assertEqual(sum(a != b for a, b in zip(before, expected)), 1)
                    self.assertEqual(self.timer.saves, [b'\x12\r\x00'+expected])
                    self.assertEqual(self.timer.program, expected)
                    self.assertEqual(len(self.timer.connections), 4)
                    self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
                    self.assertTrue(self.invoke(QUERY).endswith(':-:-'))
            self.assertEqual(self.timer.program, raw)
            self.assertEqual({p.name: p.read_bytes() for p in self.root.iterdir() if p.is_file()}, captures)

    def test_wrong_reference_control_and_extra_fields_cannot_open_a_session(self):
        self.anchor('weekly-14', setup.SHORT)
        self.anchor('today-3', setup.TODAY)
        self.anchor('tomorrow-4', setup.FOUR)
        with patch.object(program_socket, 'serve') as listener:
            for delayed in (False, True):
                for action in ('open', 'recover'):
                    with self.assertRaises(Halt):
                        self.invoke(dict(plan(delayed, 417, 617), action=action))
            self.references()
            for delayed in (False, True):
                change = plan(delayed, 417, 617)
                for wrong in ({'field': 'cycle_plan' if not delayed else 'weekly_plan'},
                              {'field': 'cycle_days'}, {'field': 'weekly_minutes'},
                              {'minutes': 17}, {'control': False}, {'raw': []}):
                    with self.assertRaises(Halt):
                        self.invoke({**change, **wrong})
            for flag in (True, 0, 1, None):
                self.timer.write(dict(setup.BLOCK, enableControl=flag))
                self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
                with self.assertRaises(Halt):
                    self.invoke(plan(False, 417, 617))
            listener.assert_not_called()
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_idle_status_and_all_twenty_bytes_required_before_save(self):
        self.references()
        for delayed in (False, True):
            row = plan(delayed, 417, 617)
            before = program(delayed, 417)
            for index in range(20):
                changed = bytearray(before)
                changed[index] ^= 1
                self.timer.program = bytes(changed)
                self.assertEqual(self.change(row), 'blocked')
            self.timer.program = before
            for status in (setup.MANUAL, setup.IDLE[:-1] + b'\x01'):
                with patch.object(self.timer, 'status', status):
                    self.assertEqual(self.change(row), 'blocked')
            self.assertFalse(self.timer.saves)
            self.assertEqual(self.invoke(QUERY), 'catalog:257:-:-')

    def test_changed_last_compare_and_failed_second_confirmation_require_recovery(self):
        self.references()
        for delayed, prefix in ((False, 'wp'), (True, 'cp')):
            row = plan(delayed, 417, 418)
            recover = dict(row, action='recover')
            self.timer.connections.clear()
            self.timer.saves.clear()
            self.timer.program = before = program(delayed, 417)
            calls = []

            def conflict(index):
                calls.append(index)
                if index == 1 and calls.count(index) == 5:
                    return program(delayed, 617)
                return before

            with patch.object(self.timer, 'read', conflict):
                self.assertEqual(self.change(row), 'unsent')
            self.assertFalse(self.timer.saves)
            self.assertEqual(self.invoke(QUERY), f'catalog:257:{prefix}-417:{prefix}-418')
            self.timer.pause(520)
            self.assertEqual(self.invoke(recover), 'original')
            self.timer.connections.clear()
            with patch.object(self.timer, 'read', lambda i: before if i == 3 else self.timer.program):
                self.assertEqual(self.change(row), 'uncertain')
            self.assertEqual(len(self.timer.connections), 4)
            self.timer.pause(520)
            self.assertEqual(self.invoke(recover), 'proposed')
            self.assertEqual(len(self.timer.saves), 1)

    def test_pending_pair_blocks_replay_mixed_proofs_and_cyclic_recovery_after_midnight(self):
        self.references()
        for delayed, prefix in ((False, 'wp'), (True, 'cp')):
            row = plan(delayed, 417, 617)
            self.timer.program = program(delayed, 417)
            self.timer.saves.clear()
            self.timer.drop = True
            self.assertEqual(self.change(row), 'uncertain')
            self.assertEqual(self.invoke(row), 'pending')
            self.assertEqual(self.invoke(fixture.WEEK), 'pending')
            recover = dict(row, action='recover')
            self.assertEqual(self.invoke(recover), 'wait')
            self.timer.pause(520)
            self.timer.connections.clear()
            for other in (plan(delayed, 617, 417), plan(delayed, 418, 618),
                          plan(not delayed, 417, 617), plan(delayed, 417, 418)):
                with self.assertRaises(Halt):
                    self.invoke(dict(other, action='recover'))
            self.timer.write(dict(setup.BLOCK, enableControl=True))
            self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
            self.assertEqual(self.invoke(dict(QUERY, action='view_catalog')), 'pending')
            with self.assertRaises(Halt):
                self.invoke(recover)
            self.timer.write(setup.BLOCK)
            self.f.revision = '/'.join(map(str, revision(self.timer.config.lstat())))
            self.assertFalse(self.timer.connections)
            self.timer.pause(86400)
            tomorrow = date(2037, 6, 3)
            with patch.object(program_host, 'calendar', return_value=tomorrow):
                self.assertEqual(self.invoke(dict(QUERY, date=tomorrow.isoformat())),
                                 f'catalog:257:{prefix}-417:{prefix}-617')
                if delayed:
                    with self.assertRaisesRegex(Halt, 'day'):
                        self.invoke(dict(recover, date=tomorrow.isoformat()))
                    self.assertFalse(self.timer.connections)
                else:
                    self.assertEqual(self.invoke(dict(recover, date=tomorrow.isoformat())), 'proposed')
            self.timer.pause(-86400)
            if delayed:
                self.assertEqual(self.invoke(recover), 'proposed')
            self.assertEqual(len(self.timer.connections), 2)
            self.assertEqual(len(self.timer.saves), 1)
            self.assertEqual(self.invoke(recover), 'clear')
            self.assertEqual(self.invoke(QUERY), 'catalog:257:-:-')


if __name__ == '__main__':
    unittest.main()
