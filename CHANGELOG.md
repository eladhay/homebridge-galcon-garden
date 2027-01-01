# Changelog

## 0.3.0-preview.61 · Source preview

- After a slow Bluetooth opening fails, Garden can try once more for a Home overview that is still listening for both activity fields. The original read keeps its deadline. Only a fresh timer reading can clear the fault.
- In [paired simulations](docs/RELEASE.md#when-bluetooth-drops-before-discovery), the same client received the updated valve state and remaining time without another read. Recovery on a real Apple Home visit remains unverified for this change.

## 0.3.0-preview.57 · Source preview

- Plugin Config now explains a [pending rain check](docs/WEATHER.md#rain-check-pending) and keeps existing records intact. The warning cannot establish whether a timer received a request.
- The settings process remembers existing history across weather and setup checks. A change to the storage folder invalidates first-use approval, even after cancelling and reopening the section.
- Closing the section clears the earlier choices and prevents a delayed result from reappearing. The weather tools still provide advice only.

## 0.3.0-preview.52 · Source preview

- The saved-plan weather check now distinguishes an unavailable reader, an unconfirmed Bluetooth connection and an unverified program. [Troubleshooting](docs/WEATHER.md#review-the-saved-plan-before-sharing-weather) explains what to do next.
- A failed comparison ends the review. The terminal says whether a forecast request may already have left the server. The check cannot set or cancel Rain Off.
- The valve runtime, saved program and pairing behavior are unchanged.

## 0.3.0-preview.48 · Source preview

- The terminal verifies package code against its manifest at the start of a review. Later checks reread those files and compare their bytes with the verified copies. Each new review starts fresh.
- Added [reader and timing evidence](docs/RELEASE.md#what-has-been-tested), including a real program comparison and a separate rehearsal using fictional weather and a simulated timer.
- The installed plugin continues to provide rain advice only. The valve runtime and pairing behavior are unchanged.

## 0.3.0-preview.46 · Source preview

- The [one-day review](docs/WEATHER.md#review-one-possible-skip) checks a saved program and its rain fields before requesting a forecast. A wet result triggers two more read-only checks.
- The terminal verifies saved profile revisions immediately before requesting weather. A late change ends the check.
- Rain Off and the valve are unchanged. No automatic pause, recurring forecast or location is saved.

## 0.3.0-preview.44 · Source preview

- Added [paired Apple Home results](docs/RELEASE.md#cold-visits-with-and-without-rain-off) from a single GL7001A with a one-day pause and with the pause clear.
- Documented a [supervised one-day trial](docs/RELEASE.md#one-day-trial-with-sample-rain) using a private controller. Forecast advice in the package still cannot set, edit or cancel Rain Off.
- Added offline tests for withdrawing permission, competing reviews, interrupted storage and replay after a lost response. The valve runtime is unchanged.

## 0.3.0-preview.43 · Source preview

- **Read stored program** can now explain [Start In 3](docs/PROGRAM.md#what-the-reader-recognizes) on a one-minute, three-day Cyclic program. Check the next irrigation in Galcon BT. This observation offers no date, copy, edit or weather recommendation.
- Added [field evidence](docs/RELEASE.md#weekly-and-cyclic-field-checks) for one-minute Weekly and Cyclic tests. The private test controller is separate from this package. Automatic skips stay unavailable.

## 0.3.0-preview.42 · Source preview

- Home can show **Off** during a two-day Rain Off pause after two matching readings confirm an inactive valve. [Check the pause in Galcon BT](docs/CONFIG.md#check-rain-off) before relying on the next start. A paused reading cannot enable watering.
- Added [field results from a separate supervised test](docs/RELEASE.md#two-day-rain-off). This preview cannot set, edit or cancel a pause.
- Updated [No Response troubleshooting](docs/INSTALL.md#when-home-shows-no-response) for a dashboard that works over Ethernet while the bridge is unreachable over Wi-Fi.

## 0.3.0-preview.41 · Source preview

- Added [two cold visits on a paired Mac](docs/RELEASE.md#apple-home-availability) after the pause indicator cleared. Both ended with **Off**. One briefly showed **No Response**.
- Clarified [how to check the Home tile](docs/INSTALL.md#check-the-home-tile-after-an-update) without starting water. The bridge, Bluetooth worker and settings code are unchanged from preview.40.

## 0.3.0-preview.40 · Source preview

- Documented [a one-day Rain Off observation](docs/RELEASE.md#one-day-rain-off) on a GL7001A. The timer reported no countdown during the sampled start and its pause indicator cleared near midnight. The following run still needs verification.
- Updated the guidance for checking a pause and the evidence for [Apple Home availability](docs/RELEASE.md#apple-home-availability). The bridge and settings code are unchanged from preview.39. Garden cannot set or cancel Rain Off.

## 0.3.0-preview.39 · Source preview

- Home can show **Off** when the timer repeats the same inactive reading observed during a one-day Rain Off. A changing reading or an unresolved watering command still prevents that display. See [how to check Rain off](docs/CONFIG.md#check-rain-off).
- A pause reading cannot authorize Start or Stop. Garden leaves Rain Off and the stored program unchanged. [Field evidence](docs/RELEASE.md#apple-home-availability) separates the Mac observation from the software tests.

## 0.3.0-preview.38 · Source preview

- Fixed the installed scheduler rejecting its own package. The terminal forecast tools in preview.35 and the project license in preview.36 could each block schedule checks and saved-plan rain reviews before the timer was contacted. Update the complete package and keep existing schedules and history.
- The package test now checks the installed directory layout. Two [cold Apple Home visits](docs/RELEASE.md#apple-home-availability) on a paired Mac showed no warning after the host connection returned and the managed runtime was updated.

## 0.3.0-preview.37 · Source preview

- [Check timer response](docs/CONFIG.md#check-timer-response) clears old results when you leave the page or close the panel. A late reply cannot replace a newer visit.
- A failed editor request now directs you to the Homebridge dashboard. Only a confirmed Bluetooth connection failure can tell you that no timer status request was sent. The bridge and valve code are unchanged.

## 0.3.0-preview.36 · Source preview

Galcon Garden now uses the [MIT license](LICENSE). The private package includes the project license and the [UI library notice](homebridge-ui/vendor/LICENSE). Timer behavior is unchanged.

## 0.3.0-preview.35 · Source preview

- The [one-time forecast command](docs/WEATHER.md#check-a-saved-plan-with-plugin-config-closed) now runs from the installed Linux plugin. It checks that the installed files match before sharing the approved area. No separate source checkout is required.

- [Check tomorrow’s next start](docs/WEATHER.md#check-a-saved-plan-with-plugin-config-closed) from the Homebridge server. After midnight the command compares the same saved plan with the timer before requesting one forecast. It leaves watering unchanged.
- [An interrupted review](docs/CONFIG.md#change-the-timer-program) now tells you when the editor sent no save. If the reply to a submitted save goes missing, check the receipt before taking further action.

## 0.3.0-preview.34 · Source preview

- Garden can [recover from an ordinary Bluetooth connection loss](docs/RELEASE.md#when-bluetooth-drops-before-discovery) after the first 1.2 seconds if the same Home controller is still listening. The initial reply deadline stays the same. No valve command is repeated.
- The paired test checks both kinds of connection loss at 5.4 seconds. The original request can still time out while the fresh countdown reaches the listener later.

## 0.3.0-preview.33 · Source preview

- A [slow Bluetooth opening](docs/RELEASE.md#when-bluetooth-drops-before-discovery) can recover once for the original Home listener when the first connection fails before discovery. The original reply deadline and watering controls stay the same.
- The paired test checks that a fresh countdown reaches that listener after the request times out. Apple Home display remains a separate field check.

## 0.3.0-preview.32 · Source preview

- Rain history setup and [saved weather reviews](docs/WEATHER.md#review-the-saved-plan-before-sharing-weather) stop if the bridge clock and elapsed time disagree about the garden date.
- A [rain check that meets your threshold](docs/WEATHER.md#read-the-first-result) can show the next two garden dates. The same list is available under **Days or date · no time** without a forecast. Neither view sends a pause.
- A returning HomeKit reader can now receive a [missed fault clearance](docs/RELEASE.md#when-a-controller-misses-an-update) with the activity fields. This uses a verified reading without repeating a valve command. Apple Home recovery still needs a live check.
- The [recovery guide](docs/RELEASE.md#read-an-interrupted-return) illustrates how to review a schedule after an interrupted save.
- The [source-only terminal check](docs/WEATHER.md#check-a-saved-plan-with-plugin-config-closed) reviews a saved plan before asking for a city. With separate approval it compares the timer and requests one forecast. Garden leaves watering unchanged.

## 0.3.0-preview.31 · Source preview

The [Home troubleshooting guide](docs/INSTALL.md#when-home-shows-no-response) explains five messages that can appear in the existing debug line when a Bluetooth check fails. Garden reports only what the worker confirmed on the last attempt. This update leaves connection attempts, deadlines and watering controls unchanged.

## 0.3.0-preview.30 · Source preview

On hosts that reject directory flushes, [rain history setup](docs/WEATHER.md#local-rain-history) now stops before creating an empty folder. After the storage issue is resolved, reopen the editor and check saved history. Setup still requires a fresh decision. The plugin preserves existing records, including incomplete ones.

## 0.3.0-preview.29 · Source preview

The [compatibility guide](docs/RELEASE.md#what-has-been-checked) now separates the simulated return preview from the checks still needed on a timer. The manual Start limit check belongs to the newer code. The earlier reader’s version alone cannot tell you whether that check is present. The plugin runs the same code as preview.28.

## 0.3.0-preview.28 · Source preview

- Plugin Config identifies which plan matched the timer before a weather check. The first start shows the rain total or the local time to request a fresh forecast.
- A different start, a new timer check or a change of day for Cyclic retires the match. Forecasts remain advisory. Garden sends no pause or resume command.

## 0.3.0-preview.27 · Source preview

- After an interrupted save, Plugin Config distinguishes the plan in effect before that attempt from the requested plan. A match with either one leaves the first remembered plan unchanged.
- Duration results show both values. Repeat results show the matched Weekly days or Cyclic interval.

## 0.3.0-preview.26 · Source preview

- Compare Bluetooth status, manual watering and schedule edits [before saving a linked timer](docs/CONFIG.md#allow-schedule-edits). **When opened** stays fixed while **Proposed** reflects your choices.
- The installed dashboard tests cover enabling, keeping and removing schedule access on a sample profile. Saving those permissions sends no timer requests.

## 0.3.0-preview.25 · Source preview

- **Find alternatives** can [preview a return to the first remembered plan](docs/CONFIG.md#preview-the-first-saved-plan) from a supported Weekly or Cyclic program even when its current duration or repeat falls outside the named choices.
- Previewing changes one setting in the draft. The existing timer check, confirmation and separate save still apply. A Cyclic save can restart the delay.
- Installed dashboard tests cover a Weekly duration, a Cyclic repeat and a read-only preview with schedule editing off.

## 0.3.0-preview.24 · Source preview

The [rain guide](docs/WEATHER.md#review-the-saved-plan-before-sharing-weather) now shows how to compare a saved Weekly or Cyclic plan, approve one forecast request and interpret an incomplete result. It also explains what to do if settings change during review.

The installed dashboard tests cover both matches and two cases that must keep the area private. The plugin code is unchanged from preview.23. The npm package was private and marked `UNLICENSED` in this preview.

## 0.3.0-preview.23 · Source preview

The npm package was private and marked `UNLICENSED` in this preview. This preview adds an experimental editor to the earlier program reader.

### Changes for existing installations

- [Upgrade on the same bridge](docs/INSTALL.md#upgrade-from-the-reader). Preserve the complete profile and resolve any pending save before changing versions. A previous permission can take effect again when the editor returns.
- [Schedule edits](docs/CONFIG.md#allow-schedule-edits) require a saved **Status only** link, separate access and a fresh review. This mode removes both Start and Stop in Home. Check idle and actual shutoff before switching modes.
- [Manual Start](docs/CONFIG.md#enable-manual-watering) requires agreement on the maximum duration between the valve, adapter and active Bluetooth worker. A mismatch withholds Start. Status and early Stop keep their own checks.

### Weekly and Cyclic

- [Remember a supported plan](docs/CONFIG.md#remember-a-timer-program), copy it to a draft and check individual changes to duration, weekdays, a supported start or the repeat interval. The planner supports more patterns than the editor can send.
- [Switch a daily one-minute plan](docs/PROGRAM.md#switch-from-a-one-minute-weekly-plan) to a three-day cycle. Verify the first run in Galcon BT. Switching back leaves Weekly at one minute. A separate change may be needed to restore the original duration.
- **Save to timer** can change future watering. A draft or a settings save leaves the timer unchanged. If a save loses its reply, use [Verify without saving](docs/CONFIG.md#verify-an-interrupted-save). Never repeat an uncertain save.

### Weather and availability

- [Check Rain off](docs/CONFIG.md#check-rain-off) and [compare the saved plan](docs/WEATHER.md#review-the-saved-plan-before-sharing-weather) before sharing an approximate location. A zero indicator alone cannot clear a previous program warning. Rain advice never suspends watering.
- A timer report cannot establish physical flow. Apple Home can still show [No Response](docs/RELEASE.md#apple-home-availability) after a successful Bluetooth reading. See the [evidence and limitations](docs/RELEASE.md#what-has-been-checked).

## 0.3.0-preview.5 · Earlier reader

This earlier build offered read-only program estimates and draft storage on a Linux Homebridge host. It could not save a program to the timer.

### Included

- Plugin Config now flags a [missing Homebridge version](docs/INSTALL.md#if-saving-the-child-bridge-fails) when you stage an unlinked draft. You can save the draft and defer the separate child bridge setup.

- [Read stored program](docs/CONFIG.md#read-the-stored-program) now explains when the server could not establish Bluetooth contact before requesting status. A failed connection clears the old program card and leaves existing rain warnings in place.

- [Read stored program](docs/CONFIG.md) now allows up to five extra seconds to reconnect if the first Bluetooth connection drops before any request. Garden still sends at most one status refresh.

- [Troubleshoot an unavailable tile](docs/INSTALL.md#when-home-shows-no-response) using the existing status warning and debug timing. Garden can now distinguish an unrecognized timer state from a malformed reply. Neither allows a watering command.

- Plugin Config can [check a linked timer before a forecast](docs/WEATHER.md#in-homebridge-ui-x). A mismatch or an uncertain reading stops that request. Draft forecasts remain a separate choice.

- After a restart, a previously configured valve can [report the end of a short manual run](docs/CONFIG.md#if-homebridge-restarts-during-watering) to a subscribed HomeKit client. Garden checks the same Bluetooth connection and waits for the timer to confirm idle.

- The stored program comparison now credits Open-Meteo beside the forecast result. Before sharing an area, review [what the provider receives and may log](docs/WEATHER.md#what-leaves-your-device).

- When setup cannot verify idle, [check Rain off in Galcon BT](docs/INSTALL.md#when-setup-cannot-confirm-idle) before retrying. A later zero reading now explains how to resume rain advice if a warning still applies.

- [Read stored program](docs/CONFIG.md#read-the-stored-program) can try one more Bluetooth connection if the first drops before discovery. The check keeps its original time limit and sends at most one status refresh.

- If a program check cannot confirm idle and asks you to check Rain off, the editor now withholds recommendations on both drafts. The same rule applies to a nonzero Rain off indicator. You can still see hourly weather. Keep **Read stored program** visible until a fresh check finishes.

- [Check Rain off](docs/CONFIG.md#check-rain-off) in the installed Linux Homebridge UI X editor. Two matching status readings can prompt a check in Galcon BT. Garden leaves the pause and watering schedule unchanged.
- After the bridge sees manual access removed from a controlled valve, restoring permission also requires **Enable Zone** in Home before Start. [Check the saved settings and valve cache](SECURITY.md#old-settings-windows).
- The Homebridge plugin card uses the name **Galcon Garden**. The package name stays `homebridge-galcon-garden`.
- Choose a day count or date without a time to keep the Weekly or Cyclic forecast visible and replace any one-start example with **Suspension end unknown**. Restoring changed settings in the browser clears outdated advice without another forecast or timer request.
- Recheck idle after two matching Weekly or Cyclic samples. If the final check fails, Garden discards both samples. This adds one status read with no extra refresh or change to the timer.
- If a program check cannot confirm idle and asks you to [check Rain off](docs/CONFIG.md#read-the-stored-program), Garden withdraws the earlier timer comparison and keeps your draft. A new matching reading can restore the advice.

- Start the full 12-second [BlueZ search](docs/INSTALL.md#optional-bluez-discovery) after the service confirms startup. A slow reply could hide a second timer with the same identifier. The direct setup tool also checks local access before offering to search.

- When **Rain off** shows days or an **Until** date without a time, use [**Days or date · no time**](docs/WEATHER.md#check-pause-coverage) to review the next draft starts. The guide shows where to find **Cancel Rain Off** during an active pause.
- Explain [what to check if HOOBS shows only the configuration heading](docs/INSTALL.md#if-plugin-config-is-missing-or-blank) while the bridge is running.
- Let a running Garden bridge keep Bluetooth priority when the settings reader uses another copy of the plugin. If the reader detects a worker during a read, it discards the result.
- Preserve the author’s GitHub URL when npm reads the package. Check the author and all three support links during staging.
- The [program reader](docs/CONFIG.md#read-the-stored-program) rechecks both files after testing the bridge lock. If an update replaces either file during the check, the reader stops and discards the result.
- Drop inherited Linux service capabilities before launching the Bluetooth worker or Plugin Config helpers. This lets an ordinary service account use the same checks as a terminal session.
- Show **Review** in place of rain totals and pause advice when a newer timer reading contradicts the program type you compared. Pasted estimates keep their own warnings.
- Clear the [stored rain comparison](docs/CONFIG.md#compare-a-forecast-with-the-stored-program) if the forecast will expire before the first start. This also clears the proposed pause without changing the saved program.
- A HomeKit irrigation valve with status-only setup and separately enabled timed manual watering.
- A local Bluetooth access check, a separate check for Python libraries and BlueZ registration with second-scanner guidance and confirmation of idle before linking.
- A [second Linux scanner](docs/INSTALL.md#use-a-second-linux-scanner) can supply a fresh selection when the bridge lacks local discovery. The bridge verifies idle itself. Terminal discovery now discards results if a direct scan stops early.
- A full Plugin Config editor with manual limits and read-only program estimates. Check time left without turning off manual Stop access.
- Weekly and Cyclic draft planning, comparison tools and a browser simulator using sample data.
- Optional **Rain advice** labels each forecast that meets the threshold and identifies its source. A matching Weekly or Cyclic reading can show the projected end of a one-run pause and the following start. The Cyclic example uses the assumed first date in the garden time zone. Garden sends no pause.
- A linked author badge and optional support links.

### Recovery and verification

- If a Home reader briefly stops listening while HomeKit sends a late reply, Garden can send the missed fields once on the next scheduled idle reading. This requires the same connection and a fresh response. It adds no Bluetooth requests.
- Developer checks can now compare simulated hold readings on both sides of a proposed rain pause end. They reject readings that may cross the boundary when clocks disagree.

### Known limits

Apple Home can remain unavailable after a successful Bluetooth reading. A timer report cannot verify physical flow. Program estimates may be stale, and drafts cannot change the timer’s schedule. Rain decisions are advisory.

See [compatibility and evidence](docs/RELEASE.md), [setup](docs/INSTALL.md) and [safe recovery](docs/INSTALL.md#troubleshooting-and-rollback).
