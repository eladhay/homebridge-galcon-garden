# Galcon Garden in Plugin Config

Use the full Homebridge UI X editor to link one GL7001A, check its status and plan watering. The Linux Homebridge server or compatible HOOBS box needs Bluetooth LE within direct range of the timer.

Opening the editor does not operate the valve. **Saving manual permission lets Home control real water after restart.** With manual permission off and [schedule editing enabled](#allow-schedule-edits), the installed editor offers a separate, experimental **Save to timer** action on [supported Linux installations](INSTALL.md#requirements-for-schedule-changes). It can change future watering. Saving a draft and checking the weather leave the timer unchanged.

[Link a timer](#link-a-timer-for-status) · [Read a program](#read-the-stored-program) · [Plan a draft](#plan-a-weekly-or-cyclic-draft) · [Change a program](#change-the-timer-program) · [Check a save](#verify-an-interrupted-save) · [Manual watering](#enable-manual-watering)

## Practice offline

Open `demo/Galcon-Plugin-Config.html` from the extracted source. Choose **Try first setup** → **Fill sample result** to practice a new link. Alternatively, use **Reset to linked timer** to try settings for an existing sample. **Save in preview** keeps changes only in that tab until reload. The [setup simulator](../README.md#try-the-editor-offline) also lets you practice Start and Stop without a radio.

## Open the editor

1. Open **Plugins → Galcon Garden → Plugin Actions → Plugin Config** in Homebridge UI X. Use one settings window. Check that the Linux host meets the [setup requirements](INSTALL.md#prepare-the-bridge).
2. A new configuration shows **Plan a draft or link a timer**. For an existing link, check **Saved timer ending** against your private record. A suffix alone cannot verify identity.
3. **Apply to Homebridge** stages an edit. Review it in the host, choose **Save**, follow any restart prompt and reopen the editor to confirm. If settings changed elsewhere, cancel and reopen before editing.

On a new server, Homebridge may ask you to save a child bridge after you save a draft. If Plugin Config says **UI X reported no Homebridge version**, you can still save the draft. If a child bridge prompt follows, close the tab without saving again and [check the Homebridge service](INSTALL.md#if-saving-the-child-bridge-fails). If that second Save fails, [check the saved draft and child separately](INSTALL.md#if-saving-the-child-bridge-fails).

If you pressed **Save to timer**, the program may already have changed. Leave the profile and pairing in place. [Verify the interrupted save](#verify-an-interrupted-save) before considering any further changes. Never send another Save to check whether the first one worked.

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

![The status-only editor reports an unconfirmed idle check and directs you to the dashboard](images/timer-response.png)

- **No result from the settings service** means the editor could not confirm the outcome. Check the [dashboard and Garden bridge](INSTALL.md#when-home-shows-no-response) first.
- **Bluetooth could not connect** means the server confirmed that the connection failed before sending a status request. Disconnect other timer apps and check direct Bluetooth range.

Closing the panel or leaving the page clears the result. A pending check may still finish on the server. Returning to the page does not start another check.

## Check Rain off

If the timer has an intentional pause, leave it in place. On a tested controller, Galcon BT continued to list the scheduled start while **Rain Off** showed an end date. Neither display confirms whether the valve will open. In [one field trial](RELEASE.md#one-day-rain-off), the indicator cleared near local midnight. Keep the date-only option in the planner unless you have an independently verified end time.

When the bridge gets two matching inactive readings with the same indicator seen in the one-day or two-day pause checks, Home can show **Off**. The log says **Timer reports no watering. Check Rain off in Galcon BT.** A single nonzero indicator cannot clear a warning. Changing or conflicting readings can still leave Home unavailable.

A pause reading cannot start watering, confirm Stop, or authorize a program change. After cancelling a known pause in the app, an earlier control value can persist and block a manual Start. Check the app and wait for a fresh status. Never repeat an uncertain command.

If [Check weather here](WEATHER.md#review-the-saved-plan-before-sharing-weather) asks you to check Rain off, it has stopped the saved review. Follow the checks below before starting a new one.

The installed Linux Homebridge UI X editor can check a saved GL7001A with **Status only** or manual access. The basic HOOBS form and the sample page do not offer this check.

1. Wait until irrigation is off, close Galcon BT and leave the timer free. A check briefly uses Bluetooth and may delay other controls. If water starts, use Stop immediately where available. With **Status only**, Home cannot stop the run. Use the local shutoff.
2. Open **Check Rain off** and choose **Read rain status once**. If a program check could not confirm idle, **Show Rain off check** opens this section without starting a new reading. Garden requests a status refresh and compares two readings. It sends no forecast request, program change or watering command.
3. **No pause signal in this check** means the two readings matched the ordinary idle pattern. For any other value, check **Rain off**, the **Until** date if shown and **Status → Next irrigation** in the connected app. The indicator is a number from the status report. Its meaning in days is unknown. A zero alone cannot confirm that irrigation will resume.
4. The result clears after at most one minute or when you close the section. A new check retires previous timer comparisons and their weather advice. Read the program again for new advice. If the editor asks you to reopen settings, close without saving and reopen before applying anything.

![Two simulated readings agree on indicator 7. Check Rain off in Galcon BT before changing anything. The value does not establish the length of a pause.](images/rain-status.png)

**Bluetooth connection unavailable** means the server could not confirm a connection before sending a status request. Check the server’s proximity to the timer and disconnect Galcon BT if needed. **Rain status unavailable** leaves the result unknown. Neither message confirms a pause or lifts an existing warning.

A nonzero indicator puts rain advice on hold in both Weekly and Cyclic, even if you have only a draft. The warning stays in this editor after the result clears. If the next reading is zero, **Rain advice is still on hold** explains why. A zero by itself cannot lift it. Check Galcon BT, leave any intended pause in place and disconnect. When the timer is idle, select **Show stored program check** or open **Program on the timer**. This takes you to **Read stored program**. Choose that button to start the new check. Keep the section visible until the reading finishes. Review any differences before using the forecast.

**Home can show Off while Rain Off is active.** Garden needs two matching readings with the valve inactive. The Home tile does not tell you when the pause will end. In a [paired Mac test](RELEASE.md#cold-visits-with-and-without-rain-off), the valve returned to Off after briefly showing Updating. If **No Response** persists, [check the connection](INSTALL.md#when-home-shows-no-response) before attempting any manual start.

The [weather guide](WEATHER.md#check-pause-coverage) explains how to assess other starts during a pause. Garden leaves setting and cancelling the pause to the connected app.

## Read the stored program

A saved, enabled link can show a supported pattern even with manual access enabled. **Keep existing Stop access.** Use this check only when idle and nobody is about to run water. The reader briefly occupies Bluetooth. Closing a panel can hide a result while the check finishes.

Use one installation for the bridge and editor. A running bridge may still use an older copy after an update. If the reader [detects a busy bridge](../SECURITY.md#how-garden-detects-a-busy-bridge), it yields without retrying. A busy message can also mean that Linux limited access to the lock information. Leave permissions alone and wait for the bridge to finish.

Wait for updates to finish before reading. If an update interrupts a check, close the editor, confirm that the bridge is back and the timer is idle, then reopen the editor for a fresh reading.

1. Disconnect other timer apps. Open **Program on the timer** and choose **Read stored program** once. Allow up to 55 seconds.
2. Leave the editor open. If the connection drops before the first Bluetooth request, Garden can try connecting once more. Each attempt has up to 13 seconds. The two attempts and the pause between them share an 18-second limit.
3. Garden sends one status refresh. If the timer reports idle, Garden reads the program twice. When those samples match, Garden reads status again without another refresh. Both status replies must indicate idle. If the final check fails, Garden discards the samples.
4. Compare the [recognized fields](PROGRAM.md#what-the-reader-recognizes) with Galcon BT. The stored delay cannot establish the next actual watering date. Close the section to clear the snapshot.

If you see **Start In 3** after a one-minute Cyclic run, check **Status → Next irrigation** in Galcon BT. Confirm the active mode and interval unit. The counter can change even when you leave the settings alone. Garden does not calculate a new date, offer a copy or edit, or use this result for rain advice.

If you see **No status request was sent**, the reader could not confirm a connection in time. Disconnect Galcon BT if it is connected. Check [Bluetooth range from the server](INSTALL.md) and wait until the valve is idle before starting a fresh check. A phone that can reach the timer does not confirm that the server can reach it. This message says nothing about the valve’s current state.

If you see **Could not confirm idle** with a reminder to check **Rain off**, the editor withholds rain recommendations and projected restart times for both drafts. Closing the program panel, discarding a comparison or checking just one field leaves the warning in place. You can still edit the drafts and see available hourly weather.

1. Connect Galcon BT. Check **Rain off** and **Status → Next irrigation**. The warning alone cannot confirm a pause or its end time. Leave any intended pause in place.
2. Disconnect the app. When the timer is idle, select **Read stored program** on the same link. Keep the section visible and the draft unchanged until the check finishes.
3. Review any difference between the new reading and your draft. This warning belongs to the open editor. Reopening settings does not verify the timer.

With **Allow manual watering** enabled, this panel is read-only. You can check the program and keep Stop available in Home. Where offered, select **Original start hour** and **Find remembered plans** to compare displayed fields with private copies on this server. Lookup alone uses no Bluetooth. **Review as draft** appears only on a saved **Status only** link.

![Fictional Weekly reading with manual watering enabled. Start 4 runs at 06:37 on Monday, Wednesday and Friday for 24 minutes.](images/weekly-view.png)

### Copy a reading to the planner

This requires a saved **Status only** link. First choose the garden time zone in the planner. After a successful read, select **Review as draft**. Check the selected days, numbered start, duration or projected first date. Within five minutes of starting the read, choose **Replace preview** or cancel.

![Simulated Cyclic reading with an assumed first date and a separate confirmation before replacing the preview](images/stored-program.png)

Replacing the preview resets both planner tabs, copies only the selected program, clears the forecast and turns rain advice off. The saved draft and the timer stay unchanged. A conflicting reading can leave a warning even after closing the panel. Resolve it before relying on advice.

### Compare a forecast with the stored program

**Need to close Plugin Config?** The [Linux terminal check](WEATHER.md#check-a-saved-plan-with-plugin-config-closed) uses the saved plan and a separate source checkout. It requires **Status only**. If you use manual control, keep the editor open and use the steps below.

**Before sharing an area**, you can choose [Check timer, then weather](WEATHER.md#check-the-linked-timer-first) in the installed editor. This optional Bluetooth check requires a matching program and idle readings before the forecast request. For a forecast already in the editor, use the steps below.

Match the draft to the timer’s active program, including the time zone and numbered start. Choose **Ready and idle**, enable **Rain advice** and [request or open a forecast](WEATHER.md#check-a-real-forecast-once). While idle, select **Read stored program**. The comparison applies to the first estimated start and uses the forecast already in this window.

**If a newer reading shows a different program type**, Garden holds the earlier comparison. For example, after you compare a Weekly draft, a Cyclic reading can make that Weekly start show **Review**. Choose the active program, check the draft and read the timer again. A day count alone cannot clear a conflict. **Continue with draft only** dismisses the warning for that tab and leaves the timer unchanged.

**If the rain advice disappears**, check the first start in the planner. A forecast must still be within its two-hour limit when watering starts. If the planner shows **Recheck**, get a fresh forecast closer to the start, then read the stored program again. You can still see the original program without the advice.

**What if I skipped just this run?** When the first matching Weekly or Cyclic start meets the threshold, look for **Preview only**. This separate example asks whether a pause ending one minute after the planned finish would cover just that start. The time you enter under **Check pause coverage** applies only to the draft below. If the timing is unclear, the preview stays hidden.

For **Cyclic**, check the assumed first date in the garden time zone against **Next irrigation** in Galcon BT. Garden projects the following start from the same local time and interval. Only the first start has a weather check here. A stored delay cannot confirm when the timer will run or how it resumes after a pause. Read again after local midnight.

In the sample below, Friday’s 24-minute run would finish at 07:01. A pause ending at 07:02 would leave Monday’s 06:37 start outside it. Garden checked the forecast for Friday only. The example assumes a pause ending at that precise minute. Check which options your timer supports. Garden sends no pause.

![Sample Friday forecast, projected pause end and following Monday start in UTC](images/program-rain.png)

Look for **Weather by Open-Meteo** below the comparison. Garden calculates the rainfall total and the advice. The links open the provider and [data license](https://creativecommons.org/licenses/by/4.0/). This screenshot uses a simulated program and forecast file. Before a real lookup, [check what sharing an area sends to the provider](WEATHER.md#what-leaves-your-device).

A mismatch, clock change, stale forecast or missing coverage can prevent a result. The comparison clears after at most five minutes, at the start time or when you leave or edit the plan. It cannot pause a timer.

**If Galcon BT shows an Until date without a time**, choose **Check pause coverage → Days or date · no time**. The forecast stays visible, but the stored program card hides the example end time and the claim that only one start would be skipped. Review the remaining starts today and tomorrow in the garden time zone. If neither date has a start, the next draft start can still fall later in the week. [Check the pause in the connected app](WEATHER.md#check-pause-coverage) before relying on the next irrigation.

## Read time left once

Keep your current permissions. A saved, enabled timer supports this check in both **Status only** and **Manual** modes. Never start a run to diagnose a display problem.

**Need to stop watering?** Don’t wait for the reading. Use **Stop** immediately if available. In **Status only**, Home cannot stop watering. Use the local shutoff if Stop is unavailable or water keeps flowing.

1. During an existing supervised run, open **Time left on a run**. The Bluetooth check can delay controls and cannot verify flow. A result can take up to 55 seconds.
2. Choose **Read time left once**. Garden requests one status update. If the timer reports a countdown, the number shows how much time it reported at the check.
3. Close the section to clear the result. With manual access, the display expires one minute after the click or sooner for a shorter reading. Garden checks for expiry again when you return to the page. A blank or expired result does not mean the valve closed.

![A simulated fixed snapshot of time remaining with the type of run still unconfirmed](images/time-left.png)

The snapshot stays fixed. **Unconfirmed** means Garden could read the time but could not identify the type of run. Check flow independently and keep the local shutoff accessible. The reading never starts, extends or stops a run.

### When Home shows a countdown

This build can show time left when the timer reports activity without identifying a manual run. Garden requests a second reading over the same Bluetooth connection. The count must fall in step with the elapsed time. An unclear or missing second reading leaves the status unavailable.

- **Check the source in Galcon BT.** The tile cannot distinguish this countdown from manual activity. A countdown tells you what the timer reports. It cannot confirm flow or which program ran.
- **Check water locally if you need to stop it.** Garden refuses Start and Stop for an unidentified countdown. Waiting for zero cannot confirm that watering has ended. A new idle reading after the estimated finish is required before manual control can resume.
- **Review automations before testing.** Home can use a change to Active or In Use as a trigger. Keep this trial isolated from other automations.

**Timer may be paused** is a different report. Open **Rain off** in Galcon BT, check the next irrigation and preserve any intended pause. [Check Rain off](#check-rain-off) in Plugin Config for a separate reading. Garden cannot infer the length of a pause from this warning.

## Plan a weekly or cyclic draft

Open **Programs & rain · Preview** and select the time zone. Choose [Weekly](PROGRAM.md#weekly) for selected weekdays or [Cyclic](PROGRAM.md#cyclic) for an interval. Compare the next three starts and check for overlaps or clock changes. Keep the timer’s existing program in place while you explore.

### Read Weekly from the timer

For an idle, saved status-only timer with one enabled Weekly start, choose **Import Weekly estimate → Read Weekly from timer**. Disconnect competing apps first. Compare the selected days, start position, clock time and minutes with Galcon BT. **Use as preview** is a separate choice. The initial check uses cached status.

### Check a Cyclic day interval

Only if the timer already uses **Cyclic** in **Days**, open the Cyclic draft on a saved status-only link. Enable **Repeat every** and **Start at**. Choose a supported interval in days. Open **Check day interval on timer**, confirm the unit and choose **Read day interval**. Compare the interval, delay, time and minutes. An identical stored delay can still project the wrong first day.

### Request status first

If the cached reading is inconclusive, confirm idle independently and open **Request status first** in the appropriate section. Choose **Refresh status and read Weekly** or **Refresh status and read days**. Allow up to 55 seconds. The helper can send one Bluetooth session request before comparing the two program reads. Both the cached and refreshed paths check for idle before and after matching samples. The timer can still return stale values.

### Check weather here

After comparing a forecast with the timer, [read the first result](WEATHER.md#read-the-first-result) to see which plan matched and when to check again. For a saved draft with Rain advice enabled, you can [check local rain history](WEATHER.md#local-rain-history). This step is optional and independent of forecast requests. With linked history, [review the saved plan](WEATHER.md#review-the-saved-plan-before-sharing-weather) to compare the timer first and decide about sharing an approximate area afterward.

The full installed dashboard can make [one approved area forecast request](WEATHER.md#in-homebridge-ui-x). For offline practice, choose **Ready and idle → Rain advice → Mixed week** under the sample forecast. Review [pause coverage](WEATHER.md#check-pause-coverage) before treating one recommendation as relevant to another start.

### Store or remove a draft

| When applying to Homebridge | Effect after Save |
| --- | --- |
| **Store this draft with the plugin** | Save one selected plan, time zone and rain rules, replacing any earlier draft. |
| **Do not store a draft** | Save other settings without adding a draft. |
| **Keep the stored draft unchanged** | Keep the existing draft while saving other settings. |
| **Remove the stored draft** | Remove the active configuration’s draft. Downloads and backups remain separate. |

Resolve unsaved edits or pending file reads first. With a linked timer, use **Apply to Homebridge**. Without one, use **Apply draft only** or **Apply draft removal**. Save in the host and reopen to check. Treat draft and comparison files as private.

## Check schedule editing

**Upgrading from previews 35 through 37?** An installation check or saved rain review can stop before the Bluetooth reader starts. The scheduler in those versions rejected files shipped in the package. Use the complete preview.38 or later and keep the license, terminal tools, local programs and rain history intact. Reopen Plugin Config after the service returns. If an earlier save was interrupted, [verify that save](#verify-an-interrupted-save) before editing again.

With a saved timer link, you can check the installation while **Allow manual watering** is still on. This check cannot send a timer command, save settings or take away Stop.

1. In **Programs & rain · Preview**, check the garden time zone. Keep the real time zone even if a clock change blocks editing.
2. Open **Check schedule editing**. Choose the hour your program actually starts. For example, select 08:00 for a supported 08:05 start.
3. Select **Check schedule editing** once. A result applies only to the settings and time checked. The check looks at local access, software, folders and the editing window. It leaves the timer and your saved plans alone.

| Result | Next step |
| --- | --- |
| Manual watering is on | Keep it on if you need Start or Stop. Confirm watering has stopped before you [return to status only](#return-to-status-only). Save and restart as prompted, then reopen and choose **Find remembered plans**. [Verify any interrupted save](#verify-an-interrupted-save) before editing. |
| Status only is saved | Open **Remember a timer program** and choose **Find remembered plans**. Resolve any interrupted save first. The schedule check never reads the receipt or confirms the current program. |
| The time window is closed | Wait for an earlier time on another day. Keep the real hour. Leave at least 33 minutes before that hour for the initial review and more for the entire change, verification and recovery. |
| Check the server or account | Review the [Linux requirements](INSTALL.md#requirements-for-schedule-changes). Preserve the full settings and private program folder. Never weaken permissions to get past a check. |
| Saved settings changed | Close without saving. Open a fresh settings window and verify the timer and access again. |

A passed check cannot confirm Bluetooth range, idle, program compatibility or permission to write. The editor checks those separately. After finishing, verify the program and the valve before [restoring manual access](#restoring-manual-access). Check **Enable Zone** in Home as well.

## Allow schedule edits

**Upgrading from the reader does not grant editing.** If you used the editor before, check the saved permission. The reader can preserve it during a rollback, and reinstalling the editor can make it effective again. You can read the program, check the installation and use the preview without enabling edits. In **Status only** you can also remember a supported program or [resolve an interrupted save](#verify-an-interrupted-save) with editing off.

### Turn editing on

1. Check that irrigation has stopped. Keep the local shutoff accessible. Confirm the correct timer in a saved **Status only** link. Home loses both Start and Stop in this mode. Never remove Stop during a run.
2. Open **Plugin Config** on the Linux server. Near **Check schedule editing**, select **Allow schedule edits on the timer**. This lets other people with dashboard access change future watering too.
3. Compare **When opened** with **Proposed**. In this example only **Schedule edits** changes from Off to On. **Manual watering** stays Off. **Status only** refers to what you can do in Apple Home.

   ![Schedule edits change from Off to On. Bluetooth status stays On and manual watering stays Off.](images/permission-summary.png)

4. Choose **Apply to Homebridge**, then **Save** in Homebridge. Restart if asked. Close any other settings windows and reopen Plugin Config to confirm that the box is still checked. **When opened** should now show **Schedule edits** as On.

**When opened** shows the settings when you opened this page. If someone else changes them, close without saving and reopen Plugin Config. Saving a permission leaves the program on the timer unchanged.

![Allow schedule edits on the timer selected in a sample Homebridge dashboard before saving permission](images/schedule-allow.png)

The timer still has its original program. [Check the installation](#check-schedule-editing) and [remember the current plan](#remember-a-timer-program) before reviewing a change. Only a separate **Save to timer** can replace the program.

### Keep permission when changing other settings

If editing is already enabled, the second box starts unchecked. **Apply to Homebridge** stays disabled until you choose whether to keep or remove permission and meet the other requirements. Select **Keep schedule editing on when I save these settings** to keep access while saving a change such as a new valve name. To withdraw permission instead, clear the first box. Apply and save in Homebridge, then reopen Plugin Config.

![Keep schedule editing on when I save these settings starts unchecked beneath an existing permission](images/schedule-keep.png)

### Turn editing off

Clear **Allow schedule edits on the timer**. Apply, save in Homebridge and reopen Plugin Config. Confirm that the first box is empty. If another settings window was open, close it without saving.

![Allow schedule edits on the timer is unchecked after removing permission and reopening Plugin Config](images/schedule-off.png)

Removing permission leaves the current program in place. If an earlier save may have gone through, [resolve the receipt](#verify-an-interrupted-save) before attempting another change. You can do that with editing off.

## Preview the first saved plan

Use this to go back after changing one setting. **First saved** means the first program remembered for this timer in the current Homebridge profile. Check **First captured** under [Remember a timer program](#remember-a-timer-program) if you are unsure which one that is. A draft saved in the planner is separate.

1. Close Galcon BT and wait for idle. Use the same saved **Status only** link and garden time zone. Start at least 33 minutes before the selected hour today. If a save is unresolved, [verify that save](#verify-an-interrupted-save) first.
2. [Copy a fresh reading](#copy-a-reading-to-the-planner) with **Read stored program**, **Review as draft** and **Replace preview**. This replaces both planner tabs. Then choose **Find alternatives**. It checks the references on this server.
3. Under **First saved plan**, compare both rows. If this is the right plan, choose **Preview first saved plan**. This changes one setting in the open preview. The timer and the saved draft stay unchanged. You can stop here with editing off.

   ![Sample Weekly program returning from 12 to 15 minutes with the same days and start](images/return-weekly.png)

   ![Sample Cyclic program returning from four days to three with a projected first date](images/return-cyclic.png)

4. To change the timer with [editing enabled](#allow-schedule-edits), open **Change the timer program**. Choose **Check duration only**, **Check repeat only** or **Check start only** as shown. Check the dates and both plans. **A Cyclic save can restart the cycle.** Use **Cancel** to leave the timer untouched. To proceed, follow the [review and save steps](#change-the-timer-program) once.
5. After a confirmed save, use [Check first saved plan](#check-first-saved-plan) for a separate comparison of all 20 bytes. Check the active program, Rain off and next irrigation in Galcon BT.

**If the button is missing**, look for a [named alternative](PROGRAM.md#switch-between-remembered-plans) first. The shortcut needs a fresh reading, a matching reference and one supported difference within the same program type. If several settings differ, compare them individually. Never guess a missing value or repeat an uncertain save.

## Check first saved plan

Use this after switching from Cyclic back to Weekly, or whenever you want to check a return to an earlier program. **First** means the first plan remembered for this timer in this Homebridge profile. If you first remembered a one-minute plan, that is what a match confirms. A copy made later cannot establish what was on the timer before the first capture.

1. Use the same Linux Homebridge UI X profile, with the saved link in **Status only** and the timer idle. Home cannot start or stop the valve in this mode. Close Galcon BT. Allow at least 33 minutes before the selected hour today.
2. Set the garden time zone under **Programs & rain · Preview**. Open **Remember a timer program**, choose the original start hour and select **Find remembered plans**. This step checks the server only. If there is a receipt, [verify the interrupted save](#verify-an-interrupted-save) first.
3. Check the entry marked **First captured**. Choose **Check first saved plan** and leave Plugin Config open. Garden reads the timer over two separate Bluetooth connections. This can take up to two minutes. It leaves drafts, stored plans, receipts and the valve unchanged.

| What you see | What it means |
| --- | --- |
| Both readings match all 20 bytes | The complete stored program matched the first capture at the time of the check. Verify the next run and Rain off separately. A Cyclic delay cannot confirm a calendar date. |
| Weekly at 1 minute, first plan 15 minutes | Only duration differs. If you intend to return to 15 minutes, [review duration separately](PROGRAM.md#switch-from-a-one-minute-weekly-plan) and check again after confirmation. |
| Program differs | Both readings agree. Use **Read stored program** to see what is on the timer. |
| No comparison or an incomplete result | Check the profile, hour, time zone, connection and any outstanding receipt. Keep the original records. This gives no confirmation of a return. |

### Example of a return to Weekly

The screenshots use a sample timer in the installed editor. In this example the first capture was 15 minutes. The middle result shows why the word **Weekly** alone is insufficient.

| Find the reference | Duration still differs | First plan confirmed |
| --- | --- | --- |
| ![Find remembered plans and check the first saved plan](images/first-plan-first.png) | ![Weekly still uses one minute per run](images/first-plan-short.png) | ![The complete first plan matches on both reads](images/first-plan-match.png) |

## Remember a timer program

Use the [installed Linux UI X editor](INSTALL.md#requirements-for-schedule-changes) on a trusted server. Check that the saved link shows **Status only** and that the water is off. **Home cannot Start or Stop in this mode.** Never remove Stop during a run. Keep a local shutoff accessible. Check the active program, next irrigation and any pause in Galcon BT, then disconnect it and close other timer apps.

1. Set the garden time zone under **Programs & rain · Preview**. Open **Remember a timer program**. Select **Start hour on the timer** and choose **Find remembered plans** to check local records. Resolve an [interrupted save](#verify-an-interrupted-save) first.
2. Select **Remember an existing plan**. Check the **Expected program** against the [supported plans](PROGRAM.md#which-changes-can-reach-the-timer). **Use this reading**, if offered, only fills the form.
3. Choose **Read twice and remember**. Keep the window open. Garden checks the complete program on two connections and stores a matching copy on this server. This leaves the timer unchanged. Repeat only for another supported plan that is already on the timer.

4. If **Review as draft** appears, you can copy the program you just remembered without another Bluetooth connection. Check the days, duration and start, then choose **Replace preview** within five minutes of starting the first read. This replaces both preview tabs and clears the forecast. It leaves the timer and your saved draft alone.

Keep the page visible and avoid editing during this step. If you used **Use this reading** or the offer disappears, choose **Read stored program** for a new copy. A remembered plan cannot clear a Rain off warning. Use a fresh **Read stored program** check for rain advice. Any change to the timer still requires a new comparison and your separate approval.

**Already at one minute?** If the timer runs daily with only Start 4 or every three days with a delay of zero or one day, keep its current duration. [Check which changes are available](PROGRAM.md#start-with-a-one-minute-program). For a one-minute cycle starting tomorrow, use the matching editor to reopen the saved program. Check rollback compatibility before remembering this reference on an older installation.

Allow plenty of time before **today’s selected whole hour** in the garden. Capture and save verification must finish at least 30 minutes before that hour, even for a five-past start, an excluded weekday or a cycle due tomorrow. Approve a change **at least 33 minutes before the hour**. Garden reserves 145 seconds for the save and its checks. A clock change in the coming week can block editing.

### When a reference cannot be saved

| What Garden reports | What to do |
| --- | --- |
| Bluetooth failed before the first reading | Disconnect Galcon BT. Check that the Homebridge server is close enough to the timer. |
| The first reading worked but Garden could not reconnect | Keep the current program. A single reading cannot become a reference. Check reception at the server before starting a new read. |
| Garden could not reserve Bluetooth | Let other timer checks finish. If this continues, check the host and adapter access. |
| Garden could not verify the plan | Check the connection, selected plan, start hour and time zone. Keep any pending receipt. |

These messages apply only to **Read twice and remember**. If you already chose **Save to timer**, [verify that attempt](#verify-an-interrupted-save) before doing anything else.

## Change the timer program

**Save to timer can replace the active program without a Homebridge restart.** Future watering can run with the bridge offline. Home’s manual limit and **Enable Zone** do not limit scheduled runs. Check that you can restore the starting program and have time for a second review. Leave the timer unchanged if the current plan, clock, next start or shutoff is uncertain.

With the same saved **Status only** link and [schedule editing enabled](#allow-schedule-edits), confirm idle, check the time zone and select **Ready and idle**. If you just copied the plan using [Read twice and remember](#remember-a-timer-program), keep that preview open. Otherwise choose [Read stored program → Review as draft → Replace preview](#copy-a-reading-to-the-planner). Keep rain advice off. The reading expires five minutes after the check starts. Choose one path.

- **[Start a one-minute cycle](PROGRAM.md#switch-from-a-one-minute-weekly-plan)** using **Find alternatives**. With a remembered daily one-minute Weekly plan, you can preview one minute every three days starting **Today** or **Tomorrow**, or go back to Weekly. The preview projects no further start today when you select **Tomorrow**. Verify **Next irrigation** in Galcon BT after saving. Returning to Weekly can bring today’s start back. Check the hour and date before choosing **Check change on timer**. The calculated option leaves the list of remembered plans unchanged.
- **[Change the first day](PROGRAM.md#change-the-first-day-of-a-one-minute-cycle)** when a one-minute Cyclic plan already runs every three days. Choose the other calculated Cyclic day. Check both dates before saving. Moving from tomorrow to today can add watering today. Keep this editor for recovery even after confirmation.
- **[Switch plans](PROGRAM.md#switch-between-remembered-plans)** using **Find alternatives**. Select a compatible remembered plan and choose **Preview this plan**. Open **Change the timer program → Check change on timer**. A comparison alone cannot authorize a save.
- **[Change a one-minute Weekly start](PROGRAM.md#change-a-one-minute-weekly-start)** by editing just the minutes of Start 4. Keep the same hour every day. Choose **Check start only** to move between the hour and five past. Remember the whole-hour plan first.
- **[Change duration only](PROGRAM.md#change-duration-only)** by editing only the minutes in the copied preview. Choose **Change the timer program → Check duration only**. Remember a matching one-minute or 15-minute plan first. A Cyclic save can reset the first run.
- **[Change repeat only](PROGRAM.md#change-repeat-only)** by editing just the Weekly days or the Cyclic interval in the copied preview. Keep the current duration of 1–59 minutes. Choose **Change the timer program → Check repeat only**. For Cyclic, keep tomorrow as the first day. A save can restart that delay.

To [change both settings](PROGRAM.md#change-both-settings-in-separate-reviews), finish the first review and save, then read the timer and replace the preview again. Check that your first change is still there before you review the second. If a save is unconfirmed, stop and verify it before continuing.

In **Review future watering**, check the timer, both programs, dates, duration and time zone. Choose **Cancel** if unsure. Otherwise tick the confirmation and choose **Save to timer** once before the countdown ends. Keep this window visible and wait for the result. Closing a review before approval cancels it. Closing after submission cannot undo a save.

**Review interrupted. No save requested.** This review ended before the editor sent a save. Close without applying changes, reopen Plugin Config and choose **Read stored program**. Compare the new reading with your intended change. If you already submitted a separate save and lost its result, [check that receipt](#verify-an-interrupted-save) first.

**Program stored** means two fresh connections verified the selected program. Homebridge settings stay unchanged. Check the active program and **Next irrigation** separately in Galcon BT. Restoring a previous program takes another complete review. A reported match cannot verify the next start or physical flow.

## Verify an interrupted save

Leave the editor open while Save connects. If the first connection drops before discovery, Garden can try connecting once more within the original approval window. You only need to press Save once. If you lose the result, keep the bridge and timer powered while you check for a receipt.

**Bluetooth could not connect for Save. No program was sent.** This message appears when Review matched and the separate connection for Save failed. Move the bridge into reliable range and disconnect other Bluetooth apps. If Homebridge says it did not forward the approval, this Save stopped in the dashboard. If the timer helper stopped for another reason, the editor may have a receipt even though no schedule was sent. Do not repeat Save. Check the receipt first, then read the stored program.

**Never repeat an uncertain Save.** The timer may already hold the change. Check the water and use the local shutoff if needed. Preserve the [private records](../SECURITY.md#private-schedule-access). A pending receipt blocks new captures and changes.

1. Reopen Plugin Config on the same installation and account with the original saved **Status only** link. Set the original garden time zone and start hour. Under **Remember a timer program**, choose **Find remembered plans**. Even after a stopped save, check for a receipt. **No pending receipt** tells you nothing about the current program. Read it independently.
2. For a pending save, wait **nine minutes after the attempt ends**. Under **Task**, choose **Verify an interrupted save**. Match **From** to **Plan before this save** and **To** to **Proposed program**. If the editor filled in the plans, check both before continuing. Today and tomorrow refer to the original choices. If either program is Cyclic, leave time to finish both checks before midnight in the garden’s time zone. A Cyclic result needs verification on the day of the attempt, even for a cycle due tomorrow.
3. Choose **Verify without saving**. Garden checks the timer on two new connections. It normally closes the receipt when the complete **From** or **To** program matches twice. For a calculated one-minute switch, read the extra recovery conditions below before verifying. Check the next start separately. After midnight, a Cyclic result cannot establish the original first day. If the result is unclear or access is blocked, leave the receipt intact and seek [private help](../SECURITY.md#report-a-concern-privately). Never delete records or try another save to diagnose the first one.

### Which program is on the timer?

**A closed receipt can mean the earlier plan is still in place.** Read the duration in the result. For example, suppose you shortened a Weekly plan to one minute, then lost the reply when you tried to restore 15 minutes. The two plans in this example come from a simulated timer.

<details>
<summary>See the two plans before verification</summary>

![Under Verify an interrupted save, Plan before this save shows one minute and Proposed program shows 15 minutes](images/receipt-pending.png)

</details>

| Both readings match the earlier plan | Both readings match the requested plan |
| --- | --- |
| ![The receipt closed with one minute still stored. The requested duration was 15 minutes.](images/receipt-earlier.png) | ![The receipt closed with 15 minutes stored. The previous duration was one minute.](images/receipt-requested.png) |
| The timer still holds **one minute**. Check the stored program before reviewing a separate change. | The timer holds **15 minutes**. Use [Check first saved plan](#check-first-saved-plan) to compare the rest of the program with the first capture. |

**Too soon to verify** means the waiting period is still in effect. Wait until nine minutes have passed since the attempt ended. **Unconfirmed** means Garden could not establish which plan is stored. Keep the receipt, check the time zone and start hour, then choose **Find remembered plans** again. Never repeat an uncertain save.

![Unconfirmed result asking you to keep the receipt and check the garden time zone and start hour](images/receipt-unconfirmed.png)

Verification reads the timer without sending another save. It cannot tell you whether water ran.

**If midnight passed during a switch**, reopen Plugin Config and use **Find remembered plans** again. The lookup date is the day of your check. A match shows the stored program. It cannot establish which action put it there or whether water ran.

For a calculated one-minute switch or a change of first day, use the result to decide what to do next. For a first-day change, **Delay at review** describes each side at the time of the attempted save. After midnight it cannot tell you when the timer will next run.

- **Cyclic, first day unknown.** Two connections confirmed the settings after midnight. The receipt stays open because the timer record cannot identify the first day. Check the next irrigation in Galcon BT. Do not repeat Save.
- **Weekly, 1 minute.** Two matches to the remembered short plan can close the receipt even after midnight. Verify a longer duration separately.
- **First captured Weekly plan, 15 minutes.** If you independently restored that exact plan, two matches close the receipt as `restored` on the same or a later garden day. This requires Weekly at 15 minutes to have been the first capture on that installation. A later capture or just a matching duration cannot qualify. This check never restores settings for you.

The following examples use a simulated timer. The first result leaves the receipt open. The second closes it after an independent restoration.

![Cyclic settings matched twice, but the first day is unknown. Keep the receipt and do not repeat Save.](images/cycle-pending.png)

![Two matching readings confirm the first Weekly plan. The receipt closed without another timer change.](images/weekly-restored.png)

**Keep this editor and its history.** Reload Plugin Config after an update. A check from a cached older page is blocked before contacting the timer. Earlier editors cannot read a `restored` entry, even after the receipt is closed. Never replace the records with an older backup to get past this check.

## Enable manual watering

**This permission allows real water to flow.** Begin with a verified status-only setup and [two reliable Home visits](INSTALL.md#check-the-home-tile-after-an-update). Stay beside the idle valve with a working local shutoff. Disable competing automations.

1. Select **Allow manual watering**. For a one-minute trial, set both **Maximum per run** and **Default duration** to **1 min**. The default sets the starting value after a restart. The plugin rejects requests above the maximum, even if Home remembers a longer time.
2. Confirm the intended timer and permission after setting the times. Review the preview above **Apply to Homebridge**. Reconfirm whenever saving with manual access, including draft edits. Limits over five minutes need an additional experimental-use confirmation.
3. Apply, save and restart as prompted. Reopen Plugin Config and verify both one-minute values. Wait for fresh status. In Home, check **Enable Zone** separately. Select a one-minute **Default Run Time**, reopen it and verify the value before tapping **On** once.
4. Verify actual flow and automatic shutoff. If testing early Stop, use **Off** on a separate supervised manual run. If a command times out, check the water immediately. **Never repeat an uncertain Start.** Use the local shutoff if flow continues.

**If Start was refused because the manual limit could not be confirmed**, check the valve and the saved maximum in Plugin Config. Once the timer is idle, check that the entire plugin came from one version and restart its bridge. Reopen Home and verify the duration. A restart never retries the tap. You can still use **Off** for a confirmed manual run when manual access is enabled. If the valve state is uncertain, check it locally before taking another action.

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
