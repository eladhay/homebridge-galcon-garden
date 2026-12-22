"""Install and roll back a configured valve in a private Linux network namespace."""
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import tempfile


BASELINE_HASH = 'dd3fa29033b4ceec7818fdcfa603c1430cea1ad185c7bf74588662267a2694a3'
NAME = 'homebridge-galcon-garden'
VERSION = '0.3.0-preview.5'
IMAGE = 'node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f'
ROOT = Path(__file__).resolve().parents[1]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def previous():
    """Verify the same six approved test files as the local upgrade harness."""
    root = ROOT / 'test/fixtures/preview.4'

    def checked(name, digest):
        path = root / name
        assert path.resolve(strict=True) == path and path.is_file()
        data = path.read_bytes()
        assert sha(data) == digest, 'Changed preview.4 fixture ' + name
        return data

    hashes = json.loads(checked('manifest.json', BASELINE_HASH))
    runtime = ['index.js', 'platform.js', 'transport.js', 'transport.py', 'valve.js']
    files = ['package.json', *runtime]
    assert set(hashes) == set(files)
    contents = {name: checked(name + '.txt', hashes[name]) for name in files}
    old = json.loads(contents['package.json'])
    assert old['version'] == '0.3.0-preview.4' and old['name'] == NAME and old['private'] is True
    assert old['files'] == runtime
    return contents


def runtime(modules, name, version):
    """Only JS runtime files of packages listed in these isolated npm installs."""
    assert modules.is_absolute() and modules.resolve() == modules and modules.name == 'node_modules'
    lock = json.loads((modules / '.package-lock.json').read_bytes())['packages']
    assert lock['node_modules/' + name]['version'] == version
    for package, meta in sorted(lock.items()):
        parts = Path(package).parts
        assert parts[0] == 'node_modules' and '..' not in parts
        assert not meta.get('link') and meta['resolved'].startswith('https://registry.npmjs.org/')
        folder = modules.parent / package
        assert folder.resolve(strict=True) == folder
        for f in sorted(folder.rglob('*')):
            local = f.relative_to(folder)
            if ('node_modules' in local.parts or 'prebuilds' in local.parts or
                    any(s.startswith('.') for s in local.parts) or
                    f.suffix not in ('.cjs', '.mjs', '.js', '.json', '.wasm')):
                continue
            assert stat.S_ISREG(f.lstat().st_mode) and f.resolve(strict=True) == f
            yield f.relative_to(modules.parent).as_posix(), f.read_bytes()


def build(stage):
    subprocess.run(['node', '--check', 'test/linux-linked.cjs'], check=True, timeout=15)
    subprocess.run(['npm', 'pack', '--silent', '--offline', '--ignore-scripts',
                    '--cache', str(stage / 'cache'), '--pack-destination', str(stage)],
                   check=True, timeout=90)
    with tarfile.open(stage / 'inputs.tar', 'x') as out:
        seen = {}

        def add(name, data):
            assert name not in seen and not name.startswith('/') and '..' not in Path(name).parts
            seen[name] = sha(data)
            item = tarfile.TarInfo(name)
            item.size, item.mode = len(data), 0o600
            out.addfile(item, io.BytesIO(data))

        for file, data in previous().items():
            add('prior/' + file, data)
        data = (stage / f'{NAME}-{VERSION}.tgz').read_bytes()
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as package:
            files = {}
            for item in package:
                assert item.isfile() and item.name.startswith('package/')
                path = item.name[8:]
                assert path not in files and not path.startswith('/') and '..' not in Path(path).parts
                files[path] = sha(package.extractfile(item).read())
            meta = json.loads(package.extractfile('package/package.json').read())
        assert meta['name'] == NAME and meta['version'] == VERSION and meta['private'] is True
        assert set(files) == {'package.json', *meta['files']}
        expected = {VERSION: dict(sha=sha(data), files=files)}
        print('Testing', VERSION, len(files), 'files', sha(data), flush=True)
        add(VERSION + '.tgz', data)
        add('expected.json', json.dumps(expected).encode())
        host = Path(os.environ['HOMEBRIDGE_ROOT'])
        assert host.name == 'homebridge'
        for path, data in runtime(host.parent, 'homebridge', '2.5.1'):
            add('host/' + path, data)
        for path, data in runtime(ROOT / 'tools/paired/node_modules', 'hap-controller', '0.10.2'):
            add('client/' + path, data)
        add('run.cjs', Path('test/linux-linked.cjs').read_bytes())
    # Stage-only and container runs verify exactly the same input stream.
    assert 'host/node_modules/homebridge/bin/homebridge.js' in seen
    assert 'client/node_modules/hap-controller/lib/transport/ip/http-client.js' in seen
    with tarfile.open(stage / 'inputs.tar', 'r:') as archive:
        for item in archive:
            assert item.isfile() and item.mode == 0o600
            assert seen.pop(item.name) == sha(archive.extractfile(item).read())
    assert not seen


def main():
    if not __debug__ or not sys.flags.isolated or sys.argv[1:] not in (['--stage-only'], ['--container']):
        raise SystemExit('Run python3 -ISB test/linux-linked.py --stage-only or --container')
    os.umask(0o077)
    os.chdir(ROOT)
    with tempfile.TemporaryDirectory(prefix='garden-linked-') as folder:
        stage = Path(folder)
        build(stage)
        if sys.argv[1] == '--stage-only':
            print('Staged and verified the standard package, upgrade fixture, host and controller.')
            return
        cli = subprocess.check_output(['docker', '--version'], cwd=stage, timeout=10)
        if not cli.startswith(b'Docker version '):
            raise SystemExit('The Docker CLI is required for the isolated Linux test.')
        # A new read-only container with only loopback. No host mounts or daemon socket.
        with (stage / 'inputs.tar').open('rb') as source:
            subprocess.run([
                'docker', 'run', '--rm', '-i', '--network', 'none', '--read-only',
                '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000',
                '--tmpfs', '/garden:rw,noexec,nosuid,nodev,mode=0700,uid=1000,gid=1000,size=500m',
                '--pids-limit', '96', '--memory', '720m', '--ulimit', 'core=0',
                '-e', 'HOME=/garden', '-e', 'TMPDIR=/garden', '-w', '/garden',
                '--entrypoint', '/bin/sh', IMAGE, '-ec',
                'umask 077; tar --no-same-owner -xf -; exec timeout 210s node run.cjs'
            ], stdin=source, check=True)


if __name__ == '__main__':
    main()
