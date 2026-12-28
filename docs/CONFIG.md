# Galcon Garden in Plugin Config

Use the full Homebridge UI X editor to link one GL7001A, check its status and plan watering. The Linux Homebridge server or compatible HOOBS box needs Bluetooth LE within direct range of the timer.

Opening the editor does not operate the valve. **Saving manual permission lets Home control real water after restart.** Plan and weather controls cannot rewrite a timer program.

[Link a timer](#link-a-timer-for-status) · [Read a program](#read-the-stored-program) · [Plan a draft](#plan-a-weekly-or-cyclic-draft) · [Manual watering](#enable-manual-watering)

## Practice offline

Open `demo/Galcon-Plugin-Config.html` from the extracted source. Choose **Try first setup** → **Fill sample result** to practice a new link. Alternatively, use **Reset to linked timer** to try settings for an existing sample. **Save in preview** keeps changes only in that tab until reload. The [setup simulator](../README.md#try-the-editor-offline) also lets you practice Start and Stop without a radio.

## Open the editor

1. Open **Plugins → Galcon Garden → Plugin Actions → Plugin Config** in Homebridge UI X. Use one settings window. Check that the Linux host meets the [setup requirements](INSTALL.md#prepare-the-bridge).
2. A new configuration shows **Plan a draft or link a timer**. For an existing link, check **Saved timer ending** against your private record. A suffix alone cannot verify identity.
3. **Apply to Homebridge** stages an edit. Review it in the host, choose **Save**, follow any restart prompt and reopen the editor to confirm. If settings changed elsewhere, cancel and reopen before editing.

On a new server, Homebridge may ask you to save a child bridge after you save a draft. If Plugin Config says **UI X reported no Homebridge version**, you can still save the draft. If a child bridge prompt follows, close the tab without saving again and [check the Homebridge service](INSTALL.md#if-saving-the-child-bridge-fails). If that second Save fails, [check the saved draft and child separately](INSTALL.md#if-saving-the-child-bridge-fails).

If the page is [blank or missing](INSTALL.md#if-plugin-config-is-missing-or-blank), keep existing settings and pairing. A basic form or embedded view may omit file controls, live checks or external links. The source demo cannot connect to a real timer.

## Link a timer for status

Do this once for a **new** link. Use the bridge in its final location. Confirm actual shutoff and stay clear of scheduled runs. Disconnect Galcon BT and other clients. The Linux editor account needs local Bluetooth access and ownership of the private Homebridge configuration file.

### Check this server

Before pasting anything, choose **Check this server**. This tests local adapter and socket access for the editor account. It cannot discover the timer or measure range. If access fails, check the [result labels](INSTALL.md#local-check-only).

If the editor offers **Check BlueZ support**, choose it before entering a timer name. Linux has restricted direct discovery. This extra check loads the Python libraries and, if available, asks the local system bus whether the Bluetooth service is registered. It never starts a service, scans or contacts a timer.

- **BlueZ is registered and the libraries loaded.** Continue to [Link in Plugin Config](#link-in-plugin-config). Only a separate search can test discovery permission and range.
- **The service is unregistered or the libraries are unavailable.** Keep existing links. For a new link open **Use a second Linux scanner** in the editor or ask the host administrator to check [BlueZ and its Python bindings](INSTALL.md#optional-bluez-discovery). After a fix choose **Check this server** again.
- **BlueZ support could not be confirmed.** Leave the link unchanged. Try **Check this server** again when ready. A timeout does not tell you which prerequisite is missing.

Guided terminal setup on the same account also requires discovery access. An existing link may still work. Keep the editor unprivileged. If using [a second Linux scanner](INSTALL.md#use-a-second-linux-scanner), enter the scanner line only in the bridge terminal. Paste only the final private status result into the editor.

![Sample setup after a local Bluetooth check, with an empty name field and manual access unavailable](images/link-timer.png)

### Link in Plugin Config

1. Leave **Private status result** empty. Independently verify the timer’s full Bluetooth name. Enter `GL7001A--` followed by its seven hexadecimal characters, including both dashes in the prefix. A nickname or address suffix is insufficient.
2. Choose **Find and check idle** once. Allow 90 seconds. The server checks access, scans for 12 seconds, connects to a unique fresh match and requests status. With BlueZ the 12 seconds begin after the service confirms startup. BlueZ may retain nearby device details.
3. Continue only after **Idle verified**. Check the displayed address ending. Choose **Discard this link** if uncertain. For a slow check, [review placement](INSTALL.md#read-the-idle-check-time) before considering control.
4. Keep **Refresh status over Bluetooth** on and **Allow manual watering** off. Enter a short valve name and verify **Status only**. Apply within five minutes, then save and follow the host’s restart prompt.
5. Reopen the editor to check the saved selection. [Verify Home twice](INSTALL.md#check-the-home-tile-after-an-update) before considering manual access.

A missing match, busy timer or expired selection leaves the link unverified. If idle is unverified, [check the connection and Rain off in Galcon BT](INSTALL.md#when-setup-cannot-confirm-idle). Do not reuse an expired selection.

### Link with a terminal result

Complete [guided setup](INSTALL.md#guided-setup) in a private terminal. If the bridge reports `selection-needed` and local BlueZ discovery is unavailable, you can [use a second Linux scanner](INSTALL.md#use-a-second-linux-scanner) for a new link. The bridge must still verify idle. Paste only the JSON object following **Idle verified** into **Private status result**. Compare **New timer ending** with the final two address groups in that result. Check status-only settings and complete steps 4–5 above.

The editor checks the format of a pasted result. It cannot verify which valve you meant. Never paste a discovery record, password, pairing code or another person’s settings. If you pasted the wrong result, clear it or cancel before saving.

## Check timer response

On a saved status-only link, keep the valve idle and close Home and Galcon BT. Choose **Check timer response → Time one idle check**. A confirmed idle result includes the elapsed server check time. This measures an entire check, including helper overhead. It cannot predict the next Home response or establish signal strength.

Garden’s display budget is 8,750 ms. If the check reaches that limit, keep manual control disabled and review [bridge placement](INSTALL.md#check-the-bridge-location). A failed check leaves the state unknown. Never infer idle from a missing response.

## Check Rain off

The installed Linux Homebridge UI X editor can check a saved GL7001A with **Status only** or manual access. The basic HOOBS form and the sample page do not offer this check.

1. Wait until irrigation is off, close Galcon BT and leave the timer free. A check briefly uses Bluetooth and may delay other controls. If water starts, use Stop immediately where available. With **Status only**, Home cannot stop the run. Use the local shutoff.
2. Open **Check Rain off** and choose **Read rain status once**. Garden requests a status refresh and compares two readings. It sends no forecast request, program change or watering command.
3. **No pause signal in this check** means the two readings matched the ordinary idle pattern. For any other value, check **Rain off**, the **Until** date if shown and **Status → Next irrigation** in the connected app. The indicator is a number from the status report. Its meaning in days is unknown. A zero alone cannot confirm that irrigation will resume.
4. The result clears after at most one minute or when you close the section. A new check retires previous timer comparisons and their weather advice. Read the program again for new advice. If the editor asks you to reopen settings, close without saving and reopen before applying anything.

A nonzero indicator puts rain advice on hold in both Weekly and Cyclic, even if you have only a draft. The warning stays in this editor after the result clears. If the next reading is zero, **Rain advice is still on hold** explains why. A zero by itself cannot lift it. Check Galcon BT, leave any intended pause in place and disconnect. When the timer is idle, open **Program on the timer** and choose **Read stored program**. Keep the section visible until the reading finishes. Review any differences before using the forecast.

The [weather guide](WEATHER.md#check-pause-coverage) explains how to assess other starts during a pause. Garden leaves setting and cancelling the pause to the connected app.

![An example with two matching simulated readings. Indicator 7 prompts a check in Galcon BT.](images/rain-status.png)

## Read the stored program

A saved, enabled link can show a supported pattern even with manual access enabled. **Keep existing Stop access.** Use this check only when idle and nobody is about to run water. The reader briefly occupies Bluetooth. Closing a panel can hide a result while the check finishes.

Use one installation for the bridge and editor. A running bridge may still use an older copy after an update. If the reader [detects a busy bridge](../SECURITY.md#how-garden-detects-a-busy-bridge), it yields without retrying. A busy message can also mean that Linux limited access to the lock information. Leave permissions alone and wait for the bridge to finish.

Wait for updates to finish before reading. If an update interrupts a check, close the editor, confirm that the bridge is back and the timer is idle, then reopen the editor for a fresh reading.

1. Disconnect other timer apps. Open **Program on the timer** and choose **Read stored program** once. Allow up to 55 seconds.
2. Leave the editor open. If the connection drops before the first Bluetooth request, Garden can try connecting once more. Each attempt has up to 13 seconds. The two attempts and the pause between them share an 18-second limit.
3. Garden sends one status refresh. If the timer reports idle, Garden reads the program twice. When those samples match, Garden reads status again without another refresh. Both status replies must indicate idle. If the final check fails, Garden discards the samples.
4. Compare the [recognized fields](PROGRAM.md#what-the-reader-recognizes) with Galcon BT. The stored delay cannot establish the next actual watering date. Close the section to clear the snapshot.

If you see **No status request was sent**, Garden could not confirm a Bluetooth connection to the timer in time. Check that Galcon BT has disconnected and that the Homebridge server is within Bluetooth range. A working dashboard confirms the network connection to the server. The Bluetooth link from the server to the timer is separate. The failed check cannot confirm a program or clear an earlier rain warning.

If you see **Could not confirm idle** with a reminder to check **Rain off**, the editor withholds rain recommendations and projected restart times for both drafts. Closing the program panel, discarding a comparison or checking just one field leaves the warning in place. You can still edit the drafts and see available hourly weather.

1. Connect Galcon BT. Check **Rain off** and **Status → Next irrigation**. The warning alone cannot confirm a pause or its end time. Leave any intended pause in place.
2. Disconnect the app. When the timer is idle, select **Read stored program** on the same link. Keep the section visible and the draft unchanged until the check finishes.
3. Review any difference between the new reading and your draft. This warning belongs to the open editor. Reopening settings does not verify the timer.

With **Allow manual watering** enabled, this panel is read-only. You can check the program and keep Stop available in Home. **Review as draft** appears only on a saved **Status only** link.

![Fictional Weekly reading with manual watering enabled. Start 4 runs at 06:37 on Monday, Wednesday and Friday for 24 minutes.](images/weekly-view.png)

### Copy a reading to the planner

This requires a saved **Status only** link. First choose the garden time zone in the planner. After a successful read, select **Review as draft**. Check the selected days, numbered start, duration or projected first date. Within five minutes of starting the read, choose **Replace preview** or cancel.

![Simulated Cyclic reading with an assumed first date and a separate confirmation before replacing the preview](images/stored-program.png)

Replacing the preview resets both planner tabs, copies only the selected program, clears the forecast and turns rain advice off. The saved draft and the timer stay unchanged. A conflicting reading can leave a warning even after closing the panel. Resolve it before relying on advice.

### Compare a forecast with the stored program

Match the draft to the timer’s active program, including the time zone and numbered start. Choose **Ready and idle**, enable **Rain advice** and [request or open a forecast](WEATHER.md#check-a-real-forecast-once). While idle, select **Read stored program**. The comparison applies to the first estimated start and uses the forecast already in this window.

**If a newer reading shows a different program type**, Garden holds the earlier comparison. For example, after you compare a Weekly draft, a Cyclic reading can make that Weekly start show **Review**. Choose the active program, check the draft and read the timer again. A day count alone cannot clear a conflict. **Continue with draft only** dismisses the warning for that tab and leaves the timer unchanged.

**If the rain advice disappears**, check the first start in the planner. A forecast must still be within its two-hour limit when watering starts. If the planner shows **Recheck**, get a fresh forecast closer to the start, then read the stored program again. You can still see the original program without the advice.

**What if I skipped just this run?** When the first matching Weekly or Cyclic start meets the threshold, look for **Preview only**. This separate example asks whether a pause ending one minute after the planned finish would cover just that start. The time you enter under **Check pause coverage** applies only to the draft below. If the timing is unclear, the preview stays hidden.

For **Cyclic**, check the assumed first date in the garden time zone against **Next irrigation** in Galcon BT. Garden projects the following start from the same local time and interval. Only the first start has a weather check here. A stored delay cannot confirm when the timer will run or how it resumes after a pause. Read again after local midnight.

In the sample below, Friday’s 24-minute run would finish at 07:01. A pause ending at 07:02 would leave Monday’s 06:37 start outside it. Garden checked the forecast for Friday only. The example assumes a pause ending at that precise minute. Check which options your timer supports. Garden sends no pause.

![Sample Friday forecast, projected pause end and following Monday start in UTC](images/program-rain.png)

Look for **Weather by Open-Meteo** below the comparison. Garden calculates the rainfall total and the advice. The links open the provider and [data license](https://creativecommons.org/licenses/by/4.0/). This screenshot uses a simulated program and forecast file. Before a real lookup, [check what sharing an area sends to the provider](WEATHER.md#what-leaves-your-device).

A mismatch, clock change, stale forecast or missing coverage can prevent a result. The comparison clears after at most five minutes, at the start time or when you leave or edit the plan. It cannot pause a timer.

**If Galcon BT shows an Until date without a time**, choose **Check pause coverage → Days or date · no time**. The forecast stays visible, but the stored program card hides the example end time and the claim that only one start would be skipped. You can still review the next draft starts. [Check the pause in the connected app](WEATHER.md#check-pause-coverage) before relying on the next irrigation.

## Read time left once

Keep your current permissions. A saved, enabled timer supports this check in both **Status only** and **Manual** modes. Never start a run to diagnose a display problem.

**Need to stop watering?** Don’t wait for the reading. Use **Stop** immediately if available. In **Status only**, Home cannot stop watering. Use the local shutoff if Stop is unavailable or water keeps flowing.

1. During an existing supervised run, open **Time left on a run**. The Bluetooth check can delay controls and cannot verify flow. A result can take up to 55 seconds.
2. Choose **Read time left once**. Garden requests one status update. If the timer reports a countdown, the number shows how much time it reported at the check.
3. Close the section to clear the result. With manual access, the display expires one minute after the click or sooner for a shorter reading. Garden checks for expiry again when you return to the page. A blank or expired result does not mean the valve closed.

![A simulated fixed snapshot of time remaining with the type of run still unconfirmed](images/time-left.png)

The snapshot stays fixed. **Unconfirmed** means Garden could read the time but could not identify the type of run. Check flow independently and keep the local shutoff accessible. The reading never starts, extends or stops a run.

## Plan a weekly or cyclic draft

Open **Programs & rain · Preview** and select the time zone. Choose [Weekly](PROGRAM.md#weekly) for selected weekdays or [Cyclic](PROGRAM.md#cyclic) for an interval. Compare the next three starts and check for overlaps or clock changes. Keep the timer’s existing program in place while you explore.

### Read Weekly from the timer

For an idle, saved status-only timer with one enabled Weekly start, choose **Import Weekly estimate → Read Weekly from timer**. Disconnect competing apps first. Compare the selected days, start position, clock time and minutes with Galcon BT. **Use as preview** is a separate choice. The initial check uses cached status.

### Check a Cyclic day interval

Only if the timer already uses **Cyclic** in **Days**, open the Cyclic draft on a saved status-only link. Enable **Repeat every** and **Start at**. Choose a supported interval in days. Open **Check day interval on timer**, confirm the unit and choose **Read day interval**. Compare the interval, delay, time and minutes. An identical stored delay can still project the wrong first day.

### Request status first

If the cached reading is inconclusive, confirm idle independently and open **Request status first** in the appropriate section. Choose **Refresh status and read Weekly** or **Refresh status and read days**. Allow up to 55 seconds. The helper can send one Bluetooth session request before comparing the two program reads. Both the cached and refreshed paths check for idle before and after matching samples. The timer can still return stale values.

### Check weather here

In the full Homebridge UI X editor, [check the linked timer before a forecast](WEATHER.md#in-homebridge-ui-x) to avoid sharing an area when the stored program differs from the draft. For a forecast without Bluetooth, choose **Draft only** when both actions are shown. Neither action changes the program.

For offline practice, choose **Ready and idle → Rain advice → Mixed week** under the sample forecast. Review [pause coverage](WEATHER.md#check-pause-coverage) before treating one recommendation as relevant to another start.

### Store or remove a draft

| When applying to Homebridge | Effect after Save |
| --- | --- |
| **Store this draft with the plugin** | Save one selected plan, time zone and rain rules, replacing any earlier draft. |
| **Do not store a draft** | Save other settings without adding a draft. |
| **Keep the stored draft unchanged** | Keep the existing draft while saving other settings. |
| **Remove the stored draft** | Remove the active configuration’s draft. Downloads and backups remain separate. |

Resolve unsaved edits or pending file reads first. With a linked timer, use **Apply to Homebridge**. Without one, use **Apply draft only** or **Apply draft removal**. Save in the host and reopen to check. Treat draft and comparison files as private.

## Enable manual watering

**This permission allows real water to flow.** Begin with a verified status-only setup and [two reliable Home visits](INSTALL.md#check-the-home-tile-after-an-update). Stay beside the idle valve with a working local shutoff. Disable competing automations.

1. Select **Allow manual watering**. For a one-minute trial, set both **Maximum per run** and **Default duration** to **1 min**. The default sets the starting value after a restart. The plugin rejects requests above the maximum, even if Home remembers a longer time.
2. Confirm the intended timer and permission after setting the times. Review the preview above **Apply to Homebridge**. Reconfirm whenever saving with manual access, including draft edits. Limits over five minutes need an additional experimental-use confirmation.
3. Apply, save and restart as prompted. Reopen Plugin Config and verify both one-minute values. Wait for fresh status. In Home, check **Enable Zone** separately. Select a one-minute **Default Run Time**, reopen it and verify the value before tapping **On** once.
4. Verify actual flow and automatic shutoff. If testing early Stop, use **Off** on a separate supervised manual run. If a command times out, check the water immediately. **Never repeat an uncertain Start.** Use the local shutoff if flow continues.

**If the log says the Bluetooth worker could not confirm the manual limit**, Garden did not send Start. Check the valve and water flow first. When idle, verify **Maximum per run**, check that the installed plugin files belong to the same build and restart the affected bridge. Wait for fresh status before considering another run. This check applies only to Start. The usual manual access and valve status checks still apply to Stop.

**Check early Stop separately.** On that second run, watch for decreasing time left if Home displays it. Tap **Off** while time remains. Confirm that water stops before the minute ends. An **Off** reading after the full minute cannot tell you whether Stop worked or the timer expired. See [what the timer and Homebridge reported](RELEASE.md#one-minute-test-on-a-real-timer).

The example below shows the initial five-minute maximum. Lower it before the one-minute trial. This setting only limits manual starts through the plugin. A stored timer program keeps its own duration.

![Sample manual access settings before confirming the intended timer](images/manual-control.png)

**Enable Zone** gates new manual starts. Switching it off does not end a run or suspend a program. With manual permission, Garden still accepts Stop for a recognized manual run while the zone is disabled. Some clients hide disabled controls.

### If Homebridge restarts during watering

A restart leaves the timer in charge. Check the water directly if the tile looks wrong. If you need to stop the flow, use **Off** and confirm the result. Use the local shutoff if needed. Never repeat an uncertain Start.

If the first reading on a restored valve shows 60 seconds or less of manual watering, Garden can keep checking while a HomeKit client listens for activity. This requires manual access and the same Bluetooth connection. Garden reports Off only after the timer confirms idle. If the connection drops or the client subscribes late, open the valve details to request a fresh reading.

### Restoring manual access

If the bridge has seen you remove manual access, turning it back on in settings leaves **Enable Zone** off in Home. This also applies after turning Bluetooth off on a previously controlled valve. Check the saved timer, limits and fresh idle status. If you intend to restore Start, turn on **Enable Zone** in Home as a separate step. This action starts no water. A new status-only link keeps its zone setting on the first grant.

### Return to status only

Verify the water has stopped first. Leave status refresh checked and clear **Allow manual watering**. Check **Status only**, apply, save and restart as prompted. Verify the saved setting. This removes both Start and Stop. No configuration change closes an open valve.

Close old settings windows before saving. An older window can overwrite the bridge configuration. Verify that the bridge restarted with manual access off. The extra [protection against stale settings](../SECURITY.md#old-settings-windows) depends on that restart and the saved valve cache.
