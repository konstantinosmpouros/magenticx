---
title: Workflows
description: Draw a chain of steps that always runs in the same order - models, agents, tools, conditions and approvals.
section: guide
group: automations
order: 2
icon: workflow
---

A workflow is a drawing that runs. You put steps on a canvas and connect them. Each step does one thing and gives its result to the next.

## Workflow or agent?

An agent decides for itself what to do next. A workflow does what you drew, every time.

| Use a workflow when | Use an agent when |
| --- | --- |
| The steps are always the same | The path depends on what it finds |
| You need a check at a fixed point | You want to talk about the result |
| Most of the work is moving data | Most of the work is thinking |

You can use both: an **Agent** step puts an agent inside a workflow.

## Start one

Open **Automations**, then **Workflows**, and choose **New workflow**. You have three ways.

- **Blank workflow**: an empty canvas.
- **Build it with the agent**: say what should happen. It builds the workflow and asks you once.
- A template.

| Template | What it does |
| --- | --- |
| **Daily news digest** | Searches the topics you follow and writes one short brief |
| **Approve before posting** | A model writes a post, and nothing is sent until you approve it |
| **Weekly report from a sheet** | Calculates the numbers of a sheet, then writes the report |
| **Triage support tickets** | Sorts new tickets, and opens an issue for urgent ones after you approve |
| **Watch a page for changes** | Reads a page every hour and reports only when it changed |

A template is a starting point. What only you know, such as which tool to use, is marked as something to fix.

### Build it with the agent

Ask your agent for it in any chat, in your own words. Or choose **Build it with the agent**, or type **/workflow**. Say when it starts, what it does and where the result goes:

```text
Every weekday at 8, read https://example.com/status.
If it says that something is down, write me two lines about it.
```

A card shows the steps as they are added, and which one is being tested. If you did not say what it should do or where the result goes, it asks you. While it builds, it can test single steps, to see that they bring back what it expects. If a test would send or change something, it asks you first and shows you everything it will send.

At the end it asks you once, in every approval mode. The card says when the workflow runs, its steps, and what it sends or changes and to whom. After that, its **Tool** steps run without asking.

- **Allow** saves the workflow and turns it on. There is nothing more to publish.
- **Deny** saves nothing. Say what you want different, and it asks you again.

Sometimes something is missing that only you can add, such as a key or signing in to a connector. The card says what. The workflow is then saved but does not run yet: open it, add what is missing, and choose **Publish**.

To change the workflow, say so in the same chat: "make it 9 instead". For more than one workflow, ask for them together, up to three in one answer.

You can also ask it to change a workflow you already have. What runs today stays as it is until you allow the change. If you changed that workflow yourself and did not publish it, the card says that your changes go live too.

An agent cannot build workflows in a private chat.

## The canvas

Every workflow has exactly one trigger, the step that starts it. Then:

- **Add step** (N) opens the list of steps. Choose one, or drag it onto the canvas or onto a connection.
- Connect two steps by dragging from the edge of one to the other.
- Open a step to set it up. Its editor has its setup, when it runs, a test, and its input and output.
- **Tidy up** puts everything in order. **Add note** (Shift+S) leaves a note for whoever reads it next.

Right-click for more: duplicate, copy, rename, turn off. [Shortcuts](/docs/reference/shortcuts#in-the-workflow-builder) lists the keys.

## The steps

| Group | Steps |
| --- | --- |
| **Start** | **Manual trigger**, **Schedule**, **After a workflow** |
| **AI** | **LLM**, **Agent** |
| **Tools** | **Tool** |
| **Flow** | **Condition**, **Router**, **Loop**, **Wait**, **Wait for all**, **Approval** |
| **Data** | **HTTP request**, **Set variables** |
| **For developers** | **Code** |
| **Finish** | **End** |

[Workflow steps](/docs/reference/workflow-steps) explains each one: what it needs, what it gives, and its limits.

:::tip[LLM or Agent?]
An **LLM** step is one question to a model, with one answer. It is quick, and it can answer in fields that later steps can read. An **Agent** step works with tools and skills until it is done, and gives a text. Take LLM when you can.
:::

## Save and publish

Your changes are saved by themselves, as a draft. The draft does not run by itself.

1. If something is wrong, a mark at the top shows how many things to fix. Choose it to go to each one.
2. **Test run** runs the draft once, so that you can see what happens.
3. **Publish** makes the draft the live version.

Only the live version runs with **Run**, on its schedule, or after another workflow. If you change it later, the old version goes on until you publish again.

## Settings of a workflow

In the menu (**⋯**), **Workflow settings** has:

- **General**: its name and a description.
- **Inputs**: what it asks for when it starts, for example a topic.
- **Variables**: values that steps write, and that can be kept for the next run.
- **Notifications**: this choice is saved with the workflow, but notifications are not sent yet. A run that needs you shows in the sidebar.

## Where to go next

- [How data moves between steps](/docs/guide/workflow-data)
- [Test, publish and run](/docs/guide/workflow-runs)
- [A workflow with an approval](/docs/examples/workflow-with-approval): a complete example
