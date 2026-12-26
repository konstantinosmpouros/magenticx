---
title: Schedules
description: Let an agent work at the times you choose, and find the results in your conversations.
section: guide
group: automations
order: 1
icon: calendar-clock
---

A schedule sends an instruction to an agent at a time you choose: every morning, every Monday, or once. You find the answer among your conversations.

## Make one

Open **Automations**, then **Schedules**, and choose **New schedule**. You can also start from a template, or from **Schedule it** on an agent's page.

1. **Task**: choose the agent and write the instruction. Give it a name if you like.
2. **Timing**: choose when it repeats.
3. **Results**: choose where the answers go.
4. **Approvals**: choose what the agent may do while you are away.
5. Choose **Create schedule**.

## Write the instruction

Nobody is there to answer a question, so write everything the agent needs.

- Say what to do, for which period, and how long the answer should be.
- Say what to write when there is nothing to report.
- Name its tools or files if you know them.

```text
Find the most important news about solar energy in Greece since yesterday.
- At most five points, one line each, with a link.
- Leave out opinion articles.
- If there is nothing important, say so in one line.
```

Test the same text in a chat first. If the agent asks you something there, put the answer in the instruction.

## Timing

| Repeats | You choose |
| --- | --- |
| **Every…** | A number of minutes, hours or days. At least 5 minutes. |
| **Daily** | A time |
| **Weekdays** | A time, from Monday to Friday |
| **Weekly** | The days and a time |
| **Monthly** | The day of the month and a time |
| **Once** | A date and a time |

**Use a cron expression** is for rules that the list does not cover. For example `0 9 1 * *` means the first day of each month at 9:00.

Times are in your time zone, which you can change. Under your choice you see the next runs, so you can check that it is right.

## Results

- **New chat each run** gives every run a conversation of its own. Good for reports.
- **One ongoing chat** continues the same conversation, so the agent sees what it wrote last time. Good for "what changed since yesterday". The conversation grows, and older parts are [summarized](/docs/guide/long-conversations).

## Approvals while you are away

A schedule has its own [approval mode](/docs/guide/approvals#the-four-modes). It starts with **Ask before changes**.

:::caution
A run is stopped after 10 minutes, also when it waits for your approval. If a schedule must finish alone, give it an agent whose tools only do what you are happy to leave alone, and choose **Ask for selected tools**.
:::

## Look after your schedules

The list shows when each one runs next and how the last run went. You can filter it by status, and sort it by next run, newest or name. The menu of a schedule has:

| Action | What it does |
| --- | --- |
| **Open latest result** | Opens the conversation of the last run |
| **Pause**, **Resume** | Stops it, and starts it again |
| **Edit** | Changes anything in it |
| **Delete** | Removes the schedule. The conversations stay. |

## Good to know

- You can have up to 50 schedules, active and paused together.
- If a run is still going when the next one is due, the next one is skipped.
- If runs were missed, for example during maintenance, one runs to catch up, and then the normal times go on.
- If the agent's provider is turned off, the run fails, and the list says so.
- If you delete the conversation of a schedule with **One ongoing chat**, the schedule pauses.
- Runs use your own key, like any other message.

## Templates

| Template | When |
| --- | --- |
| **Daily briefing** | Every day at 8:00 |
| **Weekday standup** | Weekdays at 9:00 |
| **End-of-day recap** | Weekdays at 18:00 |
| **Research watch** | Every day at 9:00 |
| **News digest** | Every day at 7:00 |
| **Weekly report** | Mondays at 9:00 |
| **Knowledge refresh** | Fridays at 10:00 |
| **Periodic monitor** | Every 6 hours |

Some have a part in angle brackets, such as `<replace with your topic>`. Write your own words there. [A daily schedule](/docs/examples/daily-schedule) is a complete example.
