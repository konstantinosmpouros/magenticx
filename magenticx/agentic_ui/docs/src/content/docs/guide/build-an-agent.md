---
title: Build an agent
description: Use the builder to make an agent of your own - name, model, instructions, tools, files, test, create.
section: guide
group: agents
order: 2
icon: hammer
---

The builder shows your agent as a drawing: the main agent, and its helpers below it. Choose one of them to edit it in the panel at the side.

## Start

On the **Agents** page, choose **New agent**. You can:

- start on an empty canvas,
- start from a template, and change it,
- import an agent from a file. See [Versions and files](/docs/guide/agent-versions).

| Template | What it does |
| --- | --- |
| **Deep research team** | Plans, reads, checks facts, and writes a brief with sources |
| **Report studio** | Scopes a report, checks the numbers, picks charts, writes and reviews |
| **Code review board** | Reviews code for correctness, security, speed and design |
| **Product team** | Turns an idea into a product document |
| **Content studio** | Plans, writes and edits articles, newsletters and posts |
| **Support desk** | Sorts a customer's message, finds the cause and writes the reply |
| **Contract review** | Summarizes a contract and rates the risk of its clauses |
| **Experiment lab** | Designs experiments and reads their results |
| **Hiring team** | Defines a role, writes the job post, prepares interviews |
| **Sales outreach** | Researches a company and writes honest messages |
| **Learning tutor** | Finds your level, explains, and practises with you |
| **Trip planner** | Plans a trip day by day, with a budget |

## Fill it in

1. **Name** and **Description**. The description is shown on its card and in the agent picker.
2. **Icon**, to recognize it.
3. **Model**, from the providers you have turned on. Its helpers use the same one, unless you choose another for them.
4. **Instructions**: what the job is and how to do it.
5. **Memory**: if it may remember facts about you between conversations.
6. **Tools** and **Skills** it needs.
7. **Files** it can look things up in.
8. **Approvals**: which tools ask you first.

If something is missing or wrong, the builder lists it. **To fix before saving** must be fixed. **Worth a look** is advice.

## Write good instructions

The instructions matter more than anything else. Write them as you would for a new colleague. Cover these five points:

- **The job.** "You review rental contracts for a small company."
- **How to work.** The order of the steps, and what to check first.
- **What a good answer looks like.** Its length, its parts, its tone. Give one example.
- **What it must not do.** "Never say that a contract is safe to sign."
- **When to ask.** "If the start date is missing, ask before you go on."

```md
You review rental contracts for a small company.

## How you work
1. Read the whole contract before you write anything.
2. Compare each clause with reference/checklist.md.
3. If a date or an amount is missing, ask me.

## Your answer
- Three sentences of summary.
- A table: clause, risk (low, medium, high), why.
- The questions I should ask the landlord.

Never say that a contract is safe to sign. You are not a lawyer.
```

:::tip
Start short. Try it, see what goes wrong, and add one line for each thing. Long instructions written in advance often say things the model would do anyway.
:::

## Reference files

In **Files** you can give an agent texts to look things up in, such as a style guide or a price list. Name them in the instructions by their path, so it knows when to open them.

You can add up to 20 files, in .md, .txt, .yaml or .yml, 256 KB each and 1 MB in all.

## Try it

**Try it** opens a chat with the draft, beside the drawing. It runs the agent as it is now, before you save.

- Nothing is saved, and the test chat is deleted when you leave.
- If you change the draft, choose **New test** to try the new version.
- If you already saved the agent and it uses memory, the test uses its real memory.

Try three things: an easy case, a hard one, and one where the right answer is to refuse or to ask.

## Create it

Choose **Create**. The agent appears in your agent picker at once.

To change it later, choose **Edit agent**, make the change, and choose **Commit**. It applies from your next conversation with it. Every commit is kept as a version.

If you leave without saving, the draft stays in this browser, and the builder offers to bring it back.

## Limits

| What | Limit |
| --- | --- |
| Name | 80 characters |
| Description | 50 characters |
| Instructions, for the agent and for each helper | 64 KB |
| Levels of helpers | 3 |
| Agents and versions | No limit |
