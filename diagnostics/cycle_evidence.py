"""Compare paired observations offline. No decoding, device access or writes.

The caller records the app mode, field labels, units and isolated changes. Equal
frames alone cannot establish mode, freshness or a safe write format.
"""
from typing import NamedTuple, Optional

if __package__:
    from .schedule_evidence import WEEK, _entries, _pair, _require, _restore
else:
    from schedule_evidence import WEEK, _entries, _pair, _require, _restore


class Entry(NamedTuple):
    changed_at_entry: tuple
    unchanged_throughout: tuple
    fixed_entry_changes: tuple
    varying_in_cycle: tuple


class Comparison(NamedTuple):
    status: str
    direct_offset: Optional[int]
    changed_offsets: tuple


def _diff(a, b):
    return tuple(i for i in range(20) if a[i] != b[i])


def cycle_entry(weekly, cyclic, restored_weekly, *, observations=()):
    """Compare entry and optionally other cyclic pairs to a recovered weekly pair.

    Fixed changes require a second distinct cyclic observation. They need
    not be mode flags. Varying offsets include any that first changed later.
    """
    baseline = _restore(weekly, restored_weekly)
    first = _pair(cyclic)
    _require(type(observations) in (list, tuple) and len(observations) <= 24,
             'Invalid cyclic observations')
    changed = _diff(baseline, first)
    varying = set()
    for pair in observations:
        varying.update(_diff(first, _pair(pair)))
    fixed = tuple(i for i in changed if i not in varying) if varying else ()
    same = tuple(i for i in range(20) if i not in changed and i not in varying)
    return Entry(changed, same, fixed, tuple(sorted(varying)))


def cycle_field(field, cyclic, label, edits, restored_cyclic, *, check=None, weekday_codes=None):
    """Test one field against a recovered cyclic baseline, using (label, pair) edits.

    Keep interval_days and interval_hours positive and in the same units.
    OFF has no numeric interpretation here. A relative start_in_days delay
    can be zero. The comparison tests one byte. Device limits remain unknown.
    Use hour and minute for clock components. The separate start_weekday
    hypothesis accepts names from WEEK and optional ordinal codes in Sun
    to Sat order. Without those codes only changes are reported.

    For start_at_enabled supply one opposite Boolean and no check. A single
    changed byte is reported as isolated with no direct encoding inferred.

    A check must use a new label. Offsets follow input order, check last.
    Even a checked match applies only to the observations supplied.
    """
    baseline = _restore(cyclic, restored_cyclic)
    _require(type(field) is str and field in ('interval_days', 'interval_hours', 'hour', 'minute',
                                               'start_weekday', 'start_in_days', 'start_at_enabled'),
             'Invalid field')
    if weekday_codes is not None:
        _require(field == 'start_weekday' and type(weekday_codes) is tuple and
                 len(weekday_codes) == 7 and all(type(n) is int for n in weekday_codes) and
                 sorted(weekday_codes) in (list(range(7)), list(range(1, 8))),
                 'Invalid weekday hypothesis')

    def code(value):
        if field == 'start_at_enabled':
            _require(type(value) is bool, 'Expected a Boolean switch label')
            return None
        if field == 'start_weekday':
            _require(type(value) is str and value in WEEK, 'Invalid weekday')
            return None if weekday_codes is None else weekday_codes[WEEK.index(value)]
        bounds = {'hour': (0, 23), 'minute': (0, 59), 'start_in_days': (0, 255)}
        low, high = bounds.get(field, (1, 255))
        _require(type(value) is int and low <= value <= high, 'Invalid numeric label')
        return value

    original = code(label)
    rows = list(_entries(edits))
    if field == 'start_at_enabled':
        _require(len(rows) == 1 and check is None, 'Expected one switch observation')
    if check is not None:
        rows.extend(_entries([check]))
    values = [code(name) for name, _ in rows]
    _require(all(name != label for name, _ in rows), 'Expected a different label')
    if check is not None:
        _require(all(name != check[0] for name, _ in rows[:-1]), 'Use a new check label')
    changes = tuple(_diff(baseline, record) for _, record in rows)
    if not any(changes):
        return Comparison('unchanged', None, changes)
    if any(len(offsets) > 1 for offsets in changes):
        return Comparison('coupled', None, changes)
    if len(set(changes)) != 1:
        return Comparison('inconsistent', None, changes)
    if field == 'start_at_enabled':
        return Comparison('isolated', None, changes)
    index = changes[0][0]
    if baseline[index] != original or any(row[index] != value
                                          for (_, row), value in zip(rows, values)):
        return Comparison('unexplained', None, changes)
    return Comparison('checked' if check is not None else 'candidate', index, changes)


