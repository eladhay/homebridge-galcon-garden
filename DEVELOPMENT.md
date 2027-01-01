# Developing Galcon Garden

This source preview contains the Homebridge valve, the installed Linux UI X schedule editor, program comparisons and offline examples. Start and Stop require a linked timer and explicit manual permission. The experimental [timer save](docs/CONFIG.md#change-the-timer-program) requires a saved status-only link and separate confirmation. Draft storage and rain advice cannot change the timer.

## Start with a disposable environment

Use an isolated checkout on a development machine. Keep personal configuration, pairing stores, captures, Bluetooth devices and access to a home network out of the test environment. Run the tools as an ordinary user. Never point a test at a production Homebridge storage directory.

Use Node 24 with Homebridge 2.5.1 to follow the browser and Linux jobs. Have Git, npm and Python 3.9 or newer available. The first install needs the npm registry. Keep the temporary Homebridge tree outside the checkout. Use a local temporary directory outside synced folders. A file metadata change during a read can cause the editor to reject the settings even if their contents are unchanged. These commands assume a POSIX shell.

```sh
scratch="$(mktemp -d)"
npm install --prefix "$scratch/host" --engine-strict --no-save --ignore-scripts --no-fund --no-audit homebridge@2.5.1
export HOMEBRIDGE_ROOT="$scratch/host/node_modules/homebridge"
python3 -ISB test/test_distribution_privacy.py
node test/verify.cjs
node test/packed.cjs --check-boot
```

The privacy test checks source paths and contents. In a Git checkout, the index provides tracked names and modes. The scanner reads working files, including untracked files that Git does not ignore. A partially staged file can contain different bytes in the index. Check a clean clone of the exact revision before sharing. It cannot decide whether an otherwise ordinary example describes a real place or routine. Review the entire proposed change and the images yourself.

To capture the missing reply example, set `GARDEN_SAMPLES` to a private empty directory and add `--capture-response` to the installed dashboard check below. This uses a synthetic failure in the settings service. Inspect `timer-response.png` before copying it into the guide.

Keep guide images in the repository and link them with relative Markdown paths. For a new or changed illustration, use an offline sample, then inspect the pixels, text, codes, metadata and link targets before staging it. Check the exact file with a local SHA-256 tool. After visual review, update its path and digest in `REVIEWED_IMAGES` in `test/distribution_privacy.py`. Include the image and digest in the same review. The source and package checks reject unexpected image bytes. A matching digest confirms only that the file is the one reviewed.

The verification suite uses simulated radios and disposable files. It runs the JavaScript and Python tests, checks how a cached valve reopens, installs the packed plugin offline and compares the generated pages with their sources. The boot check starts isolated Homebridge instances. A successful run does not establish real reception, controller delivery or water flow.

## Installed schedule editor

The installed schedule launcher checks the actual Python import directories before it starts a helper. If a release adds files at the package root, verify both the packed directory walk and the simulated schedule check. Keep terminal tools separate from the editor. A fixture generated from the launcher's allowlist can miss files added by the packager.

The package includes nine Python modules in `schedule/`, plus `homebridge-ui/program.js` and `homebridge-ui/program-child.js`. The manifest declares `galconScheduleEditor` as the integer `1`. The Linux UI X child starts the local helper for each operation. There is no external service to install. Protect the [installation and storage paths](docs/INSTALL.md#requirements-for-schedule-changes). Use Python 3.9 or later with system time zone data.

For focused checks, run these from the source checkout with simulated inputs and disposable storage.

```sh
node --test test/schedule-*.test.cjs test/program-*.test.cjs
for suite in test/test_schedule_*.py
do
  python3 -ISB "$suite" || exit 1
done
```

Check both permission modes, expired reviews, cancellation and settings changes. Exercise a remembered pair and a single-reference duration edit separately. After a lost reply require a blocked second save and read-only verification of the original receipt. Include a Cyclic attempt across local midnight. Preserve all 20 program bytes during a round trip. Verify the installed package through UI X separately. A successful simulation cannot establish the next actual run.

## Paired upgrade and rollback

```sh
npm ci --prefix tools/paired --omit=optional --ignore-scripts --no-audit --no-fund
node test/upgrade.cjs
node test/upgrade.cjs --paired
node tools/paired/check.cjs
```

The upgrade and Linux checks use a reduced, checksummed preview.4 fixture. They work in a single-commit checkout. The fixture contains five unchanged runtime sources and a minimal manifest. It deliberately omits the previous UI and documentation. The paired check keeps one disposable HomeKit pairing through eight boots. It checks each intentional simulated Start with a fresh preflight and an independent readback. Any command at startup fails the test.

The Linux check also starts a separate child bridge twice and upgrades a simulated legacy child. It verifies cached identity and revoked manual access across rollback. These tests use disposable pairings. They cannot verify Bluetooth range or what Apple Home displays.

The upgrade saves a three-hour duration. The next boot lowers **Maximum per run** to one minute. Using the same pairing, a fresh test client reads the new limit and sends the old duration together with Start in both field orders. The test checks that neither request reaches the simulated valve. It then starts a one-minute run and stops it early. A further boot restores the three-hour limit and checks the same accessory and characteristic IDs. Apple Home display and Bluetooth timing need separate checks.

### Paired expiry check

The paired controls check keeps an authenticated client subscribed only to **Active**. It advances the simulated timer past a one-minute run and holds the background status reply. The test fails if the service publishes Off before that reply. After verified idle it requires an Off event, cleared valve fields and no additional client read or Stop. Run this case locally with `node tools/paired/check.cjs --controls`.

### Diagnosing a failed paired check

The Verify workflow hides command output to protect pairing data. For `node tools/paired/check.cjs`, use the failing step’s exit code. Each run stops at the first failure and attempts cleanup. A cleanup failure takes priority. The codes identify where the check stopped. They do not establish a cause on a real bridge.

| Exit code | What to inspect |
| --- | --- |
| 20, 21 | Host or argument checks (20), private temporary directory (21) |
| 22, 23, 24, 26 | Pairing setup (22), reading or staging the two records (23), unexpected success output (24), cleanup (26) |
| 41–45 | Pairing length (41), event delivery (42), characteristic (43), runtime (44), unclassified warning (45) |
| 51–56 | Controls (51) or pending connection checks (52–56) |
| 57–62 | Overlapping reads (57) or subscription checks (58–62) |
| 63–66 | Overview reads (63–64) or full visits (65–66), shared connection first in each pair |
| 67 | A late subscriber receives all three activity fields and Status Fault clearance on the same connection |
| 68 | A pending connection fails after 5.4 seconds. The original subscribed reader receives a verified countdown after its first request times out. |
| 69 | An ordinary connection loss before discovery at 5.4 seconds must deliver a fresh countdown to the original subscriber after timeout. |
| 70, 71 | Pending connection failure after the first request timed out. Check the idle update (70) and the running countdown (71). |

The late connection cases are part of `node tools/paired/check.cjs --pending`. Each uses one failed overview GET. Keep the subscription open and verify the three activity values received after the first connection failed. The test rejects a second GET, a watering command or a second replacement.

The `scenarioCode` table in the source checkout’s `tools/paired/check.cjs` lists every scenario by name. Keep raw output, local paths and pairing records out of public reports.

For `node test/upgrade.cjs --paired`, codes 31–38 identify the boot that failed. The one-minute check has its own code so that earlier reports keep their meaning.

| Exit code | Boot |
| --- | --- |
| 31, 32 | Initial install (31) or upgrade (32) |
| 38, 33 | One-minute limit (38) or restored limit (33) |
| 34, 35 | Plugin disabled (34) or status only (35) |
| 36, 37 | Recovery (36) or rollback (37) |

## Editor and weather

```sh
python3 -ISB demo/build.py
npm ci --prefix tools/browser --ignore-scripts --no-audit --no-fund
node tools/check-config-preview.cjs
node tools/check-rain-page.cjs
```

Build the four HTML files after changing the templates, editor or shared planning logic. Rerun the verification suite and inspect any generated differences. The walkthrough uses sample settings, a simulated clock and blocked external requests. Chrome is required for the Linux walkthrough. On macOS the standalone pages can use WebKit.

The Verify workflow prepares the reviewed Homebridge UI X test files in a temporary directory. With that directory in `UI_ROOT`, the additional dashboard and local registry checks run as follows.

```sh
node test/packed.cjs --check-ui "$UI_ROOT" --check-dashboard
node tools/check-config-preview.cjs "$UI_ROOT/public/assets/plugin-ui-utils/ui.js"
node test/upgrade.cjs --registry "$UI_ROOT"
```

The installed dashboard check creates a fresh rain history for each fictional profile. It uses the packaged history and advice handlers with a simulated timer and intercepts weather requests in the browser. A Weekly match and a Cyclic match must each request weather once with explicit consent. A different duration or a profile saved again after the match must send no request.

To refresh the seven [rain guide](docs/WEATHER.md) images, set `GARDEN_SAMPLES` to a new directory outside the checkout and append `--capture-saved-weather` to the dashboard command. Use the same isolated fixtures. Review the captures for private data, text and cropping before replacing the images and updating their dimensions and privacy checksums. A normal run saves no screenshots.

The installed dashboard also runs `test/packed-first-return.cjs`. It uses fictional plans to check a Weekly duration and Cyclic repeat through review and cancellation, plus a narrow preview with editing off. It checks the single program read, request sequence, unchanged configuration and absence of any save. For the two [return examples](docs/CONFIG.md#preview-the-first-saved-plan), set `GARDEN_SAMPLES` to a new directory and append `--capture-first-plan` to the dashboard command. Inspect both images, dimensions and privacy digests before replacing the guide images.

Keep the vendor notice with the UI library. Review any upstream library update separately and compare it to the corresponding browser helper. Use synthetic plans and forecast input across multiple time zones. Test missing data, an offset change, stale forecasts, changes to the selected period and loss of consent. The [weather guide](docs/WEATHER.md) describes what leaves the browser when a person explicitly asks for live data.

The [history warning](docs/WEATHER.md#rain-check-pending) uses a fictional pending entry. Keep the first-use checks, simulated folder move and delayed browser response inside the disposable profile. The setup tests compare both weekly and cyclic drafts. Verify that the original pending entry stays unchanged and that a new check never sends weather or timer requests while the entry is present.

### Check the saved-plan prompts offline

Run `node --test test/saved-rain.test.cjs` to exercise the [installed terminal check](docs/WEATHER.md#check-a-saved-plan-with-plugin-config-closed) with synthetic settings, a simulated timer and a local forecast. A review must stop before city entry when the profile is ineligible. Cancelling either prompt must stop before a timer comparison or a forecast request. The test never needs local Homebridge storage or Bluetooth.

Preview.36 includes five terminal files under `tools/`. The bridge and UI server must leave these unloaded. Test help from the actual installed package with `node test/packed.cjs`. To compare a separate source checkout with a matching installation, run `node /path/to/source/tools/check-saved-rain.cjs --saved-once /path/to/node_modules/homebridge-galcon-garden` from the private storage directory. Both modes require one interactive review. An installed command refuses an alternate package directory.

When installed code or package metadata changes, inspect the diff first. Run `node tools/build-rain-files.cjs` in the checkout. Review the changed digests in `tools/rain-files.json` and the corresponding pins in `test/distribution_privacy.py`. Run `node --test test/installed-forecast.test.cjs` and the distribution checks. The inventory detects a mixed build. It cannot authenticate the initial download. Never regenerate it on a live installation.

### Compare simulated readings around a proposed rain hold

Run `node --test test/rain-following.test.cjs` and `python3 -ISB diagnostics/test_rain_following.py` from the source checkout. Both use fictional inputs. The plugin has no rain hold command.

Keep the three offline rain studies in `diagnostics/` separate from the installed code in `homebridge-ui/rain/`. The privacy check limits the `diagnostics/rain-` prefix to the reviewed window, history and review modules. Tests of the dashboard should load the installed modules directly. Changes to the approved source paths and changes to the npm file list need separate review.

For a single affected 15-minute Weekly run, the study requires a held reading before and during the run. `review.nearExpiry(unheld, binding)` also requires a separate held request entirely within the last minute before the proposed end and an unheld request entirely within the first minute after it. The latter may begin at the proposed end. Both requests must take less than 1,500 ms including clock uncertainty. A later clock shift may invalidate an earlier reading. This check shares one handoff with the less restrictive `review.following`, even on refusal.

`compare_near_expiry` checks the bounds and compares an independent five-reading trace at the first unaffected start, with two program reads on each side. Two samples can show a change in reported hold state. A cancellation could produce the same pattern. The comparison cannot prove continuous suppression, automatic expiry, autonomous resumption or water flow.

## Exercise a single forecast review offline

Run `node --test test/rain-one-run.test.cjs` with a supported Node version. This source-only rehearsal uses synthetic weather, a temporary local journal and a simulated timer. The test checks consent before the indicator and forecast callbacks and again before a simulated action. Reopening the same history must block an overlapping review, even when a reply was lost after the journal changed.

The fixture assumes an exact 24-hour interval and a controller able to refuse a replacement atomically. A reported day count does not establish either capability. A failed review can leave a reservation on disk. Preserve it for inspection.

## Linux and optional timing checks

The Linux workflow exercises selection on an isolated D-Bus and a linked valve on loopback. The linked check requires the paired dependencies, a supported Linux build of Homebridge and a Docker engine. The container has no external network or Bluetooth device. Never connect it to a live bridge.

```sh
/usr/bin/python3 -IB test/bluez-bus.py
python3 -ISB test/linux-linked.py --container
```

The optional `node test/realtime.cjs` and `node test/realtime.cjs --extended` commands simulate countdowns in wall time. They can take five minutes and about three hours respectively. Neither is evidence of a physical watering duration.

## Before sharing source

1. Confirm that the checkout has only approved source, documentation, synthetic fixtures and reviewed images. Inspect all history that the destination would expose, including author metadata and CI logs. Use a clean clone for the final check.
2. Rebuild the pages and rerun the workflow checks. Record any unavailable jobs separately. Verify the actual archive independently with the commands below.
3. Check [release limits](docs/RELEASE.md), the [installation guide](docs/INSTALL.md) and the [private security reporting process](SECURITY.md). Keep reports free of identifying data. See [contribution guidance](CONTRIBUTING.md).
4. Keep the manifest private and include both the [project license](LICENSE) and [UI library notice](homebridge-ui/vendor/LICENSE) in the archive. Publishing a registry package is a separate decision.

```sh
npm pack --offline --ignore-scripts --pack-destination "$scratch"
archive="$scratch/homebridge-galcon-garden-0.3.0-preview.61.tgz"
python3 -ISB tools/stage_package.py --check "$archive"
```

### Keep local paths out of npm metadata

An npm version record can include the absolute path to a tarball in `_resolved`, even when you supply a relative filename. Keep the workspace path out of that record. The check above verifies the archive against the checkout, copies it into a neutral, owner-only temporary directory, reads the staged file metadata with the selected npm CLI’s bundled reader and removes the copy. The packed installation test runs the same check offline in CI.

The check also compares the author and funding fields with the manifest inside the archive. Keep the handle in the visible author badge. A handle in parentheses in the package author name can replace the profile URL when npm reads the archive.

For an independent review, use the reviewed SHA-256 digest to retain a verified copy with a neutral filename.

```sh
python3 -ISB tools/stage_package.py --stage "$archive" "$reviewed_sha256"
```

Only the printed staging path has been checked. Moving or renaming the file changes the metadata. Remove the staged copy after the review. Both commands are offline and require the package manifest to stay private. Neither publishes a package. A future npm release requires separate authorization and another check of the final archive, CLI and anonymous registry metadata.
