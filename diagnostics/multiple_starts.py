"""Offline evidence from previously captured weekly records. No device operations."""
from typing import NamedTuple, Tuple

if __package__:
    from .calendar_reader import weekly_observation
    from .schedule_evidence import _entries, _require, _restore
else:
    from calendar_reader import weekly_observation
    from schedule_evidence import _entries, _require, _restore


class Evidence(NamedTuple):
    status: str
    reason: str
    hypotheses: Tuple[str, ...]


_OFFSETS = (3, 5, 7, 9)


def _label(value):
    _require(type(value) is tuple and len(value) == 2, 'Expected a row and clock time')
    row, clock = value
    _require(type(row) is int and 1 <= row <= 4, 'Invalid row')
    _require(type(clock) is tuple and len(clock) == 2 and all(type(n) is int for n in clock)
             and 0 <= clock[0] < 24 and 0 <= clock[1] < 60, 'Invalid clock time')
    return row, clock


def _labels(value):
    _require(type(value) is tuple and len(value) == 2, 'Expected two app rows')
    a, b = sorted(_label(row) for row in value)
    _require(a[0] != b[0] and a[1] != b[1], 'Expected distinct rows and times')
    return a, b


def _matches(frame, labels, offsets):
    occupied = tuple(offsets[row-1] for row, _ in labels)
    times = tuple(clock for _, clock in labels)
    ordered = tuple(sorted(times))
    models = {
        'preserved': (occupied, times),
        'sorted_rows': (occupied, ordered),
        'compact_rows': (offsets[:2], times),
        'compact_sorted_rows': (offsets[:2], ordered),
    }
    # A nonstandard calibration can separate physical order from app order.
    # Avoid counting models that are identical for every possible pair of rows.
    if offsets != _OFFSETS:
        models['sorted_offsets'] = (sorted(occupied), ordered)
    if offsets[:2] != _OFFSETS[:2]:
        models['compact_offsets'] = (_OFFSETS[:2], times)
        models['compact_sorted_offsets'] = (_OFFSETS[:2], ordered)
    return {name for name, (slots, clocks) in models.items()
            if all(tuple(frame[i:i+2]) == clock for i, clock in zip(slots, clocks))}


def compare_two_starts(original, original_row, wall_time, observations, check, restored,
                       *, day_bits, row_offsets):
    """Compare two enabled starts against a restored single-start weekly baseline.

    Supply the calibrated weekday bits and the four single-start byte offsets
    in app row order. Each observation and the held-out check is (labels, pair).
    Labels are two (row, (hour, minute)) tuples. Each pair contains matching
    20-byte samples. The caller establishes the app mode and capture provenance.

    Rows are one-based. Sorting orders starts by clock time. Compaction uses
    the first two positions, in app order or physical offset order as named.
    Both the observations and the check must independently distinguish the same
    model. A candidate establishes neither freshness nor safe program changes.
    """
    baseline = _restore(original, restored)
    _require(type(row_offsets) is tuple and len(row_offsets) == 4 and
             all(type(n) is int for n in row_offsets) and set(row_offsets) == set(_OFFSETS),
             'Invalid row calibration')
    _label((original_row, wall_time))
    weekly_observation(baseline, day_bits=day_bits)
    start = row_offsets[original_row-1]
    _require(tuple(baseline[start:start+2]) == wall_time, 'Original start does not match')

    rows = [(_labels(label), frame) for label, frame in _entries(observations)]
    label, frame = next(_entries([check]))
    held = (_labels(label), frame)
    _require(all(held[0] != prior and held[1] != record for prior, record in rows),
             'Use a distinct check label and record')
    matches = []
    for labels, record in rows + [held]:
        if record[:3] != baseline[:3] or record[11:] != baseline[11:]:
            return Evidence('inconclusive', 'other-fields', ())
        try:
            weekly_observation(record, day_bits=day_bits, start_counts=(2,))
        except ValueError as error:
            reason = 'overlap' if str(error) == 'overlap' else 'unsupported'
            return Evidence('inconclusive', reason, ())
        fits = _matches(record, labels, row_offsets)
        if not fits:
            return Evidence('inconclusive', 'unsupported', ())
        matches.append(fits)

    independent = matches.pop()
    initial = set.intersection(*matches)
    if not initial & independent:
        return Evidence('inconclusive', 'disagreement', ())
    if len(initial) != 1 or len(independent) != 1:
        return Evidence('inconclusive', 'ambiguous', tuple(sorted(initial | independent)))
    return Evidence('candidate', 'independent-match', tuple(initial))
