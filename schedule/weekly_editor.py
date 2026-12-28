"""Strict JSON and review lifetime checks for the UI X child."""
import time


def expect(ok):
    if not ok:
        raise ValueError('Review closed')


def unique(fields):
    value = dict(fields)
    expect(len(value) == len(fields))
    return value


class Editor:
    def __init__(self, client):
        self.client = client
        self.stage = 'new'
        self.deadline = self.opened = time.monotonic()
        self.deadline += 210
        self.epoch = time.time()
        self.approval = None

    def valid(self):
        now = time.monotonic()
        return (self.stage != 'done' and self.opened <= now < self.deadline and
                abs(now - self.opened - (time.time() - self.epoch)) < 1.5)
