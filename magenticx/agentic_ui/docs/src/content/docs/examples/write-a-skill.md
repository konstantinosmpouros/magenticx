---
title: Write a skill
description: Teach your agents to write release notes your way, and check that they use the skill at the right time.
section: examples
group: tutorials
order: 7
icon: graduation-cap
---

You will write a skill for release notes. Any agent that has it will write them in the same way.

## 1. Think of the method

Before you write, answer three questions:

- **When** is it needed? When someone asks for release notes or a changelog.
- **What** are the steps?
- **How** does a good result look?

## 2. Create it

1. In **Plugins** choose **Add**, then **New skill**.
2. Name: `release-notes`.
3. Description:

   ```text
   Writes release notes from a list of changes, commits or tickets.
   Use it when the user asks for release notes, a changelog,
   or "what is new" for customers.
   ```

4. In **SKILL.md**:

   ```md
   # Release notes

   The readers are customers. They want to know what changes for them.

   ## Steps
   1. Sort the changes: New, Better, Fixed.
   2. Leave out what a customer does not notice, such as internal clean-up.
   3. Write one line for each. Start with what the reader can do now.
   4. Put the most useful one first.
   5. If you do not understand a change, ask. Do not guess.

   ## Form
   Follow the example in references/example.md.
   Not more than ten lines in all.
   ```

5. Add a file `references/example.md`:

   ```md
   ## Version 2.4

   **New**
   - Send an invoice again from the customer's page.

   **Better**
   - Search now finds customers by phone number too.

   **Fixed**
   - The total was wrong when an invoice had two discounts.
   ```

6. Choose **Create skill**.

The example is worth more than three pages of rules. It is in a file of its own, so the agent opens it only when it needs it.

## 3. Switch it on

On the skill's page, or in the agent's **Skills**, switch it on for the agent.

## 4. Test it

Start a new chat, and do not mention the skill:

```text
Write what is new for our customers:
- PROJ-12 add phone to customer search index
- PROJ-15 refactor payment module
- PROJ-19 resend invoice button
- PROJ-20 fix rounding with 2 discounts
```

In the steps you should see the agent read the skill. The answer should leave out PROJ-15, because no customer notices it.

| If | Then |
| --- | --- |
| It does not open the skill | Put into the description the words you used in your message |
| It opens it for other things | Say in the description when **not** to use it |
| It does not follow the form | Make the example clearer, and the rules shorter |

## Another way

Work it out in a chat first, and correct the agent until the result is right. Then type:

```text
/create-skill release-notes
```

The agent writes the skill from the conversation, and asks before it saves it.
