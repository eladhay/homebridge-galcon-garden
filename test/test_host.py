"""Synthetic management responses, no sockets or timers."""
import sys, struct, unittest, contextlib, io, json, runpy, tempfile
from types import SimpleNamespace
from unittest.mock import MagicMock, call, patch
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'setup'))
import check_host as h
pack=struct.pack
def response(op,ix,body,kind=1,err=0):
    return pack('<HHHHB',kind,ix,3+len(body),op,err)+body

class TestSocket:
    def __init__(self,ops=(3,4),indexes=(0,),power=513):
        self.ops=ops
        self.indexes=indexes
        self.power=power
        self.calls=[]
        self.queue=[]
    def settimeout(self,t):
        assert 0<t<=2
    def send(self,packet):
        op,index,n=struct.unpack('<HHH',packet)
        assert n==0 and op in (2,3,4)
        assert index==(0 if op==4 else 65535)
        self.calls.append(op)
        if op==2:
            # An event with the same number as a command cannot grant a permission.
            body=pack('<HH',len(self.ops),1)+b''.join(pack('<H',i) for i in self.ops+(58,))
        if op==3:body=pack('<H',len(self.indexes))+b''.join(pack('<H',i) for i in self.indexes)
        if op==4:
            body=b'PRIVATEID'+pack('<II',513,self.power)+bytes(263)
        self.queue.append(response(op,index,body))
        return len(packet)
    def recv(self,n):
        return self.queue.pop(0)

class LocalTest(unittest.TestCase):
    def test_each_query_includes_send_and_rejects_late_replies(self):
        for blocking in ('send','recv'):
            s=TestSocket()
            original=getattr(s,blocking)
            with patch.object(h.time,'monotonic',return_value=10) as clock:
                def late(value):
                    result=original(value)
                    clock.return_value=12
                    return result
                setattr(s,blocking,late)
                with self.assertRaises(ValueError):h.inspect(s)
            self.assertEqual(s.calls,[2])
            self.assertEqual(len(s.queue),int(blocking=='send'))

    def test_read_queries_only_and_no_identifiers(self):
        s=TestSocket()
        info=h.inspect(s)
        self.assertEqual(info,dict(singleAdapter=True,discoveryListed=False,powered=True,le=True))
        self.assertEqual(s.calls,[2,3,4])
        self.assertEqual(h.assess(dict(info,regularAccount=True,socketAvailable=True)),'selection-needed')
        with self.assertRaises(KeyError): h.query(s,'start')
        self.assertEqual(s.calls,[2,3,4])
    def test_adapter_ambiguous_or_missing(self):
        for indexes in [(1,),(),(0,1)]:
            s=TestSocket(indexes=indexes)
            self.assertEqual(h.assess(h.inspect(s)),'one-adapter-needed')
            self.assertEqual(s.calls,[2,3])
    def test_discovery_claims_never_imply_socket_or_status(self):
        s=TestSocket(ops=(3,4,58))
        info=h.inspect(s)
        self.assertTrue(info['discoveryListed'])
        for user,ok in [(False,True),(True,False),(False,False),(True,True)]:
            self.assertEqual(h.assess(dict(info,regularAccount=user,socketAvailable=ok)),
                             'check-discovery' if user and ok else 'worker-unavailable')
    def test_radio_or_le_disabled(self):
        for power in [0,1,512]:
            self.assertEqual(h.assess(h.inspect(TestSocket(power=power))),'radio-unavailable')
    def test_incomplete_or_denied_responses_never_count(self):
        for msg in [b'\x00',response(2,65535,b'',2,1),response(2,65535,b'\xff'*4),
                    response(2,65535,pack('<HHH',1,0,3))]:
            s=TestSocket()
            s.queue.append(msg)
            with self.assertRaises(ValueError):h.inspect(s)
        s=TestSocket()
        s.queue+=[response(2,1,b''),response(8,65535,b''),response(58,0,b'',19)]
        self.assertTrue(h.inspect(s)['powered'])
    def test_explicit_opt_in_and_safe_diagnostic(self):
        with patch.object(h,'check',side_effect=AssertionError),patch.object(sys,'argv',['cmd']):
            with contextlib.redirect_stdout(io.StringIO()) as out:h.main()
            self.assertIn('No scan',out.getvalue())
        with patch.object(sys,'platform','linux'),patch.object(h,'channel',side_effect=OSError('sensitive')):
            self.assertEqual(h.check(),{'result':'inspect-unavailable'})


