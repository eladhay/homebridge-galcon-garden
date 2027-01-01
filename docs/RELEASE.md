# Compatibility and evidence

**Source preview `0.3.0-preview.61`** targets one Galcon GL7001A per Linux bridge. Galcon Garden uses the [MIT license](../LICENSE). The npm package remains private. This is an independent project. The project is uncertified. Tests used individual preview.31 components with a real timer. The latest paired Mac checks used a managed adaptation of the valve runtime also used by previews 42, 43, 44, 46, 48 and 52. The one-day pause was set by a separate supervised controller. The installed package offers forecast advice only.

## Read-only rain review

The [terminal review](WEATHER.md#review-one-possible-skip) uses separate connections before and after a wet forecast. Test it on a linked, idle timer with matching settings. Check a change during the forecast, a retained control value, a previous pause, a cancellation and a timeout on either additional connection in simulation. A matched review cannot set a pause. Native automatic skips and protection against a replacement pause remain release requirements.

### What has been tested

**Rain history in Plugin Config.** In isolated Weekly and Cyclic examples, a pending record blocked a new weather review. The editor cleared choices and ignored delayed results when the panel was closed and reopened. Creating and then moving the history folder during review invalidated the first setup choice. These checks used sample profiles and do not establish the timer’s current state.

A temporary read-only helper used the packaged Python reader on one GL7001A. On two independent connections, the stored Weekly program matched six times. All eight status readings showed idle with no rain pause. All six reads of the seven control positions were clear. This checked the reader on a real timer with no weather request.

Two later field checks failed while Bluetooth was connecting. Neither produced a fresh program or pause reading. A separate host check found the adapter powered with Bluetooth LE enabled. That check cannot establish range or identify the cause of a failed connection. The [saved weather review](WEATHER.md#review-the-saved-plan-before-sharing-weather) explains a confirmed connection failure without inferring a mismatch or a pause.

A separate Linux rehearsal used the preview.48 verifier on a temporary installation with a fictional timer, example weather and scripted approvals. It checked the package again during a simulated decision. Both ordinary examples finished within the test deadline. An extra delay prevented the simulated command. Bluetooth and external connections were disabled for that rehearsal.

A later private simulation used the installed program catalog reader on Linux with a fictional timer and weather. It asked separately about a forecast, leaving Garden as the sole operator during the check and one request for the one-day Rain Off setting. Weekly and Cyclic examples each produced one simulated request. An extra delay prevented a simulated request. The sole-operator agreement cannot physically lock the timer.

The automatic control experiment is separate from this package. It has not established safe handling of another operator changing Rain Off at the same time. A matching number of days cannot identify who set a pause. Use Galcon BT to check an existing pause before making any change.

## Weekly and Cyclic field checks

A private test controller used one-minute programs on one GL7001A. A listener heard water start and stop on Weekly and Cyclic runs with no pause. During a second Weekly test with Rain Off, the listener heard no water throughout the scheduled minute. The timer reported a pause before and after that minute. The Bluetooth connection failed during the minute, and no flow meter was used.

After the unpaused Cyclic run, four program readings on two connections agreed. Only the stored Start In field differed from the earlier program, changing from zero to three. The reader missed the countdown. These results leave the next run and three-day recurrence unverified. [Read stored program](CONFIG.md#read-the-stored-program) can now show a notice for this specific shape. Offline tests cover the notice and rejection of conflicting readings.

The private controller also set and cancelled a two-day test pause under supervision. A stored value cleared while the pause indicator remained active. The same readings could describe a pause someone else set. The installed plugin cannot set, change or cancel a pause.

During a second Cyclic test with Rain Off, the owner heard no water throughout the scheduled minute. Two connections on either side of that minute showed a pause and an inactive valve. A reply on the second in-minute connection failed the idle check. The exact cause is unknown. The stored counter advanced to three in both Cyclic trials, so the counter alone cannot establish flow. After the last test, the private controller cleared that specific pause and restored the original Weekly program. Two fresh connections confirmed the complete program.

## One-day trial with sample rain

The forecast and planning modules from an installed preview.43 processed example rain. A separate, supervised test controller checked the original Weekly program, idle state and absence of a pause before sending one experimental one-day request to the real timer. No live weather service was contacted. Two independent connections showed an indicator of one. Two more still showed one after the [Mac visit](#cold-visits-with-and-without-rain-off), even though the retained control field had cleared.

Two observation windows inside the scheduled run and one afterward showed the valve inactive and the pause indicator present. The check before the run and the first in-run check did not produce complete pairs. There was no flow measurement. These samples are consistent with a skipped run.

The indicator remained one shortly before local midnight and was zero just afterward. A later timed check stopped before connecting because local reference copies were missing. After the original files were recovered and their hashes verified, a separate check confirmed zero, an idle valve and the unchanged Weekly program. The test controller sent no cancellation. The observations leave the exact clearing time and the following watering unverified.

### Recovery simulations

The [single-run rehearsal](../DEVELOPMENT.md#exercise-a-single-forecast-review-offline) checks consent, short-lived readings, competing reviews and lost responses using disposable data. It cannot operate a valve. The controller’s ability to protect a pause set by another operator remains unverified.

## Read an interrupted return

[Verify an interrupted save](CONFIG.md#verify-an-interrupted-save) compares the stored schedule with both sides of the last attempt. If a change back to a longer duration was interrupted, the earlier setting can still be the short test plan. A separate first-plan check compares the complete program with the first capture.

## Review permissions before saving

The [permission table](CONFIG.md#allow-schedule-edits) compares the opening settings of a saved link with the proposed settings. The dashboard tests use a synthetic profile to check the two columns, a narrow layout, three permission saves and four visits without a request to the timer. The table cannot confirm live access, valve state or a program change.

## Moving from the program reader

The earlier reader (`0.3.0-preview.5`) could read a program and store a draft. This source adds an installed editor that can replace a supported program. Follow the [upgrade checks](INSTALL.md#upgrade-from-the-reader) before changing an existing installation.

Check the source revision if your reader reports preview.5. Revision `63d9977` lacks the manual limit check with the active Bluetooth worker. Revision `db6bc68` added it without changing the version.

- **Start and Stop** in Home require manual access. Before Start, the valve, adapter and current Bluetooth worker must agree on the maximum run time. Disagreement blocks Start. Early Stop has its own checks. [Check manual control](CONFIG.md#enable-manual-watering).
- **Save to timer** requires a saved **Status only** link, a separate [permission](CONFIG.md#allow-schedule-edits) and review. Home loses Start and Stop in this mode. Check idle and actual shutoff before switching. Reinstalling the editor can restore a previous grant.
- **Drafts** cover a wider range than [supported timer changes](PROGRAM.md#which-changes-can-reach-the-timer). The program runs independently of Homebridge. A stored delay cannot prove the next run. A return to Weekly may require a separate duration change.
- **Weather advice** works offline with the sample or an imported forecast. Requesting a live Open-Meteo forecast shares an approximate area and the network source address. A failed idle check that suggests Rain off withholds advice in both planners. Check the valve and any pause in Galcon BT. A fresh full program read can clear the warning. A zero indicator alone cannot. Automatic rain skips remain off.

## Evidence from earlier builds

The following checks used earlier versions. A successful test in a disposable dashboard or a simulated connection does not verify a paired installation.

On Linux ARM64 with Homebridge 2.6.0 and UI X 5.31.0, separate sign-ins to a test dashboard covered a one-minute Weekly reference, a three-day Cyclic switch, moving the projected first day in both directions and returning to Weekly. Each approved change sent one simulated save. Two final readings matched the original 20 sample bytes. The next run, actual recurrence and physical flow still need independent observation on hardware.

A separate test used a sample profile to grant, keep and remove schedule permission. The [illustrated steps](CONFIG.md#allow-schedule-edits) show the saved and unsaved choices. Settings changes sent no program write. Check the active permission after every upgrade or rollback.

## Installed schedule checks

An installed preview.37 settings process refused the first local history check before any Bluetooth exchange or weather request. An isolated reproduction found two independent causes. The package now includes a top-level license file and a terminal tools directory. The launcher accepted neither. Preview.38 checks the file type and permissions and recognizes the five expected terminal files. It still refuses unexpected Python modules, incorrect file types and incomplete tool directories. [Recovery steps](CONFIG.md#check-schedule-editing) preserve the existing settings and history.

## What has been checked

| Area | Evidence | Remaining limit |
| --- | --- | --- |
| Preview a return to the first saved plan | The installed dashboard compared a Weekly duration and a Cyclic repeat using simulated timer readings. Both reviews were cancelled without sending a save. The preview also worked with editing disabled. | These checks establish preview and cancellation only. A real save and return need independent readings from the timer. |
| Saved-plan weather review | The installed dashboard test links a local history in each isolated profile. Weekly and Cyclic matches each make one intercepted forecast request after consent. A duration mismatch and a profile saved again after matching each make zero. The review leaves the linked record intact and never saves settings. | Simulated timer and forecast. The [first result](WEATHER.md#read-the-first-result) describes the comparison made before sharing the area. It cannot skip a run or establish that a pause ended. |
| Local rain history | In an earlier isolated trial, two sample accounts in Homebridge UI X each cancelled once, created one record and reopened it after a fresh login. The saved configuration stayed unchanged. | The local record cannot confirm that a real pause belongs to this bridge. There is no automatic rain control. |
| [Rain history setup](WEATHER.md#local-rain-history) | Under emulated 32-bit Linux, the settings process stopped before creating a folder when Node denied the directory flush. The same Weekly and Cyclic sample profiles linked after a fresh decision with storage available. | This test used the revised code before the version change. A later storage failure can still leave an incomplete record. |
| First dashboard setup | On Linux, Homebridge UI X 5.31.0 saved a draft but failed to create the child bridge in standalone mode while offline. The [same profile under the Homebridge service](INSTALL.md#if-saving-the-child-bridge-fails) kept the account and draft. Homebridge 2.6.0 started a single unpaired child twice with the same identity. | This test used a local archive without a timer. It did not test a registry install, radio access or Apple Home pairing. |
| Copy a remembered program | An earlier editor copied the program from a real timer into a draft during a signed-in visit. The separate follow-up connection failed. A later check confirmed the original program. Simulated checks covered Cancel, a Rain off warning and conflicting readings. | Repeat the copy on this build with an independent readback. A draft copy cannot confirm a timer save. |
| Initial setup | Simulated terminal tests cover a second Linux scanner, hidden prompts, cancellation, stale results and a successful idle check. An interrupted direct scan discards the selection. The editor requires a successful library and service registration check before offering BlueZ search. Simulated results cover an unregistered service, missing libraries and an inconclusive check. A simulated slow BlueZ startup still leaves a full search window to catch conflicting identifiers. | A complete transfer between two physical Linux hosts still needs verification. |
| Bluetooth and valve | [Preview.31 on a GL7001A](#one-minute-test-on-a-real-timer) covered Start, a falling countdown, early Stop and automatic expiry in isolated Homebridge instances. | These checks cover one controller. Neither test measured water flow or used the paired Apple Home tile. |
| Program reads | The [preview.31 settings server](#weekly-draft-check) read a Weekly plan on a GL7001A. A test client confirmed the summary from that reading. | The confirmation reused the summary. It cannot establish a new connection or the next run. |
| Program changes | The signed-in [preview.26 editor](#weekly-and-cyclic-on-a-real-timer) changed the Weekly start, switched to Cyclic, moved the first day both ways and restored the entire program. | The current editor still needs a real save and return. Interrupted saves and scheduled starts need separate hardware checks. |
| [Paired Apple Home](#cold-visits-with-and-without-rain-off) | On the latest managed build, two cold Mac visits ended Off, one during a one-day pause and one with the indicator clear. Both briefly showed Updating. | One installation and one timer. The paired display during a two-day pause remains unverified. |
| Homebridge | Isolated tests exercise plugin discovery, settings, restarts, cached accessories, loss of Bluetooth and removal of manual access. A separate manual test used the Homebridge API and real Bluetooth. | The restart and fault tests use simulated radio responses. A paired Home installation can behave differently. |
| Dashboard | Browser tests exercise saved drafts, simulated forecasts and one-time countdowns with manual access on and off. | A host may display a simpler form. The [HOOBS configuration page](#hoobs-configuration) opened without settings. |
| Weather | Synthetic forecasts exercise hourly thresholds, missing data, expired forecasts and multiple starts inside a proposed pause. The editor also tests an unknown end before, during and after a program read, and clears stale advice when the browser restores changed settings. Clock tests check that the stored comparison clears if the forecast will expire before the first Weekly or Cyclic start. Both examples check that the following start falls outside the proposed pause. Cyclic tests cover garden midnight and clock changes. | A prediction cannot establish actual rain, a controller suspension or independent resumption of watering. |

For supported software ranges, see the [package engines](../package.json). A compatible dashboard can impose additional requirements. Use the [Linux setup guide](INSTALL.md) for the radio and account checks.

### Weekly duration on a real timer

**Earlier trial.** One signed-in visit shortened a Weekly program. A second visit restored it. Each visit sent a single save after review. Two independent readings matched the temporary program. After restoration, two follow-up connections failed before the timer received a request. A later read-only check matched the entire original 20-byte program twice. Neither save was repeated.

**Preview.26.** Two separate signed-in visits each sent one save. An independent reader confirmed the shorter duration. After the return, two independent connections each matched all 20 bytes of the original program.

The separate comparison confirmed the stored program. It could not confirm a scheduled start, physical flow or how a different build would behave. If a reply is lost, [check the receipt without saving again](CONFIG.md#verify-an-interrupted-save).

### Weekly and Cyclic on a real timer

A signed-in Homebridge UI X installation ran the preview.26 editor against one GL7001A. The trial shortened a Weekly plan, moved its start and put that start back. It then switched to Cyclic, moved the first day forward and back, returned to Weekly and restored the original duration. Each of the eight changes used a single save and a separate readback. After the last change, two independent Bluetooth connections matched all 20 original program bytes.

**Check the duration after switching back.** The return to Weekly restored the short reference used for the switch. Restoring the original duration required [a separate review and save](PROGRAM.md#change-duration-only). If a reply goes missing, [verify the attempt](CONFIG.md#which-program-is-on-the-timer) before considering any further change.

The schedule modules and program server matched across the tested preview.26 and preview.31 packages. The editor changed between them. The hardware trial established what the timer stored. Actual calendar recurrence, the paired Home display and physical flow remain separate questions.

### Schedule changes

After an interrupted calculated switch, two connections can confirm either the remembered one-minute Weekly plan or an independent return to the exact 15-minute Weekly plan captured first on this installation. Only the latter records a separate `restored` outcome. Older editors cannot read that entry. A cached page that cannot identify this recovery option is refused before a timer connection. After midnight, matching Cyclic settings leave the receipt open because the first day is uncertain. Simulated tests cover both switch directions, conflicting bytes on either connection, a missing or later capture and a date change during verification. This recovery path still needs a physical timer check. Never repeat Save to check the result.

**Remember** requires two separate connections and matching program readings. If a connection fails before the first request, the editor can close it and try opening it once more within the original deadline. A lost reply ends the check. Review, Save and recovery keep their existing limits. Offline tests cover interrupted connections, the reader lock and changes to the installed files while waiting. The effect on physical timers still needs verification.

The [local schedule check](CONFIG.md#check-schedule-editing) checks the saved configuration and service account, installation layout, folder access, time zone and review window. It has no path to Bluetooth, a save or an automatic change of permission. A separate check still has to resolve any pending receipt and verify the live program. Include stale editor windows and an approaching clock change when testing the installed release.

The installed editor can replace the active program after a separate review. A saved **Status only** link blocks Start and Stop in Home. Reviewing and saving changes also requires a separate saved permission. With manual permission on, the program view is read-only. The offline preview has no live save path.

The installed editor also offers [repeat changes](PROGRAM.md#change-repeat-only) from a single remembered reference. The current editor supports a new duration after changing days and a new repeat setting after changing minutes. Each save needs its own current reading. Before release, verify both edit orders on hardware, compare every program byte and test interrupted recovery. Keep a compatible reader for follow-up edits even after restoration. Verify that an earlier reader can handle the receipt history before rolling back. Keep the matching reader available if the earlier one cannot. Preserve the history even when the visible plan has been restored.

Earlier timer checks verified selected changes and restoration using other tools. A complete program match proves only what the timer returned. A Cyclic save may shift the first run. Check the active program and **Next irrigation** independently. [Verify an interrupted save](CONFIG.md#verify-an-interrupted-save) without resending it.

### HOOBS configuration

The HOOBS scope is the [seven basic fields](INSTALL.md#basic-settings-form). An offline replay with sample catalog details showed a basic form. A missing catalog result could leave the page blank. The cause of a blank pane in a live client, a native installation and reliable saving remain unverified. [Keep an existing pairing](INSTALL.md#if-plugin-config-is-missing-or-blank).

### Manual access after a restart

The [short countdown check](CONFIG.md#if-homebridge-restarts-during-watering) uses simulated timer responses. Tests cover a listener arriving before or just after the first manual reading, a duplicate Start, an overlapping Stop and loss of the original connection. A missing final reading cannot establish that water stopped. A test client receiving a HomeKit event cannot establish what Apple Home displayed.

An isolated host test with simulated Bluetooth reproduced an old form restoring manual permission after the bridge had seen it revoked. The updated plugin kept **Enable Zone** off on reload, refused Start and still accepted Stop for a simulated manual run with permission. This did not prevent the host from saving the stale form. If the bridge never saw revocation, it could not distinguish the old form from an ordinary restart. See [cache limitations](../SECURITY.md#old-settings-windows). A paired hardware check remains open.

### A saved plan from the terminal

The [installed terminal check](WEATHER.md#check-a-saved-plan-with-plugin-config-closed) accepts the next saved start today or tomorrow with the dashboard closed. Starting Homebridge does not run the command. The local review precedes any city entry. Approval covers a Bluetooth comparison and one forecast. Overnight tests use fictional Weekly and Cyclic plans, simulated timer and forecast replies and a garden date change. A Cyclic test with the previous delay still present stops before requesting weather. They cannot show that a real start was skipped or that watering resumed.

### Rain off comparison

On one GL7001A, the connected Galcon BT app showed a day picker before a pause. During a one-day pause, it displayed an **Until** date without a time and a **Cancel Rain Off** button. The owner used that button and reported that the picker returned to zero and the expected next irrigation reappeared.

The reader took two matching status samples and two matching program samples on each visit. All 20 program bytes matched the starting record before, during and after the pause. Of the three status positions compared against the normal idle signature, only the last byte differed during the pause. It returned to zero after cancellation. The comparison excluded a possible battery field.

Offline tests use synthetic replies to verify that a status refusal stops a program check before the first sample or discards both matching samples at the final check. The final read uses the same connection and deadline and sends no additional refresh. The **Rain off** reminder is a troubleshooting step. The field comparison used a separate reader.

In synthetic editor tests, a program check that prompted a Rain off review withheld recommendations and possible restart times across both drafts. The warning survived a switch of tabs, a focused reading and a discarded comparison. A current, visible full reading on the same link could clear it. These checks cover the open editor and do not establish whether a physical timer paused or resumed.

The installed editor’s separate [Rain off check](CONFIG.md#check-rain-off) displays the final status value only after two matching idle-shaped samples. Its simulated checks cover both access modes, stale replies and permission changes. In a separate preview.31 check, the reader on the real timer received the unpaused pattern twice after one refresh. A test editor replayed a reconstructed response with the same indicator and delay. The live check did not use the dashboard button.

A later test used two separate connections at each step. An inactive indicator changed during a one-day pause set in Galcon BT and returned to zero after explicit cancellation. The stored program matched on every read, and the owner confirmed the expected next irrigation. A separate control field still differed from its initial value after cancellation.

In a further one-day trial the control field was clear while the status indicator was still one. After an earlier cancellation, the field still differed when the indicator returned to zero. It cleared by a later check before the next app test. The duration is unknown. A retained value cannot establish who paused a timer or when watering resumes. This preview cannot set, edit or cancel a pause. Automatic rain skips remain unavailable.

### One-day Rain Off

The owner set one day in Galcon BT and left the pause in place. The app displayed an end date without a time and still listed the next irrigation. The Bluetooth host lost power and restarted during the study. The owner reported that the timer stayed powered. The reader checked the enrollment and stored program again before the timed observations. There was a gap in monitoring.

| Check on one GL7001A | Result |
| --- | --- |
| Scheduled period | Six connections before, during and after a programmed start returned 12 matching inactive readings. The indicator was one. No countdown was seen. This is consistent with suppression of the usual run. A shorter event could have fallen between samples. |
| Change of date | Four connections spanned local midnight. The indicator was one on both visits before midnight and zero on both visits after it. The nearest visits were each within 50 seconds of midnight. No cancellation was requested by the reader. |
| Independent follow-up | Two later connections returned an inactive valve and zero indicator. All four program reads matched the original. The stored program also matched at both ends of each timed observation. |

In this trial the indicator cleared well before 24 hours had elapsed. A calendar-day interpretation fits the observations. The exact transition time and behavior on other timers remain unknown. These readings cannot establish who set a pause, whether water flowed or whether irrigation resumed at the next eligible start. The external reader was separate from the installed plugin.

In the [pause coverage preview](WEATHER.md#check-pause-coverage), keep **Days or date · no time** selected for a date-only display. The result from one device cannot supply an exact end time for your plan.

### Two-day Rain Off

The owner selected two days in Galcon BT and then cancelled the pause. Each sampled status showed an inactive valve. Its status indicator changed from zero to two and back to zero. The program matched the original on all twelve reads. A separate control field still held the cancellation value several minutes later. A later check found it clear. The effect of reopening the app is unknown.

**Separate supervised experiment.** With the owner present, a private test sent one two-day Rain Off request to the same GL7001A. Two independent connections confirmed the pattern seen in the app test. Galcon BT showed the expected end date. The owner cancelled in the app. Two new connections confirmed an inactive valve and a zero indicator. The original program matched on every read. This experiment did not establish how to edit a pause, cancel it from Garden or distinguish a pause replaced by the owner. The test sender is outside this package.

**Display in preview.42.** Home can show **Off** after two matching inactive readings with the indicator observed in either the one-day or the two-day test. In simulations a changed second reading, an unexpected indicator or a nonzero countdown blocked this result. A pause reading cannot confirm a pending command, enable Start or Stop, or authorize a schedule change. The paired display during a two-day pause remains unverified.

### Rain off timing

A separate read of an idle GL7001A matched the original program twice. After connection and profile checks, the first status took about 1.7 seconds from the start of the refresh step. The final status after both program reads arrived about 3.8 seconds from that same starting point. The reader sent no suspension or watering command.

The experimental rain checker requires controller evidence less than 1.5 seconds old. The comparison tool waits 1.2 seconds after a refresh and another 1.4 seconds between program reads. This sequence cannot meet the study limit, even with an open connection. The measurements cover one visit. They establish neither a suspension nor a release time. [Rain advice](WEATHER.md) remains a manual decision.

### Weekly draft check

**Preview.31.** A test client asked the packaged settings server for the Weekly program. A real Bluetooth read matched the expected days, start and duration. Confirming the copy in the same process reused the reading. The client never saved a draft or changed the timer.

**Earlier dashboard trial.**

In a test dashboard, the packaged editor in Chrome used a temporary copy of the packaged settings server on HOOBS. The server used a real GL7001A link. The dashboard supplied a sample **Status only** profile.

1. **Time one idle check** reported idle. **Read stored program** obtained two matching samples in a separate request.
2. The editor warned that the synthetic forecast would expire before the next Weekly start and advised checking again. The warning stayed visible when switching to the day-count view and back. The browser made no weather request.
3. **Review as draft → Replace preview** used the existing reading. The selected weekdays, numbered start, time and duration matched the reference. Rain advice was off in the copied draft.
4. Switching from a fixed pause example to the [day-count view](WEATHER.md#check-pause-coverage) cleared the earlier estimates and showed the next two draft starts.

No settings were saved. This check did not exercise the native HOOBS form, suspend irrigation or verify when watering would resume.

### Rain Off and schedule review

An earlier build read the program and copied it to the draft on a real timer. The separate review was blocked before approval. The saved history showed no attempt to change the program. A separate Rain Off check failed during Bluetooth connection setup. The review failure remains unexplained.

In simulated tests, the updated Rain Off reader closed a failed socket and opened a new one before discovery. It requested one refresh and compared two matching status readings. The initial schedule review also recovered from a lost opening. Once the first connection carries a request, neither check can reopen it. The original approval, save and independent confirmation steps still apply. On a real timer, the preview.31 Rain Off reader recovered on its second opening before discovery. After one refresh it received two matching readings with a zero indicator. Recovery through the signed-in button and a reconnect during the initial schedule review still need hardware checks.

### Reconnecting before a program read

In simulated Bluetooth tests, **Read stored program** closed a failed socket and connected on the second attempt. The two attempts took longer than 13 seconds together and finished within the 18-second limit. The reader sent one status refresh and checked two matching program samples. A busy bridge or a disconnected editor stopped the check. Once discovery starts, the reader cannot reconnect.

The [settings editor](CONFIG.md#read-the-stored-program) can also report a failure before the first request. Simulated checks covered both access modes. Two failed connections sent no timer requests and produced no draft to copy. A later failure or an uncertain result still gets a separate message. The editor preserves any existing rain warning.

These tests cover the connection logic. The editor can still report that a real timer is unavailable. This change leaves manual watering and program saves untouched.

### Program reads during an update

Local socket tests replaced the reader or Bluetooth worker file during a lock check. The reader stopped before sending a ready request, left an unread reply on the socket and discarded a reply already received. A worker that keeps using an older copy can hold a different lock. The reader also checks for [known Garden workers](../SECURITY.md#how-garden-detects-a-busy-bridge) on the same Linux host.

In a field check with separate copies, the reader reported busy before opening a socket. After the worker exited, the same reader returned a Weekly estimate from two matching samples. This check covered the reader helper. A different launcher, account or process namespace can hide a worker. A worker can also start after a check or run without a lock. Keep one bridge and wait for updates to finish.

## Apple Home availability

### Cold visits with and without Rain Off

The managed bridge was updated without changing the pairing. The installer stopped at a startup verification check after Start. Independent verification found the new worker, a stable replacement listener, both installed copies, the original settings, pairing and the original Weekly program. The specific reason the first check failed is unresolved.

On the Mac, we opened the Home overview without opening the valve’s details. The first few seconds were unreadable. With Rain Off clear, the tile settled at **Off** after about eight seconds. With a confirmed one-day pause, it settled at **Off** after about ten seconds. In both minute-long visits the tile briefly showed **Updating**. No readable sample showed **No Response**. This result describes the tested installation. It cannot guarantee recovery on a different network or timer.

### Earlier managed builds

**During an earlier one-day pause, the same Mac showed No Response.** After the owner set one day, the app displayed an end date and still listed the expected irrigation time. Two reader connections found the same inactive pattern with an indicator of one and the unchanged program. Preview.38’s installed settings child, using a temporary profile and test parent, also read one and withheld the saved-plan forecast. It issued no forecast request.

In the next cold overview, Home showed **Off**, **Updating**, then **No Response** through the rest of the minute. The paired worker and Bluetooth traffic were present. This sequence is consistent with the earlier worker rejecting the pause pattern. The observation alone cannot identify the cause.

**After the indicator cleared**, the same paired Mac showed **Off**, then **Updating**, then **Off** again in about eight seconds. It stayed Off for the rest of the minute without opening details. The bridge host had restarted since the earlier visit. This observation cannot isolate what restored the display. Both visits used the earlier managed runtime.

**Preview.39 display checks.** In that preview the worker required two matching full replies at least 0.6 seconds apart. Both had to carry the tested inactive pattern, zero time left and an indicator of one. Home can display Off. A pause reading cannot authorize a command or clear a previous watering guard. Simulated tests include delayed responses, interrupted displays, changes between reads and a returning Home reader. A separate test ran preview.39 on the physical Linux host with a real timer during the pause. An isolated Homebridge process answered an in-memory Home request with no activity, zero remaining time and no fault. All four handlers logged slow reads. The worker exited normally. That isolated check used preview.39. The later paired test used the updated display code.

**Two cold visits on the updated bridge.** After the Rain Off indicator cleared, a managed bridge was updated with the display change. The startup check stopped when another process appeared. A separate verification confirmed that the new worker was running, the existing pairing and settings were intact, and the original Weekly program still matched.

The paired Mac opened the Home overview twice, more than three minutes apart. Neither visit opened the valve details. The first showed **Off** by about five seconds. The second showed **Off**, **Updating** and one sample of **No Response**. It recovered to **Off** by about eleven seconds without a tap. Both visits ended with **Off** after roughly a minute. Neither tested an active pause.

**After moving the bridge**, the timer still answered direct Bluetooth checks, but three Mac visits ended in **No Response**. On the same Mac, TCP connections to the bridge succeeded over Ethernet and timed out over Wi-Fi. After wireless access returned, both cold visits ended at **Off** without opening details. One briefly showed **No Response** and settled by about twelve seconds. The other settled by about nine seconds without a warning. The tests cannot isolate which network change restored access. [Check both connections](INSTALL.md#when-home-shows-no-response) before changing pairing or permissions.

In a separate simulation with Homebridge 2.6.0, a verified reply after 8.49 seconds arrived within the display deadline. When the reply arrived at 9.30 seconds, the first request had already timed out at about 8.75 seconds. The late reply restored all four fields. The real radio trace cannot establish why Home briefly showed the warning. Record even a warning that clears on its own when you [check the Home tile after an update](INSTALL.md#check-the-home-tile-after-an-update).

**Earlier, two cold overview checks passed without the pause.** An earlier visit showed **No Response** while the bridge host was unreachable. After connectivity returned and the managed runtime was updated, the first visit showed **Off**. A second visit more than three minutes later showed **Off**, then **Updating**, then **Off** again after about nine seconds. Both visits lasted about a minute. Neither required opening details.

The new Bluetooth worker was observed on both visits. The first **Off** appeared before radio traffic and could have been cached. A separate timer read confirmed idle and the expected program. The tests cannot isolate the effect of restoring network access from the software update. A timer can still report idle to the bridge while a client shows a warning. Opening details can request another read.

### Check which connection failed

The dashboard, Garden child bridge and Bluetooth timer can become unavailable independently. If Home shows a warning, [check each in turn](INSTALL.md#when-home-shows-no-response). In the status-only editor, a failed request to the settings service leaves the timer state unknown. The editor discards an idle result if you close the panel or leave the page during a check. This change affects Plugin Config only.

### When Bluetooth drops before discovery

If a Bluetooth connection fails while it is still opening, Garden can try one replacement for a status read. For an ordinary connection loss after 1.2 seconds or a qualifying pending connection error after four seconds, Garden checks who is listening. Up to 6.45 seconds into the first attempt, an authenticated controller from that same request must still be listening for **Active** or **In Use**. Garden checks again before letting the replacement connect. A valve tap takes priority. This recovery path never repeats a timer request or a watering command.

The first Home request keeps its 8.75-second deadline. A slow replacement can still supply a verified update after the request fails. In tests with disposable HomeKit pairings, the simulator reported two kinds of connection loss at 5.4 seconds. In each case the listener received the fresh countdown after its request timed out, without a second read from the client. A real connection failure can have a different cause. Check Apple Home separately.

**After the first read times out**, a controller can continue listening without asking again. If the pending Bluetooth connection then fails before discovery, Garden can try one more connection to read status. The same authenticated connection must have requested **Active** and **In Use** together and still be listening for both after the reply. A later valve display read has its own eligibility rules. The extra attempt can take more time on the radio. It never repeats a watering command.

**Simulated results.** A disposable HomeKit client made one overview request. Its three fields all timed out. In two tests the worker then reported a pending connection failure, at 11.2 and 11.6 seconds. After the replacement connected, the same client received the current activity and remaining time. The first test reported idle and the second reported 58 seconds remaining. Both Homebridge 2.5.1 and 2.6.0 passed. This check used a simulated timer. It cannot establish Bluetooth range, the reason for a particular failure or what Apple Home will display.

### When a controller misses an update

A controller can stop listening while HomeKit is waiting to send a batch of updates. If another listener stays connected, Garden can detect the gap on the original connection. When that reader returns, Garden checks for a fresh idle reading from the same Bluetooth worker. It can then send just the missed fields once. The opportunity expires after 15 seconds and uses the next scheduled reading. A newer read or a tap takes priority.

In a test with the Homebridge library and a simulated timer, the first reply arrived after 9.4 seconds. The returning reader missed all three activity fields on the previous build. The updated build delivered all three on the next verified idle reading. The other reader received no duplicates. This simulation cannot establish what a paired controller displays.

**Status Fault is a fourth field.** A controller can receive all three activity updates and still miss the event that clears a fault. Preview.32 ties this correction to the reading that missed the controller’s deadline. If the same authenticated reader starts listening again while the reading is still valid, it can receive the clearance without another Bluetooth request. A newer request on that field, a changed worker or a valve command takes priority.

With a simulated timer and disposable HomeKit pairings on Homebridge 2.5.1 and 2.6.0, the previous build missed this fourth field. With the same 9.4-second delay, preview.32 delivered all four values to the late reader in one batch. The existing listener received each correction once. No valve command was sent. The test checks delivery to the client. We still need to check what Apple Home displays with this build.

Paired clients have shown both spontaneous recovery and persistent warnings. A warning during a possible scheduled run remains unresolved. The display alone cannot identify the update that reached a client or establish whether watering was active.

### Check a real visit

Check each stage separately.

1. **First reply.** Did a valid reading arrive within the plugin’s 8,750 ms Home display budget? Setup and diagnostic checks can wait longer.
2. **Field validity.** A status result can leave the type of run or remaining time uncertain. Neither a failed read nor an expired estimate establishes idle.
3. **Delivery.** An update offered by the bridge does not prove that a subscribed controller received it. Even receipt by a test client cannot establish what the paired phone displayed.
4. **Display.** Check the overview on [two cold Home visits](INSTALL.md#check-the-home-tile-after-an-update). Close Home on all clients for at least three minutes before each visit. Compare the valve details after the second visit. Keep the existing pairing.
5. **Permission.** Display recovery never grants manual access. A new start still requires permission, an enabled zone and successful checks.

Keep manual watering disabled during an unreliable new setup. Avoid starting water, changing pairings or weakening freshness checks to investigate display behavior.

## Manual watering limits

A valve in Home represents the timer’s reported state. Garden has no flow sensor. Status-only mode blocks both commands. A manually enabled valve can also stop a recognized manual run early. A scheduled or ambiguous run must be checked on the timer.

The restart default is one minute, with a five-minute initial maximum. Settings accept whole minutes up to 180 minutes. Runs over five minutes are experimental. A control shown in Home or a successful simulation cannot validate a long physical run.

If a reply is late or absent, the timer may already have acted. **Do not repeat an uncertain Start.** Check the valve immediately. If water continues after Stop, use the local shutoff. Disabling a zone, closing Home or restarting the bridge cannot end the run.

### One-minute test on a real timer

**Preview.31.** Two isolated Homebridge tests used real Bluetooth and a one-minute limit in both the service and the worker.

- **Early Stop.** Homebridge read 60 then 55 seconds remaining. The timer reported 50 seconds just before Stop. One Start and one Stop went out about 12 seconds apart. Two subsequent readings showed idle.
- **Automatic finish.** After one Start the client read 60 then 55 seconds remaining and stopped polling. The worker followed the countdown until the timer reported idle. Before the next client read, the cached Homebridge values showed Off, zero seconds left and no fault. No Stop was sent.

After each trial, a separate connection confirmed idle and two complete matches to the starting program. These checks did not use the paired bridge or measure water flow.

**Earlier tests.** An earlier isolated plugin instance on Linux used Homebridge 1.8.4. The test set the default duration and maximum per run to one minute and sent one Start. It sent one Stop about 12 seconds later.

| Observation | Result |
| --- | --- |
| Homebridge replies | Start took 3.4 seconds and Stop took 3.2 seconds. |
| Remaining time | Homebridge reported 60 seconds, then 55. The timer also reported 50 seconds before Stop. |
| Early Stop | The timer reported idle twice, more than four seconds apart, well before the minute expired. |
| Stored program | Two reads before the test and two after it matched the original program in full. |

Those results cover early Stop. Reply times include the checks around each command.

**Automatic expiry on the same timer.** A separate instance sent one Start with a one-minute limit and no Stop. Homebridge reported 60 then 55 seconds remaining. The test client stopped reading. The plugin continued to receive a falling countdown and then verified idle. Before the next client read, the service showed Off, zero seconds remaining and no fault. The first independent reconnect failed. A new read-only connection confirmed idle and two full matches to the starting program.

Both trials used isolated plugin instances. Timer reports cannot establish the duration of physical flow or how quickly Apple Home will update. A [separate paired test](../DEVELOPMENT.md#paired-expiry-check) uses a simulated timer to check delivery of the Off event while the client stays subscribed. For your own setup, follow the [supervised manual test](CONFIG.md#enable-manual-watering).

## Review without a timer

Try the [browser samples](../README.md#try-the-editor-offline), [compare two drafts](PROGRAM.md#compare-two-plans) and [inspect fictional rain](WEATHER.md#try-sample-weather). The sample pages use no live valve. Requesting real weather is a separate choice that shares an approximate area and network address.

For repeatable checks see [development](../DEVELOPMENT.md). Report routine issues with [minimal public details](../CONTRIBUTING.md#report-a-problem). Keep security concerns [private](../SECURITY.md#report-a-concern-privately).

## Distribution

Source visibility and npm publication are separate decisions. The preview retains the [third-party notice](../homebridge-ui/vendor/LICENSE) and [forecast attribution](WEATHER.md#forecast-credit-and-permitted-use). Review the relevant terms before redistribution. For an existing installation, use the [update and rollback checks](INSTALL.md#troubleshooting-and-rollback).
