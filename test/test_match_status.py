"""Isolated UI discovery processes with real private pipes and fictional reports only."""
from contextlib import closing
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent))
import test_discovery as direct
import test_bluez_select as bluez
import check_host


def fixture(method, case, descriptor):
    """No Bluetooth, system bus, pairing, status, or network access."""
    raw, bus = direct.D, bluez.b
    native = method == 'direct'
    if descriptor != 3:
        os.dup2(descriptor, 3)
        os.close(descriptor)

    def offline(event, args):
        if event in ('socket.connect', 'socket.bind', 'subprocess.Popen', 'os.system'):
            raise AssertionError(event)
        # Python reports -1 while adopting an existing descriptor.
        if event == 'socket.__new__' and args[1] not in (-1, socket.AF_UNIX):
            raise AssertionError(event)

    sys.addaudithook(offline)
    sys.platform = 'linux'
    sys.argv = [method, '--match-status']
    if case == 'extra':
        sys.argv.append('extra')
    host = dict(singleAdapter=case != 'multiple', powered=case != 'off', le=True,
                regularAccount=True, socketAvailable=True, discoveryListed=native,
                result='check-discovery' if native != (case == 'method') else 'selection-needed')
    check_host._editor_identity = lambda: None if case == 'privileged' else (900, 900)
    check_host.regular_account = lambda: True
    checked = []
    def check():
        checked.append(True)
        return host
    check_host.check = check
    events = [bluez.added()]
    inventory = bluez.initial()
    if case == 'cached':
        inventory[bluez.PERIPHERAL] = {bus.DEVICE: bluez.row()}
    if case == 'early-stop':
        events.append(('PropertiesChanged', bus.ADAPTER, (bus.ADAPTER_IF, {'Discovering':False}, [])))
    if case == 'ambiguous':
        events.append(bluez.added(bluez.row(Address=bluez.ADDR[:-2]+'A1'), bluez.OTHER))
    if case == 'success':
        events.append(bluez.added(bluez.row(Name=direct.name.decode(), Address=bluez.ADDR[:-2]+'A1'),
                                  bluez.OTHER))
    handle = bluez.Fake(events, inventory)
    raw.time.monotonic = lambda: handle.now
    raw.time.time = lambda: 1000 + handle.now

    class Radio(direct.Radio):
        closed = False
        def recv(self, size):
            if not self.replies:
                handle.now += self.timeout
            elif self.replies[0][0] == 19:
                handle.now = .2
            if self.sent[-1] == raw.START and case == 'interrupt':
                signal.raise_signal(signal.SIGTERM)
            return super().recv(size)

        def settimeout(self, seconds):
            super().settimeout(seconds)
            self.timeout = seconds

        def close(self):
            self.closed = True

    reports = [direct.report()]
    if case == 'ambiguous':
        reports.append(direct.report(addr=bytes([199])*6, flags=4))
    if case == 'success':
        reports.append(direct.report(direct.field(9,direct.sibling)+direct.field(7,raw.SERVICE),
                                     addr=bytes([199])*6))
    packets = [direct.packet(18, report) for report in reports]
    if case == 'early-stop':
        packets.append(direct.packet(19, raw.LE + b'\0'))
    radio = Radio(packets)
    raw.channel = lambda: closing(radio)
    def discover(address, cancelled):
        assert address == bus.BUS
        if case == 'interrupt':
            handle.poll = lambda _: signal.raise_signal(signal.SIGTERM)
        return bus.observe(handle, cancelled, 12)
    bus.discover_bus = discover

    try:
        raw.run((raw if native else bus).main)
    except SystemExit as stopped:
        scanned = case in ('success', 'miss', 'ambiguous', 'cached', 'interrupt', 'expired-scan', 'early-stop')
        assert bool(checked) == (scanned or case in ('off', 'method', 'multiple'))
        commands = [raw.READ, raw.START] if case == 'early-stop' else [raw.READ, raw.START, raw.STOP]
        assert radio.sent == (commands if native and scanned else [])
        assert radio.closed == (native and scanned)
        if not native and scanned:
            assert handle.calls[:3] == ['GetManagedObjects', 'SetDiscoveryFilter', 'StartDiscovery']
            assert handle.calls.count('StopDiscovery') == int(case != 'early-stop')
        else:
            assert not handle.calls
        if case == 'early-stop':
            assert 0 < handle.now <= .2
        elif scanned and case not in ('expired-scan', 'interrupt'):
            assert handle.now == 12
        raise SystemExit(stopped.code)


