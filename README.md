# Galcon Garden

[<kbd>Author · Elad Hayun (eladhay)</kbd>](https://github.com/eladhay) · [Sponsor](#support-development)

Bring one **Galcon GL7001A** irrigation timer into **Apple Home** through Homebridge. Check the valve, review a watering plan and see which starts might get rain. If you enable manual watering, Home can also start a timed run and stop it early.

**Source preview** · Linux bridge with Bluetooth LE · Private npm package · `UNLICENSED`

Before a manual Start, Garden checks that the Bluetooth worker enforces the same [maximum per run](docs/CONFIG.md#enable-manual-watering) as the valve. If it cannot confirm the limit, it refuses the tap.

[Try the editor](#try-the-editor-offline) · [Set up a bridge](docs/INSTALL.md) · [Known limitations](docs/RELEASE.md)

## Support development

Contributions are optional through [GitHub Sponsors](https://github.com/sponsors/eladhay), [PayPal](https://paypal.me/eladhay) or [Ko-fi](https://ko-fi.com/eladhay). All features work without a donation.

## Try the editor offline

Download the source ZIP, extract it and open `demo/Galcon-Plugin-Config.html` in a browser. The sample timer works without an account, bridge or Bluetooth adapter. Use fictional details throughout.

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
| [Plugin Config](docs/CONFIG.md) | Link a timer, check response time, [read time left](docs/CONFIG.md#read-time-left-once) and [check Rain off](docs/CONFIG.md#check-rain-off) with manual access on or off. | The full editor needs Homebridge UI X. Other hosts may expose only basic fields. |
| [Programs](docs/PROGRAM.md) | Read a supported stored pattern, compare drafts and preview upcoming starts. | Saving a draft changes Homebridge settings only. Use Galcon BT to change the timer’s program. |
| [Rain advice](docs/WEATHER.md) | Try sample weather, open a file or [check the timer before sharing a forecast area](docs/WEATHER.md#in-homebridge-ui-x). [Preview a pause for one Weekly or Cyclic start](docs/CONFIG.md#compare-a-forecast-with-the-stored-program). If you see **Recheck**, request a fresh forecast closer to the start. If the timer reports a different program type, compare again. | “Threshold met” means enough rain is forecast. Garden leaves the saved program alone. If **Rain off** shows only days or a date, choose [Days or date · no time](docs/WEATHER.md#check-pause-coverage). If a program check asks you to [check Rain off](docs/CONFIG.md#check-rain-off) or the indicator is nonzero, advice pauses on both drafts until a fresh full program read in this editor. |

## Connect a real timer

The **Linux server running Garden** needs its own Bluetooth LE adapter within direct range of the GL7001A. A nearby phone, Wi-Fi or Apple home hub cannot relay that connection. A compatible HOOBS box needs the same local Bluetooth access. The HOOBS app can [show a blank settings page](docs/INSTALL.md#if-plugin-config-is-missing-or-blank) even when the bridge is running.

**Linking a new timer?** A host can read a linked timer even when it cannot find a new one. If Linux restricts direct discovery, the [optional BlueZ route](docs/INSTALL.md#optional-bluez-discovery) also requires a running BlueZ service and Python support. Choose [Check BlueZ support](docs/CONFIG.md#check-this-server) if offered before entering a timer name. If the bridge can read status but lacks local discovery, a [second Linux scanner](docs/INSTALL.md#use-a-second-linux-scanner) can find the timer. The bridge still verifies idle over its own Bluetooth link.

1. [Prepare the host](docs/INSTALL.md#prepare-the-bridge) and back up its settings, pairing and accessory cache. Use one bridge per timer. On a new server, [start the dashboard with Homebridge](docs/INSTALL.md#install-the-private-package-for-ui-x). If already linked, keep the existing pairing and skip discovery.
2. For a new link in Homebridge UI X, open **Plugins → Galcon Garden → Plugin Actions → Plugin Config**. With the water off, [check this server](docs/CONFIG.md#check-this-server) and [verify the intended timer](docs/CONFIG.md#link-in-plugin-config). A [guided terminal route](docs/INSTALL.md#guided-setup) is also available.
3. Save **Status only** and follow the host’s restart prompt. [Check Home on two visits](docs/INSTALL.md#check-the-home-tile-after-an-update). Leave manual access off if the tile disagrees with the valve or becomes unavailable.
4. Only when you can supervise the valve and reach a local shutoff, review [manual watering](docs/CONFIG.md#enable-manual-watering). Status-only access blocks **both Start and Stop**.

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

This independent HomeKit project has no public npm release, HOOBS catalog entry or official verification. The source preview includes no timer schedule writer. [Release notes](docs/RELEASE.md) distinguish hardware observations from simulation and explain the remaining Apple Home availability issue.

For routine help, follow the [contribution guide](CONTRIBUTING.md) and share only minimal, sanitized details. Use the [security policy](SECURITY.md) for private reports. Never post configuration files, pairing codes, timer identifiers, watering plans or location data.

[Development](DEVELOPMENT.md) · [Changelog](CHANGELOG.md) · [Troubleshooting and rollback](docs/INSTALL.md#troubleshooting-and-rollback)
