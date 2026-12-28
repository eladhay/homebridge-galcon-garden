"""Read-only openings. Use the dashboard fixture, in-memory packets and synthetic clocks."""
from contextlib import ExitStack
import errno
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_schedule_dashboard as ui
import test_schedule_setup as fake
from weekly_change import Halt, Transfer

CONNECT = fake.transport.connect_once


class OpeningFixture(unittest.TestCase):
    def setUp(self):
        panel = self.panel = ui.Dashboard()
        self.addCleanup(panel.doCleanups)
        panel.setUp()
        self.f = panel.timer
        self.links = self.f.connections
        self.opened = []
        self.loss = {}
        self.during = lambda link: None
        stack = ExitStack()
        self.addCleanup(stack.close)
        # Block both import styles even if the helper is rearranged.
        for module in (fake.weekly, fake.transport):
            stack.enter_context(patch.object(module, 'connect_once', self.connect))

    def connect(self, link, peer, *, guard):
        self.assertEqual(peer, fake.PEER)
        self.assertIs(self.links[-1], link)
        self.assertFalse(link.sent)
        self.assertTrue(all(old.fileno() == -1 for old in self.links[:-1]))
        guard()
        self.opened.append(self.f.tick)
        self.during(link)
        if link.index in self.loss:
            raise self.loss[link.index]

    def blocked(self, exception, count):
        with self.assertRaises(exception):
            self.panel.invoke(ui.BASE)
        self.assertEqual(len(self.links), count)
        self.assertTrue(all(link.fileno() == -1 for link in self.links))
        self.assertFalse(self.f.saves or (self.f.book.root/'weekly').exists())


