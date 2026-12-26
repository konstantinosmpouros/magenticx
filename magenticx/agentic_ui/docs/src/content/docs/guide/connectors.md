---
title: Connectors
description: Sign in to the services you use, choose what agents may do there, and disconnect at any time.
section: guide
group: plugins
order: 4
icon: plug
---

A connector lets your agents work in a service where you have an account, as you. You sign in on the service's own page. magenticX never sees your password there.

There are more than fifty, for example Notion, Linear, Atlassian, Sentry, Stripe, GitLab, Supabase, Airtable, Todoist, Miro, Calendly and Zapier. A connector marked **Coming later** cannot be used here yet.

## Connect a service

1. Open **Plugins**, then **Connectors**, and choose the service.
2. Choose **Connect**.
3. Choose what agents may do: **Read only** or **Read & write**. Read only is chosen for you.
4. Continue to the service, sign in, and allow the access.

Its tools are then on for all your agents. Ask for something: "list my open issues in Linear".

:::tip
Start with **Read only**. You can change it on the connector's page later.
:::

## Turn it on or off

| Where | What it changes |
| --- | --- |
| **Connectors** in the **+** menu of a chat | The whole connector, for all your agents |
| The connector's page | The connector, the access, or single tools, for all agents |
| An agent's **Tools** | Single tools, for that agent |

An agent can never do more than the connector allows, and the connector never more than you can do in the service yourself.

## When it asks

By default, an agent asks before it uses a connector's tool. See [Approvals](/docs/guide/approvals).

Gmail, Google Drive, Google Calendar and Slack have rules of their own, where they are available:

- Reading does not ask, in **Ask before changes**.
- Sending, sharing and deleting always ask, even on Autopilot.
- Google may add a question of its own before a sensitive action.

:::caution
A page, an email or a message that an agent reads can contain text written to mislead it. Read what it wants to do before you allow it, above all when it sends something to someone.
:::

## Use another account

If the service tells which account is signed in, the connector's page shows it. **Use another account** in its menu changes it. Different connectors can use different accounts.

If your sign-in expires, the connector appears under **Needs you**. Sign in again, with the same account.

## Disconnect

**Disconnect** ends the access at the service, where it allows that, and deletes your sign-in and your choices from magenticX. What agents already did there stays. You can also remove the access in the settings of the service itself.
