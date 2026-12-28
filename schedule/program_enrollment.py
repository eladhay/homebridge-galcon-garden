"""Private GL7001A program catalog for one saved Linux UI X installation.

Names identify exact, independently observed programs. A shape check can
reject a record. Only the bytes from a live capture enter the catalog.
"""
from collections import namedtuple
from contextlib import contextmanager
from datetime import date, datetime
from hashlib import sha256
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import struct
from zoneinfo import ZoneInfo

from program_change import Selection, record, short_cyclic_record
from weekly_change import (DaysProof, MinuteProof, PlanProof, ShortCycleProof, ShortDelayProof,
                           ShortNextCycleProof, StartProof, require)
from weekly_editor import unique
from weekly_journal import Journal, PLAN_FIELDS, SHORT_ANCHOR_FIELDS


PLUGIN = 'homebridge-galcon-garden'
ALIAS = ('GalconGarden', PLUGIN + '.GalconGarden')
FOLDER = '.galcon-program'
BASE = 'weekly'
# Each item differs by one UI choice from the reference for its field.
PRESETS = {
    BASE: ('day_mode', 0),
    'weekly-14': ('duration', 14), 'weekly-05': ('minute', 5),
    'weekly-sun-mon-tue': ('weekdays', 7), 'weekly-sun-wed-thu': ('weekdays', 25),
    'weekly-mon-wed-fri': ('weekdays', 42), 'weekly-mon-sat': ('weekdays', 126),
    'today-3': ('day_mode', 1),
    'tomorrow-3': ('interval', 3), 'tomorrow-4': ('interval', 4), 'tomorrow-6': ('interval', 6),
    'weekly-1': ('duration', 1), 'today-3-short': ('one_minute_mode', 1),
}
REFERENCE = dict(duration=15, minute=0, weekdays=127, day_mode=0)
LAYOUT = struct.Struct('<4H')
STAMP = b'GG1\n'
# Wire and disk identifiers are append-only. Do not renumber these on a UI reorder.
SHORT_DELAYED = 'tomorrow-3-short'
# The delayed short reference is capture-only. Named transitions use PRESETS.
ORDER = (*PRESETS, SHORT_DELAYED)
_SHORT = {BASE: 'weekly-1', 'today-3': 'today-3-short', 'tomorrow-3': SHORT_DELAYED}


def marker(seed):
    """Keep the historical stamp only when the original plan is Weekly daily."""
    return STAMP if seed == BASE else b'GG2' + bytes([ORDER.index(seed)])


def first_name(header):
    if header == STAMP:
        return BASE
    require(len(header) == 4 and header[:3] == b'GG2' and 0 < header[3] < len(ORDER),
            'enrollment')
    return ORDER[header[3]]


def same_day_switch(names):
    return 'today-3' in names or 'today-3-short' in names


def transition(before, after):
    """Return the only permitted direction, never a list of writable records."""
    require(before in PRESETS and after in PRESETS and before != after, 'selection')
    # The short Cyclic record has its own Weekly anchor. No direct
    # switch can change duration or substitute a delayed program.
    if {before, after} == {'weekly-1', 'today-3-short'}:
        return Selection('one_minute_mode', int(before == 'today-3-short'), int(after == 'today-3-short'))
    entries = [PRESETS[before], PRESETS[after]]
    if BASE in (before, after):
        i = int(after == BASE)
        other = (after, before)[i]
        if other == 'tomorrow-3':
            entries[1-i] = ('day_mode', 1)
        field = entries[1-i][0]
        require(field in REFERENCE, 'selection')
        entries[i] = (field, REFERENCE[field])
    (field, current), (second, proposed) = entries
    require(field == second, 'selection')
    return Selection(field, current, proposed)


def shape(hour, name, frame):
    require(name in ORDER and type(frame) is bytes, 'shape')
    if name == SHORT_DELAYED:
        # Compare all 20 received bytes. Only duration differs from tomorrow-3.
        expected = short_cyclic_record(hour, True)
    else:
        expected = record(hour, *PRESETS[name])
    require(frame == expected, 'shape')


