---
title: Follow the work
description: Read an agent's steps, answer its questions, send messages in the middle, and stop what you do not want.
section: guide
group: conversations
order: 2
icon: list-checks
---

An agent often does several things before it answers. You can watch, step in, or leave it alone.

## The steps

While the agent works you see what it is doing: the file it reads, the search it makes, the command it runs. Open a step to see what it was given and what came back. When the answer is ready, the steps fold into one line, such as **Worked for** 2m 10s.

Some results are shortened on the screen. The agent saw the full output.

A step that failed says why. The agent usually notices and tries another way, so one failed step does not mean a failed answer.

## The plan

For longer work the agent writes a plan, and ticks off each step as it goes. Open **Plan** to see what is done, what is in progress and what is left.

## Questions

Sometimes the agent needs to know something before it goes on. It stops and asks up to three questions. Choose an answer, or write your own, then **Send answer**. You can also skip, and let the agent decide.

## Approvals

When the agent wants to do something that needs your permission, it shows it and waits. See [Approvals](/docs/guide/approvals).

## Send a message in the middle

You do not have to wait for the end. Send another message, and it waits in line above the message box.

- The agent reads it at its next step, or right after the answer.
- **Send now** stops the answer and sends your message at once.
- Take it back, and it returns to the message box.

Up to 5 messages can wait. A message with files cannot wait: send it when the answer ends. A message with a command is sent when the answer ends.

## Stop

**Stop** ends the answer. What is already written stays, and you can go on from there. Esc does the same while you are in the message box.

Actions that were already done are not undone. If the agent sent something before you stopped it, it is sent.

## Helpers and the agent map

An agent can hand parts of the work to sub-agents. They work in the background, so the agent may answer you before they finish. When they do, it continues with their results.

**Agent map** shows all of them: which agent called which, their state, and how long they took. Switch between **Tree** and **Flow**. Open one to read its instructions, its steps and its answer.

- Each helper has a card in the answer, with what it does right now. Click it to look inside.
- When it finishes, **Received report from** and its name appear in the chat. Click the line to read the whole report.
- A running helper can be stopped by itself, with the square on its card. The agent is told, and goes on without it.
- A helper that needs an approval says so, and **Review** takes you there.
- Up to 16 helpers can work for you at the same time. Each one stops after 30 minutes.

## Sources

When an agent uses the web, its answer has small marks that name the sites. Open a mark to see the page it comes from. **Sources** under the answer lists all of them.

:::tip
A source shows where a claim came from. It does not prove the claim. Open the page when it matters.
:::

## If you leave

The work goes on when you close the page or open another chat. In the sidebar, a mark shows which conversations are still being written. Up to 5 answers can be written for you at once.

An approval or a question waits for you. There are three exceptions: a research closes after 30 minutes without an answer, a scheduled run after 12 hours or when its next run is due, and a workflow after 24 hours.
