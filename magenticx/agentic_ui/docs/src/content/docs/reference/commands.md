---
title: Commands
description: Every command you can type after a slash, what it does, and what it needs.
section: reference
group: lookup
order: 2
icon: square-slash
---

Type **/** in the message box, or choose **Commands** in the **+** menu. Go on typing to find one, and press Enter. Some take words after them: `/translate German`.

A message can carry one command, and the command counts for that message only. A command that cannot be used now is dimmed, and says why.

## For a longer job

The first two start an agent made for the job. With `/workflow` and `/schedule`, the agent of your chat does it.

| Command | What it does | Needs |
| --- | --- | --- |
| `/research [question]` | Looks into a question on the web and writes a report with sources | Web search |
| `/deep-research [question]` | The same, with more sources and more time | Web search |
| `/workflow [what it should do]` | Builds a workflow from your description | |
| `/schedule [what to do, and when]` | Makes something run by itself, once or again and again | |

See [Research](/docs/guide/research), [Workflows](/docs/guide/workflows#build-it-with-the-agent) and [Schedules](/docs/guide/schedules#ask-for-one-in-a-chat).

## For the work at hand

| Command | What it does |
| --- | --- |
| `/explain [what]` | Explains code or an idea |
| `/summarize [focus]` | Summarizes the conversation so far |
| `/translate [language]` | Translates the previous answer |
| `/rewrite [how]` | Writes the previous answer again: shorter, more formal |
| `/brainstorm [topic]` | Gives ideas, with what speaks for and against each |
| `/compare [A vs B]` | Puts options side by side |
| `/chart [what]` | Makes a chart from data |
| `/artifact [what]` | Produces a finished document |
| `/document [what]` | Writes documentation |

## For code

| Command | What it does |
| --- | --- |
| `/fix [the problem]` | Finds the cause of a problem and fixes it |
| `/code-review [what]` | Reviews code, without changing any file |
| `/test [what]` | Writes tests |

## For memory and skills

| Command | What it does | Needs |
| --- | --- | --- |
| `/remember [what]` | Saves something to the agent's memory | Agent memory on |
| `/forget [what]` | Removes something from it | Agent memory on |
| `/recall [what]` | Searches your earlier conversations | Reference chat history on |
| `/memories` | Opens what this agent remembers | |
| `/skills` | Opens this agent's skills | |
| `/create-skill [name]` | Turns what you did here into a skill | |

## For the conversation

These do something in the app, and do not ask the agent.

| Command | What it does |
| --- | --- |
| `/new` | Starts a new conversation with this agent |
| `/rename [new title]` | Renames the conversation. Without a title, a new one is written from what was said. |
| `/share` | Opens sharing |
| `/export` | Downloads the conversation as a PDF |
| `/usage` | Opens how much this conversation used |
| `/compact` | Summarizes older messages to make room |

In the [mobile app](/docs/mobile/conversations) you find the commands that ask the agent. What this last table does is in the conversation's menu there.
