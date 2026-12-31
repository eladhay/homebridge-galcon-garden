"""Only observations. No network operations, automatic imports or writes.

Each calibration is scoped to one model and to the shapes it has seen.
An unknown pattern is never a disabled program.
"""
if __package__:
    from .schedule_evidence import _pair
else:
    from schedule_evidence import _pair


def _expect(condition, reason):
    if not condition:
        raise ValueError(reason)


def cycle_days_estimate(samples):
    """Keep the terminal comparison limited to the interval."""
    return cycle_settings_estimate(samples)['days']


def cycle_settings_estimate(samples):
    """Estimate four stored fields for the observed GL7001A Cyclic shape.

    The owner must check Cyclic and days in the app independently. Matching
    samples cannot establish the active mode, unit, first start or freshness.
    Delay is the stored Start in value. Its behavior at rollover is unknown.
    """
    frame = _pair(samples)
    _expect(frame[0] == 0 and 1 <= frame[1] <= 59, 'unknown-duration')
    _expect(frame[2] == 0 and frame[3:9] == bytes((255, 0)) * 3, 'unknown-rows')
    # The retained fourth row and extension agreed in every supported sample.
    # Require the duplicate hour and the exact observed delay/interval pairs.
    _expect(0 < frame[9] < 24 and frame[10] == 0 and frame[14] == frame[9], 'unknown-start')
    _expect((frame[11], frame[12]) in ((0, 3), (1, 3), (1, 4), (1, 6)) and
            frame[13] == 0 and frame[15:] == bytes(5), 'unknown-extension')
    return dict(days=frame[12], delay=frame[11], at='%02d:00' % frame[14], minutes=frame[1])


def cycle_counter_observation(samples):
    """Recognize only the short, whole-hour shape seen after a Cyclic run.

    A stored counter of three is not a date or a new editable reference.
    Keep it out of cycle_settings_estimate and day interval comparisons.
    """
    frame = _pair(samples)
    hour = frame[9]
    _expect(1 <= hour <= 23 and frame == bytes(
        [0, 1, 0] + [255, 0] * 3 + [hour, 0, 3, 3, 0, hour] + [0] * 5
    ), 'unknown-cycle-counter')
    return frame[11]


def weekly_estimate(samples, *, day_bits):
    """Interpret matching replies from a known weekly configuration.

    Use the order returned by weekday_bits on the same model. The supported
    shape has one active start. A match does not prove the timer is current.
    """
    return weekly_observation(_pair(samples), day_bits=day_bits)


def weekly_observation(frame, *, day_bits, start_counts=(1,)):
    """Return a candidate. Day index zero means Sunday, independent of bit order.

    Day positions come from an independently checked observation set. Start
    offsets are preserved without assuming that the app cannot reorder rows.
    This version supports unambiguous durations under an hour only.
    """
    _expect(type(frame) is bytes and len(frame) == 20, 'program-length')
    _expect(frame[11:] == bytes(9), 'unknown-extension')
    _expect(frame[0] == 0 and 0 < frame[1] < 60, 'unknown-duration')
    _expect(type(day_bits) is tuple and len(day_bits) == 7 and
            all(type(i) is int for i in day_bits) and set(day_bits) == set(range(7)),
            'unknown-weekday-order')
    _expect(0 < frame[2] < 128, 'unknown-days-or-mode')
    _expect(type(start_counts) is tuple and all(type(n) is int and 1 <= n <= 4
                                               for n in start_counts), 'unknown-start-count')
    days = [day for day, bit in enumerate(day_bits) if frame[2] & (1 << bit)]
    starts = []
    active = []
    for offset in (3,5,7,9):
        hour, minute = frame[offset:offset + 2]
        if (hour,minute) == (255,0):
            starts.append(None)
            continue
        _expect(hour < 24 and minute < 60, 'unknown-start')
        starts.append('%02d:%02d' % (hour,minute))
        active.append(hour * 60 + minute)
    _expect(active and len(active) in start_counts, 'unknown-start-count')
    events = sorted(d * 1440 + at for d in days for at in active)
    _expect(all(end - start >= frame[1] for start, end in
                zip(events, events[1:] + [events[0] + 10080])), 'overlap')
    return dict(mode='weekly', days=days, starts=starts, minutes=frame[1])
