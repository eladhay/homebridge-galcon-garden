"""Optional local selection through a running BlueZ service. No device methods.

Discovery uses one private system-bus connection. Only newly created device
objects with a complete report can be selected. Verify idle separately.
"""
from contextlib import contextmanager
from pathlib import Path
import re
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_host
import find_timer as raw

ADAPTER = '/org/bluez/hci0'
ADAPTER_IF = 'org.bluez.Adapter1'
DEVICE = 'org.bluez.Device1'
SERVICE = 'e8680100-9c4b-11e4-b5f7-0002a5d5c51b'
DBUS = 'org.freedesktop.DBus'
MANAGER = DBUS + '.ObjectManager'
PROPERTIES = DBUS + '.Properties'
BUS = 'unix:path=/run/dbus/system_bus_socket'
REQUIRED = frozenset(('Adapter', 'Name', 'Address', 'AddressType', 'UUIDs',
                      'Connected', 'Blocked', 'Paired', 'Bonded'))
need = raw.need


def identifier(data):
    name = data.get('Name')
    if type(name) is str and name.isascii() and raw.NAME.fullmatch(name.encode('ascii')):
        return name


def candidate(path, data, seen):
    name = identifier(data)
    address = data.get('Address')
    kind = data.get('AddressType')
    services = data.get('UUIDs')
    strength = data.get('RSSI')
    if (not name or data.get('Adapter') != ADAPTER or
            type(address) is not str or not re.fullmatch(r'(?:[\dA-F]{2}:){5}[\dA-F]{2}', address, re.ASCII) or
            path != ADAPTER + '/dev_' + address.replace(':', '_') or
            kind not in ('public', 'random') or type(services) is not list or
            not all(type(v) is str for v in services) or
            SERVICE not in [v.lower() for v in services] or
            type(strength) is not int or not -127 <= strength <= 20):
        return None
    peer = bytes.fromhex(address.replace(':', ''))
    eligible = (raw.stable_address(peer, kind) and data.get('Bonded', False) is False and
                all(data.get(k) is False for k in ('Connected', 'Blocked', 'Paired')))
    return name, (peer, kind), eligible, seen


class Observations:
    """Cache hits and property-only events cannot create or refresh a result."""
    def __init__(self, inventory):
        adapters = [p for p, items in inventory.items() if ADAPTER_IF in items]
        need(adapters == [ADAPTER], 'single-adapter')
        info = inventory[ADAPTER][ADAPTER_IF]
        need(info.get('Powered') is True, 'radio-off')
        need(info.get('Discovering') is False, 'permission-or-busy')
        self.known = {path for path, items in inventory.items() if DEVICE in items}
        self.excluded = {identifier(items[DEVICE]) for items in inventory.values() if DEVICE in items}
        self.reports = {}
        self.invalid = set()
        self.stopped = False

    def accept(self, event, path, payload):
        if event == 'InterfacesAdded':
            need(ADAPTER_IF not in payload, 'single-adapter')
            if DEVICE not in payload:
                return
            props = payload[DEVICE]
            if path in self.known:
                self.excluded.add(identifier(props))
                self.invalid.add(path)
                return
            self.known.add(path)
            report = candidate(path, props, int(time.time()))
            if report:
                need(len(self.reports) < 256, 'too-many')
                self.reports[path] = report
            else:
                self.excluded.add(identifier(props))
        elif event == 'InterfacesRemoved':
            need(ADAPTER_IF not in payload, 'single-adapter')
            if DEVICE in payload:
                self.invalid.add(path)
        elif event == 'PropertiesChanged':
            interface, updates, lost = payload
            keys = set(updates) | set(lost)
            if interface == ADAPTER_IF and path == ADAPTER:
                if updates.get('Discovering') is False:
                    # Remember the explicit end even if the GLib callback
                    # catches the rejection before it reaches observe().
                    self.stopped = True
                need('Powered' not in keys or updates.get('Powered') is True, 'radio-off')
                need('Discovering' not in keys or updates.get('Discovering') is True, 'permission-or-busy')
            if interface == DEVICE and REQUIRED & keys:
                # Do not merge fields across packets, reuse old UUIDs, or
                # overlook a conflicting name on an otherwise ineligible peer.
                self.invalid.add(path)
                self.excluded.add(identifier(updates))

    def results(self):
        return [(name, peer, eligible and name not in self.excluded and path not in self.invalid, seen)
                for path, (name, peer, eligible, seen) in self.reports.items()]


