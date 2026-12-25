---
title: Approvals
description: Decide what agents may do on their own, and what waits for your answer.
section: guide
group: agents
order: 2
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
| **Autopilot** | Nothing, not even code. Connectors still ask before they send, share or delete. |

A new conversation starts with the mode you used last.

:::caution[Before you choose Autopilot]
The agent then acts without waiting, and some actions cannot be undone. Text that an agent reads, such as a web page or an email, can contain instructions meant to mislead it. Use Autopilot only for work where a wrong step does no harm.
:::

## Answer a request

When a tool needs your approval, the agent stops and shows what it wants to do: the command, the file, or the message with its contents.

1. Read what it is about to do.
2. Choose **Allow** or **Deny**. When you deny, you can add a reason, and the agent reads it.
3. If several are waiting, answer them one by one, or use **Allow all** or **Deny all**, then **Send**.

What you deny does not run. The agent goes on without it, and often tries another way.

A request waits for as long as you need. There are two exceptions: a research closes after 30 minutes without an answer, and a workflow after 24 hours.

## Choose the tools that ask

On an agent's page, open **Approvals**. Under **Ask first**, switch on the tools that should wait for you. The list counts in **Ask before changes** and in **Ask for selected tools**. In **Always ask** every tool asks anyway, and in Autopilot the list is not used.

## Running code

When an agent runs code, it runs in a closed box made for that moment, apart from magenticX and without access to the internet. It still asks first in every mode except Autopilot.

## Schedules and workflows

When you make a schedule, you choose what its agent may do while you are away. In a workflow you can add an approval as a step of its own, and the workflow waits there for your answer.

## On your phone

You can answer from the [mobile app](/docs/mobile#answer-approvals). To approve there you press and hold, so that a touch by accident does nothing.
