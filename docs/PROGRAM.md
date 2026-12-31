# Watering plans and stored programs

Garden keeps a **draft** in the browser or in Homebridge. A **remembered plan** is a private copy of a supported program read from this timer. The GL7001A holds one **active program**. Saving, comparing or removing a draft leaves it unchanged. The experimental [Save to timer](CONFIG.md#change-the-timer-program) action replaces it and can change future watering even while the bridge is offline.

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
| Cyclic counter only | The record matches a one-minute, three-day pattern with Start In 3 and a whole-hour start. Confirm the active mode, unit and next date in Galcon BT. This reading cannot be copied, edited or matched for rain advice. |
| Other patterns | The planner can still model examples such as multiple Weekly starts or hourly intervals. The reader cannot confirm these settings. |

The timer can return old data twice. Neither agreement nor a fresh status check proves that the plan is current, that a stored delay still counts from today, or that the next run will happen. Verify the time zone, active program and **Next irrigation** in Galcon BT. Check actual flow separately.

## Which changes can reach the timer

The installed [Linux UI X editor](INSTALL.md#requirements-for-schedule-changes) checks a much smaller set of programs than the planner can display. [Enable schedule edits](CONFIG.md#allow-schedule-edits) only if you want to change a supported program on the timer. Use the same timer, garden time zone and start hour from 01:00 through 23:00. Weekly uses **Start 4** alone. All starts are on the hour except the five-minute shift below.

**Copying a remembered program** changes only the preview. After [reading twice](CONFIG.md#remember-a-timer-program), a one-use offer can reuse those readings for up to five minutes from the start of the check. The server checks the saved status-only settings again before replacing a preview. A new reading is required for rain advice or a change to the timer.

**If Bluetooth drops during a check**, leave the editor open. Before the first request, Garden can try connecting once more. Reading a stored program, reviewing a change or connecting for Save allows up to 13 seconds per attempt and 18 seconds in total, including the pause between attempts. Rain Off and remembering a plan keep the original 13-second limit per reading. Once discovery starts, that check cannot reconnect. Garden never repeats a status request or a program write. If Save loses its reply, [check the receipt](CONFIG.md#verify-an-interrupted-save) before doing anything else.

### If remembering stops before Review

Garden needs two independent connections before it can keep a reference. It can distinguish a connection failure before either read from an unavailable reader. [Check the message](CONFIG.md#when-a-reference-cannot-be-saved) before changing your plan. A failed read cannot establish whether water is flowing.

### If Review stops before Save

A blocked review offers no Save button. The draft stays in the editor. Check the message before deciding what to do.

| What the editor reports | Next step |
| --- | --- |
| Bluetooth connection unconfirmed | Disconnect Galcon BT. Check Bluetooth range from the Homebridge server, even if the phone can reach the timer. |
| Bluetooth availability unknown | Wait for any active check to finish, then choose **Read stored program**. If this persists, check the server’s access to the Bluetooth worker. |
| Program mismatch | Read the program again and compare it with your draft. A different reading can mean someone changed the schedule. |
| Idle unconfirmed | In Galcon BT, check **Status** and **Rain off**. Leave intentional or unfamiliar pauses in place. Disconnect the app after checking. |

If the editor cannot identify the cause, it keeps the general warning. A failed review does not resolve an earlier save. If you already pressed **Save to timer** and its outcome is unclear, [verify the interrupted save](CONFIG.md#verify-an-interrupted-save) before attempting any new change. Keep any existing rain pause in place.

### Switch from a one-minute Weekly plan

This experimental option uses one recorded program to calculate an alternative. It needs a daily **one-minute Weekly** program with only **Start 4** on the hour. The alternative runs for one minute every three days, starting **today** or **tomorrow** in the garden time zone. Both use the same start hour. A saved 15-minute plan alone cannot enable this option.

1. While the one-minute Weekly program is active, [remember it on this installation](CONFIG.md#remember-a-timer-program). Check the garden time zone and selected hour. The timer must be idle with **Status only** saved. Leave rain advice off.
2. [Copy a fresh reading](CONFIG.md#copy-a-reading-to-the-planner). Choose **Find alternatives** and choose the calculated Cyclic option for **Today** or **Tomorrow**. Read the date before proceeding. **Tomorrow** replaces the remaining Weekly start today. Changing a date by hand cannot select this option.
3. Choose **Preview this plan**. Check the first date, interval, unchanged start time and one-minute duration. A preview leaves the timer unchanged. Open **Change the timer program** and choose **Check change on timer**. Garden compares the complete active program with the expected starting point.
4. Review the dates and both programs. If the new schedule is acceptable, follow the [save instructions](CONFIG.md#change-the-timer-program). This replaces the active program. A stored cycle can keep running without Homebridge. Check the next irrigation time separately.

**Returning to Weekly can bring the next run forward to today.** To return, copy a new reading of the one-minute cycle and choose **Find alternatives** again. Review and save the daily Weekly option. The calculated route needs the same one-minute Weekly reference in both directions. It never creates a remembered Cyclic program. A delay other than zero or one day, another interval, start or duration needs its own supported route. Check for **Weekly · 1 min per run** in the verified result. If the original duration was longer, restoring that duration takes a separate review. To compare all stored settings with the first plan remembered here, use [Check first saved plan](CONFIG.md#check-first-saved-plan). A first capture made after shortening Weekly can only confirm the shorter plan.

The two reviews below use a simulated timer in Homebridge UI X. In each review, read **On the timer** first. Check **Proposed program** for the start date or weekdays and the duration. If you expected a different date, choose **Cancel**.

| Weekly to Cyclic starting tomorrow | Back to daily Weekly |
| --- | --- |
| ![Review of a one-minute cycle starting tomorrow at 17:00 UTC, with a three-day interval.](images/cyclic-tomorrow.png) | ![Review of the return to one minute every day with only Start 4 enabled.](images/cyclic-return.png) |

**Verify any Cyclic result on the day of the attempt.** If midnight has passed, the editor can report two matching Cyclic readings, but the receipt stays open because the first day is unknown. Two complete readings can confirm the remembered one-minute Weekly plan. If you independently restored the first captured 15-minute Weekly plan, the same check can confirm that separate outcome. Follow [Verify an interrupted save](CONFIG.md#verify-an-interrupted-save) before any further change. Keep the matching editor and its complete history even after returning to Weekly. Earlier versions can refuse a history containing this change.

### Change the first day of a one-minute cycle

You can move the first run from today to tomorrow or bring it forward to today. The timer stays in Cyclic mode. The three-day interval, whole start hour and one-minute duration stay the same. **Moving the start to today can add a run today.** Use the garden’s time zone when reading the dates.

1. Start with a [remembered daily one-minute Weekly plan](#switch-from-a-one-minute-weekly-plan) on this timer. The active program must already be Cyclic, every three days, with the same hour and a stored delay of zero or one day. Keep **Status only** enabled. Start early enough to approve the change at least 33 minutes before today’s start. Finish verification with 30 minutes to spare.
2. [Copy a fresh reading](CONFIG.md#copy-a-reading-to-the-planner). Choose **Find alternatives**. Choose the calculated **Cyclic** option for the other day, then **Preview this plan**. If the choice is missing, check the original Weekly reference and the active program. Editing the calendar by hand cannot enable the change.
3. Open **Change the timer program** and choose **Check change on timer**. Compare **On the timer** and **Proposed program**. Both should say Cyclic. Check the first date and delay in each row. Cancel if the time, interval or duration differs.
4. [Save once](CONFIG.md#change-the-timer-program) if the change matches your intent. Check for **Cyclic · 1 min per run** and the expected stored delay. Check **Next irrigation** separately in Galcon BT. The stored delay alone cannot confirm the next run.

These two reviews use a simulated timer. The first moves the run to today. The second postpones it until tomorrow.

| Tomorrow to today | Today to tomorrow |
| --- | --- |
| ![Two three-day Cyclic plans. The proposed first day is today and the delay drops to zero.](images/cyclic-delay-today.png) | ![Two three-day Cyclic plans. The proposed first day is tomorrow and the delay increases to one day.](images/cyclic-delay-tomorrow.png) |

**Keep this editor and its history for recovery.** Previous versions can refuse even a closed record of this change. If a save is interrupted, [verify it without saving again](CONFIG.md#verify-an-interrupted-save). After midnight, two matching Cyclic readings still leave the receipt open. A separate return to the exact remembered one-minute Weekly plan can be verified on a later day.

### Switch between remembered plans

First [remember each plan](CONFIG.md#remember-a-timer-program) separately while it is active on this timer. The editor can check one change in either direction within a row. Keep all other settings the same.

| Change | Supported plans |
| --- | --- |
| Weekly duration | Every day for 1, 14 or 15 minutes. |
| Weekly weekdays | For a 15-minute run, choose every day, Sunday to Tuesday, Sunday/Wednesday/Thursday, Monday/Wednesday/Friday or Monday to Saturday. |
| Weekly start | Every day for 15 minutes, on the hour or five minutes past that hour. |
| Cyclic interval | A 15-minute run every 3, 4 or 6 days with a stored one-day delay. |
| Weekly and Cyclic | Daily Weekly and Cyclic every 3 days. Both run for 15 minutes with a Cyclic delay of zero or one day, or both run for 1 minute with a Cyclic delay of zero days. |

### Start with a one-minute program

If the timer already runs for one minute, you can keep it that way while changing the days. First [remember the existing plan](CONFIG.md#remember-a-timer-program). Use the same timer, garden time zone and whole start hour each time. Garden accepts the following references with a duration of **1 or 15 minutes**.

| Remembered program | Changes available after a fresh read |
| --- | --- |
| Weekly, every day with only Start 4 | Change the duration or select any nonempty set of weekdays. A one-minute reference also supports the [one-minute switch](#switch-from-a-one-minute-weekly-plan). |
| Cyclic, every 3 days with zero days of delay | Change the duration while keeping the same interval and delay. |
| Cyclic, every 3 days with one day of delay | Change the duration or choose an interval of 3, 4 or 6 days. Keep the delay. |

A remembered delayed one-minute program is a reference for individual edits only. To switch modes with a one-day delay, use the [calculated option](#switch-from-a-one-minute-weekly-plan) based on the one-minute Weekly reference. Remembering the delayed program alone cannot enable that switch. Earlier builds may refuse to open saved plans after you remember this one. Keep the matching editor, all saved plans and the entire change history together. Check compatibility before changing builds.

For example, if the timer runs for one minute every day, remember that reading. Select the weekdays you want and choose **Check repeat only**. Confirm that both sides show **1 min** and the same start. You never need to set a longer run to prepare this change.

### Change a one-minute Weekly start

Use **Check start only** to shift a daily one-minute run by five minutes and back. For example, you can change Start 4 from 07:00 to 07:05. Changing it back can bring watering forward. This option is experimental. Only the two minute values shown here are supported.

1. Start with daily Weekly, one minute, Starts 1–3 off and only Start 4 on the hour from 01:00 through 23:00. [Remember this plan](CONFIG.md#remember-a-timer-program) on this installation before moving the start. Keep **Status only** saved and rain advice off.
2. [Copy the current reading](CONFIG.md#copy-a-reading-to-the-planner) to the planner. Keep the days, hour and duration unchanged. Set the minutes in **Start 4** to 05, or back to 00 for a return.
3. Open **Change the timer program** and choose **Check start only**. If the option is unavailable, check the original whole-hour reference and the copied program. Never substitute a different plan to force a match.
4. Check both times and the one-minute duration in **Review future watering**. To proceed, confirm and choose **Save to timer** once. Wait for verification. Check **Next irrigation** separately in Galcon BT.

To return to the original time, read and copy the updated plan and repeat the review in reverse. Keep this editor and its full history. Earlier versions can reject the new records even after verification. If a save is interrupted, [check the receipt](CONFIG.md#verify-an-interrupted-save) before making another change. Never repeat an uncertain save.

### Change duration only

**Check duration only** requires one [matching reference](#start-with-a-one-minute-program) of 1 or 15 minutes. For Weekly, remember every day with Start 4 only. You can keep any nonempty selection of weekdays when you change the duration. For Cyclic, remember every 3 days with the same first day. A plan starting today must still repeat every 3 days. A plan starting tomorrow can keep a 3-, 4- or 6-day interval. Both the current and proposed durations must be whole minutes from 1 to 59. Garden checks the complete current program and changes only the duration. The new duration does not create another remembered plan.

**A Cyclic save can reset the first run.** Today and tomorrow are projections from the stored delay. Verify **Next irrigation** in Galcon BT after any change. A saved program has its own duration and runs independently of Home’s manual limit.

### Change repeat only

**Check repeat only** uses one plan already remembered on the same timer. You can choose the new days in the editor without first saving that choice in Galcon BT. Keep the current run length of **1–59 minutes**, the garden time zone and the same whole start hour from 01:00 through 23:00. Use one row.

| Program | Reference of 1 or 15 minutes | What you can change |
| --- | --- | --- |
| Weekly | Every day with only Start 4 enabled | Choose one or more weekdays. Keep Start 4 as the only start. |
| Cyclic | Every 3 days starting tomorrow | Change between 3, 4 and 6 days. Keep **Days** and tomorrow as the first day. |

[Copy a fresh reading](CONFIG.md#copy-a-reading-to-the-planner) and edit only the repeat setting. Do this again before changing it back. Use the displayed dates to check the plan. A Cyclic save can restart the delay. The dates are estimates. Verify **Next irrigation** after a change. The new choice does not become a remembered plan.

### Go back after one change

If you remembered the starting plan, try [Preview first saved plan](CONFIG.md#preview-the-first-saved-plan) before retyping it. Garden compares the copied reading with the first capture for the selected start hour. A Weekly return can change the duration, selected days or the supported five-minute start shift. A Cyclic return can change the duration or interval under the same limits as a manual edit. Leave the first-day setting alone.

This is a shortcut for preparing one review. It cannot undo a submitted save, change program type or recover a lost history. Saving a Cyclic program again can move its first run. Check the actual next irrigation separately.

### Change both settings in separate reviews

Suppose a Weekly plan runs daily for 15 minutes. To water on three days for 12 minutes, first choose just the weekdays. Confirm that the review still shows 15 minutes. After the save is verified, read the timer again and copy that reading to the planner. Change only the duration. Check that the three days are still selected. You can also change the minutes first and the days second.

Each save takes effect independently. If you stop after the first save, that intermediate plan stays on the timer. Only proceed if either plan is acceptable. Leave rain advice off and verify the active time and intended dates after each change. For Cyclic, each save can restart the delay.

**Keep the same editor for recovery.** A previous version may reject the full save history after either kind of follow-up edit, even after you restore the original program. [Check any interrupted save](CONFIG.md#verify-an-interrupted-save) before switching builds. Never erase the history to unblock an edit.

## Compare an estimate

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