def cycle_trial(weekly, cyclic, restored_cyclic, restored_weekly, *,
                field, label, edit, check, weekday_codes=None):
    """Assess a single app setting only after both program restores match.

    Require two distinct edits except for the binary start_at_enabled field.
    Use check=None for that switch and retain both full restorations. Every
    cyclic step must differ from Weekly. No change identifies a mode flag.
    """
    baseline = _restore(weekly, restored_weekly)
    first = _restore(cyclic, restored_cyclic)
    if check is None:
        _require(type(field) is str and field == 'start_at_enabled', 'Missing independent check')
    rows = (edit,) if check is None else (edit, check)
    observations = [frame for _, frame in _entries(rows)]
    _require(all(frame != baseline for frame in (first, *observations)),
             'A cyclic sample is indistinguishable from Weekly')
    entry = cycle_entry(weekly, cyclic, restored_weekly,
                        observations=[samples for _, samples in rows])
    result = cycle_field(field, cyclic, label, [edit], restored_cyclic,
                         check=check, weekday_codes=weekday_codes)
    return entry, result


def _match_trial(frame, weekly, cyclic, restored_cyclic, restored_weekly,
                 field, label, edit, check):
    _, result = cycle_trial(weekly, cyclic, restored_cyclic, restored_weekly,
                            field=field, label=label, edit=edit, check=check)
    setting = 'delay' if field == 'start_in_days' else 'interval'
    _require(result.status == 'checked', f'{setting.capitalize()} is not confirmed by this trial')
    for name, known in _entries([(label, cyclic), edit, check]):
        if frame == known:
            return field, name
    raise ValueError(f'Unrecognized {setting} record')


def match_interval(samples, *, weekly, cyclic, restored_cyclic, restored_weekly,
                   field, label, edit, check):
    """Match a new pair against three app-labelled intervals on the same timer.

    The caller supplies the unit from the app and both baseline restorations.
    Return only the matching label and unit. A different delay, a rollover,
    a new interval or any other untested record must remain unidentified.
    This comparison cannot determine which program is active or when it runs.
    """
    frame = _pair(samples)
    _require(type(field) is str and field in ('interval_days', 'interval_hours'),
             'Choose one app interval unit')
    return _match_trial(frame, weekly, cyclic, restored_cyclic, restored_weekly,
                        field, label, edit, check)


def match_delay(samples, *, weekly, cyclic, restored_cyclic, restored_weekly,
                field, label, edit, check):
    """Match a full pair to an observed start_in_days delay on the same timer.

    Supply the app field and both restorations. Zero days is a valid label.
    A match identifies only the observed label, never the next start date.
    """
    frame = _pair(samples)
    _require(type(field) is str and field == 'start_in_days', 'Expected start_in_days')
    return _match_trial(frame, weekly, cyclic, restored_cyclic, restored_weekly,
                        field, label, edit, check)


class CyclicPicker(NamedTuple):
    """All app controls observed together at one GL7001A Cyclic save."""
    every: int
    unit: str
    start_in_days: int
    start_at_enabled: bool
    hour: int
    minute: int
    duration_minutes: int


