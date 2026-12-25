"""Read-only checks for a clean source tree or a standard npm archive.

Never extract a member, read an ignored local config, display an input name
or echo matching bytes. A finding identifies a rule and a path fingerprint.
"""
from contextlib import ExitStack
from hashlib import sha256
from html import unescape
import json
import os
from pathlib import Path
import re
import stat
from struct import pack, unpack_from
import subprocess
import tarfile
from urllib.parse import unquote
import zlib

ROOT = Path(__file__).absolute().parents[1]
LIMIT = 4 * 1024 * 1024
ARCHIVE_LIMIT = 32 * 1024 * 1024
LOCAL_INSTALLS = {'tools/paired/node_modules', 'tools/browser/node_modules'}
JSON_FILES = {
    'package.json', 'config.schema.json', 'test/fixtures/preview.4/manifest.json',
    'tools/paired/package.json', 'tools/paired/package-lock.json',
    'tools/browser/package.json', 'tools/browser/package-lock.json',
}
TEXT = {'.md', '.py', '.cjs', '.mjs', '.js', '.css', '.html', '.svg', '.m', '.yml',
        '.yaml', '.sh', '.txt', '.json'}
RULES = {
    'personal home path': r'(?<![\w./-])(?:file:/+|/|[a-z]:/+)(?:users|home|root)/[^\s/<>{}$]+',
    'installation file': r'(?<![\w./-])/(?:var/(?:lib|log|backups)|etc|srv|private|opt)/[\w.-]+'
                         r'|(?:\.homebridge|persist|backups|storage)/[\w.-]+'
                         r'|\b[\w.-]{1,120}\.(?:plist|pem|p12|pcap(?:ng)?|btsnoop|sqlite3?)\b'
                         r'|\b[\w.-]{1,120}(?-i:\.service)\b(?!\.js\b)',
    'pairing material': r'x-hm://[a-z0-9]{8,}|\b\d{3}-\d\d-\d{3}\b'
                        r'|\b(?:(?:setup|pairing)[_-]?)?(?:pin|code)["\']?\s*[:=]\s*["\']?\d{8}\b',
    'credential': r'-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----'
                  r'|\b(?:github_pat_|gh[pousr]_|npm_)[\w-]{20,}'
                  r'|\b(?:bearer|basic)\s+[a-z0-9+/_.=-]{12,}'
                  r'|(?:https?|ssh)://[^\s/:@]+:[^\s/@]+@'
                  r'|(?:\b|_)(?:password|passwd|api[_-]?key|(?:access[_-]?|auth[_-]?)?token|'
                  r'(?:client[_-]?)?secret)["\']?\s*[:=]\s*["\']?[\w!@#%+./=-]{8,}',
    'network address': r'(?<![\w.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)'
                       r'(?:\.\d{1,3}){2}(?![\d.])|\bfe80::[0-9a-f:]+',
    'mailbox': r'\b[\w.%+-]{1,64}@[\w.-]{1,200}\.[a-z]{2,}\b',
    'household schedule': r'\b(?:our|my|household|original|restored|real|actual)\b[^.\n]{0,100}'
                          r'\b(?:daily|nightly|weekly|every day|all seven days)\b[^.\n]{0,65}'
                          r'\b(?:[01]?\d|2[0-3]):[0-5]\d\b',
    # Keep ordinary project links. Block old commit and run URLs, including API/raw URLs.
    'historical repository link': r'(?:github\.com/(?:repos/)?|raw\.githubusercontent\.com/)'
                                  r'eladhay/homebridge-galcon-garden(?:-source\b|(?:\.git)?/'
                                  r'(?:(?:git/)?commits?(?:/|\b)|(?:git/)?(?:blobs?|trees?|raw|archive|compare|zipball|tarball)/'
                                  r'|(?:zip|tar[.]gz|contents)(?:/|[?])'
                                  r'|actions/(?:runs|jobs)/|[0-9a-f]{7,64}(?:/|\b)))',
    'private distribution reference': r'\b(?:tools/pack-program\.cjs|test/linux-program\.[a-z]+|'
                                      r'pilot/[a-z_-]+\.(?:py|html)|\d+\.\d+\.\d+-program\.\d+)\b',
    'external content pointer': r'(?m:^version https://git-lfs\.github\.com/spec/v1\s*$)',
}
PATTERNS = [(label, re.compile(rule, re.I)) for label, rule in RULES.items()]
# Literal synthetic radio values used by the simulator, validation and boundary tests.
SAMPLE_ADDRESSES = set('''
    C20102030405 000000000000 C20102030406 02000000A321 FFFFFFFFFFFF C20102030400
    C10208030481 C00000000000 020102030405 C20202030405 C30102030405 CCCCCCCCCCCC
    420102030405 820102030405 C2010203ABCD 010203040506 001122334455 000000000001
'''.split())
SAMPLE_NAMES = set('XXXXXXX AAAAAAA 0000000 ABC1234 BBBBBBB 1234567 ABC1DEF ABC1DEG'.split())


