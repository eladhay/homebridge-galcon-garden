"""Source-only receipt study. Nothing here polls a timer or grants control.

Construct one instance per independently checked controller and Weekly slot.
Supply each refresh attempt in original order. A missing or failed attempt is
an input (None), never an invitation to reuse or silently skip a reading.
"""
from typing import NamedTuple, Optional

if __package__:
    from .program_window import _integer, _validate
else:
    from program_window import _integer, _validate


class Reading(NamedTuple):
    phase: str
    seconds: Optional[int] = None


def _need(valid):
    if not valid:
        raise ValueError('inconclusive')


class WeeklyProgress:
    """Replay as each reading arrives, without the completed window or later rows.

    All times are whole UTC seconds. The caller checks source, clock, freshness
    and original plan independently. A numbered attempt can supply the time at
    which its request began. Old receipt-only logs cannot prove a fresh end.
    The study keeps no public last reading, clock, identifier or raw packet.
    """
    def __init__(self, start, duration):
        _need(_integer(start, 0, 2**53 - 1 - 86400) and start % 60 == 0 and
              _integer(duration, 120, 10800) and duration % 60 == 0)
        self._start, self._duration = start, duration
        self._finish = start + duration
        self._number = 0
        self._closed = False
        self._last_at = self._last_left = self._idle = None
        self._early = self._late = None

    def add_frame(self, attempt, at, frame, *, began=None):
        """Same offline test with an already refreshed, seven-byte reply.

        Byte 5 was not in the observation logs. It cannot identify a mode.
        Ambiguous 60-second encodings are outside this study.
        """
        if self._closed:
            raise ValueError('closed')
        if not (type(frame) is bytes and len(frame) == 7 and
                frame[2] < 24 and frame[3] < 60 and frame[4] < 60):
            self._closed = True
            raise ValueError('frame')
        sample = dict(at=at, tag=tuple(frame[:2]),
                      seconds=(60 * frame[2] + frame[3]) * 60 + frame[4],
                      reservedZero=frame[6] == 0)
        return self.add(attempt, sample, began=began)

    def add(self, attempt, sample, *, began=None):
        """Return just this receipt's result. Any rejection ends this series."""
        if self._closed:
            raise ValueError('closed')
        self._closed = True
        _need(_integer(attempt, 1, 32) and attempt == self._number + 1)
        at, tag, left = _validate(sample)
        if began is not None:
            _need(_integer(began, 0, at) and
                  (self._last_at is None or began >= self._last_at))
        if self._last_at is None:
            _need(self._start - 600 <= at < self._start and
                  (tag, left) == ((88, 0), 0))
            self._idle = at
            result = Reading('baseline', 0)
        elif at >= self._finish:
            _need(self._number >= 4 and at - self._last_at >= 3 and
                  (tag, left) == ((88, 0), 0) and
                  self._late <= at <= self._finish + 600)
            if began is None:
                return Reading('idle-receipt')
            # Equal whole seconds cannot put the request after the finish.
            _need(began > max(self._finish, self._late))
            return Reading('idle', 0)
        else:
            _need(self._start <= at and (began is None or began >= self._start))
            _need(tag == (89, 0) and 0 < left <= self._duration)
            if self._early is None:
                _need(at - self._last_at >= 3)
                self._early = self._late = at + left
            else:
                _need(at - self._last_at >= 30 and left < self._last_left)
                self._early = min(self._early, at + left)
                self._late = max(self._late, at + left)
            _need(abs(at + left - self._finish) <= 30 and self._late - self._early <= 5)
            _need(self._early - self._duration >= self._idle - 5)
            result = Reading('pending') if attempt < 4 else Reading('estimate', left)
        self._last_at, self._last_left, self._number = at, left, attempt
        self._closed = False
        return result
