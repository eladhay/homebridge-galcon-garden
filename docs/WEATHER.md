# Rain advice

**Garden never pauses, skips or starts real watering based on weather.** Each recommendation concerns a proposed start in a draft. Check the active timer program independently before deciding what to do.

## Try sample weather

1. Open the [sample editor](../README.md#try-the-editor-offline). Under **Programs & rain · Preview**, choose a [Weekly or Cyclic draft](PROGRAM.md#what-the-planner-supports) and check the time zone.
2. Set **Simulate conditions** to **Ready and idle**. Enable **Rain advice**. Choose **Use sample** if offered, then select **Mixed week**. Look for the **Sample weather** label.
3. Review **Next three times**. Change the hourly chance or total rainfall threshold. Each start has its own window, so a later run can get a different answer.

For a separate example, open `demo/Galcon-Rain-Check.html` from the extracted source. Leave the area empty. Under **Rain by start**, select an occurrence and expand **Show all 12 hours**. The initial weather is fictional.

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

## Check pause coverage

A pause on a controller can affect several starts. The planner models the timing only. A choice shown here does not establish that the timer offers it or resumes automatically.

If **Rain off** shows a day count or an **Until** date without a time, choose **Check pause coverage → Days or date · no time**. A matching Weekly or Cyclic forecast can still show whether rain meets your threshold. Garden hides the separate one-start example until you choose a timed preview. Garden clears the earlier estimate and lists upcoming draft starts. A date alone cannot tell you which starts will be skipped. Leave **Exact end time** for cases where you know the release time. Do not assume midnight or count 24 hours per day.

To check an existing pause on a GL7001A, follow these steps.

1. Connect in Galcon BT and open **Rain off**. During a pause you may see an **Until** date and **Cancel Rain Off**. The inactive screen can show a day picker instead.
2. To keep the pause, leave the controls alone. To end it early, use **Cancel Rain Off** if available and wait for confirmation. If the control is missing or the result is unclear, reconnect and check the timer before making other changes.
3. Check **Status → Next irrigation** against the saved program. In [one comparison](RELEASE.md#rain-off-comparison), the picker returned to **0 days** after cancellation. Entering zero manually and waiting for a pause to expire are both unverified. An idle valve in Home tells you only about the current run.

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

This is optional. [Review what the service receives](#what-leaves-your-device) before entering an area. The browser makes a real request only when you approve a check. Location sharing is separate from saving a draft.

### In Homebridge UI X

1. In the installed full editor, select **Ready and idle → Rain advice → Check weather here**. Check the time zone and the next start.
2. Enter decimal latitude and longitude for a nearby area. Confirm the rounded **Area to share**. Leave the timing box clear to check now, or select **Check before the next start** and choose a lead time.
3. If you agree, select **Share this rounded area once with Open-Meteo**. Choose one of the actions below within one minute.

| What you want | Check now | Check later |
| --- | --- | --- |
| Use just the draft, without Bluetooth | **Check now** | **Schedule one check** |
| Compare with a linked timer before sharing the area | **Check timer, then weather** | **Schedule with timer check** with Status only |

The first row is marked **Draft only** when both options are available. The second requires a saved, enabled link and a supported [stored program](PROGRAM.md#what-the-reader-recognizes). If the second choice is missing, stop here if you want a timer comparison.

![Example of the two forecast choices with manual access enabled](images/linked-weather.png)

**For a timer check**, close Galcon BT and allow up to 55 seconds. Check only when the valve is idle. A Bluetooth read can briefly delay Stop. With manual watering enabled, the editor offers only an immediate timer check. The example above uses a fictional location and program.

The reader checks the stored pattern against the draft at read time. A possible pause, mismatch or failed read stops the forecast request. Garden does not switch to a draft forecast automatically. To investigate a mismatch, [read the stored program](CONFIG.md#read-the-stored-program) and compare the fields. A match cannot confirm the next physical start or detect changes made after the read.

**For a delayed check**, keep the panel visible and the computer awake. A scheduled timer check uses Bluetooth at the selected time. Closing the panel, changing the draft or missing the scheduled minute cancels the pending check. A read already in progress can finish, and cancelling cannot recall an area already shared. No check rolls forward to another start.

Read the result without saving. With a supported idle timer you can also [compare the forecast with a stored pattern](CONFIG.md#compare-a-forecast-with-the-stored-program). That comparison makes no additional forecast request.

### In your browser

Open the Rain check page from the source or use **How do I get a forecast? → Download Rain check** in the full editor. Open your own draft, check **Watering plan** and select **Use rain advice for this plan**. Adjust the thresholds before sharing an area.

Enter the nearby area and review the rounded coordinates. Choose **Share the rounded area once**, then **Check now** or a single delayed check. Keep the page open for delayed checks. Look for the provider and receipt time before using **Save forecast**. The file can be opened in the editor without another request.

### In a terminal

The optional source tool prints offline help when invoked as `node tools/rain-advice.cjs`. For one real request, prepare a private draft with rain advice enabled. Replace the filename below with your draft path. Enter the nearby area at the interactive prompt and review the proposed starts. Type `FORECAST` to send once or press Return to cancel.

~~~sh
node tools/rain-advice.cjs --city --draft Garden-weekly-draft.json --save-forecast
~~~

### What leaves your device

Open-Meteo receives latitude and longitude rounded to one decimal place, forecast parameters and your IP address. Its [privacy policy](https://open-meteo.com/en/terms) says troubleshooting logs may contain coordinates and are deleted after 90 days. Choose a nearby town if you prefer, or use sample weather without sharing an area. The request excludes your schedule, timer identifiers and draft filename. The installed editor requests a seven-day forecast from a sandboxed browser frame without cookies or a referrer. Garden compares the response locally. A forecast grid point more than 25 km from the rounded request requires review.

Keep downloads and terminal contents private. A forecast export contains receipt time, hourly UTC timestamps, rain, showers and precipitation probabilities. It excludes the coordinates and watering plan. Draft and comparison files contain schedule details. Removing a saved draft does not delete downloads or backups.

## Forecast credit and permitted use

Forecast data by [Open-Meteo](https://open-meteo.com/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Garden selects hourly values, filters them by probability, totals qualifying rain and showers and calculates the recommendation. The service supplies the forecast.

The built-in lookup uses the free endpoint for personal home automation. The [service terms](https://open-meteo.com/en/terms) allow voluntary donations. Donating is optional and unlocks no features. Commercial deployments need separate service arrangements. If you share forecast values, include the provider link, the data license and an explanation of your calculations.

The examples use the free endpoint for personal, non-commercial evaluation. Check the provider’s [API terms](https://open-meteo.com/en/terms), [service plans](https://open-meteo.com/en/pricing) and [attribution guidance](https://open-meteo.com/en/licence) before using it in a product or shared service. The data license and permission to use the hosted API are separate.
