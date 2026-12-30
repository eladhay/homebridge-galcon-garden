# Security and privacy

## Report a concern privately

Use GitHub’s private vulnerability reporting for suspected vulnerabilities, unintended valve control, unexpected schedule changes or exposure of private data. **Check that the private form is available before sharing anything.** Open the [repository security page](https://github.com/eladhay/homebridge-galcon-garden/security) and look for **Report a vulnerability**. If offered, use the [private report form](https://github.com/eladhay/homebridge-galcon-garden/security/advisories/new). Availability depends on repository settings. See [GitHub’s reporting instructions](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).

If the form is unavailable, keep the details private. Use an existing trusted maintainer contact if you have one. Otherwise, if you are comfortable making a public request, choose **Request a private contact** in Issues and submit the generic request unchanged. Your username and that request will be public. If neither option is available, wait for a private channel. Never disclose the concern in a public issue, pull request, comment or CI run.

In the private report give the affected revision, impact, safe reproduction using synthetic data if available and any recovery steps. Never start real water or change a program to reproduce a fault. Keep local builds, remembered plans and save receipts out of reports.

The discovery and status JSON both contain the timer’s Bluetooth address. An expired selection still reveals it. For [Bluetooth access problems](CONTRIBUTING.md#report-a-problem), share only the host check’s `result` value. Keep both JSON objects, pairing codes, QR codes, timer names, locations and account details private. Leave out logs, screenshots of real settings, device captures, configuration, backups, drafts and forecast files.

## If control may be unsafe

1. Check the actual valve immediately. Use the local shutoff if needed. Never repeat an uncertain Start. Closing an app or disconnecting the bridge cannot stop water.
2. With water confirmed off, disable affected automations and manual watering. Review who has access to Apple Home and bridge settings. **Enable Zone** alone cannot stop a run or pause a native program.
3. Follow the [recovery guide](docs/INSTALL.md#troubleshooting-and-rollback). Recheck the intended timer in status-only mode before restoring control.
4. If a schedule may have changed, check the active program and **Next irrigation** in Galcon BT. Preserve the private records and [verify an interrupted save](docs/CONFIG.md#verify-an-interrupted-save). Never repeat an uncertain Save.

## Local rain records

Keep the complete profile under the same Homebridge account. Protect its backups like the live settings. Never share the local marker or journal, even in a support request. If the profile changes unexpectedly, preserve it and [check the record](docs/WEATHER.md#local-rain-history). Creating a replacement can lose the link with earlier history.

## Old settings windows

A dashboard can save an old copy of the bridge configuration. Close other editors, check the saved settings after restarting and restrict access to both Home and the dashboard. A success message alone cannot confirm the change.

On a previously controlled valve, Garden records a loss of manual access when it starts with manual permission or Bluetooth off. After a later grant, it requires [a separate Enable Zone action](docs/CONFIG.md#restoring-manual-access) for Start. A recognized manual run can still be stopped with manual permission while the zone is off. Disabling manual permission removes Stop too.

This safeguard depends on the bridge seeing the change and retaining its accessory cache. It cannot detect a revocation that was overwritten before startup or recover history from a missing, older or unwritten cache. A host can defer disk writes or report no error. If the saved permission or zone is unexpected, keep manual watering off and review access before proceeding.

## Private schedule access

Anyone with Plugin Config access can [read a stored program](docs/CONFIG.md#read-the-stored-program) on a linked, enabled timer, including while manual control is enabled. This can reveal household routines. The manual-access view allows one session refresh and checks for idle before and after two matching program reads. It issues no copy or change authorization. It can occupy Bluetooth briefly. Use it between runs.

**Treat Plugin Config access as permission to change future watering.** On a [compatible Linux UI X installation](docs/INSTALL.md#requirements-for-schedule-changes), a settings user with a saved **Status only** link can remember supported programs. Reviewing and saving changes require the additional [schedule permission](docs/CONFIG.md#allow-schedule-edits) in the saved configuration. This is a safeguard against accidental edits. Anyone who can change the dashboard settings can grant it. Home cannot Start or Stop in that mode. A saved schedule can run with the bridge offline. The dashboard confirmation is part of the workflow. It cannot authenticate the person using the dashboard or protect against malicious code on the host.

With manual access on, the editor can list remembered plans and compare displayed fields. A pending save can trigger a warning. Capturing a plan, editing the timer and settling a receipt require a saved status-only link. You can settle a pending receipt with schedule editing off. Never assume that turning off editing undoes an earlier save. Never revoke Stop during a run.

The installed helper keeps complete program records and a save journal in `.galcon-program` beside `config.json`. The journal can reveal dates and changes. Keep the directory, backups, dashboard logs and local accounts private. Restrict the directory to its owner. The checksums detect some damage. They cannot detect replacement of the entire history with an older copy. **Never delete, copy between installations or roll back these records to clear a block.** If an expected record is missing, stop editing and [check the timer independently](docs/CONFIG.md#verify-an-interrupted-save).

### How Garden detects a busy bridge

On Linux the program and countdown readers check the local worker file and the kernel’s shared lock table in `/proc/locks`. A worker may still hold an older file after an upgrade. For candidate lock owners running under the reader’s account or UID 65534, Garden checks the process name. For Python it reads a limited prefix of the command line to recognize a Garden launcher. It does not inspect the environment, log arguments or send them to the editor.

Each lock table snapshot can contain up to 128 KiB and 128 shared lock owners. Garden reads one extra byte to detect overflow. If an owner disappears from view, Garden checks the table once more to see whether the lock remains. All owners share an 8 KiB command line budget per check. Incomplete information or an exceeded limit can cause a busy result. Leave permissions unchanged. Wait for the bridge to finish before trying again.

## Access and data

The optional [countdown snapshot](docs/CONFIG.md#read-time-left-once) uses one status refresh on a saved, enabled link. With manual access the separate read-only request checks permission again before returning a number. It cannot authorize an edit or a valve operation. A settings user can learn whether a countdown was reported and how much time it showed. This can reveal household activity. The editor discards the snapshot on closing the section. It does not save the observation with settings, send it to Home or use it for a control decision. Protect access to the dashboard and keep real readings out of screenshots.

[Check this server](docs/CONFIG.md#check-this-server) is available before linking. Its settings request accepts only an empty object. An ordinary Linux account can query local controller support, power and LE availability, then try opening an unconnected socket. The reply contains a fixed outcome and excludes adapter addresses and raw kernel data. This action never scans, selects a timer or changes permissions.

**Check BlueZ support** is a separate request when direct discovery is unavailable. It loads system Python bindings and asks the local system bus whether BlueZ already owns its name. No timer name, device list or bus reply leaves the helper. The editor gets a fixed outcome. This check neither starts the service nor grants discovery permission.

**[Find and check idle](docs/CONFIG.md#link-in-plugin-config)** sends the complete Bluetooth name through the private dashboard to the editor host. Anyone with access to an unlinked installation can request this check. BlueZ may retain nearby device details locally. The plugin returns only the selected status-only configuration to that session after matching the name, profile and idle state. Treat the dashboard, its request log, backups and configuration as private. The name and radio profile help identify the intended timer. They do not authenticate ownership. Close without saving if the identity is uncertain.

[Check timer response](docs/CONFIG.md#check-timer-response) is a separate, explicit action for a saved status-only timer. Anyone with access to Plugin Config can request it. It occupies Bluetooth briefly and sends one session refresh after checking the profile. The only successful result is an idle confirmation with elapsed milliseconds. No program, watering command, pairing or persistent permission change is involved. The result does not authorize Start or Stop.

People with access to the plugin’s settings in UI X can request a [Weekly estimate](docs/CONFIG.md#read-weekly-from-the-timer) or [Cyclic day count](docs/CONFIG.md#check-a-cyclic-day-interval). Keep the dashboard private. Its settings service verifies the saved status-only binding and passes only that address and type to the reader on a local pipe. Opening settings never triggers a read. Each action can occupy Bluetooth briefly and returns an estimate that can reveal household routines. The default buttons use cached status with no Bluetooth writes. The separate [Request status first](docs/CONFIG.md#request-status-first) buttons allow a single session write after checking the profile. None of these actions pairs, starts watering or edits the program. Close the window after review and keep the result private.

- **Valve control.** People and automations with control of the Home accessory can start real water when enabled. Use one bridge and one independently identified timer. Bluetooth identifiers, matching services and pasted setup results cannot authenticate a peer.
- **Bluetooth.** Status checks send an active session refresh. Keep discovery separate from the running plugin. The Python worker requires an unprivileged account with no effective or permitted capabilities. Follow the [local access checks](docs/INSTALL.md#if-bluetooth-access-is-blocked) if Linux refuses discovery. Do not elevate the bridge or system Python to bypass that refusal.
- **[Second Linux scanner](docs/INSTALL.md#use-a-second-linux-scanner).** The discovery line contains a device identifier, address and time. Use two trusted private terminals and avoid shared clipboards or session recordings. The scanner displays this line. The bridge hides both inputs and prints private settings after a successful check. The record has no signature. Confirm the identifier independently and never use a record provided by someone else.
- **Optional BlueZ discovery.** The [one-time scan](docs/INSTALL.md#optional-bluez-discovery) uses the running system Bluetooth service, which may retain local device names and addresses. Cached entries and signal changes alone cannot establish a fresh selection. Never remove known devices to force a match. Complete the same private status verification within 90 seconds of the first fresh observation.
- **Local data.** Protect the bridge configuration, discovery results, pairing store and backups. A saved draft can reveal watering times and a time zone. Terminal scrollback and downloaded drafts can retain information after setup.
- **Weather.** Garden’s Homebridge service makes no weather requests. With your approval, [Check weather here](docs/CONFIG.md#check-weather-here) in Homebridge UI X sends one request from an isolated browser frame. Open-Meteo sees the coordinates rounded to one decimal place and your IP address. The request excludes cookies, the referrer, your schedule and timer details. Garden saves neither the area nor the forecast in settings. The separate Rain check page and draft tool also [share rounded coordinates](docs/WEATHER.md#what-leaves-your-device) when you request weather.
- **[One forecast from the server](docs/WEATHER.md#check-a-saved-plan-with-plugin-config-closed).** A private terminal can request one check for today or tomorrow. The installed command first reviews local settings. Only after explicit consent does it compare the timer, then share the rounded area and the host’s network address with Open-Meteo. Terminal scrollback can retain the area. Leave Galcon BT closed. Stop in Home is unavailable under Status only. Control+C cancels a pending check. It cannot recall an earlier request. The command has no installation hook or scheduled service.
