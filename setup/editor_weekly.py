"""One private UI request for a program estimate or a status check.

The UI server checks the saved link and access mode before launching this
helper. The stored program and countdown views also accept manual access.
The *-status estimates request status once before reading the program.
Only --rain-plan-status also reads the seven control positions twice.
The stored program and --rain-status checks can reopen a lost
initial connection once before discovery. Matching samples can still be stale.
The idle, countdown and rain checks request status once and never read a
program. The rain indicator cannot authorize control or verify a pause.
Fail without output.
"""
import os
from pathlib import Path
import re
import select
import struct
import sys
import time


# The two allowed address types have the same length. Matching the wire
# format also rejects alternate encodings, duplicate keys and extra input.
REQUEST = re.compile(rb'{"address":"((?:[0-9A-F]{2}:){5}[0-9A-F]{2})","addressType":"(public|random)"}\n')
SIZE = len(b'{"address":"00:00:00:00:00:00","addressType":"public"}\n')
SETTLE_SECONDS = 1.2  # Same interval as transport.Timer.sample.
RAIN_SAMPLE_GAP = 0.6
ESTIMATES = {
    '--estimate': {},
    '--cycle-days': dict(cycle_days=True),
    '--weekly-status': dict(request_status=True),
    '--cycle-days-status': dict(cycle_days=True, request_status=True),
    '--program-status': dict(stored=True, request_status=True),
    '--rain-plan-status': dict(stored=True, request_status=True, rain_fields=True),
}
PROGRAM_REPORT = dict(verified=False, layout=True, step='program', reads=2, matches=4, chars=10)
UNCONFIRMED = object()


def ordinary_account():
    # Linux lists real, effective, saved and filesystem IDs in this order.
    # CapBnd limits future capabilities and does not itself grant any.
    uid, gid = os.getuid(), os.getgid()
    if not uid or not gid or 0 in os.getgroups():
        return False
    required = {b'Uid': [str(uid).encode()]*4, b'Gid': [str(gid).encode()]*4}
    caps = {b'CapInh', b'CapPrm', b'CapEff', b'CapAmb'}
    seen = set()
    for row in Path('/proc/self/status').read_bytes().splitlines():
        key, _, value = row.partition(b':')
        if key in required:
            if value.split() != required[key]:
                return False
        elif key in caps:
            if not re.fullmatch(rb'0+', value.strip()):
                return False
        else:
            continue
        if key in seen:
            return False
        seen.add(key)
    return seen == set(required) | caps


def binding(weekly, data):
    match = REQUEST.fullmatch(data)
    weekly.require(match is not None)
    address, kind = (field.decode('ascii') for field in match.groups())
    octets = bytes.fromhex(address.replace(':', ''))
    weekly.require(weekly.stable_address(octets, kind))
    return octets[::-1] + bytes([1 if kind == 'public' else 2])


def client_guard(weekly, fd):
    client = select.poll()
    client.register(fd, select.POLLOUT)

    def check_client(link=None):
        # A closed pipe may report both writable and an error.
        weekly.require(client.poll(0) == [(fd, select.POLLOUT)])
        if link is not None:
            # Polling can yield. Keep worker priority and the original cutoff.
            weekly.check_reader(link.reader, link.worker)
            weekly.require(time.monotonic() < link.until)

    check_client()
    return check_client


