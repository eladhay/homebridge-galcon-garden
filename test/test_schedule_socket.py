"""One simulated dashboard visit, plus Unix listener checks on empty local directories."""
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import select
import socket
import struct
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_schedule_dashboard as ui
import program_socket as adapter


class SocketVisit(unittest.TestCase):
    def setUp(self):
        self.panel = ui.Dashboard()
        self.addCleanup(self.panel.doCleanups)
        self.panel.setUp()
        self.panel.enroll()
        self.timer = self.panel.timer
        self.fields = {key: ui.OPEN[key] for key in ('field', 'current', 'proposed')}

    def visit(self, *, review=ui.wire, approval=ui.wire, queued=False, lose_offer=False,
              lose_final=False, fail_cleanup=False):
        # Only the accept and credential syscalls are simulated. The session
        # still passes through the real one-shot guard, parser and review.
        stream = Mock()
        stream.getsockopt.return_value = struct.pack('=iII', os.getppid(), os.geteuid(), os.getegid())

        @contextmanager
        def listener(directory):
            self.assertEqual(directory, self.timer.config.parent)
            server = Mock()
            server.accept.return_value = (nullcontext(stream), None)
            yield server, lambda: None
            if fail_cleanup:
                raise OSError('fixture')

        def receive(_):
            if stream.recv.call_count == 1:
                binding = adapter._context(self.panel.child.client)
                return review(dict(binding, action='review', **self.fields))
            offer = json.loads(stream.sendall.call_args_list[0].args[0])
            return approval(dict(action='save', challenge=offer['challenge'], **self.fields))

        stream.recv.side_effect = receive
        if lose_offer:
            stream.sendall.side_effect = BrokenPipeError()
        if lose_final:
            stream.sendall.side_effect = [None, BrokenPipeError()]
        with patch.object(adapter, '_listener', listener), \
                patch.object(socket, 'SO_PEERCRED', 17, create=True), \
                patch.object(select, 'select', return_value=([stream] if queued else [], [], [])):
            result = self.panel.invoke(ui.OPEN)
        client = self.panel.child.client
        self.assertIsNone(client.offer)
        self.assertNotIn(client.result, ('ready', 'matched'))
        return result, stream

    def test_exact_review_and_approval_then_only_one_dispatch(self):
        result, stream = self.visit()
        self.assertEqual(result, 'stored')
        self.assertEqual(stream.recv.call_count, 2)
        self.assertEqual(stream.sendall.call_count, 2)
        self.assertEqual(stream.sendall.call_args.args[0], ui.wire({'state': 'stored'}))
        self.assertEqual(len(self.timer.connections), 4)
        self.assertEqual(len(self.timer.saves), 1)
        self.assertEqual(self.timer.program, ui.setup.SHORT)

    def test_wire_binding_and_selected_direction_before_inspection(self):
        for bad in (lambda request: ui.wire(dict(request, installation='changed')),
                    lambda request: ui.wire(dict(request, addressType='public')),
                    lambda request: ui.wire(dict(request, nextDay=0)),
                    lambda request: ui.wire(dict(request, proposed=14.0)),
                    lambda request: ui.wire(dict(request, current=14, proposed=15)),
                    lambda request: ui.wire(dict(request, extra=True)),
                    lambda request: b'{"action":"review",' + ui.wire(request)[1:],
                    lambda request: ui.wire(request) * 2,
                    lambda request: b' ' + ui.wire(request)):
            self.assertEqual(self.visit(review=bad)[0], 'blocked')
        self.assertEqual(self.visit(queued=True)[0], 'blocked')
        self.assertFalse(self.timer.connections or self.timer.saves)

    def test_invalid_approval_disconnect_or_expiry_consumes_the_offer(self):
        def expired(request):
            self.timer.pause(70)
            return ui.wire(request)

        for bad in (lambda request: b'',
                    lambda request: ui.wire(dict(request, challenge='changed')),
                    lambda request: ui.wire(dict(request, action='review')),
                    lambda request: ui.wire(dict(request, current=15.0)),
                    lambda request: ui.wire(dict(request, proposed=15)),
                    lambda request: ui.wire(request) * 2,
                    expired):
            self.timer.connections.clear()
            result, stream = self.visit(approval=bad)
            self.assertEqual(result, 'blocked')
            self.assertEqual(stream.recv.call_count, 2)
            self.assertEqual(len(self.timer.connections), 1)
            self.assertFalse(self.timer.saves)
        result, stream = self.visit(lose_offer=True)
        self.assertEqual(result, 'blocked')
        self.assertEqual(stream.sendall.call_count, 1)
        self.assertFalse(self.timer.saves)
        with self.timer.book.locked() as journal:
            self.assertTrue(journal.unused())

    def denied(self, expected, **kwargs):
        self.timer.connections.clear()
        result, stream = self.visit(**kwargs)
        self.assertEqual(result, 'blocked')
        stream.sendall.assert_called_once_with(ui.wire({'state': expected}))
        self.assertEqual(stream.recv.call_count, 1)
        self.assertFalse(self.timer.saves)
        self.assertIsNone(self.panel.child.client.offer)
        self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
        with self.timer.book.locked() as journal:
            self.assertTrue(journal.unused())

    def test_nonidle_and_unknown_status_do_not_unlock_review(self):
        for status in (ui.setup.MANUAL, ui.setup.IDLE[:-1] + bytes([1]), bytes(2)):
            self.timer.status = status
            self.denied('review-idle')

    def test_changed_program_and_truncated_packet_are_distinct(self):
        self.timer.program = ui.setup.SHORT
        self.denied('review-mismatch')
        self.timer.program = ui.setup.WEEK[:-1]
        self.denied('blocked')

    def test_worker_and_exhausted_opener_return_only_sanitized_states(self):
        weekly = ui.setup.weekly
        with patch.object(weekly, 'check_reader', side_effect=weekly.ReaderBusy('fixture')):
            self.denied('review-busy')
        with patch.object(weekly, 'connect_once', side_effect=ui.setup.transport.ConnectLost('fixture')):
            self.denied('review-link')
        self.assertEqual(len(self.timer.connections), 2)
        self.assertFalse(any(link.sent for link in self.timer.connections))

    def test_opening_deadline_is_specific_but_clock_drift_is_not_a_link_error(self):
        def late(link, peer, *, guard):
            guard()
            self.timer.pause(13.1)
            guard()
        def drift(link, peer, *, guard):
            guard()
            self.timer.shift += 2
            guard()
        with patch.object(ui.setup.weekly, 'connect_once', late):
            self.denied('review-link')
        with patch.object(ui.setup.weekly, 'connect_once', drift):
            self.denied('blocked')
        self.assertFalse(any(link.sent for link in self.timer.connections))

    def test_unknown_failures_and_forged_reasons_stay_generic(self):
        for error in (OSError('review-idle'), ui.Halt('review-link'), ui.Halt('not-idle', 'extra'),
                      ui.Halt('binding'), ValueError('record-mismatch')):
            with patch.object(ui.setup.LocalSession, 'inspect', side_effect=error):
                self.denied('blocked')

    def test_partial_refusal_never_appends_a_second_line(self):
        self.timer.status = ui.setup.MANUAL
        self.denied('review-idle', lose_offer=True)

    def test_denial_after_approval_is_uncertain(self):
        for error in (ui.Halt('not-idle'), ui.setup.weekly.ReaderBusy(), ui.setup.weekly.StoredConnectionLost()):
            with patch.object(ui.setup.LocalSession, 'commit', side_effect=error):
                result, stream = self.visit()
                self.assertEqual(result, 'uncertain')
                self.assertEqual(stream.recv.call_count, 2)
                self.assertEqual(stream.sendall.call_args.args[0], ui.wire({'state': 'uncertain'}))
        self.assertFalse(self.timer.saves)

    def test_post_approval_save_link_only_on_exact_unopened_save_socket(self):
        for kind in (ui.setup.transport.ConnectLost, ui.setup.transport.PendingConnectLost):
            self.timer.connections.clear()
            def lose(link, peer, *, guard):
                guard()
                raise kind('never echo this')
            with patch.object(ui.setup.transport, 'connect_once', lose):
                result, stream = self.visit()
            self.assertEqual(result, 'save-link')
            self.assertEqual(stream.recv.call_count, 2)
            self.assertEqual(stream.sendall.call_count, 2)
            self.assertEqual(stream.sendall.call_args.args[0], ui.wire({'state': 'save-link'}))
            self.assertEqual(len(self.timer.connections), 3)
            self.assertFalse(any(link.sent for link in self.timer.connections[1:]) or self.timer.saves)
            self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
            with self.timer.book.locked() as journal:
                self.assertTrue(journal.unused())

    def test_single_approved_save_can_finish_after_a_closed_initial_opening(self):
        def lose_first(link, peer, *, guard):
            guard()
            if link.index == 1:
                self.timer.pause(6.0)
                raise ui.setup.transport.ConnectLost()
        with patch.object(ui.setup.transport, 'connect_once', lose_first):
            result, stream = self.visit()
        self.assertEqual(result, 'stored')
        self.assertEqual(stream.recv.call_count, 2)
        self.assertEqual(stream.sendall.call_count, 2)
        self.assertEqual(stream.sendall.call_args.args[0], ui.wire({'state': 'stored'}))
        self.assertEqual(len(self.timer.connections), 5)
        self.assertFalse(self.timer.connections[1].sent)
        self.assertEqual(self.timer.saves, [b'\x12\r\0' + ui.setup.SHORT])
        self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))
        with self.timer.book.locked() as journal:
            self.assertIsNone(journal.pending())

    def test_save_link_never_accepted_preapproval_forged_or_on_incomplete_delivery(self):
        self.denied('blocked', review=lambda row: ui.wire(dict(row, action='save-link')))
        with patch.object(ui.setup.LocalSession, 'commit', return_value='save-link'):
            result, stream = self.visit()
            self.assertEqual(result, 'uncertain')
            self.assertEqual(stream.sendall.call_args.args[0], ui.wire({'state': 'uncertain'}))
        def lose(link, peer, *, guard):
            guard()
            raise ui.setup.transport.ConnectLost()
        for fault in ('lose_final', 'fail_cleanup'):
            self.timer.connections.clear()
            with patch.object(ui.setup.transport, 'connect_once', lose):
                result, stream = self.visit(**{fault: True})
            self.assertEqual(result, 'uncertain')
            self.assertEqual(stream.sendall.call_count, 2)
            self.assertEqual(len(self.timer.connections), 3)
            self.assertFalse(any(link.sent for link in self.timer.connections[1:]) or self.timer.saves)
            self.assertTrue(all(link.fileno() == -1 for link in self.timer.connections))


