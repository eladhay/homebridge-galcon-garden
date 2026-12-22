"""Offline timing checks for five observations of a confirmed 15-minute Weekly plan.

Supply the planned start in whole UTC seconds. Each mark is a pair of UTC
milliseconds and elapsed milliseconds from one monotonic clock. The caller
checks the plan, source and recorder independently. These observations cannot
establish physical flow or authorize a command.
"""
import hashlib
import json
from typing import NamedTuple, Optional

if __package__:
    from .weekly_progress import WeeklyProgress
else:
    from weekly_progress import WeeklyProgress


PHASES = ('began', 'connected', 'refresh', 'read', 'received')
LIMIT = 2**53 - 1
_RESULTS = ('baseline', 'pending', 'pending', 'estimate', 'idle')
_DURATION = 15 * 60
_MAX_LINE = 384


def require(ok):
    if not ok:
        raise ValueError('unverified observation')


def integer(x, lo, hi):
    return type(x) is int and lo <= x <= hi


def unique(pairs):
    data = dict(pairs)
    require(len(pairs) == len(data))
    return data


def _line(row, canonical=False):
    return (json.dumps(row, separators=(',', ':'), sort_keys=canonical,
                       allow_nan=False) + '\n').encode('ascii')


def _pairs(stamps):
    require(type(stamps) is dict and set(stamps) == set(PHASES))
    for name in PHASES:
        pair = stamps[name]
        require(type(pair) is list and len(pair) == 2 and
                all(integer(n, 0, LIMIT) for n in pair))


def encode(step, stamps, frame):
    """Return a canonical line for capture or storage, excluding byte 5."""
    require(integer(step, 1, 5))
    _pairs(stamps)
    require(type(frame) is bytes and len(frame) == 7)
    first, second, h, m, s, _, tail = frame
    require(h < 24 and m < 60 and s < 60 and tail == 0)
    return _line(dict(step=step, marks=stamps, tag=[first, second],
                      seconds=3600*h + 60*m + s, reservedZero=True), canonical=True)


def _decode(line, canonical):
    require(type(line) is bytes and 0 < len(line) <= _MAX_LINE and
            line.count(b'\n') == 1 and line.endswith(b'\n'))
    try:
        row = json.loads(line.decode('ascii'), object_pairs_hook=unique)
        if canonical:
            require(_line(row, canonical=True) == line)
    except (UnicodeError, ValueError, RecursionError):
        raise ValueError('unverified observation') from None
    require(type(row) is dict and set(row) ==
            {'step', 'marks', 'tag', 'seconds', 'reservedZero'})
    return row


class Observation(NamedTuple):
    at: int
    phase: str
    seconds: Optional[int]
    connection_ms: int
    profile_and_checks_ms: int
    sample_ms: int

    @property
    def total_ms(self):
        return self.connection_ms + self.profile_and_checks_ms + self.sample_ms


class Session:
    """One ordered series. A failed or missing attempt ends it immediately."""

    def __init__(self, start):
        require(integer(start, 3600, LIMIT // 1000 - 86400) and start % 60 == 0)
        self._progress = WeeklyProgress(start, _DURATION)
        self._start = start
        self._next = 1
        self._complete = False
        self._last = None
        self._min_epoch = self._max_epoch = None
        self._windows = []

    def _check_marks(self, marks):
        _pairs(marks)
        for name in PHASES:
            wall, tick = marks[name]
            require((self._start - 600)*1000 <= wall < (self._start + 1501)*1000)
            require(tick <= 6*3600*1000)
            if self._last is not None:
                require(wall >= self._last[0] and tick >= self._last[1])
            self._last = wall, tick
            epoch = wall - tick
            if self._min_epoch is None:
                self._min_epoch = self._max_epoch = epoch
            self._min_epoch = min(self._min_epoch, epoch)
            self._max_epoch = max(self._max_epoch, epoch)
            require(self._max_epoch - self._min_epoch < 2000)

        # Coarse recording limits on both clocks, independent of I/O deadlines.
        for axis in (0, 1):
            begin, connected, refresh, read, end = (marks[k][axis] for k in PHASES)
            require(0 < connected - begin < 15000 and 0 < refresh - connected < 20000)
            require(1200 <= read - refresh < 5300 and 0 < end - read <= 2500)
            require(1200 < end - refresh < 5300 and 0 < end - begin < 39000)

    def _check_windows(self):
        # Each mark may widen the UTC bounds for every earlier request.
        earliest, latest = self._min_epoch, self._max_epoch
        start = self._start * 1000
        finish = start + _DURATION * 1000
        estimates = []
        last = None
        for number, (begin, end, seconds) in enumerate(self._windows, 1):
            require(begin + earliest >= start - 600000 and end + latest < finish + 600000)
            if number == 1:
                require(end + latest < start)
            elif number == 5:
                require(end - last >= 3000 and begin + earliest > finish)
                # The final request must start after the last possible second
                # of every estimate, even if the receipt itself is much later.
                # Include the largest observed clock disagreement even
                # when this last mark has widened the earlier UTC bounds.
                require(begin + earliest > max(estimates) + latest + 1000)
            else:
                require(begin + earliest >= start and end + latest < finish)
                require(end - last >= (3000 if number == 2 else 30000))
                estimates.append(end + 1000*seconds)
                require(min(estimates) + earliest >= finish - 30000 and
                        max(estimates) + latest <= finish + 30000)
                require(max(estimates) - min(estimates) <= 5000)
                require(min(estimates) - _DURATION*1000 >= self._windows[0][1] - 5000)
            last = end

    def capture(self, read_once):
        """Ask once for the next numbered line, including any failed attempt."""
        return self._capture(read_once, canonical=False)

    def _capture(self, read_once, canonical):
        # Reserve before calling out. Only a fully checked step can reopen
        # this session, even when the supplier raises before returning bytes.
        self._complete = False
        number = self._next
        require(number is not None)
        self._next = None
        row = _decode(read_once(number), canonical)
        require(integer(row.pop('step'), number, number))
        marks = row.pop('marks')
        self._check_marks(marks)
        at = marks['received'][0] // 1000
        began = marks['began'][0] // 1000
        begin, connected, refresh, _, end = (marks[name][1] for name in PHASES)
        row['at'] = at
        result = self._progress.add(number, row, began=began)
        require(result.phase == _RESULTS[number - 1])
        self._windows.append((begin, end, row['seconds']))
        self._check_windows()
        self._complete = number == 5
        if not self._complete:
            self._next = number + 1
        return Observation(at, result.phase, result.seconds, connected - begin,
                           refresh - connected, end - refresh)

    @property
    def complete(self):
        return self._complete


def analyze(start, raw, receipt):
    """Check a complete canonical recording against its separate completion receipt.

    The digest checks consistency of two trusted inputs. Anyone able to replace
    both could also replace the digest. Collection schedules remain independent.
    """
    require(type(raw) is bytes and 0 < len(raw) <= 5*_MAX_LINE and type(receipt) is bytes)
    require(receipt == ('observed-v1 ' + hashlib.sha256(raw).hexdigest() + '\n').encode('ascii'))
    lines = raw.splitlines(keepends=True)
    require(len(lines) == 5)
    session = Session(start)
    results = []
    for line in lines:
        results.append(session._capture(lambda _: line, canonical=True))
    require(session.complete)
    return tuple(results)