def estimate(weekly, data, fd, *, cycle_days=False, request_status=False, stored=False, rain_fields=False):
    weekly.require(type(rain_fields) is bool and (not rain_fields or stored is True))
    if stored:
        weekly.require(request_status is True and cycle_days is False)
    peer = binding(weekly, data)
    refresh = weekly.refresh_once if request_status else None
    if request_status:
        weekly.require(callable(refresh))  # None would select the passive reader.
        check_client = client_guard(weekly, fd)

        class RequestedLink(weekly.ProgramLink):
            def arm(self):
                # Check after socket setup, immediately before the operation.
                super().arm()
                check_client(self)

            def recv(self, size):
                reply = super().recv(size)
                check_client(self)
                return reply

    # The weekly module added the installed diagnostics directory.
    from read_status import UnconfirmedStatus
    if stored:
        from read_status import read_stored_program
    elif cycle_days:
        from read_status import read_cycle_days
    result = None
    try:
        # Only an explicit stored-program check can reopen before discovery.
        channel = (weekly.channel(peer, stored_client=check_client, program_started=time.monotonic())
                   if stored else weekly.channel(peer))
        with channel as link:
            if request_status:
                link = RequestedLink(link.link, link.worker, link.reader)
            try:
                if stored:
                    if rain_fields:
                        result = read_stored_program(link, day_bits=tuple(range(7)), before_status=refresh,
                                                     rain_fields=True)
                    else:
                        result = read_stored_program(link, day_bits=tuple(range(7)), before_status=refresh)
                elif cycle_days:
                    result = read_cycle_days(link, before_status=refresh, details=True)
                else:
                    result = weekly.read_weekly(link, day_bits=tuple(range(7)), before_status=refresh)
            except UnconfirmedStatus:
                # Exit normally so the channel's final worker check and close
                # still take precedence over this refusal.
                result = UNCONFIRMED
    except weekly.ReaderBusy:
        # A final worker conflict can preempt an observed refusal. Keep
        # yielding, but do not let a busy reply preserve stale advice.
        weekly.require(result is not UNCONFIRMED)
        raise
    if result is UNCONFIRMED:
        return UNCONFIRMED
    if request_status:
        check_client()

    # Keep arbitrary peer data out of stdout even if the reader changes.
    weekly.require(type(result) is dict)
    if stored:
        cycle_days = 'cycle_settings' in result
    if rain_fields:
        samples = result.pop('clear_samples', None)
        weekly.require(type(samples) is int and samples == 2 and 'cycle_counter' not in result)
    fields = {'cycle_days', 'cycle_settings'} if cycle_days else {'program'}
    counter = stored and 'cycle_counter' in result
    if counter:
        fields = {'cycle_counter'}
    weekly.require(result.keys() == PROGRAM_REPORT.keys() | fields and
                   all(type(result[k]) is type(v) and result[k] == v for k, v in PROGRAM_REPORT.items()))
    if counter:
        weekly.require(type(result['cycle_counter']) is int and result['cycle_counter'] == 3)
        return b'Garden Cyclic counter | 3\n'
    if cycle_days:
        count = result['cycle_days']
        settings = result['cycle_settings']
        weekly.require(type(settings) is dict and settings.keys() == {'days', 'delay', 'at', 'minutes'})
        delay, at, minutes = settings['delay'], settings['at'], settings['minutes']
        weekly.require(type(count) is int and type(settings['days']) is int and count == settings['days']
                       and type(delay) is int and (delay, count) in ((0, 3), (1, 3), (1, 4), (1, 6))
                       and type(at) is str and re.fullmatch(r'(?:0[1-9]|1[0-9]|2[0-3]):00', at)
                       and type(minutes) is int and 1 <= minutes <= 59)
        return (f'Garden Cyclic estimate | {count} days | Delay {delay} | {at} | {minutes} min\n'
                .encode('ascii'))
    program = result['program']
    weekly.require(type(program) is dict and program.keys() == {'mode', 'days', 'starts', 'minutes'})
    days, starts, minutes = program['days'], program['starts'], program['minutes']
    weekly.require(type(program['mode']) is str and program['mode'] == 'weekly' and
                   type(minutes) is int and 1 <= minutes <= 59 and
                   type(days) is list and days and days == sorted(set(days)) and
                   all(type(day) is int and 0 <= day < 7 for day in days) and
                   type(starts) is list and len(starts) == 4)
    (row, at), = [(n, value) for n, value in enumerate(starts, 1) if value is not None]
    weekly.require(type(at) is str and re.fullmatch(r'(?:[01][0-9]|2[0-3]):[0-5][0-9]', at))
    names = ' '.join(weekly.WEEK[day] for day in days)
    return f'Garden Weekly estimate | {names} | Start {row} | {at} | {minutes} min\n'.encode('ascii')


def countdown_line(weekly, timer):
    # The worker's decoder is for control decisions. Read the status bytes
    # separately so the unclassified tag stays outside that decision path.
    timer.put(timer.session, weekly.transport.REFRESH)
    link = timer.link
    link.settle(SETTLE_SECONDS)
    raw = weekly.transport.att(link, struct.pack('<BH', 10, timer.status), link.cutoff)
    weekly.require(type(raw) is bytes and len(raw) == 7)
    state, tag, hours, minutes, seconds, _, tail = raw
    weekly.require(state == 89 and tag in (0, 1) and tail == 0)
    weekly.require(hours < 24 and minutes < 60 and seconds < 60)
    remaining = hours*3600 + minutes*60 + seconds
    weekly.require(1 <= remaining <= 10800)
    weekly.transport.timely(link.cutoff)
    # Neither tag proves flow or identifies a schedule.
    label = 'manual' if tag == 1 else 'unclassified'
    return f'Garden countdown | {label} | {remaining}\n'.encode('ascii')


def rain_indicator_line(weekly, timer, check_client):
    # The last field changed during an app-controlled pause. Its units
    # and meaning remain unconfirmed. Never pass this result to control.
    timer.put(timer.session, weekly.transport.REFRESH)
    link = timer.link
    link.settle(SETTLE_SECONDS)
    request = struct.pack('<BH', 10, timer.status)
    first = weekly.transport.att(link, request, link.cutoff)
    weekly.require(type(first) is bytes and len(first) == 7 and first[:5] == bytes((88, 0, 0, 0, 0)))
    check_client(link)
    # Keep the first reading's absolute deadline. StatusLink.arm verifies
    # the gap before the second request even if the wait returns early.
    link.settled = link.received_at + RAIN_SAMPLE_GAP
    weekly.require(time.monotonic() + RAIN_SAMPLE_GAP < link.cutoff)
    link.settle(RAIN_SAMPLE_GAP)
    second = weekly.transport.att(link, request, link.cutoff)
    weekly.require(type(second) is bytes and second == first)
    check_client(link)
    return f'Garden rain indicator | {second[6]}\n'.encode('ascii')


