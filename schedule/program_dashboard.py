"""One private UI X child. Only the existing review socket can authorize a save."""
import json
import os
from pathlib import Path
import signal
import sys


ROOT = Path(__file__).absolute().parents[1]
LIMIT = 1024
BASE_KEYS = {'action', 'zone', 'hour', 'address', 'addressType', 'date', 'revision'}
CHANGE = {'field', 'current', 'proposed', 'nextDay'}
INVENTORY = ('catalog', 'view_catalog')
NAMED = ('capture', 'check_first')
RESULTS = ('captured', 'stored', 'blocked', 'pending', 'original', 'proposed', 'clear',
           'wait', 'uncertain', 'interrupted', 'unsent', 'save-link', 'cycle-pending', 'restored',
           'first-match', 'weekly-short', 'different', 'capture-link', 'capture-relink', 'capture-busy')


def request(raw):
    from program_enrollment import ORDER
    from weekly_change import require
    from weekly_editor import unique
    from weekly_journal import SHORT_ANCHOR_FIELDS

    require(0 < len(raw) <= LIMIT and raw.endswith(b'\n'), 'arguments')
    data = json.loads(raw.decode('ascii'), object_pairs_hook=unique)
    require(type(data) is dict and
            (json.dumps(data, separators=(',', ':'), allow_nan=False) + '\n').encode('ascii') == raw,
            'arguments')
    action = data['action']
    extra = set() if action in INVENTORY else {'name'} if action in NAMED else CHANGE
    if action == 'recover' and data.get('field') in SHORT_ANCHOR_FIELDS:
        require(type(data.get('firstWeekly')) is bool, 'arguments')
        extra = extra | {'firstWeekly'}
    require(action in NAMED + ('open', 'recover') + INVENTORY and data.keys() == BASE_KEYS | extra and
            type(data['revision']) is str, 'arguments')
    if action in NAMED:
        require(type(data['name']) is str and data['name'] in ORDER, 'selection')
    return data


def directed_pair(data):
    """Invert only supported transitions. Today and tomorrow share day_mode=1."""
    from program_change import Selection
    from program_enrollment import BASE, DirectEdit, PRESETS, REFERENCE, transition
    from weekly_journal import DIRECT_FIELDS
    from weekly_change import require

    choice = Selection(data['field'], data['current'], data['proposed'])
    delayed = data['nextDay']
    if choice.field in DIRECT_FIELDS:
        return DirectEdit(choice, delayed)
    require(type(delayed) is bool and
            (choice.field == 'day_mode' or delayed is (choice.field == 'interval')), 'selection')

    def preset(value):
        if choice.field == 'one_minute_mode' and value == 0:
            return 'weekly-1'
        if REFERENCE.get(choice.field) == value:
            return BASE
        spec = ('interval', 3) if delayed and choice.field == 'day_mode' else (choice.field, value)
        names = [key for key in PRESETS if PRESETS[key] == spec]
        require(len(names) == 1, 'selection')
        return names[0]

    pair = preset(choice.current), preset(choice.proposed)
    require(transition(*pair) == choice, 'selection')
    return pair


def _select(host, direction, pending=None):
    from program_enrollment import DirectEdit
    if type(direction) is DirectEdit:
        host.select_direct(direction, pending)
    else:
        host.select(*direction)


def _matches_pending(host, pending):
    from program_change import validate
    from weekly_change import scope

    proof = validate(host, host.choice, host.pair)
    return (host.choice == (pending.get('field', 'duration'), pending['before'], pending['after'])
            and scope(host, proof, pending['attempt']) == pending['binding'])


def _view_matches(book, names, pending, today):
    """Check a receipt against sealed records without constructing a device host."""
    from types import SimpleNamespace
    from program_enrollment import DirectEdit, same_day_switch, transition
    from weekly_change import scope

    if type(names) is DirectEdit:
        _, proof = names.proof(book, today, pending['created'])
        binding = SimpleNamespace(peer=book.peer, device_check=True, day_switch=False,
                                  next_day=names.delayed)
        return (names.choice == (pending.get('field'), pending['before'], pending['after'])
                and scope(binding, proof, pending['attempt']) == pending['binding'])
    choice = transition(*names)
    frames = tuple(book.saved(name)[1] for name in names)
    # Same legacy duration ordering and device scope as program_change.validate.
    proof = tuple(sorted(frames)) if choice.field == 'duration' else frames
    binding = SimpleNamespace(peer=book.peer, device_check=True, day_switch=same_day_switch(names),
                              next_day=any(name.startswith('tomorrow-') for name in names))
    return (choice == (pending.get('field', 'duration'), pending['before'], pending['after'])
            and scope(binding, proof, pending['attempt']) == pending['binding'])


