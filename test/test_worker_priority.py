"""Two installations with different file identities and a synthetic Linux lock table."""
from contextlib import ExitStack
import fcntl
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'setup'))
import weekly


PYTHON = b'/usr/bin/python3\0-ISBu\0'
DIRECT = b'/fixture/node_modules/homebridge-galcon-garden/transport.py\0'
LEGACY = b'/fixture/galcon-garden/app/transport.py\0'
TEMPLATE = (ROOT/'transport.js').read_bytes().split(b'const loader=' + bytes([96]), 1)[1].split(bytes([96]), 1)[0]
LOADER = b'-c\0' + TEMPLATE + b'\0'


class Priority(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.proc = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.pid = 12345 if os.getpid() != 12345 else 12346
        self.owner = self.proc/str(self.pid)
        self.owner.mkdir()
        self.cmd = self.owner/'cmdline'
        self.cmd.write_bytes(PYTHON+LOADER)
        (self.owner/'comm').write_bytes(b'python3.11\n')
        self.table = self.proc/'locks'
        self.line = ('1: FLOCK ADVISORY READ %d 08:02:18277 0 EOF\n' % self.pid).encode()
        self.table.write_bytes(self.line)
        stack.enter_context(patch.object(weekly, '_PROC', self.proc))
        stack.enter_context(patch.object(weekly, '_LINUX', True))
        self.worker = stack.enter_context((self.proc/'transport.py').open('wb'))
        self.reader = stack.enter_context((self.proc/'weekly.py').open('wb'))
        self.check = lambda: weekly.check_reader(self.reader, self.worker)

    def test_worker_in_another_copy_prevents_socket_creation(self):
        with patch.object(weekly.socket, 'socket', side_effect=AssertionError('socket opened')) as opened:
            with self.assertRaises(weekly.ReaderBusy), weekly.channel(bytes(7)):
                self.fail('busy channel yielded')
            opened.assert_not_called()

    def test_discard_reply_if_worker_in_another_copy_arrives_during_receive(self):
        self.table.write_bytes(b'')
        reply = b'sample'
        table, marker = self.table, self.line

        class Link:
            def settimeout(self, timeout):
                pass

            def recv(self, size):
                table.write_bytes(marker)
                return reply

        link = weekly.ProgramLink(Link(), self.worker, self.reader)
        link.settimeout(2)
        with self.assertRaises(weekly.ReaderBusy):
            link.recv(len(reply))
        self.assertEqual(self.table.read_bytes(), marker)

    def test_both_entry_points_and_direct_legacy_path(self):
        for form in (LOADER, DIRECT, LEGACY):
            self.cmd.write_bytes(PYTHON+form)
            with self.subTest(form=form[:4]), self.assertRaises(weekly.ReaderBusy):
                self.check()
        self.table.write_bytes(b'')
        self.check()

    def test_false_matches(self):
        for line in (self.line.replace(b'READ', b'WRITE'), self.line.replace(b'FLOCK', b'POSIX'),
                     self.line.replace(b'FLOCK', b'-> FLOCK'),
                     self.line.replace(str(self.pid).encode(), str(os.getpid()).encode())):
            self.table.write_bytes(line)
            self.check()
        self.table.write_bytes(self.line)
        for form in (b'/bin/other\0'+PYTHON+LOADER, PYTHON+b'/tmp/transport.py\0'+DIRECT,
                     PYTHON+b'-c\0other\0'+LOADER, PYTHON+LOADER.replace(b'with open', b'with elsewhere'),
                     PYTHON+b'-c\0import sys\0'+DIRECT, PYTHON+LEGACY.replace(b'app/', b'copy/')):
            self.cmd.write_bytes(form)
            self.check()

    def test_restricted_worker_under_a_different_account(self):
        with patch.object(weekly.os, 'geteuid', return_value=12349), \
                patch.object(Path, 'stat') as entry, patch.object(weekly.os, 'fstat') as opened:
            entry.return_value.st_uid = opened.return_value.st_uid = 65534
            self.assertTrue(weekly._garden_worker(self.owner, iter(range(8192))))
            # Do not trust a process entry whose owner changed during inspection.
            opened.return_value.st_uid = 12349
            with self.assertRaises(weekly.ReaderBusy):
                weekly._garden_worker(self.owner, iter(range(8192)))

    def test_only_consider_the_two_worker_accounts_and_python(self):
        if os.getuid() not in (65534, 12349):
            with patch.object(weekly.os, 'geteuid', return_value=12349), \
                    patch.object(Path, 'open', side_effect=AssertionError('unrelated account')):
                self.assertFalse(weekly._garden_worker(self.owner, iter(range(8192))))
        (self.owner/'comm').write_bytes(b'other\n')
        self.check()

    def test_identity_filters_leave_unrelated_script_bodies_unread(self):
        for form in (b'/usr/bin/node\0'.ljust(len(PYTHON)), PYTHON+b'-c\0'+b'x'*19):
            stream = io.BytesIO(form + b'additional private information')
            self.assertFalse(weekly._garden_command(stream, iter(range(8192))))
            self.assertLessEqual(stream.tell(), len(form))

    def test_no_argument_after_the_script_is_read(self):
        for form in (PYTHON+DIRECT, PYTHON+LEGACY, PYTHON+LOADER, PYTHON+b'/other/path\0',
                     b'/bin/other\0', b'/usr/bin/python3\0-other\0', PYTHON+b'-c\0short\0'):
            stream = io.BytesIO(form+b'extra argument\0')
            self.assertEqual(weekly._garden_command(stream, iter(range(8192))), form in (PYTHON+DIRECT, PYTHON+LEGACY, PYTHON+LOADER))
            self.assertLessEqual(stream.tell(), len(form))

    def test_hidden_but_locked_and_departed(self):
        self.cmd.unlink()
        with self.assertRaises(weekly.ReaderBusy):
            self.check()
        original = weekly._garden_worker

        def exit_worker(owner, budget):
            self.table.write_bytes(b'')
            return original(owner, budget)

        with patch.object(weekly, '_garden_worker', exit_worker):
            self.check()

    def test_whole_check_has_one_command_budget(self):
        # Each path fits the per-argument limit. Together they exceed 8 KiB.
        rows = []
        for n in range(3):
            pid = self.pid + n
            if pid == os.getpid():
                pid += 10
            owner = self.proc/str(pid)
            owner.mkdir(exist_ok=True)
            (owner/'comm').write_bytes(b'python3\n')
            (owner/'cmdline').write_bytes(PYTHON+b'/'+b'a'*3080+b'\0')
            rows.append(self.line.replace(str(self.pid).encode(), str(pid).encode()))
        self.table.write_bytes(b''.join(rows))
        with self.assertRaises(weekly.ReaderBusy):
            self.check()
        self.table.write_bytes(b''.join(rows[:2]))
        self.check()

    def test_unreadable_and_overloaded_table_give_no_clearance(self):
        for bad in (b'x'*131073, self.line[:-1], b'1: FLOCK ADVISORY READ -1 bad 0 EOF\n',
                    b''.join(b'1: FLOCK ADVISORY READ %d 08:02:18277 0 EOF\n' % n for n in range(1, 132))):
            self.table.write_bytes(bad)
            with self.assertRaises(weekly.ReaderBusy):
                self.check()
        self.table.unlink()
        with self.assertRaises(weekly.ReaderBusy):
            self.check()

    def test_both_replacements_revoke_access_during_scan(self):
        for ref in (self.worker, self.reader):
            def replace():
                path = Path(ref.name)
                path.unlink()
                path.touch()
                return False
            with self.subTest(name=Path(ref.name).name), patch.object(weekly, '_other_worker', side_effect=replace) as probe:
                with self.assertRaises(weekly.ReaderBusy):
                    self.check()
                probe.assert_called_once()
                # Reopen the new worker path before testing the reader replacement.
                if ref is self.worker:
                    self.worker.close()
                    self.worker = Path(ref.name).open('rb')
                    self.addCleanup(self.worker.close)

    def test_local_marker_can_start_during_table_read_and_interrupt(self):
        with open(self.worker.name, 'rb') as marker:
            def start():
                self.assertTrue(weekly.transport.mark_worker(marker))
                return False
            with patch.object(weekly, '_other_worker', start), self.assertRaises(weekly.ReaderBusy):
                self.check()
            fcntl.flock(marker, fcntl.LOCK_UN)

    def test_arrival_while_arming_packet_spends_existing_budget(self):
        class Link:
            def settimeout(link, timeout):
                self.table.write_bytes(self.line)

        self.table.write_bytes(b'')
        w = weekly.ProgramLink(Link(), self.worker, self.reader)
        w.set_deadline(weekly.time.monotonic()+1)
        with self.assertRaises(weekly.ReaderBusy):
            w.arm()


if __name__ == '__main__':
    unittest.main()
