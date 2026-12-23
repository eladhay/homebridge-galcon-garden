"""Synthetic BlueZ events. Nothing opens a real bus or a radio."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import Mock, call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'setup'))
import bluez_select as b

NAME = 'GL7001A--' + 'D'*7
ADDR = ':'.join(['D2']*6)
PERIPHERAL = b.ADAPTER + '/dev_' + ADDR.replace(':', '_')
OTHER = PERIPHERAL[:-2] + 'A1'


def row(**changes):
    data = dict(Adapter=b.ADAPTER, Name=NAME, Address=ADDR, AddressType='public',
                UUIDs=[b.SERVICE], RSSI=-81, Paired=False, Blocked=False, Connected=False)
    data.update(changes)
    return data


def initial(**adapter):
    info = {'Powered': True, 'Discovering': False}
    info.update(adapter)
    return {b.ADAPTER: {b.ADAPTER_IF: info}}


class Fake:
    def __init__(self, events=None, cached=None):
        self.events = list(events or [])
        self.calls = []
        self.cached = initial() if cached is None else cached
        self.now = 0
        self.failure = ''
        self.closed = False

    def call(self, op):
        self.calls.append(op)
        if self.failure == op:
            raise ValueError('denied')
        if op == 'GetManagedObjects':
            return self.cached

    def listen(self, receive):
        self.callback = receive

    def poll(self, remaining):
        self.now += min(remaining, .05)
        if self.events:
            self.callback(*self.events.pop(0))

    def verify_owner(self):
        self.calls.append('verify')
        if self.failure == 'verify':
            raise ValueError('owner')

    def read(self, stopped=lambda: False, seconds=.25):
        with patch.object(b.time, 'monotonic', lambda: self.now), patch.object(b.time, 'time', lambda: 5000+self.now):
            return b.observe(self, stopped, seconds)


def added(data=None, path=PERIPHERAL):
    return 'InterfacesAdded', path, {b.DEVICE: row() if data is None else data}


def change(properties, invalid=(), path=PERIPHERAL):
    return 'PropertiesChanged', path, (b.DEVICE, properties, invalid)


class SlowStart(Fake):
    """A first report at 1 s, start reply at 2 s, optional event at 13 s."""
    def call(self, op):
        if op == 'StartDiscovery':
            self.now += 1
            self.callback(*added())
            self.now += 1
        return super().call(op)

    def poll(self, remaining):
        self.now += min(remaining, 1)
        if self.now == 13 and self.events:
            self.callback(*self.events.pop(0))


class Registration(unittest.TestCase):
    """Only the synthetic bus daemon can answer these editor probes."""
    flag = '--check-discovery-support'
    identity = (1000, 1000)

    def probe(self, *, args=(flag,), ids=None, platform='linux', binding=None,
              reply=(True,), signature='(b)', elapsed=.1, fault='', **flags):
        self.gio, self.glib = Mock(), Mock()
        self.gio.DBusConnectionFlags = SimpleNamespace(AUTHENTICATION_CLIENT=1, MESSAGE_BUS_CONNECTION=8)
        self.gio.DBusCallFlags = SimpleNamespace(NO_AUTO_START=2)
        self.connect = self.gio.DBusConnection.new_for_address_sync
        self.conn = self.connect.return_value
        self.conn.is_closed.return_value = fault == 'disconnect'
        self.conn.close_sync.return_value = fault != 'cleanup'
        answer = self.conn.call_sync.return_value
        answer.unpack.return_value = reply
        answer.get_type_string.return_value = signature
        for name, method in [('connect', self.connect), ('setup', self.conn.set_exit_on_close),
                             ('call', self.conn.call_sync), ('unpack', answer.unpack),
                             ('close', self.conn.close_sync)]:
            if fault == name:
                method.side_effect = OSError('private')
        self.stops = [Mock() for _ in range(3)]
        for stop, stage in zip(self.stops, ('connecting', 'query', 'closing')):
            stop.is_cancelled.return_value = fault == stage
        self.gio.Cancellable.new.side_effect = self.stops
        options = dict(isolated=1, no_site=0, dont_write_bytecode=1, optimize=0)
        self.account = Mock(side_effect=ids or [self.identity]*4)
        self.imports = []
        original = __import__

        def load(name, *a, **kw):
            if name != 'gi.repository':
                return original(name, *a, **kw)
            self.imports.append(self.account.call_count)
            if isinstance(binding, Exception):
                raise binding
            return binding or SimpleNamespace(Gio=self.gio, GLib=self.glib)

        timers = [Mock() for _ in range(3)]
        with patch.object(sys, 'platform', platform), patch.object(sys, 'argv', ['tool', *args]), \
             patch.object(sys, 'flags', SimpleNamespace(**{**options, **flags})), \
             patch.object(b.check_host, '_editor_identity', self.account), \
             patch.object(b, 'discover_bus') as discovery, patch.object(b.raw, 'select_timer') as select, \
             patch.object(b.threading, 'Timer', side_effect=timers) as watchdog, \
             patch.object(b.time, 'monotonic', side_effect=[10, 10+elapsed]), \
             patch('builtins.__import__', side_effect=load), \
             redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
            try:
                b.raw.run(b.main)
                result = out.getvalue()
            except SystemExit as error:
                self.assertEqual(error.code, 1)
                self.assertEqual(out.getvalue(), '')
                result = None
        discovery.assert_not_called()
        select.assert_not_called()
        self.assertEqual(err.getvalue(), '')
        self.alarms = watchdog.call_args_list
        for timer in timers[:len(self.alarms)]:
            timer.start.assert_called_once_with()
            timer.cancel.assert_called_once_with()
            timer.join.assert_called_once_with()
        return result

    def test_only_typed_daemon_ownership_reply_is_published(self):
        for value, name in [(True, 'bluez-registered'), (False, 'bluez-absent')]:
            self.assertEqual(self.probe(reply=(value,)), name+'\n')
            self.assertEqual(self.imports, [1])
            self.assertEqual(self.account.call_count, 4)
            start, query, close = self.stops
            self.assertEqual(self.alarms, [call(2,start.cancel),call(2,query.cancel),call(1,close.cancel)])
            self.connect.assert_called_once_with('unix:path=/run/dbus/system_bus_socket', 9, None, start)
            self.glib.Variant.assert_called_once_with('(s)', ('org.bluez',))
            self.glib.VariantType.new.assert_called_once_with('(b)')
            self.assertEqual(self.conn.method_calls, [
                call.set_exit_on_close(False),
                call.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                               'NameHasOwner', self.glib.Variant.return_value,
                               self.glib.VariantType.new.return_value, 2, 1500, query),
                call.is_closed(), call.close_sync(close)])

    def test_bindings_failure_is_distinct_from_an_unconfirmed_query(self):
        for binding in [ImportError('private'), ValueError('private'), OSError('private'),
                        SimpleNamespace(Gio=None, GLib=object()), SimpleNamespace(Gio=object(), GLib=None)]:
            self.assertEqual(self.probe(binding=binding), 'bindings-unavailable\n')
            self.assertEqual(self.imports, [1])
            self.assertEqual(self.account.call_count, 2)
            self.connect.assert_not_called()
        self.assertIsNone(self.probe(binding=RuntimeError('private')))
        self.connect.assert_not_called()

    def test_registration_rejects_argument_and_account_changes(self):
        for bad in [dict(no_site=1), dict(isolated=0), dict(optimize=1), dict(dont_write_bytecode=0),
                    dict(platform='other'), dict(args=[self.flag, '--find']),
                    dict(args=['--match-status', self.flag]), dict(args=[self.flag, '--check-bindings']),
                    dict(args=[self.flag, self.flag]), dict(args=[self.flag, 'unix:path=/dev/null']),
                    dict(args=[self.flag+'=other'])]:
            self.assertIsNone(self.probe(**bad))
            self.assertEqual(self.imports, [])
            self.account.assert_not_called()
            self.connect.assert_not_called()
        for count in range(4):
            self.assertIsNone(self.probe(ids=[self.identity]*count+[None if not count else (1000, 1001)]))
            self.assertEqual(self.imports, [1] if count else [])
            self.assertEqual(self.connect.call_count, int(count >= 2))
            self.assertEqual(self.conn.call_sync.call_count, int(count >= 3))
            self.assertEqual(self.conn.close_sync.call_count, int(count >= 2))

    def test_malformed_reply_never_means_absent_or_registered(self):
        for bad in [None, 1, True, (), (False, True), [True], (1,), (0,), ('false',), (None,)]:
            self.assertIsNone(self.probe(reply=bad))
            self.conn.close_sync.assert_called_once()
        self.assertIsNone(self.probe(signature='(s)'))
        self.conn.close_sync.assert_called_once()

    def test_bus_failures_timeout_or_uncertain_cleanup_never_publish(self):
        for fault in ['connect', 'connecting', 'setup', 'call', 'query', 'unpack',
                      'disconnect', 'close', 'cleanup', 'closing']:
            with self.subTest(stage=fault):
                self.assertIsNone(self.probe(fault=fault))
                self.assertEqual(self.conn.close_sync.call_count, int(fault not in ('connect', 'disconnect')))
        for elapsed in (-1, 7, 10):
            self.assertIsNone(self.probe(elapsed=elapsed, reply=(False,)))
            self.conn.close_sync.assert_called_once()


class Bluez(unittest.TestCase):
    def test_explicit_bindings_check_imports_only_after_local_account_guard(self):
        identity=(1000,1000)
        ready=SimpleNamespace(Gio=object(), GLib=object())
        options=dict(isolated=1,no_site=0,dont_write_bytecode=1,optimize=0)
        def attempt(*, outcome=ready, ids=(identity,identity), args=('--check-bindings',),
                    platform='linux', **flags):
            order=[]
            identities=iter(ids)
            def account():
                order.append('identity')
                return next(identities)
            original=__import__
            def load(name, *args, **kwargs):
                if name!='gi.repository':
                    return original(name, *args, **kwargs)
                order.append('import')
                if isinstance(outcome,Exception):
                    raise outcome
                return outcome
            with patch.object(sys,'platform',platform),patch.object(sys,'argv',['tool',*args]), \
                 patch.object(sys,'flags',SimpleNamespace(**{**options,**flags})), \
                 patch.object(b.check_host,'_editor_identity',side_effect=account), \
                 patch.object(b.check_host,'check',side_effect=AssertionError), \
                 patch.object(b,'discover_bus',side_effect=AssertionError), \
                 patch.object(b.raw,'select_timer',side_effect=AssertionError), \
                 patch('builtins.input',side_effect=AssertionError), \
                 patch('builtins.__import__',side_effect=load),redirect_stdout(StringIO()) as output:
                try:
                    b.main()
                except SystemExit as error:
                    self.assertEqual(error.code,1)
                    self.assertEqual(output.getvalue(),'')
                    return '',order
            return output.getvalue(),order

        sequence=['identity','import','identity']
        self.assertEqual(attempt(),('bindings-ready\n',sequence))
        for failure in (ImportError('private'),ValueError('private'),OSError('private'),
                        SimpleNamespace(Gio=object()),SimpleNamespace(Gio=None, GLib=object())):
            self.assertEqual(attempt(outcome=failure),('bindings-unavailable\n',sequence))
        self.assertEqual(attempt(ids=[None]),('', ['identity']))
        self.assertEqual(attempt(ids=[identity,None]),('',sequence))
        self.assertEqual(attempt(ids=[identity,(1000,1001)]),('',sequence))
        for bad in [dict(no_site=1),dict(isolated=0),dict(optimize=1),dict(dont_write_bytecode=0),
                    dict(platform='other'),dict(args=['--check-bindings','--find']),
                    dict(args=['--match-status','--check-bindings'])]:
            self.assertEqual(attempt(**bad),('',[]))

    def test_only_fresh_exact_identity_can_reach_existing_selector(self):
        handle = Fake([added(), change({'RSSI': -48})])
        observations = handle.read()
        self.assertEqual(handle.calls, ['GetManagedObjects', 'SetDiscoveryFilter', 'StartDiscovery',
                                       'StopDiscovery', 'verify'])
        self.assertEqual(observations, [(NAME, (bytes.fromhex('D2'*6), 'public'), True, 5000)])
        with patch.object(b.time, 'time', return_value=5006):
            output = b.raw.proposed(b.raw.choices(observations), NAME)
        self.assertEqual(output, dict(name=NAME, address=ADDR, addressType='public', seenAt=5000))

    def test_only_full_service_and_radio_reports_qualify(self):
        eligible = Fake([added(row(AddressType='random', UUIDs=[b.SERVICE.upper()]))]).read()
        self.assertEqual(eligible[0][1][1], 'random')
        for edits in [dict(Name='GL7001A', Alias=NAME),dict(Name=NAME+'\n'),dict(Address='wrong'),
                      dict(Adapter='/org/bluez/hci1'),dict(UUIDs=[]),dict(UUIDs=[b.SERVICE+'0']),
                      dict(UUIDs=b.SERVICE),dict(Connected=True),dict(Blocked=True),dict(Paired=True),
                      dict(Bonded=True),dict(RSSI=True),dict(RSSI=127),dict(AddressType='unknown')]:
            with self.subTest(fields=list(edits)):
                self.assertFalse(b.raw.choices(Fake([added(row(**edits))]).read()))
        for key in ['Address','Name','Connected','Blocked','Paired','AddressType','UUIDs','RSSI','Adapter']:
            data = row()
            del data[key]
            self.assertFalse(b.raw.choices(Fake([added(data),change(row())]).read()))
        self.assertFalse(b.raw.choices(Fake([added(path=OTHER)]).read()))
        for address in [bytes(6), b'\xff'*6, b'\x01'*6, bytes([192])+bytes(5)]:
            text = address.hex(':').upper()
            path = b.ADAPTER+'/dev_'+text.replace(':','_')
            self.assertFalse(b.raw.choices(Fake([added(row(Address=text, AddressType='random'),path)]).read()))

    def test_no_cached_match_or_rssi_only_refresh(self):
        cached = initial()
        cached[PERIPHERAL] = {b.DEVICE:row()}
        for events in [[change({'RSSI':-30})], [added()], [change(row())],
                       [('InterfacesRemoved', PERIPHERAL, [b.DEVICE]),added()]]:
            self.assertFalse(b.raw.choices(Fake(events, cached).read()))

    def test_different_address_with_same_name_blocks_selection(self):
        other=added(row(Address=ADDR[:-2]+'A1'),OTHER)
        with self.assertRaisesRegex(ValueError,'ambiguous'):
            b.raw.choices(Fake([added(),other]).read())
        cached=initial()
        cached[PERIPHERAL]={b.DEVICE:row()}
        self.assertFalse(b.raw.choices(Fake([other],cached).read()))

    def test_loss_or_change_discards_the_selected_candidate(self):
        for followup in [change({'Paired':True}), change({'Blocked':True}), change({'Connected':True}),
                         change({'Name':'another'}), change({'AddressType':'random'}),
                         change({'UUIDs':[]}), change({},['Address']),
                         ('InterfacesRemoved', PERIPHERAL, [b.DEVICE])]:
            self.assertFalse(b.raw.choices(Fake([added(),followup]).read()))

    def test_unsupported_or_busy_adapter_never_starts_discovery(self):
        multiple=initial()
        multiple['/org/bluez/hci1']={b.ADAPTER_IF:{'Powered':True,'Discovering':False}}
        for cached in [{},multiple,initial(Powered=False),initial(Discovering=True)]:
            f=Fake(cached=cached)
            with self.assertRaises(ValueError): f.read()
            self.assertEqual(f.calls,['GetManagedObjects'])

    def test_only_our_confirmed_scan_is_stopped(self):
        for op in ['SetDiscoveryFilter','StartDiscovery','StopDiscovery','verify']:
            f=Fake([added()])
            f.failure=op
            with self.assertRaises(ValueError): f.read()
            self.assertEqual(f.calls.count('StopDiscovery'),int(op in ['StopDiscovery','verify']))
        f=Fake([added()])
        with self.assertRaisesRegex(ValueError,'cancelled'):
            f.read(lambda: f.now>.01)
        self.assertEqual(f.calls.count('StopDiscovery'),1)

    def test_late_report_is_never_eligible(self):
        f=Fake([added()])
        def late(_):
            f.now=.25
            f.callback(*added())
        f.poll=late
        self.assertFalse(f.read())
        self.assertEqual(f.calls.count('StopDiscovery'),1)

    def test_match_while_start_is_pending_counts_only_on_success(self):
        for failure in ('','StartDiscovery'):
            f=Fake()
            f.failure=failure
            call=f.call
            def early(op):
                if op=='StartDiscovery' and hasattr(f,'callback'):
                    f.callback(*added())
                return call(op)
            f.call=early
            if failure:
                with self.assertRaisesRegex(ValueError,'denied'):f.read()
                self.assertNotIn('StopDiscovery',f.calls)
            else:
                self.assertIn(NAME,b.raw.choices(f.read()))

    def test_a_queued_record_predating_the_search_cannot_become_eligible(self):
        f=Fake([added()])
        listen=f.listen
        def early(receive):
            listen(receive)
            receive(*added())
        f.listen=early
        self.assertFalse(b.raw.choices(f.read()))

    def test_start_latency_does_not_shorten_search_or_renew_an_early_sighting(self):
        f = SlowStart()
        options = b.raw.choices(f.read(seconds=12))
        self.assertEqual(f.now, 14)
        self.assertEqual(options[NAME][1], 5001)
        self.assertEqual(f.calls[-2:], ['StopDiscovery', 'verify'])

    def test_collision_in_last_second_after_start_reply_blocks_selection(self):
        other = added(row(Address=ADDR[:-2]+'A1'), OTHER)
        f = SlowStart([other])
        with self.assertRaisesRegex(ValueError, 'ambiguous'):
            b.raw.choices(f.read(seconds=12))
        self.assertEqual(f.calls[-2:], ['StopDiscovery', 'verify'])

    def test_early_end_in_last_second_is_not_stopped_again(self):
        f = SlowStart([('PropertiesChanged', b.ADAPTER, (b.ADAPTER_IF, {'Discovering':False}, []))])
        with self.assertRaisesRegex(ValueError, 'permission-or-busy'):
            f.read(seconds=12)
        self.assertEqual(f.now, 13)
        self.assertEqual(f.calls[-1], 'StartDiscovery')

    def test_stop_during_start_or_at_cutoff_retires_ownership(self):
        for during_start in (True, False):
            with self.subTest(during_start=during_start):
                f = Fake()
                def stopped():
                    # A GLib signal handler can absorb the exception.
                    with self.assertRaisesRegex(ValueError, 'permission-or-busy'):
                        f.callback('PropertiesChanged', b.ADAPTER, (b.ADAPTER_IF, {'Discovering':False}, []))
                call = f.call
                def start(op):
                    if op == 'StartDiscovery' and during_start:
                        stopped()
                    return call(op)
                def poll(remaining):
                    self.assertFalse(during_start)
                    f.now += remaining
                    stopped()
                f.call, f.poll = start, poll
                with self.assertRaisesRegex(ValueError, 'permission-or-busy'):
                    f.read()
                self.assertEqual(f.calls[-1], 'StartDiscovery')

    def test_slow_start_does_not_extend_caller_budget(self):
        for end in (2, 13):
            with self.subTest(end=end):
                f = SlowStart()
                with self.assertRaisesRegex(ValueError, 'cancelled'):
                    f.read(lambda: f.now >= end, seconds=12)
                self.assertEqual(f.now, end)
                self.assertEqual(f.calls.count('StopDiscovery'), 1)
                self.assertNotIn('verify', f.calls)

    def test_own_stop_notification_is_ignored_and_verification_obeys_budget(self):
        class Finishing(SlowStart):
            def call(self, op):
                if op == 'StopDiscovery':
                    self.callback('PropertiesChanged', b.ADAPTER, (b.ADAPTER_IF, {'Discovering':False}, []))
                return super().call(op)

            def verify_owner(self):
                super().verify_owner()
                self.now += 1

        self.assertIn(NAME, b.raw.choices(Finishing().read(seconds=12)))
        f = Finishing()
        with self.assertRaisesRegex(ValueError, 'cancelled'):
            f.read(lambda: f.now >= 15, seconds=12)
        self.assertEqual(f.calls[-2:], ['StopDiscovery', 'verify'])

    def test_glib_dispatches_pending_events_before_discovery_can_select_a_timer(self):
        # Exercise the actual subscription and dispatch layer. One report
        # is waiting in the event loop after the bus confirms the owner.
        conn,context,gio=Mock(),Mock(),Mock()
        conn.is_closed.return_value=False
        queue=[]
        def subscribe(sender,interface,event,path,arg,flags,callback,unused):
            if event=='InterfacesAdded':
                params=Mock()
                params.unpack.return_value=added()[1:]
                queue.append(lambda:callback(conn,sender,path,interface,event,params))
            return 1
        conn.signal_subscribe.side_effect=subscribe
        context.pending.side_effect=lambda:bool(queue)
        def iterate(_):
            if not queue:return False
            queue.pop(0)()
            return True
        context.iteration.side_effect=iterate
        with patch.object(b.Bluez,'get_owner',return_value=':1.2'):
            client=b.Bluez(conn,context,gio,Mock())
            client.call=lambda op:initial() if op=='GetManagedObjects' else None
            result=b.observe(client,lambda:False,.05)
        self.assertEqual(queue,[])
        self.assertFalse(b.raw.choices(result))

    def test_unresponsive_bus_is_cancelled_and_finished_calls_retire_the_watchdog(self):
        gio=Mock()
        token=gio.Cancellable.new.return_value
        import threading
        stopped=threading.Event()
        token.cancel.side_effect=stopped.set
        with b.bus_deadline(gio, .01) as active:
            self.assertIs(active,token)
            self.assertTrue(stopped.wait(2))
        token.cancel.assert_called_once()
        with b.bus_deadline(gio, .02):
            pass
        stopped.clear()
        self.assertFalse(stopped.wait(.04))

    def test_cancel_during_inventory_skips_the_filter(self):
        f=Fake()
        with self.assertRaisesRegex(ValueError,'cancelled'):
            f.read(lambda: bool(f.calls))
        self.assertEqual(f.calls, ['GetManagedObjects'])

    def test_cli_needs_private_terminal_unprivileged_access_and_real_confirmation(self):
        for private,regular,result,answer in [(False,True,'selection-needed','FIND'),
                                               (True,False,'selection-needed','FIND'),
                                               (True,True,'worker-unavailable','FIND'),
                                               (True,True,'check-discovery','FIND'),
                                               (True,True,'selection-needed','no')]:
            with patch.object(sys,'argv',['tool','--find']),patch.object(sys,'platform','linux'), \
                    patch.object(sys.stdin,'isatty',return_value=private), \
                    patch.object(b.check_host,'regular_account',return_value=regular), \
                    patch.object(b.check_host,'check',return_value={'result':result}), \
                    patch.object(b,'discover_bus',side_effect=AssertionError), \
                    patch('builtins.input',return_value=answer),redirect_stdout(StringIO()) as output:
                with patch.object(output,'isatty',return_value=private):
                    with self.assertRaises(ValueError):b.main()
            self.assertNotIn(ADDR,output.getvalue())

    def test_no_implicit_discovery(self):
        with patch.object(b,'discover_bus',side_effect=AssertionError),patch.object(sys,'argv',['tool']):
            with redirect_stdout(StringIO()) as output: b.main()
            self.assertIn('No discovery started',output.getvalue())

    def test_private_prompt_passes_only_the_chosen_identity_to_status(self):
        import json
        with patch.object(sys,'argv',['tool','--find']),patch.object(sys,'platform','linux'), \
             patch.object(sys.stdin,'isatty',return_value=True), \
             patch.object(b.check_host,'regular_account',return_value=True), \
             patch.object(b.check_host,'check',return_value={'result':'selection-needed'}), \
             patch.object(b,'discover_bus',return_value=Fake([added()]).read()) as search, \
             patch.object(b.time,'time',return_value=5012), \
             patch('builtins.input',side_effect=['FIND',NAME]),redirect_stdout(StringIO()) as output:
            with patch.object(output,'isatty',return_value=True):
                b.main()
        self.assertEqual(search.call_count,1)
        self.assertEqual(search.call_args[0][0],b.BUS)
        self.assertEqual(json.loads(output.getvalue().splitlines()[-1]),
                         dict(address=ADDR,addressType='public',seenAt=5000,name=NAME))


if __name__=='__main__':
    unittest.main()
