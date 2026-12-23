"""Linux integration test. Run /usr/bin/python3 -IB test/bluez-bus.py.

Always start a new session bus. The fake service and the selector use
separate connections, with no dependency on a running desktop or radio.
"""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import os
from pathlib import Path
import sys
import threading
import time
from unittest.mock import patch


ADAPTER = '/org/bluez/hci0'
SERVICE = 'e8680100-9c4b-11e4-b5f7-0002a5d5c51b'
NAME = 'GL7001A--AAAAAAA'
ADDRESS = bytes([194,0,0,0,0,1]).hex(':').upper()
DBUS = 'org.freedesktop.DBus'
MANAGER = DBUS + '.ObjectManager'
RADIO = 'org.bluez.Adapter1'
XML = f"""<node>
  <interface name="{MANAGER}">
    <method name="GetManagedObjects"><arg type="a{{oa{{sa{{sv}}}}}}" direction="out"/></method>
    <signal name="InterfacesAdded"><arg type="o"/><arg type="a{{sa{{sv}}}}"/></signal>
  </interface>
  <interface name="{RADIO}">
    <method name="SetDiscoveryFilter"><arg type="a{{sv}}" direction="in"/></method>
    <method name="StartDiscovery"/>
    <method name="StopDiscovery"/>
  </interface>
</node>"""


def exercise():
    from gi.repository import Gio, GLib
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'setup'))
    import bluez_select

    address = os.environ['DBUS_SESSION_BUS_ADDRESS']
    assert address.startswith('unix:') and ';' not in address
    flags = Gio.DBusConnectionFlags
    bus = Gio.DBusConnection.new_for_address_sync(
        address, flags.AUTHENTICATION_CLIENT | flags.MESSAGE_BUS_CONNECTION, None, None)
    V = GLib.Variant
    context = GLib.MainContext.new()
    loop = GLib.MainLoop.new(context, False)
    calls = []
    observation = []

    def daemon(method, parameters):
        return bus.call_sync(DBUS, '/org/freedesktop/DBus', DBUS, method, parameters,
                             None, Gio.DBusCallFlags.NONE, 1000, None).unpack()[0]

    def preflight(expected):
        # The production flag cannot accept an address. Point only this test
        # process at the bus created by dbus-run-session and use its real UID.
        existing = set(daemon('ListNames', None))
        count = len(calls)
        with patch.object(bluez_select, 'BUS', address), \
             patch.object(sys, 'argv', ['selector', '--check-discovery-support']), \
             redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
            bluez_select.raw.run(bluez_select.main)
        assert out.getvalue() == expected+'\n' and not err.getvalue()
        deadline = time.monotonic() + 1
        while set(daemon('ListNames', None)) != existing:
            assert time.monotonic() < deadline, 'Preflight left its bus connection open'
            time.sleep(.01)
        assert len(calls) == count, 'Preflight contacted a BlueZ object'

    def advertise(*_):
        # An unrelated device appears before the matching fresh report.
        for addr, name, service in [(ADDRESS[:-1]+'2', 'GL7001A--BBBBBBB',
                                     '00001800-0000-1000-8000-00805f9b34fb'),
                                    (ADDRESS, NAME, SERVICE)]:
            path = ADAPTER + '/dev_' + addr.replace(':', '_')
            props = {'Adapter': V('o', ADAPTER), 'Address': V('s', addr),
                     'AddressType': V('s', 'public'), 'Name': V('s', name),
                     'UUIDs': V('as', [service]), 'RSSI': V('n', -55),
                     'Connected': V('b', False), 'Blocked': V('b', False),
                     'Paired': V('b', False)}
            bus.emit_signal(None, '/', MANAGER, 'InterfacesAdded',
                            V('(oa{sa{sv}})', (path, {'org.bluez.Device1': props})))
        return False

    def handle(_, sender, path, interface, method, parameters, invocation):
        calls.append((sender, method, parameters.unpack()))
        if method == 'GetManagedObjects':
            adapter = {'Powered': V('b', True), 'Discovering': V('b', False)}
            invocation.return_value(V('(a{oa{sa{sv}}})', ({ADAPTER: {RADIO: adapter}},)))
        else:
            if method == 'StartDiscovery':
                # An early report can precede the method reply.
                advertise()
                # Include a real wait on this private bus. Counting startup
                # against the scan could hide a second matching device.
                time.sleep(.25)
                observation.append(time.monotonic())
            elif method == 'StopDiscovery':
                observation.append(time.monotonic())
            invocation.return_value(None)

    # Synchronous selector calls must not block dispatch on the fake service.
    info = Gio.DBusNodeInfo.new_for_xml(XML)
    context.push_thread_default()
    try:
        for path, interface in [('/', MANAGER), (ADAPTER, RADIO)]:
            bus.register_object(path, info.lookup_interface(interface), handle, None, None)
    finally:
        context.pop_thread_default()
    preflight('bluez-absent')
    owner = daemon('RequestName', V('(su)', ('org.bluez', 4)))
    assert owner == 1, 'Could not claim org.bluez on the private test bus'
    server = threading.Thread(target=loop.run, daemon=True)
    server.start()
    try:
        preflight('bluez-registered')
        before = int(time.time())
        reports = bluez_select.discover_bus(address, lambda: False, seconds=1)
        after = int(time.time())
        assert [(method, args) for _, method, args in calls] == [
            ('GetManagedObjects', ()),
            ('SetDiscoveryFilter', ({'Transport': 'le', 'UUIDs': [SERVICE]},)),
            ('StartDiscovery', ()), ('StopDiscovery', ())], calls
        acknowledgement, stopped = observation
        assert stopped - acknowledgement >= 1, 'BlueZ startup shortened discovery'
        peer, = {sender for sender, _, _ in calls}
        deadline = time.monotonic() + 1
        while daemon('NameHasOwner', V('(s)', (peer,))):
            assert time.monotonic() < deadline, 'Selector left its bus connection open'
            time.sleep(0.01)
        assert type(reports) is list
        assert all(type(row[2]) is bool for row in reports)
        hit, = [row for row in reports if row[2]]
        assert hit[:3] == (NAME, (bytes.fromhex(ADDRESS.replace(':', '')), 'public'), True)
        assert len(hit) == 4 and type(hit[3]) is int and before <= hit[3] <= after
        assert daemon('ReleaseName', V('(s)', ('org.bluez',))) == 1
        preflight('bluez-absent')
    finally:
        loop.quit()
        server.join(2)
        bus.close_sync(None)
        assert not server.is_alive(), 'Fake service did not exit'
    print('Private BlueZ discovery, selection and cleanup passed.')


if __name__ == '__main__':
    if sys.platform != 'linux':
        raise SystemExit('Requires Linux with python3-gi and dbus-run-session.')
    # Ignore any inherited desktop bus. Bound the client and fake service
    # together, so dbus-run-session also reaps its daemon on a test timeout.
    os.execve('/usr/bin/dbus-run-session', [
        'dbus-run-session', '--', '/usr/bin/timeout', '-k', '2', '15',
        '/usr/bin/python3', '-IB', '-c',
        "import runpy, sys; runpy.run_path(sys.argv[1])['exercise']()", str(Path(__file__).resolve())
    ], {'PATH': '/usr/bin:/bin', 'DBUS_SYSTEM_BUS_ADDRESS': 'unix:path=/dev/null'})
