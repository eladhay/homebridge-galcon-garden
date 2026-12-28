"""Last-moment program guards with synthetic packets and a deterministic clock."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_schedule_setup as setup
from weekly_change import Halt, require
from weekly_journal import Journal


class Deadlines(unittest.TestCase):
    def setUp(self):
        timer = self.timer = setup.Setup()
        self.addCleanup(timer.doCleanups)
        timer.setUp()

    def transfer(self, outcome, *, first=0, idle=0, sample=0, probe=0, disconnect=False,
                 cyclic=False, during_probe=None):
        timer = self.timer
        name, target = ('tomorrow-3', setup.CYCLE) if cyclic else ('weekly-14', setup.SHORT)
        timer.enroll(name, target)
        with timer.book.locked() as journal:
            session = timer.session(journal, 'weekly', name)
            _, token, _ = session.inspect(session.choice)
            connected, probes, statuses, delay = True, 0, 0, 0
            session.host.dashboard_guard = lambda: require(connected, 'session')
            writing_link = len(timer.connections)
            receive, check = setup.Packet.recv, setup.weekly.check_reader

            def reply(link, size):
                nonlocal statuses, delay
                data = receive(link, size)
                if link.index == writing_link and not timer.saves:
                    if link.sent[-1] == bytes([10, 16, 0]):
                        statuses += 1
                        delay = first if statuses == 1 else idle
                    elif statuses == 2:
                        delay = sample
                return data

            def worker(reader, reference):
                nonlocal connected, probes, delay
                check(reader, reference)
                # ProgramLink calls the worker immediately after recording the raw receive.
                timer.pause(delay)
                delay = 0
                if not timer.connections[-1].blocking:
                    probes += 1
                    timer.pause(probe)
                    connected = not disconnect
                    if during_probe is not None:
                        during_probe()

            with patch.object(setup.Packet, 'recv', reply), patch.object(setup.weekly, 'check_reader', worker):
                self.assertEqual(session.commit(token, session.choice), outcome)
            self.assertEqual(statuses, 2)
            self.assertEqual(probes, int(outcome != 'unsent'))
            stored = outcome == 'stored'
            self.assertEqual(len(timer.saves), int(stored))
            self.assertEqual(timer.program, target if stored else setup.WEEK)
            self.assertEqual(journal.pending() is None, stored)
            with self.assertRaises(Halt):
                session.commit(token, session.choice)

    def test_post_receive_worker_cannot_refresh_idle(self):
        self.transfer('unsent', idle=2.75, sample=.375)

    def test_worker_consumes_remaining_idle_budget(self):
        self.transfer('uncertain', idle=1.5, sample=1.25, probe=.25)

    def test_just_inside_idle_budget(self):
        self.transfer('stored', idle=1.5, sample=1.25, probe=.249)

    def test_refresh_budget_can_expire_first(self):
        self.transfer('uncertain', first=.75, sample=2.5, probe=.25)

    def test_final_probe_cannot_delay_a_verified_send_by_half_a_second(self):
        self.transfer('uncertain', probe=.5, cyclic=True)

    def test_just_inside_final_probe_budget(self):
        self.transfer('stored', probe=.499, cyclic=True)

    def test_launcher_lost_inside_last_worker_probe(self):
        self.transfer('uncertain', disconnect=True)

    def assert_revoked(self):
        self.assertFalse(self.timer.saves)
        self.assertEqual(self.timer.program, setup.WEEK)
        with Journal(self.timer.book.root / 'receipt', read_only=True) as journal:
            self.assertIsNotNone(journal.pending())

    def test_disabled_config_inside_last_worker_probe_prevents_dispatch(self):
        def disable():
            self.timer.write(dict(setup.BLOCK, enabled=False))

        # The outer catalog lock also rejects the changed configuration.
        with self.assertRaisesRegex(Halt, '^status-only$'):
            self.transfer('uncertain', during_probe=disable)
        self.assert_revoked()

    def test_identical_manifest_replaced_inside_last_worker_probe_prevents_dispatch(self):
        def replace():
            manifest = self.timer.root / 'package.json'
            replacement = manifest.with_suffix('.new')
            replacement.write_bytes(manifest.read_bytes())
            replacement.chmod(0o600)
            replacement.replace(manifest)

        self.transfer('uncertain', cyclic=True, during_probe=replace)
        self.assert_revoked()


if __name__ == '__main__':
    unittest.main()
