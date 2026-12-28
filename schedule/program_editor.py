"""Single-use, in-process review of the local dashboard selection."""
import re
import time

from program_change import Selection, permits_choice
from weekly import ReaderBusy, StoredConnectionLost
from weekly_change import Halt
from weekly_editor import Editor, expect


def _review_failure(error):
    # Never forward exception text, addresses, clock values or program bytes.
    # An unverified status (including a rain hold) says nothing about flow.
    if type(error) is StoredConnectionLost:
        return 'review-link'
    if type(error) is ReaderBusy:
        return 'review-busy'
    if type(error) is Halt and len(error.args) == 1 and type(error.args[0]) is str:
        return {'record-mismatch': 'review-mismatch', 'not-idle': 'review-idle',
                'opening-window': 'review-link'}.get(error.args[0], 'blocked')
    return 'blocked'


class Panel(Editor):
    def context(self):
        client = self.client
        switch, delayed = client.day_switch, client.next_day
        expect(client.device_check is True and client.practice is False)
        expect(type(switch) is bool and type(delayed) is bool and not (switch and delayed))
        expect(type(client.day) is int and type(client.hour) is int and type(client.zone) is str)
        details = dict(practice=False, day=client.day, hour=client.hour, zone=client.zone)
        if switch:
            details['daySwitch'] = True
        details['deviceCheck'] = True
        if delayed:
            details['nextDay'] = True
        return details

    def call(self, path, body):
        # Consume the approval before handing off, including malformed or
        # cancelled submissions. No browser parameter selects a radio or mode.
        valid = self.valid()
        previous, self.stage = self.stage, 'done'
        try:
            expect(valid and type(body) is dict)
            if path == '/cancel' and body == {}:
                return dict(state='cancelled')
            if path == '/state' and previous == 'new' and body == {}:
                self.displayed = self.context()
                self.stage = 'ready'
                return dict(state='ready', **self.displayed)
            expect(self.displayed == self.context())
            change = Selection(body['field'], body['current'], body['proposed'])
            expect(permits_choice(self.client, change))
            fields = change._asdict()
            if path == '/read' and previous == 'ready':
                expect(body == dict(fields, confirm='check-program'))
                try:
                    outcome, key, window = self.client.inspect(change)
                except (ReaderBusy, StoredConnectionLost, Halt) as error:
                    # The panel has consumed this read. No offer was issued.
                    return dict(state=_review_failure(error))
                if outcome in ('pending','busy','mismatch','expired','unreachable','not-idle'):
                    return dict(state=outcome)
                expect(outcome == 'matched' and re.fullmatch('[0-9a-f]{48}', key) and
                       self.displayed == self.context())
                expect(type(window) is int and 1 <= window <= 75)
                self.approval = dict(fields, challenge=key, confirm='save-program')
                self.deadline = min(self.deadline, time.monotonic() + window)
                self.stage = 'matched'
                left = int(self.deadline - time.monotonic())
                if left > 0 and self.valid():
                    return dict(fields, state='matched', challenge=key, seconds=left)
                self.stage = 'done'
                return dict(state='expired')
            if path == '/save' and previous == 'matched':
                expect(body == self.approval)
                outcome = self.client.commit(body['challenge'], change)
                expect(type(outcome) is str and
                       outcome in ('stored', 'interrupted', 'unsent', 'uncertain', 'save-link') and
                       self.displayed == self.context())
                if outcome == 'save-link':
                    expect(self.client.result == outcome and self.client.offer is None)
                return dict(state=outcome)
        except Exception:
            pass
        self.stage = 'done'
        return dict(state='uncertain' if path == '/save' else 'blocked')
