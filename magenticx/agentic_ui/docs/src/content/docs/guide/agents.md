---
title: Agents
description: What an agent is made of, how to choose one, and what you can change on its page.
section: guide
group: agents
order: 1
icon: bot
---

An agent is an assistant with its own instructions, model, tools, skills and memory. The **Agents** page shows two kinds:

- **Platform** agents are made by magenticX and are the same for everybody. You can change which model they use for you, their tools, skills and approvals.
- **Custom** agents are yours. Only you can use them, and you can change everything in them.

**Omni** is the platform's general agent. It has helpers for research and writing, and it is a good first choice for almost anything.

## Find an agent

On the **Agents** page you can search, and filter by **All**, **Mine** or **Platform**. Each card shows what the agent is made of: its tools, skills and sub-agents. In a chat, use the agent picker.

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

What you choose here is for you only. It takes effect with your next message.

[Tools and skills of an agent](/docs/guide/agent-tools) explains the middle tabs, and [Memory](/docs/guide/memory) and [Versions](/docs/guide/agent-versions) the last two.

## Change the model

On **Overview**, under **Model**, choose any model from the providers you have turned on. An agent with helpers has one line for each of them, and one for the model that summarizes long conversations. **Back to default** returns to the model it came with, and **All back to default** does it for all.

If a line says that the agent **needs** a provider, that provider is off or its key was rejected. Turn it on, or choose another model. Until then the agent cannot answer.

## Build your own

An agent of your own takes a few minutes. Start empty, from one of twelve templates, or from a file.

- [Build an agent](/docs/guide/build-an-agent): the builder, step by step, and how to write good instructions.
- [Sub-agents](/docs/guide/sub-agents): give it a team.
- [Your first agent](/docs/examples/first-agent): a complete example.

## Helpers

An agent can have a team of **sub-agents**, each with its own instructions. It hands them parts of the work, and they bring back results. In a chat, the **Agent map** shows which helpers worked and what each one was asked. See [Sub-agents](/docs/guide/sub-agents).

## Copy, share and delete

The menu of an agent of yours (**⋯**) has:

- **Duplicate**, to start a new one from it.
- **Export**, to save it as a .zip that can be imported again, by you or by someone else.
- **Delete**. Its instructions, skills, helpers and files are removed. The conversations you had with it stay.
