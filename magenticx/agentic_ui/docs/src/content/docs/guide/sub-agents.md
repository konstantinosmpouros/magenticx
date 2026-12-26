---
title: Sub-agents
description: Give an agent a team of helpers, each with its own instructions, and learn when it is worth it.
section: guide
group: agents
order: 3
icon: network
---

A **sub-agent** is a helper that belongs to another agent. The agent above it hands it a task, the helper does it on its own, and brings back the result.

## When a team helps

- **Different jobs.** One writes, another checks. A checker that did not write the text finds more mistakes.
- **Work side by side.** Three helpers can read three topics at the same time.
- **Long material.** A helper reads fifty pages and returns ten lines, so the main conversation stays short.

One agent is often enough. Each helper is slower and uses more tokens than doing a small thing directly. Add one when you see a real need.

## Add a helper

1. Open the agent in the builder.
2. On the drawing, choose **Add a sub-agent** under the agent it will work for.
3. Give it a name in lowercase words with hyphens, such as `fact-checker`.
4. Write **When to use it**. The agent above reads this to decide when to hand over work.
5. Write its instructions.
6. If you want, give it another model, or fewer tools.
7. Choose **Commit**.

A helper can have helpers too, up to three levels below the main agent.

## What a helper gets

| | A helper has |
| --- | --- |
| **Instructions** | Its own. It does not read those of the agent above. |
| **The conversation** | Not directly. It reads the task that the agent wrote for it. |
| **Model** | The one of the agent above, or one you choose. |
| **Tools** | All the tools of the agent above, or some of them. Never more. |
| **Approvals** | The mode of your conversation counts for helpers too. |

:::tip[A good "When to use it"]
Say what goes in and what comes out: "Checks one claim against a second, independent source, and says if it holds." Avoid "Helps with research": the agent cannot tell when to use it.
:::

## How they work

Helpers run in the background. The main agent starts them, and may tell you what it started before they are done. You can keep writing. When a helper finishes, the agent reads its result and goes on.

**Agent map** in the chat shows them all, with the state of each one. There you can read what a helper was asked, see its steps, and stop it. See [Follow the work](/docs/guide/follow-the-work#helpers-and-the-agent-map).

Even an agent without a team can start a general helper for a part of its work.

## Limits

- Three levels of helpers below the main agent.
- One task can start up to 8 tasks below it, and up to 16 can run for you at the same time.
- A helper stops after 30 minutes.
- Names are unique among the helpers of the same agent, up to 48 characters.
- **When to use it** can be up to 1,000 characters.
