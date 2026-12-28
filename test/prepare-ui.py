"""Prepare a reviewed Homebridge UI X fixture without installing any service."""
import argparse
from hashlib import sha512
from io import BytesIO
from pathlib import Path
import tarfile


# Full npm tarball digests, including the browser chunks loaded on demand.
DIGESTS = {
    '5.30.2': '0a24aa11e929cf9128d138077d0604df9506c5b3132a232728b0c28a0179512b76fe61e9227dc1dfc6025b7d0e888b463ba62665dfcf062aec4908222f4c48a7',
    '5.31.0': '830db24a51364d7ca03d27648d37e2da0b67be2688d6b37c2e4d74a523019ca42547430d221537cd9991079412b76bf0e9e8821e3fe16fe67c82d95e252d8750',
}
SERVICES = {
    'dist/modules/plugins/plugins.service.js',
    'dist/core/regex.constants.js',
    'dist/modules/config-editor/config-editor.service.js',
    'dist/core/fs/json-file-store.service.js',
    'dist/modules/custom-plugins/plugins-settings-ui/plugins-settings-ui.service.js',
}


def prepare(version, folder):
    data = (folder / f'homebridge-config-ui-x-{version}.tgz').read_bytes()
    if sha512(data).hexdigest() != DIGESTS[version]:
        raise ValueError('UI X archive does not match the reviewed release')
    target = folder / f'garden-ui-{version}'
    target.mkdir(mode=0o700)
    found = set()
    with tarfile.open(fileobj=BytesIO(data), mode='r:gz') as archive:
        for member in archive:
            name = member.name.removeprefix('package/')
            if name not in SERVICES and not name.startswith('public/'):
                continue
            if (member.name != 'package/' + name or not member.isfile()
                    or '..' in Path(name).parts or Path(name).as_posix() != name):
                raise ValueError('Unexpected UI X file')
            path = target / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as src, path.open('xb') as dest:
                dest.write(src.read())
            found.add(name)
    if not SERVICES.union({'public/index.html', 'public/assets/plugin-ui-utils/ui.js'}) <= found:
        raise ValueError('Incomplete UI X fixture')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('version', choices=DIGESTS)
    parser.add_argument('folder', type=Path, help='temporary folder containing the npm archive')
    args = parser.parse_args()
    prepare(args.version, args.folder)
