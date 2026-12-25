---
title: Agents
description: Choose who answers you, and build agents of your own with instructions, tools and helpers.
section: guide
group: agents
order: 1
icon: bot
---

An agent is an assistant with its own instructions, model, tools, skills and memory. The **Agents** page shows two kinds:

- **Platform** agents are made by magenticX and are the same for everybody. You can change which model they use for you, their tools and their approvals.
- **Custom** agents are yours. Only you can use them, and you can change everything in them.

## An agent's page

Open an agent to see what it is made of. **Chat with it** starts a conversation, and **Schedule it** makes it run by itself.

| Tab | What you do there |
| --- | --- |
| **Overview** | See its model, tools, skills and helpers. Choose another model for it, for you only. |
| **Tools** | Switch on the tools it may use. |
| **Skills** | Switch on the skills it may open. |
| **Approvals** | Choose which tools ask you first. |
| **Memory** | Read what it remembers about you, and delete what you do not want kept. |
| **History** | See the earlier versions of an agent of yours, compare them, and restore one. |

Every agent has some tools that are always on: working with files, planning, memory and calling its helpers.

## Build your own

1. On the **Agents** page, choose **New agent**.
2. Start on an empty canvas or from a template. You can also import an agent that was saved as a file.
3. Give it a name and a short description. The description tells you, later, what it is for.
4. Choose its model, from the providers you have turned on.
5. Write its **Instructions**: what the job is, how to answer, and what to check first.
6. Switch on the **Tools** and **Skills** it needs, and choose in **Approvals** which tools ask you first.
7. Use **Try it** to talk to the draft beside the canvas. Nothing is saved while you test. If the agent uses memory, the test uses its real memory.
8. Choose **Create**. It appears in the agent picker of your chats.

Later, choose **Edit agent** to change it, and **Commit** to save the change. It applies from your next conversation with it. Every version is kept in **History**.

If you leave without saving, the draft stays in this browser, and the builder offers to bring it back.

:::tip[Good instructions]
Say what a good answer looks like, what the agent should never do, and when it should ask you instead of guessing. Give one example.
:::

## Helpers

An agent can have a team. Each helper, or **sub-agent**, has its own instructions, and may have its own model and fewer tools. A helper can have helpers too, up to three levels below the main agent.

Add one with **Add a sub-agent** on the canvas. Its description matters: the agent above it reads the description to decide when to hand work over. A helper can only use tools that the agent above it has.

In a chat, the **Agent map** shows which helpers worked and what each one was asked.

## Reference files

In **Files** you can give an agent texts to look things up in, such as a style guide or a price list. Up to 20 files, in .md, .txt, .yaml or .yml, 256 KB each and 1 MB in all.

## Take an agent with you

Any agent of yours can be saved as a .zip with **Export**, or from the **YAML view** in the builder. The file can be imported again, in your account or in someone else's. It holds the instructions, helpers and settings. It never holds keys, conversations or memories.

## Delete an agent

Choose **Delete** in its menu. Its instructions, skills, helpers and files are removed. The conversations you had with it stay.
