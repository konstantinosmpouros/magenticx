---
title: Usage
description: Read how much your agents used, find what costs the most, and use less.
section: guide
group: account
order: 3
icon: chart-column
---

**Settings**, **Usage** shows how much work your agents did. The numbers are counts of tokens and time. The bill comes from your provider, by its own prices.

## The words

| Word | What it means |
| --- | --- |
| **Tokens** | Pieces of words. Everything the model read and wrote. |
| **Input** | What the model read: your messages, instructions, files, results of tools |
| **Output** | What it wrote, its thinking too |
| **Input reused** | The part of the input that the provider still had ready from before. It is cheaper and faster. |
| **First token** | How long you waited until the first words |
| **Time per answer** | How long the models worked on one answer, helpers included |

## The pages

- **Usage**: the totals for 7 days, 30 days or all time, a chart for each day, and the models and tools you used most.
- **Conversations**: every conversation, by most tokens, most recent, or fullest context. Private chats are counted together, but not listed.
- **A conversation**: how its context filled up, which agent did the work, and each answer. The command **/usage** opens it from the chat.
- **Agents**: how much each one used, per answer too.
- **Compare**: two or three agents side by side.

To see the numbers under each answer in the chat, switch on **Token usage per message** in **General**. There you also see an estimate of the cost, where the price of the model is known.

:::note
An estimated cost is only a guide. What you pay is on your provider's page.
:::

## Use less

1. Start a new chat for a new subject. In a long chat, the model reads the whole conversation again with every message.
2. Choose a smaller model for simple work. See [Change the model](/docs/guide/agents#change-the-model).
3. Lower the **Effort** for quick questions.
4. Switch off tools that an agent does not need.
5. Look at your schedules. One that runs every hour is 168 runs a week.
6. Use **Research** before **Deep research**.

Agents with many helpers use more than one agent alone. **A conversation** shows how much each helper used.
