"""Compare two finite Rain Off trials in memory.

The caller supplies separate observations of the same timer in order and
transcribes the same finite day count from the app in each trial. The bytes
cannot establish independence, freshness, expiry or a skipped irrigation.
"""
from typing import NamedTuple


class Comparison(NamedTuple):
    outcome: str
    program_offsets: tuple
    status_offsets: tuple


def _pair(pair, size):
    if (type(pair) is not tuple or len(pair) != 2 or
            any(type(frame) is not bytes or len(frame) != size for frame in pair)):
        raise ValueError('Expected two complete records')
    if pair[0] != pair[1] or pair[0] in (bytes(size), b'\xff' * size):
        raise ValueError('Inconsistent or empty records')
    return pair[0]


def check_sample(sample, *, held):
    """Validate one (program pair, status pair) without returning either record."""
    if type(held) is not bool or type(sample) is not tuple or len(sample) != 2:
        raise ValueError('Expected an explicit stage and two sample pairs')
    _pair(sample[0], 20)
    status = _pair(sample[1], 7)
    if status[0] & 1 or any(status[2:5]):
        raise ValueError('Activity or countdown present')
    if not held and (status[:2] != bytes((88, 0)) or status[6] != 0):
        raise ValueError('Expected the observed unsuspended idle status')


def _offsets(frames):
    return tuple(i for i, column in enumerate(zip(*frames)) if len(set(column)) > 1)


def compare_hold(days, samples):
    """Compare baseline, hold and restoration twice. Offsets are zero-based.

    A repeatable difference only distinguishes the supplied observations.
    The day label is never inferred from a status byte or treated as its value.
    """
    if type(days) is not int or not 1 <= days <= 99:
        raise ValueError('Expected a finite day count from the app')
    if type(samples) not in (tuple, list) or len(samples) != 6:
        raise ValueError('Expected two complete trials')
    rows = tuple(samples)
    if len({id(row) for row in rows}) != 6:
        raise ValueError('Collect each stage separately')
    for i, row in enumerate(rows):
        check_sample(row, held=i in (1, 4))

    program = _offsets([row[0][0] for row in rows])
    statuses = [row[1][0] for row in rows]
    status = _offsets(statuses)
    if program:
        outcome = 'program_changed'
    elif any(statuses[i] != statuses[0] for i in (2, 3, 5)) or statuses[1] != statuses[4]:
        outcome = 'drift'
    elif not status:
        outcome = 'unchanged'
    elif status == (5,):
        # This position may vary with battery level. Its meaning is unconfirmed.
        outcome = 'battery_only'
    elif len(status) > 1:
        outcome = 'coupled'
    else:
        # Countdown positions were already checked for zero in all six stages.
        outcome = 'repeatable'
    return Comparison(outcome, program, status)
