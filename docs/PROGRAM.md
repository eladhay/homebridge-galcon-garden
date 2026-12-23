# Watering plans and stored programs

Garden keeps a **draft** in the browser or in Homebridge. The **active program** lives on the GL7001A. Use Galcon BT to check or change that program. Saving, comparing or removing a Garden draft never rewrites it.

## What the planner supports

Open **Programs & rain · Preview** in [Plugin Config](CONFIG.md#plan-a-weekly-or-cyclic-draft) or the [offline sample](../README.md#try-the-editor-offline). Choose the time zone for the garden. The planner shows the next three future starts. A draft stores the selected mode, time zone, duration, schedule and rain settings. A preview can cover more patterns than the Bluetooth reader recognizes.

### Weekly

Choose the watering days, enable one to four start rows and set a duration of 1–180 minutes per start. Every enabled row repeats on every selected weekday. Overlapping runs are rejected, including across midnight and the end of the week.

For example, three weekdays with two ten-minute starts each give six starts and one hour per week before any skips.

![Fictional Weekly draft with two ten-minute starts on Monday, Wednesday and Friday](images/weekly-draft.png)

### Cyclic

Choose **First day** or use **Start in** to pick a date up to six days ahead. This becomes a fixed date in the selected time zone. Reopening the draft later keeps the original date. **Custom date** can indicate a date outside the shortcut range.

Turn on **Start at** and **Repeat every**. Choose a start time and a repeat interval of 1–24 hours or 1–30 days. Use a duration from `00:01` to `23:59`, shorter than the interval. Check the next starts for skipped or repeated local times around a clock change.

![Fictional Cyclic draft with a ten-minute run every three days](images/cyclic-draft.png)

## Compare two plans

1. In **Weekly → Compare weekly plans**, choose **Use this week as reference**.
2. Edit the preview. Compare days, clock times and duration as well as the weekly total. In the example both plans total half an hour, with different runs on different days.
3. For a repeat interval, use **Cyclic → Compare cyclic plans** and **Use this cycle as reference**. Change the interval or units and inspect the following starts. The first time can still match.
4. Switch between modes with a reference in place to compare Weekly with Cyclic. The next three matching occurrences cannot prove that two plans always agree.

![A sample comparison where different days, start times and durations produce equal weekly totals](images/weekly-compare.png)

A reference stays in the editor. Where available, **Save both plans to file** preserves a comparison separately from the single active draft. **Open comparison** replaces the working pair and clears imported weather. Keep downloads private. See [how to save one draft](CONFIG.md#store-or-remove-a-draft).

## What the reader recognizes

A saved, enabled link in the full Linux editor supports [Read stored program](CONFIG.md#read-the-stored-program). Garden requires two complete, matching readings and an idle status before and after them. It leaves an unknown record unresolved.

| Reading | Interpretation |
| --- | --- |
| Weekly | Selected days, one enabled start, the numbered position of that start, clock time and duration of 1–59 minutes. |
| Cyclic in days | A three-, four- or six-day interval with a stored delay of one day, or a three-day interval with zero delay. Recognized starts fall on the hour from 01:00 through 23:00, with a duration of 1–59 minutes. |
| Other patterns | The planner can still model examples such as multiple Weekly starts or hourly intervals. The reader cannot confirm these settings. |

The timer can return old data twice. Neither agreement nor a fresh status check proves that the plan is current, that a stored delay still counts from today, or that the next run will happen. Verify the time zone, active program and **Next irrigation** in Galcon BT. Check actual flow separately.

### Compare an estimate

For a saved status-only link, the editor also offers [Weekly](CONFIG.md#read-weekly-from-the-timer) and [Cyclic days](CONFIG.md#check-a-cyclic-day-interval) comparisons. Use only the mode already active on the timer. The ordinary estimate reads cached status. [Request status first](CONFIG.md#request-status-first) sends one session request before checking idle.

On a Linux host without these buttons, the optional terminal helper accepts a private status-only setup result. Choose **one** command, from the plugin directory, only with the correct timer idle and other clients disconnected.

| Existing program | Cached status | Request status first |
| --- | --- | --- |
| Weekly | `/usr/bin/python3 -ISB setup/weekly.py --read` | `/usr/bin/python3 -ISB setup/weekly.py --request-status` |
| Cyclic in Days | `/usr/bin/python3 -ISB setup/weekly.py --cycle-days --read` | `/usr/bin/python3 -ISB setup/weekly.py --cycle-days --request-status` |

Follow the private prompts. A busy or unavailable reader cannot confirm a plan. Copy only the estimate line into the corresponding comparison field. Keep the old draft until you have reviewed the result. Never revoke manual access during a run to obtain a reading.

## Rain Off and a single skipped start

[Rain advice](WEATHER.md) applies to one start at a time. A suspension could affect several starts. If **Rain off** in Galcon BT shows a day count or an **Until** date without a time, [treat the end as unknown](WEATHER.md#check-pause-coverage). Garden cannot verify that watering will resume automatically.

On one timer the status changed during a pause while the stored program stayed identical. If Plugin Config sees a similar response on the first check, it skips the program reads. If the response appears on the final check, it discards both samples. In either case, check **Rain off** in Galcon BT. A later successful read verifies only the supported program fields.

Keep the schedule under the timer’s control. An idle report cannot establish that a future run is suspended. The planner’s pause choices are hypothetical. They send no suspension or resume command.
