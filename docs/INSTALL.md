# Set up Galcon Garden on Linux

For a real GL7001A, the Linux Homebridge server or compatible HOOBS box needs its own Bluetooth LE adapter within direct range of the timer.

Start with the [offline editor](../README.md#try-the-editor-offline) if you want to explore the controls. The steps below can contact a real GL7001A. **Keep the water off during setup.**

Already linked? If you are [upgrading from the reader](#upgrade-from-the-reader), follow the upgrade checks first. Keep the existing bridge, configuration and pairing. Skip discovery and go to [Plugin Config](CONFIG.md#open-the-editor). Never run two bridge instances against one timer.

## Prepare the bridge

1. Use a Linux Homebridge host with a single powered Bluetooth LE adapter at `hci0` and access to Linux LE L2CAP sockets. Check inside the guest if you use a container or VM.
2. Check `/usr/bin/python3` is Python 3.8 or later. Use a Node.js version supported by the [plugin](../package.json), Homebridge and your dashboard. Their version ranges can differ. The runtime has no npm dependencies.
3. Run the setup checks as an ordinary user without extra capabilities. Keep Homebridge and its configuration private. Ensure Apple Home and the bridge can reach each other over the local network and discover services with Bonjour.
4. Back up the working package, settings, pairing store and accessory cache. Check that you can restore them. Choose a time away from scheduled runs, disable competing automations and disconnect Galcon BT and other clients from the timer.

Some Linux services pass extra network permissions to Homebridge or its dashboard even under an ordinary account. Garden uses [setpriv](https://man7.org/linux/man-pages/man1/setpriv.1.html) at `/usr/bin/setpriv` to remove inherited capabilities before starting the Bluetooth worker or Plugin Config helpers on those hosts. The helpers keep the service account and its groups. If the permission check or launch fails, check that setpriv is available on the host running Garden. Keep the service configuration unchanged. Do not grant extra permissions to Python.

For an existing managed service that runs as root, the worker drops privileges through `/usr/bin/setpriv` to `nobody:nogroup`. It requires a regular, root-owned `transport.py` with no group or other write access. Keep the matching `transport.js` alongside it. Never elevate the setup tools to solve a radio problem.

### Check the bridge location

Place the Linux host in a sheltered spot with stable power, a network connection and a direct Bluetooth path to the timer. Metal cabinets and walls can interfere. A phone, Wi-Fi and an Apple home hub cannot relay this link. A successful adapter check alone says nothing about range. Verify idle from the intended spot.

### Install from source for UI X

These steps build `0.3.0-preview.61` from a reviewed source copy. The npm package remains private. You can [try the editor offline](../README.md#try-the-editor-offline) without installing Homebridge. Use an isolated Linux test instance with Homebridge, npm and Homebridge UI X already available, a separate storage folder, a unique bridge identity and unused ports.

From the root of a reviewed source copy, the following commands build and install a local archive under your home directory. Use the account that runs the test processes. If a command fails, stop and inspect the error.

~~~sh
GARDEN_PREFIX=$(mktemp -d "$HOME/garden-test.XXXXXXXX") &&
GARDEN_FILE=$(npm pack --offline --ignore-scripts --silent --pack-destination "$GARDEN_PREFIX") &&
npm install --offline --ignore-scripts --engine-strict --no-save --no-audit --no-fund --no-update-notifier \
  --prefix "$GARDEN_PREFIX" "$GARDEN_PREFIX/$GARDEN_FILE" &&
GARDEN_PLUGINS="$GARDEN_PREFIX/node_modules" &&
printf '%s\n' "$GARDEN_PLUGINS" &&
cd "$GARDEN_PLUGINS/homebridge-galcon-garden"
~~~

1. Use the normal Homebridge service for the test profile. The tested layout puts `homebridge`, `homebridge-config-ui-x` and `homebridge-galcon-garden` side by side in one `node_modules` directory. With the test service stopped, move the newly installed `homebridge-galcon-garden` folder there from the printed staging directory. Stop if a copy already exists. For later terminal checks, use the plugin folder in its new location.
2. Point the test service at that shared `node_modules` directory with `-P` and at the test profile with `-U`. We used `hb-service run` with `--strict-plugin-resolution` in an isolated Linux environment. Let the service start both Homebridge and its dashboard. Avoid running a second dashboard on the same profile.
3. On a new dashboard choose **Get Started** and create the local administrator account. Open **Plugins → Galcon Garden → Plugin Actions → Plugin Config**. Look for **Plan a draft or link a timer**. To [save a draft](CONFIG.md#store-or-remove-a-draft) before linking hardware, choose **Store this draft with the plugin** → **Apply draft only** → **Save**. Leave the zone and manual control off.
4. Homebridge may offer a separate child bridge after saving the draft. If Garden [warned about a missing Homebridge version](#if-saving-the-child-bridge-fails), close the tab without saving again. Otherwise, on a new, unpaired profile, accept the offer if you want Garden in its own process. Follow the restart prompt and check that the draft reopens and there is only one Garden bridge. Then [link the timer for status](CONFIG.md#link-in-plugin-config) or use [guided setup](#guided-setup).

For a source-only test without the dashboard, use [configuration file setup](#homebridge-configuration-file). Avoid installing a second copy into a managed host.

### Upgrade from the reader

Use this path if the earlier reader is already installed. Keep its service, account, storage directory and pairing. Do not create another bridge, rediscover the timer or copy a second instance alongside the first.

1. **Before changing files**, confirm the valve is idle and the water is off. Work away from scheduled starts with a local shutoff available. If a previous editor may have sent a program change, [verify that attempt](CONFIG.md#verify-an-interrupted-save) with the matching editor and profile first. A reader alone cannot settle a pending save. Leave the installation intact if the result is uncertain.
2. **Back up the whole profile** and the current plugin. Include settings, pairing, accessory cache, `.galcon-program` and `.galcon-rain` when present. Preserve the current journals across both upgrade and rollback. Close other settings windows.
3. **Stage the reviewed package** away from the active plugin directory. For a test service you manage, stop the affected service and replace the complete plugin directory at its original path with the matched package. Keep the service account and ownership. For a host-managed installation, use its supported update process. If it cannot install this preview, keep the current version. Never mix files from two builds.
4. **Restart and reopen Plugin Config.** Confirm one Garden bridge, the existing valve, the expected timer ending and the saved manual setting. Check [schedule editing permission](CONFIG.md#allow-schedule-edits) even when you only want to read. Upgrading a reader alone grants no access, but a setting retained from a previous editor can take effect again.
5. **Check status and read the stored program** before considering a change. Confirm the existing schedule and next run independently. If settings, records or the paired valve do not match, stop and follow the [rollback checks](#restore-an-earlier-version). A rollback cannot reverse a timer save.

### If saving the child bridge fails

If you see **UI X reported no Homebridge version** after **Apply draft only**, you can save the draft. If the next screen offers a child bridge, close the tab without saving again. The first setup prompt may have only a **Save** button. Check that the Homebridge service is running and managing this dashboard. Reopen Plugin Config and verify the draft before setting up a child. Leave any existing child or pairing in place.

Homebridge saves the draft and the child bridge in two separate steps. If the second **Save** fails, check what Homebridge kept before doing anything else. Use the steps below only if you started the dashboard separately on a new, unpaired test profile with a saved draft, no linked timer and no Garden child. If Homebridge already manages the dashboard or you have an existing link, pairing or child, preserve the current setup and use [troubleshooting](#troubleshooting-and-rollback). Do not start a second service.

![The Use Child Bridge switch in Homebridge UI X before enabling the child on a new test profile](images/child-switch.png)

1. Stop the standalone dashboard and any separate Homebridge process using this test profile. Back up the profile. Start the normal Homebridge service with the same storage directory and plugins. Sign in with the same account. If the setup wizard returns, stop and check the storage path.
2. Check that the draft is still there and that a child is still missing. Close Plugin Config without saving. On the Garden plugin card, choose **Set Up Child Bridge**. Turn on **Use Child Bridge** and choose **Save** once.
3. Restart as prompted. Check that one Garden child starts and the original draft reopens. If either check fails, stop and review the profile. Leave pairing and valve controls alone.

We reproduced HTTP 500 on the original child Save in an offline standalone dashboard using Homebridge UI X 5.31.0. The dashboard reported no Homebridge version. The same profile under the Homebridge service reported 2.6.0 and saved the child. Two restarts preserved its identity. This test used no Bluetooth adapter, pairing or timer.

### Requirements for schedule changes

Only the installed editor on a compatible Linux Homebridge UI X host offers [timer edits](CONFIG.md#change-the-timer-program). The package includes its own helpers. The offline demo and HOOBS basic form cannot save a program. Treat a full editor loaded by UI X from the installation layout below as capable of changing watering, even if someone copied the files there by hand.

- Use an ordinary UI X account outside the root group. It needs Bluetooth access and must own the private storage directory and `config.json`. Use `/usr/bin/python3` version 3.9 or later with `zoneinfo` and local time zone data for schedule editing.
- Keep the complete package under `node_modules/homebridge-galcon-garden`. Use local paths without symlinks. The installation and storage paths, including their parents, must be owned by root or the UI X account and protected against group and other writes. Shared temporary directories are unsuitable. Keep the path short enough for the local socket.
- Give dashboard access only to trusted operators. Use one enabled, saved **Status only** link with manual watering explicitly off. Restart when prompted and reopen to confirm. This blocks Home’s Start and Stop. To change future watering, [enable schedule editing separately](CONFIG.md#allow-schedule-edits). The earlier reader (`0.3.0-preview.5`) cannot grant editing or resolve an interrupted save. If a previous editor saved permission, check it again after rollback or reinstall. Check the [safety window and recovery procedure](CONFIG.md#remember-a-timer-program) first.

After linking, use [Check schedule editing](CONFIG.md#check-schedule-editing) before changing access. It checks local requirements with manual watering either on or off. The private socket path ending in `.galcon-program/one.sock` must fit in 107 bytes on Linux, including the storage path. Back up the entire profile and resolve outstanding changes before any migration.

If an action is missing or blocked, check the installed version, host, account, storage path and time zone. Keep the original installation and [private schedule records](../SECURITY.md#private-schedule-access) intact. Never elevate the dashboard or relax permissions to force a save.

## Check local access

In the full editor, choose [Check this server](CONFIG.md#check-this-server). If Homebridge runs as another account, check that environment separately. The editor’s permissions may differ from the bridge’s.

### Local check only

From the plugin directory, run the following command. It reads local adapter information and tests socket access without scanning, connecting to a timer or changing radio settings.

~~~sh
/usr/bin/python3 -ISB setup/check_host.py --check-host --json
~~~

Read `result` even if the exit code is zero. Omit `--json` for a plain-language summary.

| Result | Next step |
| --- | --- |
| `check-discovery` | The status socket opened and Linux lists service discovery. Use [direct discovery](#direct-discovery) or guided setup. |
| `selection-needed` | The status socket opened but direct discovery was unavailable. Check the [optional BlueZ route](#optional-bluez-discovery) or [use a second Linux scanner](#use-a-second-linux-scanner). |
| `one-adapter-needed` | Check that exactly one adapter is present at `hci0`. |
| `radio-unavailable` | Check that the adapter supports LE and that both LE and the radio are on. |
| `worker-unavailable` | If `regularAccount` is false, use an ordinary account. Otherwise [check socket access](#if-bluetooth-access-is-blocked). |
| `inspect-unavailable` | Check Linux Bluetooth support and local permissions before looking for the timer. |
| `platform` | Use Linux with Python 3.8 or later. |

### If Bluetooth access is blocked

Stop new setup. Ask the host administrator whether the ordinary account can inspect `hci0` and open an LE L2CAP socket. Share only the result label. BlueZ discovery still requires working status access. Preserve existing bindings, pairings, permissions and services.

## Verify the idle timer

Use **one** setup route. Discovery alone cannot show that a connection works. A radio advertisement cannot establish that the water is off. Compare the complete Bluetooth name with an independent record. Never select by signal strength.

### Guided setup

From the plugin directory in a private interactive Linux terminal, run this command once for a new timer.

~~~sh
node setup/status.cjs --link
~~~

1. Check the host result and any BlueZ prerequisites. Cancel with Control+C if unsure.
2. Type `FIND` within 30 seconds to authorize a 12-second search. Enter your timer’s full identifier within 60 seconds of the list appearing. Stop if the match is uncertain.
3. Verify the identifier again. Type `STATUS`, a space and that exact identifier as prompted. The helper checks the profile, requests status and disconnects. It cannot pair, water or change the program.
4. Wait for **Idle verified**. Copy only the single configuration object after that message into [Private status result](CONFIG.md#link-with-a-terminal-result). Keep manual watering disabled. This step saves nothing.

A single 90-second limit covers the whole guided session, including typing and the Bluetooth reply. A timeout discards the unfinished selection. Start a fresh check only after confirming the timer is idle and available.

### Direct discovery

For a separate two-step check with `check-discovery`, run this command, then [confirm the timer](#confirm-the-timer).

~~~sh
/usr/bin/python3 -ISB setup/find_timer.py --find
~~~

The helper checks local access before showing the search prompt. If it reports that direct discovery is unavailable, keep an existing link. For a new link, follow the instructions for `selection-needed` above.

**If the search ends early**, Garden discards every match. A device with the same identifier could still be missing. Some Linux adapters finish before the full 12 seconds. A shorter search or higher privileges cannot verify a unique match. Use a supported scanner that can complete the search.

### Optional BlueZ discovery

Use this route only for a **new** link after `selection-needed`. A working status socket can coexist with restricted discovery. Keep any existing link intact.

In the full editor choose **Check BlueZ support**. For the same check from a terminal, use the ordinary account that will search.

~~~sh
/usr/bin/python3 -IB setup/bluez_select.py --check-discovery-support
~~~

The command checks the Python libraries first. If they load, it asks the local system bus whether BlueZ is registered. It never starts BlueZ, starts a scan or contacts a timer.

- `bluez-registered` means both prerequisites are present. Only a separate search can check discovery permission and range.
- `bluez-absent` means the libraries loaded and BlueZ is currently unregistered. It may still be installed.
- `bindings-unavailable` means Python could not load the libraries. Registration was not checked.
- An error or no result leaves support unknown. Keep any existing link and repeat **Check this server** when ready.

If a prerequisite is missing, use [a second Linux scanner](#use-a-second-linux-scanner) or ask the host administrator to check the missing component. Keep Homebridge unprivileged.

For a separate import check, this command loads the libraries without contacting the bus or starting discovery.

~~~sh
/usr/bin/python3 -IB setup/bluez_select.py --check-bindings
~~~

- `bindings-ready` means Python loaded Gio and GLib. Confirm BlueZ is already running and discovery is permitted. This check cannot determine range or find a device.
- `bindings-unavailable` or any other result means stop new setup through local BlueZ. Ask the host administrator to check that `/usr/bin/python3` can import `gi` (PyGObject) and load Gio and GLib. Keep Homebridge unprivileged. A missing library does not imply a weak Bluetooth signal.

**If Python support or discovery fails**, check BlueZ registration separately. An existing status link can still work when both prerequisites are missing. On a host with a running system bus and `busctl`, use the same ordinary account. This asks the local bus daemon whether BlueZ is registered without activating BlueZ, scanning or listing devices.

~~~sh
[ -S /run/dbus/system_bus_socket ] &&
  /usr/bin/busctl --address=unix:path=/run/dbus/system_bus_socket \
    --auto-start=no --allow-interactive-authorization=no --no-pager --timeout=2s \
    call org.freedesktop.DBus /org/freedesktop/DBus \
    org.freedesktop.DBus NameHasOwner s org.bluez
~~~

- `b true` means BlueZ is registered right now. Discovery permission and Bluetooth range still need separate checks.
- `b false` means BlueZ is unregistered right now. It may still be installed.
- No output or an error leaves registration unknown.

If registration is missing or unknown, pause local BlueZ setup and ask the host administrator to check the local bus and BlueZ. Leave services unchanged. Confirm both Python support and BlueZ registration before searching.

Use only an idle, disconnected timer that is unpaired and unblocked in BlueZ. If those conditions hold, use one search method. For a separate terminal search, run the following command.

~~~sh
/usr/bin/python3 -IB setup/bluez_select.py --find
~~~

The 12-second search begins when BlueZ confirms startup. An early sighting can still conflict with a later one. In guided setup, startup also counts toward the 90-second limit.

BlueZ can keep nearby device details. The helper requires a fresh record with a matching service, name and stable address. A changed signal level on a cached device is insufficient. Continue to [confirm the timer](#confirm-the-timer).

### Use a second Linux scanner

Use this terminal option for a **new** timer when the bridge reports `selection-needed` and local BlueZ discovery is unavailable. Keep existing links. Both computers need Bluetooth range to the timer. The second computer only finds the timer. The bridge still needs its own working radio and permission to read status.

Prepare two private terminals with the same Garden version, ordinary Linux accounts and synchronized clocks. Use only a scanner you control and an identifier you know independently. Close Galcon BT and check that the valve is idle. Keep the result out of shell commands, chat, logs and shared or synced clipboards.

1. **On the scanner**, [check local access](#local-check-only). Open the [direct discovery](#direct-discovery) command if it reports `check-discovery`. For `selection-needed`, use the [BlueZ discovery](#optional-bluez-discovery) command only after confirming its prerequisites. Wait at the `FIND` prompt.
2. **On the bridge**, run the following from the plugin directory.

~~~sh
node setup/status.cjs --from-scanner
~~~

3. Wait for **Ready for a fresh scan**. Type `FIND` on the scanner. After the full 12-second search, select the exact identifier. Stop if there is any doubt or the search ends early.
4. Paste the single compact line unchanged into the waiting **bridge** prompt and press Return. At the next prompt type `STATUS`, a space and the full identifier from your independent record. Both inputs are hidden. The bridge checks the Bluetooth profile, requests status and disconnects.
5. Only after **Idle verified**, use the resulting configuration in [Private status result](CONFIG.md#link-with-a-terminal-result). Keep manual watering off. Never paste the scanner line into Plugin Config.

Finish the scan, confirmation and idle check within 90 seconds of the bridge prompt. Garden checks the sighting time to the second. A time check cannot prove who made the record. Never reuse or edit it. Press Control+C to cancel. If the window expires with partial input, press Return to discard it as prompted. A new attempt requires a fresh scan. If either host lacks the required access, leave the link unchanged.

### Confirm the timer

When discovery and verification run on the same host, use either separate discovery helper. Type `FIND` when prompted, match the complete identifier independently and enter it within 60 seconds of the list appearing. If there is no unique fresh match, stop. Then run the verification command.

~~~sh
node setup/status.cjs --verify
~~~

Paste the single-line discovery record unchanged and confirm `STATUS` followed by a space and the exact identifier. The selection expires 90 seconds after observation. Copying it does not reset the clock. Use only the configuration following **Idle verified**.

### When setup cannot confirm idle

**Idle could not be verified** can mean a connection problem, watering in progress or a status Garden cannot interpret. A rain pause can also prevent verification. This message alone cannot tell you which happened.

1. Check Bluetooth range and water flow. Keep manual access off. If the timer is watering, let it finish before linking.
2. Connect to the timer in Galcon BT. Check **Rain off** and **Status → Next irrigation**. Keep intentional or unfamiliar pauses in place. You can wait for a pause to end. Only use **Cancel Rain Off** if the pause is yours and you want to end it. If you do, confirm the next irrigation again.
3. Disconnect Galcon BT. Once the timer is idle and any pause has ended, start a fresh check. Plugin Config needs a saved link before it can read Rain off itself.

| Message | Next step |
| --- | --- |
| **Time expired** or **Selection expired** | Wait for the shell prompt. Start over only when ready to verify the identifier. |
| **Bluetooth connection failed** | Close competing apps and check placement. The attempt established no valve state. |
| **Bluetooth profile did not match** | Stop and confirm the device model and firmware. |
| **Garden could not interpret the status** | Check water flow and inspect the timer directly. Keep manual access off. |
| **No settings saved** | Review permissions and the confirmation step. Never substitute a discovery record for verified settings. |

### Read the idle check time

The terminal helper measures startup, connection, profile checks and idle response, excluding discovery and typing. Home display reads have an 8,750 ms budget. A setup check can succeed later. If it reaches that budget, leave manual control off and try a better location. A faster result still needs a [Home check](#check-the-home-tile-after-an-update).

## Save one platform

### Basic settings form

If your host exposes only the schema, use these fields for a new status-only link after **Idle verified**. For HOOBS, the scope is limited to these seven fields. Live setup and saving on HOOBS remain unverified. Keep the verified address and address type together. Cancel if a required field is missing.

| Setting | Field | Initial value |
| --- | --- | --- |
| **Valve name** | `name` | `Garden` |
| **Provisioned Bluetooth address** | `address` | Copy exactly from the verified result |
| **Address type** | `addressType` | Copy the matching type from the same result |
| **Connect to the verified timer for status** | `enabled` | `true` |
| **Allow real manual watering** | `enableControl` | `false` |
| **Default duration in seconds** | `duration` | `60` |
| **Manual watering limit in seconds** | `maximumDuration` | `300` |

Save with the water off. Follow the restart prompt and reopen the settings to confirm the selection.

### Homebridge configuration file

For an isolated test bridge, prepare a private `config.json` in separate storage with a unique identity, private pairing code and unused port. Restrict `plugins` to `["homebridge-galcon-garden"]`. Place the verified status-only object in `platforms`, replacing the [disabled example](../README.md#disabled-configuration) if present.

From the source root, set `GARDEN_TEST_STORAGE` to the absolute path of that test storage directory. This command starts a live bridge in the foreground. It leaves the rest of the system’s services alone.

~~~sh
homebridge --strict-plugin-resolution -P "$PWD" -U "${GARDEN_TEST_STORAGE:?Set the private test storage path first}"
~~~

Keep the terminal and pairing code private. Leave the process running for verification.

### If Plugin Config is missing or blank

**HOOBS.** If **Plugin Configuration** shows only a heading, return to **Dashboard** without saving. Check whether the bridge is running and lists the plugin. A [blank pane](RELEASE.md#hoobs-configuration) can occur before Garden loads. Keep the existing link and pairing. Skip discovery and avoid adding a second bridge.

**Homebridge UI X.** Open **Plugins → Galcon Garden → Plugin Actions → Plugin Config**. If the editor is missing, check that Homebridge and UI X use the same plugin and storage paths. For a new link on a host that only shows a [basic form](#basic-settings-form), follow the status-only setup above.

## Check the Home tile after an update

Use the existing pairing. Pair a new bridge once using its own private Home code. Keep the valve idle throughout these checks.

1. Look for a current **Timer reports idle. Bluetooth connected.** message after startup and verify the water is off. An earlier message cannot establish the present state.
2. Close Home on all clients for at least three minutes. Reopen the paired client and watch the overview for 45 seconds before opening the tile.
3. Repeat after another three minutes away. Check the valve details after the second visit. Record any warning, including one that clears on its own.
4. For a new setup, leave manual access disabled if either visit shows **No Response** or the readings disagree. Otherwise, consider a [supervised manual test](CONFIG.md#enable-manual-watering).

If the overview shows **Off** straight away, give it time to refresh. That first value can be cached. In [two checks on a paired Mac](RELEASE.md#apple-home-availability), one visit briefly changed from **Off** to **Updating** and **No Response** before returning to **Off**. Keep the valve idle while you watch. Check the bridge log for a fresh reading before using any controls.

## Troubleshooting and rollback

**If a command times out, check the water immediately.** Never repeat an uncertain Start. Use the local shutoff if water continues after Stop. Disconnecting the bridge cannot close a valve.

A fresh bridge reading and an unavailable Home tile can coexist. Check Bluetooth placement and the network separately. Keep the pairing and see [Apple Home limitations](RELEASE.md#apple-home-availability). Avoid starting water to diagnose reception.

### When Home shows No Response

Check actual flow first. Leave the valve controls alone while investigating and keep the pairing.

If the first read times out, leave the overview open for a minute. Garden can make [one more connection attempt](RELEASE.md#when-bluetooth-drops-before-discovery) for a controller that is still listening. Opening details can request a separate reading. If the warning persists, check the connection before using the valve. An earlier Off display may be out of date.

1. Try the usual dashboard from the phone’s home Wi-Fi. If a computer also has Ethernet, its working dashboard can use a different path. If the phone cannot load the page, confirm the server has power and check wireless access to it before changing the plugin. A dashboard timeout alone cannot identify a Bluetooth problem.
2. If the dashboard loads, check that the Garden child bridge is running. A working dashboard alone cannot confirm that the child is responding.
3. With a saved status-only link, [check the timer response](CONFIG.md#check-timer-response). Keep existing Stop access if manual watering is already enabled. Check the logs below instead of changing permissions to run a test.
4. Once service returns, check the Home overview before opening details. Details can request a fresh reading. A cached **Off** or a warning with an elapsed time cannot confirm the valve’s current state.

| What Garden reports | What to check |
| --- | --- |
| **Timer reports a countdown** | [Check which run is active](CONFIG.md#when-home-shows-a-countdown). Home may show activity while manual commands are blocked. |
| **Timer reports no watering** | Home can show **Off** after two matching readings during a possible pause. [Check Rain off](CONFIG.md#check-rain-off) in the editor and verify the pause in Galcon BT. A listed next start can remain visible. |
| **Timer may be paused** | Check Rain off and the next irrigation in Galcon BT. Leave an existing pause in place. A single report cannot tell you when it ends. |
| **Timer state unrecognized** | The reader got a reply but could not confirm idle or manual watering. Check the current program and Rain off in Galcon BT. A countdown alone cannot identify the kind of run. |
| **Timer status malformed** | The reply failed a format check. Verify the model and current state in Galcon BT. If this recurs, report the message and software versions privately. |
| **Check Bluetooth range** | Garden lacks a verified reading. Close Galcon BT, then check reception from the Linux bridge itself. A nearby phone can have a different signal. |

Disconnect Galcon BT after checking. In Homebridge debug mode, look for **Garden display**. One line can cover several fields that Home requested together. If the worker failed to open, the line can identify what happened on the last attempt.

| Debug message | Next step |
| --- | --- |
| **Connection failed before discovery** | The bridge could not establish the link. Close Galcon BT and check the bridge’s Bluetooth range. |
| **Connection deadline reached** | The connection took too long. Check the adapter and placement before testing again. |
| **Profile read refused** | The connected device returned an error during profile discovery. Check the saved timer and model. Leave pairing in place. |
| **Bluetooth profile mismatch** | The timer’s services or characteristics did not match the supported model. Check compatibility before enabling control. |
| **Worker account check failed** | Verify that the service runs under an ordinary account without effective or permitted Linux capabilities. Do not run the bridge as root. |

**First display budget elapsed** means the first request ran out of time. A message can appear later if the worker was still busy. **Unavailable** alone does not identify a cause. The timing describes the bridge’s work and cannot show whether Home received an update. Repeated messages are limited, so a missing line proves little. Keep logs private.

### Restore an earlier version

Before updating or rolling back, verify idle and actual shutoff. Resolve any [interrupted save](CONFIG.md#verify-an-interrupted-save) on the original installation first. Preserve the current `.galcon-program` directory and journal. Older helpers may reject newer receipts. In particular, earlier editors cannot read the history once verification records a separate `restored` outcome. Keep a compatible editor for that installation. Rolling back software cannot restore a timer program.

Stop only the test process. Restore the complete matched package, configuration, pairing and cache from the same backup without overwriting the current schedule records. Mixing worker versions can prevent commands, including Stop. Recheck status and the active program before granting manual access.

For [routine help](../CONTRIBUTING.md#report-a-problem), share the step, sanitized result label and software versions. Keep identifiers, schedule, location, raw logs, backups and Home codes private. Follow [private security reporting](../SECURITY.md#report-a-concern-privately) for sensitive concerns.