# Pin the bytes seen in visual review. The PNG container alone cannot tell us
# whether a screenshot shows a real installation. Never refresh these in CI.
REVIEWED_IMAGES = {
    'demo/scene.svg': '755b93750aa540ee616f2d5660e902053151a6ed0db3db246bec0ca49367a651',
    'docs/images/cyclic-draft.png': '6baddd2fbcf315346c04e4072ce79c000ed279336ec87a1d51458ed863f626d1',
    'docs/images/link-timer.png': '5acde59f4f3f7521c77e4f71dba917a683c1004f8461ef20057d6c9dd88a80f8',
    'docs/images/linked-weather.png': '3af987ec029b5b2cf607dbbdc63d7d3d5647567e7130b3a509845a96832c0822',
    'docs/images/manual-control.png': '9dd7cbd49b0c8fbd50dc3c9e1ca25ee7ed18ffdf737390d34f4a4172ed00c268',
    'docs/images/pause-coverage.png': 'f083f4e968dcd8b1fb70502b6f0d6cb646a465016440faa1b7528989142012d5',
    'docs/images/pause-until.png': 'e7c3ba6fd42cae642068b047e8181ac5b361562e47729a95838c0a009dfd1f54',
    'docs/images/program-rain.png': 'e4f3ab8472527ce4bbb23a71833cc9f2dc1830ee9f6e1b80b3decf87646116e4',
    'docs/images/rain-hours.png': 'e629c9ced0fb4be7063446dec4ebbf2ca75d696695dc6aff67129e4b2392d253',
    'docs/images/stored-program.png': 'dcc0d2cd3f91c10c6548f89db24ebc40473bef587755f32df54f639d9dfabf9f',
    'docs/images/rain-status.png': '69689e96a0baf8211f873272afc4e586364bd0e2b800fb07663db9e319f6a675',
    'docs/images/time-left.png': 'bb028b6310dab86a1cf36137b0c6b67bcbbd846ceb675a7ffcc84181d34090a8',
    'docs/images/weekly-compare.png': 'e5d7ad2f87206f9411e6395717af16ebdbead626c18b8bb7de7b545a3164f731',
    'docs/images/weekly-draft.png': '35d25c78113e45dc026ae9d023bfde97ce12170bb82e80f77bd62cf14bf05d93',
    'docs/images/weekly-view.png': '610b52e5900b214016df39c5049b53f4ac5b4de5c2801ead59e955b61cd870f1',
}


def illustration_issue(text, name):
    # Source and generated pages use inline vector shapes, no embedded photos.
    if re.search(r'<(?:img|image|source|picture)\b|\bsrcset\s*=|\bdata\s*:\s*image/|\bfile\s*:/', text, re.I):
        return 'unreviewed image or file reference'
    if not name.endswith('.md'):
        return None
    # The guides use a small subset of Markdown. Keep destinations literal,
    # repository-relative and restricted to illustrations already reviewed.
    for part in text.split('![')[1:]:
        match = re.match(r'[^\[\]\\\r\n]*\]\(([A-Za-z0-9_./-]+)\)', part)
        if not match:
            return 'unreviewed Markdown image'
        target = match[1]
        if (target.startswith('/') or Path(target).as_posix() != target
                or (Path(name).parent / target).as_posix() not in REVIEWED_IMAGES):
            return 'unreviewed Markdown image'
    return None


class Finding(ValueError):
    """Safe to report even when a file name itself contains a secret."""

    def __init__(self, category, name=''):
        suffix = ' (' + sha256(os.fsencode(name)).hexdigest()[:12] + ')' if name else ''
        super().__init__(category + suffix)


