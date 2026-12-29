"""Exercise a synthetic, pending program change across a real npm rollback."""
import json
import os
from pathlib import Path
import sys
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo


ROOT = Path('/garden')
assert __debug__ and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode
assert sys.platform == 'linux' and os.getuid() == os.geteuid() == 1000
assert Path.cwd() == ROOT and Path(__file__).resolve().parent == ROOT
assert os.listdir('/sys/class/net') == ['lo'] and not Path('/sys/class/bluetooth/hci0').exists()
os.umask(0o077)
profile, stage, zone = sys.argv[1:]
assert profile in ('main', 'legacy') and stage in ('seed', 'check') and zone in ('UTC', 'Pacific/Honolulu')
package = ROOT / 'instance/node_modules/homebridge-galcon-garden'
assert package.resolve() == package


def offline(event, args):
    if event.startswith(('socket.', 'subprocess.', 'os.system', 'os.exec', 'os.spawn', 'os.fork')):
        raise AssertionError('unexpected external operation')


sys.addaudithook(offline)
sys.path[:0] = [str(package / name) for name in ('schedule', 'setup', 'diagnostics', '')]
import program_dashboard
import program_enrollment as enrollment
from weekly_change import Halt, scope

assert program_dashboard.ROOT == package
config = ROOT / profile / 'config.json'
block, = json.loads(config.read_bytes())['platforms']
assert block['enableControl'] is False and 'enableScheduleEdits' not in block
book = enrollment.Catalog(config, zone, 17)
cyclic = profile == 'legacy'
field, before, after = ('short_delay', 0, 1) if cyclic else ('weekly_minutes', 15, 1)
anchor = 'weekly-1' if cyclic else 'weekly'
if stage == 'seed':
    # Start from a known single reference. No Bluetooth save is attempted.
    assert not book.root.exists()
    with book.locked(initialize=True) as journal:
        layout = (13, 16, 19, 22)
        frame = enrollment.record(book.hour, 'one_minute_mode' if cyclic else 'day_mode', 0)
        book.retain(anchor, layout, frame)
        change = enrollment.DirectEdit(enrollment.Selection(field, before, after), cyclic)
        created = 1746100800
        day = datetime.fromtimestamp(created, ZoneInfo(zone)).date()
        offsets, proof = change.proof(book, day)
        assert offsets == layout
        device = SimpleNamespace(peer=book.peer, device_check=True, day_switch=False, next_day=cyclic)
        attempt = '4' * 48
        journal.begin(attempt, scope(device, proof, attempt), before, after, created, field=field)


def request(action, **extra):
    today = datetime.now(ZoneInfo(zone)).date()
    data = dict(action=action, zone=zone, hour=book.hour, date=today.isoformat(),
                address=block['address'], addressType=block['addressType'],
                revision='/'.join(map(str, book.source[1])), **extra)
    wire = (json.dumps(data, separators=(',', ':')) + '\n').encode('ascii')
    dashboard = program_dashboard.Dashboard()
    try:
        return dashboard.run(str(config), wire)
    finally:
        assert dashboard.client is None and not dashboard.listening


# The same pending direction must remain readable without a grant to edit.
assert request('catalog') == ('catalog2:11:2048:sd-0:sd-1' if cyclic else 'catalog:1:wm-15:wm-1')
try:
    request('open', field=field, current=before, proposed=after, nextDay=cyclic)
except Halt as exc:
    assert exc.args == ('schedule-edits',)
else:
    raise AssertionError('upgrade granted schedule edits')
print('pending')
