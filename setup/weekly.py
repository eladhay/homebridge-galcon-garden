"""Interactive Weekly or Cyclic days estimate for one previously checked GL7001A.

Uses the address supplied by the operator. A pasted record cannot authenticate
the device. --read sends only reads. --request-status additionally requests
status once. Neither mode sends valve commands or writes a schedule.
"""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import select
import socket
from socket import SocketType
import struct
import sys
import time

root = Path(__file__).resolve().parents[1]
sys.path.extend(map(str, (root/'setup', root/'diagnostics', root)))
from check_host import regular_account
from find_timer import stable_address
from read_status import read_cycle_days, read_weekly
from schedule_evidence import WEEK
import transport
from transport import REFRESH, connect_once


def require(ok):
    if not ok:
        raise ValueError('weekly-unavailable')


def fields(pairs):
    record = dict(pairs)
    require(len(record) == len(pairs))
    return record


def _status_binding(ask):
    # Accept only the small, flat status-only result from setup/status.cjs.
    # The address stays in this process and never goes into the estimate.
    line = ask('Paste the complete JSON from Idle verified > ').strip('\r\n')
    require(len(line) <= 512 and line.lstrip().startswith('{'))
    for _ in range(12):
        if line.rstrip().endswith('}'):
            break
        continuation = ask('')
        require(continuation.strip())
        line += '\n' + continuation
        require(len(line) <= 512)
    obj = json.loads(line, object_pairs_hook=fields)
    expected = dict(platform='GalconGarden', name='Garden', enabled=True,
                    enableControl=False, duration=60, maximumDuration=300)
    require(type(obj) is dict and set(obj) == set(expected) | {'address','addressType'})
    require(all(type(obj[key]) is type(value) and obj[key] == value for key,value in expected.items()))
    address, kind = obj['address'], obj['addressType']
    require(type(address) is str and re.fullmatch(r'(?:[0-9A-F]{2}:){5}[0-9A-F]{2}', address))
    require(kind in ('random','public'))
    octets = bytes.fromhex(address.replace(':',''))
    require(stable_address(octets, kind))
    return octets[::-1] + bytes([1 if kind=='public' else 2]), address[-5:]


def binding(ask, *, request_status=False, cycle_days=False):
    peer, suffix = _status_binding(ask)
    require(type(request_status) is bool and type(cycle_days) is bool)
    mode = 'Cyclic in Days' if cycle_days else 'Weekly'
    confirm = ('REFRESH ' if request_status else '') + ('CYCLIC DAYS ' if cycle_days else 'WEEKLY ') + suffix
    require(ask('Only for your idle timer on '+mode+'. Type '+confirm+' to continue > ') == confirm)
    return peer


class ReaderBusy(OSError):
    """A bridge worker or another local program reader has priority."""


class ConnectionAttemptLost(Exception):
    """The idle diagnostic's one connection failed before profile discovery."""


class StoredConnectionLost(Exception):
    """The stored-program opener exhausted its attempts before discovery."""


PROBE_SECONDS = .1
OPEN_SECONDS = 13
PROGRAM_OPEN_SECONDS = 18  # Both sockets, including cleanup and backoff.


