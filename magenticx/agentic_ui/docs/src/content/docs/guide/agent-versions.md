---
title: Versions and files of an agent
description: Go back to an earlier version of your agent, export it, and import it somewhere else.
section: guide
group: agents
order: 7
icon: history
---

Every time you create or commit an agent of yours, that state is kept. Nothing is overwritten, and there is no limit to how many versions are kept.

## See what changed

Open the agent, and then **History**. Each version shows when it was saved and what changed, for example the instructions or the model. Choose one to read it, or compare two of them line by line.

## Go back

Choose **Restore this version**. The agent works as it did then, from your next conversation. No version is added or deleted, so you can restore the newer one in the same way.

:::note
A version holds the agent's definition: its name, instructions, model, helpers, skills and files. The tools you switched on, your own choices of what asks first, and its memories are not part of it. They stay as they are now.
:::

## Export

**Export** in the agent's menu saves a .zip with everything that defines it:

| File | What it holds |
| --- | --- |
| `agent.yaml` | The name, model, skills and helpers |
| `AGENT.md` | The main instructions |
| `subagents/` | The instructions of each helper |
| Other files | The reference files you added |

Your keys, tools and memories are never in it. So you can give the file to a colleague, who adds their own.

While you build, the YAML view shows the same definition, kept up to date. It is for reading, and for downloading.

## Import

1. On the **Agents** page choose **New agent**, and then the import.
2. Drop the .zip, or an `agent.yaml` with its .md files, or paste the YAML.
3. It is checked at once. You see the agent and its team, and what must be fixed.
4. Choose **Create**.

Nothing is saved before the last step. The skills it names must already be among yours.

To put a file in the place of an agent you already have, open the agent in the builder and choose **Replace from YAML**. The current one stays in its history.

[Agent file](/docs/reference/agent-file) explains every field, with an example.