class _GuardedJournal:
    """Check for cancellation at the boundary, never inside a journal write."""
    def __init__(self, host, journal):
        self.host, self.journal = host, journal
        self.pending, self.verify = journal.pending, journal.verify

    def begin(self, *args, **kwargs):
        self.host.guard_launcher()
        return self.journal.begin(*args, **kwargs)

    def settle(self, record, outcome):
        self.host.guard_launcher()
        return self.journal.settle(record, outcome)


def emit(line):
    # A vanished launcher must not leave a buffered reply to flush on exit.
    data = (line + '\n').encode('ascii')
    if os.write(sys.stdout.fileno(), data) != len(data):
        raise OSError


def _check_request(raw):
    """A separate, canonical request. No device, plan, operation or approval fields."""
    from datetime import date
    import re
    from weekly_editor import expect, unique

    expect(type(raw) is bytes and 0 < len(raw) <= LIMIT and raw.endswith(b'\n'))
    data = json.loads(raw.decode('ascii'), object_pairs_hook=unique)
    expect(type(data) is dict and tuple(data) == ('zone', 'hour', 'date', 'manual', 'revision') and
           (json.dumps(data, separators=(',', ':'), allow_nan=False) + '\n').encode('ascii') == raw)
    expect(type(data['manual']) is bool and type(data['hour']) is int and 1 <= data['hour'] <= 23)
    expect(type(data['zone']) is str and len(data['zone']) <= 80 and
           re.fullmatch(r'UTC|[A-Za-z_]+(?:/[A-Za-z0-9_+-]+){1,2}', data['zone']))
    expect(type(data['date']) is str and date.fromisoformat(data['date']).isoformat() == data['date'])
    part = r'(?:0|[1-9][0-9]{0,19})'
    expect(type(data['revision']) is str and re.fullmatch('/'.join([part]*4), data['revision']))
    return data


def _check_folders(directory):
    """Check paths and access only. Never open a journal, lock a file or bind a socket."""
    from program_enrollment import FOLDER, folder
    from program_socket import NAME
    from weekly_change import require

    root = directory / FOLDER
    endpoint = root / NAME
    require(len(os.fsencode(endpoint)) < 108, 'path')
    # The listener opens its parent read-only even when the private directory exists.
    require(os.access(directory, os.R_OK | os.X_OK), 'directory')
    try:
        root.lstat()
    except FileNotFoundError:
        require(os.access(directory, os.R_OK | os.W_OK | os.X_OK), 'directory')
        return ()
    identity = folder(root, private=True)
    require(os.access(root, os.R_OK | os.W_OK | os.X_OK), 'directory')
    try:
        endpoint.lstat()
    except FileNotFoundError:
        pass
    else:
        # Even a stale or unexpected entry blocks binding. Never remove it here.
        return None
    receipt = root / 'receipt'
    try:
        receipt.lstat()
    except FileNotFoundError:
        # Only a completely empty catalog can initialize its own receipt.
        with os.scandir(root) as entries:
            require(next(entries, None) is None, 'directory')
        return (identity,)
    marker = folder(receipt, private=True)
    require(os.access(receipt, os.R_OK | os.W_OK | os.X_OK), 'directory')
    return identity, marker


def check_schedule(config, raw):
    """Diagnose local prerequisites only. No catalog, timer, socket or review session."""
    data = _check_request(raw)
    if sys.platform != 'linux':
        return 'system'
    if sys.version_info < (3, 9):
        return 'python'
    reason = 'python'
    try:
        from zoneinfo import ZoneInfo
        import time
        reason = 'layout'
        import editor_weekly
        import program_host
        from program_enrollment import _linked
        from weekly_change import Halt

        zone, hour, manual = data['zone'], data['hour'], data['manual']
        started, wall = time.monotonic(), time.time()
        first = None
        # Recheck all local inputs before returning a positive result. This does not
        # reserve any resources or exempt a later action from its own validation.
        for _ in range(2):
            reason = 'account'
            if not editor_weekly.ordinary_account():
                return reason
            reason = 'layout'
            files = program_host.installed(ROOT, dashboard=True)
            if first and files != first[0]:
                return reason
            reason = 'configuration'
            link = _linked(config, manual=manual)
            if data['revision'] != '/'.join(map(str, link[1])) or (first and link != first[1]):
                return reason
            reason = 'folder'
            paths = _check_folders(config.parent)
            if paths is None:
                return 'busy'
            if first and paths != first[2]:
                return reason
            first = files, link, paths

        reason = 'timezone'
        tz = ZoneInfo(zone)
        reason = 'clock'
        if program_host.calendar(zone, hour, recovery=True).isoformat() != data['date']:
            return reason
        try:
            today = program_host.calendar(zone, hour)
        except Halt as error:
            if error.args in (('offset',), ('too-close',)):
                return error.args[0]
            return reason
        end = time.time()
        now = program_host.datetime.fromtimestamp(end, tz)
        elapsed = time.monotonic() - started
        if (now.date() != today or today.isoformat() != data['date'] or
                elapsed < 0 or abs((end - wall) - elapsed) >= 1.5):
            return reason
        # Reserve the dashboard's 30-minute margin, Save budget and review opening.
        target = now.replace(hour=hour, minute=0, second=0, microsecond=0)
        if target.timestamp() - end < 30*60 + 145 + 2:
            return 'too-close'
        return 'manual' if manual else 'status'
    except Exception:
        return reason


