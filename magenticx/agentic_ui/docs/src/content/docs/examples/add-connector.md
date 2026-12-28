---
title: Add a connector
description: Give your agents up-to-date documentation to read, without a key, and see how its tools are controlled.
section: examples
group: tutorials
order: 6
icon: plug
---

You will give your agents the documentation of Microsoft Learn. It is free and needs no sign-in, so it is a good one to learn with.

## 1. Look before you add

1. Open **Plugins**. It opens on **Connectors**.
2. Search for `Microsoft Learn` and open it.
3. Read what it does, and look at its tools. Do they only read, or do they change something?

## 2. Add it

Choose **Add**. It is now under **Your connectors**, and its tools are on for all your agents.

On its page, **Health** shows that it answers. If it does not, choose **Test connection** in its menu a little later.

## 3. Ask

Start a chat:

```text
Use Microsoft Learn: how do I give a storage account a private endpoint?
Give me the steps, and the page you used.
```

The agent asks before it uses the tool. Look at what it sends: only your search words. Choose **Allow**.

:::tip
If it answers without looking, name the connector in your message, as above. To make it a habit, write it in the agent's instructions: "For questions about Azure, always look in Microsoft Learn first."
:::

## 4. Take it from an agent that does not need it

1. Open **Agents**, and choose an agent.
2. Open **Tools**, find the connector, and switch its tools off.

Your other agents keep them. An agent with fewer tools picks the right one more often.

## 5. Fewer questions

A search changes nothing, so you may not want to be asked each time. Choose **Ask for selected tools** in that chat. Tools you want to keep an eye on, you select on the agent's **Approvals** page.

## 6. Add one by its address

For a service that is not in the list:

1. In **Plugins** choose **Add**, then **Connector by URL**.
2. Paste its address, for example `https://tools.example.com/mcp`.
3. Check how it signs in. Paste a key if it needs one.
4. Add it.

:::caution
Ask yourself who runs it. It receives what the agent sends, and what it answers goes into the conversation. For one you do not know, stay with **Always ask**.
:::

## Take it away

Switch it off on its page, or choose **Remove** in its menu. Remove deletes its key too.