def text_issue(data, name=''):
    if b'\0' in data:
        return 'binary data'
    text = data.decode('utf-8')
    rendered = name.endswith(('.md', '.html', '.svg', '.js', '.mjs', '.css'))
    for _ in range(4):
        if rendered:
            issue = illustration_issue(text, name)
            if issue:
                return issue
        decoded = unquote(unescape(text) if rendered else text)
        if decoded == text:
            break
        text = decoded
    else:
        return 'excessive encoding'
    text = re.sub(r'\\+', '/', text.replace(r'\/', '/'))
    # These are calls to GLib's cancellation API, not credential values.
    if name in ('setup/bluez_select.py', 'test/test_bluez_select.py'):
        text = re.sub(r'\btoken\s*=\s*gio\.Cancellable\.new(?:\(\)|\.return_value)', '', text)
        text = re.sub(r'as token:\s*conn\.close_sync\(', '(', text)
    if name == 'test/packed-weekly.cjs':
        text = text.replace("platform==='darwin'?'/" + "private/tmp':tmp,", '')
    if name == 'homebridge-ui/vendor/LICENSE':
        text = text.replace('Copyright (c) 2020-2023 oznu <dev' + '@oz.nu>', '')
    for label, rule in PATTERNS:
        if rule.search(text):
            return label
    for match in re.finditer(r'\b(?:[\da-f]{2}[:-]){5}[\da-f]{2}\b', text, re.I):
        addr = match[0].replace(':', '').replace('-', '').upper()
        if addr not in SAMPLE_ADDRESSES:
            return 'device address'
    for match in re.finditer(r'\bGL7001A--([a-z0-9]{7})\b', text, re.I):
        if match[1].upper() not in SAMPLE_NAMES:
            return 'device name'
    return None


def rendering_exif(size):
    # WebKit's TIFF has one ExifIFD pointer, sRGB and the exact IHDR dimensions.
    # Compare the entire chunk, including offsets, padding and both end markers.
    return (pack('>2sHIH', b'MM', 42, 8, 1) + pack('>HHIII', 0x8769, 4, 1, 26, 0)
            + pack('>HHHIHH', 3, 0xa001, 3, 1, 1, 0)
            + pack('>HHII', 0xa002, 4, 1, size[0]) + pack('>HHIII', 0xa003, 4, 1, size[1], 0))


PNG = b'\x89PNG\r\n\x1a\n'


def png_issue(data):
    invalid = 'invalid PNG'
    if not data.startswith(PNG):
        return invalid
    start, seen = len(PNG), set()
    while start + 12 <= len(data):
        length, kind = unpack_from('>I4s', data, start)
        end = start + 8 + length
        if end + 4 > len(data) or zlib.crc32(data[start+4:end]) != unpack_from('>I', data, end)[0]:
            return invalid
        if (not seen and kind != b'IHDR') or (kind in seen and kind != b'IDAT'):
            return invalid
        body = data[start+8:end]
        if kind == b'IHDR':
            if length != 13:
                return invalid
            size = unpack_from('>II', body)
        elif kind == b'eXIf':
            if body != rendering_exif(size):
                return 'unapproved PNG EXIF'
        elif kind == b'IEND':
            return None if not length and end+4 == len(data) and b'IDAT' in seen else invalid
        elif kind != b'IDAT' and not (kind == b'sRGB' and length == 1 and body[0] <= 3):
            return 'unapproved PNG metadata'
        seen.add(kind)
        start = end + 4
    return invalid


def check_path(name):
    path = Path(name)
    if (not name or name != path.as_posix() or path.is_absolute() or '..' in path.parts
            or any(not re.fullmatch(r'[a-zA-Z0-9_.-]{1,128}', part) for part in path.parts)
            or any(part.lower() in ('node_modules', 'pilot', 'private', 'storage', 'persist',
                                    'backups', '__pycache__') for part in path.parts)
            or any(part.startswith('.') and part not in ('.github', '.gitignore', '.gitattributes')
                   for part in path.parts)
            or (path.suffix not in TEXT | {'.png'} and path.name not in
                ('.gitignore', '.gitattributes', 'LICENSE'))
            or (path.suffix == '.json' and name not in JSON_FILES)
            or path.name.startswith(('linux-program', 'pack-program', 'packed-program'))
            or text_issue(name.encode())):
        raise Finding('unreviewed source path', name)
    return path


