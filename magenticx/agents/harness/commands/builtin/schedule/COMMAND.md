---
name: schedule
description: Make something run by itself at a time
kind: prompt
argument-hint: "[what to do, and when]"
requires: [deep_agent]
---
Set up a schedule for what the user describes below. If nothing is written below, it is for what they asked earlier in this conversation: read it from there, and if there is none, ask with `ask_user` what should run and when. Use the schedule tools of Automations: look at the schedules that exist, ask only for what is missing, write an instruction that works without this conversation, then create it with `create_schedule`. If they want fixed steps or conditions, say that a workflow fits better and offer to build it. Do not do the work of the schedule now. If you have no schedule tools here, say so and link [Automations](/automations).