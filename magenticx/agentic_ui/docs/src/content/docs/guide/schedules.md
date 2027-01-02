---
title: Schedules
description: Let an agent work at the times you choose, and find the results in your conversations.
section: guide
group: automations
order: 1
icon: calendar-clock
---

A schedule sends an instruction to an agent at a time you choose: every morning, every Monday, or once. In the sidebar it is one row, with a small clock at the right, and it opens the latest answer.

## Ask for one in a chat

Tell any agent what should happen, and when: "every weekday at 8, find the news about solar energy and write me a brief". Or type `/schedule`. It asks for what is missing, then shows you the schedule: when it runs, its next runs, and the whole instruction. Nothing is made until you choose **Allow**, in every [approval mode](/docs/guide/approvals).

A card then shows when it runs, its next run and whether it is on, with **Open**, **Run now** and **Pause**. Press anywhere on it to open the schedule. When a run begins by itself, the card says **Running**. In the same way you can ask what runs by itself, or ask to change, pause or delete a schedule.

If you ask for fixed steps, or say the word workflow, the agent builds a [workflow](/docs/guide/workflows) instead.

## Make one yourself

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
A run that needs your approval waits for you up to 12 hours, or until the next run of the schedule. Then it stops. If a schedule must finish alone, give it an agent whose tools only do what you are happy to leave alone, and choose **Ask for selected tools**.
:::

## See the runs

Choose the schedule in the sidebar. You are in the conversation of its latest run, and you can go on talking there. Before the first run you see the schedule's own page, with its details.

Beside the conversation the side panel opens on the **Schedule** tab, if the window is wide enough. If not, open the panel with the button at the top right. The tab has:

- when it runs, when it runs next, when it ends if it has an end, and a switch that pauses it
- **Run now** and **Edit**
- **Runs**, the newest first. Choose one to open its conversation. A run that you started yourself says **By hand**. One that failed or was skipped says so, and shows why when you point at it.

If you close the panel, it stays closed for this schedule until you open it again or close the browser tab.

The conversations of a schedule are not in **Recent** one by one: they are all under its row. If you pin one or move it to a group, it shows there too.

## Look after your schedules

The menu (**⋯**) of its row in the sidebar has what you need every day. **Automations**, then **Schedules**, lists all of them, with when each one runs next and how the last run went. You can filter that list by status, and sort it by next run, newest or name.

| Action | What it does |
| --- | --- |
| **Open latest result** | Opens the conversation of the last run. Only in Automations. |
| **Run now** | Runs it at once. Its normal times do not change. |
| **Pause**, **Resume** | Stops it, and starts it again |
| **Edit** | Changes anything in it |
| **Delete** | Removes the schedule. Its conversations stay in your list, unless you choose **Delete with chats**: then they are deleted too, for good. |

## Good to know

- You can have up to 50 schedules, active and paused together.
- A run may work for 10 minutes. The time it waits for you does not count.
- A schedule can end by itself, on a day or after a number of runs. Ask for that in a chat. To take the end away, choose **Edit**, then **Remove the end**.
- If a run is still going when the next one is due, the next one is skipped. **Run now** waits for it to end too.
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