def status_check(weekly, data, fd, *, countdown, rain=False):
    weekly.require(not (rain and countdown))
    peer = binding(weekly, data)
    check_client = client_guard(weekly, fd)

    class StatusLink(weekly.ProgramLink):
        # The worker normally relies on its parent for the sample deadline.
        # Keep that ceiling and a single cutoff for the refresh and its ACK.
        sample_by = settled = None

        def arm(self):
            self.until = min(self.until, self.cutoff)
            super().arm()
            check_client(self)
            now = time.monotonic()
            weekly.require(now < self.until and (self.settled is None or now >= self.settled))

        def recv(self, size):
            reply = super().recv(size)
            now = time.monotonic()
            weekly.require(type(reply) is bytes and self.received_at <= now < self.until)
            if self.sample_by is not None and self.settled is None:
                # Timer.put validates the ACK before either settling wait.
                self.settled = self.received_at + SETTLE_SECONDS
                self.cutoff = min(self.sample_by, self.settled + 2.5)
                check_client()
            return reply

    began = time.monotonic()
    # Only reopen before discovery. Both attempts share the reader lock,
    # client checks and the original opening budget. Never repeat a refresh.
    opening = (weekly.channel(peer, stored_client=check_client) if rain else
               weekly.channel(peer, report_connect_loss=not countdown))
    with opening as channel:
        connected = time.monotonic()
        weekly.require(0 <= connected - began < 15)
        link = StatusLink(channel.link, channel.worker, channel.reader)
        link.cutoff = connected + 17
        timer = weekly.transport.Timer(link, False)
        ready = time.monotonic()
        weekly.require(connected <= ready < link.cutoff)
        link.sample_by = ready + 5.3
        link.cutoff = ready + 2.2
        if rain:
            line = rain_indicator_line(weekly, timer, check_client)
        elif countdown:
            line = countdown_line(weekly, timer)
        else:
            result = timer.sample()
            weekly.require(result == {'mode': 'idle', 'seconds': 0} and type(result['seconds']) is int)
            line = b'Garden idle verified\n'
        received = link.received_at
        weekly.require(link.settled <= received < link.cutoff)
    if rain:
        # A bridge command can start while the channel closes, after
        # its last worker probe. Withhold the earlier observation then.
        with open(weekly.transport.__file__, 'rb') as worker:
            weekly.check_worker(worker)
    check_client()
    now = time.monotonic()
    weekly.require(0 <= now - received < 3 and now < link.sample_by)
    return line


def main(args):
    try:
        flag, = args
        if ((flag not in ESTIMATES and flag not in ('--time-idle', '--countdown', '--rain-status')) or
                sys.platform != 'linux' or sys.version_info < (3, 8) or
                not sys.flags.isolated or not sys.flags.no_site or sys.stdin.isatty() or
                sys.stdout.isatty() or not ordinary_account()):
            return 1
        data = sys.stdin.buffer.read(SIZE)
        if len(data) != SIZE or sys.stdin.buffer.read(1) != b'':
            return 1
        if __name__ == '__main__':
            sys.path.append(str(Path(__file__).resolve().parent))
        import weekly
        fd = sys.stdout.fileno()
        try:
            if flag in ESTIMATES:
                line = estimate(weekly, data, fd, **ESTIMATES[flag])
                if line is UNCONFIRMED:
                    client_guard(weekly, fd)
                    return 77  # No output, timer state unconfirmed.
                if flag == '--rain-plan-status':
                    # A legacy estimate cannot be mistaken for a checked sample.
                    line = b'Rain fields clear | ' + line
            else:
                line = status_check(weekly, data, fd, countdown=flag == '--countdown', rain=flag == '--rain-status')
        except weekly.ReaderBusy:
            return 75  # temporary conflict, no output or retry
        except weekly.ConnectionAttemptLost:
            return 76 if flag == '--time-idle' else 1
        except weekly.StoredConnectionLost:
            return 76 if flag in ('--program-status', '--rain-status', '--rain-plan-status') else 1
        # One short pipe write after closing the channel. No buffered text
        # or diagnostics to flush if the UI already closed its end.
        if os.write(fd, line) != len(line):
            return 1
        return 0
    except (Exception, KeyboardInterrupt):
        # Errors can contain the peer address or transport details.
        return 1


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    sys.exit(main(sys.argv[1:]))