def read_file(root, path, limit=LIMIT):
    # Open components relative to verified descriptors. Reject links, changing
    # files and special files before reading, including in exported trees.
    with ExitStack() as stack:
        folder = None
        for part in (root, *path.parts[:-1]):
            folder = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder)
            stack.callback(os.close, folder)
        info = os.stat(path.name, dir_fd=folder, follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
            raise Finding('unsafe input file', str(path))
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
        stack.callback(os.close, fd)

        def unchanged():
            current = os.fstat(fd)
            return (os.path.samestat(info, current) and info.st_size == current.st_size
                    and info.st_mtime_ns == current.st_mtime_ns and info.st_ctime_ns == current.st_ctime_ns)

        if not unchanged():
            raise Finding('input changed', str(path))
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            data = stream.read(limit + 1)
        if len(data) != info.st_size or not unchanged():
            raise Finding('input changed', str(path))
        return data


def inspect(name, data):
    issue = png_issue(data) if name.endswith('.png') else text_issue(data, name)
    if issue:
        raise Finding(issue, name)
    if name.endswith(('.png', '.svg')) and sha256(data).hexdigest() != REVIEWED_IMAGES.get(name):
        raise Finding('unreviewed illustration', name)


def index_names(data):
    # Git index modes catch links even on platforms that check them out as text.
    for row in data.split(b'\0'):
        if not row:
            continue
        meta, separator, path = row.partition(b'\t')
        if not separator or not re.fullmatch(rb'100(?:644|755) [0-9a-f]{40}(?:[0-9a-f]{24})? 0', meta):
            raise Finding('link, submodule or unresolved index entry')
        yield path.decode('utf-8')


def source_names(root):
    if os.path.lexists(root / '.git'):
        if (root / '.git').is_symlink():
            raise Finding('unsafe checkout metadata')
        # Never query an enclosing repository when checking a no-history export.
        def listing(*flags):
            return subprocess.run(
                ['git', '--no-optional-locks', '-c', 'core.fsmonitor=false',
                 'ls-files', '-z', *flags], cwd=root,
                env={'PATH': os.environ['PATH'], 'GIT_NO_LAZY_FETCH': '1',
                     'GIT_CEILING_DIRECTORIES': str(root.parent), 'GIT_TERMINAL_PROMPT': '0',
                     'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull},
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=20, check=True).stdout

        yield from index_names(listing('--cached', '--stage'))
        others = listing('--others', '--exclude-standard')
        yield from (row.decode('utf-8') for row in others.split(b'\0') if row)
        return

    def fail(error):
        raise error
    for base, dirs, files, fd in os.fwalk(root, follow_symlinks=False, onerror=fail):
        folder = Path(base).relative_to(root)
        for name in dirs[:]:
            key = (folder / name).as_posix()
            if not stat.S_ISDIR(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
                raise Finding('unsafe directory', key)
            if key in LOCAL_INSTALLS:
                dirs.remove(name)
            elif (name.startswith('.') and key != '.github') or name == 'node_modules':
                raise Finding('unreviewed directory', key)
        for name in files:
            yield (folder / name).as_posix()


def check_tree(root=ROOT):
    names = sorted(source_names(root))
    if 'package.json' not in names or len({name.lower() for name in names}) != len(names):
        raise Finding('missing or ambiguous source inventory')
    for name in names:
        path = check_path(name)
        inspect(name, read_file(root, path))
    return len(names)


def standard_files(meta):
    if (meta['name'] != 'homebridge-galcon-garden' or meta['private'] is not True
            or not re.fullmatch(r'\d+\.\d+\.\d+(?:-preview\.\d+)?', meta['version'])
            or not isinstance(meta['files'], list) or not meta['files']):
        raise Finding('unexpected package identity')
    expected = {'package.json'}
    for name in meta['files']:
        p = check_path(name)
        if (name in expected or p.parts[0] in ('test', 'tools', 'demo', '.github')
                or name in ('homebridge-ui/program-child.js', 'homebridge-ui/program.js')):
            raise Finding('unexpected package entry', name)
        expected.add(name)
    return expected


def check_archive(data, root=ROOT):
    return verified_archive(data, root)[0]


def verified_archive(data, root=ROOT):
    # npm emits one gzip stream with no filename/comment, then a simple tar of
    # regular files. Bound decompression and reject extended metadata, extra
    # streams, path aliases, links and unlisted entries. Never extract to disk.
    if len(data) > ARCHIVE_LIMIT or data[:4] != b'\x1f\x8b\x08\x00':
        raise Finding('unexpected gzip header')
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    raw = decoder.decompress(data, ARCHIVE_LIMIT + 1)
    if not decoder.eof or decoder.unused_data or len(raw) > ARCHIVE_LIMIT or len(raw) % 512:
        raise Finding('unexpected gzip contents')
    # Derive the staging name and member list from the same verified bytes.
    manifest = read_file(root, Path('package.json'))
    meta = json.loads(manifest)
    pending = standard_files(meta)
    count = len(pending)
    offset = 0
    while pending:
        header = raw[offset:offset+512]
        item = tarfile.TarInfo.frombuf(header, 'utf-8', 'strict')
        name = item.name[8:]
        if (not item.name.startswith('package/') or name not in pending
                or item.type != tarfile.REGTYPE or item.linkname or item.size > LIMIT or item.size < 0
                or item.uid or item.gid or item.uname or item.gname or item.mode not in (0o600, 0o644)):
            raise Finding('unexpected tar entry')
        offset += 512
        end = offset + item.size
        content = raw[offset:end]
        inspect(name, content)
        expected = manifest if name == 'package.json' else read_file(root, check_path(name))
        if content != expected:
            raise Finding('package differs from source', name)
        offset = (end + 511) // 512 * 512
        if any(raw[end:offset]):
            raise Finding('unexpected tar padding')
        pending.remove(name)
    if len(raw)-offset < 1024 or any(raw[offset:]):
        raise Finding('unexpected tar trailer')
    return count, meta
