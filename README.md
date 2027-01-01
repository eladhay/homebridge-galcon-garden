# Galcon Garden

[<kbd>Author · Elad Hayun (eladhay)</kbd>](https://github.com/eladhay) · [Sponsor](#support-development)

Bring one **Galcon GL7001A** irrigation timer into **Apple Home** through Homebridge. Check the valve, review a watering plan and see which starts might get rain. If you enable manual watering, Home can also start a timed run and stop it early.

**Source preview 0.3.0-preview.48** · [MIT license](LICENSE) · The npm package remains private.

**Before installing**, check that the Linux Homebridge server has a Bluetooth LE adapter within direct range of the timer and a reliable network connection. A phone or home hub cannot relay this Bluetooth connection. To explore the controls without a timer, [try the offline editor](#try-the-editor-offline).

**This build can change future watering.** On a compatible Linux installation of Homebridge UI X, a trusted settings user can [save selected program changes to the timer](docs/CONFIG.md#change-the-timer-program). This requires a saved **Status only** link and a separate [permission to edit schedules](docs/CONFIG.md#allow-schedule-edits). Editing is off by default. Check the permission after reinstalling the editor. An earlier grant can still apply. Home has neither Start nor Stop in that mode. Keep a local shutoff accessible.

**Rain Off in Galcon BT** can leave a scheduled start visible. Home can show **Off** after two matching inactive readings. This describes the valve at that moment. [Check Rain off](docs/CONFIG.md#check-rain-off) before assuming a start will be skipped or watering will resume. This preview cannot set, edit or cancel a pause. See [what the two-day test established](docs/RELEASE.md#two-day-rain-off). In [one field trial](docs/RELEASE.md#one-day-rain-off), the indicator cleared near local midnight, well before 24 hours had elapsed.

**Manual watering** requires the same time limit in Homebridge and the Bluetooth worker. A mismatch prevents Start. See [how to check the limit and stop a run](docs/CONFIG.md#enable-manual-watering).

[Try the editor](#try-the-editor-offline) · [Set up a bridge](docs/INSTALL.md) · [Known limitations](docs/RELEASE.md)

## What each Save changes

| Your goal | Where to save | What changes |
| --- | --- | --- |
| Plan a week or a cycle | Select **Store this draft with the plugin**. Choose **Apply draft only** before linking a timer or **Apply to Homebridge** after linking. Then choose **Save** in Homebridge. | Homebridge keeps the draft. The timer continues its current program. |
| [Allow or remove editing](docs/CONFIG.md#allow-schedule-edits) | In **Status only**, set **Allow schedule edits on the timer**. Compare **When opened** and **Proposed**, apply, save in Homebridge and reopen Plugin Config. | This sets permission for people with dashboard access. Home cannot start or stop the valve in this mode. |
| [Replace the active program](docs/CONFIG.md#change-the-timer-program) | In the installed editor, check the timer and review the current and proposed programs. Choose **Save to timer** once. | The change affects future watering. If the result is unclear, [check the interrupted save](docs/CONFIG.md#verify-an-interrupted-save) before taking any other action. |

## Support development

Contributions are optional through [GitHub Sponsors](https://github.com/sponsors/eladhay), [PayPal](https://paypal.me/eladhay) or [Ko-fi](https://ko-fi.com/eladhay). All features work without a donation.

## Try the editor offline

Open `demo/Galcon-Plugin-Config.html` from a source copy in a browser. The sample timer works without an account, bridge or Bluetooth adapter. Use fictional details throughout. The offline editor cannot contact a timer or save a program to it.

1. Open **Programs & rain · Preview**. Choose **Weekly**, select a few weekdays and set a start time. Try **Cyclic** to compare repeating intervals.
2. Choose **Store this draft with the plugin** → **Apply to Homebridge** → **Save in preview**. Reopen the planner to see what the sample retained. Reloading the page resets the example.
3. To practice linking, choose **Try first setup** → **Fill sample result**. Check **Status only** before applying and saving in the preview.

| [Manual settings](docs/CONFIG.md#enable-manual-watering) | [Weekly planner](docs/PROGRAM.md#weekly) |
| --- | --- |
| ![Sample manual permission, one-minute default and five-minute limit](docs/images/manual-control.png) | ![Sample Weekly plan with two starts on each of three weekdays](docs/images/weekly-draft.png) |

**Try a countdown.** Open `demo/Galcon-Setup-Preview.html` from the extracted source. Choose **Find a timer**, select the sample you recognize, confirm it and choose **Check status**. In this simulator, enable **Allow manual watering**, then choose **Review setup** → **Preview the valve** → **Start demo**. Watch the countdown and choose **Stop early**. These controls operate only the simulation.

## What runs where

| Where | What you can do | What to check |
| --- | --- | --- |
| Apple Home | Check an irrigation valve and, where shown, remaining time. Manual access adds timed Start and early Stop. | A tile can be stale or show [**No Response**](docs/INSTALL.md#when-home-shows-no-response). Check actual flow independently. |
| [Plugin Config](docs/CONFIG.md) | Link a timer, check response time and [read time left once](docs/CONFIG.md#read-time-left-once) with manual access on or off. | The full editor needs Homebridge UI X. Other hosts may expose only basic fields. |
| [Programs](docs/PROGRAM.md) | Read a stored program and compare drafts. In the installed editor, [review supported changes](#what-the-installed-editor-can-change) and [check the return to the first plan](docs/CONFIG.md#check-first-saved-plan). | **Save to timer** replaces the program. It can run while the bridge is offline. |
| [Rain advice](docs/WEATHER.md) | Compare a start with sample weather, a file or a forecast you request. In Plugin Config you can [set up local rain history](docs/WEATHER.md#local-rain-history), [review the saved plan](docs/WEATHER.md#review-the-saved-plan-before-sharing-weather) and [check the linked timer before sharing an area](docs/WEATHER.md#check-the-linked-timer-first). [Preview a pause for one Weekly or Cyclic start](docs/CONFIG.md#compare-a-forecast-with-the-stored-program). [Read the first result](docs/WEATHER.md#read-the-first-result) to see which plan matched and review draft starts today and tomorrow. From the installed plugin on Linux, you can [check today’s or tomorrow’s next saved start with Plugin Config closed](docs/WEATHER.md#check-a-saved-plan-with-plugin-config-closed). | “Threshold met” means enough rain is forecast. Garden leaves the saved program alone. If **Rain off** shows only days or a date, choose [Days or date · no time](docs/WEATHER.md#check-pause-coverage). If a program check asks you to [check Rain off](docs/CONFIG.md#check-rain-off) or the indicator is nonzero, advice pauses on both drafts until a fresh full program read in this editor. |

**A countdown in Home can be read-only.** If Garden sees a timer count down but cannot identify the source, it checks the timer a second time before reporting activity. Home may show the valve as active even though you cannot control that run from the tile. Check the physical valve if the state matters. [How to read this result](docs/CONFIG.md#when-home-shows-a-countdown).

## What the installed editor can change

The [planner](docs/PROGRAM.md#what-the-planner-supports) can model more schedules than the timer editor can write. **Save to timer** requires a supported stored program, a matching reference and a fresh review. Change one setting per review unless using the specific mode switch.

| Program | Supported examples | What to verify |
| --- | --- | --- |
| Weekly | [Change duration](docs/PROGRAM.md#change-duration-only) or [select weekdays](docs/PROGRAM.md#change-repeat-only) for a compatible plan using Start 4 alone. A daily one-minute plan also supports a [five-minute shift](docs/PROGRAM.md#change-a-one-minute-weekly-start). | Review the days, start and minutes per run. The planner can display extra starts that the editor cannot write. |
| Cyclic | [Switch from daily Weekly](docs/PROGRAM.md#switch-from-a-one-minute-weekly-plan) to one minute every three days and back. A matching reference can allow [other intervals](docs/PROGRAM.md#change-repeat-only) or a duration change. | Today and tomorrow are projections. A save can reset the first run. Verify **Next irrigation** in Galcon BT. Returning to Weekly leaves the duration at one minute. |

**Lost the reply after saving?** Keep the receipt and [check which program is stored](docs/CONFIG.md#which-program-is-on-the-timer). Even a closed receipt can mean the earlier plan is still active.

**Going back to your first plan?** If just one supported setting changed, [preview the first saved plan](docs/CONFIG.md#preview-the-first-saved-plan). You can compare the two plans with schedule editing off. Saving and checking the result are separate steps.

[Moving from the earlier reader](docs/INSTALL.md#upgrade-from-the-reader)? Resolve interrupted saves on the original editor first. Keep your current bridge and pairing.

## Connect a real timer

Confirm a fresh idle reading from the intended location. A compatible HOOBS box also needs direct Bluetooth access. The HOOBS app can [show a blank settings page](docs/INSTALL.md#if-plugin-config-is-missing-or-blank) even when the bridge is running.

**Linking a new timer?** A host can read a linked timer even when it cannot find a new one. If Linux restricts direct discovery, the [optional BlueZ route](docs/INSTALL.md#optional-bluez-discovery) also requires a running BlueZ service and Python support. Choose [Check BlueZ support](docs/CONFIG.md#check-this-server) if offered before entering a timer name. If the bridge can read status but lacks local discovery, a [second Linux scanner](docs/INSTALL.md#use-a-second-linux-scanner) can find the timer. The bridge still verifies idle over its own Bluetooth link.

1. [Prepare the host](docs/INSTALL.md#prepare-the-bridge) and back up its settings, pairing and accessory cache. Use one bridge per timer. On a new server, [start the dashboard with Homebridge](docs/INSTALL.md#install-from-source-for-ui-x). If already linked, keep the existing pairing and skip discovery.
2. For a new link in Homebridge UI X, open **Plugins → Galcon Garden → Plugin Actions → Plugin Config**. With the water off, [check this server](docs/CONFIG.md#check-this-server) and [verify the intended timer](docs/CONFIG.md#link-in-plugin-config). A [guided terminal route](docs/INSTALL.md#guided-setup) is also available.
3. Save **Status only** and follow the host’s restart prompt. [Check Home on two visits](docs/INSTALL.md#check-the-home-tile-after-an-update). Leave manual access off if the tile disagrees with the valve or becomes unavailable.
4. Only when you can supervise the valve and reach a local shutoff, review [manual watering](docs/CONFIG.md#enable-manual-watering). Status-only access blocks **both Start and Stop**.

**Planning a schedule change?** Use [Check schedule editing](docs/CONFIG.md#check-schedule-editing) on the saved link first. It checks your server without contacting the timer. Before enabling schedule edits, switch to **Status only** while the valve is idle. This removes Home’s Start and Stop until you restore manual access. After a verified save, check the minutes per run. The [one-minute cycle preview](docs/PROGRAM.md#switch-from-a-one-minute-weekly-plan) projects a first run today or tomorrow. Verify **Next irrigation** after saving. With the same Weekly reference, you can [move the first day](docs/PROGRAM.md#change-the-first-day-of-a-one-minute-cycle) while keeping the three-day interval. Switching back leaves Weekly at one minute and can bring the next start forward.

> **An uncertain Start may already have opened the valve.** Never repeat it. Check the water immediately. If flow continues after Stop, use the local shutoff. Closing the app, disconnecting Bluetooth or stopping the bridge cannot close the valve.

### Disabled configuration

This optional object goes in Homebridge’s `platforms` array. It leaves Bluetooth and watering disabled. Use the [verified setup result](docs/INSTALL.md#guided-setup) for a real link. Never guess an address or copy a demonstration identifier.

~~~json
{
  "platform": "GalconGarden",
  "name": "Garden",
  "enabled": false,
  "enableControl": false,
  "duration": 60,
  "maximumDuration": 300
}
~~~

## Project status and help

The earlier reader (`0.3.0-preview.5`) supports program reads and drafts. This source includes the experimental Weekly and Cyclic editor. [Check the installation](docs/CONFIG.md#check-schedule-editing) before enabling edits. Resolve an [interrupted save](docs/CONFIG.md#verify-an-interrupted-save) with the same editor and profile before any rollback. An older reader may preserve a receipt without being able to resolve it.

**Tested on one GL7001A.** The [preview.31 manual checks](docs/RELEASE.md#one-minute-test-on-a-real-timer) covered a falling countdown, early Stop and automatic finish in an isolated Homebridge service. A signed-in [earlier editor](docs/RELEASE.md#weekly-and-cyclic-on-a-real-timer) switched between Weekly and Cyclic and restored the original program. The current editor still needs its own hardware save test. [Apple Home can show No Response](docs/RELEASE.md#apple-home-availability). A [second connection](docs/RELEASE.md#when-bluetooth-drops-before-discovery) can recover a status read while Home is still listening. A fresh reading is required before the tile can recover. [Watch the overview after an update](docs/INSTALL.md#check-the-home-tile-after-an-update) before using the controls. An initial **Off** can be cached.

For HOOBS, see the [seven basic fields](docs/INSTALL.md#basic-settings-form). The full editor requires Homebridge UI X. Setup through the HOOBS app remains unverified.

For routine help, follow the [contribution guide](CONTRIBUTING.md) and share only minimal, sanitized details. Use the [security policy](SECURITY.md) for private reports. Never post local installation archives, configuration files, pairing codes, timer identifiers, watering plans, save receipts or location data.

[Development](DEVELOPMENT.md) · [Changelog](CHANGELOG.md) · [Troubleshooting and rollback](docs/INSTALL.md#troubleshooting-and-rollback)
