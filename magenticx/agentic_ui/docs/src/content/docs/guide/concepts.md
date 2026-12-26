---
title: How it works
description: The ideas behind magenticX - agent, sub-agent, tool, skill, memory, context window, run - and how they fit together.
section: guide
group: start
order: 3
icon: book-open
---

A few words come back on every page of this documentation. Read this once and the rest is easier to follow.

## One message, from start to end

1. You write a message and send it. The **agent** you picked receives it.
2. The agent puts together what it needs to read: its instructions, your preferences, what it remembers about you, and the conversation so far. This is its **context**.
3. It asks its **model** what to do next. The model either answers or asks for a **tool**.
4. If a tool is needed, the **approval mode** decides if it runs at once or waits for you.
5. The agent reads the result and asks the model again. It goes on like this until the work is done.
6. It writes the answer. Files it made are attached to it.

All of this together is one **run**. You can watch each step, stop it, or send another message in the middle.

## Agent

An agent is a model with a job. It has instructions that say what the job is, tools it may use, skills it can open, and a memory of you. Two agents on the same model can behave very differently, because their instructions and tools differ.

**Omni** is the general agent that comes with magenticX. It is a good place to start. When you see that you repeat the same explanations to it, [build an agent](/docs/guide/build-an-agent) that knows them.

## Model and provider

The model is what writes the words. It belongs to a **provider**: OpenAI, Anthropic, Google, xAI, or a server of your own. You connect providers with your own key, and you can change the model of any agent. See [Providers and keys](/docs/guide/providers).

## Tool

A tool is something an agent can do besides writing: read a file, run code, search the web, create an issue in another service. There are three sources.

- **Built-in tools** are in every agent. [The list](/docs/reference/built-in-tools) says what each one does.
- **MCP servers** add tools from outside, for example web search.
- **Connectors** add the tools of a service where you have an account.

## MCP

MCP, the Model Context Protocol, is a common way for programs to offer tools to AI agents. A server that speaks it can be added to magenticX by its address, whoever made it. See [MCP servers](/docs/guide/mcp-servers).

## Skill

A skill is a written method: how to do one kind of task, sometimes with scripts and example files. The agent sees only the skill's name and description until a task matches. Then it opens the rest. So an agent can have many skills without being slowed down by them. See [Skills](/docs/guide/skills).

:::tip[Tool, skill or instructions?]
A **tool** gives the agent a new ability. A **skill** teaches it a method for some tasks. The **instructions** hold for every answer.
:::

## Sub-agent

An agent can hand a part of the work to a helper, a **sub-agent**. The helper has its own instructions and its own context, works in the background, and brings back a result. Several can work at once. See [Sub-agents](/docs/guide/sub-agents).

## Context window

A model can read only so much at once. That limit is its **context window**, and it is measured in **tokens**, which are pieces of words. Long conversations fill it. Then the older messages are summarized for the agent, while you still see all of them. See [Long conversations](/docs/guide/long-conversations).

## Memory

The context is what the agent reads now. **Memory** is what it keeps between conversations: short facts about you and your work. Each agent has its own. See [Memory](/docs/guide/memory).

## Approval

An approval is a pause. The agent shows what it wants to do, and waits. You choose how often this happens, for each conversation. See [Approvals](/docs/guide/approvals).

## Automation

A **schedule** starts an agent at a time you choose. A **workflow** is a fixed chain of steps, some done by models and some by plain rules. Use a schedule when one agent can do the whole task. Use a workflow when the order must always be the same. See [Schedules](/docs/guide/schedules) and [Workflows](/docs/guide/workflows).

## Which one do I need?

| You want to | Use |
| --- | --- |
| Ask something once | A chat |
| Stop repeating the same instructions | [An agent of your own](/docs/guide/build-an-agent) |
| Have a task done in the same way each time | [A skill](/docs/guide/skills) |
| Reach another service | [A connector](/docs/guide/connectors) or [an MCP server](/docs/guide/mcp-servers) |
| Get a report with sources | [Research](/docs/guide/research) |
| Work on a text together | [The canvas](/docs/guide/canvas) |
| Repeat a task every day | [A schedule](/docs/guide/schedules) |
| Run fixed steps, with checks between them | [A workflow](/docs/guide/workflows) |

All the words are also in the [glossary](/docs/reference/glossary).
