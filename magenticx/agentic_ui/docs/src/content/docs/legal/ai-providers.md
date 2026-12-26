---
title: AI providers
description: Which company answers, what it receives, when a second one is involved, and how to stay in control.
section: legal
group: data
order: 2
icon: cpu
updated: December 2026
---

magenticX has no AI models of its own. This page explains which companies receive something when an agent answers. It adds detail to [AI processing](/docs/legal/privacy#ai-processing) in the privacy policy. If the two ever differ, the privacy policy counts.

## You choose the provider

You connect OpenAI, Anthropic, Google, xAI, or a model server of your own, with your own key. Nothing is sent to a provider that you did not connect. If one stops working, magenticX does not move your messages to another by itself.

What a provider does with what it receives is set by its own terms, under your agreement with it. Read there how long it keeps your data, and if it uses it for training. We do not use your conversations to train AI models.

## What a provider receives

With each message, the model reads everything it needs to answer:

- your message, and the conversation so far or a summary of it
- the files you attached, or the parts of them that the agent opens
- your custom instructions, and what the agent remembers about you
- the results of the tools it used, for example a web page or an issue from a connected service

It does not receive your keys, or your sign-ins for other services.

You can see how much of each kind is sent, in [Context window](/docs/guide/long-conversations#see-how-full-it-is).

## When more than one provider is involved

| When | Who receives what |
| --- | --- |
| An agent has helpers on other models | The provider of each helper receives the task of that helper |
| You switch to an agent on another provider | Its provider receives the conversation so far |
| Your conversation gets a title, or a new chat its suggestions | The provider of the agent's model |
| A search model is on | Its provider receives your messages, except private chats |
| You dictate, use voice mode, or have an answer read aloud | OpenAI. See [Voice and audio](/docs/legal/voice-and-audio). |
| A workflow has model or agent steps | The provider of each step's model |

## Stay in control

- To see which models an agent uses, open its page and look at **Model**. Helpers have a line of their own.
- To stop using a provider, turn it off or remove it in **Settings**, **Providers**. This works at once for new answers.
- To stop the search model, turn off its provider. Turning off **Reference chat history** in **Settings**, **Personalization**, stops agents from searching your earlier chats.
- To delete what a provider already has, use its own website. We cannot delete it for you.

:::caution
Do not put passwords, payment details or government identity numbers in your conversations. For information that belongs to your employer, first check which providers you may use.
:::

## Answers can be wrong

Models make mistakes, and can sound sure while they do. You are responsible for how you use an answer. The [terms of service](/docs/legal/terms#ai-generated-content) say more.