def _check_main(args):
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        if not (sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode and __debug__
                and len(args) == 1 and not sys.stdin.isatty() and not sys.stdout.isatty()):
            return 1
        config = Path(args[0])
        if not (config.is_absolute() and config.name == 'config.json' and '..' not in config.parts
                and str(config) == args[0]):
            return 1
        sys.path[:0] = [str(ROOT / 'schedule'), str(ROOT / 'setup'), str(ROOT)]
        result = check_schedule(config, sys.stdin.buffer.read(LIMIT + 1))
        if result not in ('system', 'account', 'python', 'timezone', 'layout', 'configuration',
                          'folder', 'busy', 'clock', 'too-close', 'offset', 'manual', 'status'):
            return 1
        emit(result)
        return 0
    except (Exception, KeyboardInterrupt):
        return 1


class Dashboard:
    def __init__(self):
        import editor_weekly
        import weekly
        self.parent = os.getppid()
        self.connected = editor_weekly.client_guard(weekly, sys.stdout.fileno())
        self.cancelled = self.listening = False
        self.client = None
        self.catalog_reply = None

    def guard(self):
        from weekly_change import require
        require(not self.cancelled and os.getppid() == self.parent, 'session')
        self.connected()

    def cancel(self, *_):
        # An interrupted accept/read unwinds the one-shot listener. Never
        # abandon the receipt or confirmation reads once Save has started.
        if self.cancelled:
            return
        if self.client and self.client.result not in ('ready', 'stopped', 'matched'):
            # Veto another opening without interrupting journal or radio I/O.
            # A dispatched change must still get its independent readbacks.
            self.client.cancel_opening = True
            return
        self.cancelled = True
        # Capture and recovery stop at the next guard. A signal must not
        # interrupt creation of a catalog record or settlement of a receipt.
        # Only interrupt a review once its listener has installed cleanup.
        if self.listening:
            raise KeyboardInterrupt

    def catalog(self, book, files, today):
        """Report directions only on status-only links. Never start a review session."""
        import editor_weekly
        import program_host
        from program_enrollment import BASE, CatalogView, DirectEdit, ORDER
        from weekly_change import require
        from weekly_journal import DELAYED_DIRECT_FIELDS

        view_only = type(book) is CatalogView
        with book.inventory() as (keys, pending):
            mask = sum(1 << index for index, name in enumerate(ORDER) if name in keys)
            prefix = 'catalog' if book.seed in (None, BASE) else f'catalog2:{ORDER.index(book.seed)}'
            before = after = '-'
            if pending is not None:
                field = pending.get('field', 'duration')
                if field in ('day_mode', 'cycle_minutes'):
                    delays = (False, True)
                else:
                    delays = (field == 'interval' or field in DELAYED_DIRECT_FIELDS,)
                matches = []
                for delayed in delays:
                    pair = directed_pair(dict(field=field, current=pending['before'],
                                              proposed=pending['after'], nextDay=delayed))
                    required = (book.direct_reference(pair.anchor),) if type(pair) is DirectEdit else pair
                    if not all(name in keys for name in required):
                        continue
                    if view_only:
                        if _view_matches(book, pair, pending, today):
                            matches.append(pair)
                        continue
                    host = program_host.Host(book, ROOT, recovery=True, dashboard_guard=self.guard)
                    require(host.today == today and host.files == files, 'binding')
                    _select(host, pair, pending)
                    if _matches_pending(host, pending):
                        matches.append(pair)
                require(len(matches) == 1, 'binding')
                if not view_only:
                    match = matches[0]
                    before, after = match.labels if type(match) is DirectEdit else match
            require(editor_weekly.ordinary_account(), 'account')
            require(program_host.installed(ROOT, dashboard=True) == files and
                    program_host.calendar(book.zone, book.hour, recovery=True) == today, 'binding')
            self.guard()
        if view_only and pending is not None:
            return 'pending'
        self.catalog_reply = f'{prefix}:{mask}:{before}:{after}'
        return self.catalog_reply

    def run(self, config, raw):
        import editor_weekly
        import program_host
        from program_enrollment import Catalog, CatalogView, linked
        from program_socket import serve
        from weekly_change import Halt, require
        from weekly_journal import SHORT_ANCHOR_FIELDS

        require(sys.platform == 'linux' and editor_weekly.ordinary_account(), 'account')
        self.guard()
        data = request(raw)
        action, hour, zone = data['action'], data['hour'], data['zone']
        recovery = action == 'recover' or action in INVENTORY
        names = None if action in NAMED + INVENTORY else directed_pair(data)
        today = program_host.calendar(zone, hour, recovery=recovery)
        require(data['date'] == today.isoformat(), 'day')
        files = program_host.installed(ROOT, dashboard=True)
        constructor = CatalogView if action == 'view_catalog' else Catalog
        book = constructor(Path(config), zone, hour)
        peer = (book.peer[:6][::-1].hex(':').upper(), 'public' if book.peer[6] == 1 else 'random')
        require((data['address'], data['addressType']) == peer and
                data['revision'] == '/'.join(map(str, book.source[1])), 'binding')
        if action == 'open':
            # Reject a legacy or revoked grant before opening the journal
            # or a review socket. Read-only recovery has its own route.
            require(linked(book.config, edits=True) == book.source, 'binding')
        self.guard()
        if action in INVENTORY:
            return self.catalog(book, files, today)
        if action == 'check_first':
            # Inventory holds both locks read-only. Never enroll, settle a
            # receipt, start a review listener or offer a draft on this path.
            with book.inventory() as (keys, pending):
                require(data['name'] == book.seed and book.seed in keys, 'binding')
                host = program_host.Host(book, ROOT, dashboard_guard=self.guard)
                require(host.today == today and host.files == files, 'binding')
                result = ('pending' if pending is not None else
                          program_host.check_first(host, data['name']))
                require(program_host.installed(ROOT, dashboard=True) == files, 'installation')
                host.check()
            self.guard()
            return result
        with book.locked(initialize=action == 'capture',
                         recovery=recovery) as receipt:
            host = program_host.Host(book, ROOT, recovery=recovery, dashboard_guard=self.guard)
            require(host.today == today and host.files == files, 'binding')
            journal = _GuardedJournal(host, receipt)
            pending = journal.pending()
            if not recovery and pending is not None:
                return 'pending'
            if action == 'capture':
                return program_host.capture(host, data['name'], journal)
            _select(host, names, pending)
            require(host.next_day is data['nextDay'], 'selection')
            if recovery:
                # Bind the warning shown by this editor to the locked catalog.
                # Earlier editors cannot describe independent Weekly returns.
                if host.choice.field in SHORT_ANCHOR_FIELDS:
                    require(data['firstWeekly'] is (book.seed == 'weekly'), 'binding')
                # Don't imply a different direction or a different first
                # day can resolve this receipt while the quiet period runs.
                if pending:
                    require(_matches_pending(host, pending), 'binding')
                try:
                    return program_host.recover(host, journal)
                except Halt as error:
                    if error.args == ('wait',):
                        return 'wait'
                    raise

            client = self.client = program_host.LocalSession(host, journal)

            def ready():
                self.listening = True
                require(client.verified_peer() == peer and journal.pending() is None, 'binding')
                emit('ready')

            def closing():
                # EOF and SIGTERM can race. Once the visit ends there is no
                # pending accept or read for the signal to interrupt.
                self.listening = False

            outcome = serve(client, book.root.parent, *peer, ready=ready, on_closing=closing)
            if host.sent and outcome != 'stored':
                return 'uncertain'
            if outcome == 'stored':
                require(host.sent and client.result == 'stored' and journal.pending() is None, 'receipt')
            if outcome == 'save-link':
                require(client.result == outcome, 'approval')
                client.check_save_loss()
            return outcome


def main(args):
    if args and args[0] == '--check-schedule':
        return _check_main(args[1:])
    child = None
    try:
        import resource
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        if not (sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode and __debug__
                and sys.platform == 'linux' and len(args) == 1 and Path(args[0]).is_absolute()):
            raise ValueError
        sys.path[:0] = [str(ROOT / 'schedule'), str(ROOT / 'setup'), str(ROOT)]
        child = Dashboard()
        signal.signal(signal.SIGTERM, child.cancel)
        result = child.run(args[0], sys.stdin.buffer.read(LIMIT + 1))
        if type(result) is not str or (result not in RESULTS and result != child.catalog_reply):
            raise ValueError
        if result == 'save-link' and (not child.client or child.client.result != result or child.client.host.sent):
            raise ValueError
        code = 0
    except (Exception, KeyboardInterrupt):
        sent = child and child.client and child.client.host.sent
        result, code = ('uncertain' if sent else 'blocked'), 1
    try:
        emit(result)
    except OSError:
        return 1
    return code


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
