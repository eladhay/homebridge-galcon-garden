# Upgrade baseline for 0.3.0-preview.4

These five runtime sources come from the project's archived Homebridge Galcon Garden 0.3.0-preview.4 source. Their contents match that version byte for byte. The filenames end in `.txt` so the source tree contains no second installable plugin. Use them only in the disposable upgrade tests.

The reduced `package.json.txt` retains the package identity, private flag, license, CommonJS entry point, keywords and engine requirements. Its file list includes only the five runtime files. The editor, setup tools, schema, documentation, author details, support links, development scripts and source history are outside this fixture. The tests cover runtime compatibility across replacement. They do not reproduce an earlier editor installation.

## Integrity

[manifest.json](manifest.json) lists SHA-256 checksums for the six files under their installed names. The reviewed manifest has SHA-256 `dd3fa29033b4ceec7818fdcfa603c1430cea1ad185c7bf74588662267a2694a3`. Both [upgrade.cjs](../../upgrade.cjs) and [linux-linked.py](../../linux-linked.py) verify the manifest, the exact file list and each file before copying anything from this baseline. The old transport also checks its worker digest for the restricted worker path. Preserve LF line endings.

Changing a fixture is a baseline change. Compare each retained source against the archived version, review the reduced metadata, and update the checksums and both manifest pins together. Keep explicit coverage of the previous and current worker protocols in the paired test.

## Coverage

Run `node test/upgrade.cjs` from the project root with the Homebridge dependency described in [DEVELOPMENT.md](../../../DEVELOPMENT.md). The test builds both packages locally, replaces one with the other, rolls back and uninstalls. It reuses a serialized accessory and checks that the disabled zone and valve identity survive. The paired test uses a simulated worker and a disposable loopback pairing. The optional registry test serves both packages locally and checks the current UI.

With Homebridge 2.5.1 installed under `HOMEBRIDGE_ROOT` and the locked controller dependencies installed in `tools/paired`, run `python3 -ISB test/linux-linked.py --stage-only` to verify the container inputs without launching Docker. On a Linux runner, `--container` adds five Homebridge boots in a network namespace with only loopback and no radio. One disposable pairing survives two complete upgrades from this baseline to the standard build and two rollbacks.

Neither package includes these test files. The baseline requires no Git checkout, prior installation or registry access.
