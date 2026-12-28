"""Single-field edits anchored to complete, independently enrolled records.

Captured-plan transitions need both enrolled frames. Direct dashboard edits
use one sealed template and the complete current program. No change can
fill missing parts of a live observation.
"""
from collections import namedtuple
from datetime import datetime
from math import ceil
import time
from zoneinfo import ZoneInfo

from weekly_change import Review, Transfer, require, scope
from weekly_journal import (CHOICES, DELAYED_DIRECT_FIELDS, DIRECT_FIELDS,
                            SHORT_ANCHOR_FIELDS, permitted_change)


# Captured transitions and direct template edits have separate permissions.
WEEKLY_FIELDS = frozenset(('duration', 'weekdays', 'minute'))


def permits_choice(host, choice):
    from program_host import Host, LocalSession
    from program_enrollment import Catalog, DirectEdit
    owner = host.host if type(host) is LocalSession else host
    if not (type(owner) is Host and type(owner.catalog) is Catalog and
            owner.one_minute_plans is True and callable(owner.dashboard_guard) and
            host.one_minute_plans is True and host.practice is False and host.device_check is True):
        return False
    field = choice.field
    switch, delayed = host.day_switch, host.next_day
    if field in DIRECT_FIELDS:
        return (type(owner.direct_edit) is DirectEdit and
                choice == owner.direct_edit.choice == owner.choice == host.choice and
                delayed is owner.direct_edit.delayed and switch is False)
    if field == 'one_minute_mode':
        return delayed is False and switch is True
    if delayed is True:
        return switch is False and field in ('day_mode', 'interval')
    if delayed is not False:
        return False
    if switch is True:
        return field == 'day_mode'
    return switch is False and field in WEEKLY_FIELDS


def enrolled(host, choice, pair):
    observed = host.enrolled_pair(choice)
    return (type(observed) is tuple and len(observed) == 2 and
            all(type(p) is bytes for p in observed) and observed == pair)


class Selection(namedtuple('Selection', 'field current proposed')):
    __slots__ = ()

    def __new__(cls, field, current, proposed):
        require(type(field) is str and field in CHOICES, 'field')
        require(permitted_change(field, current, proposed), 'choices')
        return super().__new__(cls, field, current, proposed)


def record(hour, field, value):
    """Exact expected shape under a single whole-hour calibration."""
    require(type(hour) is int and 1 <= hour <= 23, 'hour')
    require(type(field) is str and field in CHOICES and field not in DIRECT_FIELDS and
            type(value) is int and value in CHOICES[field], 'field')
    content = bytearray([0, 15, 127] + [255, 0] * 3 + [hour] + [0]*10)
    if field in ('day_mode', 'one_minute_mode'):
        if field == 'one_minute_mode':
            content[1] = 1
        # Separate from the day-interval example. Both sides are due today.
        # The three-day record retains the old start and has no initial delay.
        if value == 1:
            content[2], content[12], content[14] = 0, 3, hour
        return bytes(content)
    if field == 'interval':
        content[2], content[11], content[14] = 0, 1, hour
    content[{'duration': 1, 'weekdays': 2, 'minute': 10, 'interval': 12}[field]] = value
    return bytes(content)


def short_cyclic_record(hour, delayed):
    """Exact short Cyclic comparison frame. This never enrolls a reference."""
    require(type(delayed) is bool, 'selection')
    if not delayed:
        return record(hour, 'one_minute_mode', 1)
    full = record(hour, 'interval', 3)
    return full[:1] + b'\x01' + full[2:]


def validate(host, choice, pair):
    require(type(choice) is Selection and Selection(*choice) == choice, 'selection')
    require(permits_choice(host, choice), 'selection')
    require(type(pair) is tuple and len(pair) == 2 and all(type(p) is bytes for p in pair),
            'records')
    delayed = getattr(host, 'next_day', False)
    if choice.field in DIRECT_FIELDS:
        proof = host.direct_proof(choice)
        require(pair == proof.frames, 'records')
        return proof
    # The three-day entry is exactly the captured one-day interval record.
    # Never synthesize a new delay or use the ordinary zero-delay switch.
    wanted = tuple(record(host.hour, 'interval', 3)
                   if delayed and choice.field == 'day_mode' and n == 1 else
                   record(host.hour, choice.field, n) for n in choice[1:])
    require(wanted == pair, 'records')
    require(enrolled(host, choice, pair), 'enrollment')
    if getattr(host, 'day_switch', False) or delayed:
        require(callable(getattr(host, 'same_switch_day', None)), 'enrollment')
    # Keep the original digest order for duration receipts on both versions.
    return tuple(sorted(pair)) if choice.field == 'duration' else pair