def reserve(reference):
    try:
        fcntl.flock(reference, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise ReaderBusy() from None


# A running bridge can still own a previous copy after an update. Its lock
# is on a different file. Use the kernel's list of shared lock owners as a
# second veto. Never enumerate processes, read environments or log arguments.
_PROC = Path('/proc')
_LINUX = os.uname().sysname == 'Linux'
_DIRECT = (b'/galcon-garden/app/transport.py', b'/homebridge-galcon-garden/transport.py')


def _argument(take, limit):
    # Unbuffered so the check never reads the next argument by accident.
    data = bytearray()
    for _ in range(limit):
        byte = take()
        if not byte:
            if not data:
                return None
            break
        if byte == b'\0':
            return bytes(data)
        data += byte
    raise ReaderBusy()


def _garden_command(args, budget):
    def take():
        # A single pass shares one allowance across all candidate owners.
        if next(budget, None) is None:
            raise ReaderBusy()
        return args.read(1)

    # Stop on the first differing byte, especially for arbitrary scripts.
    for byte in b'/usr/bin/python3\0-ISBu\0':
        got = take()
        if not got:
            return None
        if got[0] != byte:
            return False
    kind = take()
    if kind == b'-':
        for byte in b'c\0import os, hashlib\n':
            got = take()
            if not got:
                return None
            if got[0] != byte:
                return False
        loader = _argument(take, 512)
        if not loader:
            return None
        return (b"with open(3,'rb') as worker:" in loader.splitlines() and
                b"compile(source,'transport.py','exec')" in loader)
    if kind == b'/':
        path = _argument(take, 4096)
        return None if path is None else (kind + path).endswith(_DIRECT)
    return False if kind else None


def _garden_worker(process, budget):
    try:
        cmd = process/'cmdline'
        owner = cmd.stat().st_uid
        if owner not in (os.geteuid(), 65534):
            return False
        with (process/'comm').open('rb', buffering=0) as label:
            name = label.read(32)
            if not name:
                return None
            if not re.fullmatch(rb'python3(?:\.\d+)?\n', name):
                return False
        with cmd.open('rb', buffering=0) as args:
            if os.fstat(args.fileno()).st_uid != owner:
                raise ReaderBusy()
            return _garden_command(args, budget)
    except FileNotFoundError:
        # Recheck its lock below. Process details may be hidden.
        return None


def _shared_owners():
    owners = set()
    with (_PROC/'locks').open('rb') as table:
        entries = table.read(131073)
    if len(entries) > 131072 or (entries and not entries.endswith(b'\n')):
        raise ReaderBusy()
    for line in entries.splitlines():
        parts = line.split()
        if parts[1:4] != [b'FLOCK', b'ADVISORY', b'READ']:
            continue
        if len(parts) != 8 or not re.fullmatch(rb'[1-9]\d{0,9}', parts[4]):
            raise ReaderBusy()
        if parts[-2:] == [b'0', b'EOF'] and int(parts[4]) != os.getpid():
            owners.add(parts[4].decode('ascii'))
            if len(owners) > 128:
                raise ReaderBusy()
    return owners


def _other_worker():
    if not _LINUX:
        return False
    missing = set()
    budget = iter(range(8192))
    for pid in _shared_owners():
        state = _garden_worker(_PROC/pid, budget)
        if state:
            return True
        if state is None:
            missing.add(pid)
    # Distinguish an owner that has exited from one that is still holding
    # a lock but whose process metadata is hidden.
    return bool(missing and missing.intersection(_shared_owners()))


def check_worker(reference):
    # Never hold a probe during the second check or a radio operation.
    reserve(reference)
    fcntl.flock(reference, fcntl.LOCK_UN)
    try:
        busy = _other_worker()
    except OSError:
        raise ReaderBusy() from None
    if busy:
        raise ReaderBusy()
    # A local worker could start while we read the table.
    reserve(reference)
    fcntl.flock(reference, fcntl.LOCK_UN)


def _same_installation(reader, worker):
    # An upgrade can leave both descriptors usable but pointing to old files.
    for reference in (reader, worker):
        if not os.path.samefile(reference.name, reference.fileno()):
            raise ReaderBusy()


def check_reader(reader, worker):
    if reader is not None:
        _same_installation(reader, worker)
        reserve(reader)
    check_worker(worker)
    if reader is not None:
        _same_installation(reader, worker)


class ProgramLink:
    """Let a bridge worker interrupt a pending packet on a connected reader."""
    def __init__(self, link, worker, reader=None):
        self.link = link
        self.worker = worker
        self.reader = reader
        self.until = 0

    def fileno(self):
        # The Rain Off comparison verifies closure between separate sessions.
        return self.link.fileno()

    def settimeout(self, seconds):
        self.until = time.monotonic() + seconds

    def set_deadline(self, until):
        self.until = until

    def arm(self):
        left = self.until - time.monotonic()
        require(left > 0)
        # A descriptor can lose readiness between select and the syscall.
        # Never enter a second blocking wait or retry an uncertain send.
        self.link.settimeout(0 if isinstance(self.link, SocketType) else left)
        # Arming can yield. Probe just before I/O, without renewing its budget.
        check_reader(self.reader, self.worker)
        require(time.monotonic() < self.until)

    def wait_ready(self, *, writing):
        self.arm()
        if not isinstance(self.link, SocketType):
            return  # In-memory packet transports own their own timeouts.
        read, write = ([], [self.link]) if writing else ([self.link], [])
        while True:
            left = self.until - time.monotonic()
            require(left > 0)
            readable, writable, _ = select.select(read, write, [], min(PROBE_SECONDS, left))
            # Check again even on readiness. Editor subclasses also check
            # for a cancelled request here. No check resets the cutoff.
            self.arm()
            if readable or writable:
                return

    def settle(self, seconds):
        # Preserve the full time between samples unless the reader gives
        # up the connection. These waits have no pending socket operation.
        if not isinstance(self.link, SocketType):
            return time.sleep(seconds)
        end = time.monotonic() + seconds
        while True:
            check_reader(self.reader, self.worker)
            left = end - time.monotonic()
            if left <= 0:
                return
            time.sleep(min(PROBE_SECONDS, left))

    def send(self, packet):
        self.wait_ready(writing=True)
        return self.link.send(packet)

    def recv(self, size):
        self.wait_ready(writing=False)
        reply = self.link.recv(size)
        # The worker and UI cancellation checks can yield. Measure the
        # reply window from the raw receive, before either of those checks.
        self.received_at = time.monotonic()
        # A bridge arriving during the reply takes priority over the
        # settling wait that could otherwise keep this connection open.
        check_reader(self.reader, self.worker)
        return reply


@contextmanager
def channel(peer, *, report_connect_loss=False, stored_client=None, program_started=None):
    # One reader per installation across both editor and terminal processes.
    # Releasing the descriptor on exit also handles cancellation or a crash.
    stored = stored_client is not None
    if program_started is not None:
        require(stored and type(program_started) in (int, float))
    if stored:
        require(callable(stored_client) and not report_connect_loss)
    with open(__file__, 'rb') as reader, open(transport.__file__, 'rb') as worker:
        checking_reader = False
        if stored:
            last = time.monotonic()
            until = last + OPEN_SECONDS
            if program_started is not None:
                # Include the outer review guards. Rain and plan enrollment
                # keep their original shared limit, even after a lost link.
                require(program_started <= last)
                until = program_started + OPEN_SECONDS
                retry_until = program_started + PROGRAM_OPEN_SECONDS

        def clock():
            nonlocal last
            now = time.monotonic()
            require(last <= now < float('inf'))
            last = now

        def guard(*, checking_loss=False):
            nonlocal checking_reader
            checking_reader = True
            if stored:
                stored_client()
            check_reader(reader, worker)
            if stored:
                clock()
                require(checking_loss or last < until)
            checking_reader = False

        class PendingDeadline(Exception):
            """The opening budget cannot fit another full probe."""

        def pending():
            # The first guard precedes connect. Later guards run after each
            # wait, even on writability, before transport inspects SO_ERROR.
            # A late result only means the link was not confirmed in time.
            nonlocal started
            guard(checking_loss=started)
            if started and until - last < PROBE_SECONDS:
                raise PendingDeadline()
            require(until - last >= PROBE_SECONDS)
            started = True

        def can_reopen():
            # Keep the reader lock and original opening budget through
            # close and backoff. Never start a wait that cannot fit.
            for _ in range(2):
                if until - last <= PROBE_SECONDS:
                    return False
                time.sleep(PROBE_SECONDS)
                guard(checking_loss=True)
            return until - last >= PROBE_SECONDS

        guard()
        previous = None
        for attempt in range(2 if stored else 1):
            if attempt:
                if not can_reopen():
                    break
                if program_started is not None:
                    # Only a confirmed loss before discovery can use the reserve.
                    until = min(retry_until, last + OPEN_SECONDS)
            started = failed = expired = False
            with socket.socket(socket.AF_BLUETOOTH, socket.SOCK_SEQPACKET, 0) as link:
                if stored:
                    require(link is not previous)
                    guard()
                try:
                    connect_once(link, peer, guard=pending if stored else guard)
                except PendingDeadline:
                    failed = expired = True
                except OSError as error:
                    if checking_reader or type(error) not in (transport.ConnectLost, transport.PendingConnectLost):
                        raise
                    if report_connect_loss:
                        raise ConnectionAttemptLost() from None
                    if not stored:
                        raise
                    clock()
                    failed = True
                else:
                    # A late successful connection, a discovery failure or
                    # a lost reply can never become a connection-loss hint.
                    guard()
                    yield ProgramLink(link, worker, reader)
                    check_reader(reader, worker)
                    return
            # No discovery or status request occurred. The failed socket
            # must be closed before another attempt or a terminal refusal.
            require(stored and failed and link.fileno() == -1)
            guard(checking_loss=True)
            previous = link
            if expired:
                break

    # A bridge can claim the radio while the reader releases its files.
    # Give that worker and a disconnected client the last word.
    with open(transport.__file__, 'rb') as worker:
        check_worker(worker)
    stored_client()
    clock()
    raise StoredConnectionLost()


def refresh_once(link, session, deadline):
    # The only write in this tool goes to the session characteristic after
    # full discovery. Reserve both settling waits in the overall deadline.
    settle, pair_wait = 1.2, 1.4
    ack_by = min(deadline-settle-pair_wait, time.monotonic()+2.2)
    def limit():
        left = ack_by-time.monotonic()
        require(left>0)
        # Carry the same cutoff through the program reader. Rebuilding it
        # from a duration after a scheduling pause could renew the budget.
        set_deadline = getattr(link, 'set_deadline', None)
        if set_deadline is None:
            link.settimeout(left)
        else:
            set_deadline(ack_by)
        require(time.monotonic()<ack_by)
    packet = struct.pack('<BH', 18, session) + REFRESH
    limit()
    require(link.send(packet)==len(packet))
    limit()
    reply = link.recv(64)
    observed = time.monotonic()
    received = getattr(link, 'received_at', observed)
    require(type(reply) is bytes and reply==b'\x13' and received<=observed<ack_by)
    getattr(link, 'settle', time.sleep)(settle)
    # Match the runtime's first reply window, including any excess sleep.
    # The original deadline still governs the following program samples.
    return min(deadline, received+settle+2.5, time.monotonic()+2.5)


def estimate(ask, open_link, *, request_status=False, cycle_days=False):
    peer = binding(ask, request_status=request_status, cycle_days=cycle_days)
    # GL7001A calibration and limitations are recorded in docs/PROGRAM.md.
    with open_link(peer) as link:
        refresh = refresh_once if request_status else None
        if cycle_days:
            result = read_cycle_days(link, before_status=refresh)
        else:
            result = read_weekly(link, day_bits=tuple(range(7)), before_status=refresh)
    require(result.get('verified') is False and result.get('layout') is True and
            result.get('reads') == 2 and result.get('step') == 'program')
    if cycle_days:
        count = result['cycle_days']
        require(type(count) is int and count in (3,4,6))
        return f'Garden Cyclic estimate | {count} days'
    plan = result['program']
    days = ' '.join(WEEK[index] for index in plan['days'])
    (row,at), = [(i,time) for i,time in enumerate(plan['starts'],1) if time is not None]
    return f"Garden Weekly estimate | {days} | Start {row} | {at} | {plan['minutes']} min"


def main(args):
    cycle_days = args[:1] == ['--cycle-days']
    flags = args[1:] if cycle_days else args
    if flags not in (['--read'], ['--request-status']):
        print('Optional local Weekly or Cyclic days estimate. See docs/CONFIG.md. No connection attempted.')
        return 0 if not args else 1
    mode = 'Cyclic' if cycle_days else 'Weekly'
    try:
        require(sys.platform=='linux' and sys.version_info >= (3,8) and sys.flags.isolated and
                sys.flags.no_site and sys.stdin.isatty() and sys.stdout.isatty() and regular_account())
        print('Check your own previously verified timer only, with other clients disconnected.')
        request_status = flags == ['--request-status']
        if cycle_days:
            print('Check Cyclic and the Days unit in Galcon BT first. Only the interval can be compared.')
        if request_status:
            print('One Bluetooth connection and one session write to request status.')
            print('Reads two program samples only if idle. No valve commands or schedule changes.')
        else:
            print('One Bluetooth connection. Reads cached status and two program samples if idle.')
        line = estimate(input, channel, request_status=request_status, cycle_days=cycle_days)
    except ReaderBusy:
        print('Timer reader busy. Wait for the current check or bridge connection to finish.',
              file=sys.stderr)
        return 1
    except (AttributeError, EOFError, KeyError, KeyboardInterrupt, OSError, TypeError, ValueError):
        print(mode+' estimate unavailable. Check access, binding, idle status and program in Galcon BT.',
              file=sys.stderr)
        return 1
    print('Both samples matched but may be stale. Compare with Galcon BT. Copy only this estimate line.')
    print(line)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