def layout_ok(handles):
    require(type(handles) is tuple and len(handles) == 4 and
            all(type(h) is int for h in handles) and
            0 < handles[0] < handles[1] < handles[2] < handles[3] < 65536, 'layout')


# Entries specify an enrolled reference, receipt label, byte index and
# fixed duration if any. A plan carries both repeat and duration in its
# label. Its index identifies the repeat byte, duration always uses byte 1.
# Keep labels out of PRESETS and ORDER.
_TEMPLATES = {
    ('weekly_start_1', False): ('weekly-1', 'st', 10, 1),
    ('weekly_minutes', False): (BASE, 'wm', 1, None),
    ('cycle_minutes', False): ('today-3', 'ct', 1, None),
    ('cycle_minutes', True): ('tomorrow-3', 'cn', 1, None),
    ('weekly_days', False): (BASE, 'wd', 2, 15),
    ('weekly_days_1', False): (BASE, 'ws', 2, 1),
    ('cycle_days', True): ('tomorrow-3', 'cd', 12, 15),
    ('cycle_days_1', True): ('tomorrow-3', 'cs', 12, 1),
    ('weekly_plan', False): (BASE, 'wp', 2, None),
    ('cycle_plan', True): ('tomorrow-3', 'cp', 12, None),
    # These mode changes have no single byte index and no fallback anchor.
    ('short_cycle', False): ('weekly-1', 'sc', None, 1),
    ('short_next_cycle', True): ('weekly-1', 'sn', None, 1),
    ('short_delay', True): ('weekly-1', 'sd', 11, 1),
}


class DirectEdit(namedtuple('DirectEdit', 'choice delayed')):
    __slots__ = ()

    def __new__(cls, choice, delayed):
        require(type(choice) is Selection and choice == Selection(*choice) and
                type(delayed) is bool and (choice.field, delayed) in _TEMPLATES, 'selection')
        return super().__new__(cls, choice, delayed)

    @property
    def anchor(self):
        return _TEMPLATES[self.choice.field, self.delayed][0]

    @property
    def labels(self):
        prefix = _TEMPLATES[self.choice.field, self.delayed][1]
        return tuple(f'{prefix}-{n}' for n in self.choice[1:])

    def proof(self, book, today, created=None):
        """Build both complete comparison records for one selected change."""
        require(type(book) in (Catalog, CatalogView) and type(today) is date, 'enrollment')
        require(DirectEdit(*self) == self, 'selection')
        primary, _, index, duration = _TEMPLATES[self.choice.field, self.delayed]
        anchor = book.direct_reference(primary)
        layout, template = book.saved(anchor)
        # Rebuilding the seal validates every byte, including unused starts.
        # It binds the timer, installation, owner, layout, first plan and zone.
        seal = book.sealed(anchor, layout, template)
        require(len(template) == 20 and template[:2] == bytes((0, 15 if anchor in _SHORT else 1)),
                'shape')
        # A late check must still identify the actual pending change. The
        # cyclic same-day check is separate and cannot be waived by lookup.
        day = today if created is None else datetime.fromtimestamp(created, ZoneInfo(book.zone)).date()
        context = self.choice.field.encode('ascii') + b'\x00' + day.isoformat().encode('ascii') + seal
        if self.choice.field == 'weekly_start_1':
            # Only the observed one-minute daily reference can supply the other 19 bytes.
            require(anchor == 'weekly-1' and template == record(book.hour, 'one_minute_mode', 0)
                    and template[index] == 0, 'shape')
            frames = tuple(template[:index] + bytes([n]) + template[index+1:] for n in self.choice[1:])
            require([i for i in range(20) if frames[0][i] != frames[1][i]] == [10], 'shape')
            return layout, StartProof(context, frames)
        if self.choice.field in SHORT_ANCHOR_FIELDS:
            # Compare the whole current program in either direction. The
            # derived Cyclic shape is never saved as an observed reference.
            require(anchor == 'weekly-1' and template == record(book.hour, 'one_minute_mode', 0), 'shape')
            if self.choice.field == 'short_delay':
                # The delay flag on the request selects this route in both
                # directions. Only the directed values select the two frames.
                zero = short_cyclic_record(book.hour, False)
                one = short_cyclic_record(book.hour, True)
                require((zero[index], one[index]) == (0, 1) and
                        [i for i in range(20) if zero[i] != one[i]] == [11], 'shape')
                frames = (zero, one)
                return layout, ShortDelayProof(context, tuple(frames[n] for n in self.choice[1:]))
            cyclic = short_cyclic_record(book.hour, self.delayed)
            changed = [2, 11, 12, 14] if self.delayed else [2, 12, 14]
            require([i for i in range(20) if template[i] != cyclic[i]] == changed, 'shape')
            frames = (template, cyclic)
            proof = ShortNextCycleProof if self.delayed else ShortCycleProof
            return layout, proof(context, tuple(frames[n] for n in self.choice[1:]))
        if self.choice.field in PLAN_FIELDS:
            def frame(value):
                raw = bytearray(template)
                raw[index], raw[1] = divmod(value, 100)
                return bytes(raw)
            before, after = map(frame, self.choice[1:])
            require([i for i in range(20) if before[i] != after[i]] in ([1], [index]), 'shape')
            context += ('\x00' + '\x00'.join(self.labels)).encode('ascii')
            return layout, PlanProof(context, (before, after))
        # Repeat edits keep the duration of the verified live record.
        if duration is not None:
            template = template[:1] + bytes([duration]) + template[2:]
        frames = tuple(template[:index] + bytes([n]) + template[index+1:] for n in self.choice[1:])
        proof = MinuteProof if duration is None else DaysProof
        return layout, proof(context, frames)


