---
title: A workflow with an approval
description: Read a page, let a model write a summary, decide if it matters, and approve it before it goes on.
section: examples
group: tutorials
order: 5
icon: workflow
---

You will build a workflow that reads a web page, lets a model judge it, and asks you before it uses the result.

```text
Manual trigger ► HTTP request ► LLM ► Condition ─ true ► Approval ─ approved ► End
                                          │                  └── rejected ► End
                                          └── false ► End
```

You need one [provider turned on](/docs/guide/providers).

## 1. Start

1. Open **Automations**, then **Workflows**, choose **New workflow**, and then **Blank workflow**.
2. Add a **Manual trigger**.
3. In the menu (**⋯**), open **Workflow settings**, then **Inputs**. Add one: name `page_url`, type text, default `https://example.com`.

## 2. Read the page

Add an **HTTP request** after the trigger. Title: `Page`.

- Method: GET
- URL: `{{input.page_url}}`

## 3. Let a model read it

Add an **LLM** step. Title: `Judge`. Choose a model. Prompt:

```text
This is the text of a web page. Say in two sentences what it is about,
and whether a small company that sells online should act on it.

{{nodes.page.output.body}}
```

Set the reply to **JSON** and add two **Reply fields**:

| Name | Kind | Description |
| --- | --- | --- |
| `matters` | Yes / no | The company should act on this |
| `summary` | Text | What the page is about, in two sentences |

Now the next step can read a clear yes or no.

## 4. Decide

Add a **Condition**. Title: `Does it matter`. One rule: the value `nodes.judge.output.data.matters`, **equals**, `true`. You can pick the value from the list.

On **false**, add an **End**.

## 5. Ask

On **true**, add an **Approval**. Title: `Approve`.

- Message: `Use this summary?`
- Data to show: `{{nodes.judge.output.data.summary}}`

On **rejected**, add an **End**.

## 6. Finish

On **approved**, add an **End** with two outputs:

| Name | Value |
| --- | --- |
| `summary` | `{{nodes.judge.output.data.summary}}` |
| `note` | `{{nodes.approve.output.comment}}` |

In place of this End you could first put a **Tool** step that posts the summary somewhere.

## 7. Test

Choose **Test run**. When it reaches the approval, it waits. Write a comment, and choose **Approve**. Then look at **Result**.

If the condition says **false** and you want to see the other path, open **Judge**, change its output to `true` with **Pin output**, and test again. A pinned output counts in tests only.

## 8. Make it live

Choose **Publish**, and then **Run**.

To let it run by itself, put a **Schedule** in the place of the manual trigger. The input has a default, so it needs nobody to fill it in. When a run waits for you, you see it in the sidebar. It waits for 24 hours.

## If it does not work

| What you see | Why |
| --- | --- |
| "Fix this to publish" | A step is not complete. Choose the message to go there. |
| The LLM step fails | The page is longer than the 20,000 characters of a prompt. Take the placeholder out and add the page under **Data from earlier steps**, up to 64 KB. For a longer one, choose another page. |
| A placeholder is marked | The step it names has another title, or does not come before this one. |
