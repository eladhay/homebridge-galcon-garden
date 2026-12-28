"""Synthetic local journal tests. No device access or host configuration."""
from hashlib import sha256
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'schedule'))
from weekly_journal import Journal, JournalError


ROW = dict(attempt='ab' * 24, binding='cd' * 32, before=14, after=15, created=1800000000)
BACK = dict(ROW, attempt='ef' * 24, before=15, after=14, created=1800000100)
BLOCKED = (JournalError, OSError)


class WeeklyJournal(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.parent = Path(temp.name).resolve()
        self.path = self.parent / 'journal'

    def assert_blocked(self, path):
        with self.assertRaises(BLOCKED), Journal(path) as journal:
            journal.pending()
            self.fail('untrusted or incomplete journal accepted')

    def test_first_use_reverse_and_no_reuse_even_after_restart(self):
        with Journal(self.path) as j:
            self.assertIsNone(j.pending())
            self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o700)
            for entry in self.path.iterdir():
                self.assertEqual(stat.S_IMODE(entry.stat().st_mode), 0o600)
            record = j.begin(**ROW)
            self.assertEqual(record, ROW)
            record['created'] += 1
            self.assertEqual(j.pending(), ROW)
            self.assertIs(j.verify(ROW), True)
            with self.assertRaises(JournalError):
                j.begin(**BACK)
        with Journal(self.path) as j:
            self.assertEqual(j.pending(), ROW)
            j.settle(ROW, 'proposed')
            self.assertIsNone(j.pending())
            with self.assertRaises(JournalError):
                j.settle(ROW, 'original')
            self.assertEqual(j.begin(**BACK), BACK)
            j.settle(BACK, 'original')
        with Journal(self.path) as j:
            self.assertIsNone(j.pending())
            for row in (ROW, BACK, dict(BACK, attempt=ROW['attempt'])):
                with self.assertRaises(JournalError):
                    j.begin(**row)

    def test_restored_requires_a_short_cycle_and_never_permits_replay(self):
        for record in (ROW, dict(BACK, field='one_minute_mode', before=0, after=1)):
            with Journal(self.path) as j:
                j.begin(**record)
                with self.assertRaises(JournalError):
                    j.settle(record, 'restored')
                self.assertEqual(j.pending(), record)
                j.settle(record, 'original')
        switch = dict(ROW, field='short_cycle', before=1, after=0, attempt='ce'*24)
        with Journal(self.path) as j:
            j.begin(**switch)
            with self.assertRaises(JournalError):
                j.settle(switch, 'cycle-pending')
            j.settle(switch, 'restored')
        with Journal(self.path) as j:
            self.assertIsNone(j.pending())
            with self.assertRaises(JournalError):
                j.begin(**switch)
        # Even valid checksums cannot attach 'restored' to an unrelated row.
        history = (self.path/'history').read_bytes().replace(b'original\n', b'restored\n', 1)
        (self.path/'history').write_bytes(history)
        digest = sha256()
        sums = bytearray()
        for line in history.splitlines(keepends=True):
            digest.update(line)
            sums.extend(digest.hexdigest().encode('ascii') + b'\n')
        (self.path/'checksums').write_bytes(sums)
        self.assert_blocked(self.path)

    def test_bad_inputs_never_create_an_active_row(self):
        with Journal(self.path) as j:
            for change in (dict(attempt='a' * 47), dict(attempt='A' * 48),
                           dict(attempt='g' * 48), dict(attempt=b'f' * 48),
                           dict(binding='c' * 63), dict(binding='F' * 64), dict(binding=None),
                           dict(before=14.0), dict(after=15.0), dict(before=15), dict(after=16),
                           dict(before=0), dict(before=2), dict(before=True), dict(before=1.0),
                           dict(field='one_minute_mode', before=0, after=2),
                           dict(field='one_minute_mode', before=False, after=1),
                           dict(field='one_minute_mode', before=0, after=1.0),
                           dict(field='one_minute_mode', before=1, after=1),
                           dict(field='one_minute', before=0, after=1),
                           dict(created=False), dict(created=0), dict(created=1.5),
                           dict(created=10 ** 12)):
                with self.subTest(change=change), self.assertRaises(JournalError):
                    j.begin(**dict(ROW, **change))
                self.assertIsNone(j.pending())

    def test_only_strict_exact_pending_record_can_be_settled(self):
        with Journal(self.path) as j:
            with self.assertRaises(JournalError):
                j.verify(ROW)
            j.begin(**ROW)
            for wrong in (None, [], {}, BACK, dict(ROW, binding=BACK['attempt'] + '0' * 16),
                          dict(ROW, before=14.0), dict(ROW, created=ROW['created'] + 1),
                          dict(ROW, extra=False)):
                with self.assertRaises(JournalError):
                    j.verify(wrong)
                with self.assertRaises(JournalError):
                    j.settle(wrong, 'original')
            for outcome in (None, 'unknown', 'Proposed', 'proposed\n', True):
                with self.assertRaises(JournalError):
                    j.settle(ROW, outcome)
            self.assertEqual(j.pending(), ROW)
        for action in (j.pending, lambda: j.verify(ROW), lambda: j.begin(**BACK),
                       lambda: j.settle(ROW, 'original')):
            with self.assertRaises(JournalError):
                action()

    def child(self, operation):
        run = subprocess.run([sys.executable, '-ISB', str(Path(__file__).resolve()),
                              operation, str(self.path)], capture_output=True, timeout=10)
        self.assertEqual((run.returncode, run.stdout, run.stderr), (0, b'', b''))

    def test_excludes_other_process_and_abrupt_exit_retains_pending(self):
        with Journal(self.path) as j:
            self.child('busy')
            with self.assertRaises(BlockingIOError), Journal(self.path):
                self.fail('second owner')
            self.assertIsNone(j.pending())
        self.child('abandon')
        with Journal(self.path) as j:
            self.assertIs(j.verify(ROW), True)
            with self.assertRaises(JournalError):
                j.begin(**BACK)

    def test_rejects_untrusted_paths_and_missing_history(self):
        for bad in ('relative', self.parent / '..' / self.parent.name / 'unsafe'):
            self.assert_blocked(bad)
        public = self.parent / 'public'
        public.mkdir(mode=0o755)
        public.chmod(0o755)
        self.assert_blocked(public / 'child')
        self.assertFalse((public / 'child').exists())
        link = self.parent / 'link'
        link.symlink_to(self.parent, target_is_directory=True)
        self.assert_blocked(link / 'child')
        self.assertFalse((self.parent / 'child').exists())
        self.assert_blocked(link)
        self.path.mkdir(mode=0o700)
        self.assert_blocked(self.path)
        self.assertEqual(list(self.path.iterdir()), [])
        self.path.chmod(0o750)
        self.assert_blocked(self.path)

    def test_file_aliases_permissions_and_non_regular_files(self):
        for damage in ('hardlink', 'symlink', 'mode', 'fifo', 'extra'):
            path = self.parent / damage
            with Journal(path) as j:
                j.begin(**ROW)
            ledger = path / 'history'
            outside = self.parent / ('outside-' + damage)
            original = ledger.read_bytes()
            if damage == 'hardlink':
                os.link(ledger, outside)
            elif damage == 'symlink':
                ledger.rename(outside)
                ledger.symlink_to(outside)
            elif damage == 'mode':
                ledger.chmod(0o640)
            elif damage == 'fifo':
                ledger.rename(outside)
                os.mkfifo(ledger)
            else:
                (path / 'stray').touch()
            with self.subTest(damage=damage):
                self.assert_blocked(path)
                self.assertEqual((outside if outside.exists() else ledger).read_bytes(), original)

    def test_replaced_directory_or_file_invalidates_open_session(self):
        for name in ('directory', 'history', 'checksums'):
            path = self.parent / name
            with self.subTest(name=name), Journal(path) as j:
                j.begin(**ROW)
                target = path if name == 'directory' else path / name
                moved = self.parent / ('moved-' + name)
                target.rename(moved)
                (shutil.copytree if moved.is_dir() else shutil.copy2)(moved, target)
                with self.assertRaises(BLOCKED):
                    j.verify(ROW)
                with self.assertRaises(BLOCKED):
                    j.settle(ROW, 'proposed')

    def test_directory_moved_during_readback(self):
        read = os.pread
        moved = self.parent / 'moved'

        def move(fd, size, offset):
            if not moved.exists():
                self.path.rename(moved)
                shutil.copytree(moved, self.path)
            return read(fd, size, offset)

        with Journal(self.path) as j:
            j.begin(**ROW)
            with patch('os.pread', move), self.assertRaises(BLOCKED):
                j.verify(ROW)

    def test_missing_corrupt_or_truncated_history_never_means_clear(self):
        for name in ('history', 'checksums'):
            for damage in ('missing', 'changed', 'cut', 'lost-row'):
                path = self.parent / (name + damage)
                with Journal(path) as j:
                    j.begin(**ROW)
                    j.settle(ROW, 'proposed')
                    j.begin(**BACK)
                file = path / name
                raw = file.read_bytes()
                if damage == 'missing':
                    file.unlink()
                elif damage == 'changed':
                    data = bytearray(raw)
                    data[20] ^= 1
                    file.write_bytes(data)
                elif damage == 'cut':
                    file.write_bytes(raw[:-1])
                else:
                    file.write_bytes(b''.join(raw.splitlines(keepends=True)[:-1]))
                with self.subTest(name=name, damage=damage):
                    self.assert_blocked(path)

    def test_even_matching_checksums_cannot_authorize_invalid_history(self):
        with Journal(self.path) as j:
            j.begin(**ROW)
        history = self.path / 'history'
        header, row = history.read_bytes().splitlines(keepends=True)
        for lines in ([header, b'proposed\n'], [header, b'{bad}\n'],
                      [header, row, b'unknown\n'], [header, row, row],
                      [header, row, b'original\n', row],
                      [header, row.replace(b'14', b'14.0')]):
            digest = sha256()
            seals = b''
            for line in lines:
                digest.update(line)
                seals += digest.hexdigest().encode('ascii') + b'\n'
            history.write_bytes(b''.join(lines))
            (self.path / 'checksums').write_bytes(seals)
            self.assert_blocked(self.path)

    def test_short_write_preserved_without_retry_or_overwrite(self):
        original = os.write
        with Journal(self.path) as j:
            with patch('os.write', side_effect=lambda fd, data: original(fd, data[:-1])) as short:
                with self.assertRaises(JournalError):
                    j.begin(**ROW)
                self.assertEqual(short.call_count, 1)
            with self.assertRaises(JournalError):
                j.begin(**BACK)
        damaged = (self.path / 'history').read_bytes()
        self.assert_blocked(self.path)
        self.assertEqual((self.path / 'history').read_bytes(), damaged)

    def test_interrupted_sync_blocks_new_writes_on_begin_and_settle(self):
        for operation in ('begin', 'settle'):
            path = self.parent / operation
            with self.subTest(operation=operation), Journal(path) as j:
                if operation == 'settle':
                    j.begin(**ROW)
                with patch('os.fsync', side_effect=OSError('interrupted')) as sync:
                    with self.assertRaisesRegex(OSError, 'interrupted'):
                        if operation == 'begin':
                            j.begin(**ROW)
                        else:
                            j.settle(ROW, 'original')
                    self.assertEqual(sync.call_count, 1)
                with self.assertRaises(JournalError):
                    j.begin(**BACK)
            self.assert_blocked(path)

    def test_directory_sync_error_after_record_cannot_authorize_a_retry(self):
        sync = os.fsync

        def fail_directory(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                raise OSError('directory sync')
            sync(fd)

        with Journal(self.path) as j:
            with patch('os.fsync', fail_directory), self.assertRaisesRegex(OSError, 'directory sync'):
                j.begin(**ROW)
            with self.assertRaises(JournalError):
                j.verify(ROW)
        with Journal(self.path) as j:
            self.assertEqual(j.pending(), ROW)
            with self.assertRaises(JournalError):
                j.begin(**BACK)

    def test_visible_archive_without_confirmed_sync_stays_blocking(self):
        sync = os.fsync
        history = self.path / 'history'

        def fail_directory(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode) and history.read_bytes().endswith(b'proposed\n'):
                raise OSError('archive sync')
            sync(fd)

        with Journal(self.path) as j:
            j.begin(**ROW)
            with patch('os.fsync', fail_directory), self.assertRaisesRegex(OSError, 'archive sync'):
                j.settle(ROW, 'proposed')
            with self.assertRaises(JournalError):
                j.begin(**BACK)
        self.assertTrue((self.path / 'settling').exists())
        self.assert_blocked(self.path)


if __name__ == '__main__':
    if sys.argv[1:2] == ['busy']:
        try:
            with Journal(sys.argv[2]):
                raise AssertionError('second process acquired journal lock')
        except BlockingIOError:
            pass
    elif sys.argv[1:2] == ['abandon']:
        with Journal(sys.argv[2]) as journal:
            journal.begin(**ROW)
            os._exit(0)  # Model process exit without __exit__.
    else:
        unittest.main()