def revision(info):
    return (info.st_dev, info.st_ino, info.st_ctime_ns, info.st_size)


def folder(path, private=False):
    info = path.lstat()
    require(path.is_absolute() and path.resolve(strict=True) == path and stat.S_ISDIR(info.st_mode)
            and info.st_uid == os.geteuid() and not info.st_mode & 0o022, 'directory')
    if private:
        require(stat.S_IMODE(info.st_mode) == 0o700, 'directory')
    return info.st_dev, info.st_ino


def read_file(path, private=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        limit = 256 if private else 4*1024*1024
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
                info.st_nlink == 1 and not info.st_mode & 0o022 and 0 < info.st_size <= limit, 'file')
        if private:
            require(stat.S_IMODE(info.st_mode) == 0o600, 'file')
        raw = os.read(fd, info.st_size + 1)
        require(len(raw) == info.st_size and revision(info) == revision(os.fstat(fd)) ==
                revision(path.lstat()), 'changed')
        return raw, revision(info)
    finally:
        os.close(fd)


def linked(path, *, edits=False):
    """A saved, explicitly status-only block. Never opt in from a draft."""
    return _linked(path, manual=False, edits=edits)


def _linked(path, *, manual, edits=False):
    require(type(manual) is bool and path.name == 'config.json', 'config')
    directory = folder(path.parent)
    raw, stamp = read_file(path)
    document = json.loads(raw.decode('utf-8'), object_pairs_hook=unique,
                          parse_constant=lambda _: require(False, 'config'))
    require(type(document) is dict and type(document.get('platforms')) is list, 'config')
    for field, enabled in [('plugins', True), ('disabledPlugins', False)]:
        if field in document:
            values = document[field]
            require(type(values) is list and all(type(x) is str for x in values)
                    and (PLUGIN in values) is enabled, 'config')
    block, = [x for x in document['platforms'] if type(x) is dict and x.get('platform') in ALIAS]
    bridge, name = block.get('_bridge', {}), block.get('name')
    require(type(bridge) is dict and bridge.get('disabled', False) is False and
            type(name) is str and name.strip() and len(name.encode('utf-16-le')) <= 96 and
            not re.search(r'[\x00-\x1f\x7f]', name)
            and block.get('enabled') is True and block.get('enableControl') is manual and
            block.get('disabled', False) is False and 'accessory' not in block and 'plugin_map' not in block,
            'manual-view' if manual else 'status-only')
    # Upgrades and saved drafts must never grant editing by default.
    # Only the selected, enabled, status-only platform can opt in.
    if edits:
        require(not manual and block.get('enableScheduleEdits') is True, 'schedule-edits')
    seconds, maximum = block.get('duration', 60), block.get('maximumDuration', 300)
    require(all(type(n) is int and 60 <= n <= 10800 and n % 60 == 0 for n in (seconds, maximum))
            and seconds <= maximum, 'duration')
    address, kind = block['address'], block['addressType']
    require(type(address) is str and re.fullmatch(r'(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}', address) and
            kind in ('public', 'random'), 'address')
    from find_timer import stable_address
    octets = bytes.fromhex(address.replace(':', ''))
    require(stable_address(octets, kind), 'address')
    peer = octets[::-1] + bytes([1 if kind == 'public' else 2])
    return directory, stamp, peer


