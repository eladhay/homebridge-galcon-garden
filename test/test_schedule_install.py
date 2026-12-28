"""Offline installation and launcher checks. No timer or saved settings required."""
import json
import os
from pathlib import Path
import shutil
import socket
import struct
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / name) for name in ('schedule', 'setup', '')]
import program_host
import program_socket
from weekly_change import Halt


class Installation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / 'node_modules' / 'homebridge-galcon-garden'
        self.names = program_host.SHARED_FILES + program_host.DASHBOARD_FILES
        for name in self.names:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, path)
            path.chmod(0o600)
        self.manifest = self.root / 'package.json'
        self.base = dict(name='homebridge-galcon-garden', galconScheduleEditor=1)
        self.manifest.write_text(json.dumps(self.base))
        here = patch.object(program_host, '__file__', str(self.root / 'schedule/program_host.py'))
        here.start()
        self.addCleanup(here.stop)

    def install(self):
        return program_host.installed(self.root, dashboard=True)

    def test_editor_marker_with_or_without_private_true(self):
        for valid in (self.base, dict(self.base, private=True)):
            self.manifest.write_text(json.dumps(valid))
            stamps = self.install()
            self.assertEqual(set(stamps), {self.root / name for name in self.names})
            self.assertEqual(stamps, self.install())

    def test_manifest_types_and_ambiguity(self):
        for field, values in (
            ('name', [None, False, 1, [], {}, 'other']),
            ('private', [None, False, 0, 1, 'true', [], {}]),
            ('galconScheduleEditor', [None, False, True, 0, 2, '1', 1.0, [], {}]),
            ('galconProgramPilot', [None, False, 0, 1, '1', [], {}]),
        ):
            for value in values:
                with self.subTest(field=field, kind=type(value).__name__), self.assertRaises(Halt):
                    self.manifest.write_text(json.dumps({**self.base, field: value}))
                    self.install()
        for value in (None, 1, [], {}, {'name': self.base['name']}, {'galconScheduleEditor': 1},
                      dict(self.base, galconScheduleEditor=1.0, nested={'galconScheduleEditor': 1}),
                      {'name': self.base['name'], 'nested': {'galconScheduleEditor': 1}}):
            self.manifest.write_text(json.dumps(value))
            with self.assertRaises(Halt):
                self.install()
        original = json.dumps(self.base).encode('ascii')
        for raw in (b'{"name":"other",' + original[1:],
                    b'{"galconScheduleEdit\\u006fr":1,' + original[1:],
                    b'{"private":false,"private":true,' + original[1:],
                    b'{"x":{"a":0,"a":0},' + original[1:],
                    b'{"x":NaN,' + original[1:], original[:-1], original + b'{}',
                    original.replace(b': 1}', b': 1e0}'), b'\xff' + original):
            self.manifest.write_bytes(raw)
            with self.assertRaises((ValueError, Halt)):
                self.install()

    def test_local_installed_tree_only(self):
        for flag in (None, False, 1):
            with self.assertRaises(Halt):
                program_host.installed(self.root, dashboard=flag)
        with patch.object(program_host, '__file__', str(ROOT / 'schedule/program_host.py')):
            with self.assertRaises(Halt):
                self.install()
        directory = self.root / 'schedule'
        directory.chmod(0o777)
        with self.assertRaises(Halt):
            self.install()
        directory.chmod(0o700)
        target = directory / 'program_socket.py'
        target.chmod(0o666)
        with self.assertRaises(Halt):
            self.install()
        target.chmod(0o600)
        alias = directory / 'alias.py'
        os.link(target, alias)
        with self.assertRaises(Halt):
            self.install()
        target.unlink()
        target.symlink_to(alias.name)
        with self.assertRaises(Halt):
            self.install()


class Launcher(unittest.TestCase):
    def test_no_external_session(self):
        with patch.object(program_socket, '_listener') as listen:
            self.assertEqual(program_socket.serve(Mock(), None, None, None), 'blocked')
            listen.assert_not_called()
        with self.assertRaises(Halt):
            program_host.Host(Mock(), None)
        with self.assertRaises(Halt):
            program_host.Host(Mock(), None, dashboard_guard=lambda: None)

    def test_same_user_and_exact_live_parent_required_before_input(self):
        pid = os.getppid()
        stream = Mock()
        panel = SimpleNamespace(client=SimpleNamespace(socket_pid=pid))
        with patch.object(sys, 'platform', 'linux'), patch.object(socket, 'SO_PEERCRED', 17, create=True):
            stream.getsockopt.return_value = struct.pack('=iII', pid, os.geteuid(), os.getegid())
            self.assertEqual(program_socket._peer_uid(stream, pid), os.geteuid())
            for invalid in (None, False, True, 0, -1, pid + 1):
                with self.assertRaises(ValueError):
                    program_socket._peer_uid(stream, invalid)
            with patch.object(os, 'getppid', return_value=pid + 1), self.assertRaises(ValueError):
                program_socket._peer_uid(stream, pid)
            for peer, uid in ((pid + 1, os.geteuid()), (pid, os.geteuid() + 1)):
                stream.getsockopt.return_value = struct.pack('=iII', peer, uid, os.getegid())
                self.assertEqual(program_socket._visit(stream, panel, None, None, float('inf')), 'blocked')
                stream.recv.assert_not_called()
        with patch.object(sys, 'platform', 'darwin'), self.assertRaises(ValueError):
            program_socket._peer_uid(stream, pid)


if __name__ == '__main__':
    unittest.main()