class EditorAccess(unittest.TestCase):
    status = (b'Uid:\t1000\t1000\t1000\t1000\nGid:\t1001\t1001\t1001\t1001\n'
              b'CapInh:\t00000000\nCapPrm:\t00000000\nCapEff:\t00000000\n'
              b'CapBnd:\tffffffff\nCapAmb:\t00000000\n')

    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        enter = stack.enter_context
        enter(patch.object(sys, 'platform', 'linux'))
        enter(patch.object(sys, 'argv', ['check_host.py', '--editor-access']))
        self.ids = {name: enter(patch.object(h.os, name, return_value=value)) for name, value in
                    [('getuid', 1000), ('geteuid', 1000), ('getgid', 1001), ('getegid', 1001),
                     ('getgroups', [1001])]}
        self.status_file = enter(patch.object(Path, 'read_bytes', return_value=self.status))
        self.old_account = enter(patch.object(h, 'regular_account', side_effect=AssertionError))
        # Exercise the real local channel and query code on two mock sockets.
        for name, value in (('AF_BLUETOOTH', 31), ('SOCK_RAW', 3),
                            ('SOCK_SEQPACKET', 5), ('BTPROTO_HCI', 1)):
            enter(patch.object(h.socket, name, value, create=True))
        self.bind = enter(patch.object(h.ctypes, 'CDLL')).return_value.bind
        self.bind.return_value = 0
        self.management = MagicMock()
        self.management.fileno.return_value = 42
        self.worker = MagicMock()
        self.worker.__enter__.return_value = self.worker
        self.sockets = enter(patch.object(h.socket, 'socket'))
        self.peer = TestSocket()

    def run_check(self, expected, *, worker_error=None, runner=h.main):
        self.management.reset_mock()
        self.management.__enter__.return_value = self.peer
        self.worker.reset_mock()
        self.sockets.reset_mock()
        self.sockets.side_effect = [self.management, worker_error or self.worker]
        self.bind.reset_mock()
        with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertIsNone(runner())
        self.assertEqual((out.getvalue(), err.getvalue()), (expected+'\n', ''))
        self.assertFalse(self.worker.connect.called or self.worker.bind.called or self.worker.send.called)
        self.assertFalse(self.management.connect.called or self.management.bind.called)
        if expected == 'platform' or (expected == 'account' and not self.peer.calls):
            self.sockets.assert_not_called()
            self.bind.assert_not_called()
        else:
            self.assertEqual(self.sockets.call_args_list[0], call(31, 3, 1))
            self.bind.assert_called_once_with(42, pack('=HHH', 31, 65535, 3), 6)
            if expected in ('inspect-unavailable', 'account'):
                self.assertEqual(self.sockets.call_count, 1)
            else:
                self.assertEqual(self.sockets.call_args_list, [call(31, 3, 1), call(31, 5, 0)])
                self.management.__exit__.assert_called_once()
                if worker_error is None:
                    self.worker.__exit__.assert_called_once()

    def test_only_existing_read_queries_and_bare_result_codes(self):
        for options, code, calls in (
            ({}, 'selection-needed', [2, 3, 4]),
            ({'ops': (3, 4, 58)}, 'check-discovery', [2, 3, 4]),
            ({'indexes': ()}, 'one-adapter-needed', [2, 3]),
            ({'indexes': (1,)}, 'one-adapter-needed', [2, 3]),
            ({'indexes': (0, 1)}, 'one-adapter-needed', [2, 3]),
            ({'power': 1}, 'radio-unavailable', [2, 3, 4]),
            ({'power': 512}, 'radio-unavailable', [2, 3, 4]),
        ):
            with self.subTest(code=code, options=options):
                self.peer = TestSocket(**options)
                self.run_check(code)
                self.assertEqual(self.peer.calls, calls)
        self.old_account.assert_not_called()

    def test_linux_unoptimized_ISB_only(self):
        with patch.object(sys, 'platform', 'darwin'):
            self.run_check('platform')
        with patch.object(sys, 'version_info', (3, 7, 17)):
            self.run_check('platform')
        flags = dict(isolated=1, no_site=1, dont_write_bytecode=1, optimize=0)
        for name in flags:
            bad = SimpleNamespace(**{**flags, name: 1 - flags[name]})
            with patch.object(sys, 'flags', bad):
                self.run_check('platform')
        self.status_file.assert_not_called()

    def test_root_effective_ids_and_supplementary_groups_precede_sockets(self):
        for name, value in [('getuid', 0), ('geteuid', 0), ('geteuid', 3010), ('getgid', 0),
                            ('getegid', 3000), ('getgroups', (1001, 0))]:
            with patch.object(h.os, name, return_value=value):
                self.run_check('account')
        self.status_file.assert_not_called()

    def test_missing_changed_or_duplicate_proc_identity_and_capabilities(self):
        for number in (b'1000', b'1001'):
            ids = b'\t'.join([number]*4)
            for column in range(4):
                altered = ids.split(b'\t')
                altered[column] = b'2001'
                self.status_file.return_value = self.status.replace(ids, b'\t'.join(altered))
                self.run_check('account')
        for line in self.status.splitlines(keepends=True):
            if line.startswith(b'CapBnd'):
                continue
            for replacement in (b'', line*2, line[:-2]+b'2\n', line[:-2]+b'x\n'):
                self.status_file.return_value = self.status.replace(line, replacement)
                self.run_check('account')
        self.status_file.side_effect = PermissionError('private')
        self.run_check('account')

    def test_privilege_or_identity_change_blocks_second_socket(self):
        self.status_file.side_effect = [self.status, self.status.replace(b'CapAmb:\t0', b'CapAmb:\t1')]
        self.run_check('account')
        self.assertEqual(self.peer.calls, [2, 3, 4])
        self.peer = TestSocket()
        self.ids['getuid'].side_effect = [1000, 2000]
        self.ids['geteuid'].side_effect = [1000, 2000]
        self.status_file.side_effect = [self.status, self.status.replace(b'1000', b'2000')]
        self.run_check('account')
        self.assertEqual(self.peer.calls, [2, 3, 4])

    def test_unavailable_sockets_and_malformed_local_data_are_sanitized(self):
        self.run_check('worker-unavailable', worker_error=PermissionError('private'))
        self.peer = TestSocket()
        self.peer.queue.append(response(2, 65535, b'PRIVATEID'))
        self.run_check('inspect-unavailable')
        self.bind.return_value = -1
        self.run_check('inspect-unavailable')
        self.management.close.assert_called_once()

    def test_no_arbitrary_output_even_on_failure(self):
        for value in ({'result': 'private\ncheck-discovery'}, {}, None, {'result': ['platform']}):
            with patch.object(h, 'check', return_value=value), contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertIsNone(h.main())
            self.assertEqual(out.getvalue(), 'inspect-unavailable\n')
        with patch.object(h, 'channel', side_effect=OSError('private')), \
                contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertIsNone(h.main())
        self.assertEqual((out.getvalue(), err.getvalue()), ('inspect-unavailable\n', ''))
        self.sockets.assert_not_called()

    def test_separate_cli_does_not_accept_combined_flags_and_preserves_json(self):
        for args in (['--editor-access', '--json'], ['--check-host', '--editor-access'],
                     ['--editor-access', '--editor-access']):
            with patch.object(sys, 'argv', ['check_host.py', *args]), \
                    contextlib.redirect_stdout(io.StringIO()) as out:
                h.main()
            self.assertIn('No scan', out.getvalue())
        self.sockets.assert_not_called()
        with patch.object(sys, 'argv', ['check_host.py', '--check-host', '--json']), \
                patch.object(h, 'check', return_value={'result': 'platform'}) as check, \
                contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaises(SystemExit) as exit:
            h.main()
        self.assertEqual(exit.exception.code, 2)
        check.assert_called_once_with()
        self.assertEqual(json.loads(out.getvalue()), {'result': 'platform'})

    def test_standalone_read_only_script_needs_no_other_setup_imports(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            script = folder/'check_host.py'
            script.write_text(Path(h.__file__).read_text())
            script.chmod(0o444)
            folder.chmod(0o555)
            try:
                def standalone():
                    with patch.dict(sys.modules, dict(weekly=None, editor_weekly=None, find_timer=None)):
                        runpy.run_path(str(script), run_name='__main__')
                self.run_check('selection-needed', runner=standalone)
                self.assertEqual(self.peer.calls, [2, 3, 4])
                self.assertEqual(list(folder.iterdir()), [script])
            finally:
                folder.chmod(0o700)

if __name__=='__main__':unittest.main()
