"""Offline checks for every source path and the actual standard package."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import runpy
import sys
import subprocess
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zlib
from struct import pack

sys.path.insert(0, str(Path(__file__).absolute().parent))
import distribution_privacy as audit


def secret():
    return b'Authorization: Bearer ' + b'b'*24


def package(entries):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w') as tar:
        for name, data in entries:
            info = tarfile.TarInfo('package/' + name)
            if data is None:
                info.type = tarfile.SYMTYPE
                info.linkname = 'README.md'
                data = b''
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return gzip.compress(buf.getvalue(), mtime=0)


class DistributionPrivacy(unittest.TestCase):
    def test_linux_upgrade_package(self):
        # The selected version changes with the build. The verified old
        # package must remain distinct so the exercise really is an upgrade.
        select = runpy.run_path(str(audit.ROOT / 'test/linux-linked.py'))['candidate']
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            stage = root / 'stage'
            stage.mkdir()
            name = 'homebridge-galcon-garden'
            (root / 'README.md').write_bytes(b'Example')

            def fixture(version, private=True):
                contents = json.dumps(dict(name=name, version=version, private=private,
                                           files=['README.md'])).encode()
                (root / 'package.json').write_bytes(contents)
                archive = stage / f'{name}-{version}.tgz'
                archive.write_bytes(package([('package.json', contents), ('README.md', b'Example')]))
                return archive

            for version in ('1.2.3-preview.17', '1.2.3'):
                archive = fixture(version)
                chosen, data, files = select(stage, root)
                self.assertEqual(chosen, version)
                self.assertEqual(data, archive.read_bytes())
                self.assertEqual(files, {k: hashlib.sha256((root / k).read_bytes()).hexdigest()
                                         for k in ('package.json', 'README.md')})
                archive.unlink()

            old = fixture('0.3.0-preview.4')
            with self.assertRaises(ValueError):
                select(stage, root)
            current = fixture('1.2.3')
            with self.assertRaises(ValueError):
                select(stage, root)
            old.unlink()
            current.rename(old)
            with self.assertRaises(ValueError):
                select(stage, root)
            old.rename(current)
            (root / 'README.md').write_bytes(b'New content')
            with self.assertRaises(audit.Finding):
                select(stage, root)
            (root / 'README.md').write_bytes(b'Example')
            fixture('1.2.3', private=False)
            with self.assertRaises(audit.Finding):
                select(stage, root)
            current.unlink()
            with self.assertRaises(ValueError):
                select(stage, root)

    def test_source_tree(self):
        count = audit.check_tree()
        print(f'Checked {count} source files.')

    def test_scheduler_boundary(self):
        meta = json.loads((audit.ROOT / 'package.json').read_bytes())
        paths = set(audit.SCHEDULER_MODULES)
        self.assertEqual(len(paths), 11)
        self.assertTrue(paths <= audit.standard_files(meta))
        legacy = dict(meta, files=sorted(set(meta['files']) - paths - set(audit.RAIN_SETUP) - set(audit.RAIN_TERMINAL)))
        legacy.pop('galconScheduleEditor')
        self.assertFalse(paths & audit.standard_files(legacy))
        reader = 'homebridge-ui/weekly.js'
        self.assertIn(reader, audit.standard_files(legacy))
        original = (audit.ROOT / reader).read_bytes()
        audit.inspect(reader, original)
        with self.assertRaises(audit.Finding):
            audit.inspect(reader, original + b' ')
        with self.assertRaises(audit.Finding):
            audit.inspect(reader.upper(), original)
        with self.assertRaises(audit.Finding):
            audit.standard_files(dict(meta, files=[p for p in meta['files'] if p != reader]))
        for path in paths:
            with self.assertRaises(audit.Finding):
                audit.inspect(path, (audit.ROOT / path).read_bytes() + b' ')
            for changed in (dict(meta, files=[p for p in meta['files'] if p != path]),
                            dict(legacy, files=legacy['files'] + [path])):
                with self.assertRaises(audit.Finding):
                    audit.standard_files(changed)
        for changed in (dict(meta, galconProgramPilot=1), dict(meta, private=False),
                        dict(meta, galconScheduleEditor=True), dict(meta, galconScheduleEditor=1.0),
                        dict(meta, galconScheduleEditor=None), dict(meta, galconScheduleEditor=2),
                        dict(meta, files=meta['files'] + ['schedule/more.py'])):
            with self.assertRaises(audit.Finding):
                audit.standard_files(changed)

    def test_source_only_rain_studies(self):
        for label in ('window', 'history', 'review'):
            path = 'diagnostics/rain-' + label + '.cjs'
            self.assertEqual(audit.check_path(path).as_posix(), path)
        for path in ('diagnostics/rain-host.cjs', 'diagnostics/rain-owner.cjs', 'diagnostics/rain-other.js',
                     'Diagnostics/RAIN-profile.cjs', 'diagnostics/rain-folder/test.cjs',
                     'diagnostics/rain-review.cjs/extra.js'):
            with self.assertRaises(audit.Finding):
                audit.check_path(path)

    def test_local_history_boundary(self):
        meta = json.loads((audit.ROOT / 'package.json').read_bytes())
        files = meta['files']
        paths = set(audit.RAIN_SETUP)
        self.assertEqual(len(paths), 11)
        self.assertTrue({'homebridge-ui/rain/advice.cjs', 'homebridge-ui/rain/compare.cjs'} <= paths)
        self.assertTrue(paths <= audit.standard_files(meta))
        for path in paths:
            with self.assertRaises(audit.Finding):
                audit.inspect(path, (audit.ROOT / path).read_bytes() + b' ')
            with self.assertRaises(audit.Finding):
                audit.standard_files(dict(meta, files=[p for p in files if p != path]))
        for path in ('diagnostics/rain-window.cjs', 'diagnostics/rain-host.cjs',
                     'diagnostics/rain-history.cjs', 'diagnostics/rain-review.cjs',
                     'homebridge-ui/rain/extra.cjs', 'homebridge-ui/Rain/forecast.js',
                     'tools/rain-advice.cjs'):
            with self.assertRaises(audit.Finding):
                audit.standard_files(dict(meta, files=files + [path]))
        legacy = dict(meta, files=sorted(set(files) - set(audit.SCHEDULER_MODULES)))
        legacy.pop('galconScheduleEditor')
        with self.assertRaises(audit.Finding):
            audit.standard_files(legacy)

    def test_one_shot_terminal_boundary(self):
        meta = json.loads((audit.ROOT / 'package.json').read_bytes())
        paths = set(audit.RAIN_TERMINAL)
        self.assertEqual(paths, {'tools/check-saved-rain.cjs', 'tools/saved-rain.cjs',
                                 'tools/rain-reader.cjs', 'tools/forecast-client.js',
                                 'tools/rain-files.json'})
        self.assertEqual(paths, {p for p in audit.standard_files(meta) if p.startswith('tools/')})
        for path in paths:
            audit.inspect(path, (audit.ROOT / path).read_bytes())
            with self.assertRaises(audit.Finding):
                audit.inspect(path, (audit.ROOT / path).read_bytes() + b' ')
            with self.assertRaises(audit.Finding):
                audit.standard_files(dict(meta, files=[p for p in meta['files'] if p != path]))
        for path in ('tools/build-rain-files.cjs', 'tools/rain-advice.cjs', 'tools/other.cjs',
                     'Tools/other.cjs', 'tools/paired/check.cjs'):
            with self.assertRaises(audit.Finding):
                audit.standard_files(dict(meta, files=meta['files'] + [path]))

    def test_checkout_modes(self):
        row = b'100644 ' + b'0'*40 + b' 0\t'
        self.assertEqual(list(audit.index_names(row + b'new/file.py\0')), ['new/file.py'])
        for mode in (b'120000', b'160000', b'100600'):
            with self.assertRaises(audit.Finding):
                list(audit.index_names(mode + row[6:] + b'x.md\0'))
        for name in ('../file.md', './file.md', '/file.md', '.env', 'config.json',
                     'logs/test.' + 'pcap', 'new/token.key', 'test/new.raw', 'new/name\n.txt',
                     'tools/paired/node_modules/new.js', 'hidden/node_modules/new.js',
                     'private/photo.png', 'pilot/' + 'test.py', 'tools/' + 'pack-program.cjs'):
            with self.assertRaises(audit.Finding):
                audit.check_path(name)

    def test_tracked_and_new_paths(self):
        # No repository setup or Git writes. Model the two NUL-delimited lists.
        def git(args, **kwargs):
            self.assertIn('ls-files', args)
            if '--stage' in args:
                self.assertIn('--cached', args)
                self.assertNotIn('--exclude-standard', args)
                result = b'100644 ' + b'0'*40 + b' 0\ttools/paired/node_modules/new.js\0'
            else:
                self.assertIn('--others', args)
                self.assertIn('--exclude-standard', args)
                result = b'untracked.md\0'
            return subprocess.CompletedProcess(args, 0, stdout=result)

        with patch.object(os.path, 'lexists', return_value=True), patch.object(subprocess, 'run', git):
            names = list(audit.source_names(audit.ROOT))
        self.assertEqual(names, ['tools/paired/node_modules/new.js', 'untracked.md'])
        with self.assertRaises(audit.Finding):
            audit.check_path(names[0])

    def test_private_downloads_and_pairing_files(self):
        names = ('Garden-weekly-comparison.json', 'Garden-weekly-comparison (1).json',
                 'Garden-cyclic-comparison.json', 'Garden-cyclic-comparison 2.json',
                 'controller.json', 'AccessoryInfo.020102030405.json')
        names += ('.galcon-program/receipt/history', '.galcon-program/one.sock',
                  '.galcon-program/saved-plan')
        names += ('history', 'checksums', 'settling', 'one.sock', 'receipt/history',
                  'receipt/checksums', 'receipt/settling', 'weekly', 'weekly-14', 'weekly-05',
                  'weekly-sun-mon-tue', 'weekly-sun-wed-thu', 'weekly-mon-wed-fri',
                  'weekly-mon-sat', 'today-3', 'tomorrow-3', 'tomorrow-4', 'tomorrow-6',
                  'weekly-1', 'today-3-short', 'tomorrow-3-short')
        journal = 'rain-' + '01af' * 16
        names += ('rain-owner', 'head', 'pending', '.galcon-rain/rain-owner',
                  '.galcon-rain/notes.md', '.galcon-rain/' + journal + '/head',
                  '.galcon-rain/' + journal + '/pending', journal + '/head',
                  journal + '/pending', journal + '/copy.txt')
        protected = [prefix + name for prefix in ('', 'downloads/') for name in names]
        controls = ['package.json', 'config.schema.json', 'tools/paired/package.json']
        controls += ['docs/history/details.md', 'docs/weekly/guide.md', 'docs/weekly-1/guide.md',
                     'docs/checksums/index.md', 'docs/weekly-1.md', 'test/weekly-plan.test.cjs']
        controls += ['test/rain-owner.cjs', 'diagnostics/rain-history.cjs', 'test/rain-history.test.cjs',
                     'docs/rain-owner.md', 'docs/head/title.md', 'docs/pending/index.md',
                     journal[:-1] + '/example.txt', journal[:-1] + 'z/example.txt']
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()

            def git(*args):
                subprocess.run(['git', *args], cwd=root, check=True, timeout=10,
                               env={'PATH': os.environ['PATH'], 'HOME': str(root),
                                    'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull},
                               stdin=subprocess.DEVNULL, capture_output=True)

            git('init', '--quiet', '--template=')
            (root / '.gitignore').write_bytes(audit.read_file(audit.ROOT, Path('.gitignore')))
            for name in protected + controls:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b'{}')
            self.assertCountEqual(audit.source_names(root), ['.gitignore'] + controls)
            self.assertEqual(audit.check_tree(root), 1 + len(controls))

            # Git can still track ignored files. The privacy check must catch each one.
            git('add', '--force', '--', *protected)
            self.assertCountEqual(audit.source_names(root), ['.gitignore'] + controls + protected)
            for name in protected:
                with self.assertRaises(audit.Finding):
                    audit.check_path(name)
            with self.assertRaises(audit.Finding):
                audit.check_tree(root)

    def test_schedule_receipt_copies(self):
        meta = dict(name='homebridge-galcon-garden', version='1.0.0', private=True,
                    files=['README.md'])
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            manifest = json.dumps(meta).encode()
            (root / 'package.json').write_bytes(manifest)
            row = dict(attempt='a' * 48, binding='b' * 64, before=8, after=9, created=1)
            packed = json.dumps(row, sort_keys=True, separators=(',', ':')).encode()
            for data in (b'weekly-1\n' + packed + b'\noriginal\n', packed,
                         json.dumps({'binding': row['binding']}, indent=2).encode(),
                         json.dumps({'attempt': row['attempt']}).replace('"', '&quot;').encode()):
                (root / 'README.md').write_bytes(data)
                self.assertEqual(audit.text_issue(data, 'README.md'), 'schedule receipt')
                with self.assertRaises(audit.Finding):
                    audit.check_tree(root)
                with self.assertRaises(audit.Finding):
                    audit.check_archive(package([('package.json', manifest), ('README.md', data)]), root)
            example = b'Preserve the receipt history. Example: {"attempt":"pending","binding":null}.'
            (root / 'README.md').write_bytes(example)
            self.assertEqual(audit.check_tree(root), 2)
            self.assertEqual(audit.check_archive(
                package([('package.json', manifest), ('README.md', example)]), root), 2)

    def test_rain_profile_copies_and_exported_history(self):
        journal = 'rain-' + 'da01' * 16
        meta = dict(name='homebridge-galcon-garden', version='1.0.0', private=True,
                    files=['README.md'])
        for name in ('.galcon-rain/rain-owner', 'downloads/rain-owner',
                     journal + '/head', 'copy/' + journal + '/pending',
                     'copy/' + journal + '/notes.md'):
            with self.assertRaises(audit.Finding):
                audit.standard_files(dict(meta, files=[name]))
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            manifest = json.dumps(meta).encode()
            (root / 'package.json').write_bytes(manifest)
            (root / journal).mkdir()
            with self.assertRaises(audit.Finding):
                audit.check_tree(root)
            (root / journal).rmdir()
            # Detached records can lose their original names. Test both journal
            # formats, including the initial empty record and a copied path.
            tag = b'a' * 64
            for data in (b'GGR1\0' + bytes(range(32)),
                         b'[1,0,0,[]]\n' + tag + b'\n',
                         b'[1,0,21600000,[60000]]\n' + tag + b'\n',
                         b'[2,0,180000,[60000,120000]]\r\n' + tag + b'\r\n',
                         ('copy/' + journal + '/head').encode()):
                (root / 'README.md').write_bytes(data)
                with self.assertRaises(audit.Finding):
                    audit.check_tree(root)
                with self.assertRaises(audit.Finding):
                    audit.check_archive(package([('package.json', manifest), ('README.md', data)]), root)
            example = b'Use rain-owner and rain-history.cjs. GGR1\\0\n[1,0,0,[]]\nExample only.'
            (root / 'README.md').write_bytes(example)
            self.assertEqual(audit.check_tree(root), 2)
            self.assertEqual(audit.check_archive(
                package([('package.json', manifest), ('README.md', example)]), root), 2)

    def test_new_export_paths_and_links(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / 'package.json').write_text('{}')
            new = root / 'new' / 'another' / 'file.md'
            new.parent.mkdir(parents=True)
            new.write_text('Test')
            dep = root / 'tools' / 'browser' / 'node_modules'
            dep.mkdir(parents=True)
            (dep / 'ignored.js').write_bytes(secret())
            self.assertEqual(audit.check_tree(root), 2)
            new.write_bytes(secret())
            with self.assertRaises(audit.Finding) as result:
                audit.check_tree(root)
            self.assertNotIn('file.md', str(result.exception))
            self.assertNotIn(str(root), str(result.exception))
            new.unlink()
            new.symlink_to(root / 'package.json')
            with self.assertRaises(audit.Finding):
                audit.check_tree(root)
            new.unlink()
            os.link(root / 'package.json', new)
            with self.assertRaises(audit.Finding):
                audit.check_tree(root)
            new.unlink()
            new.symlink_to(dep, target_is_directory=True)
            with self.assertRaises(audit.Finding):
                audit.check_tree(root)

    def test_actual_archive_data(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            data = json.dumps(dict(name='homebridge-galcon-garden', version='1.0.0',
                                   private=True, files=['README.md'])).encode()
            entries = [('package.json', data), ('README.md', b'Example')]
            for name, content in entries:
                (root / name).write_bytes(content)
            good = package(entries)
            self.assertEqual(audit.check_archive(good, root), 2)
            for bad in (good+good, good+b'x', good[:-1], good[:3]+b'\x08'+good[4:],
                        package(entries[:1]), package(entries+entries),
                        package(entries+[('extra.md', secret())]),
                        package(entries[:1]+[('../README.md', b'Example')]),
                        package(entries[:1]+[('README.md', None)]),
                        package(entries[:1]+[('README.md', b'Changed')])):
                with self.assertRaises((audit.Finding, tarfile.TarError, zlib.error)):
                    audit.check_archive(bad, root)
            # Even an exact copy of a newly introduced unsafe source must fail.
            (root / 'README.md').write_bytes(secret())
            with self.assertRaisesRegex(audit.Finding, 'credential'):
                audit.check_archive(package(entries[:1]+[('README.md', secret())]), root)

    def test_examples_and_credentials(self):
        self.assertIsNone(audit.text_issue(b'https://example.org/users/guide pin: null 86400000'))
        for sample in (b'/' + b'home/example/file', b'C:\\' + b'Users\\example\\file',
                       b'file:///' + b'Users/example', b'/' + b'var/lib/example/config.json',
                       b'persist' + b'/accessory.json', b'timer.' + b'service',
                       b'X-HM%3A%2F%2F' + b'A'*13, b'X-HM://' + b'B'*13,
                       b'"pin": ' + b'"12345678"', b'123-' + b'45-678',
                       b'"password":"' + b'a'*12 + b'"', secret(),
                       b'https://user:' + b'example@' + b'example.org',
                       b'-----BEGIN ' + b'PRIVATE KEY-----', b'192.' + b'168.17.3',
                       b'example' + b'@example.org', b'GL7001A--' + b'TEST000',
                       b':'.join([b'ED']*6), b'zero\0bytes',
                       b'Our' + b' daily program at ' + b'08:' + b'25'):
            self.assertIsNotNone(audit.text_issue(sample))

    def test_project_routes(self):
        slug = 'eladhay/' + 'homebridge-galcon-garden'
        url = 'https://github.com/' + slug
        for path in ('', '.git', '#readme', '/issues', '/security/policy', '/security/advisories/new'):
            self.assertIsNone(audit.text_issue((url + path).encode()))
        fake = 'c' * 40
        for path in ('-source/issues', '/commit/' + fake, '/tree/' + fake, '/blob/' + fake + '/file',
                     '/compare/a...b', '/actions/runs/123', '/archive/' + fake + '.zip', '%2Fcommit%2F' + fake):
            self.assertEqual(audit.text_issue((url + path).encode()), 'historical repository link')
        for path in ('api.github.com/repos/' + slug + '/git/commits/' + fake,
                     'api.github.com/repos/' + slug + '/contents/docs/index.md?ref=' + fake,
                     'api.github.com/repos/' + slug + '/contents?ref=' + fake,
                     'codeload.github.com/' + slug + '/zip/' + fake,
                     'codeload.github.com/' + slug + '/tar.gz/' + fake,
                     'raw.githubusercontent.com/' + slug + '/' + fake + '/file'):
            self.assertEqual(audit.text_issue(path.encode()), 'historical repository link')
        meta = json.loads(audit.read_file(audit.ROOT, Path('package.json')))
        self.assertEqual(meta['repository']['url'], 'git+' + url + '.git')
        self.assertEqual(meta['homepage'], url + '#readme')
        self.assertEqual(meta['bugs']['url'], url + '/issues')

    def test_workflow(self):
        text = audit.read_file(audit.ROOT, Path('.github/workflows/verify.yml')).decode()
        actions = re.findall(r'(?m)^\s*-?\s*uses:\s*(\S+)', text)
        self.assertEqual([action.split('@')[0] for action in actions],
                         ['actions/checkout', 'actions/setup-node'])
        for action in actions:
            self.assertRegex(action, r'@[0-9a-f]{40}$')
        for expected in ('contents: read', 'persist-credentials: false', 'fetch-depth: 1',
                         'package-manager-cache: false', 'runs-on: ubuntu-24.04',
                         '.github/quiet-ci.sh {0}', 'test/test_distribution_privacy.py',
                         'test/linux-linked.py --container', 'test/bluez-bus.py', 'test/upgrade.cjs --paired'):
            self.assertIn(expected, text)
        for forbidden in ('pull_request_target', 'self-hosted', 'secrets.', 'write-all',
                          'linux-program', 'linux-worker', 'tools/browser/weekly.cjs'):
            self.assertNotIn(forbidden, text)
        for line in text.splitlines():
            if re.search(r'\bnpm (?:install|ci|pack)\b', line):
                self.assertIn('--ignore-scripts', line)

    def test_ci_output_and_exit_status(self):
        # Stand in for the runner's generated script with synthetic output.
        with TemporaryDirectory() as tmp:
            script = Path(tmp) / 'step.sh'
            env = {'RUNNER_TEMP': tmp, 'PATH': os.environ['PATH'], 'GITHUB_ENV': 'example'}
            for command, expected in (
                ('echo private-output; echo ::warning::sample >&2; exit 27', 27),
                ('false | cat; echo unexpected', 1),
                ('test "$HOMEBRIDGE_ROOT" = "$RUNNER_TEMP/host/node_modules/homebridge"; '
                 'test -z "${GITHUB_ENV:-}"', 0),
            ):
                script.write_text(command)
                result = subprocess.run(
                    ['bash', '--noprofile', '--norc', '.github/quiet-ci.sh', str(script)],
                    cwd=audit.ROOT, env=env, stdin=subprocess.DEVNULL,
                    timeout=5, capture_output=True)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (expected, b'', b''))

    def test_reviewed_illustrations(self):
        names = {n for n in audit.source_names(audit.ROOT) if n.endswith(('.png', '.svg'))}
        self.assertEqual(names, set(audit.REVIEWED_IMAGES))
        for name in names:
            image = audit.read_file(audit.ROOT, Path(name))
            audit.inspect(name, image)
            with self.assertRaisesRegex(audit.Finding, 'unreviewed illustration'):
                audit.inspect('other/' + name, image)
        with self.assertRaisesRegex(audit.Finding, 'unreviewed illustration'):
            audit.inspect('demo/scene.svg', b'<svg/>')

    def test_replaced_illustration_in_source_and_package(self):
        # Same size, different pixels. Even a matching archive and clean PNG
        # metadata cannot replace the prior visual review.
        def chunk(kind, body):
            return pack('>I', len(body)) + kind + body + pack('>I', zlib.crc32(kind + body))

        image = 'docs/images/manual-control.png'
        original = audit.read_file(audit.ROOT, Path(image))
        audit.inspect(image, original)
        size = original[16:24]
        width, height = int.from_bytes(size[:4], 'big'), int.from_bytes(size[4:], 'big')
        self.assertLessEqual((width + 1) * height, audit.LIMIT)
        replacement = (audit.PNG + chunk(b'IHDR', size + bytes([8, 0, 0, 0, 0]))
                       + chunk(b'IDAT', zlib.compress(bytes((width + 1) * height))) + chunk(b'IEND', b''))
        self.assertIsNone(audit.png_issue(replacement))
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            data = json.dumps(dict(name='homebridge-galcon-garden', version='1.0.0',
                                   private=True, files=[image])).encode()
            (root / 'package.json').write_bytes(data)
            (root / image).parent.mkdir(parents=True)
            (root / image).write_bytes(replacement)
            entries = [('package.json', data), (image, replacement)]
            with self.assertRaisesRegex(audit.Finding, 'unreviewed illustration'):
                audit.check_tree(root)
            with self.assertRaisesRegex(audit.Finding, 'unreviewed illustration'):
                audit.check_archive(package(entries), root)

    def test_illustration_links(self):
        ref = b'![Sample](images/manual-control.png)'
        audit.inspect('docs/CONFIG.md', ref)
        audit.inspect('README.md', ref.replace(b'images/', b'docs/images/'))
        for link in (ref, b'![Sample](https://example.org/image.png)', b'![Sample][capture]',
                     b'![a[b](docs/images/manual-control.png)](https://example.org/foo.png)',
                     br'![a\](docs/images/manual-control.png)](https://example.org/foo.png)',
                     b'![Sample](docs/./images/manual-control.png)',
                     b'![Sample](docs/images/new.png)', b'![Sample](file:///pictures/a.png)',
                     b'![Sample](../docs/images/manual-control.png)', b'<img src="example.png">',
                     b'<picture><source srcset="example.png"></picture>',
                     b'[Local](%252f' + b'Users%252fexample%252ffile)',
                     b'[Local](&#47;Users&#47;example&#47;file)'):
            with self.assertRaises(audit.Finding):
                audit.inspect('README.md', link)
        for name in ('index.html', 'sample.css', 'demo.js', 'README.md'):
            for value in (b'data&#58;image/png;base64,example', b'file%253A///pictures/example'):
                with self.assertRaises(audit.Finding) as raised:
                    audit.inspect(name, value)
                self.assertNotIn('example', str(raised.exception))

    def test_metadata_and_trailing_data(self):
        def chunk(kind, body):
            return pack('>I', len(body)) + kind + body + pack('>I', zlib.crc32(kind + body))
        head = audit.PNG + chunk(b'IHDR', pack('>IIBBBBB', 1, 1, 8, 0, 0, 0, 0))
        tail = chunk(b'IDAT', zlib.compress(b'\0\0')) + chunk(b'IEND', b'')
        safe = audit.rendering_exif((1, 1))
        self.assertIsNone(audit.png_issue(head + chunk(b'eXIf', safe) + tail))
        for kind in (b'tEXt', b'zTXt', b'iTXt', b'tIME', b'iCCP'):
            self.assertIsNotNone(audit.png_issue(head + chunk(kind, b'example') + tail))
        for changed in (safe+b'x', safe.replace(b'\xa0\x01', b'\x88\x25'), audit.rendering_exif((2, 1))):
            self.assertIsNotNone(audit.png_issue(head + chunk(b'eXIf', changed) + tail))
        self.assertIsNotNone(audit.png_issue(head + tail + b'x'))
        self.assertIsNotNone(audit.png_issue(head + tail[:-1]))


class PrivacyResult(unittest.TextTestResult):
    def _exc_info_to_string(self, err, test):
        # Tracebacks and assertion diffs can contain a private path or payload.
        if isinstance(err[1], audit.Finding):
            return str(err[1])
        return 'Input or check failed. Details withheld.'


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--archive':
        try:
            path = Path(sys.argv[2]).absolute()
            data = audit.read_file(path.parent, Path(path.name), audit.ARCHIVE_LIMIT)
            count = audit.check_archive(data)
        except audit.Finding as error:
            raise SystemExit(str(error)) from None
        except Exception:
            raise SystemExit('Invalid standard archive. Details withheld.') from None
        print(f'Checked {count} standard archive files.')
    else:
        unittest.main(testRunner=unittest.TextTestRunner(resultclass=PrivacyResult))
