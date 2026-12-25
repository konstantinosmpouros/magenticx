---
title: Chat
description: Send messages and files, follow the work, change direction, and share the result.
section: guide
group: conversations
order: 1
icon: message-square
---

A chat is a conversation with one agent at a time. You can switch agents in the middle, and the new one reads what came before.

## Write a message

Type and press Enter. The agent picker shows who will answer. It also has **Effort**, which sets how long the agent thinks before it answers: from no reasoning up to **Max**. More effort is slower and uses more tokens. The levels you see depend on the model.

The **+** button adds more to your message.

| In the + menu | What it does |
| --- | --- |
| **Upload files** | Attaches files from your computer. |
| **Research** | Looks into a question on the web and writes a report with its sources. |
| **Deep research** | The same, with more time and more sources. |
| **Workflow** | Describe a workflow and an agent builds it for you. |
| **Commands** | Ready-made requests, also shown when you type **/**. |
| **Connectors** | Turns your connected services on or off, for all your agents. |

### Files

You can attach up to 5 files, 25 MB in total. You can also drop them on the message box. Agents read documents, spreadsheets, images and code, as far as the model you use supports it.

### Dictation

Choose the microphone, speak, and choose **Use recording**. Your words are added to the message box, so you can correct them before you send. It needs OpenAI turned on.

## While the agent works

You see each step as it happens: what it searched, which files it opened, what it wrote.

- **Stop** ends the answer. What is already written stays.
- **Send another message** and it waits in line. The agent reads it at its next step, or when the answer ends. **Send now** stops the answer and sends it at once. You can also take the message back.
- **Approvals and questions** pause the work. The agent waits until you answer. See [Approvals](/docs/guide/approvals).
- **Agent map** shows which helpers worked on the conversation and what each one was asked.

## After the answer

Under each answer you can copy it, say if it was good or bad, have it read aloud, try again, share it, or start a new conversation from that point with **Fork conversation**. **Sources** lists the web pages it used.

You can edit a message you sent. The agent answers the new version, and the old one is kept. The arrows beside the message move between the two.

:::note
Agents can be wrong. Check what matters before you rely on it.
:::

## Research

Research needs a way to search the web. Connect a web search server in **Plugins**, or use a model whose provider offers web search.

1. Choose **Research** or **Deep research** in the **+** menu, and write your question.
2. The agent may ask a few questions, then shows you a plan.
3. Start the plan, narrow it, or change its direction.
4. When it is ready, open the report. You can ask for changes in the same chat.

The research waits up to 30 minutes for your answer, and then closes. You can start up to five of each kind an hour.

## Commands

Type **/** to see the list. A command that the agent cannot run says why.

| Command | What it does |
| --- | --- |
| /summarize, /translate, /rewrite | Work on the conversation or the last answer. |
| /explain, /fix, /test, /code-review, /document | Work on code or an idea. |
| /brainstorm, /compare | Give ideas, or put options side by side. |
| /chart, /artifact | Make a chart, or a finished document. |
| /remember, /forget, /recall | Keep something in memory, remove it, or search your past chats. |
| /research, /deep-research, /workflow | The same as in the + menu. |
| /new, /rename, /share, /export, /files, /usage, /compact | Do something in the app, without asking the agent. |

## Documents in the canvas

When an agent writes a document, it opens beside the chat, in the canvas. You can read it there, edit it yourself, comment on a part, and go back to an earlier version.

## Long conversations

An agent can read only so much at once. This is its **context window**, and a small ring shows how full it is. When it fills up, the older messages are summarized for the agent. **Compact** does it earlier. Your messages are not deleted, and you still see all of them.

## Private chat

**Private chat** keeps a conversation out of your chat list, your search and the agents' memory. Turn it on before you write the first message.

**Save chat** turns it into a normal conversation. This cannot be undone. A private chat is still stored in your account and still sent to your model provider, so do not treat it as a chat that leaves no trace. [Data and retention](/docs/legal/data-and-retention#private-chats) says what is kept.

## Share

1. Choose **Share** in the conversation, or under an answer.
2. Choose what to share: **Full conversation**, **Up to response**, or **This response only**.
3. Choose when the link stops working: 7 days, 1 month, or a date up to a year away.
4. **Create link** copies it. **Download PDF** gives you a file instead.

Anyone with the link can read what you shared and open its files, without signing in. What you write later is not added to it. To end a link, go to **Settings**, **Data controls**, **Shared links**.

Someone who has an account can continue a shared conversation as a copy of their own. Their copy stays with them after your link ends.
