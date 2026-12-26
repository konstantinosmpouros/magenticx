---
title: MCP servers
description: Add tools from the catalogue or by address, switch them on for an agent, and keep them under control.
section: guide
group: plugins
order: 2
icon: server
---

An MCP server is a program somewhere on the internet that offers tools. When you add one, your agents can use them: search the web, read the documentation of a library, make an image.

## Add one from the catalogue

1. Open **Plugins**, then **MCP servers**.
2. Choose a server. Its page lists its tools.
3. Add it. Some are free. Some need an API key that you make on their website. Some ask you to sign in.
4. Open an agent, then **Tools**, and switch on the tools you want it to have.

:::note
Step 4 matters. A new server's tools are off for every agent until you switch them on.
:::

| What it needs | Examples |
| --- | --- |
| Nothing | DeepWiki, Microsoft Learn, Cloudflare Docs, AWS Knowledge, Astro Docs, GitMCP |
| Nothing, but a key gives you more | Exa, Context7, Hugging Face, Firecrawl |
| An API key | Tavily, Render, Google Maps, GitHub |

## Add one by its address

A server that is not in the catalogue can be added too.

1. Choose **Add**, then **MCP server by URL**.
2. Paste its address. It must begin with https:// and be reachable on the internet.
3. magenticX finds out how the server signs in: **Sign in**, **API key** or **None**. You can change it.
4. Give a name, and the key if there is one.
5. If it searches the web, say so. Then its results get source marks in the answers, and [research](/docs/guide/research) can use it.
6. Add it. The connection is tested, and you see the tools it found.

If the server wants its key in a header of its own, open **Advanced** and give the name of the header.

You can have up to 20 servers, with up to 100 tools each.

## Several at once, with mcp.json

**Edit as JSON** shows your servers in the same file format that Claude Code, Cursor and VS Code use. You can paste a list you already have, look at what will change, and apply it.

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

A name in double braces stands for a key. You are asked for its value when you apply the file, and the value never appears in it. Only servers with an address work: a server that starts a program on your own computer (`command`) is refused.

## On the server's page

- **On for agents** switches the whole server off without removing it.
- **Health** shows if it answers, and when it was last checked. **Test** checks now.
- **Tools** lists what it offers. A tool that you switch off here is off for every agent.
- **Remove** deletes the server, its key and your choices for it on every agent.

## When a server changes its tools

A server can change what its tools do after you added it. When that happens, all its tools stop, and it appears under **Needs you**. You see which were added, changed or removed.

- **Accept** if the change makes sense.
- **Keep disabled** if it does not.

## Approvals

The tools of a server that you added ask first in **Always ask** and in **Ask before changes**, also when they only read. If you trust one and do not want to be asked, use **Ask for selected tools** in that conversation. See [Approvals](/docs/guide/approvals).

## Your keys

A key is stored encrypted and is sent only to the server it belongs to. Agents and models never see it. To save, replace or remove a key you may have to sign in again. That sign-in counts for 10 minutes.

[Add an MCP server](/docs/examples/add-mcp-server) shows all of this in one example.
