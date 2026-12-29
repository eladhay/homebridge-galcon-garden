# Homebridge dashboard tests

On Node 24, Verify runs the installed dashboard and local registry tests against Homebridge UI X 5.30.2 and 5.31.0. From the root of an isolated checkout, follow the [disposable Homebridge setup](../DEVELOPMENT.md#start-with-a-disposable-environment). Install Chrome and prepare the test driver with `npm ci --prefix tools/browser --ignore-scripts --no-audit --no-fund`. The example downloads the two official UI X archives. The preparation step checks the complete SHA-512 digest before reading any files from the archive. It keeps each version in a separate directory.

```sh
(
  set -eu
  folder="$(mktemp -d)"
  printf 'UI X fixtures in %s\n' "$folder"
  for version in 5.30.2 5.31.0; do
    npm pack "homebridge-config-ui-x@$version" --pack-destination "$folder" --ignore-scripts --silent
    python3 -ISB test/prepare-ui.py "$version" "$folder"
    ui="$folder/garden-ui-$version"
    node test/packed.cjs --check-ui "$ui" --check-dashboard
    node tools/check-config-preview.cjs "$ui/public/assets/plugin-ui-utils/ui.js"
    node test/upgrade.cjs --registry "$ui"
  done
)
```

The card tests open the unmodified dashboard with the installed private manifest and two **simulated** registry and directory responses. A private card can show a lone @ in either dashboard. With matching sample registry data, both display the maintainer. In 5.31.0 the handle links to the GitHub profile. Plugin Config must still display the linked author and all three support links. Only the simulated verified listing opens the donation menu. The test checks the icons and destinations without visiting the providers. Recheck the actual card after publication and directory acceptance. This fixture exercises a sample session with child recommendations off. Check sign-in and child creation separately.

## Weekly and Cyclic restoration

Run `node test/packed.cjs` in the same disposable checkout. Each Verify job runs this check after the source tests. It installs the private package offline and copies only the test fixtures alongside a separate copy of that installation. The three tests use the installed Python schedule handlers with a simulated timer and simulated review approval. They cover the Weekly duration, a return through Cyclic and a lost reply after saving. They reopen the same profile, reject stale permission settings and check the complete original record over two independent simulated connections after editing is disabled.

A successful result says nothing about Bluetooth reception, actual water flow or calendar timing. The dashboard checks above cover browser behavior separately.
