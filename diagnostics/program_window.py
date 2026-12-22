"""Compare a few refreshed status observations with one planned run, offline.

Inputs contain only receipt time in UTC seconds, the first two status bytes,
the reported countdown in seconds and whether the final reserved byte was zero.
The receiver checks the packet length, time fields and identity separately.
No transport, schedule decoder, permission to act or proof of physical flow.
"""
from typing import NamedTuple, Optional


class Evidence(NamedTuple):
    result: str
    points: int
    end_spread: Optional[int] = None
    difference: Optional[int] = None


def _integer(x, lower, upper):
    return type(x) is int and lower <= x <= upper


def _validate(item):
    if type(item) is not dict or set(item) != {'tag', 'at', 'seconds', 'reservedZero'}:
        raise ValueError('sample')
    tag = item['tag']
    if not (type(tag) in (list, tuple) and len(tag) == 2 and
            all(_integer(t, 0, 255) for t in tag) and
            _integer(item['seconds'], 0, 86400) and
            _integer(item['at'], 0, 2**53 - 1) and item['reservedZero'] is True):
        raise ValueError('fields')
    return (item['at'], tuple(tag), item['seconds'])


def compare_window(start, duration, samples):
    """Require idle on both sides, three spaced countdowns and stable timing.

    Accept an explicit start in epoch seconds and duration in seconds. A caller
    must keep the original order and reject failed or missing observations.
    The time tolerances are study criteria, never controller specifications.
    """
    if not (_integer(start, 0, 2**53 - 1 - 86400) and _integer(duration, 120, 86340)
            and duration % 60 == 0 and type(samples) in (tuple, list) and 5 <= len(samples) <= 32):
        raise ValueError('window')
    rows = [_validate(item) for item in samples]
    if any(a[0] >= b[0] for a, b in zip(rows, rows[1:])):
        raise ValueError('order')
    end = start + duration
    inside = [(at, tag, left) for at, tag, left in rows if start <= at < end]
    n = len(inside)
    if not (start - 600 <= rows[0][0] < start and end <= rows[-1][0] <= end + 600):
        return Evidence('missing-bookends', n)
    if any((tag, left) != ((88, 0), 0) for at, tag, left in rows if at < start or at >= end):
        return Evidence('unconfirmed-idle', n)
    if n < 3 or any(b[0] - a[0] < 30 for a, b in zip(inside, inside[1:])):
        return Evidence('insufficient-spacing', n)
    tags = {tag for _, tag, _ in inside}
    if (89, 1) in tags:
        return Evidence('manual-signature', n)
    if len(tags) != 1 or any(not tag[0] & 1 or not 0 < left <= duration for _, tag, left in inside):
        return Evidence('ambiguous-status', n)
    if any(b[2] >= a[2] for a, b in zip(inside, inside[1:])):
        return Evidence('no-progress', n)
    # A single frozen or drifting reading invalidates the comparison.
    ends = [at + left for at, _, left in inside]
    spread = max(ends) - min(ends)
    if spread > 5:
        return Evidence('inconsistent-end', n, spread)
    difference = sorted(ends)[len(ends)//2] - end
    if max(ends) > min(at for at, _, _ in rows if at >= end) + 5:
        return Evidence('early-idle', n, spread, difference)
    if min(ends) - duration < max(at for at, _, _ in rows if at < start) - 5:
        return Evidence('late-idle', n, spread, difference)
    if max(abs(t-end) for t in ends) > 30:
        return Evidence('clock-offset', n, spread, difference)
    return Evidence('timing-consistent', n, spread, difference)


def rehearsal_trace(start, duration, samples):
    """Return elapsed and remaining seconds only for an offline Homebridge test.

    The two-byte pattern is a hypothesis. Validate an entire completed
    window before producing any points. Never classify a live sample.
    """
    result = compare_window(start, duration, samples)
    if (duration > 10800 or result.result != 'timing-consistent' or
            result.points + 2 != len(samples) or
            any(tuple(row['tag']) != (89, 0) for row in samples[1:-1])):
        raise ValueError('unconfirmed trace')
    # Keep GETs outside the in-memory valve's three-second snapshot and
    # require an actual idle receipt after every projected expiry.
    if (any(b['at'] - a['at'] < 3 for a, b in zip(samples, samples[1:])) or
            any(row['at'] + row['seconds'] > samples[-1]['at'] for row in samples[1:-1])):
        raise ValueError('unconfirmed expiry')
    return [(row['at'] - samples[0]['at'], row['seconds']) for row in samples]


def compare_repeat(first_start, first, next_start, second, duration):
    """Compare two completed Weekly occurrences at the same unchanged UTC time.

    Supply independent logs from the same timer and slot. Exclude clock
    changes and manual overrides before comparison. This offline check cannot
    establish provenance, classify an individual packet or authorize commands.
    """
    if (not all(_integer(t, 0, 2**53 - 1) and t % 60 == 0
                for t in (first_start, next_start)) or
            next_start <= first_start or (next_start - first_start) % 86400):
        raise ValueError('different weekly slot')

    def active(start, rows):
        rehearsal_trace(start, duration, rows)
        return [(row['at'] - start, row['seconds']) for row in rows[1:-1]]

    a, b = active(first_start, first), active(next_start, second)
    # Each trace already decreases strictly. Matching the entire shorter
    # countdown is inconclusive even when individual receipt times jitter.
    left_a, left_b = {left for _, left in a}, {left for _, left in b}
    if left_a <= left_b or left_b <= left_a:
        raise ValueError('duplicate countdown')
    offsets = sorted(at + left - duration for at, left in a + b)
    spread = offsets[-1] - offsets[0]
    if spread > 5:
        return Evidence('repeat-disagrees', len(offsets), spread)
    return Evidence('repeat-consistent', len(offsets), spread, offsets[len(offsets)//2])
