---
title: Chat
description: Send messages and files, choose who answers, change direction, and work with the answer.
section: guide
group: conversations
order: 1
icon: message-square
---

A chat is a conversation with one agent at a time. You can switch agents in the middle, and the new one reads what came before.

## Write a message

Type and press Enter. Shift+Enter starts a new line. On an empty chat you may see a few suggestions under the message box. You can turn them off in **Settings**, **General**.

The **+** button adds more to your message.

| In the + menu | What it does |
| --- | --- |
| **Upload files** | Attaches files from your computer. |
| **Research** | Looks into a question on the web and writes a report with its sources. |
| **Deep research** | The same, with more time and more sources. |
| **Workflow** | Describe a workflow and an agent builds it for you. |
| **Commands** | Ready-made requests, also shown when you type **/**. |
| **Connectors** | Turns your connected services on or off, for all your agents. |

An entry that cannot be used now is dimmed, and says why.

## Choose who answers

The agent picker shows the agent that will answer. Open it with Alt+G, or search in it by name. **Browse all agents** shows every agent with its description.

The choice belongs to the message, not to the whole conversation. Each answer shows the name of the agent that wrote it.

### Effort

**Effort** sets how long the agent thinks before it answers.

| Level | Good for |
| --- | --- |
| **No reasoning**, **Minimal**, **Low** | Quick questions and short edits. |
| **Medium** | Everyday work. |
| **High**, **Extra high**, **Max** | Hard problems, where a wrong answer costs more than the wait. |

More effort is slower and uses more tokens. You see only the levels that the agent's model offers. Your choice is remembered for each agent, in this browser.

### Files

You can attach up to 5 files, 25 MB in total. You can also drop them on the message box, or paste them. [Files and artifacts](/docs/guide/files) says what agents can read, and what they can make.

### Dictation

Choose the microphone, speak, and choose **Use recording**. Your words are added to the message box, so you can correct them before you send. **Discard recording** throws them away. It needs OpenAI turned on.

## Ask about magenticX itself

The agent you talk to knows the app. Ask how something is done, or why something of yours does not work: "how do I get my new mail every morning?". It reads this guide, and it can look at what you have set up: your connectors, schedules, workflows, agents and providers. It never sees your keys, and looking changes nothing. A link in its answer opens the page it talks about, or the conversation, when it speaks of one of yours.

## While the agent works

You see each step as it happens. You can stop it, or send another message that waits in line. [Follow the work](/docs/guide/follow-the-work) explains the steps, plans, questions and helpers.

You can also close the page. The work goes on, and the answer is there when you come back.

## Ask about a part of an answer

Select some text of an answer. A small bar comes up over it:

| In the bar | What it does |
| --- | --- |
| **Quote** | Puts the text over the message box. Write your question under it and send: both go together. |
| **Ask in a side chat** | The same, but the question opens a new conversation nested under this one. It knows what was said up to there, and this one stays as it is. |

The quote stays at the top of the message you sent; a long one shows only its start and its end. The **×** takes it away before you send, or later, when you edit the message.

## After the answer

| Under an answer | What it does |
| --- | --- |
| **Copy** | Copies the text. Source marks become plain text. |
| **Good response**, **Bad response** | Tells us how it was. |
| **Read aloud** | Speaks the answer. Code, diagrams and tables are left out. |
| **Try again** | Asks for a new answer to the same message. The old one is kept. |
| **Share conversation** | Makes a link, or a PDF. See [Share a conversation](/docs/guide/sharing). |
| **Fork conversation** | Starts a new conversation with everything up to this answer. |
| **Sources** | Lists the web pages it used. |
| **Report** | Sends the answer for review. |

:::note
Agents can be wrong. Check what matters before you rely on it.
:::

### Edit a message, and branches

You can edit a message you sent. You can also take files out of it or add new ones. The agent answers the new version, and the old one is kept with everything that followed it.

Such a split is a **branch**. The arrows beside the message or the answer move between the versions. What you write next continues the version you are looking at. Files that belong to one branch are not seen from the other.

### Edit, retry or fork?

| You want to | Use |
| --- | --- |
| Ask the same thing better | Edit the message |
| See another answer to the same words | **Try again** |
| Follow a second idea without disturbing this chat | **Fork conversation** |

### When an answer is cut short

**Cut off at the output limit** means that the model reached the longest answer it can write. Ask the agent to go on, or to answer in parts.

### Report an answer or a conversation

**Report** is under each answer, and in the conversation's menu. Choose a reason: Unsafe, Wrong, Policy, Bug, Spam, Abuse, Privacy or Other. You can add details. A conversation can be reported once.

## Commands

Type **/** to see the ready-made requests, such as **/summarize** or **/chart**. One message can carry one command. [Commands](/docs/reference/commands) lists all of them.

## Research

**Research** and **Deep research** plan a question, search the web, and write a report with its sources. See [Research](/docs/guide/research).

## Documents in the canvas

When an agent writes a document, you can open it beside the chat, in the canvas. You can read it there, edit it yourself, comment on a part, and go back to an earlier version. See [Canvas](/docs/guide/canvas).

## Long conversations

An agent can read only so much at once. When a conversation grows past that, the older messages are summarized for the agent. Your messages are not deleted. See [Long conversations](/docs/guide/long-conversations).

## Keep your chats in order

A conversation gets its title from your first message. Its menu (**⋯**) lets you:

- **Rename** it. The command **/rename** without a title writes a new one from what was said.
- **Pin** it to the top of the list. You can pin up to 30.
- **Move to group** puts it in a group of your own, for example "Work". There you also find **New group…** and **Remove from group**.
- **Archive** it. It leaves the list, and you find it in **Settings**, **Data controls**.
- **Delete** it, with its files. This happens at once and cannot be undone.

### Groups

The plus next to **Recent** makes a group too: type its name and press Enter. You can have up to 50 groups.

- With a mouse, drag a chat or a workflow onto a group, or back to **Recent**. Workflows move only this way.
- Drag the name of a group to change the order, or press Alt+↑ and Alt+↓ on it.
- Choose the name to fold the group.
- The menu (**⋯**) of a group renames or deletes it. **Delete group** deletes nothing in it: it all goes back to **Recent**. **Delete with chats** also deletes the chats you see in it, for good; its workflows and your pinned and archived chats stay.

A schedule stays in **Recent**; the chats it made can go in a group. A pinned chat shows under **Pinned**, and goes back to its group when you unpin it. A chat is in one group at most. The mobile app does not show groups yet: there you find these chats in the list as before.

## A link to a prepared chat

A link can open a new chat with the message already written, for a bookmark or a document. Ask the agent for one ("make me a link that asks for my weekly plan"), or write it yourself: add `/?prompt=` and your text to the address of magenticX, and `&agent=` with an agent's name to choose who answers, as in `/?prompt=Plan%20my%20week&agent=Omni-Agent`. A space is written `%20`.

Nothing is sent by itself: you read the message and press Enter.

## Private chat

**Private chat** keeps a conversation out of your chat list, your search and the agents' memory. Turn it on before you write the first message.

**Save chat** turns it into a normal conversation. This cannot be undone. A private chat is still stored in your account and still sent to your model provider, so do not treat it as a chat that leaves no trace. [Data and retention](/docs/legal/data-and-retention#private-chats) says what is kept.

:::caution
There is no list of private chats. If you want to come back to one, choose **Save chat** before you leave it.
:::

## Share

Choose **Share** in the conversation, or under an answer, to make a link or a PDF. Anyone with the link can read what you shared and open its files, without signing in. What you write later is not added to it. [Share a conversation](/docs/guide/sharing) has the details.
