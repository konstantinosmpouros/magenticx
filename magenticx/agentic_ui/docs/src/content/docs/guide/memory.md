---
title: Memory
description: What agents remember about you, how to see it, how to delete it, and how to turn it off.
section: guide
group: agents
order: 6
icon: brain
---

An agent can keep facts about you from one conversation to the next: how you like answers, what you work on, a decision you took. So you do not have to repeat them.

## How it works

- Each agent has its own memory. What you told one agent, another does not know.
- The agent decides what is worth keeping. You can also ask for it.
- In a new conversation it sees one line for each memory, and opens the whole of it when it matters.
- An agent keeps up to 60 memories about you.

A memory that is saved now is used from your next conversation.

## Ask it to remember or forget

Say it in your own words, or use a command:

- **/remember** I write reports in British English
- **/forget** the old office address

By default the agent asks before it saves a memory, and before it deletes one. A deleted memory cannot be brought back.

## See what an agent remembers

Open the agent, and then **Memory**. You can read each memory, and delete it. You cannot edit one: tell the agent the correct fact, and it saves it again. The command **/memories** opens the same page from a chat.

## Turn it off

| You want | Where |
| --- | --- |
| No agent to remember anything | **Settings**, **Personalization**, turn off **Agent memory** |
| One agent of yours not to remember | Its **Memory** switch in the builder |
| One conversation not to be remembered | Use a [private chat](/docs/guide/chat#private-chat) |

Turning memory off does not delete what is already kept. The agents stop reading it, and use it again if you turn it on. To remove it, delete it on the agent's page.

## Memory, instructions, or past chats?

There are three ways for an agent to know something about you.

| | What it is | Who writes it |
| --- | --- | --- |
| **Custom instructions** | A text that all your agents read, every time. In **Settings**, **Personalization**. | You |
| **Agent memory** | Facts that one agent collected | The agent |
| **Reference chat history** | A search in your earlier chats, when it is needed. Off from the start. See [Search](/docs/guide/search#let-agents-search-your-chats). | Nobody: it is what you both said |

Put in custom instructions what is always true for all agents. Leave the rest to memory.

:::caution
Do not ask an agent to remember passwords or keys. A memory is plain text that is sent to your model provider with your messages.
:::
