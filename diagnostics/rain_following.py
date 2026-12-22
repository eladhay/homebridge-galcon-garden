"""Offline comparison of the first Weekly run after an observed release.

The trusted collector supplies the original review.following() scope, two
independent program pairs bracketing the run, and a complete Weekly timing
recording from that same timer. Neither a receipt nor matching records can
establish origin, uninterrupted suppression, the cause of release, automatic
operation or water flow. No result grants control or schedules anything.
"""
from datetime import datetime
import json
import re
from typing import NamedTuple
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

if __package__:
    from .calendar_reader import weekly_estimate
    from .program_window import Evidence, compare_window
    from .schedule_evidence import _pair
    from .weekly_timing import analyze
else:
    from calendar_reader import weekly_estimate
    from program_window import Evidence, compare_window
    from schedule_evidence import _pair
    from weekly_timing import analyze


def _require(valid):
    if not valid:
        raise ValueError('Unconfirmed following run')


def _check_scope(scope, observed):
    _require(type(scope) is dict and
             set(scope) == {'program', 'target', 'until', 'releasedBy', 'following'})
    program = scope['program']
    _require(type(program) is dict and set(program) == {'mode', 'zone', 'minutes', 'plan'})
    _require(program['mode'] == 'weekly' and type(program['minutes']) is int and
             program['minutes'] == observed['minutes'] == 15)
    plan = program['plan']
    _require(type(plan) is dict and set(plan) == {'days', 'starts'} and
             type(plan['days']) is list and all(type(d) is int for d in plan['days']) and
             sorted(plan['days']) == observed['days'] and plan['starts'] == observed['starts'])
    zone = program['zone']
    _require(type(zone) is str and len(zone) <= 64 and
             re.fullmatch(r'UTC|[a-zA-Z_]+(?:/[a-zA-Z0-9_+-]+){1,2}', zone))
    try:
        tz = ZoneInfo(zone)
    except (ZoneInfoNotFoundError, OSError) as exc:
        raise ValueError('Unconfirmed program zone') from exc

    target, until, released, following = (scope[k] for k in
                                          ('target', 'until', 'releasedBy', 'following'))
    # Same supported years as the planner. Keep millisecond boundaries through
    # the release check, including clock disagreement in the original review.
    _require(all(type(n) is int and 946684800000 <= n < 4102444800000
                 for n in (target, until, released, following)))
    _require(target % 60000 == following % 60000 == 0 and
             target + 900000 <= until <= released < following and until - target < 3*86400000)

    # Only compare the original single row and its immediate successor.
    # Decline an ambiguous minute or a changed offset between these runs.
    at = next(t for t in observed['starts'] if t is not None)
    first, second = (datetime.fromtimestamp(n//1000, tz) for n in (target, following))
    for dt in (first, second):
        _require(dt.strftime('%H:%M') == at and dt.isoweekday() % 7 in observed['days'])
        _require(dt.replace(fold=0).utcoffset() == dt.replace(fold=1).utcoffset() ==
                 first.utcoffset() == datetime.fromtimestamp(dt.timestamp()+900, tz).utcoffset())
    gap = (second.date() - first.date()).days
    _require(1 <= gap <= 7 and all((first.isoweekday()+n) % 7 not in observed['days']
                                   for n in range(1, gap)))
    return following // 1000, released


def compare_following(scope, raw, receipt, *, before, after):
    """Return only timing consistency for a 15-minute, single-start Weekly plan.

    Each program pair is a separate tuple of two complete 20-byte replies.
    Keep unsuccessful attempts in the trace. ValueError means inconclusive.
    """
    observed = weekly_estimate(before, day_bits=tuple(range(7)))
    _require(before is not after and _pair(after) == before[0])
    start, released = _check_scope(scope, observed)
    # Validate the complete canonical capture and both clocks before looking
    # at any individual mark. A late offset can move the first request earlier.
    checked = analyze(start, raw, receipt)
    records = [json.loads(line) for line in raw.splitlines()]
    earliest = min(wall-tick for row in records for wall, tick in row['marks'].values())
    _require(records[0]['marks']['began'][1] + earliest > released)
    samples = [dict(at=check.at, tag=row['tag'], seconds=row['seconds'],
                    reservedZero=row['reservedZero']) for check, row in zip(checked, records)]
    result = compare_window(start, 900, samples)
    _require(result.result == 'timing-consistent')
    return result


class NearExpiry(NamedTuple):
    readings: str
    following: Evidence


def compare_near_expiry(observed, raw, receipt, *, before, after):
    """Check a trusted nearExpiry() handoff and the following Weekly trace.

    The one-minute windows are study criteria. Only the two point observations
    are described. They cannot determine when or why the hold ended.
    """
    fields = ('heldFrom', 'heldThrough', 'unheldFrom', 'unheldThrough')
    if type(observed) is not dict or set(observed) != {'scope', *fields}:
        raise ValueError('Missing near-expiry readings')
    scope = observed['scope']
    if (type(scope) is not dict or type(scope.get('until')) is not int
            or type(scope.get('target')) is not int):
        raise ValueError('Missing run or expiry')
    until = scope['until']
    if not all(type(observed[k]) is int for k in fields):
        raise ValueError('Invalid observation times')
    first, held, second, unheld = (observed[k] for k in fields)
    if not (until - 60_000 <= first <= held < until <= second <= unheld < until + 60_000
            and unheld == scope.get('releasedBy')):
        raise ValueError('Readings outside the expiry window')
    if held - first >= 1500 or unheld - second >= 1500:
        raise ValueError('Uncertain observation times')
    # A preset can end less than one minute after the 15-minute Weekly run.
    # Reject a held reading across its end, just as the original review does.
    if first < scope['target'] + 900_000 <= held:
        raise ValueError('Held reading crossed the end of the run')
    following = compare_following(scope, raw, receipt, before=before, after=after)
    return NearExpiry('held-then-unheld-near-expiry', following)
