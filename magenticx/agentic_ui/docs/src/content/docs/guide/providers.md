---
title: Providers and keys
description: Connect OpenAI, Anthropic, Google, xAI or your own server, and keep your keys safe.
section: guide
group: account
order: 1
icon: key-round
---

magenticX has no models of its own. Every answer comes from a provider that you connect with your own key. You find them in **Settings**, then **Providers**.

## What each provider gives you

| Provider | Chat with agents | Voice, dictation, read aloud | Search in past chats |
| --- | --- | --- | --- |
| OpenAI | Yes | Yes | Yes |
| Anthropic | Yes | No | No |
| Google | Yes | No | Yes |
| xAI | Yes | No | No |
| Your own server | Yes | No | If it offers a model for it |

You can turn on more than one, and give each agent the model that suits it.

If you want only one to begin with, OpenAI covers the most. You can add others at any time.

## Connect a provider

1. Make a key on the provider's own website. A key is a password for programs: anyone who has it can use your account there.
2. In **Providers**, choose **Connect** next to its name.
3. Paste the key and press Enter. For Anthropic you may also give a workspace ID.
4. If you are asked, sign in again. A fresh sign-in is needed to save, change or remove a key.

The key is tested first. If the provider rejects it, nothing is saved. If the provider cannot be reached, the key is saved, and you can choose **Test connection** later.

### When a key is not accepted

You see what the provider answered. The usual reasons are:

- The key was not copied whole, or has a space at the end.
- The account has no credit, or no way of paying is set there.
- The key is limited to one project or workspace. For Anthropic, fill in the workspace ID.

:::tip
Most providers let you set a spending limit for a key. Set one: an agent that works by itself uses more than a few messages.
:::

## What happens to your key

- It is stored encrypted, and it is used only for your own requests.
- After you save it, only its last four characters are shown. Nobody can read the rest from the app, not even you.
- Agents never see it.
- It is not included when you download your data.

## Manage a provider

| Action | What it does |
| --- | --- |
| Turn off | Its models stop. The key stays, and you can turn it on again. |
| **Replace key** | Saves a new key in the place of the old one. |
| **Test connection** | Checks that the key still works. |
| **Remove** | Deletes the key. Agents that use its models stop until you choose others. |

## Which models you can choose

After you turn a provider on, its models appear wherever you choose one: on an agent's page, in the agent builder, and in the **LLM** step of a workflow. You see the models that your key gives access to and that agents can use.

[Change the model](/docs/guide/agents#change-the-model) explains how to do it for an agent, a platform one too.

## When a provider stops

A key is checked again about once a day. If a provider starts to reject your key, the page says so, and the agents on its models are paused until you replace it. magenticX does not move you to another provider by itself.

## Your own server

**Add a custom server** connects any server that speaks the same language as OpenAI's, for example one that runs in your company. Give its address, and a key if it needs one. You can add up to ten.

The address is the one where the server lists its models. It must be reachable from the internet: a server on your own computer or home network cannot be used.

:::caution
If the address begins with http:// and not https://, your key travels without encryption. Use https if the server has it.
:::

For some models you have to type how much text they can read at once, their **context window**. The page tells you which ones.

## The search model

If you want agents to look into your earlier chats, a search model reads your messages and keeps an index of their meaning. When you add an OpenAI or Google key, one is chosen for you. You can change it in **Settings**, **Personalization**. See [Search](/docs/guide/search#let-agents-search-your-chats). Changing it reads all your messages again, on your key.

## What it costs

The provider charges your account with them, by its own prices. The [Usage](/docs/guide/usage) page in Settings shows how much your agents used. To see token counts under each answer, switch on **Token usage per message** in **General**.
