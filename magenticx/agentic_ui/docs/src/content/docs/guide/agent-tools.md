---
title: Tools and skills of an agent
description: Choose what each agent can do - switch tools and skills on, and know what is always there.
section: guide
group: agents
order: 4
icon: wrench
---

An agent can do only what its tools allow. You choose them for each agent, on its page. The change counts from your next message.

## What is always on

Every agent has the [built-in tools](/docs/reference/built-in-tools): working with files, planning, memory, charts and documents, questions to you, and calling its helpers. You do not switch them on. In **Approvals** you can make them ask first.

Every agent can also open the four **built-in skills**, for Word, Excel, PowerPoint and PDF files.

## Switch on tools

1. Open the agent, and then **Tools**.
2. Find the server or the connector. You can search, or show only what is on, off, or asks.
3. Switch on one tool, or all the tools of that server.

| Where a tool comes from | At the start |
| --- | --- |
| A tool server (MCP) that you added | Off for every agent |
| A connector | On for every agent |

If a tool is switched off for all agents on its page in **Plugins**, you cannot switch it on here.

:::tip[Fewer is better]
An agent with ten well-chosen tools picks the right one more often than an agent with a hundred. Each tool also takes some of its [context window](/docs/guide/long-conversations).
:::

## Switch on skills

Open **Skills** and switch on the ones this agent may use. The list has the skills in your account. Add more in **Plugins**. See [Skills](/docs/guide/skills).

The agent sees only the name and the description of each skill, and opens the rest when a task matches.

## Tools and helpers

A helper can use the tools of the agent above it, or some of them. If a helper needs a tool, the main agent must have it too. See [Sub-agents](/docs/guide/sub-agents).

## Your choices stay yours

Which tools are on, and which ask first, is saved for you and this agent. It is not part of the agent itself. If you export the agent and someone else imports it, they choose their own tools.
