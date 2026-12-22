"""Compare complete GL7001A records to labelled interval experiments.

Keep observations private. This checks the specific offset seen on one timer.
It is not a detector for the active mode or a general calendar decoder.
"""
if __package__:
    from .calendar_reader import weekly_estimate
    from .cycle_evidence import _check_picker, match_picker
    from .schedule_evidence import _entries, _pair, _require
else:
    from calendar_reader import weekly_estimate
    from cycle_evidence import _check_picker, match_picker
    from schedule_evidence import _entries, _pair, _require


def check_unit_label(picker, unit='days'):
    _check_picker(picker)
    _require(picker.unit == unit, 'Unexpected interval unit')


def check_weekly(pair):
    # Enforce the same narrow reference shape as the standalone Weekly reader.
    return weekly_estimate(pair, day_bits=tuple(range(7)))


def check_controls(weekly, picker, *, unit='days'):
    check_unit_label(picker, unit)
    plan = check_weekly(weekly)
    _require(picker.duration_minutes == plan['minutes'] and
             f'{picker.hour:02d}:{picker.minute:02d}' in plan['starts'],
             'Use the same duration and time as the Weekly reference')


def check_unit_reference(weekly):
    """Restrict the short trial to one start on a whole hour."""
    plan = check_weekly(weekly)
    _require(any(t and t.endswith(':00') for t in plan['starts']),
             'Expected one on-the-hour start')
    return plan


def check_unit_step(weekly, picker, unit, samples):
    """Test one labelled observation against a prediction, never infer a unit.

    The first 11 bytes match Weekly apart from the weekday mask. In the
    observed zero-delay comparison, only 12 and 13 exchanged the count.
    Both the time position and the hours hypothesis remain unconfirmed.
    """
    _check_transition(weekly, picker, unit, 0, samples)


def check_delay_step(weekly, picker, delay, samples):
    """Test the predicted delay for a fixed three-day interval."""
    _require(type(delay) is int and delay in (0, 1, 2), 'Unexpected delay')
    _check_transition(weekly, picker, 'days', delay, samples)


def _check_transition(weekly, picker, unit, delay, samples):
    check_unit_reference(weekly)
    check_controls(weekly, picker, unit=unit)
    _require(picker.start_in_days == delay and picker.every == 3,
             'Unexpected delay or count')
    original, frame = _pair(weekly), _pair(samples)
    _require(frame[:2] == original[:2] and frame[2] == 0 and
             frame[3:11] == original[3:11] and frame[11] == delay and
             frame[12] == (3 if unit == 'days' else 0) and
             frame[13] == (3 if unit == 'hours' else 0) and
             frame[14] == picker.hour and frame[15:] == original[15:],
             'The Cyclic prediction does not match')


def check_entry(weekly, picker, frame):
    """Admit only the observed transition from Weekly. Never guess a mode."""
    check_controls(weekly, picker)
    _require(type(frame) is bytes and len(frame) == 20, 'Expected one program record')
    original = _pair(weekly)
    # The weekday mask cleared, but the four Weekly rows were retained.
    # The day count must occur at the position isolated by the previous trial.
    # Do not infer anything else from the other bytes in the extension.
    _require(frame[:2] == original[:2] and frame[2] == 0 and frame[3:11] == original[3:11] and
             frame[12] == picker.every and frame[13] == 0 and frame[15:] == original[15:],
             'Outside the observed days comparison')


def compare_days(samples, picker, *, weekly, steps, restored_weekly):
    """Check one independently labelled pair against a completed trial.

    The caller must keep the same timer throughout. Labels come from the
    app. Never derive them from the samples. Only the tested count leaves
    the comparison. Equal records may be cached.
    """
    check_entry(weekly, picker, _pair(samples))
    _require(type(steps) in (tuple, list) and len(steps) == 4,
             'Expected a complete days comparison')
    for label, frame in _entries(steps):
        check_entry(weekly, label, frame)
    result = match_picker(samples, weekly=weekly, steps=steps,
                          restored_weekly=restored_weekly)
    _require(result == ('interval_days', picker.every) and
             all(label == picker for label, pair in steps if pair == samples),
             'Different app settings')
    return picker.every
