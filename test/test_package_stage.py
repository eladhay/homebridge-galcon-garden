"""Offline regression checks for npm version metadata and neutral staging."""
from hashlib import sha256
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import stage_package as stage


class PackageStage(unittest.TestCase):
    def setUp(self):
        self.archive = Path('/tmp/garden-abcdefgh/homebridge-galcon-garden-0.3.0-preview.5.tgz')
        self.meta = dict(name='homebridge-galcon-garden', version='0.3.0-preview.5', private=True,
                         author=dict(name='Sample', url='https://github.com/example'),
                         funding=[dict(type='github', url='https://github.com/sponsors/example')])
        self.good = dict(self.meta, _resolved=str(self.archive), _from='file:' + str(self.archive),
                         description='Profile: watering timer')

    def test_version_record(self):
        archive, meta, good = self.archive, self.meta, self.good
        stage.check_metadata(good, archive, meta)
        unexpected = '/' + 'Users/example/work/' + archive.name
        for changes in ({'_resolved': unexpected}, {'_from': 'file:' + unexpected},
                        {'_resolved': None}, {'_where': str(archive.parent)},
                        {'extra': {'path': unexpected.replace('/', '%2F')}},
                        {'extra': {'path': unexpected.replace('/', '%252F')}},
                        {'_from': 'file:' + archive.name},
                        {'extra': 'file:../local.tgz'}, {'name': 'different'},
                        {'private': False}, {'version': '1.2.3'}):
            with self.assertRaises(stage.audit.Finding):
                stage.check_metadata(dict(good, **changes), archive, meta)
        with self.assertRaises(stage.audit.Finding):
            stage.check_metadata(dict(good, _resolved=unexpected, _from='file:' + unexpected),
                                 Path(unexpected), meta)

    def test_npm_must_keep_the_profile_and_funding(self):
        author, funding = self.meta['author'], self.meta['funding']
        for changes in ({'author': dict(author, url='example')}, {'author': None},
                        {'author': dict(author, name='Other')}, {'funding': []},
                        {'funding': [dict(funding[0], url=author['url'])]}):
            with self.subTest(changes=changes), self.assertRaises(stage.audit.Finding):
                stage.check_metadata(dict(self.good, **changes), self.archive, self.meta)

    def test_check_cleans_up_and_stage_requires_digest(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp).resolve() / 'not-the-release-name.tgz'
            data = b'mocked archive validation'
            digest = sha256(data).hexdigest()
            source.write_bytes(data)
            seen = []

            def validate(path, meta):
                self.assertEqual(path.name, meta['name'] + '-' + meta['version'] + '.tgz')
                self.assertEqual(path.read_bytes(), data)
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(path.parent.stat().st_mode & 0o777, 0o700)
                seen.append(path.parent)

            meta = dict(name='homebridge-galcon-garden', version='0.3.0-preview.5', private=True)
            with patch.object(stage.audit, 'verified_archive', return_value=(1, meta)), \
                    patch.object(stage, 'check_npm', side_effect=validate):
                with self.assertRaises(stage.audit.Finding):
                    stage.prepare(source, '0' * 64)
                self.assertFalse(seen)
                self.assertIsNone(stage.prepare(source))
                self.assertFalse(seen[-1].exists())
                staged = stage.prepare(source, digest)
                try:
                    self.assertEqual(staged.parent, seen[-1])
                    self.assertEqual(staged.read_bytes(), data)
                finally:
                    shutil.rmtree(staged.parent)

                def change_staged_copy(path, record):
                    validate(path, record)
                    path.write_bytes(b'changed after check')

                with patch.object(stage, 'check_npm', side_effect=change_staged_copy):
                    with self.assertRaises(stage.audit.Finding):
                        stage.prepare(source, digest)
                self.assertFalse(seen[-1].exists())
                self.assertEqual(source.read_bytes(), data)

    def test_staging_rejects_unverified_contents(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp).resolve() / 'test.tgz'
            archive.write_bytes(b'no archive')
            link = archive.with_name('link.tgz')
            link.symlink_to(archive)
            with patch.object(stage, 'check_npm') as npm:
                for path in (link, archive):
                    with self.assertRaises(stage.audit.Finding):
                        stage.prepare(path)
                npm.assert_not_called()


if __name__ == '__main__':
    unittest.main(testRunner=unittest.TextTestRunner(verbosity=1))