def observe(bus, cancelled, seconds):
    need(0 < seconds <= 12 and not cancelled(), 'cancelled')
    reports = Observations(bus.call('GetManagedObjects'))
    need(not cancelled(), 'cancelled')
    bus.call('SetDiscoveryFilter')
    need(not cancelled(), 'cancelled')
    phase = 'subscribing'

    def receive(event, path, body):
        if phase == 'finished':
            return
        if event == 'PropertiesChanged' and path == ADAPTER:
            # An explicit stop retires ownership even at the report cutoff.
            reports.accept(event, path, body)
        elif phase == 'subscribing':
            # A queued report predating the search can only exclude an identity.
            if event == 'InterfacesAdded' and DEVICE in body:
                reports.known.add(path)
                reports.excluded.add(identifier(body[DEVICE]))
            else:
                reports.accept(event, path, body)
        elif (phase == 'starting' or time.monotonic() < deadline) and not cancelled():
            reports.accept(event, path, body)

    # BlueZ can create the new object before StartDiscovery returns. Register
    # first so it cannot be lost and then mistaken for a cached-only sighting.
    bus.listen(receive)
    need(not reports.stopped, 'permission-or-busy')
    need(not cancelled(), 'cancelled')
    # A failed or uncertain start never grants permission to stop a scan.
    # Dropping our dedicated connection releases only our filter and session.
    phase = 'starting'
    bus.call('StartDiscovery')
    try:
        # Retain early sightings with their original timestamps. Only a
        # successful reply starts the full search within the caller's budget.
        deadline = time.monotonic() + seconds
        phase = 'observing'
        while not reports.stopped and not cancelled():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            bus.poll(remaining)
    finally:
        phase = 'finished'
        if not reports.stopped:
            bus.call('StopDiscovery')
    need(not reports.stopped, 'permission-or-busy')
    need(not cancelled(), 'cancelled')
    bus.verify_owner()
    need(not cancelled(), 'cancelled')
    return reports.results()


class Bluez:
    def __init__(self, connection, context, gio, glib):
        self.conn, self.context = connection, context
        self.gio, self.glib = gio, glib
        self.owner = self.get_owner()
        need(self.owner.startswith(':'), 'bluez')
        self.signals = []
        self.invalid = False

    def invoke(self, dest, path, interface, method, args, result):
        # Never start the system daemon implicitly. Pin operations and signals
        # to its original unique bus owner, even during cleanup.
        value = self.conn.call_sync(dest, path, interface, method, args,
            self.glib.VariantType.new(result), self.gio.DBusCallFlags.NO_AUTO_START, 2500, None)
        return value.unpack()

    def get_owner(self):
        return self.invoke(DBUS, '/org/freedesktop/DBus', DBUS, 'GetNameOwner',
                           self.glib.Variant('(s)', ('org.bluez',)), '(s)')[0]

    def verify_owner(self):
        need(self.get_owner() == self.owner, 'bluez')

    def call(self, method):
        if method == 'GetManagedObjects':
            return self.invoke(self.owner, '/', MANAGER, method, None, '(a{oa{sa{sv}}})')[0]
        need(method in ('SetDiscoveryFilter', 'StartDiscovery', 'StopDiscovery'), 'bluez')
        args = None
        if method == 'SetDiscoveryFilter':
            variant = self.glib.Variant
            args = variant('(a{sv})', ({'Transport': variant('s', 'le'),
                                         'UUIDs': variant('as', [SERVICE])},))
        return self.invoke(self.owner, ADAPTER, ADAPTER_IF, method, args, '()')

    def listen(self, receive):
        def signal(_, sender, path, interface, event, params, *args):
            try:
                need(sender == self.owner, 'bluez')
                if interface == MANAGER:
                    receive(event, *params.unpack())
                else:
                    receive(event, path, params.unpack())
            except Exception:
                # GObject callbacks do not propagate exceptions to the caller.
                self.invalid = True

        for interface, event, path in [(MANAGER, 'InterfacesAdded', '/'),
                                        (MANAGER, 'InterfacesRemoved', '/'),
                                        (PROPERTIES, 'PropertiesChanged', None)]:
            self.signals.append(self.conn.signal_subscribe(self.owner, interface, event, path, None,
                self.gio.DBusSignalFlags.NONE, signal, None))
        # Establish a round trip after registering the matches. Flush older
        # signals on this private context before making any report eligible.
        self.verify_owner()
        for _ in range(256):
            if not self.context.pending():
                break
            self.poll(0)
        need(not self.context.pending(), 'permission-or-busy')

    def poll(self, remaining):
        if not self.context.iteration(False):
            time.sleep(min(.015, remaining))
        need(not self.invalid and not self.conn.is_closed(), 'bluez')

    def close(self):
        for signal in self.signals:
            self.conn.signal_unsubscribe(signal)


@contextmanager
def bus_deadline(gio, seconds=2.5):
    # Authentication and close lack the method-call timeout. The private
    # GLib context is not running while a synchronous call blocks.
    token = gio.Cancellable.new()
    timer = threading.Timer(seconds, token.cancel)
    timer.start()
    try:
        yield token
    finally:
        timer.cancel()
        timer.join()


