---
title: Workflow steps
description: Every step you can put in a workflow - what you fill in, what it gives to later steps, and its limits.
section: reference
group: lookup
order: 5
icon: list-checks
---

How steps read each other's results is explained in [Data in a workflow](/docs/guide/workflow-data). In the tables, **gives** is what later steps can read.

## Start

A workflow has exactly one of these.

### Manual trigger

Starts when you press **Run**. It asks for the inputs of the workflow. **Gives** the inputs.

### Schedule

Starts at its times: **Once**, **Every…**, or **Cron**. The shortest repeat is 5 minutes.

**If a run was missed** decides what happens after an interruption: **Run once**, however many were missed, or **Skip it**. **Enabled** turns it on and off. A cron rule is read in the time zone you choose.

### After a workflow

Starts when another workflow of yours **Succeeds**, **Fails**, or **Either**. Only live runs count, not tests. It can read what the other one gave at its end. A chain can be 10 workflows long, and cannot come back to itself.

**Webhook** is shown in the list, but cannot be used yet.

## AI

### LLM

One question to a model.

| You fill in | |
| --- | --- |
| **Model** | One from the providers you turned on |
| System instructions | How it should behave, up to 8,000 characters |
| Prompt | What you ask, up to 20,000 characters |
| Data from earlier steps | See [Data for models and agents](/docs/guide/workflow-data#data-for-models-and-agents) |
| **Memory** | **Remember earlier turns** or **Start fresh every time**. It matters in a loop. |
| Reply | Text, or JSON with the fields you name |

**Gives** `text`, or `data` when the reply is JSON, and the `model`. A reply can have up to 16,000 tokens; 2,000 is the normal limit. It has 60 seconds, 120 at most.

### Agent

An agent of yours, or of the platform, with its own model, tools and skills.

You choose the agent, write the prompt, and set its **Approvals**. The normal mode is **Ask before changes**. When it asks, the run waits. In a workflow it cannot ask you questions, and it cannot start helpers in the background. So write everything it needs in the prompt.

**Gives** `text`. It has 5 minutes, 15 at most.

## Tools

### Tool

One tool of a connector you added, or the search in your past conversations. You fill in what the tool asks for. Each tool is marked **Reads**, **Changes** or **Can delete**.

A Tool step runs without asking, also when it sends an email or deletes something: you decided that when you published the workflow. To be asked each time, put an **Approval** before it. An **Agent** step asks as its approval mode says.

Google can ask a question of its own before a sensitive action, such as sending an email. Nobody can answer it in a Tool step, so the step fails and says so.

**Gives** `result`. It has 60 seconds, 5 minutes at most.

## Flow

### Condition

Checks rules, and goes to **true** or **false**. All rules must hold, or any of them. Up to 20 rules.

The rules are: equals, does not equal, >, ≥, <, ≤, contains, exists, is empty.

### Router

Like a condition, with up to 16 named cases. The first case that fits is taken. If none does, it goes to `default`.

### Loop

Repeats the steps that you put after **continue**, and then goes on to **done**. You set the most passes, up to 20 (normally 5), and maybe rules that must hold to go on. **Gives** `iteration`, the number of the pass.

### Wait

Waits from 1 second to 10 minutes.

### Wait for all

Brings parallel paths together. **Gives** the last result of each path.

### Approval

Stops and asks you. You write the question, and choose which data to show with it. It goes to **approved** or **rejected**. **Gives** `decision` and `comment`. After 24 hours without an answer the run fails.

## Data

### HTTP request

Calls an address on the internet with GET or POST. You can add headers, query parameters and, for POST, a JSON body.

For a key, use a secret header: its value is saved, and is never shown again.

**Gives** `status`, `ok`, `url`, `contentType` and `body`. It has 15 seconds, 30 at most, and reads up to 1 MB.

### Set variables

Writes up to 32 variables. **Gives** them to every later step, as `{{state.name}}`.

## For developers

### Code

A Python 3.12 script, without internet.

- It reads its data from `/conversation/input/input.json`.
- It gives its result by printing JSON, or by writing `result.json`.
- Placeholders do not work inside the script. Put them in the inputs of the step, up to 64 KB in all.

```python
import json

with open("/conversation/input/input.json") as f:
    data = json.load(f)

prices = data["prices"]
print(json.dumps({"average": sum(prices) / len(prices)}))
```

**Gives** `result`, `stdout`, `stderr`, `exitCode` and `durationMs`. It has 30 seconds, 2 minutes at most.

## Finish

### End

Ends the run and decides what its result is. Name up to 32 outputs. Without any, the result is all the variables. **Keep for the next run** saves variables for the next live run.

A workflow can have more than one End, for example one on each side of a condition.

## What each step can do when it fails

| Steps | Retry | Time limit | Can be turned off |
| --- | --- | --- | --- |
| LLM, Tool, Code, HTTP request | Yes | Yes | Yes |
| Agent | No | Yes | Yes |
| Set variables, Wait | No | No | Yes |
| Triggers, Loop, Wait for all, Approval, End | No | No | No |

[When a step fails](/docs/guide/workflow-runs#when-a-step-fails) explains the choices.
