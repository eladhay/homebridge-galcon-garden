"""Single-use program review and guarded transfer.

The installed host supplies complete records, the profile verifier,
explicit approval and a durable one-attempt journal. A browser request
cannot supply radio bytes or handles.
"""
from collections import namedtuple
from hashlib import sha256
import secrets
import struct


class Halt(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Halt(reason)


class Review:
    """Two explicit stages. Any save attempt consumes this review, even on error."""
    def prepare(self, host, pair, journal):
        self.journal = journal
        self.tx.inspect(self.before)
        self.cutoff = min(self.tx.until - 90, self.tx.last + 75)
        require(self.cutoff > self.tx.last + 5, 'reserve')
        self.challenge = secrets.token_hex(24)
        self.binding = scope(host, pair, self.challenge)

    def save(self, challenge, current):
        token, self.challenge = self.challenge, None
        require(token and challenge == token and type(current) is int and
                current == self.current, 'cancelled')
        self.tx.guard(self.cutoff)
        self.check_binding(token)
        require(self.journal.pending() is None, 'pending')
        started, receipt = False, None

        def booked():
            require(receipt and self.journal.verify(receipt) is True, 'receipt')

        def reserve():
            nonlocal started, receipt
            require(not started, 'order')
            self.tx.guard(self.cutoff)
            # A failed begin can have committed. Never infer a clean stop
            # from its exception, a missing reply or an empty journal alone.
            started = True
            receipt = self.receipt(token)
            booked()
            self.tx.guard(self.cutoff)

        try:
            self.tx.inspect(self.before, self.after, booked, reserve)
            require(self.tx.attempted, 'unconfirmed')
            self.tx.inspect(self.after)
            booked()
            self.tx.guard(self.tx.until)
            return 'readback'
        except (Exception, KeyboardInterrupt):
            if self.tx.attempted:
                return 'uncertain'
            if (not started and len(self.tx.links) == 2 and
                    all(link.fileno() == -1 for link in self.tx.links) and
                    self.journal.pending() is None):
                return 'interrupted'
            return 'unsent'


# Only the private dashboard can derive one field from a sealed template.
# Keep the old duration binding and distinguish changes to days or intervals.
MinuteProof = namedtuple('MinuteProof', 'context frames')
DaysProof = namedtuple('DaysProof', 'context frames')
StartProof = namedtuple('StartProof', 'context frames')
PlanProof = namedtuple('PlanProof', 'context frames')
ShortCycleProof = namedtuple('ShortCycleProof', 'context frames')
ShortNextCycleProof = namedtuple('ShortNextCycleProof', 'context frames')
ShortDelayProof = namedtuple('ShortDelayProof', 'context frames')
_DIRECT_PREFIX = {MinuteProof: b'garden-minutes-v1\x00', DaysProof: b'garden-days-v1\x00',
                  StartProof: b'garden-weekly-start-v1\x00',
                  PlanProof: b'garden-plan-v1\x00', ShortCycleProof: b'garden-short-cycle-v1\x00',
                  ShortNextCycleProof: b'garden-short-next-cycle-v1\x00',
                  ShortDelayProof: b'garden-short-delay-v1\x00'}


def scope(host, pair, attempt):
    require(type(host.peer) is bytes and len(host.peer) == 7 and host.peer[6] in (1, 2), 'binding')
    # Preserve the original receipt encoding and distinguish all scopes.
    prefix = b'garden-switch-v1\x00' if getattr(host, 'day_switch', False) is True else b''
    if getattr(host, 'next_day', False) is True:
        prefix = b'garden-next-day-v1\x00' + prefix
    if getattr(host, 'device_check', False) is True:
        prefix = b'garden-device-v1\x00' + prefix
    if type(pair) in _DIRECT_PREFIX:
        require(host.device_check is True and host.day_switch is False, 'binding')
        if type(pair) in (ShortCycleProof, StartProof):
            require(host.next_day is False, 'binding')
        elif type(pair) in (ShortNextCycleProof, ShortDelayProof):
            require(host.next_day is True, 'binding')
        prefix = _DIRECT_PREFIX[type(pair)] + pair.context + prefix
        pair = pair.frames
    return sha256(prefix + bytes.fromhex(attempt) + host.peer + b''.join(pair)).hexdigest()


class Transfer:
    """One session across independent ATT connections to the enrolled timer."""
    def __init__(self, host, clock, *, revalidate=None):
        self.host = host
        self.revalidate = revalidate
        self.peer = host.peer
        require(type(self.peer) is bytes and len(self.peer) == 7 and self.peer[6] in (1, 2), 'binding')
        self.clock = clock
        self.pause = getattr(host, "pause", clock.sleep)
        self.start = self.last = clock.monotonic()
        self.wall = clock.time()
        # The enclosing process and the owner's daily edit window can end
        # sooner. Reserve the final independent check against the earliest end.
        self.until = min(self.start + 210, getattr(host, 'until', self.start + 210))
        self.links = []
        self.last_confirmed = 0
        self.layout = None
        self.attempted = False

    def guard(self, limit, final_check=None, *, expiry='clock'):
        require(self.host.available() is True, 'busy')
        # Availability can refresh the host's authorization or calibration.
        # Count all of that work against the existing radio and clock limits.
        if final_check is not None:
            final_check()
        if self.revalidate is not None:
            self.revalidate()
        require(type(self.host.peer) is bytes and self.host.peer == self.peer, 'binding')
        now = self.clock.monotonic()
        require(self.last <= now < self.until and
                abs(self.clock.time() - self.wall - (now - self.start)) < 1.5, 'clock')
        require(now < limit, expiry)
        self.last = now
        return now

    def validate_change(self, expected, change_to):
        raise Halt('read-only')  # Only ProgramTransfer can authorize a change.

    def _channel(self):
        return self.host.channel()

    def inspect(self, expected, change_to=None, booked=None, reserve=None):
        number = len(self.links) + 1
        require(number <= 3, 'order')
        if change_to is not None:
            require(number == 2 and not self.attempted and callable(booked), 'order')
            self.validate_change(expected, change_to)
        if number > 1:
            self.pause(1.5)
        start = self.guard(self.until)
        if change_to is not None:
            require(start + 88 < self.until, 'reserve')
        end = min(start + 42, self.until)
        completed = False
        with self._channel() as link:
            require(all(old is not link and old.fileno() == -1 for old in self.links)
                    and link.fileno() >= 0, 'closure')
            self.links.append(link)
            self.guard(end)
            layout = self.host.profile(link, lambda: self.guard(end))
            require(type(layout) is tuple and len(layout) == 4 and
                    all(type(h) is int for h in layout), 'layout')
            program, status, manual, session = layout
            require(0 < program < status < manual < session < 65536 and
                    self.layout in (None, layout), 'layout')
            self.layout = layout
            if reserve is not None:
                # Discovery has no program writes. Book before the first
                # program read on this link, outside the final idle window.
                require(number == 2 and change_to is not None, 'order')
                self.guard(end)
                reserve()
                self.guard(end)
            read = struct.pack('<BH', 10, program)
            reading = struct.pack('<BH', 10, status)
            refresh = struct.pack('<BH', 18, session) + bytes((1, 2))
            refreshed = idle_at = None

            def exchange(packet, *, save=False):
                limit = min(self.guard(end) + 3, end)
                if save:
                    require(number == 2 and change_to is not None and not self.attempted and
                            packet == struct.pack('<BH', 18, program) + change_to, 'save')
                    # Recheck ownership after arming and after any journal I/O.
                    link.settimeout(0)
                    booked()
                    sent = self.guard(limit)
                    require(sent + 1 < limit and sent - refreshed < 6 and sent - idle_at < 3
                            and sent + 15 < end and sent + 62 < self.until, 'late')
                    if hasattr(link, 'write_before'):
                        # The final launcher and worker probes must not consume
                        # half a second after the last full authorization check.
                        link.write_before(min(limit - 1, refreshed + 6, idle_at + 3,
                                              end - 15, self.until - 62, sent + .5))
                    self.attempted = True
                else:
                    require(packet in (read, reading, refresh), 'operation')
                    link.settimeout(limit - self.guard(limit))
                    sent = self.guard(limit)
                    require(sent + 1 < limit, 'late')
                require(link.send(packet) == len(packet), 'short-send')
                link.settimeout(limit - self.guard(limit))
                self.guard(limit)
                reply = link.recv(64)
                # Prefer the radio's raw receive time. Even a plain link's
                # reply predates the potentially expensive authorization check.
                received = getattr(link, 'received_at', self.clock.monotonic())
                checked = self.guard(limit)
                require(sent <= received <= checked and type(reply) is bytes, 'reply')
                if packet[0] == 18:
                    require(reply == bytes([19]), 'ack')
                else:
                    require(reply[:1] == bytes([11]), 'read')
                return reply[1:], sent, received

            def sample(wanted):
                value = exchange(read)[0]
                require(len(value) == 20, 'read')
                require(wanted is None or value == wanted, 'record-mismatch')
                return value

            def compare(wanted):
                first = sample(wanted)
                self.pause(1.4)
                return sample(first)

            def idle():
                value, _, received = exchange(reading)
                require(len(value) == 7 and value[:5] == bytes([88, 0, 0, 0, 0])
                        and value[6] == 0, 'not-idle')
                return received

            first = compare(expected)
            _, refreshed, acknowledged = exchange(refresh)
            self.pause(1.2)
            idle_at = idle()
            require(1.2 - 1e-8 <= idle_at - acknowledged < 3.7, 'late')
            compare(first)
            if change_to is not None:
                idle_at = idle()
                # Never synthesize a full record from a partial read. Any
                # difference, even in an unused field, cancels the attempt.
                sample(first)
                exchange(struct.pack('<BH', 18, program) + change_to, save=True)
                self.pause(1.2)
                compare(change_to)
            else:
                idle()
            self.guard(end)
            completed = True
        require(completed and link.fileno() == -1, 'closure')
        self.guard(end)
        self.last_confirmed = number
        return first
