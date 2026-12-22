"""Review one completed Weekly timing study offline or try fictional data.

No file names, identifiers, absolute timestamps or raw messages are displayed.
The start time and the collector's successful exit need independent verification.
"""
from hashlib import sha256
import json
from pathlib import Path
import sys

if __package__:
    from .weekly_timing import analyze
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from weekly_timing import analyze


def example():
    # UTC clock origin is arbitrary. Each connection is a separate observation.
    start = 1_800_000
    records = []
    for step, (offset, link_ms, seconds) in enumerate([
        (-178, 5500, 0), (121, 810, 785), (431, 4100, 475),
        (715, 2300, 191), (1053, 900, 0)
    ], 1):
        end = (offset + 600) * 1000
        def mark(delta):
            tick = end - delta
            return [(start - 600) * 1000 + tick, tick]
        row = dict(step=step, seconds=seconds, reservedZero=True,
                   tag=[89 if seconds else 88, 0],
                   marks=dict(began=mark(link_ms + 3900), connected=mark(3900),
                              refresh=mark(1500), read=mark(120), received=mark(0)))
        records.append(json.dumps(row, sort_keys=True, separators=(',', ':')) + '\n')
    raw = ''.join(records).encode('ascii')
    receipt = ('observed-v1 ' + sha256(raw).hexdigest() + '\n').encode('ascii')
    return start, raw, receipt


def report(start, raw, receipt):
    rows = analyze(start, raw, receipt)
    # Show the phase reached as each observation arrived. Never backfill the
    # first two countdowns with a claim based on a later reading.
    lines = ['Step  Connection  Profile/checks  Sample   Total  Result  (times in ms)']
    for i, row in enumerate(rows, 1):
        result = {'baseline': 'Initial idle report', 'pending': 'Waiting for more readings',
                  'idle': 'Idle reported after estimated finish'}.get(row.phase)
        if row.phase == 'estimate':
            m, s = divmod(row.seconds, 60)
            result = f'Estimated {m}:{s:02d} remaining'
        if result is None:
            raise ValueError('Unknown phase')
        lines.append(f'{i:>4}  {row.connection_ms:>10}  {row.profile_and_checks_ms:>14}  '
                     f'{row.sample_ms:>6}  {row.total_ms:>6}  {result}')
    lines.append('Timing alone cannot confirm the program, water flow or Home display.')
    return '\n'.join(lines)


if __name__ == '__main__':
    if sys.argv[1:] != ['--example']:
        print('Use --example for fictional data. See docs/PROGRAM.md for local analysis.')
        raise SystemExit(1)
    print('Fictional Weekly run · 15 minutes · offline')
    print(report(*example()))
