---
title: Skills
description: Teach your agents a method - add a skill from the catalogue, write your own, or let an agent write it.
section: guide
group: plugins
order: 3
icon: graduation-cap
---

A skill is a folder with instructions for one kind of task. The agent sees its name and description. When a task matches, it opens the instructions, and then the other files if it needs them.

## When to use a skill

- You explain the same method again and again.
- The task has steps, rules or a template that must always be the same.
- Several of your agents need it.

If something is true for every answer of one agent, put it in that agent's instructions instead.

## The built-in ones

Five skills are always on, for every agent. Four are for Word documents, Excel spreadsheets, PowerPoint presentations and PDF files: they are how agents make and edit such files. The fifth, **Workflows**, is how an agent designs, builds and tests a [workflow](/docs/guide/workflows) for you.

## Add one from the catalogue

1. Open **Plugins**, then **Skills**.
2. Choose a skill. You can read all its files before you add it.
3. Choose **Add skill**.
4. Switch it on for an agent, in the agent's **Skills** or on the skill's own page.

The catalogue holds skills from known publishers, with their licence and their source. Each one is fixed at the version you see: if the publisher changes it, yours does not change by itself.

## Write your own

1. In **Plugins** choose **Add**, then **New skill**.
2. Give a **Name** in lowercase words with hyphens, such as `release-notes`.
3. Write the **Description**. The agent reads this to decide when to use the skill.
4. Write the instructions in **SKILL.md**.
5. Add other files if you need them: a template, a list of terms, a script.
6. Choose **Create skill**, and switch it on for your agents.

:::tip[The description decides everything]
If it is vague, the skill is never opened, or opened at the wrong time. Say what it does **and** when to use it: "Writes release notes from a list of changes. Use it when the user asks for release notes or a changelog."
:::

### Write good instructions

- Start with the steps, in order.
- Show one good example of the result.
- Move long material to separate files, and say when to read each one.
- Say what to do when something is missing.

### Scripts

A skill can contain scripts, for example in Python. They run in the same [closed box](/docs/guide/approvals#running-code) as the agent's other code, without internet, and they ask first in every mode except Autopilot.

### Limits

A skill can have 30 files, 20 MB each and 50 MB in all, in folders up to 4 deep. Allowed are text and code files, images, PDF and .xlsx.

## Let an agent write it

After you worked something out in a chat, type **/create-skill** and a name. The agent turns what you did into a skill, shows it to you, and asks before it saves it.

This often gives the best skills, because the method has already worked once.

## Remove a skill

**Remove** on the skill's page takes it off every agent. A skill of your own is deleted with its files. One from the catalogue can be added again.

[Write a skill](/docs/examples/write-a-skill) shows the whole way with an example.