class ProgramTransfer(Transfer):
    def __init__(self, host, clock, choice, pair, *, opening_journal=None):
        super().__init__(host, clock, revalidate=self.verify_session)
        self._opening_journal = opening_journal
        self._save_opening = None
        self.replacement_guard = None
        self.closed_save_loss = None
        self.choice, self.pair = choice, pair
        self.switch = getattr(host, 'day_switch', False)
        self.practice = getattr(host, 'practice', False)
        self.device = getattr(host, 'device_check', False)
        self.delayed = getattr(host, 'next_day', False)

    def _channel(self):
        # Consume this eligibility before opening, even if no packet is sent.
        # Readback, confirmation and recovery cannot borrow a Save opening.
        journal, self._opening_journal = self._opening_journal, None
        if journal is None:
            opening, self._save_opening = self._save_opening, None
            if opening is not None:
                require(len(self.links) == self.last_confirmed == 1 and not self.attempted and
                        self.host.target == self.pair[1] and not self.host.sent and not self.host.recovery,
                        'opening')
                return self.host.channel(save_transfer=self, opening=opening)
            return super()._channel()
        from weekly import PROGRAM_OPEN_SECONDS
        started = self.last
        end = started + PROGRAM_OPEN_SECONDS

        def check():
            require(not self.links and not self.last_confirmed and not self.attempted and
                    self.host.choice == self.choice and journal.pending() is None, 'review')
            self.guard(end, expiry='opening-window')

        return self.host._read_opening(self.peer, check, program_started=started)

    def verify_session(self):
        if self.replacement_guard is not None and not self.attempted:
            self.replacement_guard()
        require(type(self.host.peer) is bytes and self.host.peer == self.peer and
                getattr(self.host, 'day_switch', False) is self.switch and
                getattr(self.host, 'next_day', False) is self.delayed and
                getattr(self.host, 'device_check', False) is self.device and
                getattr(self.host, 'practice', False) is self.practice, 'session')
        if self.switch or self.device:
            validate(self.host, self.choice, self.pair)
        if self.switch or self.delayed or self.choice.field in DIRECT_FIELDS:
            require(self.host.same_switch_day(int(self.wall)) is True, 'day')

    def validate_change(self, expected, change_to):
        validate(self.host, self.choice, self.pair)
        require((expected, change_to) == self.pair, 'records')


class ProgramReview(Review):
    def __init__(self, host, choice, pair, journal, clock=time):
        binding_pair = validate(host, choice, pair)
        require(journal.pending() is None, 'pending')
        self.tx = ProgramTransfer(host, clock, choice, pair, opening_journal=journal)
        self.before, self.after = pair
        self.current, self.proposed = choice.current, choice.proposed
        self.prepare(host, binding_pair, journal)

    def submit(self, challenge, choice, *, opening=None):
        tx = self.tx
        if type(choice) is not Selection or choice != tx.choice:
            self.challenge = None
        tx._save_opening = opening
        try:
            return self.save(challenge, self.current)
        finally:
            tx._save_opening = None
            tx.replacement_guard = None

    def check_binding(self, token):
        tx = self.tx
        tx.validate_change(self.before, self.after)
        require(tx.choice[1:] == (self.current, self.proposed) and
                scope(tx.host, validate(tx.host, tx.choice, tx.pair), token) == self.binding, 'binding')

    def receipt(self, token):
        self.check_binding(token)
        tx = self.tx
        require(tx.device is True, 'session')
        created = ceil(tx.clock.time())
        if tx.choice.field in DIRECT_FIELDS:
            require(tx.host.same_switch_day(created) is True, 'day')
        self.booked = self.journal.begin(token, self.binding, self.current, self.proposed,
                                         created, field=tx.choice.field)
        return self.booked

    def save(self, challenge, current):
        result = super().save(challenge, current)
        if result != 'readback':
            return result
        try:
            return self._confirm_storage()
        except (Exception, KeyboardInterrupt):
            return 'uncertain'

    def _confirm_storage(self):
        tx = self.tx
        receipt, self.booked = self.booked, None
        # The first fresh link has already read the complete result and
        # closed. Keep the writer's original deadline. A second reader gets
        # its own short budget and has no dispatch step or input from the UI.
        require(receipt and tx.attempted and len(tx.links) == 3 and tx.last_confirmed == 3 and
                self.binding == receipt['binding'] and self.journal.verify(receipt) is True, 'receipt')
        reader = Transfer(tx.host, tx.clock, revalidate=tx.verify_session)
        reader.layout = tx.layout
        reader.until = min(reader.until, tx.last + 45)
        tx.pause(1.5)
        reader.inspect(self.after)
        require(reader.peer == tx.peer and reader.layout == tx.layout and
                len(reader.links) == 1 and not reader.attempted and
                all(link is not reader.links[0] and link.fileno() == -1 for link in tx.links), 'closure')
        def final_check():
            require(self.journal.verify(receipt) is True, 'receipt')
            require(scope(tx.host, validate(tx.host, tx.choice, tx.pair), receipt['attempt'])
                    == self.binding, 'binding')
        reader.guard(reader.until, final_check)
        self.journal.settle(receipt, 'proposed')
        return 'stored'


