---
title: Add an MCP server
description: Give an agent up-to-date documentation to read, without a key, and see how its tools are controlled.
section: examples
group: tutorials
order: 6
icon: server
---

You will give an agent the documentation of Microsoft Learn. The server is free and needs no sign-in, so it is a good one to learn with.

## 1. Look before you add

1. Open **Plugins**, then **MCP servers**.
2. Search for `Microsoft Learn` and open it.
3. Read what it does, and look at its **Tools**. Do they only read, or do they change something?

## 2. Add it

Add the server. It is now in your list, and its tools are off for every agent.

On its page, **Health** shows that it answers. If it does not, choose **Test** a little later.

## 3. Switch on its tools

1. Open **Agents**, and choose an agent, for example **Omni**.
2. Open **Tools**, find the server, and switch its tools on.

## 4. Ask

Start a chat with that agent:

```text
Use Microsoft Learn: how do I give a storage account a private endpoint?
Give me the steps, and the page you used.
```

The agent asks before it uses the tool. Look at what it sends: only your search words. Choose **Allow**.

:::tip
If it answers without looking, name the server in your message, as above. To make it a habit, write it in the agent's instructions: "For questions about Azure, always look in Microsoft Learn first."
:::

## 5. Fewer questions

A search changes nothing, so you may not want to be asked each time. Choose **Ask for selected tools** in that chat. Tools you want to keep an eye on, you select on the agent's **Approvals** page.

## 6. Add one by its address

For a server that is not in the list:

1. In **Plugins** choose **Add**, then **MCP server by URL**.
2. Paste its address, for example `https://tools.example.com/mcp`.
3. Check how it signs in. Paste a key if it needs one.
4. Add it, and do step 3 again for its tools.

:::caution
Ask yourself who runs the server. It receives what the agent sends, and what it answers goes into the conversation. For a server you do not know, stay with **Always ask**.
:::

## Take it away

Switch it off with **On for agents**, or **Remove** it on its page. Remove deletes its key too.
