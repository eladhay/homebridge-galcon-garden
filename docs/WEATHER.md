# Rain advice

**Garden never pauses, skips or starts real watering based on weather.** You can review a draft or compare a saved plan with the timer before asking for a forecast. Check the active timer program independently before deciding what to do.

## Try sample weather

1. Open the [sample editor](../README.md#try-the-editor-offline). Under **Programs & rain · Preview**, choose a [Weekly or Cyclic draft](PROGRAM.md#what-the-planner-supports) and check the time zone.
2. Set **Simulate conditions** to **Ready and idle**. Enable **Rain advice**. Choose **Use sample** if offered, then select **Mixed week**. Look for the **Sample weather** label.
3. Review **Next three times**. Change the hourly chance or total rainfall threshold. Each start has its own window, so a later run can get a different answer.

For a separate example, open `demo/Galcon-Rain-Check.html` from the extracted source. Leave the area empty. Under **Rain by start**, select an occurrence and expand **Show all 12 hours**. The initial weather is fictional.

## Local rain history

This optional setup links an empty local record to one saved timer. The record can help the editor recognize the same profile on a later visit. It contains no rainfall measurements. Creating it leaves watering alone and sends no Bluetooth or forecast request. You can use rain advice without it.

1. Open the installed Linux Homebridge UI X editor with a linked, enabled timer and a saved draft with **Rain advice** enabled. Use a Weekly plan with one start or a Cyclic plan in days. Close other editors. [Resolve any unfinished timer save](CONFIG.md#verify-an-interrupted-save) before continuing.
2. Open **Rain history on Homebridge** and choose **Check saved history**. Check the timer ending, program type, time zone and access mode. If the record is already linked, stop here.
3. If you have used this feature before, moved the server or restored a backup, recover the complete original profile before continuing. An absent record alone cannot prove first use.
4. Only on a genuine first visit, read both choices. Select **Cancel setup** to leave without creating anything, or check both boxes and choose **Create local history**. Creation takes effect immediately. The Homebridge Save button is separate.
5. Reopen the editor and check again. If a visit ended unexpectedly, inspect the result before taking any other action. A timeout can leave a record on disk. Preserve the profile if the check fails.

If **Create local history** fails, reopen the editor and choose **Check saved history**. If the check fails or shows no record, ask the server administrator to check storage and permissions before trying again. Some hosts allow Homebridge to create folders but prevent it from confirming that changes reached storage. The editor checks for this restriction before it creates the history folder. A later failure can still leave a partial record.

The examples below use two independent sample profiles and the same fictional timer address.

| Weekly example before creation | Cyclic example after checking again |
| --- | --- |
| ![Both first-use choices for a sample Weekly timer](images/history-setup.png) | ![A linked record for a sample Cyclic timer](images/history-linked.png) |

Keep the entire Homebridge profile and its backups private. Replacing the profile, changing the configuration path or moving to another account can break the link. Never delete a record to clear a warning. A linked record cannot establish who applied a pause on the physical timer.

### Rain check pending

If **Check saved history** finds an unfinished entry, the settings page can show **Rain check pending**. This is a local record. It cannot tell you whether a request reached the timer or who set a pause.

![Sample pending entry in Plugin Config with instructions to preserve the history and check Rain Off](images/history-pending.png)

1. Keep the history intact. Let any check finish. Never repeat a request whose outcome is unknown.
2. Once all checks have ended, open **Galcon BT** near the timer. Check **Rain Off** and **Status → Next irrigation**. Leave an unfamiliar pause alone and disconnect the app.
3. If the message remains, keep weather reviews on hold and ask the administrator to check the original Homebridge profile and its backups. Do not delete the record or create a replacement.

A missing, damaged or mismatched record may instead show **History could not be verified**. A change to the storage folder can also interrupt first-time setup. Closing and reopening the section clears the old choices. A new settings process cannot tell whether a missing history existed before. Use first-time setup only if you know this timer has never had a rain history.

The image uses sample data. This preview cannot set or cancel Rain Off.

## Review the saved plan before sharing weather

Use **Plugin Config → Programs & rain → Rain advice → Check weather here**. Start with [linked rain history](#local-rain-history). Keep the saved draft open, choose **Ready and idle** and leave **Check before the next start** clear. If you edit the draft, restore or reopen the saved version first.

If the review spans midnight in the garden, reopen **Review saved plan** and check the new date before sharing an area. Garden also stops the review when the server clock and elapsed time disagree about which day it is. The server can use UTC while your plan uses a different time zone.

The screenshots use fictional settings in the installed editor. The examples switch between two separate plans. The test simulated the timer and intercepted the forecast request.

1. Select **Review saved plan**. Check the timer ending, plan, next start, time zone, duration and rain thresholds. This step reads the local profile only. In this Cyclic example you can still cancel without using Bluetooth.

   ![Cyclic plan ready for a separate timer check](images/saved-weather-review.png)

2. Close Galcon BT. If the timer is idle and the review looks right, choose **Check timer once** within two minutes. The reader checks status around two program readings. This can briefly delay Stop. If a pause is possible, check **Rain off** and **Next irrigation** in Galcon BT. Disconnect and use **Read stored program** before relying on advice.

3. After a match, choose **Cancel review** to finish without sharing anything. For a forecast, enter a nearby area and check the rounded numbers. Within 40 seconds, select **Share this rounded area once with Open-Meteo** and choose **Check weather for this match**. Each request needs fresh consent. Keep the panel visible.

   ![Weekly match with the rounded area and one-time consent selected](images/saved-weather-match.png)

4. Homebridge rechecks the local records before the browser asks for weather. This uses the recent match without a second Bluetooth session. Look at **Next three times**. In the Cyclic example below, the forecast expires before the first two starts. The third lacks twelve full hours of data. All three need another look before you decide whether to water.

   ![Cyclic weather results with two Recheck messages and incomplete coverage](images/saved-weather-result.png)

**If the review stops**

- **Garden could not confirm a Bluetooth connection** means the connection failed or the opening check ran out of time. It sent no status request on that attempt. Close Galcon BT, check the server’s Bluetooth range and start a new review when the timer is free. The saved schedule and Rain Off state are still unconfirmed.
- **The timer reader is busy or unavailable** means Garden could not confirm it had access to the reader. If another check or update is running, wait for it to finish. This message does not tell you whether water is flowing. The review ends without sharing the area.
- **No fresh match** means Garden could not confirm the saved plan against the timer. Compare the duration, days and start times. Leave the program unchanged while you check.
- **No area shared** can appear if someone saves the profile again after the match. Reopen the saved settings and start a new review. Your previous consent has cleared.

A match describes stored fields. It cannot establish which program will run, ownership of a pause, clock accuracy or actual water flow.

If **Could not confirm idle** appears, the review has ended. Check **Rain off** and **Status → Next irrigation** in Galcon BT. Leave any intended pause in place. Disconnect the app and, when the timer is idle, choose [Read stored program](CONFIG.md#read-the-stored-program). Reopening the weather panel or seeing a zero rain indicator alone leaves the warning in place. Once the check clears it, start a new review and choose whether to share your area again.

The match expires. Close the panel to abandon the review. A cancelled request cannot retract an area already sent. A failed check never selects a draft forecast for you. Normal draft checks remain separate. No history entry, pause, schedule change or watering command results from this review.

## Read the first result

After a successful timer check, look under **Check weather here**. The result covers the first start shown for that check. Compare its date, time and garden time zone with **Status → Next irrigation** in Galcon BT. The date for Cyclic assumes the stored delay counts from the day of the check.

| Label | What Garden checked |
| --- | --- |
| **Timer matched the saved plan** | You chose **Review saved plan**. The stored program matched, and Homebridge rechecked the saved settings before the weather request. |
| **Timer matched this draft** | You chose **Check timer, then weather** or **Schedule with timer check**. The program matched the draft at the time of the check. |
| **Draft only** | The forecast is available for planning. There is no current comparison with the timer. |

![The saved Weekly plan matched. Twelve millimetres counted toward a two-millimetre threshold. The timer has received no pause.](images/saved-weather-decision.png)

**Rain threshold met** in this sample means that 12 mm counted toward a 2 mm target. **No pause sent** means the timer can still water. Before changing anything in Galcon BT, check [Rain off and the next irrigation](#check-pause-coverage). Leave an existing pause in place if you are unsure who set it. **Below rain threshold** gives no assurance that the valve will open.

When the timer matches and the result says **Rain threshold met**, expand **Draft starts today and tomorrow**. Each date lists the remaining starts in the garden time zone. For example, if a Weekly plan starts at 07:00 on both selected dates, you’ll see 07:00 on each row before today’s start. The rain result above the list applies only to the first start. Opening the list makes no extra weather request and sends nothing to the timer.

**Check closer to the start** shows when the two-hour window opens in the garden time zone. Request a new check then if you want updated advice. The message creates no reminder or automatic request. If the first start lacks complete hourly coverage, Garden withholds the comparison even if a later start has data.

A match describes one visit. Editing the plan, starting a different timer check, closing the panel or leaving the page clears it. A Cyclic match also ends when the garden date changes. The forecast can remain available for the draft. To compare again, start a new check.

## How the rain rule works

By default, an hour counts when precipitation probability is at least 60%. Garden adds rain and showers for qualifying hours. A total of 2 mm or more meets the sample threshold. Snow is excluded. You can change the thresholds.

In this fictional example, the qualifying amounts are 1.2, 0.5 and 0.6 mm. Together they give 2.3 mm. A further 0.3 mm falls below the chance threshold and contributes nothing.

![Synthetic hourly measurements showing three qualifying hours and one excluded low-probability hour](images/rain-hours.png)

Garden uses the next 12 **complete** forecast hours. For a 07:15 UTC start, the first interval is 08:00–09:00. The [forecast format](https://open-meteo.com/en/docs) labels that interval by its end. Missing hours, duplicate entries or incorrect units require review.

## Read the result

| Editor label | Meaning |
| --- | --- |
| **Preview** | The total is below the selected threshold. This gives no assurance that the timer is ready. |
| **Threshold met** | Check the source and total below this start. Garden sent no pause. The saved program can still water. |
| **Recheck** | The forecast would be more than two hours old at the start. Obtain another forecast closer to the start. |
| **Review** | Advice is unavailable. Check forecast age, coverage, the draft and the clock. |

A result marked **Sample weather** uses fictional measurements. **Forecast file** uses data you opened. **One-time forecast** uses the last check you requested. To compare a real forecast with your timer, [read the stored program](CONFIG.md#compare-a-forecast-with-the-stored-program).

If a program check says **Could not confirm idle** and asks you to check **Rain off**, Garden withholds recommendations and projected restart times for both Weekly and Cyclic in this editor. This can happen on the first check, even without a prior match. The drafts and available hourly weather remain accessible. A busy connection alone does not indicate a pause.

Check **Rain off** and **Status → Next irrigation** in Galcon BT. Leave any intended pause in place. Disconnect the app and, when idle, [read the stored program](CONFIG.md#read-the-stored-program) again on the same link. A draft or forecast alone cannot tell you whether the timer will run.

The two-hour limit runs from receipt. A file can be fresh now and already too old for a later start. The underlying weather model may be older still. Files dated in the future or older than two hours cannot support a fresh decision.

The installed Linux editor also offers a [read-only Rain off check](CONFIG.md#check-rain-off). It compares two current status readings. Starting it clears any previous timer match, even if it returns zero or fails. Drafts remain available. A number alone cannot tell you how many days a pause lasts, when it ends or whether water will run.

**A pause may be active** means the editor received a nonzero indicator. Garden hides forecast recommendations and possible restart times on both tabs for this visit. You can still edit your draft. Closing the warning, changing tabs or seeing zero on a later status check cannot settle it. Confirm the pause and next irrigation in Galcon BT. Disconnect the app, wait for idle, then choose **Read stored program**. Keep the check visible and leave the draft unchanged until it finishes. Resolve any other differences with your draft.

If **Read stored program** cannot confirm idle and suggests checking Rain off, **Show Rain off check** takes you to **Read rain status once**. If a later reading returns zero while the warning remains, **Show stored program check** takes you back to **Read stored program**. Each shortcut only opens the section. Leave any intended pause in place. [Review the two checks](CONFIG.md#check-rain-off) before requesting a new forecast.

## Check pause coverage

A pause on a controller can affect several starts. The planner models the timing only. A choice shown here does not establish that the timer offers it or resumes automatically.

If **Rain off** shows a day count or an **Until** date without a time, choose **Check pause coverage → Days or date · no time**. A matching Weekly or Cyclic forecast can still show whether rain meets your threshold. Garden hides the separate one-start example until you choose a timed preview. Garden lists the remaining starts today and tomorrow, plus the next two draft starts even if they fall later. If a run may already be underway or the clocks change, check the dates in Galcon BT. A date alone cannot tell you which starts will be skipped. Leave **Exact end time** for cases where you know the release time. Do not assume midnight or count 24 hours per day.

To check an existing pause on a GL7001A, follow these steps.

1. Connect in Galcon BT and open **Rain off**. During a pause you may see an **Until** date and **Cancel Rain Off**. The inactive screen can show a day picker instead.
2. To keep the pause, leave the controls alone. To end it early, use **Cancel Rain Off** if available and wait for confirmation. If the control is missing or the result is unclear, reconnect and check the timer before making other changes.
3. Check **Status → Next irrigation** against the saved program. In [one comparison](RELEASE.md#rain-off-comparison), the picker returned to **0 days** after cancellation. Entering zero manually remains unverified. In a [separate one-day trial](RELEASE.md#one-day-rain-off), the indicator cleared near local midnight. Do not assume that one day means 24 hours or that a visible next start will run. Check the next eligible irrigation separately. An idle valve in Home tells you only about the current run.

To compare a hypothetical pause with a known duration or end time, follow these steps.

1. Open **Check pause coverage**. Pick an elapsed duration or **Exact end time** in the draft’s time zone.
2. Inspect every included start, total programmed minutes and first start after the pause. Check whether the proposed end would fall during a run.
3. Review the weather for each start separately. One forecast cannot cover two starts at least two hours apart because it must arrive before the first start and remain fresh at the last.

In this sample a six-hour pause would include both a wet start and a later start below the threshold. **Compare first start only** suggests a shorter window. The example’s first run would finish at 07:10. Ending the comparison at 07:11 leaves the 10:00 run outside it.

| Proposed six-hour window | Shorter comparison |
| --- | --- |
| ![Example with two affected starts and different weather results](images/pause-coverage.png) | ![An exact end leaves the following start outside the example window](images/pause-until.png) |

If a run may already be in progress, the pause ends near another start or local clocks change, review the whole plan again. See [Rain Off limitations](PROGRAM.md#rain-off-and-a-single-skipped-start).

## Check a real forecast once

This is optional. [Review what the service receives](#what-leaves-your-device) before entering an area. Location sharing is separate from saving a draft.

| What you want to check | Where to start |
| --- | --- |
| A draft or a saved plan in the installed editor | [Homebridge UI X](#in-homebridge-ui-x). Keep the panel open for a delayed request. |
| One saved start with the editor closed | [Linux terminal](#check-a-saved-plan-with-plugin-config-closed). Requires the installed plugin, its ordinary account and **Status only**. |
| An exported draft without the timer | [Rain check page](#in-your-browser) or [draft terminal tool](#in-a-terminal). |

### In Homebridge UI X

1. In the installed full editor, select **Ready and idle → Rain advice → Check weather here**. Check the time zone and the next start.
2. Enter decimal latitude and longitude for a nearby area. Confirm the rounded **Area to share**. Leave the timing box clear to check now, or select **Check before the next start** and choose a lead time.
3. If you agree, select **Share this rounded area once with Open-Meteo**. Within one minute, choose **Check now** or **Schedule one check** for the draft alone. These buttons also say **Draft only** when both options are available. To check the timer first, use the separate option below.
4. For a delayed request, keep the panel open and the computer awake. Closing the panel, changing the draft or missing the scheduled minute cancels the pending check. Cancel cannot recall a sent request. A scheduled check never rolls forward to another start.

Read the result without saving. With a supported idle timer you can also [compare the forecast with a stored pattern](CONFIG.md#compare-a-forecast-with-the-stored-program). That comparison makes no additional forecast request.

#### Check the linked timer first

For a saved, enabled timer, close Galcon BT and start with watering off. Check the garden time zone yourself. Choose **Check timer, then weather** instead of **Check now** if you want Garden to verify the draft before sharing the area.

- In **Status only**, you can also choose **Schedule with timer check**. Keep this editor visible and the computer awake. The Bluetooth check starts at the chosen minute. Hiding the page cancels the pending request.
- With manual control enabled, only the immediate comparison is available. Bluetooth can briefly delay controls. If watering needs to stop, use **Stop** immediately. Check actual flow and use the local shutoff if needed.
- Allow up to 55 seconds for the timer check. Garden needs idle readings and matching program reads. It compares Weekly days, start position, time and duration. For supported Cyclic programs it compares the interval, projected first date, time and duration. The projection assumes your selected time zone.

If the connection fails, a pause may be active, the plan differs or time runs out before dispatch, Garden skips the request. The reader can reopen a lost initial Bluetooth connection once before discovery. Garden never retries the forecast or falls back to a draft forecast. Check **Rain off** and **Next irrigation** in Galcon BT, disconnect and choose **Read stored program** if a new comparison is needed.

Two matching readings can still be stale. A match cannot establish the timer’s clock, an exact pause end or whether water is flowing. The forecast remains advice. This check cannot start, stop, pause or reschedule watering.

### In your browser

Open the Rain check page from the source or use **How do I get a forecast? → Download Rain check** in the full editor. Open your own draft, check **Watering plan** and select **Use rain advice for this plan**. Adjust the thresholds before sharing an area.

Enter the nearby area and review the rounded coordinates. Choose **Share the rounded area once**, then **Check now** or a single delayed check. Keep the page open for delayed checks. Look for the provider and receipt time before using **Save forecast**. The file can be opened in the editor without another request.

### In a terminal

The optional source tool prints offline help when invoked as `node tools/rain-advice.cjs`. For one real request, prepare a private draft with rain advice enabled. Replace the filename below with your draft path. Enter the nearby area at the interactive prompt and review the proposed starts. Type `FORECAST` to send once or press Return to cancel.

~~~sh
node tools/rain-advice.cjs --city --draft Garden-weekly-draft.json --save-forecast
~~~

### Check a saved plan with Plugin Config closed

The installed plugin includes a command for one forecast. Run it yourself in a private Linux terminal on the Homebridge server. It reads the saved plan, so unsaved edits in the browser will not appear. It cannot pause, start or stop watering. Starting or restarting Homebridge never schedules a check.

The terminal checks the installation before using it. During this one review it keeps a verified copy of package code in memory and compares the files again. It rereads the saved settings from disk. If the installation changes, let the review stop. Finish the update and start a new review only after checking the saved plan again.

1. Use a linked timer with **Status only**, **Rain advice** enabled and a [linked rain history](#local-rain-history). Resolve any [interrupted save](RELEASE.md#read-an-interrupted-return) first. Keep Galcon BT disconnected and the timer idle.
2. Find the **next saved start** in the garden time zone. It must be today or tomorrow and at least five minutes away. Duration must be 1–59 minutes. Weekly supports one enabled start from 01:00 through 23:59. Cyclic requires a three-day interval with the first date on the selected day and a start on the hour from 01:00 through 23:00.
3. As the ordinary Homebridge account, open the storage directory containing `config.json`. Use the installed copy on this server. Choose **one** command and replace `/path/to/node_modules` with its absolute directory. You do not need the source checkout. Do not use sudo.

**Today**

~~~sh
node /path/to/node_modules/homebridge-galcon-garden/tools/check-saved-rain.cjs --saved-once
~~~

**Tomorrow**

~~~sh
node /path/to/node_modules/homebridge-galcon-garden/tools/check-saved-rain.cjs --tomorrow-once
~~~

4. **Review locally.** Check the timer ending, plan type, time zone, start, duration and rain thresholds. Press Return here to finish without entering a location, using Bluetooth or requesting weather.
5. **Optional forecast.** Within a minute, enter a nearby city’s latitude and longitude separated by a comma, with at most one decimal place each. This can remain in terminal scrollback. Review the area, plan and check time. To agree, type `CHECK ONCE` within one minute. Press Return to cancel. The host shares the rounded area and forecast parameters with Open-Meteo, which sees the host’s network address. Garden keeps the schedule and timer identity local.
6. Keep the terminal open and the server awake. Garden waits until 30 minutes before the start or checks immediately inside that window. It rechecks the saved plan and compares it with the timer over Bluetooth before requesting weather. Control+C cancels a pending check. It cannot recall a request already sent.

**Checking tomorrow morning?** For a 07:00 start, leave the terminal open overnight. At 06:30 in the garden time zone, Garden checks the saved settings, history and timer again. A Cyclic plan must now report a first start today. If it still reports tomorrow, Garden stops before sharing the area. The check also stops if the next start is still today when you book it, the plan changes, the clocks disagree across midnight or the server wakes too late. It never moves your approval to a different start.

**Read the result here.** Garden counts [12 complete forecast hours](#how-the-rain-rule-works) for this start. If the threshold is met, review **Rain off** and **Status → Next irrigation** in Galcon BT before deciding. A pause may cover several starts. Keep any intended pause in place.

**If the Bluetooth connection is unconfirmed or the reader is unavailable**, the terminal stops the review. When this happens on the first comparison, there is no forecast request. A later comparison in the one-day review happens after the weather request. Check the terminal message before deciding whether to share the area again. A failed comparison says nothing about whether watering is paused.

**If an update interrupts the check**, wait for the installation to finish and review the new build before deciding again. The command compares the installed files with a list of expected checksums before reading the timer and again before sending the area. A mismatch ends this check. A request that already left the host cannot be cancelled.

If setup fails, check the installed version, permissions, saved profile and history in Plugin Config. If the timer cannot be confirmed, check the program and any pause in Galcon BT. The tool never falls back to a draft, retries the forecast or moves the check to a later start. A missed check gives no advice.

### Review one possible skip

**This optional check cannot change watering.** Use the [same installed plugin and preparation](#check-a-saved-plan-with-plugin-config-closed), including **Status only**. Allow at least 91 minutes before the next saved start. The check must fall on the same garden date as the planned start. Choose one command.

**Today**

~~~sh
node /path/to/node_modules/homebridge-galcon-garden/tools/check-saved-rain.cjs --review-once
~~~

**Tomorrow**

~~~sh
node /path/to/node_modules/homebridge-galcon-garden/tools/check-saved-rain.cjs --review-tomorrow
~~~

1. Review the timer ending, garden time zone, next start and threshold. The planner checks two possible meanings of one day, until the next local midnight and for 24 hours. Both must cover only the selected start, leave time for its entire run and agree on the following start.
2. Enter the city area only if you want weather. Review the rounded location and the check time. Open-Meteo sees that area, weather parameters and the server’s network address. Type `REVIEW ONCE` to agree, or press Return to cancel. One approval covers one forecast.
3. Leave the terminal open, the timer idle and Galcon BT disconnected. Garden checks the saved plan about 90 minutes before the start. It compares the stored program, idle status and seven control positions twice on one connection. If these checks pass, Garden rechecks local settings and requests the forecast.
4. Below the threshold, the check ends. If the threshold is met, two new connections compare the same fields again using the original forecast. Each connection can briefly delay other timer requests. Control+C cancels pending work. A request that already left the host cannot be withdrawn.

**Three matches** mean that all three comparisons agreed. The active mode, actual expiry and water flow remain unverified. A previous Rain Off command can leave a value behind even after the pause ends. If a check stops, verify Rain Off and the next irrigation in Galcon BT without changing a pause you do not recognize. No pause is applied, edited or cancelled by this check.

### What leaves your device

Open-Meteo receives latitude and longitude rounded to one decimal place, forecast parameters and your IP address. Its [privacy policy](https://open-meteo.com/en/terms) says troubleshooting logs may contain coordinates and are deleted after 90 days. Choose a nearby town if you prefer, or use sample weather without sharing an area. The request excludes your schedule, timer identifiers and draft filename. The installed editor requests a seven-day forecast from a sandboxed browser frame without cookies or a referrer. Garden compares the response locally. A forecast grid point more than 25 km from the rounded request requires review.

Keep downloads and terminal contents private. A forecast export contains receipt time, hourly UTC timestamps, rain, showers and precipitation probabilities. It excludes the coordinates and watering plan. Draft and comparison files contain schedule details. Removing a saved draft does not delete downloads or backups.

## Forecast credit and permitted use

Forecast data by [Open-Meteo](https://open-meteo.com/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Garden selects hourly values, filters them by probability, totals qualifying rain and showers and calculates the recommendation. The service supplies the forecast.

The built-in lookup uses the free endpoint for personal home automation. The [service terms](https://open-meteo.com/en/terms) allow voluntary donations. Donating is optional and unlocks no features. Commercial deployments need separate service arrangements. If you share forecast values, include the provider link, the data license and an explanation of your calculations.

The examples use the free endpoint for personal, non-commercial evaluation. Check the provider’s [API terms](https://open-meteo.com/en/terms), [service plans](https://open-meteo.com/en/pricing) and [attribution guidance](https://open-meteo.com/en/licence) before using it in a product or shared service. The data license and permission to use the hosted API are separate.
