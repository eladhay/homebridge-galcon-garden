"""Local program change receipt. Keep the same private directory across restarts.

Hold one Journal context from preflight until the writer has stopped. Only a
successful begin permits handoff. A recovered pending row is for inspection only.
The caller owns identity binding, timing, consent and independent verification.

Two append-only files retain attempts and outcomes. Each row must reach disk
before its cumulative checksum is appended to the second file. A torn write,
missing file or mismatched history blocks work. These checks detect accidental
damage. The trusted owner must protect against deletion or rollback of both files
or the whole directory, whose absence means first use.
"""
from contextlib import ExitStack
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat


class JournalError(ValueError):
    pass


def _require(ok):
    if not ok:
        raise JournalError('Weekly journal unavailable. Preserve it for review.')


_HEADER = b'weekly-1\n'
_FILES = ('history', 'checksums')
_CLOSING = 'settling'
_LIMIT = 4 * 1024 * 1024
_FIELDS = {'attempt', 'binding', 'before', 'after', 'created'}


# A duration record retains its original encoding. A different field must be
# named explicitly. Previous readers stop on an extension they cannot verify.
# Mode values identify the two enrolled program shapes, never raw bytes.
CHOICES = {'duration': (1, 14, 15), 'weekdays': (7, 25, 42, 126, 127),
           'minute': (0, 5), 'interval': (3, 4, 6), 'day_mode': (0, 1),
           'one_minute_mode': (0, 1)}
# A template edit has its own receipt field even when its two values
# happen to match an independently captured transition.
MINUTE_FIELDS = ('weekly_minutes', 'cycle_minutes')
WEEK_MASK_FIELDS = ('weekly_days', 'weekly_days_1')
CYCLE_INTERVAL_FIELDS = ('cycle_days', 'cycle_days_1')
PLAN_FIELDS = ('weekly_plan', 'cycle_plan')
SHORT_SWITCH_FIELDS = ('short_cycle', 'short_next_cycle')
SHORT_ANCHOR_FIELDS = SHORT_SWITCH_FIELDS + ('short_delay',)
DELAYED_DIRECT_FIELDS = CYCLE_INTERVAL_FIELDS + ('cycle_plan', 'short_next_cycle', 'short_delay')
# Clock minutes use a separate receipt from duration and the captured 15-minute pair.
DIRECT_FIELDS = (MINUTE_FIELDS + WEEK_MASK_FIELDS + CYCLE_INTERVAL_FIELDS +
                 PLAN_FIELDS + SHORT_ANCHOR_FIELDS + ('weekly_start_1',))
CHOICES['weekly_start_1'] = (0, 5)
CHOICES.update({name: (0, 1) for name in SHORT_ANCHOR_FIELDS})
CHOICES.update({name: range(1, 60) for name in MINUTE_FIELDS})
CHOICES.update({name: range(1, 128) for name in WEEK_MASK_FIELDS})
CHOICES.update({name: (3, 4, 6) for name in CYCLE_INTERVAL_FIELDS})
for plan, days in (('weekly_plan', 'weekly_days'), ('cycle_plan', 'cycle_days')):
    CHOICES[plan] = frozenset(repeat * 100 + minutes
                              for repeat in CHOICES[days] for minutes in range(1, 60))


def permitted_change(field, before, after):
    """A request and a recovered receipt must describe the same single edit."""
    if (type(field) is not str or field not in CHOICES or
            not all(type(n) is int and n in CHOICES[field] for n in (before, after)) or
            before == after):
        return False
    if field not in PLAN_FIELDS:
        return True
    repeat, minutes = divmod(before, 100)
    new_repeat, new_minutes = divmod(after, 100)
    # Keep one spelling per direct edit. Existing duration and repeat
    # routes still own their original reference conditions.
    if repeat == new_repeat:
        return repeat != (127 if field == 'weekly_plan' else 3)
    return minutes == new_minutes and minutes not in (1, 15)


