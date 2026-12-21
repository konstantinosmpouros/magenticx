---
name: deep-research
description: Research a question in depth on the web, with more sources and time, and write a cited report
kind: agent
agent: deep-research-v1
argument-hint: "[question]"
requires: [web_search]
runs-per-hour: 5
pause-minutes: 30
counts-on: start
---
Research the question below in depth and write a cited report. If the input is empty, the question is what the user asked earlier in this conversation: read it from there. If you already wrote a report in this conversation and the user is replying to it, work on that report. Ask clarifying questions only if something is unclear, then propose the plan; search only once the user has started it.
