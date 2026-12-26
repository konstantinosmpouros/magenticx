---
title: Test, publish and run
description: Try a workflow safely, read what each step did, decide what happens when one fails, and go back to a version.
section: guide
group: automations
order: 4
icon: circle-play
---

## Test it

**Test run** runs the draft as it is now. It is a real run: a step that sends an email sends it. Keep an **Approval** before such steps while you build, or turn them off.

Three ways to test less than everything:

| Way | What it does |
| --- | --- |
| **Execute step** | Runs one step, with the last results of the steps before it |
| **Run from here** | Runs from a step to the end, and uses the results of an earlier run for the rest |
| **Pin output** | Fixes the result of a step. Test runs use it and do not run the step. Live runs never do. |

Pin a slow or expensive step while you work on the ones after it.

**Turn this step off** makes runs pass through it, as if it were not there.

## Run it

- **Run** starts the live version, and asks for the inputs if there are any.
- A **Schedule** trigger starts it at its times. You can pause and resume it.
- **After a workflow** starts it when another one succeeds, fails, or either.

One workflow can have one live run and one test run at a time. All your workflows together can have five.

## Read a run

The run page shows the drawing with each step in its state, and a panel with two tabs.

- **Result**: what the workflow gave at the end, or the step where it failed and why.
- **Steps**: every step in order. Open one to see its input, its output, what it saved, and the tools it used.

| State | Meaning |
| --- | --- |
| **Queued**, **Running** | It will start, or is working |
| **Waiting for approval** | It needs your answer |
| **Succeeded**, **Failed**, **Cancelled** | How it ended |
| **Pinned** | A test used the fixed result |
| **Skipped** | The run did not pass through it |

**Cancel run** stops it. What it already did is not undone. The last 200 live runs and 200 test runs are kept.

## Answer an approval

When a run reaches an **Approval** step, it waits. You see the question and the data. Choose **Approve** or **Reject**, and add a comment if you like. The two choices lead to different paths.

An **Agent** step can also ask, for its tools, by the approval mode you set in it. If nobody answers for 24 hours, the run fails.

## When a step fails

Sites are slow and services are busy, so decide in advance. In a step, open **When it runs**.

| Setting | What it does |
| --- | --- |
| **Retry if it fails** | Tries again, up to 5 times, with a wait between |
| **Timeout** | How long one try may take |
| **If it still fails** | See below |

| If it still fails | Then |
| --- | --- |
| **Stop the run** | The run fails here. This is the normal choice. |
| **Carry on** | Later steps get an empty result |
| **Error path** | The run follows another path that you draw, which can read the error |

:::note
An HTTP request that gets the answer "404 not found" did not fail: it got an answer. Check it with a **Condition** on the status code.
:::

## Versions

Every time you publish, a version is kept. In the menu, **Version history** shows what changed in each. **Restore this version** puts it in your draft, and you publish it when you are ready.

## Delete

**Delete workflow** deletes it with all its runs. A run in progress is cancelled first.

## Limits

| What | Limit |
| --- | --- |
| Steps in a workflow | 50 |
| Length of a run | 1 hour, not counting the time it waits for you |
| Repeat of a schedule | At least 5 minutes |
| An approval | 24 hours |

More are in [Limits](/docs/reference/limits#workflows).