def discover_bus(address, cancelled, seconds=12):
    # The CLI always uses the local system socket. Tests supply their own
    # temporary Unix session bus, completely separate from the host daemon.
    need(address.startswith('unix:') and ';' not in address, 'bluez')
    try:
        from gi.repository import Gio, GLib
    except (ImportError, ValueError):
        raise ValueError('bluez') from None
    context = GLib.MainContext.new()
    context.push_thread_default()
    try:
        flags = Gio.DBusConnectionFlags
        with bus_deadline(Gio) as token:
            conn = Gio.DBusConnection.new_for_address_sync(
                address, flags.AUTHENTICATION_CLIENT | flags.MESSAGE_BUS_CONNECTION, None, token)
        try:
            conn.set_exit_on_close(False)
            client = Bluez(conn, context, Gio, GLib)
            try:
                return observe(client, cancelled, seconds)
            finally:
                client.close()
        finally:
            if not conn.is_closed():
                with bus_deadline(Gio) as token:
                    conn.close_sync(token)
    except GLib.Error:
        raise ValueError('bluez') from None
    finally:
        context.pop_thread_default()


def _editor_bindings():
    """Import optional system bindings between ordinary account checks."""
    if (sys.platform != 'linux' or not sys.flags.isolated or sys.flags.no_site or
            not sys.flags.dont_write_bytecode or sys.flags.optimize):
        raise SystemExit(1)
    identity = check_host._editor_identity()
    if identity is None:
        raise SystemExit(1)
    try:
        from gi.repository import Gio, GLib
    except (ImportError, ValueError, OSError):
        Gio = GLib = None
    if check_host._editor_identity() != identity:
        raise SystemExit(1)
    return identity, Gio, GLib


def check_bindings():
    """Import the optional system bindings only. No bus or adapter access."""
    _, gio, glib = _editor_bindings()
    print('bindings-ready' if gio is not None and glib is not None else 'bindings-unavailable')


def _bluez_registered(identity, gio, glib):
    # Talk only to the bus daemon on its fixed local socket. A registration
    # says nothing about adapter availability or permission to discover.
    flags = gio.DBusConnectionFlags
    with bus_deadline(gio, 2) as connecting:
        conn = gio.DBusConnection.new_for_address_sync(
            BUS, flags.AUTHENTICATION_CLIENT | flags.MESSAGE_BUS_CONNECTION, None, connecting)
    try:
        conn.set_exit_on_close(False)
        need(not connecting.is_cancelled() and check_host._editor_identity() == identity, 'account')
        with bus_deadline(gio, 2) as query:
            reply = conn.call_sync(DBUS, '/org/freedesktop/DBus', DBUS, 'NameHasOwner',
                glib.Variant('(s)', ('org.bluez',)), glib.VariantType.new('(b)'),
                gio.DBusCallFlags.NO_AUTO_START, 1500, query)
        need(not query.is_cancelled() and reply.get_type_string() == '(b)', 'bluez')
        values = reply.unpack()
        need(type(values) is tuple and len(values) == 1 and type(values[0]) is bool, 'bluez')
        return values[0]
    finally:
        # A disconnected bus or failed cleanup leaves the result unconfirmed.
        need(not conn.is_closed(), 'bluez')
        with bus_deadline(gio, 1) as closing:
            need(conn.close_sync(closing) is True, 'bluez')
        need(not closing.is_cancelled(), 'bluez')


def check_discovery_support():
    """Give the editor a confirmed result only. Never start discovery."""
    try:
        start = time.monotonic()
        identity, gio, glib = _editor_bindings()
        if gio is None or glib is None:
            result = 'bindings-unavailable'
        else:
            registered = _bluez_registered(identity, gio, glib)
            need(type(registered) is bool and check_host._editor_identity() == identity, 'account')
            result = 'bluez-registered' if registered else 'bluez-absent'
        # Leave time for interpreter startup and exit inside the editor's 9 s.
        need(0 <= time.monotonic() - start < 7, 'bluez')
        print(result)
    except (Exception, KeyboardInterrupt):
        raise SystemExit(1) from None


def main():
    if '--check-bindings' in sys.argv[1:]:
        if sys.argv[1:] != ['--check-bindings']:
            raise SystemExit(1)
        return check_bindings()
    if any(arg.split('=', 1)[0] == '--check-discovery-support' for arg in sys.argv[1:]):
        if sys.argv[1:] != ['--check-discovery-support']:
            raise SystemExit(1)
        return check_discovery_support()
    if sys.argv[1:] == ['--match-status']:
        return raw.match_status(lambda stop: raw.choices(discover_bus(BUS, stop)), bluez=True)
    if sys.argv[1:] in ([], ['--help']):
        print('Optional BlueZ selection. See the Linux setup guide. No discovery started.')
        return
    need(sys.flags.isolated, 'usage')
    forward = raw.to_status()
    need(sys.stdin.isatty() and sys.stdout.isatty(), 'private-terminal')
    need(sys.platform == 'linux' and check_host.regular_account(), 'host')
    need(check_host.check()['result'] == 'selection-needed', 'check-host')
    print('BlueZ may retain local device details. Only newly observed matching timers are eligible.')
    raw.select_timer(lambda cancelled: raw.choices(discover_bus(BUS, cancelled)), 'first fresh BlueZ report', forward)


if __name__ == '__main__':
    raw.run(main)
