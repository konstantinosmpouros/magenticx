---
title: Connectors
description: Give your agents the services you use, choose what they may do there, and take a connector away at any time.
section: guide
group: plugins
order: 2
icon: plug
---

A connector gives your agents the tools of a service: your mail, your notes, a web search, the documentation of a library, or a server of your own. Its tools are on for all your agents. You take away what one agent should not have.

## Add one

1. Open **Plugins**. It opens on **Connectors**.
2. Choose a connector under **Browse**, or search for it. Its page lists its tools.
3. Choose **Connect** or **Add**. What happens next depends on the connector.

| What it asks for | Examples |
| --- | --- |
| Your sign-in, on the service's own page | Notion, Linear, Atlassian, Sentry, Stripe, GitLab, Airtable, Todoist, Miro, Calendly |
| An API key that you make on their website | Tavily, Render, Google Maps, GitHub |
| Nothing, but a key gives you more | Exa, Context7, Hugging Face, Firecrawl |
| Nothing | DeepWiki, Microsoft Learn, Cloudflare Docs, AWS Knowledge, Astro Docs |

It is now under **Your connectors**. Ask for something: "list my open issues in Linear".

One marked **Coming later** cannot be used here yet.

## Read only, or read & write

When you sign in with your account, you choose what agents may do: **Read only** or **Read & write**. Read only is chosen for you.

magenticX never sees your password. An agent can never do more than the connector allows, and the connector never more than you can do in the service yourself.

:::tip
Start with **Read only**. You can change it on the connector's page later.
:::

## Turn it on or off

| Where | What it changes |
| --- | --- |
| **Connectors** in the **+** menu of a chat | The whole connector, for all your agents |
| The connector's page | The connector, the access, or single tools, for all agents |
| An agent's **Tools** | Single tools, for that agent |

## When it asks

By default, an agent asks before it uses a connector's tool, also when the tool only reads. If you trust one and do not want to be asked, use **Ask for selected tools** in that conversation. See [Approvals](/docs/guide/approvals).

Gmail, Google Drive, Google Calendar, GitHub and Outlook have rules of their own, where they are available:

- Reading does not ask, in **Ask before changes**.
- Sending, sharing and deleting always ask, even on Autopilot.
- Google may add a question of its own before a sensitive action.

This is about agents. A **Tool** step of a [workflow](/docs/reference/workflow-steps#tool) runs without asking.

:::caution
A page, an email or a message that an agent reads can contain text written to mislead it. Read what it wants to do before you allow it, above all when it sends something to someone.
:::

## Add your own, by its address

A service that is not in the list can be added too, if it has an address for MCP, the common way to offer tools to AI agents.

1. Choose **Add**, then **Connector by URL**.
2. Paste its address. It must begin with https:// and be reachable on the internet.
3. magenticX finds out how it signs in: **Sign in**, **API key** or **None**. You can change it.
4. Give a name, and the key if there is one.
5. If it searches the web, say so. Then its results get source marks in the answers, and [research](/docs/guide/research) can use it.
6. Add it. The connection is tested, and you see the tools it found.

If it wants its key in a header of its own, open **Advanced** and give the name of the header.

You can have up to 20 connectors, with up to 100 tools each.

### Several at once, with mcp.json

**Add**, then **Edit as JSON**, shows your connectors in the same file format that Claude Code, Cursor and VS Code use. You can paste a list you already have, look at what will change, and apply it.

```json
{
  "mcpServers": {
    "company-docs": {
      "url": "https://tools.example.com/mcp",
      "headers": { "Authorization": "Bearer {{docs_key}}" }
    }
  }
}
```

A name in double braces stands for a key. You are asked for its value when you apply the file, and the value never appears in it. Only servers with an address work: one that starts a program on your own computer (`command`) is refused.

## When its tools change

A service can change what its tools do after you added it. When that happens, all its tools stop, and it comes first in **Your connectors**. You see which were added, changed or removed.

- **Accept** if the change makes sense.
- **Keep disabled** if it does not.

## Your account and your keys

If the service tells which account is signed in, the connector's page shows it. **Use another account** in its menu changes it. Different connectors can use different accounts. If your sign-in expires, sign in again with the same account.

A key is stored encrypted and is sent only to the service it belongs to. Agents and models never see it. To save, replace or remove a key you may have to sign in to magenticX again. That sign-in counts for 10 minutes.

## Disconnect or remove

**Disconnect** ends the access at the service, where it allows that, and deletes your sign-in and your choices from magenticX. What agents already did there stays. You can also remove the access in the settings of the service itself.

A connector without an account has **Remove** instead. It deletes the connector, its key and your choices for it.

[Add a connector](/docs/examples/add-connector) shows all of this in one example.
