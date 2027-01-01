---
title: Approvals
description: Decide what agents may do on their own, and what waits for your answer.
section: guide
group: agents
order: 5
icon: shield-check
---

Agents use tools: they write files, run code, search the web, and act in services you connected. With approvals you choose which of these wait for you.

## The four modes

The mode is set per conversation, next to the agent picker under the message box. Shift+Tab moves to the next one. You can change it while the agent works.

| Mode | What asks first |
| --- | --- |
| **Always ask** | Every tool. |
| **Ask before changes** | Edits, running code, and tools from servers and services you added. |
| **Ask for selected tools** | Only the tools you chose for that agent, and running code. |
| **Autopilot** | Nothing, not even code. Connectors still ask before they send, share or delete, and an agent asks before it turns on a workflow it built, or tests a step that sends something. |

A new conversation starts with the mode you used last. If you change the mode while the agent works, it counts from its next step.

### Which mode should I use?

- **Ask before changes** suits most work. The agent reads freely and stops before it changes something.
- **Always ask** is for the first time you try a new server, or when you want to see each step.
- **Ask for selected tools** is for an agent you know well. You decide once which of its tools need you.
- **Autopilot** is for work that you could throw away.

### What happens in each mode

| The agent wants to | Always ask | Ask before changes | Ask for selected tools | Autopilot |
| --- | --- | --- | --- | --- |
| Read or search files | Asks | Runs | If selected | Runs |
| Write or edit a file | Asks | Asks | If selected | Runs |
| Save or delete a memory | Asks | Asks | If selected | Runs |
| Run code | Asks | Asks | Asks | Runs |
| Start a helper in the background | Asks | Asks | If selected | Runs |
| Use a tool of a connector | Asks | Asks | If selected | Runs |
| Read in Gmail, Google Drive, Google Calendar, GitHub or Outlook | Asks | Runs | If selected | Runs |
| Send, share or delete there | Asks | Asks | Asks | Asks |
| Save a workflow and turn it on, or change one | Asks | Asks | Asks | Asks |
| Test a step of it that sends or changes something | Asks | Asks | Asks | Asks |

In Gmail, Google Drive, Google Calendar and Outlook, the card names the email, file or event that the agent wants to change, so you can see which one it is before you allow it.

Some things never ask, because they change nothing: writing a plan, asking you a question, drawing a chart, showing you a document, and putting together a workflow before it asks you to turn it on.

:::caution[Before you choose Autopilot]
The agent then acts without waiting, and some actions cannot be undone. Text that an agent reads, such as a web page or an email, can contain instructions meant to mislead it. Use Autopilot only for work where a wrong step does no harm.
:::

## Answer a request

When a tool needs your approval, the agent stops and shows what it wants to do: the command, the file, or the message with its contents.

1. Read what it is about to do.
2. Choose **Allow** or **Deny**. One click is enough. If you want the agent to know why, write the reason before you choose **Deny**.
3. If several are waiting, answer them one by one, then **Send**. **Allow all** and **Deny all** send at once.

What you deny does not run. The agent goes on without it, and often tries another way.

A request waits for as long as you need. There are three exceptions: a scheduled run stops after 12 hours or when its next run is due, a research closes after 30 minutes without an answer, and a workflow fails after 24 hours.

### Allow a tool for the whole chat

**Allow** counts for this one time. **Allow for this chat** also stops the agent, and the helpers it starts, from asking again for that same tool in this conversation. Other tools still ask, and so does the same tool in your other conversations. For code, it counts for every command.

To take it back, open the approvals button under the message box. Under **Allowed in this chat**, choose the cross next to the tool. It asks again from the agent's next step.

You do not see this button for actions that always ask, such as sending an email, deleting a file in a connector, making a schedule, or turning on a workflow.

## Choose the tools that ask

On an agent's page, open **Approvals**. Under **Ask first**, switch on the tools that should wait for you. The list counts in **Ask for selected tools**. In the other three modes the mode alone decides.

## Running code

When an agent runs code, it runs in a closed box made for that moment, apart from magenticX and without access to the internet. It still asks first in every mode except Autopilot. You see the whole command before it runs, and its output while it runs.

## Schedules and workflows

When you make a [schedule](/docs/guide/schedules), you choose what its agent may do while you are away. When an agent makes, changes or deletes a schedule for you, it asks first in every mode, Autopilot too. In a [workflow](/docs/guide/workflows), a **Tool** step runs without asking, also when it sends something, and an **Agent** step asks as its approval mode says. You can also add an approval as a step of its own, and the workflow waits there for your answer.

## On your phone

You can answer from the [mobile app](/docs/mobile/approvals). To approve there you press and hold, so that a touch by accident does nothing.
