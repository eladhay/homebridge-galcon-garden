"""Exercise the installed worker entry point without a Bluetooth socket."""
import ctypes  # Import before simulating the platform.
import errno
import io
import json
import os
from pathlib import Path
import runpy
import select
import socket
import sys
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch


def exercise(worker, reason, *, during_connect=False, pending=False):
    # No dependency on host capabilities, local hardware or actual stdin.
    binding = dict(address=':'.join(['C2'] * 6), addressType='public',
                   maximumDuration=10800, control=True)
    request = io.TextIOWrapper(io.BytesIO((json.dumps(binding) + '\n').encode()))
    out, err = io.StringIO(), io.StringIO()
    denied_socket = None if during_connect or pending else OSError(reason, 'fixture')
    caps = []
    def worker_open(path, mode, **kwargs):
        if path == '/proc/self/status':
            caps.append(mode)
            return io.BytesIO(b'CapPrm:\t0\nCapEff:\t0\n')
        return open(path, mode, **kwargs)
    with request, redirect_stdout(out), redirect_stderr(err), \
            patch.object(sys, 'platform', 'linux'), patch.object(sys, 'stdin', request), \
            patch.object(os, 'geteuid', return_value=1000), \
            patch.object(select, 'select', return_value=([request], [], [])) as ready, \
            patch.object(socket, 'AF_BLUETOOTH', 31, create=True), \
            patch.object(socket, 'socket', side_effect=denied_socket) as denied, \
            patch.object(ctypes, 'CDLL') as lib, patch.object(ctypes, 'get_errno', return_value=errno.EINPROGRESS if pending else reason):
        lib.return_value.bind.return_value=0
        lib.return_value.connect.return_value=-1
        link=denied.return_value.__enter__.return_value
        if pending:
            ready.side_effect=[([request],[],[]),([],[link],[])]
            link.getsockopt.return_value=reason
        try:
            runpy.run_path(str(worker), init_globals={'open':worker_open}, run_name='__main__')
        except SystemExit as exit_status:
            assert exit_status.code == 1
        else:
            raise AssertionError('Expected a failed worker startup')
        assert caps == ['rb']
        if pending:
            assert ready.call_count==2
            link.getsockopt.assert_called_once_with(socket.SOL_SOCKET,socket.SO_ERROR)
        else:
            ready.assert_called_once_with([request], [], [], 4)
            link.getsockopt.assert_not_called()
        denied.assert_called_once_with(31, socket.SOCK_SEQPACKET, 0)
        assert not err.getvalue()
        if during_connect or pending:
            lib.return_value.connect.assert_called_once()
            link.send.assert_not_called()
        else:
            lib.assert_not_called()
        return out.getvalue()


if __name__ == '__main__':
    if not __debug__ or not sys.flags.isolated or not sys.flags.no_site:
        raise RuntimeError('Use python3 -ISB')
    path = Path.cwd() / 'node_modules/homebridge-galcon-garden/transport.py'
    assert Path.cwd().name.startswith('galcon-pack-') and path.is_file() and path.resolve() == path
    results = {exercise(path, n) for n in (errno.EAFNOSUPPORT, errno.ENODEV, errno.EACCES)}
    assert results == {'{"error":"transport"}\n'}
    # The installed JS adapter accepts exactly this compact line. The
    # same OS error at socket creation must never enable a second open.
    retry={'{"error":"connect-lost"}\n','{"error":"pending-connect-lost"}\n'}
    for code in (errno.ENOTCONN, errno.ETIMEDOUT, errno.EHOSTDOWN, errno.EHOSTUNREACH):
        assert exercise(path, code, during_connect=True) == '{"error":"connect-lost"}\n'
        assert exercise(path, code) not in retry
    for code in (errno.ENOSYS, errno.EIO, errno.ECONNREFUSED, errno.EPERM, errno.EACCES):
        assert exercise(path, code) not in retry
        assert exercise(path, code, during_connect=True) not in retry
        message=exercise(path, code, pending=True)
        if code in (errno.ENOSYS, errno.EIO):
            assert message=='{"error":"pending-connect-lost"}\n'
        else:
            assert message not in retry
    sys.stdout.write(results.pop())
