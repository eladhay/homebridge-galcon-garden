"""Offline evidence checks for a single GL7001A. No device access or writes.

A sample is a tuple of two matching replies, each 20 bytes. The caller
collects each pair separately and supplies the setting observed in the app.
The results describe only the records tested. They never establish freshness.
"""

WEEK = ('Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat')


def _require(condition, reason):
    if not condition:
        raise ValueError(reason)


def _pair(value):
    _require(type(value) is tuple and len(value) == 2 and
             all(type(v) is bytes and len(v) == 20 for v in value),
             'Two 20-byte records required')
    _require(value[0] == value[1], 'Samples disagree')
    return value[0]


def _restore(original, restored):
    frame = _pair(original)
    _require(_pair(restored) == frame, 'Original program has not been restored')
    return frame


def _entries(rows):
    _require(type(rows) in (tuple, list) and 1 <= len(rows) <= 24, 'Invalid observations')
    for row in rows:
        _require(type(row) is tuple and len(row) == 2, 'Missing label or sample pair')
        yield row[0], _pair(row[1])


def field_offset(original, original_value, edits, restored):
    """Locate one directly encoded integer that changed in isolation.

    Useful for testing an hour, minute or interval. Encodings such as packed
    flags, scaled intervals and changes coupled to another field are rejected.
    This is a comparison, never a general decoder or a write authorization.
    """
    baseline = _restore(original, restored)
    _require(type(original_value) is int and 0 <= original_value <= 255, 'Invalid baseline label')
    found = None
    for value, frame in _entries(edits):
        _require(type(value) is int and 0 <= value <= 255 and value != original_value,
                 'Expected a different whole number')
        offsets = [i for i in range(20) if frame[i] != baseline[i]]
        _require(len(offsets) == 1, 'Expected an isolated change')
        index = offsets[0]
        _require((found is None or index == found) and
                 baseline[index] == original_value and frame[index] == value,
                 'Direct encoding does not match')
        found = index
    return found


def _weekset(days):
    _require(type(days) in (list, tuple) and 0 < len(days) < 7 and
             all(type(d) is str and d in WEEK for d in days) and
             len(set(days)) == len(days), 'Invalid weekday subset')
    return frozenset(days)


def weekday_bits(original, edits, check, restored):
    """Infer seven bit positions, ordered Sun to Sat, with a held-out check.

    Caller must confirm Weekly and all days in the original app screen.
    Only test the specific all-days pattern at offset 2. Treat every other
    field as opaque and require it to remain unchanged.
    """
    baseline = _restore(original, restored)
    _require(baseline[2] == 0x7f, 'Expected all seven bits')
    def sample(days, frame):
        _require(frame[:2] == baseline[:2] and frame[3:] == baseline[3:],
                 'Another field changed')
        chosen = _weekset(days)
        value = frame[2]
        _require(0 < value < 0x7f and bin(value).count('1') == len(chosen),
                 'Unexpected weekday mask')
        return chosen, value

    rows = [sample(d, f) for d, f in _entries(edits)]
    day_patterns = [tuple(day in selected for selected, _ in rows) for day in WEEK]
    bit_patterns = [tuple(bool(mask & (1 << i)) for _, mask in rows) for i in range(7)]
    _require(len(set(day_patterns)) == 7, 'Weekdays not distinguishable')
    _require(set(day_patterns) == set(bit_patterns), 'Bit patterns do not match')
    order = tuple(bit_patterns.index(pattern) for pattern in day_patterns)

    selected, actual = sample(*next(_entries([check])))
    _require(all(selected != previous for previous, _ in rows), 'Use a new subset for verification')
    _require(actual == sum(1 << i for day, i in zip(WEEK, order) if day in selected),
             'Independent check disagrees')
    return order


def start_row_offsets(original, original_row, wall_time, edits, check, restored):
    """Locate one enabled start as it moves among the four app rows.

    The observations are from Weekly with one fixed (hour, minute) throughout.
    Use two other rows as edits. The remaining row must then use the last
    unclaimed pair. This makes no prediction for multiple simultaneous rows.
    """
    baseline = _restore(original, restored)
    _require(baseline[0] == 0 and 1 <= baseline[1] <= 59 and
             0 < baseline[2] < 128 and baseline[11:] == bytes(9),
             'Unknown weekly shape')
    _require(type(wall_time) is tuple and len(wall_time) == 2 and
             all(type(n) is int for n in wall_time) and
             0 <= wall_time[0] < 24 and 0 <= wall_time[1] < 60,
             'Expected one clock time')
    active, off = bytes(wall_time), bytes((255, 0))
    positions = (3, 5, 7, 9)

    def position(row, frame):
        _require(type(row) is int and 1 <= row <= 4, 'Invalid start number')
        _require(frame[:3] == baseline[:3] and frame[11:] == baseline[11:],
                 'Other settings changed')
        pairs = [frame[i:i+2] for i in positions]
        _require(pairs.count(off) == 3 and pairs.count(active) == 1,
                 'Expected the same single enabled time')
        return positions[pairs.index(active)]

    order = {original_row: position(original_row, baseline)}
    for row, frame in _entries(edits):
        offset = position(row, frame)
        _require(row not in order and offset not in order.values(), 'Repeated row or position')
        order[row] = offset
    _require(len(order) == 3, 'Use two edits before the independent check')
    predicted, = set(positions).difference(order.values())
    row, frame = next(_entries([check]))
    observed = position(row, frame)
    _require(row not in order and observed == predicted, 'Independent row check disagrees')
    order[row] = predicted
    return tuple(order[i] for i in range(1, 5))
