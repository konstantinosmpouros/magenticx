---
title: Search
description: Find a conversation, a message, a file or an agent, and let agents look into your earlier chats.
section: guide
group: conversations
order: 4
icon: search
---

There are two kinds of search in magenticX. One is for you. The other is for your agents.

## Search as a person

Choose **Search** in the sidebar, or press Alt+K. Before you type, you see your recent chats. Then the results come in four groups.

| Group | What is searched |
| --- | --- |
| **Conversations** | Titles, the last message, and the name of the agent |
| **Messages** | The words of the messages |
| **Files** | The names of the files |
| **Agents** | Your agents and the platform's |

This search looks for the words as you wrote them. Try a shorter word if you find nothing.

Private and archived chats are not searched for you. Archived chats are in **Settings**, **Data controls**.

## Let agents search your chats

An agent can look into your earlier conversations by meaning, not only by words. So you can ask "what did we decide about the budget?" in a new chat.

1. Open **Settings**, then **Personalization**.
2. Under **Memory**, turn on **Reference chat history**. It is off from the start.
3. Check that a **Search model** is chosen. When you add an OpenAI or Google key, one is chosen for you.

Then ask in your own words, or use **/recall** and say what to look for.

The search model reads your messages in the background, the newest first, on your own key. If you change it, all your messages are read again. Until that is finished, only the messages already read can be found.

Private chats are never read by the search model. If its provider is turned off, the search pauses, and goes on when you turn it back on.

## Search in other places

- **Artifacts** searches files by name. See [Files and artifacts](/docs/guide/files).
- **Settings**, **Usage**, **Conversations** searches titles together with what each conversation used.
- In the canvas, **Find in document** searches the open document.
