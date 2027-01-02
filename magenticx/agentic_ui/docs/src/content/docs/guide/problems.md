---
title: Problems and answers
description: What a message means, why something does not work, and what to do about it.
section: guide
group: account
order: 5
icon: life-buoy
---

Find what you see, and try the answer. If nothing helps, tell us: open your profile menu, then **Help → Report a bug**.

## Signing in

### My account is not authorized

Your account has no access to magenticX. Ask your administrator to add you. If you have more than one account with the provider, check that you chose the right one.

### I was signed out

You are signed out after 20 days, or after 12 days without use. Someone may also have chosen **Log out of all devices**. Sign in again: your conversations are there.

### "That doesn't match your account"

You were asked to confirm who you are, and signed in with another account. Use the same account you are signed in with.

## Agents do not answer

### No model provider is on

Agents need a model. Open **Settings**, **Providers**, and [connect one](/docs/guide/providers#connect-a-provider).

### The provider rejected your key

The key was deleted, expired, or has no credit left. Look at the provider's website, and then choose **Replace key**.

### The provider is off

The agent uses a model from a provider that you turned off. Turn it on, or [change the agent's model](/docs/guide/agents#change-the-model).

### Too many answers at once

Five answers can be written for you at the same time. Wait for one to finish, or stop one.

### It has stopped, and nothing happens

- Look for an approval or a question. It may be waiting for you.
- Open **Agent map**. A helper may still be working, or need an answer.
- Reload the page. The work goes on in the meantime, and nothing is lost.

## The answer is not good

| What you see | Try this |
| --- | --- |
| It makes things up | Give it a way to look it up: web search, a file, a connector |
| It forgets what you said | The chat is [very long](/docs/guide/long-conversations). Say it again, or start a new one. |
| It ignores its instructions | Make them shorter, and put the important rule first |
| It answers in the wrong tone | Look at **Personality** and **Custom instructions** in Settings |
| It stops in the middle | Ask it to go on, or to answer in parts |
| It uses the wrong tool | Switch off the tools it does not need |

## A tool does not work

### The agent says that it has no such tool

The connector may be off, or its tools switched off for this agent. Look at its page in **Plugins**, and then at the agent's **Tools**.

### The tools of a connector stopped

Look at **Your connectors** in **Plugins**: what needs you is first. The service may have changed its tools, or need a new sign-in. See [Plugins](/docs/guide/plugins#what-needs-you).

### I cannot add a connector

- The address must begin with https:// and be reachable from the internet. A server on your computer or in your home network cannot be used.
- Leave the key out of the address. There is a field for it.
- "You already have" means that the same one is in your list, maybe under another name.

### Code cannot reach the internet

This is on purpose. Code runs in a closed box. Ask the agent to get the page with a tool first, and then to run code on it.

## Files

### My file is not accepted

A message can have 5 files, 25 MB in total. Make the file smaller, or send the files in more messages.

### There is no preview

Older Office formats, and very large files, may have none. Download the file. If it is a .doc or .xls, save it as .docx or .xlsx and attach it again.

### I cannot find a file

Look in **Artifacts**, and clear the filters. Files of private chats are not listed. Files of deleted conversations are gone.

## Research and automations

### Research is dimmed

It needs web search. Add a web search connector, or use an agent with a model from OpenAI or Anthropic. See [Research](/docs/guide/research#before-you-start).

### My schedule did not run

- Is it paused? A schedule with **One ongoing chat** pauses when that chat is deleted.
- Is the agent's provider on?
- Look at the time zone, and at **Next** in the list.
- Choose **Run now** in its menu to try it at once. A run that fails says why under **Runs**, in the [**Schedule** tab](/docs/guide/schedules#see-the-runs).

### My scheduled run stopped

A run may work for 10 minutes. If it needs your approval, it waits up to 12 hours, or until the next run. Choose another [approval mode](/docs/guide/schedules#approvals-while-you-are-away) for it, or give it less to do.

### I cannot publish my workflow

The mark at the top says how many things to fix. Choose it, and it takes you to each one. Often a placeholder reads a step that does not come before it, or a required input has no default.

### My workflow changed, but runs as before

You changed the draft. Choose **Publish**.

## Voice

### The microphone does not work

Allow it for this site in your browser, and close other programs that use it. Then start voice mode again.

### Voice mode closed

It closes after 3 minutes of silence, and after 30 minutes in all. Start it again. The conversation continues.

### Voice is not available

It needs OpenAI turned on, whichever model your agent uses.

## Something I deleted

Deleted conversations, files, agents and memories cannot be brought back. If you only archived a conversation, it is in **Settings**, **Data controls**. If you asked to delete your account, you can still [cancel it](/docs/legal/delete-account) for a few days.
