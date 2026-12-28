---
title: A research agent
description: Build an agent with web search and a fact checker that finds sources and writes a short brief.
section: examples
group: tutorials
order: 3
icon: telescope
---

You will build an agent that looks something up on the web, has each claim checked by a helper, and writes one page.

:::note[Do you need this?]
For a single report, use [Research](/docs/guide/research): it is ready made. Build your own when you want the same kind of brief again and again, with your own rules.
:::

## 1. Give it web search

1. Open **Plugins** and search for `Exa`.
2. Open it, look at its tools, and add it. Exa works without a key, up to a limit.

Any other web search connector works in the same way.

## 2. Create the agent

In **Agents**, choose **New agent**.

- Name: `Brief writer`
- Description: `One-page briefs with checked sources`
- **Tools**: the search tools of your connector are already on. Switch off what it does not need.

Instructions:

```md
You write one-page briefs that a busy reader can trust.

## How you work
1. Split the question into two to four smaller ones.
2. Search for each. Prefer the original source over an article about it.
3. Write down the five claims that matter most.
4. Give each of these claims to the fact-checker.
5. Drop or mark any claim that did not hold.

## The brief
- First, the answer in two sentences.
- Then the claims, each with its source.
- Then "What we do not know", in one or two lines.
- At most 400 words.
```

## 3. Add the fact checker

On the drawing, choose **Add a sub-agent**.

- Name: `fact-checker`
- **When to use it**: `Checks one claim against a second, independent source, and says if it holds.`

Instructions:

```md
You receive one claim and the source it came from.

Find a second source that does not copy the first.
Answer with one word: holds, unclear or wrong.
Then one sentence that says why, and the address of the second source.
```

It gets the tools of the main agent, so it can search too.

## 4. Test it

Choose **Try it** and ask something you know the answer to:

```text
Which countries use the euro, and which joined last?
```

Open **Agent map**. You should see one fact-checker for each claim, side by side. Open one to read what it was asked and what it found.

By default it asks before each search and before it starts a helper. For this agent you can choose **Ask for selected tools**, because searching changes nothing. See [Approvals](/docs/guide/approvals#the-four-modes).

## 5. If something is off

| What you see | What to change |
| --- | --- |
| It does not use the fact-checker | Say it more clearly in step 4 of its instructions |
| It takes too long | Ask for three claims, not five |
| The sources are poor | Name the kinds of sites you trust |
| It is expensive | Give the fact-checker a smaller model |

## What next

Choose **Create**. Then let it [run every morning](/docs/examples/daily-schedule).
