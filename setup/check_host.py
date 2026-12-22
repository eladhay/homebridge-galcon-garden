"""Local Linux Bluetooth checks. No discovery, peripheral, power or configuration commands."""
import ctypes
import json
import os
from pathlib import Path
import socket
import struct
import sys
import time

# The management socket only exchanges these empty read queries with the local kernel.
QUERIES = {'commands': (2, 0xffff), 'adapters': (3, 0xffff), 'radio': (4, 0)}
DISCOVERY = 58
POWERED = 1
LE = 512

def expect(v):
    if not v:
        raise ValueError('unexpected local response')

def channel():
    sock = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_RAW, socket.BTPROTO_HCI)
    try:
        bind = ctypes.CDLL(None, use_errno=True).bind
        bind.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        bind.restype = ctypes.c_int
        addr = struct.pack('=HHH', socket.AF_BLUETOOTH, 0xffff, 3)
        if bind(sock.fileno(), addr, len(addr)) != 0:
            raise OSError('unavailable')
        return sock
    except BaseException:
        sock.close()
        raise

def query(sock, name):
    code, index = QUERIES[name]
    packet = struct.pack('<HHH', code, index, 0)
    end = time.monotonic() + 2
    sock.settimeout(2)
    expect(sock.send(packet) == len(packet))
    for _ in range(100):
        remaining = end - time.monotonic()
        expect(remaining > 0)
        sock.settimeout(remaining)
        response = sock.recv(8192)
        expect(time.monotonic() < end)
        expect(len(response) >= 6)
        event, adapter, length = struct.unpack_from('<HHH', response)
        if event not in (1, 2) or adapter != index:
            continue
        expect(length >= 3 and len(response) == length + 6)
        op, status = struct.unpack_from('<HB', response, 6)
        if op != code:
            continue
        expect(event == 1 and not status)
        return response[9:]
    raise ValueError('busy')

def inspect(sock):
    data = query(sock, 'commands')
    expect(len(data) >= 4)
    count, events = struct.unpack_from('<HH', data)
    expect(len(data) == 4 + (count+events)*2)
    ops = struct.unpack_from('<%dH' % count, data, 4)
    expect(3 in ops and 4 in ops)
    devices = query(sock, 'adapters')
    expect(len(devices) >= 2)
    size = struct.unpack_from('<H', devices)[0]
    expect(len(devices) == 2 + size*2)
    result = dict(singleAdapter=devices == b'\x01\0\0\0', discoveryListed=DISCOVERY in ops,
                  le=None, powered=None)
    if result['singleAdapter']:
        info = query(sock, 'radio')
        expect(len(info) == 280)
        supported, active = struct.unpack_from('<II', info, 9)
        result.update(le=bool(supported & active & LE), powered=bool(active & POWERED))
    return result

def assess(info):
    if not info['singleAdapter']:
        return 'one-adapter-needed'
    if not info['le'] or not info['powered']:
        return 'radio-unavailable'
    if not info['regularAccount'] or not info['socketAvailable']:
        return 'worker-unavailable'
    if not info['discoveryListed']:
        return 'selection-needed'
    return 'check-discovery'

def regular_account():
    if os.geteuid() == 0 or os.getuid() != os.geteuid():
        return False
    caps = [int(x.split(':')[1], 16) for x in Path('/proc/self/status').read_text().splitlines()
            if x.startswith(('CapEff:', 'CapPrm:'))]
    return caps == [0, 0]

def _editor_identity():
    """Check the local UI process before each socket, without importing setup tools."""
    try:
        uid, gid = os.getuid(), os.getgid()
        if (uid <= 0 or gid <= 0 or uid != os.geteuid() or gid != os.getegid()
                or 0 in os.getgroups()):
            return None
        # Linux reports real, effective, saved and filesystem IDs. CapBnd
        # only limits capabilities that could be acquired in the future.
        ids = {b'Uid': [str(uid).encode()] * 4, b'Gid': [str(gid).encode()] * 4}
        caps = {b'CapInh', b'CapPrm', b'CapEff', b'CapAmb'}
        seen = set()
        for line in Path('/proc/self/status').read_bytes().splitlines():
            key, _, value = line.partition(b':')
            if key in ids:
                if value.split() != ids[key]:
                    return None
            elif key in caps:
                value = value.strip()
                if not value or value.strip(b'0'):
                    return None
            else:
                continue
            if key in seen:
                return None
            seen.add(key)
        if seen == set(ids) | caps:
            return uid, gid
    except (AttributeError, OSError, ValueError):
        pass
    return None

def check(*, editor=False):
    if sys.platform != 'linux' or sys.version_info < (3, 8):
        return {'result': 'platform'}
    if editor:
        if (not sys.flags.isolated or not sys.flags.no_site or
                not sys.flags.dont_write_bytecode or sys.flags.optimize):
            return {'result': 'platform'}
        identity = _editor_identity()
        if identity is None:
            return {'result': 'account'}
    try:
        with channel() as sock:
            state = inspect(sock)
        if editor and _editor_identity() != identity:
            return {'result': 'account'}
        state.update(regularAccount=editor or regular_account(), socketAvailable=False)
        if state['regularAccount']:
            try:
                with socket.socket(socket.AF_BLUETOOTH, socket.SOCK_SEQPACKET, 0):
                    state['socketAvailable'] = True
            except OSError:
                pass
        return dict(state, result=assess(state))
    except (AttributeError, KeyError, OSError, ValueError, struct.error):
        return {'result': 'inspect-unavailable'}

MESSAGES = {
    'platform': 'Use this check on the Linux Bluetooth host with Python 3.8 or later.',
    'inspect-unavailable': 'Could not inspect the Linux Bluetooth adapter. Check the local host and its access policy.',
    'one-adapter-needed': 'This preview needs one available Bluetooth adapter at hci0.',
    'radio-unavailable': 'Bluetooth LE is off or unsupported. No radio settings were changed.',
    'worker-unavailable': 'The status worker needs an ordinary account with Bluetooth socket access and no extra capabilities.',
    'selection-needed': 'The local status socket opened. Linux did not list direct discovery. Keep an existing link. For a new timer see Optional BlueZ discovery in docs/INSTALL.md. Keep Homebridge unprivileged.',
    'check-discovery': 'The kernel lists discovery and the local socket opened. Confirm the timer separately before enabling status.'
}
def main():
    if sys.argv[1:] == ['--editor-access']:
        # UI X receives only a fixed outcome, including on a host with no radio.
        try:
            result = check(editor=True)['result']
            expect(type(result) is str and (result == 'account' or result in MESSAGES))
        except (Exception, KeyboardInterrupt):
            result = 'inspect-unavailable'
        print(result)
        return
    if sys.argv[1:] not in (['--check-host'], ['--check-host','--json']):
        print('Run with --check-host on the Linux bridge for a local check. No scan or timer connection.')
        return
    if not sys.flags.isolated or not sys.flags.no_site:
        raise SystemExit('Use python3 -ISB setup/check_host.py --check-host')
    state = check()
    if sys.argv[1:][-1] == '--json':
        print(json.dumps(state, sort_keys=True))
    else:
        print(MESSAGES[state['result']])
        print('No scan, pairing or connection was attempted. This check cannot establish range.')
    if state['result'] in ('inspect-unavailable', 'platform'):
        raise SystemExit(2)

if __name__ == '__main__':
    main()
