---
title: Data in a workflow
description: How a step reads what earlier steps made - inputs, results, variables and placeholders.
section: guide
group: automations
order: 3
icon: braces
---

Each step gives a result. Later steps can read it. You say where, with a **placeholder**: a name in double braces that is replaced when the workflow runs.

```text
Write a short brief on {{input.topics}} from these results:

{{nodes.search.output.result}}
```

You do not have to remember the names. In a field, choose **Insert a value from the run** and pick from the list.

## What you can read

| Placeholder | What it is |
| --- | --- |
| `{{input.topic}}` | An input of the workflow, given when it starts |
| `{{nodes.sort.output.text}}` | A part of the result of the step `sort` |
| `{{state.last_page}}` | A variable |
| `{{nodes.read.error.message}}` | Why the step `read` failed, on its error path |
| `{{nodes.draft.outputs.0.text}}` | In a loop: the result of the first pass |

The name of a step in a placeholder follows its title. You see it in the step, under **Later steps read it as**.

### How values are put in

- If the placeholder is the whole field, the value keeps its kind. A number stays a number, a list stays a list.
- If it is in the middle of a text, the value becomes text.
- It only reads. You cannot calculate inside the braces. Use a **Code** step for that.
- If the value is not there, the step fails. The two exceptions are the rules **exists** and **is empty**.

## Inputs

Inputs are what the workflow asks for when it starts. Add them in **Workflow settings**, **Inputs**. Each has a name, a type (text, number, yes or no, list, object), and maybe a default.

When a schedule or another workflow starts it, nobody is there to type. So each required input needs a default.

## Data for models and agents

**LLM**, **Agent** and **Code** steps have one more way: **Data from earlier steps**. It sends whole results, without placeholders.

| Choice | What it sends |
| --- | --- |
| **Previous step** | The step that ran just before. This is the normal choice. |
| **Last steps** | The last ones, up to 10 |
| **Pick steps** | The ones you choose |
| **None** | Nothing |

The model is told to treat this as information, and not as instructions. Still, when it comes from a web page or an email, put an **Approval** before any step that sends or deletes.

## An answer in fields

A model normally answers with text. If a later step must decide on it, ask for fields. In an **LLM** step, set the reply to **JSON** and add **Reply fields**:

| Name | Kind | What it holds |
| --- | --- | --- |
| `urgent` | Yes / no | At least one ticket is urgent |
| `summary` | Text | The urgent tickets, in a few lines |

Now a **Condition** can check `{{nodes.sort.output.data.urgent}}`, and an **Approval** can show `{{nodes.sort.output.data.summary}}`.

## Variables

A result belongs to its step. A **variable** belongs to the whole run, and can change.

1. **Set variables** writes it, for example `count`.
2. Any later step reads it, as `{{state.count}}`. Before it is written it is empty.

### Keep a value for the next run

In the **End** step, **Keep for the next run** saves variables. The next run starts with them. **Watch a page for changes** uses this: it keeps the page, and next time compares it with the new one.

They are kept only when a live run finishes. Test runs do not save them.

## Parallel paths

If you connect one step to two or more others, they run side by side. Bring them together with **Wait for all**. Its result has the last result of each path.

```text
Start ──► Read the news ─────┐
     └──► Read the prices ───┴──► Wait for all ──► Write the brief
```

Each path is a simple chain, without conditions, loops or an end in it.

## Sizes

What a step sends to a model can be up to 64 KB. The result of an HTTP request, a tool or a code step can be up to 1 MB. More than 64 KB cannot go to a model or to a **Code** step: ask the source for less, with its own parameters (such as `limit`, `per_page` or a start date), or read only one part of the answer by its path.
