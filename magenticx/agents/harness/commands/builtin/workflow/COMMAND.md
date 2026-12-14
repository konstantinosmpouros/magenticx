---
name: workflow
description: Build a workflow from a description
kind: agent
agent: workflow-builder-v1
argument-hint: "[what the workflow should do]"
---
Build a workflow draft that does what the user describes below. If the input is empty, the request is what the user asked for earlier in this conversation: read it from there. Ask only what you cannot reasonably assume, then build, check and finish the draft. The draft never runs until the user saves and publishes it.