def _encode(record):
    _require(type(record) is dict and all(type(key) is str for key in record)
             and (record.keys() == _FIELDS or
                  (record.keys() == _FIELDS | {'field'} and record['field'] != 'duration')))
    for key, size in (('attempt', 48), ('binding', 64)):
        value = record[key]
        _require(type(value) is str and len(value) == size and re.fullmatch('[0-9a-f]+', value))
    _require(all(type(record[key]) is int for key in ('before', 'after', 'created')))
    field = record.get('field', 'duration')
    _require(permitted_change(field, record['before'], record['after']))
    _require(0 < record['created'] <= 253402300799)  # UTC seconds through year 9999
    return (json.dumps(record, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')


def _outcomes(record):
    # Only a delay edit has two Cyclic endpoints and a separate short
    # Weekly anchor. Each settlement fits the space reserved at begin().
    if record.get('field') == 'short_delay':
        return (b'original\n', b'proposed\n', b'restored\n', b'anchored\n')
    if record.get('field') in SHORT_SWITCH_FIELDS:
        return (b'original\n', b'proposed\n', b'restored\n')
    return (b'original\n', b'proposed\n')


def _replay(history, checksums):
    _require(history.startswith(_HEADER))
    digest = sha256()
    seen = set()
    pending = None
    offset = 0
    for index, line in enumerate(history.splitlines(keepends=True)):
        digest.update(line)
        seal = digest.hexdigest().encode('ascii') + b'\n'
        _require(checksums[offset:offset + len(seal)] == seal)
        offset += len(seal)
        if not index:
            continue
        if pending is not None:
            _require(line in _outcomes(pending))
            pending = None
        else:
            _require(len(line) <= 256)
            try:
                pending = json.loads(line)
            except ValueError:
                raise JournalError('Invalid Weekly journal row.') from None
            _require(_encode(pending) == line and pending['attempt'] not in seen)
            seen.add(pending['attempt'])
    _require(offset == len(checksums))
    return pending, seen


def _directory(fd, path):
    info = os.fstat(fd)
    _require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
             and stat.S_IMODE(info.st_mode) == 0o700 and os.path.realpath(path) == str(path)
             and os.path.samestat(info, path.lstat()))


def _private(info):
    _require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
             and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1
             and info.st_size <= _LIMIT)


def _read_file(directory, fd, name):
    info = os.fstat(fd)
    _private(info)
    data = os.pread(fd, info.st_size + 1, 0)
    end = os.stat(name, dir_fd=directory, follow_symlinks=False)
    _private(end)
    _require(len(data) == info.st_size == end.st_size and os.path.samestat(info, end)
             and info.st_mtime_ns == end.st_mtime_ns and info.st_ctime_ns == end.st_ctime_ns)
    return data


def _append(fd, data):
    _require(os.write(fd, data) == len(data))
    os.fsync(fd)
    if hasattr(fcntl, 'F_FULLFSYNC'):
        fcntl.fcntl(fd, fcntl.F_FULLFSYNC)