class MatchStatus(unittest.TestCase):
    def invoke(self, method, case, expected, line=None, stamp='1090000'):
        native = method == 'direct'
        name = direct.name if native else bluez.NAME.encode('ascii')
        if line is None:
            line = name + b'\n'
        flags = '-ISB' if native else '-IB'
        if case == 'wrong-flags':
            flags = '-IB' if native else '-ISB'
        parent, child = socket.socketpair(type=socket.SOCK_DGRAM if case == 'bad-fd' else socket.SOCK_STREAM)
        with parent:
            with child:
                cmd = [sys.executable, flags, str(HERE), '--fixture', method, case, str(child.fileno())]
                options = dict(pass_fds=(child.fileno(),), timeout=5, capture_output=True,
                               env={'GARDEN_SETUP_END_MS':stamp})
                if case == 'success':
                    # Node can finish writing and close its end of stdin
                    # before Python starts validating the socket.
                    writer, reader = socket.socketpair()
                    with reader:
                        with writer:
                            writer.sendall(line)
                        process = subprocess.run(cmd, stdin=reader, **options)
                else:
                    process = subprocess.run(cmd, input=line, **options)
            self.assertEqual(process.stderr, b'', process.stderr.decode(errors='replace'))
            self.assertEqual(process.stdout, b'')
            self.assertEqual(process.returncode, expected)
            if case == 'bad-fd':
                return
            parent.settimeout(1)
            payload = parent.recv(241)
            self.assertEqual(parent.recv(1), b'')
        if expected:
            self.assertEqual(payload, b'')
        else:
            address = 'C1:02:08:03:04:81' if native else bluez.ADDR
            expected = dict(name=name.decode(), address=address, addressType='public', seenAt=1000)
            self.assertLessEqual(len(payload), 240)
            self.assertEqual(payload, json.dumps(expected, separators=(',', ':')).encode('ascii'))

    def test_exact_fresh_identifier_only_on_descriptor_three(self):
        for method in ('direct', 'bluez'):
            self.invoke(method, 'success', 0)
            self.invoke(method, 'miss', 3, b'GL7001A--1234567\n')
            self.invoke(method, 'ambiguous', 3)
        self.invoke('bluez', 'cached', 3)

    def test_no_discovery_for_invalid_or_extra_input(self):
        for line in (b'', direct.name, direct.name.lower()+b'\n', direct.name+b'\r\n',
                     direct.name+b'\nX', b'GL7001A--A2345\xff6\n', b'A'*250):
            self.invoke('direct', 'malformed', 1, line)
        self.invoke('bluez', 'malformed', 1, bluez.NAME.encode()+b'\n\n')

    def test_wrong_method_account_host_flags_or_output_never_scan(self):
        for method in ('direct', 'bluez'):
            for case in ('wrong-flags', 'off', 'method', 'multiple', 'privileged', 'bad-fd', 'extra'):
                with self.subTest(method=method, case=case):
                    self.invoke(method, case, 1)

    def test_interrupt_and_deadline_always_release_owned_discovery(self):
        for method in ('direct', 'bluez'):
            self.invoke(method, 'interrupt', 1)
            self.invoke(method, 'expired-scan', 1, stamp='1006000')
            self.invoke(method, 'expired', 1, stamp='1000000')
            self.invoke(method, 'invalid-end', 1, stamp='bad')

    def test_early_end_after_one_match_never_approves_or_stops_twice(self):
        for method in ('direct', 'bluez'):
            self.invoke(method, 'early-stop', 1)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--fixture']:
        fixture(sys.argv[2], sys.argv[3], int(sys.argv[4]))
    else:
        unittest.main()
