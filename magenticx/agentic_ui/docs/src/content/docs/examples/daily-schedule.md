---
title: A daily schedule
description: Get a short news brief every weekday morning, written before you sit down.
section: examples
group: tutorials
order: 4
icon: calendar-clock
---

You will make a schedule that writes you a short brief at 8:00 on every weekday. You need an agent with web search, such as the one from [A research agent](/docs/examples/research-agent).

## 1. Test the text in a chat

A schedule sends the same message every time. Find the right one first. Open a chat with the agent and send:

```text
Find the most important news about solar energy in Greece
from the last 24 hours. On a Monday, take the whole weekend.

- At most five points, one line each, with a link.
- Leave out opinion articles and advertising.
- If nothing important happened, say so in one line.
```

If it asks you something, write the answer into the text. Change it until you like what you get.

## 2. Make the schedule

1. Open **Automations**, then **Schedules**, and choose **New schedule**.
2. **Task**: choose the agent, and paste the text. Name: `Solar news`.
3. **Timing**: choose **Weekdays**, at 08:00. Look at the next runs under it, to see that the days and the time are right.
4. **Results**: choose **One ongoing chat**. So it can see what it told you yesterday, and does not repeat it.
5. **Approvals**: see below.
6. Choose **Create schedule**.

## 3. Choose the approvals

At 8:00 nobody is there to press **Allow**, and a run is stopped after 10 minutes. With **Ask before changes**, the first search would wait for you.

This agent only searches and writes in the chat. So **Ask for selected tools** fits: nothing asks, except running code, and any tool you selected on the agent's **Approvals** page.

:::caution
Do not do this with an agent that can send, delete or pay. Give the schedule an agent of its own, with only the tools for this task.
:::

## 4. The next morning

Choose the schedule in the sidebar: it opens the latest brief, and the **Schedule** tab beside it lists every run. To see one without waiting for the morning, choose **Run now** there.

If a run failed, point at it in the list to see why. [Problems and answers](/docs/guide/problems#my-schedule-did-not-run) has the usual reasons.

## Make it better

- Add at the end: `Do not repeat anything from your earlier messages here.`
- After a month the chat is long. Edit the schedule and choose **New chat each run**, or make a new one.
- **Pause** it when you are on holiday.
