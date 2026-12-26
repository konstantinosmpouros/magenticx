---
title: Long conversations
description: What the context window is, what fills it, and how older messages are summarized to make room.
section: guide
group: conversations
order: 5
icon: gauge
---

A model can read only so much at once. That limit is its **context window**. This page explains what happens when a conversation gets close to it.

## See how full it is

A small ring near the message box shows how full the context window is. Choose it to open **Context window**, where you see what takes the space.

| Group | What is in it |
| --- | --- |
| **System** | The agent's instructions, the platform's, your preferences, memory, skills and sub-agents |
| **Tools** | The descriptions of the tools the agent has |
| **Messages** | Your messages, the agent's replies, the results of tools, and the summary of earlier turns |

The same window shows how many tokens the conversation has used in all.

## When it fills up

At about 95% the older messages are summarized by themselves, and the agent works from the summary. This is called **compacting**. You see a mark in the chat where it happened.

- You still see every message. Nothing is deleted.
- The latest exchange is always kept as it was.
- The agent can still look up the full history when it needs an exact detail.
- The summary is written by a model on your key, so it uses tokens.

## Compact it yourself

Choose **Compact** in the same window, or type **/compact**. It is available once the context is more than 5% full, after a finished answer.

Do it when you change subject in a long chat, or before a big task. A short notice tells you how much was freed, with **Undo** in it. Undo works until you send another message.

## Keep the context small

- Start a **New chat** for a new subject. An agent works best when it reads only what matters.
- Switch off tools an agent does not need. Each one takes some space in every message.
- Attach the part of a document that matters, not all of it.
- Put lasting facts in [memory](/docs/guide/memory) or in the agent's instructions, and not in every chat.

:::tip
If an agent starts to forget details you gave early on, tell it the detail again, or start a new chat with a short summary of your own.
:::
