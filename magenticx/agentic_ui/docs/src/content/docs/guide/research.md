---
title: Research
description: Have a question looked into on the web, step by step, and get a report with its sources.
section: guide
group: conversations
order: 7
icon: telescope
---

Research is more than one search. An agent plans the question, reads many pages, compares them, and writes a report where each claim points to its source.

## Before you start

Research needs a way to search the web. One of these is enough:

- a web search connector from **Plugins**, such as Exa or Tavily. See [Connectors](/docs/guide/connectors).
- a model from OpenAI or Anthropic, which have a search of their own.

If neither is there, **Research** is dimmed in the **+** menu, and tells you what is missing.

## Research or Deep research?

| | Research | Deep research |
| --- | --- | --- |
| Sources, at most | 25 | 50 |
| Searches and pages read, at most | 60 | 120 |
| Time, at most | 8 minutes | 15 minutes |
| Good for | One clear question | A question with several sides, or a decision |

Deep research also uses more tokens. You can start up to five of each kind an hour.

## Start one

1. Choose **Research** or **Deep research** in the **+** menu, or type **/research** or **/deep-research**.
2. Write your question and send it.
3. It may ask up to three questions, for example which years or which countries matter.
4. It shows a plan. Choose **Start**, **Narrow it**, or **Change direction** and say how. You can change the plan twice.
5. Leave it to work. You can close the page.

While it works, its card shows the question it is at, the sites it reads, and how far it is. In Deep research the card is a book with every question of the plan: the telescope's light falls on the one it studies, and each star on the cover is a source. **Details** has the whole plan and everything it did, and **Stop** ends it. When the report is ready, choose the card to open it.

The research waits up to 30 minutes for your answer to a question or the plan. Then it closes, and you can send your question again.

:::tip[Ask well]
Say what the report is for. "Which electric vans can a bakery in Athens lease in 2027, and what do they cost a month?" gives a better report than "electric vans".
:::

## Read the report

The report opens in the [canvas](/docs/guide/canvas), beside the chat. It has a summary, the findings, the questions that stay open, and the sources.

The details of the research show how it was done: the plan, the steps, and the pages it read.

A **partial report** means that it reached one of its limits before it finished. What it found is still there. Narrow the question, or use Deep research.

If you stop a research, the draft written so far is kept.

## Ask for changes

Keep writing in the same chat to change the report: "add a table of prices", "leave out Germany". The agent revises the same document, and each change is a new version, so you can compare or go back.

To talk about something else, leave the research mode with the **x** beside its name in the message box.

You can also edit the report yourself in the canvas, and download it as Word, PDF or Markdown.

## How far to trust it

- Pages can be wrong, old, or written to sell something. Open the sources of the claims you will use.
- Pages behind a sign-in or a payment are usually not read.
- "Open questions" in the report are part of the answer. They say what it could not confirm.
