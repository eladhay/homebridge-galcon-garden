"""Check npm's file manifest offline. Never invoke a release or load npm credentials."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import unquote

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'test'))
import distribution_privacy as audit

# Even a relative tarball argument becomes an absolute _resolved value.
# Use the same file reader as the npm CLI selected on PATH. No lifecycle scripts.
READER = """
const req = require('node:module').createRequire(process.argv[1])
const spec = req('npm-package-arg')(process.argv[2])
if (spec.type !== 'file') throw Error('Expected local archive')
req('pacote').manifest(spec, {
  offline: true, ignoreScripts: true, fullMetadata: true, fullReadJson: true,
  cache: process.env.HOME
}).then(m => process.stdout.write(JSON.stringify(m))).catch(() => { process.exitCode = 1 })
"""


def check_metadata(record, archive, meta):
    filename = meta['name'] + '-' + meta['version'] + '.tgz'
    if (archive.parent.parent not in (Path('/tmp'), Path('/private') / 'tmp')
            or not re.fullmatch(r'garden-[a-z0-9_]{8}', archive.parent.name)
            or archive.name != filename or record.get('_resolved') != str(archive)
            or record.get('_from') != 'file:' + str(archive)
            or record.get('private') is not True
            or any(not meta.get(k) or record.get(k) != meta[k]
                   for k in ('name', 'version', 'author', 'funding'))):
        raise audit.Finding('unexpected npm package origin or identity')
    rest = {k: v for k, v in record.items() if k not in ('_resolved', '_from')}
    decoded = unquote(json.dumps(rest, ensure_ascii=False))
    if (any(k.startswith('_') and k not in ('_id', '_integrity') for k in rest)
            or re.search(r'\bfile:', unquote(decoded), re.I) or audit.text_issue(decoded.encode())):
        raise audit.Finding('unexpected npm metadata')


def check_npm(archive, meta):
    npm = Path(shutil.which('npm')).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=archive.parent) as cache:
        result = subprocess.run(
            ['node', '-e', READER, str(npm), str(archive)], cwd=archive.parent,
            env={'HOME': cache, 'TMPDIR': cache, 'PATH': os.environ['PATH']},
            stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=30)
        check_metadata(json.loads(result.stdout), archive, meta)


def prepare(source, expected=None):
    source = source.absolute()
    data = audit.read_file(source.parent, Path(source.name), audit.ARCHIVE_LIMIT)
    if expected is not None and sha256(data).hexdigest() != expected:
        raise audit.Finding('archive digest mismatch')
    _, meta = audit.verified_archive(data)
    if any(k.startswith('_') for k in meta):
        raise audit.Finding('unexpected local package metadata')
    parent = Path('/tmp').resolve(strict=True)
    if parent not in (Path('/tmp'), Path('/private') / 'tmp'):
        raise audit.Finding('neutral temporary directory unavailable')
    folder = Path(tempfile.mkdtemp(prefix='garden-', dir=parent))
    keep = False
    try:
        archive = folder / (meta['name'] + '-' + meta['version'] + '.tgz')
        with os.fdopen(os.open(archive, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as f:
            f.write(data)
        check_npm(archive, meta)
        if audit.read_file(folder, Path(archive.name), audit.ARCHIVE_LIMIT) != data:
            raise audit.Finding('staged archive changed')
        if expected is not None:
            keep = True
            return archive
    finally:
        if not keep:
            shutil.rmtree(folder)


if __name__ == '__main__':
    try:
        if len(sys.argv) == 3 and sys.argv[1] == '--check':
            prepare(Path(sys.argv[2]))
            print('Archive and staged npm file metadata checked offline.')
        elif len(sys.argv) == 4 and sys.argv[1] == '--stage':
            print(prepare(Path(sys.argv[2]), sys.argv[3]))
        else:
            raise SystemExit('Use --check ARCHIVE or --stage ARCHIVE REVIEWED_SHA256')
    except audit.Finding as error:
        raise SystemExit(str(error)) from None
    except Exception:
        raise SystemExit('Unable to verify archive and npm metadata offline.') from None
