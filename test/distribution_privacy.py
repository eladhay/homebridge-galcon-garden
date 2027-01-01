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
    'package.json', 'config.schema.json', 'tools/rain-files.json', 'test/fixtures/preview.4/manifest.json',
    'tools/paired/package.json', 'tools/paired/package-lock.json',
    'tools/browser/package.json', 'tools/browser/package-lock.json',
}
TEXT = {'.md', '.py', '.cjs', '.mjs', '.js', '.css', '.html', '.svg', '.m', '.yml',
        '.yaml', '.sh', '.txt', '.json'}
RAIN_JOURNAL = r'rain-[0-9a-f]{64}'
RULES = {
    # Recognize detached or pasted receipt records even after a file is renamed.
    'schedule receipt': r'"attempt"\s*:\s*"[0-9a-f]{48}"|"binding"\s*:\s*"[0-9a-f]{64}"',
    # A copied journal can expose a private directory name or a list of
    # planned starts. The binary owner marker is covered by the NUL check.
    'rain journal': r'\b' + RAIN_JOURNAL + r'\b'
                    r'|\[[12],[0-9]+,[0-9]+,\[(?:[0-9]+(?:,[0-9]+)*)?\]\]\r?\n[0-9a-f]{64}\b',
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
    'docs/images/receipt-pending.png': 'b9fa328b990fc66310cc346f1ad5ffa647d6820e7acd3586c7be166ddc583f12',
    'docs/images/receipt-earlier.png': '552b7f20c8533c543d09fc66aef1684fb0dda9ad8151a32d8895873e408ef5ff',
    'docs/images/receipt-requested.png': '13f16a7ed6e723b4795ca2c4ec016358b34236a2e86b0a737e3766c38a8e629f',
    'docs/images/receipt-unconfirmed.png': '643fc1c313f8112b8b71017742e13f92d0ce2e659733ed2af50f413813eadaf8',
    'docs/images/schedule-allow.png': '699c027b5b9177371dab54d7461afecbe059ea90f027e7e8b424f73dd8c95cee',
    'docs/images/schedule-keep.png': 'af815a283c83f74e0cd3bdc29080ef91cadb07dbd3182efebd42a96ddea78bbe',
    'docs/images/schedule-off.png': '9be633fff3e086207ac5d2c2f5e8ddcef4c528f5c61772c9622c005f1adfa9b7',
    'docs/images/first-plan-match.png': '2da895cccddbf9222f78efbc0dbcb8e4984036de1e1623d8f68fa1aaebdbc9dd',
    'docs/images/first-plan-short.png': '734aae38755ee8e8306de77eb58c931668959bf22c6bb8ac5481da5d043b7151',
    'docs/images/first-plan-first.png': '0168716e88468e32e5afa140eac97b220e6dbf504330e5f525bb26fbac871e3f',
    'docs/images/history-setup.png': 'e246481b07d9e0e24c4afc9f468e8d9dcf6885bd57664c2074806b64857582ae',
    'docs/images/return-weekly.png': '06a1e1925a3440768424c5a29b8a826caac3f48b21b42fc6cffc090786cb854b',
    'docs/images/return-cyclic.png': '94f846e128172c4df5b22ad892b9d6d97713f885d2d705e44980b4e947a4a955',
    'docs/images/permission-summary.png': '883465b0ebd89cae474c4a3db8463f62191277d5936b45865fd82f3bb4510081',
    'docs/images/saved-weather-review.png': 'c7a1a540f1527d6196a6d058dd78d15501e0b327a174e2acf2a0a9e48e080a08',
    'docs/images/saved-weather-match.png': 'be6810045df21aaa41400f805dc1717a156f8a4598b0fd470067d6ae1d51d97b',
    'docs/images/saved-weather-result.png': 'a6c496e1319114314ab80b5d359e4ef9cc91324e3e0103627a0e015b64f3eac3',
    'docs/images/saved-weather-decision.png': 'df7a17df2a48c1c46d7a76c18681a11ac042726f59f02de02c894b66e35bc9c2',
    'docs/images/history-linked.png': '451843b75d631998bb4627e96bac87c23a4be68074578d3719a161261321d6d5',
    'docs/images/history-pending.png': '49fcffb650070b391fb3a2ba16777d1a2e6511d5cb1ba1c0109b98e528d89eaa',
    'demo/scene.svg': '755b93750aa540ee616f2d5660e902053151a6ed0db3db246bec0ca49367a651',
    'docs/images/cyclic-draft.png': '6baddd2fbcf315346c04e4072ce79c000ed279336ec87a1d51458ed863f626d1',
    'docs/images/child-switch.png': 'bdef36c8dde4353e4364ed36ae42781c24b8ef05a3d0729546f1529d19861104',
    'docs/images/timer-response.png': '57c39d1f2d51e4a5eb1efb8736ecf7dd863c69dc543018b4f7f22b26c45793af',
    'docs/images/rain-status.png': '69689e96a0baf8211f873272afc4e586364bd0e2b800fb07663db9e319f6a675',
    'docs/images/cyclic-tomorrow.png': '654b082928ef102bad8a20ebec94b7f4fd098e758468aac6a77e35cfac2d5af5',
    'docs/images/cyclic-delay-today.png': 'b02bf91e99c130b92b56d9c8731a14fdf43a3447673743d0cb4c8634e2a36df9',
    'docs/images/cyclic-delay-tomorrow.png': '571666eea837d6803bb7d4009ba822bf46e06df156d4e45680833f4a654eb855',
    'docs/images/cyclic-return.png': 'dd0b5baaa198bdecdfdb73a080211080d7cadb0babcdcbb6fe7a0d493a0f6663',
    'docs/images/cycle-pending.png': 'dd5aaf92586c5fad7f0a60329befbc41bdffe214da4cb0303272ddfaacf37fa6',
    'docs/images/weekly-restored.png': 'e6750adca0c80cd7e3a42c911fac2ab16a070e6adc7dc1d301387e8c0e68208d',
    'docs/images/link-timer.png': '5acde59f4f3f7521c77e4f71dba917a683c1004f8461ef20057d6c9dd88a80f8',
    'docs/images/manual-control.png': '9dd7cbd49b0c8fbd50dc3c9e1ca25ee7ed18ffdf737390d34f4a4172ed00c268',
    'docs/images/pause-coverage.png': 'f083f4e968dcd8b1fb70502b6f0d6cb646a465016440faa1b7528989142012d5',
    'docs/images/pause-until.png': 'e7c3ba6fd42cae642068b047e8181ac5b361562e47729a95838c0a009dfd1f54',
    'docs/images/program-rain.png': 'ce3527912bd9e21e9fd1b76c00df082cd1ee1387509e03451d19db9eb1a69af1',
    'docs/images/rain-hours.png': 'e629c9ced0fb4be7063446dec4ebbf2ca75d696695dc6aff67129e4b2392d253',
    'docs/images/stored-program.png': 'dcc0d2cd3f91c10c6548f89db24ebc40473bef587755f32df54f639d9dfabf9f',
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
            # Only reviewed offline studies belong in this source namespace.
            # Shipping none of these in npm does not protect a source checkout.
            or (name.casefold().startswith('diagnostics/rain-') and name not in {
                'diagnostics/rain-window.cjs', 'diagnostics/rain-history.cjs',
                'diagnostics/rain-review.cjs'})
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


# Exact modules staged for the installed scheduling editor. An npm flag
# cannot add another operator, CLI, helper or bytecode file to this list.
# Review these hashes whenever the implementation changes.
# The shared reader also checks saved schedule permission before each write.
# It is shipped with both profiles, separately from the editor-only modules.
SHARED_READER = 'homebridge-ui/weekly.js'
SHARED_READER_SHA256 = '26f4ee9c94eda2683b1a7c9d402b694058c48adc856fd71d78f153aee9a53ebe'
SCHEDULER_MODULES = {
    'homebridge-ui/program-child.js': 'e05afc37719d48596b61cda8da2ffdf95f834ed70b2a3989c838e67bad203166',
    'homebridge-ui/program.js': 'a735eb286a0b584e48fca8f27f4b18b63052854899fdb22e876c4a673f08046d',
    'schedule/program_change.py': '07996c819a813d1834b472529191e4b3967f5391c0730ac74a2d8e8f4a4d24af',
    'schedule/program_dashboard.py': 'fc297a5b6b547b159e5ab1a4262bdaecb98ab7413d401bfab38f51da54d6bb82',
    'schedule/program_editor.py': 'f3a67e4db551d39677e01cf5c99df2a0f0824724de3d49795805bea034e4ae7d',
    'schedule/program_enrollment.py': 'f1628d4a6802d98df91eaae6ec96a587f3f0ba5b374054a9c15e4f1371418a6b',
    'schedule/program_host.py': '37fdcad5834933a96d680584e5f1636e78efa1c53ff18ebdd474522c3cbe65e1',
    'schedule/program_socket.py': '4c553e3499022fcefe16e26cb0cd6c92e1a884a2abff94614fbdfac9c93b90d6',
    'schedule/weekly_change.py': 'e9472631a6bb223aa0e3270e93710e7df97ac400b68e3a565079e6acf094f278',
    'schedule/weekly_editor.py': 'ab5d6d56c6cdbbf3cea97394be88b2587dad9f6c25176f8850f1eda274fb6f87',
    'schedule/weekly_journal.py': '6489b1ae4c4ffcbeb501640d86326ea91c066f9f28067aefbcdf33d90a88d851',
}


# The dashboard loads local setup only. The terminal command below is separate.
RAIN_SETUP = {
    'homebridge-ui/rain/compare.cjs': '13966a5308ec948517dbdbe26f3232c60e5484b9f6b733b55bb8a6ce01d4f826',
    'homebridge-ui/rain/advice.cjs': 'cd663cba0bf0780740835508c563de08514501ed5adfe45b0dca01813be5fa7b',
    'homebridge-ui/rain/catalog.cjs': 'ed547a970e2d459d72a7271f33e8487dd8b7a8c466b44b0525f3cbdc4bf80685',
    'homebridge-ui/rain/config.cjs': 'c9251bbad71e434d0183ffb108c814eefb91ed73f5e971079bd388a9bdfc3e4b',
    'homebridge-ui/rain/draft.js': '0b5032665fcf4914fefe84cba945735ec898a1f5c91447e3c5c1eefbe0a7de25',
    'homebridge-ui/rain/planner.js': 'e5814990a9dc4a288ca2c4b372206dfd83401541d9202e0740098f90edd3f789',
    'homebridge-ui/rain/profile.cjs': 'a1ca1d5f5c0ea32c0462c75836216e63097371d66aace81ae71bdfcbd47e076b',
    'homebridge-ui/rain/rain.js': '1b2c79f8e7d2674d1eda7f1e4f5fd58c68ebe0c57ffa6af1be3f51ae4e38a07d',
    'homebridge-ui/rain/record.cjs': 'c9b045248e17242b9f3be619e2c3d7538cb2f02c5722825f57ce02b440040624',
    'homebridge-ui/rain/session.cjs': '1e211561d1d328224d6ecd3470206f0dc239f39cf38e9fe0cfe546c29711d0bc',
    'homebridge-ui/rain/snapshot.cjs': '67a5dca1e4ee1ff347b0eacdd98ed8b11b20fa042502861a085c3c8c71dbc822',
}


# The explicit, read-only terminal command is the only exception under tools/.
RAIN_TERMINAL = {
    'tools/check-saved-rain.cjs': '0ecb0790f9b30925260c98807e3477681276b434a7fbb723b6fd4ab4a416342a',
    'tools/forecast-client.js': 'f1685806fea18ac082849277db71c2ab15eac9575562ba8fb19f679c7eae44c5',
    'tools/rain-files.json': '7f4e0fecc83ba1c66535d00a0cb77b088525a886aa9f596295a7b90b86efd5b4',
    'tools/rain-reader.cjs': 'edb471550e0cf5acff8b1297c6c6f93d71f0675f81b0c0fcaace72a750205f3e',
    'tools/saved-rain.cjs': '17bce2d174ece9bf4276cade1a3a7c535ca660272f8227f45a5a83af5ceac94b',
}


def rain_path(name):
    return name.casefold().startswith('homebridge-ui/rain/')


def schedule_path(name):
    path = name.casefold()
    return path.startswith(('schedule/', 'homebridge-ui/program'))


def inspect(name, data):
    if name.casefold() in RAIN_TERMINAL and sha256(data).hexdigest() != RAIN_TERMINAL.get(name):
        raise Finding('unknown terminal forecast code', name)
    if name.casefold() == SHARED_READER and (
            name != SHARED_READER or sha256(data).hexdigest() != SHARED_READER_SHA256):
        raise Finding('unreviewed shared reader', name)
    if rain_path(name) and sha256(data).hexdigest() != RAIN_SETUP.get(name):
        raise Finding('unknown rain setup code', name)
    if schedule_path(name) and sha256(data).hexdigest() != SCHEDULER_MODULES.get(name):
        raise Finding('unknown scheduler code', name)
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
            elif ((name.startswith('.') and key != '.github') or name == 'node_modules'
                  or re.fullmatch(RAIN_JOURNAL, name, re.I)):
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
    marker = 'galconScheduleEditor'
    integrated = marker in meta
    if ('galconProgramPilot' in meta or
            integrated and (type(meta[marker]) is not int or meta[marker] != 1)):
        raise Finding('unexpected scheduler identity')
    expected = {'package.json'}
    for name in meta['files']:
        p = check_path(name)
        if (name in expected or p.parts[0].casefold() in ('test', 'demo', '.github')
                or (p.parts[0].casefold() == 'tools' and name not in RAIN_TERMINAL)
                or name.casefold().startswith('diagnostics/rain-')
                or (rain_path(name) and name not in RAIN_SETUP)
                or (schedule_path(name) and name not in SCHEDULER_MODULES)):
            raise Finding('unexpected package entry', name)
        expected.add(name)
    if integrated and SHARED_READER not in expected:
        raise Finding('missing schedule permission check')
    if expected.intersection(SCHEDULER_MODULES) != (set(SCHEDULER_MODULES) if integrated else set()):
        raise Finding('unexpected scheduler modules')
    if expected.intersection(RAIN_SETUP) != (set(RAIN_SETUP) if integrated else set()):
        raise Finding('unexpected rain setup modules')
    if expected.intersection(RAIN_TERMINAL) != (set(RAIN_TERMINAL) if integrated else set()):
        raise Finding('unexpected terminal forecast modules')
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
