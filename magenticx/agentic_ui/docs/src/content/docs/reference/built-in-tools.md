---
title: Built-in tools
description: What every agent can do without adding anything, and which of it asks you first.
section: reference
group: lookup
order: 4
icon: wrench
---

These tools are in every agent. You do not switch them on. The last column is about the mode **Ask before changes**. The other modes are in [Approvals](/docs/guide/approvals#the-four-modes).

## Files

| Tool | What it does | Asks first |
| --- | --- | --- |
| `ls` | Lists the files of the conversation | No |
| `read_file` | Reads a file: text, images, PDF | No |
| `glob` | Finds files by name | No |
| `grep` | Finds words in files | No |
| `view_image` | Looks at an image | No |
| `write_file` | Writes a new file | Yes |
| `edit_file` | Changes a file it made | Yes |

An agent sees the files of its conversation only.

## Code

| Tool | What it does | Asks first |
| --- | --- | --- |
| `execute` | Runs a command or a script | Yes |

Code runs in a closed box made for that moment, without internet. A command has 60 seconds, or up to 5 minutes if the agent asks for more.

The box has Python with the usual packages for data, charts, documents and images, Node.js, LibreOffice and pandoc. Nothing more can be installed.

## Planning and questions

| Tool | What it does | Asks first |
| --- | --- | --- |
| `write_todos` | Writes the plan you see in the chat | Never |
| `ask_user` | Asks you up to three questions | Never |

## Helpers

| Tool | What it does | Asks first |
| --- | --- | --- |
| `start_async_task` | Gives a task to a helper | Yes |
| `message_agent` | Sends a message to a helper, or from a helper to the agent that gave it the task. A helper that had finished goes on with it | No |
| `check_subagent` | Looks at what a helper has done so far: first a short list of its actions, then the ones it needs, in full. It can also search in them | No |
| `list_async_tasks` | Shows all the helpers and how they are doing | No |
| `cancel_async_task` | Stops a helper | Yes |

## Memory

| Tool | What it does | Asks first |
| --- | --- | --- |
| `remember` | Saves a fact about you | Yes |
| `forget` | Deletes one | Yes |
| `search_past_conversations` | Searches your earlier chats, if **Reference chat history** is on | No |

## Your conversations

| Tool | What it does | Asks first |
| --- | --- | --- |
| `start_conversation` | Starts a new conversation under this one. It works on its own, and its answer comes back here when it finishes | Yes |
| `list_conversations` | Finds your conversations by words, by agent, by date, or by what is working, waiting for you or unread. It sees titles and dates, never what was said | No |
| `rename_conversations` | Gives conversations new titles | Yes |
| `pin_conversations` | Pins or unpins conversations | Yes |
| `archive_conversations` | Archives conversations, or brings them back | Yes |
| `look_back` | Finds what was said earlier in the same conversation, after it was compacted. It cannot see any other conversation | No |

An agent can never delete a conversation. Scheduled tasks and workflows do not have these tools, except `look_back`, which every agent and helper has.

## The app itself

| Tool | What it does | Asks first |
| --- | --- | --- |
| `user_guide` | Reads a page of this guide, to tell you how something is done | No |
| `user_setup` | Looks at what you have set up: connectors, schedules, workflows, agents and providers. Never your keys | No |

Helpers, scheduled tasks and workflows do not have `user_setup`.

## Your phone

| Tool | What it does | Asks first |
| --- | --- | --- |
| `notify_user` | Sends a short notification to your phone while the agent works | Never |

An agent uses it when you ask to be told of something ("tell me if the price drops"), or for something really important. It can send three for each answer, and the message shows on a locked screen. You need the [mobile app](/docs/mobile), and you can switch these messages off in [Settings](/docs/guide/settings#notifications). It works in scheduled tasks too. Helpers and workflows do not have it.

## Automations

With these an agent makes a [schedule](/docs/guide/schedules#ask-for-one-in-a-chat) for you, when one agent can do the whole task.

| Tool | What it does | Asks first |
| --- | --- | --- |
| `list_schedules` | Looks at your schedules, and at the workflows that start at set times | No |
| `create_schedule` | Makes a schedule | Yes, in every mode |
| `update_schedule` | Changes one, pauses it, or lets it run again | Yes, in every mode |
| `delete_schedule` | Deletes schedules. Their conversations stay | Yes, in every mode |

Helpers, scheduled tasks and workflows do not have these tools.

With the next ones an agent builds a [workflow](/docs/guide/workflows#build-it-with-the-agent) for you, when you ask for something that should run by itself.

| Tool | What it does | Asks first |
| --- | --- | --- |
| `build_workflow` | Starts building a workflow, or goes on with the one of this chat | Never |
| `workflow_node_schema` | Reads how the steps it needs are set up | Never |
| `workflow_options` | Looks at the tools, agents and models that a step can use | Never |
| `workflow_read` | Lists your workflows, or reads one | Never |
| `workflow_open` | Starts changing a workflow you saved, on a copy | Never |
| `draft_patch` | Adds and changes steps | Never |
| `workflow_test_step` | Runs one step, to see that it works | Yes, in every mode, if the step sends or changes something |
| `workflow_finish` | Saves the workflow and turns it on | Yes, in every mode |

The workflow is saved and runs only after you allow `workflow_finish`. Helpers, scheduled tasks, workflows and private chats do not have these tools.

## Finding the right tool

With many connectors an agent does not carry every tool in every message: it looks for the one it needs. This keeps answers cheaper, and you can connect as much as you like.

| Tool | What it does | Asks first |
| --- | --- | --- |
| `discover_tools` | Looks at what a connector offers | No |
| `load_tools` | Gets the tools it needs ready | No |

The tool it then uses asks you as always.

## Results and documents

| Tool | What it does | Asks first |
| --- | --- | --- |
| `render_chart` | Draws a chart in the answer | Never |
| `present_artifact` | Shows you a finished file | Never |
| `start_page` | Begins a [live page](/docs/guide/live-pages) and puts its card in the answer | Never |
| `present_page` | Checks the page and shows it to you | Never |
| `list_comments`, `add_comment`, `reply_to_comment` | Read and write comments in the canvas | Never |
| `review_suggestions` | Accepts or rejects your suggestions, when you ask for it | Never |
| `create_skill` | Saves a new skill | Yes |

## What is not built in

There is no web search in a normal chat until you add one. Add a [connector](/docs/guide/connectors) that searches it, such as Exa or Tavily. To send, post or change things in other services, add their connector.
