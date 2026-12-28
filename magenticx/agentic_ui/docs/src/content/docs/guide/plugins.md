---
title: Plugins
description: Two ways to give your agents more - connectors to the services you use, and written skills.
section: guide
group: plugins
order: 1
icon: puzzle
---

**Plugins** in the sidebar is where you add things to your agents. It has two tabs.

| | What it gives | Example | At the start |
| --- | --- | --- | --- |
| [**Connectors**](/docs/guide/connectors) | The tools of a service | Notion, Gmail, a web search, your own server | On for every agent |
| [**Skills**](/docs/guide/skills) | A written method for a kind of task | How your team writes release notes | Off for every agent |

## Find one

- What you have is on top: **Your connectors**, **Your skills**.
- **Browse**, under it, has the rest by category. **See all** opens a whole category.
- **Search plugins** looks in both tabs.
- Open one to read what it does, and which tools or files it has, before you add it.

## What needs you

What stopped working and waits for something from you comes first in **Your connectors**, with a button that settles it. The tab shows how many there are.

| It says | What to do |
| --- | --- |
| **Tools changed** | The connector's tools are not the ones you accepted. Read the difference, then **Accept** or **Keep disabled**. |
| **Reconnect needed** | Your sign-in expired. Sign in again. |
| **Connect needed** | You added it, but did not sign in yet. |
| **Key needed** | Add its key. |
| **Sign-in failed** | The service refused your key or sign-in. Replace it. |
| **Address not allowed** | The address cannot be used. It must be a public https address. |
| **Unreachable** | The service does not answer. Try **Test connection** a little later. |

While one of these is open, its tools do not run. The rest of the agent works.

## Before you add something

A plugin that others wrote can see what your agent sends to it, and what it returns goes to your agent. Add only what you trust.

- Keep [approvals](/docs/guide/approvals) on for a new connector.
- Choose **Read only** for a connector, if your agents only need to look.
- Give each agent only the tools it needs.