class LocalListener(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir='/tmp')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.folder = self.root / adapter.FOLDER
        self.path = self.folder / adapter.NAME

    def assert_blocked(self):
        with self.assertRaises((ValueError, OSError)), adapter._listener(self.root):
            self.fail('Unsafe listener path accepted')

    def test_existing_entry_unsafe_mode_and_link_remain_untouched(self):
        self.folder.mkdir(mode=0o700)
        self.path.write_bytes(b'keep')
        self.assert_blocked()
        self.assertEqual(self.path.read_bytes(), b'keep')
        self.path.rename(self.folder / 'original')
        self.folder.chmod(0o755)
        self.assert_blocked()
        self.folder.chmod(0o700)
        other = self.root / 'other'
        self.folder.rename(other)
        self.folder.symlink_to(other, target_is_directory=True)
        self.assert_blocked()
        self.assertTrue(self.folder.is_symlink())
        self.assertFalse(self.path.exists())

    def test_unsupported_nofollow_chmod_never_changes_a_replacement(self):
        other = self.root / 'other'
        other.touch(mode=0o400)
        original = other.stat()

        def replace(path, mode, *, follow_symlinks):
            self.assertIs(follow_symlinks, False)
            self.path.unlink()
            self.path.symlink_to(other)
            raise NotImplementedError()

        with patch.object(adapter.os, 'chmod', side_effect=replace):
            self.assert_blocked()
        self.assertTrue(self.path.is_symlink())
        self.assertEqual(original.st_mode, other.stat().st_mode)

    def test_no_renewal_on_partial_line(self):
        stream = Mock()
        stream.recv.side_effect = [b'{', b'}\n']
        with patch.object(time, 'monotonic', side_effect=[1, 2, 2, 3]):
            with self.assertRaises(ValueError):
                adapter._receive(stream, 3)
        self.assertEqual([call.args[0] for call in stream.settimeout.call_args_list], [2, 1])


if __name__ == '__main__':
    unittest.main()