def _check_picker(picker):
    # Restrict this comparison to the reported picker and non-overlapping drafts.
    _require(type(picker) is CyclicPicker and picker.start_at_enabled is True and
             type(picker.unit) is str and picker.unit in ('hours', 'days'),
             'Expected a complete Cyclic picker with Start at enabled')
    for value, low, high in ((picker.every, 3, 12), (picker.start_in_days, 0, 6),
                             (picker.hour, 0, 23), (picker.minute, 0, 59),
                             (picker.duration_minutes, 1, 1439)):
        _require(type(value) is int and low <= value <= high, 'Invalid picker setting')
    _require(picker.unit == 'days' or picker.duration_minutes < picker.every * 60,
             'Duration must be shorter than the interval')


def match_picker(samples, *, weekly, restored_weekly, steps):
    """Match a full pair to an observed interval or delay on this GL7001A.

    Supply a (CyclicPicker, pair) for the baseline, edit, distinct check
    and return. Only Every or Start in may vary. The unit comes from the
    app labels. A match establishes neither active mode nor next start.
    """
    _require(type(steps) in (list, tuple) and len(steps) == 4,
             'Expected baseline, edit, independent check and return')
    for picker, _ in _entries(steps):
        _check_picker(picker)
    (base, first), edit, check, (restored, last) = steps
    _require(restored == base, 'Picker settings were not restored')
    control = 'every' if base.every != edit[0].every else 'start_in_days'
    field = 'interval_' + base.unit if control == 'every' else control

    def observation(step):
        picker, pair = step
        value = getattr(picker, control)
        _require(picker == base._replace(**{control: value}), 'Other picker settings changed')
        return value, pair

    return _match_trial(_pair(samples), weekly, first, last, restored_weekly, field,
                        getattr(base, control), observation(edit), observation(check))


def _series(unit, rows, weekly, restored_weekly):
    _require(type(rows) in (list, tuple) and len(rows) == 4,
             'Expected baseline, edit, independent check and return')
    for row in rows:
        _require(type(row) is tuple and len(row) == 3 and
                 type(row[0]) is str and row[0] == unit and
                 type(row[1]) is int and 1 <= row[1] <= 255,
                 'Expected an explicit unit and a positive byte count')
    first, edit, check, last = rows
    _require(first[1] == last[1], 'Count label changed on return')
    _, result = cycle_trial(weekly, first[2], last[2], restored_weekly,
                            field='interval_' + unit, label=first[1],
                            edit=edit[1:], check=check[1:])
    _require(result.status == 'checked', 'Expected one direct interval position')
    return result.direct_offset, {count: _pair(samples) for _, count, samples in rows}


def split_intervals(*, weekly, restored_weekly, days, hours):
    """Test the hypothesis that each unit has a separate, zero-when-unused byte.

    Each trial supplies four (unit, count, pair) tuples. Compare records with
    the same count across units. Return offsets in days, hours order only
    when the count moves between them and the other 18 bytes agree.
    """
    d, daily = _series('days', days, weekly, restored_weekly)
    h, hourly = _series('hours', hours, weekly, restored_weekly)
    _require(d != h and daily.keys() == hourly.keys(),
             'Expected distinct positions and identical sets of counts')
    for count, day in daily.items():
        hour = hourly[count]
        _require(day[h] == hour[d] == 0 and set(_diff(day, hour)) == {d, h},
                 'The two records do not isolate the interval unit')
    return d, h


def match_split_interval(samples, *, weekly, restored_weekly, days, hours):
    """Return the app unit and count only for a complete observed record."""
    frame = _pair(samples)
    split_intervals(weekly=weekly, restored_weekly=restored_weekly, days=days, hours=hours)
    for series in (days, hours):
        for unit, count, known in series:
            if frame == _pair(known):
                return unit, count
    raise ValueError('Unrecognized interval record')