class Remember(OpeningFixture):
    def refused(self, hint, count):
        self.assertEqual(self.panel.invoke(ui.BASE), hint)
        self.assertEqual(len(self.links), count)
        self.assertTrue(all(link.fileno() == -1 for link in self.links))
        self.assertFalse(self.f.saves or (self.f.book.root/'weekly').exists())
        self.assertIsNone(self.panel.child.client)

    def test_no_link_label_for_a_failure_after_discovery_or_an_unknown_subclass(self):
        class Unexpected(fake.weekly.StoredConnectionLost):
            pass
        self.loss = {0: Unexpected('private')}
        self.blocked(Unexpected, 1)
        self.links.clear()
        self.loss = {}
        with patch.object(ui.program_host.Host, 'profile', side_effect=fake.weekly.StoredConnectionLost()):
            self.blocked(Halt, 1)

    def test_reader_conflict_before_any_socket_keeps_the_catalog_empty(self):
        with (self.f.root/'setup/weekly.py').open('rb') as reader:
            fake.weekly.reserve(reader)
            self.refused('capture-busy', 0)

    def test_no_hint_from_a_catalog_error_after_both_reads(self):
        with patch.object(ui.program_host.Catalog, 'retain', side_effect=fake.weekly.ReaderBusy()):
            self.blocked(fake.weekly.ReaderBusy, 2)

    def test_either_fresh_read_can_lose_its_opening_before_the_first_packet(self):
        self.loss = {0: fake.transport.ConnectLost(), 2: fake.transport.PendingConnectLost()}
        self.assertEqual(self.panel.invoke(ui.BASE), 'captured')
        self.assertEqual(len(self.links), 4)
        for index in (0, 2):
            self.assertFalse(self.links[index].sent)
            self.assertAlmostEqual(self.opened[index+1] - self.opened[index], .2)
        for link in self.links[1::2]:
            self.assertEqual(link.writes(), [fake.REQ])
            self.assertEqual(link.sent.count(b'\n\r\0'), 4)
            self.assertEqual(link.sent.count(b'\n\x10\0'), 2)
        self.assertTrue(all(link.fileno() == -1 for link in self.links))
        self.assertFalse(self.f.saves)

    def test_two_lost_openings_stop_the_first_read(self):
        self.loss = {0: fake.transport.ConnectLost(), 1: fake.transport.PendingConnectLost()}
        self.refused('capture-link', 2)
        self.assertFalse(any(link.sent for link in self.links))

    def test_second_read_fails_without_storing_or_repeating_the_first(self):
        self.loss = {1: fake.transport.PendingConnectLost(), 2: fake.transport.ConnectLost()}
        self.refused('capture-relink', 3)
        self.assertEqual([link.writes() for link in self.links], [[fake.REQ], [], []])

    def test_unclassified_os_error_is_not_a_retryable_failure(self):
        self.loss = {0: OSError()}
        self.blocked(OSError, 1)

    def test_two_attempts_share_one_deadline(self):
        self.loss = {0: fake.transport.ConnectLost()}
        self.during = lambda link: self.f.pause(12 if link.index == 0 else 1)
        self.blocked(ValueError, 2)
        self.assertFalse(any(link.sent for link in self.links))

    def test_no_room_for_backoff_does_not_reopen(self):
        self.loss = {0: fake.transport.ConnectLost()}
        self.during = lambda link: self.f.pause(12.92)
        self.refused('capture-link', 1)

    def test_failed_socket_closes_but_reader_lock_is_held_during_backoff(self):
        self.loss = {0: fake.transport.ConnectLost()}
        probes = []

        def paused(seconds):
            self.f.pause(seconds)
            if len(self.links) == 1:
                self.assertEqual(self.links[0].fileno(), -1)
                with (self.f.root/'setup/weekly.py').open('rb') as other:
                    with self.assertRaises(fake.weekly.ReaderBusy):
                        fake.weekly.reserve(other)
                probes.append(seconds)

        with patch.object(fake.time, 'sleep', paused):
            self.assertEqual(self.panel.invoke(ui.BASE), 'captured')
        self.assertEqual(probes, [.1, .1])

    def test_pending_probe_past_budget_cannot_restart_or_discover(self):
        def pending(link, peer, *, guard):
            guard()
            self.f.pause(12.95)
            guard()
        with patch.object(fake.weekly, 'connect_once', pending):
            self.refused('capture-link', 1)
        self.assertFalse(self.links[0].sent)

    def test_failure_from_the_client_guard_cannot_look_like_a_retryable_opening(self):
        def expired(link, peer, *, guard):
            guard()
            with patch.object(self.panel.child, 'connected', side_effect=fake.transport.ConnectLost):
                guard()
        with patch.object(fake.weekly, 'connect_once', expired):
            self.blocked(fake.transport.ConnectLost, 1)
        self.assertFalse(self.links[0].sent)

    def test_lost_socket_must_be_closed_before_a_new_attempt(self):
        self.loss = {0: fake.transport.ConnectLost()}
        with patch.object(fake.Packet, '__exit__', lambda *_: None):
            with self.assertRaises(ValueError):
                self.panel.invoke(ui.BASE)
        self.assertEqual(len(self.links), 1)
        self.assertFalse(self.links[0].sent or self.f.saves or (self.f.book.root/'weekly').exists())

    def test_worker_veto_after_close_preempts_reopen(self):
        self.loss = {0: fake.transport.ConnectLost()}
        with (self.f.root/'transport.py').open('rb') as worker:
            def contender(seconds):
                self.f.pause(seconds)
                fake.weekly.reserve(worker)
            with patch.object(fake.time, 'sleep', contender):
                self.refused('capture-busy', 1)

    def test_cancel_during_backoff(self):
        self.loss = {0: fake.transport.ConnectLost()}
        with patch.object(fake.time, 'sleep', lambda seconds: self.panel.child.cancel()):
            self.blocked(Halt, 1)

    def test_config_replaced_during_backoff(self):
        self.loss = {0: fake.transport.ConnectLost()}
        def replace(seconds):
            other = self.f.config.with_suffix('.new')
            other.write_bytes(self.f.config.read_bytes())
            other.chmod(0o600)
            other.replace(self.f.config)
        with patch.object(fake.time, 'sleep', replace):
            self.blocked(Halt, 1)

    def test_installation_replaced_during_backoff(self):
        self.loss = {0: fake.transport.ConnectLost()}
        def replace(seconds):
            p = self.f.root / 'setup/weekly.py'
            other = p.with_suffix('.new')
            other.write_bytes(p.read_bytes())
            other.replace(p)
        with patch.object(fake.time, 'sleep', replace):
            self.blocked((Halt, fake.weekly.ReaderBusy), 1)

    def test_other_reader_or_worker_module_cannot_open_a_channel(self):
        for module in (fake.weekly, fake.transport):
            with self.subTest(module=module.__name__), patch.object(module, '__file__', str(self.f.config)):
                self.blocked(Halt, 0)

    def test_even_a_typed_connect_error_after_a_packet_never_reopens_that_link(self):
        receive = fake.Packet.recv
        for index in (0, 1):
            for opcode, handle in ((16, None), (10, 13), (18, 33), (10, 16)):
                with self.subTest(index=index, opcode=opcode, handle=handle):
                    self.links.clear()

                    def lost(link, size):
                        packet = link.sent[-1]
                        if link.index == index and packet[0] == opcode and (
                                handle is None or packet[1] == handle):
                            raise fake.transport.ConnectLost()
                        return receive(link, size)

                    with patch.object(fake.Packet, 'recv', lost):
                        self.blocked(fake.transport.ConnectLost, index+1)
                    self.assertTrue(self.links[-1].sent)

    def test_unselected_transfer_and_recovery_never_reopen(self):
        self.loss = {0: fake.transport.ConnectLost()}
        with self.f.book.locked(initialize=True):
            for recovery in (False, True):
                self.links.clear()
                host = self.f.host(self.f.book, recovery=recovery)
                with self.assertRaises(fake.transport.ConnectLost):
                    Transfer(host, fake.time).inspect(None)
                self.assertEqual(len(self.links), 1)
                self.assertFalse(self.links[0].sent)