class Journal:
    """Use an absolute child of a private 0700 parent on a local filesystem.

    Let Journal create its own directory. An existing one must contain history.
    """

    def __init__(self, path, *, read_only=False):
        _require(isinstance(path, (str, os.PathLike)) and type(read_only) is bool)
        self._read_only = read_only
        self._path = Path(path)
        _require(self._path.is_absolute() and self._path.name and '..' not in self._path.parts
                 and '\0' not in str(self._path))
        self._stack = None

    def __enter__(self):
        _require(self._stack is None)
        with ExitStack() as stack:
            def opened(*args, **kwargs):
                fd = os.open(*args, **kwargs)
                stack.callback(os.close, fd)
                return fd

            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
            self._parent = opened(self._path.parent, flags)
            _directory(self._parent, self._path.parent)
            fresh = False
            if not self._read_only:
                try:
                    os.mkdir(self._path.name, 0o700, dir_fd=self._parent)
                    fresh = True
                except FileExistsError:
                    pass
            self._root = opened(self._path.name, flags, dir_fd=self._parent)
            _directory(self._root, self._path)
            fcntl.flock(self._root, fcntl.LOCK_EX | fcntl.LOCK_NB)
            flags = os.O_NOFOLLOW | os.O_NONBLOCK
            flags |= os.O_RDONLY if self._read_only else os.O_RDWR | os.O_APPEND
            if fresh:
                flags |= os.O_CREAT | os.O_EXCL
            else:
                for name in _FILES:
                    _private(os.stat(name, dir_fd=self._root, follow_symlinks=False))
            self._files = tuple(opened(name, flags, 0o600, dir_fd=self._root) for name in _FILES)
            self._pid = os.getpid()
            self._snapshot = self._read()
            if fresh:
                _require(self._snapshot == (b'', b''))
                self._commit(_HEADER)
            _replay(*self._snapshot)
            if not self._read_only:
                os.fsync(self._parent)
            self._stack = stack.pop_all()
        return self

    def __exit__(self, *exc):
        stack, self._stack = self._stack, None
        stack.close()

    def _read(self, closing=None):
        snapshot = tuple(_read_file(self._root, fd, name) for fd, name in zip(self._files, _FILES))
        names = set(_FILES)
        if closing is not None:
            names.add(_CLOSING)
            _require(_read_file(self._root, closing, _CLOSING) == b'')
        _require(set(os.listdir(self._root)) == names)
        _directory(self._parent, self._path.parent)
        _directory(self._root, self._path)
        return snapshot

    def _state(self):
        _require(self._stack is not None and self._pid == os.getpid()
                 and self._snapshot is not None and self._read() == self._snapshot)
        return _replay(*self._snapshot)

    def _commit(self, line, closing=None):
        _require(not self._read_only)
        history, checksums = self._snapshot
        history += line
        seal = sha256(history).hexdigest().encode('ascii') + b'\n'
        expected = (history, checksums + seal)
        _require(max(map(len, expected)) <= _LIMIT)
        self._snapshot = None  # An interrupted write invalidates this session.
        _append(self._files[0], line)
        _append(self._files[1], seal)
        os.fsync(self._root)
        _require(self._read(closing) == expected)
        if closing is not None:
            os.unlink(_CLOSING, dir_fd=self._root)
            os.fsync(self._root)
            _require(self._read() == expected)
        self._snapshot = expected

    def unused(self):
        """True only for a sealed header with no attempted or completed changes."""
        pending, attempts = self._state()
        return pending is None and not attempts and self._snapshot[0] == _HEADER

    def pending(self):
        return self._state()[0]

    def begin(self, attempt, binding, before, after, created, *, field='duration'):
        record = dict(attempt=attempt, binding=binding, before=before, after=after, created=created)
        _require(not self._read_only and type(field) is str)
        if field != 'duration':
            record['field'] = field
        line = _encode(record)
        pending, seen = self._state()
        _require(pending is None and attempt not in seen)
        _require(len(self._snapshot[0]) + len(line) + len(b'proposed\n') <= _LIMIT)
        self._commit(line)
        return record

    def verify(self, record):
        _encode(record)
        _require(self.pending() == record)
        return True

    def settle(self, record, outcome):
        """Archive only after independent checks have established the outcome."""
        _require(not self._read_only and type(outcome) is str and outcome.isascii())
        self.verify(record)
        _require(outcome.encode('ascii') + b'\n' in _outcomes(record))
        # A visible outcome alone must never clear the way for another attempt
        # after a failed sync. Retire this marker only after durable readback.
        flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        closing = os.open(_CLOSING, flags, 0o600, dir_fd=self._root)
        try:
            os.fsync(closing)
            os.fsync(self._root)
            _require(self._read(closing) == self._snapshot)
            self._commit(outcome.encode('ascii') + b'\n', closing)
        finally:
            os.close(closing)
