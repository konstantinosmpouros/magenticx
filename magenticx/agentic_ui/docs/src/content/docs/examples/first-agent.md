---
title: Your first agent
description: Build an agent that turns rough notes into a clear email, test it, and improve it.
section: examples
group: tutorials
order: 2
icon: bot
---

You will build an agent that turns rough notes into an email. It takes about ten minutes. You need one [provider turned on](/docs/guide/providers).

## 1. Create it

1. Open **Agents**, and choose **New agent**.
2. Start on the empty canvas.
3. Name: `Email writer`.
4. Description: `Turns rough notes into a clear email`.
5. Choose a **Model**. A small, fast one is enough for this.

## 2. Write the instructions

Paste this into **Instructions**:

```md
You turn rough notes into an email that is ready to send.

## How you work
- Write in the language of the notes.
- Keep every fact, name, date and number exactly as given.
- Never add a fact that is not in the notes.
- If you do not know who the email is for, ask.

## The email
- A subject line of at most eight words.
- One short greeting, two or three short paragraphs, one closing line.
- If the reader must do something, put it in a sentence of its own, with the date.

Give only the email. No comments before or after it.
```

Every line is there for a reason. The rule about facts stops it from inventing. The last line keeps it from explaining itself.

## 3. Try it

Choose **Try it** and send:

```text
tell maria the meeting moved from tue to thu 15:00, same room,
she needs to send the budget file before wed noon
```

Check the answer. Are all the facts there? Is the request in a sentence of its own?

Now try a hard one:

```text
say sorry about the delay, new date soon
```

It should ask who it is for, and it should not invent a date. If it does, make that rule clearer.

## 4. Create and use it

Choose **Create**. Then start a **New chat**, and pick **Email writer** with the agent picker.

## 5. Improve it

After a few days you will notice something. Maybe it is too formal. Open the agent, choose **Edit agent**, add a line, and choose **Commit**:

```md
- Sound like a friendly colleague. No "Dear", no "I hope this finds you well".
```

If the change was not good, open **History** and restore the version before it.

## What next

- Give it your style guide as a [reference file](/docs/guide/build-an-agent#reference-files).
- Build [an agent with helpers](/docs/examples/research-agent).
