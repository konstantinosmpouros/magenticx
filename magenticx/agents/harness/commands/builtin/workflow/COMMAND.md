---
name: workflow
description: Build a workflow from a description
kind: prompt
argument-hint: "[what the workflow should do]"
requires: [deep_agent]
---
Build a workflow that does what the user describes below, with the `build_workflow` tool: call it first, its result says how to go on. Do not do the work of the workflow yourself. If nothing is written below, the request is what the user asked for earlier in this conversation: read it from there, and if there is none, ask with `ask_user` what the workflow should do and where its result should go. If you already built a workflow in this conversation, change that one unless the user wants another. Without the group Automations in `discover_tools` you cannot build one here: say that workflows are built in an ordinary chat with you, not a private one.