class ReviewOpening(OpeningFixture):
    def setUp(self):
        super().setUp()
        self.panel.enroll()
        self.opened.clear()
        lock = self.f.book.locked()
        self.journal = lock.__enter__()
        self.addCleanup(lock.__exit__, None, None, None)

    def review(self):
        session = self.f.session(self.journal)
        session.host.dashboard_guard = self.panel.child.guard
        return session

    def denied(self, error, count=1):
        session = self.review()
        with self.assertRaises(error):
            session.inspect(session.choice)
        self.assertIsNone(session.offer)
        self.assertEqual(session.result, 'stopped')
        self.assertEqual(len(self.links), count)
        self.assertTrue(all(link.fileno() == -1 for link in self.links))
        self.assertFalse(self.f.saves)
        self.assertTrue(self.journal.unused())

    def test_direct_minutes_loss_then_one_complete_review_and_explicit_save(self):
        from program_enrollment import DirectEdit
        host = self.f.host(self.f.book)
        host.select_direct(DirectEdit(fake.Selection('weekly_minutes', 15, 2), False))
        session = fake.LocalSession(host, self.journal)
        self.loss = {0: fake.transport.PendingConnectLost()}
        self.during = lambda link: self.f.pause(6.25 if link.index == 0 else .15)
        state, key, _ = session.inspect(session.choice)
        self.assertEqual(state, 'matched')
        self.assertAlmostEqual(self.opened[1] - self.opened[0], 6.45)
        self.assertEqual(len(self.links), 2)
        self.assertFalse(self.links[0].sent)
        self.assertEqual([p for p in self.links[1].sent if p[0] not in (8, 16)],
                         [b'\n\r\0', b'\n\r\0', fake.REQ, b'\n\x10\0', b'\n\r\0', b'\n\r\0', b'\n\x10\0'])
        self.assertEqual(len(session.review.tx.links), 1)
        self.assertTrue(self.journal.unused())
        self.assertFalse(self.f.saves)
        self.assertEqual(session.commit(key, session.choice), 'stored')
        self.assertEqual(len(self.links), 5)
        self.assertTrue(all(link.fileno() == -1 for link in self.links))
        self.assertEqual(len(self.f.saves), 1)
        self.assertIsNone(self.journal.pending())
        with self.assertRaises(Halt):
            session.commit(key, session.choice)
        self.assertEqual(len(self.links), 5)

    def test_second_review_socket_can_use_the_reserve_before_discovery(self):
        from program_enrollment import DirectEdit
        host = self.f.host(self.f.book)
        host.select_direct(DirectEdit(fake.Selection('weekly_minutes', 15, 2), False))
        session = fake.LocalSession(host, self.journal)
        self.loss = {0: fake.transport.ConnectLost()}
        self.during = lambda link: self.f.pause(4.7 if link.index == 0 else 9.5)
        self.assertEqual(session.inspect(session.choice)[0], 'matched')
        self.assertAlmostEqual(self.opened[1] - self.opened[0], 4.9)
        self.assertEqual([link.writes() for link in self.links], [[], [fake.REQ]])
        self.assertTrue(self.journal.unused())
        self.assertFalse(self.f.saves)

    def test_both_review_openings_lost_stop_without_receipt(self):
        self.loss = {0: fake.transport.ConnectLost(), 1: fake.transport.PendingConnectLost()}
        self.denied(fake.weekly.StoredConnectionLost, 2)
        self.assertFalse(any(link.sent for link in self.links))

    def test_one_budget_backoff_and_late_second_socket(self):
        self.loss = {0: fake.transport.ConnectLost()}
        for waits, count in (((12.95,), 1), ((10., 7.9), 2)):
            self.links.clear()
            self.during = lambda link: self.f.pause(waits[link.index])
            self.denied((fake.weekly.StoredConnectionLost, Halt, ValueError), count)
            self.assertFalse(any(link.sent for link in self.links))

    def test_worker_or_lost_client_stops_backoff(self):
        self.loss = {0: fake.transport.ConnectLost()}
        with (self.f.root/'transport.py').open('rb') as worker:
            with patch.object(fake.time, 'sleep', lambda _: fake.weekly.reserve(worker)):
                self.denied(fake.weekly.ReaderBusy)
        self.links.clear()
        with patch.object(fake.time, 'sleep', lambda _: self.panel.child.cancel()):
            self.denied(Halt)

    def test_identity_clock_target_and_journal_veto_before_reopening(self):
        self.loss = {0: fake.transport.ConnectLost()}
        for fault in ('peer', 'clock', 'target', 'pending', 'recovery'):
            with self.subTest(fault=fault), ExitStack() as stack:
                self.links.clear()
                session = self.review()
                def veto(_):
                    if fault == 'pending':
                        stack.enter_context(patch.object(self.journal, 'pending', return_value={}))
                    elif fault == 'clock':
                        self.f.shift += 2
                    else:
                        setattr(session.host, fault, True)
                with patch.object(fake.time, 'sleep', veto), self.assertRaises(Halt):
                    session.inspect(session.choice)
                self.assertEqual(len(self.links), 1)
                self.assertFalse(self.links[0].sent or self.f.saves)
                self.assertTrue(self.journal.unused())

    def test_guard_fault_and_unclassified_socket_failure_are_final(self):
        self.loss = {0: OSError()}
        self.denied(OSError)
        self.links.clear()
        def guard_error(link, peer, *, guard):
            guard()
            with patch.object(self.panel.child, 'connected', side_effect=fake.transport.ConnectLost):
                guard()
        with patch.object(fake.weekly, 'connect_once', guard_error):
            self.denied(fake.transport.ConnectLost)

    def test_no_retry_after_discovery_or_any_request(self):
        receive = fake.Packet.recv
        for opcode, handle in ((16, None), (10, 13), (18, 33), (10, 16)):
            self.links.clear()
            def lost(link, size):
                packet = link.sent[-1]
                if packet[0] == opcode and (handle is None or packet[1] == handle):
                    raise fake.transport.PendingConnectLost()
                return receive(link, size)
            with patch.object(fake.Packet, 'recv', lost):
                self.denied(fake.transport.PendingConnectLost)
            self.assertTrue(self.links[0].sent)

    def test_two_guarded_save_losses_never_reopen_a_third_time_or_create_intent(self):
        for first in (1, 2):
            self.links.clear()
            self.loss = {first: fake.transport.PendingConnectLost(), first+1: fake.transport.ConnectLost()}
            if first == 2:
                self.loss[0] = fake.transport.ConnectLost()
            session = self.review()
            _, key, _ = session.inspect(session.choice)
            self.assertEqual(session.commit(key, session.choice), 'save-link')
            self.assertEqual(len(self.links), first + 2)
            self.assertFalse(any(link.sent for link in self.links[first:]) or self.f.saves)
            self.assertTrue(self.journal.unused())
            self.assertTrue(all(link.fileno() == -1 for link in self.links))
            with self.assertRaises(Halt):
                session.commit(key, session.choice)
            self.assertEqual(len(self.links), first + 2)

    def save_opening(self, connect, *, expected='unsent', after=lambda session: None, sockets=1):
        self.links.clear()
        session = self.review()
        _, key, _ = session.inspect(session.choice)
        after(session)
        with patch.object(fake.transport, 'connect_once', connect):
            self.assertEqual(session.commit(key, session.choice), expected)
        self.assertIsNone(session.offer)
        self.assertIsNone(session.review.challenge)
        self.assertFalse(session.host.sent or self.f.saves)
        self.assertEqual(len(self.links), sockets+1)
        self.assertFalse(any(link.sent for link in self.links[1:]))
        with self.assertRaises(Halt):
            session.commit(key, session.choice)
        self.assertEqual(len(self.links), sockets+1)

    def test_exact_save_opening_types_only_after_connector_guard(self):
        class Other(fake.transport.ConnectLost):
            pass
        for error, expected in ((fake.transport.ConnectLost(), 'save-link'),
                                (fake.transport.PendingConnectLost(), 'save-link'),
                                (Other(), 'unsent'), (OSError('connect-lost'), 'unsent'),
                                (TimeoutError(), 'unsent'), (fake.weekly.StoredConnectionLost(), 'unsent')):
            def fail(link, peer, *, guard):
                guard()
                self.f.pause(4.25)
                raise error
            with self.subTest(name=type(error).__name__):
                self.save_opening(fail, expected=expected, sockets=2 if expected == 'save-link' else 1)
                self.assertTrue(self.journal.unused())
        def no_guard(link, peer, *, guard):
            raise fake.transport.PendingConnectLost()
        self.save_opening(no_guard)

    def test_save_diagnosis_uses_the_real_connector_with_only_synthetic_syscalls(self):
        for code, expected in ((errno.EHOSTUNREACH, 'save-link'), (errno.EINPROGRESS, 'save-link'),
                               (errno.ECONNREFUSED, 'unsent'), (errno.EIO, 'unsent')):
            def connect(link, peer, *, guard):
                with patch('ctypes.CDLL') as lib, patch('ctypes.get_errno', return_value=code), \
                        patch.object(link, 'getsockopt', return_value=errno.EIO, create=True), \
                        patch('select.select', return_value=([], [link], [])), \
                        patch.object(fake.transport, 'r', {}):
                    lib.return_value.bind.return_value = 0
                    lib.return_value.connect.return_value = -1
                    CONNECT(link, peer, guard=guard)
            with self.subTest(code=code):
                self.save_opening(connect, expected=expected, sockets=2 if expected == 'save-link' else 1)
                self.assertTrue(self.journal.unused())

    def test_fresh_save_socket_within_original_budget_one_dispatch_and_two_confirmations(self):
        self.loss = {1: fake.transport.PendingConnectLost()}
        self.during = lambda link: self.f.pause({1: 5.75, 2: 9.8}.get(link.index, 0))
        session = self.review()
        _, key, _ = session.inspect(session.choice)
        tx = session.review.tx
        deadlines = tx.until, session.expires, session.review.cutoff
        waits = []
        def sleep(seconds):
            if len(self.links) == 2:
                self.assertEqual(self.links[-1].fileno(), -1)
                with (self.f.root/'setup/weekly.py').open('rb') as other:
                    with self.assertRaises(fake.weekly.ReaderBusy):
                        fake.weekly.reserve(other)
                waits.append(seconds)
            self.f.pause(seconds)
        with patch.object(fake.time, 'sleep', sleep):
            self.assertEqual(session.commit(key, session.choice), 'stored')
        self.assertEqual(deadlines, (tx.until, session.expires, session.review.cutoff))
        self.assertEqual(waits, [.1, .1])
        self.assertAlmostEqual(self.opened[2] - self.opened[1], 5.95)
        self.assertEqual(len(self.links), 5)
        self.assertEqual(len({id(link) for link in self.links}), 5)
        self.assertTrue(all(link.fileno() == -1 for link in self.links))
        self.assertFalse(self.links[1].sent)
        self.assertEqual(self.f.saves, [b'\x12\r\0' + fake.SHORT])
        self.assertEqual(self.links[2].writes(), [fake.REQ, self.f.saves[0]])
        for link in self.links[3:]:
            self.assertEqual(link.writes(), [fake.REQ])
            self.assertEqual(link.sent.count(b'\n\r\0'), 4)
        self.assertIsNone(self.journal.pending())
        with self.assertRaises(Halt):
            session.commit(key, session.choice)
        self.assertEqual(len(self.links), 5)
        self.assertEqual(len(self.f.saves), 1)

    def test_replacement_never_extends_per_socket_or_overall_deadline(self):
        for first, second, late_loss in ((1, 13, False), (9.6, 8.25, False), (9.6, 8.25, True)):
            def fail(link, peer, *, guard):
                guard()
                self.f.pause(first if link.index == 1 else second)
                if link.index == 1 or late_loss:
                    raise fake.transport.ConnectLost()
            with self.subTest(first=first, second=second, late_loss=late_loss):
                self.save_opening(fail, sockets=2)
                self.assertTrue(self.journal.unused())

    def test_second_opening_other_failure_cannot_reuse_first_typed_diagnosis(self):
        for reason in ('other', 'guard', 'no-guard', 'close'):
            def fail(link, peer, *, guard):
                if link.index == 1:
                    guard()
                    raise fake.transport.ConnectLost()
                if reason != 'no-guard':
                    guard()
                if reason == 'other':
                    raise OSError('connect-lost')
                if reason == 'guard':
                    with patch.object(fake.weekly, 'check_reader', side_effect=fake.transport.ConnectLost):
                        guard()
                raise fake.transport.PendingConnectLost()
            exit_link = fake.Packet.__exit__
            def close(link, *args):
                exit_link(link, *args)
                if reason == 'close' and link.index == 2:
                    raise OSError()
            with self.subTest(reason=reason), patch.object(fake.Packet, '__exit__', close):
                self.save_opening(fail, sockets=2)
            self.assertTrue(self.journal.unused())

    def test_veto_during_save_pause_prevents_any_fresh_opening(self):
        for reason in ('pending', 'identity', 'target', 'guard', 'worker', 'binding', 'expiry',
                       'clock', 'choice', 'cancel', 'files', 'config'):
            with self.subTest(reason=reason), ExitStack() as stack:
                self.links.clear()
                self.loss = {1: fake.transport.ConnectLost()}
                session = self.review()
                self.panel.child.client = session
                _, key, _ = session.inspect(session.choice)
                def stop(seconds):
                    self.f.pause(seconds)
                    if len(self.links) != 2:
                        return
                    if reason == 'pending':
                        stack.enter_context(patch.object(self.journal, 'pending', return_value={}))
                    elif reason == 'guard':
                        stack.enter_context(patch.object(self.panel.child, 'connected', side_effect=Halt('gone')))
                    elif reason == 'worker':
                        worker = stack.enter_context((self.f.root / 'transport.py').open('rb'))
                        fake.weekly.reserve(worker)
                    elif reason == 'cancel':
                        self.panel.child.cancel()
                    elif reason == 'expiry':
                        self.f.tick = session.expires
                    elif reason == 'clock':
                        self.f.shift += 2
                    elif reason == 'binding':
                        session.review.binding = '0'*64
                    elif reason == 'choice':
                        session.terms = None
                    elif reason == 'config':
                        stack.enter_context(patch.object(self.f.book, '_link', return_value=None))
                    elif reason == 'files':
                        source = self.f.root / 'schedule/program_change.py'
                        source.write_bytes(source.read_bytes())
                    else:
                        setattr(session.host, 'peer' if reason == 'identity' else 'target', None)
                with patch.object(fake.time, 'sleep', stop):
                    self.assertEqual(session.commit(key, session.choice), 'unsent')
                self.assertEqual(len(self.links), 2)
                self.assertFalse(self.f.saves or self.links[-1].sent)
                self.assertTrue(self.journal.unused())
                self.f.shift = 0

    def test_replacement_cannot_reuse_the_closed_socket_object(self):
        self.loss = {1: fake.transport.ConnectLost()}
        session = self.review()
        _, key, _ = session.inspect(session.choice)
        def socket(*args):
            if len(self.links) == 1:
                return fake.Packet(self.f)
            self.links[-1].fd = 10
            return self.links[-1]
        with patch.object(fake.socket, 'socket', socket):
            self.assertEqual(session.commit(key, session.choice), 'unsent')
        self.assertEqual(len(self.opened), 2)
        self.assertFalse(self.links[-1].sent or self.f.saves)
        self.assertTrue(self.journal.unused())

    def test_after_replacement_cancellation_before_intent_prevents_dispatch(self):
        self.loss = {1: fake.transport.ConnectLost()}
        session = self.review()
        self.panel.child.client = session
        _, key, _ = session.inspect(session.choice)
        receive = fake.Packet.recv
        def cancel(link, size):
            if link.index == 2:
                self.panel.child.cancel()
            return receive(link, size)
        with patch.object(fake.Packet, 'recv', cancel):
            self.assertEqual(session.commit(key, session.choice), 'interrupted')
        self.assertEqual(len(self.links), 3)
        self.assertFalse(self.f.saves)
        self.assertTrue(self.journal.unused())

    def test_after_replacement_cancellation_after_dispatch_keeps_both_confirmations(self):
        self.loss = {1: fake.transport.ConnectLost()}
        session = self.review()
        self.panel.child.client = session
        _, key, _ = session.inspect(session.choice)
        send = fake.Packet.send
        def cancel(link, data):
            result = send(link, data)
            if data[:3] == b'\x12\r\0':
                self.panel.child.cancel()
            return result
        with patch.object(fake.Packet, 'send', cancel):
            self.assertEqual(session.commit(key, session.choice), 'stored')
        self.assertTrue(session.cancel_opening)
        self.assertEqual(len(self.links), 5)
        self.assertEqual(len(self.f.saves), 1)
        self.assertIsNone(self.journal.pending())

    def test_replacement_readback_loss_leaves_receipt_without_a_third_save_opening(self):
        self.loss = {1: fake.transport.PendingConnectLost(), 4: fake.transport.ConnectLost()}
        session = self.review()
        _, key, _ = session.inspect(session.choice)
        self.assertEqual(session.commit(key, session.choice), 'uncertain')
        self.assertEqual(len(self.links), 5)
        self.assertFalse(self.links[1].sent or self.links[4].sent)
        self.assertTrue(all(link.fileno() == -1 for link in self.links))
        self.assertEqual(len(self.f.saves), 1)
        self.assertIsNotNone(self.journal.pending())
        with self.assertRaises(Halt):
            session.commit(key, session.choice)
        self.assertEqual(len(self.links), 5)

    def test_second_socket_discovery_and_post_dispatch_failures_are_final(self):
        self.loss = {1: fake.transport.ConnectLost()}
        receive = fake.Packet.recv
        for opcode, expected in ((16, 'interrupted'), (18, 'uncertain')):
            self.links.clear()
            session = self.review()
            _, key, _ = session.inspect(session.choice)
            def lose(link, size):
                if link.index == 2 and link.sent[-1][0] == opcode and (
                        opcode == 16 or link.sent[-1][:3] == b'\x12\r\0'):
                    raise fake.transport.ConnectLost()
                return receive(link, size)
            with patch.object(fake.Packet, 'recv', lose):
                self.assertEqual(session.commit(key, session.choice), expected)
            self.assertEqual(len(self.links), 3)
            self.assertFalse(self.links[1].sent)
            self.assertTrue(self.links[2].sent)
            self.assertEqual(len(self.f.saves), int(opcode == 18))
            self.assertEqual(self.journal.pending() is not None, opcode == 18)

    def test_save_guard_failures_cannot_impersonate_a_connection_loss(self):
        for failure in (fake.transport.ConnectLost, fake.transport.PendingConnectLost):
            for stage in ('first', 'later'):
                def fail(link, peer, *, guard):
                    if stage == 'later':
                        guard()
                    with patch.object(fake.weekly, 'check_reader', side_effect=failure):
                        guard()
                with self.subTest(name=failure.__name__, stage=stage):
                    self.save_opening(fail)
        self.assertTrue(self.journal.unused())

    def test_save_opening_does_not_cover_clock_expiry_drift_or_reversal(self):
        for kind in ('late', 'drift', 'backwards', 'approval'):
            def fail(link, peer, *, guard):
                guard()
                if kind == 'drift':
                    self.f.shift += 2
                elif kind == 'backwards':
                    self.f.pause(1)
                    guard()
                    self.f.pause(-.5)
                else:
                    self.f.pause(13 if kind == 'late' else 3)
                raise fake.transport.ConnectLost()
            def after(session):
                if kind == 'approval':
                    self.f.tick = session.expires - 2
            with self.subTest(kind=kind):
                self.save_opening(fail, after=after)
                self.f.shift = 0
        self.assertTrue(self.journal.unused())

    def test_save_opening_requires_closed_distinct_socket_and_clean_exit(self):
        exit_link = fake.Packet.__exit__
        for kind in ('open', 'raise', 'late', 'busy', 'review'):
            with self.subTest(kind=kind), ExitStack() as stack:
                def close(link, *args):
                    if link.index != 1:
                        return exit_link(link, *args)
                    if kind == 'open':
                        return
                    exit_link(link, *args)
                    if kind == 'raise':
                        raise fake.transport.ConnectLost()
                    if kind == 'late':
                        self.f.pause(13)
                    if kind == 'busy':
                        stack.enter_context(patch.object(fake.weekly, 'check_reader',
                                                         side_effect=fake.weekly.ReaderBusy()))
                    if kind == 'review':
                        self.links[0].fd = 10
                def fail(link, peer, *, guard):
                    guard()
                    raise fake.transport.PendingConnectLost()
                stack.enter_context(patch.object(fake.Packet, '__exit__', close))
                self.save_opening(fail)
        self.assertTrue(self.journal.unused())

    def test_save_opening_pending_journal_or_lost_client_stays_generic(self):
        for kind in ('pending', 'client', 'identity', 'reader', 'transport', 'target'):
            with self.subTest(kind=kind), ExitStack() as stack:
                def after(session):
                    if kind == 'target':
                        def clear_target(_):
                            session.host.target = None
                        stack.enter_context(patch.object(self, 'during', clear_target))
                def fail(link, peer, *, guard):
                    guard()
                    self.during(link)
                    if kind == 'pending':
                        stack.enter_context(patch.object(self.journal, 'pending', return_value={}))
                    if kind == 'client':
                        stack.enter_context(patch.object(self.panel.child, 'connected', side_effect=Halt('client')))
                    if kind == 'identity':
                        stack.enter_context(patch.object(self.f.book, 'peer', bytes(7)))
                    if kind in ('reader', 'transport'):
                        module = fake.weekly if kind == 'reader' else fake.transport
                        stack.enter_context(patch.object(module, '__file__', str(self.f.config)))
                    raise fake.transport.ConnectLost()
                self.save_opening(fail, after=after)
        self.assertTrue(self.journal.unused())

    def test_save_link_cannot_report_after_discovery_or_a_write(self):
        receive = fake.Packet.recv
        for opcode, expected in ((16, 'interrupted'), (18, 'uncertain')):
            self.links.clear()
            session = self.review()
            _, key, _ = session.inspect(session.choice)
            def lost(link, size):
                if link.index == 1 and link.sent[-1][0] == opcode and (
                        opcode == 16 or link.sent[-1][:3] == b'\x12\r\0'):
                    raise fake.transport.PendingConnectLost()
                return receive(link, size)
            with patch.object(fake.Packet, 'recv', lost):
                self.assertEqual(session.commit(key, session.choice), expected)
            self.assertEqual(len(self.links), 2)
            self.assertTrue(self.links[-1].sent)
            self.assertEqual(len(self.f.saves), int(opcode == 18))
            self.assertEqual(self.journal.pending() is not None, opcode == 18)

    def test_open_descriptor_or_wrong_module_stops_a_review(self):
        self.loss = {0: fake.transport.ConnectLost()}
        with patch.object(fake.weekly, '__file__', str(self.f.config)):
            self.denied(Halt, 0)
        session = self.review()
        with patch.object(fake.Packet, '__exit__', lambda *_: None), self.assertRaises(ValueError):
            session.inspect(session.choice)
        self.assertEqual(len(self.links), 1)
        self.assertFalse(self.links[0].sent or self.f.saves or session.offer)
        self.assertTrue(self.journal.unused())

    def test_identical_installation_replaced_during_review_backoff(self):
        self.loss = {0: fake.transport.PendingConnectLost()}
        def replace(_):
            p = self.f.root / 'schedule/program_change.py'
            other = p.with_suffix('.new')
            other.write_bytes(p.read_bytes())
            other.replace(p)
        with patch.object(fake.time, 'sleep', replace):
            self.denied(Halt)

    def test_no_retry_on_confirmations_or_pending_recovery(self):
        for failure in (2, 3):
            self.links.clear()
            self.f.saves.clear()
            self.f.program = fake.WEEK
            self.loss = {failure: fake.transport.ConnectLost()}
            session = self.review()
            _, key, _ = session.inspect(session.choice)
            self.assertEqual(session.commit(key, session.choice), 'uncertain')
            self.assertEqual(len(self.links), failure + 1)
            self.assertFalse(self.links[-1].sent)
            pending = self.journal.pending()
            self.assertIsNotNone(pending)
            self.f.pause(520)
            host = self.f.host(self.f.book, recovery=True)
            host.select('weekly', 'weekly-14')
            self.loss = {len(self.links): fake.transport.PendingConnectLost()}
            with self.assertRaises(fake.transport.PendingConnectLost):
                fake.recover(host, self.journal)
            self.assertEqual(len(self.links), failure + 2)
            self.assertEqual(self.journal.pending(), pending)
            self.assertEqual(len(self.f.saves), 1)
            self.assertEqual(fake.recover(host, self.journal), 'proposed')
            self.assertEqual(len(self.f.saves), 1)


if __name__ == '__main__':
    unittest.main()
