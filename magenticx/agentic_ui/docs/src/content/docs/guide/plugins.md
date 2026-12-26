---
title: Plugins
description: Three ways to give your agents more - tools from servers, written skills, and the services where you have an account.
section: guide
group: plugins
order: 1
icon: puzzle
---

**Plugins** in the sidebar is where you add things to your agents. It has three tabs.

| | What it gives | Example | At the start |
| --- | --- | --- | --- |
| [**MCP servers**](/docs/guide/mcp-servers) | New tools | Web search, documentation of a library | Off for every agent |
| [**Skills**](/docs/guide/skills) | A written method for a kind of task | How your team writes release notes | Off for every agent |
| [**Connectors**](/docs/guide/connectors) | Work in a service, as you | Notion, Linear, Sentry | On for every agent |

## Find one

- **Search plugins** looks in all three.
- The **Filter** shows only what is installed or not installed. For servers it also shows what they need: nothing, a key, or a sign-in.
- Open one to read what it does, and which tools or files it has, before you add it.

## What needs you

**Needs you** collects what stopped working and waits for something from you.

| It says | What to do |
| --- | --- |
| **Tools changed** | The server's tools are not the ones you accepted. Read the difference, then **Accept** or **Keep disabled**. |
| **Reconnect needed** | Your sign-in expired. Sign in again. |
| **Connect needed** | You added it, but did not sign in yet. |
| **Key needed** | Add its key. |
| **Sign-in failed** | The server refused your key or sign-in. Replace it. |
| **Address not allowed** | The address cannot be used. It must be a public https address. |
| **Unreachable** | The server does not answer. Try **Test** a little later. |

While one of these is open, its tools do not run. The rest of the agent works.

## Before you add something

A plugin that others wrote can see what your agent sends to it, and what it returns goes to your agent. Add only what you trust.

- Keep [approvals](/docs/guide/approvals) on for a new server.
- Choose **Read only** for a connector, if your agents only need to look.
- Give each agent only the tools it needs.