class _CatalogRecords:
    """Shared enrollment and snapshot checks. Only Catalog can open a writer."""
    def _link(self, *, edits=False):
        return linked(self.config, edits=edits)

    def __init__(self, config, zone, hour):
        self.config, self.zone, self.hour = config, zone, hour
        self.source = self._link()
        self.peer = self.source[2]
        self.root = config.parent / FOLDER
        self.identity = self.seed = self._stamps = self._journal = None

    def _check(self, *, edits=False):
        require(folder(self.root, private=True) == self.identity and self._link(edits=edits) == self.source,
                'binding')
        if self._stamps is not None:
            entries = set(os.listdir(self.root)) - {'receipt', 'one.sock'}
            require(entries == set(self._stamps) and
                    all(revision((self.root / name).lstat()) == mark
                        for name, mark in self._stamps.items()), 'changed')

    def _load(self, names, journal, initialize):
        # Verify the entire family before opening a radio or offering a write.
        # An old catalog with a deleted reference must never gain a new origin.
        keys = [key for key in ORDER if key in names]
        self._stamps = {key: revision((self.root / key).lstat()) for key in keys}
        self._check()
        if not keys:
            require(initialize and journal.unused(), 'catalog')
            return
        first, stamp = read_file(self.root / keys[0], private=True)
        require(stamp == self._stamps[keys[0]], 'changed')
        self.seed = first_name(first[:len(STAMP)])
        require(self.seed in keys, 'catalog')
        require(len({self.saved(key)[0] for key in keys}) == 1, 'layout')
        self._check()

    @contextmanager
    def _locked(self, *, initialize=False, recovery=False, read_only=False):
        require(type(self) is Catalog or
                (initialize is False and recovery is True and read_only is True), 'mode')
        require(not (initialize and (recovery or read_only)), 'mode')
        require(self.identity is None and self._link() == self.source, 'binding')
        if initialize:
            self.root.mkdir(mode=0o700, exist_ok=True)
        self.identity = folder(self.root, private=True)
        try:
            fd = os.open(self.root, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
            try:
                require(os.path.samestat(os.fstat(fd), self.root.lstat()), 'directory')
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self._check()
                names = set(os.listdir(fd))
                if recovery and 'one.sock' in names:
                    # A crash can leave the socket next to an open receipt.
                    # Never connect, replace or unlink it on the recovery path.
                    info = os.stat('one.sock', dir_fd=fd, follow_symlinks=False)
                    require(stat.S_ISSOCK(info.st_mode) and info.st_uid == os.geteuid() and
                            info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o600, 'socket')
                    names.remove('one.sock')
                require(names <= set(ORDER) | {'receipt'} and
                        ('receipt' in names or (initialize and not names)), 'catalog')
                with Journal(self.root / 'receipt', read_only=read_only) as journal:
                    self._journal = journal
                    self._load(names, journal, initialize)
                    yield journal
                    self._check()
            finally:
                os.close(fd)
        finally:
            self.identity = self.seed = self._stamps = self._journal = None

    @contextmanager
    def inventory(self):
        """Inspect a stable snapshot. Never initialize a missing receipt."""
        require(self.identity is None and self._link() == self.source, 'binding')
        try:
            stamp = revision(self.root.lstat())
        except FileNotFoundError:
            yield (), None
            require(self._link() == self.source and FOLDER not in os.listdir(self.config.parent),
                    'changed')
            return

        with self._locked(recovery=True, read_only=True) as journal:
            names = set(os.listdir(self.root))
            require(self.seed in names and revision(self.root.lstat()) == stamp, 'catalog')
            keys = tuple(self._stamps)
            pending = journal.pending()
            require(pending is not None or 'one.sock' not in names, 'socket')
            yield keys, pending
            require(journal.pending() == pending and
                    revision(self.root.lstat()) == stamp, 'changed')

    def sealed(self, name, layout, raw):
        shape(self.hour, name, raw)
        layout_ok(layout)
        binding = json.dumps([str(self.config), self.zone, self.hour, name, os.geteuid()],
                             separators=(',', ':')).encode('ascii')
        # Each tag binds the same first plan and radio layout, as well as
        # this record's name, timer, hour, zone, account and installation.
        body = marker(self.seed or name) + LAYOUT.pack(*layout) + raw
        return body + sha256(binding + self.peer + body).digest()

    def direct_reference(self, primary):
        # Use the same locked inventory for catalog lookup, save and recovery.
        # Never try a different seal after validation or receipt matching fails.
        require(self._stamps is not None, 'selection')
        if primary == 'weekly-1':
            return primary if primary in self._stamps else None
        require(primary in _SHORT, 'selection')
        return next((name for name in (primary, _SHORT[primary]) if name in self._stamps), None)

    def saved(self, name):
        self._check()
        require(name in ORDER and name in self._stamps, 'selection')
        body, stamp = read_file(self.root / name, private=True)
        require(stamp == self._stamps[name], 'changed')
        start = len(STAMP)
        layout = LAYOUT.unpack(body[start:start+LAYOUT.size])
        raw = body[start+LAYOUT.size:start+LAYOUT.size+20]
        require(body == self.sealed(name, layout, raw), 'enrollment')
        return layout, raw


class CatalogView(_CatalogRecords):
    """An explicitly manual link can inspect its own catalog, never host a session."""
    def _link(self, *, edits=False):
        return _linked(self.config, manual=True, edits=edits)


class Catalog(_CatalogRecords):
    check = _CatalogRecords._check
    locked = _CatalogRecords._locked

    def retain(self, name, layout, raw):
        """Append once. A partial file blocks reuse. Never replace an old capture."""
        require(type(self) is Catalog and self._journal is not None and not self._journal._read_only, 'mode')
        self.check()
        require(self._journal.pending() is None, 'capture')
        if self.seed is None:
            require(not self._stamps and self._journal.unused(), 'catalog')
        else:
            require(self.saved(self.seed)[0] == layout, 'layout')
        data = self.sealed(name, layout, raw)
        dfd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            require(os.path.samestat(os.fstat(dfd), self.root.lstat()), 'directory')
            self.check()
            if name in os.listdir(dfd):
                require(self.saved(name) == (layout, raw), 'enrollment')
                return
            fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY, 0o600, dir_fd=dfd)
            try:
                require(os.write(fd, data) == len(data), 'capture')
                os.fsync(fd)
                stamp = revision(os.fstat(fd))
            finally:
                os.close(fd)
            os.fsync(dfd)
            self.seed = self.seed or name
            self._stamps[name] = stamp
            require(self.saved(name) == (layout, raw), 'enrollment')
        finally:
            os.close(dfd)
