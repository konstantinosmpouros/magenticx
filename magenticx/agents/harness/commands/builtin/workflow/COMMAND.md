---
name: workflow
description: Build a workflow from a description
kind: agent
agent: workflow-builder-v1
argument-hint: "[what the workflow should do]"
runs-per-hour: 10
---
Build a workflow draft that does what the user describes below. If the input is empty, the request is what the user asked for earlier in this conversation: read it from there. If you already built a draft in this conversation, change that draft (draft_get shows it) unless the user asks for a new workflow. Ask only what you cannot reasonably assume, then build, check and finish the draft. The draft never runs until the user saves and publishes it.