def verify_stored(host, hour, journal, clock=time):
    """Read-only recovery. Proves the full record, never future execution."""
    require(getattr(host, 'device_check', False) is True, 'session')
    pending = journal.pending()
    require(pending and type(hour) is int and host.hour == hour, 'pending')
    choice = Selection(pending.get('field','duration'), pending['before'], pending['after'])
    require(permits_choice(host, choice), 'selection')
    switching = getattr(host, 'day_switch', False)
    delayed = getattr(host, 'next_day', False)
    practice = getattr(host, 'practice', False)
    pair = host.enrolled_pair(choice)
    proof = validate(host, choice, pair)
    require(pending['binding'] == scope(host, proof, pending['attempt']), 'binding')
    # The receipt always stays bound to the attempted edit, even if the
    # user has since restored the first captured Weekly plan independently.
    # Never use a later capture, a calculated duration or a date guess.
    baseline = anchor = None
    date_bound = choice.field == 'cycle_minutes' or choice.field in DELAYED_DIRECT_FIELDS
    short_edit = choice.field in SHORT_ANCHOR_FIELDS
    if short_edit:
        require(host.recovery is True and host.direct_created == pending['created'] and
                host.target is None and not host.sent, 'recovery')
        created = datetime.fromtimestamp(pending['created'], ZoneInfo(host.zone)).date()
        require(host.today >= created, 'day')
        date_bound = host.today == created
        require(delayed is (choice.field in ('short_next_cycle', 'short_delay')), 'selection')
        week = record(hour, 'one_minute_mode', 0)
        if choice.field == 'short_delay':
            layout, anchor = host.catalog.saved('weekly-1')
            require(layout == host.layout and anchor == week, 'records')
            cycles = (short_cyclic_record(hour, False), short_cyclic_record(hour, True))
            expected = cycles
        else:
            cycles = (short_cyclic_record(hour, delayed),)
            expected = (week, cycles[0])
        require(pair == tuple(expected[n] for n in choice[1:]), 'records')
        if host.catalog.seed == 'weekly':
            layout, baseline = host.catalog.saved('weekly')
            require(layout == host.layout and baseline == record(hour, 'duration', 15), 'records')
    if date_bound:
        require(host.same_switch_day(pending['created']) is True, 'day')
    require(clock.time() >= pending['created'] + 240, 'wait')

    def verify_session():
        if short_edit:
            require(host.recovery is True and host.direct_created == pending['created'] and
                    host.target is None and not host.sent and host.today >= created and
                    (host.today == created) is date_bound, 'recovery')
            if anchor is not None:
                require(host.catalog.saved('weekly-1') == (host.layout, anchor), 'binding')
            if baseline is not None:
                require(host.catalog.seed == 'weekly' and
                        host.catalog.saved('weekly') == (host.layout, baseline), 'binding')
        if choice.field in DIRECT_FIELDS:
            require(validate(host, choice, pair) == proof, 'binding')
            if date_bound:
                require(host.same_switch_day(pending['created']) is True, 'day')
        require(type(host.hour) is int and host.hour == hour and enrolled(host, choice, pair) and
                getattr(host, 'device_check', False) is True and
                getattr(host, 'day_switch', False) is switching and
                getattr(host, 'next_day', False) is delayed and
                getattr(host, 'practice', False) is practice, 'session')

    tx = Transfer(host, clock, revalidate=verify_session)
    observed = tx.inspect(None)
    restored = baseline is not None and observed == baseline
    anchored = anchor is not None and observed == anchor
    require(restored or anchored or observed in pair, 'record-mismatch')
    tx.inspect(observed)
    require(journal.verify(pending) is True, 'receipt')
    cutoff = min(tx.until, tx.last + 120)

    def final_check():
        require(journal.verify(pending) is True, 'receipt')
        if short_edit:
            # verify_session checks the attempt and lookup days through the
            # final guard. A restored first Weekly is outside the pair, and
            # an exact late Cyclic observation must leave the receipt open.
            return
        # An interval alone cannot identify the first date after rollover.
        # A later exact Weekly restoration can still close a pending switch.
        observed_value = choice.current if observed == pair[0] else choice.proposed
        if (switching or delayed) and (choice.field == 'interval' or observed_value == 1):
            require(host.same_switch_day(pending['created']) is True, 'day')

    tx.guard(cutoff, final_check)
    require(not tx.attempted and tx.last_confirmed == len(tx.links) == 2 and
            all(link.fileno() == -1 for link in tx.links), 'closure')
    if short_edit and not date_bound and observed in cycles:
        # The exact shape still cannot establish a first day. Report the
        # observation without consuming the receipt or enabling another save.
        return 'cycle-pending'
    # A separate Weekly return says nothing about the attempted change.
    if anchored:
        journal.settle(pending, 'anchored')
        return 'weekly-short'
    if restored:
        journal.settle(pending, 'restored')
        return 'restored'
    outcome = 'original' if observed == pair[0] else 'proposed'
    journal.settle(pending, outcome)
    return outcome
