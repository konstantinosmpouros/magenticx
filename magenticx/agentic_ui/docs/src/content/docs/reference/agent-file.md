---
title: Agent file
description: The fields of an agent.yaml, with a complete example you can import.
section: reference
group: lookup
order: 6
icon: file-code
---

An agent can be written as a file and imported. This is useful for keeping agents in your own files, or giving them to others. [Versions and files](/docs/guide/agent-versions#import) shows how to import.

## Example

```yaml
name: Contract helper
description: Reads rental contracts and lists the risks
icon: scale
prompt: |
  You review rental contracts for a small company.
  Read the whole contract first.
  Give the risky clauses to the clause-checker, one at a time.
  Finish with a table: clause, risk, why.
memory: true
subagents:
  - name: clause-checker
    description: Checks one clause of a contract and rates its risk.
    prompt: |
      You receive one clause.
      Say what it means in plain words, and rate its risk: low, medium or high.
hitl:
  write_file: false
```

Without a `model`, the default one is used. You can choose another after the import.

## Fields of the agent

| Field | | What it is |
| --- | --- | --- |
| `name` | Required | The name, up to 80 characters |
| `prompt` | Required | The instructions, written here or as a file: `./AGENT.md` |
| `description` | Optional | One line on what it is for, up to 50 characters |
| `slug` | Optional | Its identifier, made from the name if you leave it out. It cannot change later. |
| `icon` | Optional | The name of an icon from lucide.dev |
| `model` | Optional | `provider:model`, one of those you can choose in the app |
| `memory` | Optional | `true` or `false`. It is on by default. |
| `tools` | Optional | Tools of your MCP servers, each with `server_id` and `tool_name` |
| `skills` | Optional | Names of skills that are already yours |
| `subagents` | Optional | Its helpers |
| `hitl` | Optional | Which tools ask first: the name of the tool, and `true` or `false` |

Do not list the built-in tools under `tools`: they are always there. `execute` always asks, whatever `hitl` says. The list counts in the mode [Ask for selected tools](/docs/guide/approvals#choose-the-tools-that-ask).

## Fields of a helper

| Field | | What it is |
| --- | --- | --- |
| `name` | Required | Lowercase words with hyphens, up to 48 characters |
| `description` | Required | When to use it, up to 1,000 characters |
| `prompt` | Required | Its instructions, written here or as a file |
| `model` | Optional | Its own model. Without it, that of the agent above. |
| `tools` | Optional | Some of the tools of the agent above. Without it, all of them. |
| `subagents` | Optional | Its own helpers, up to three levels in all |

## With separate files

Long instructions are easier to read in files of their own. Put them in a folder and make a .zip of it:

```text
contract-helper/
├── agent.yaml
├── AGENT.md
├── reference/
│   └── checklist.md
└── subagents/
    └── clause-checker.md
```

A helper of a helper is named after both: `subagents/parent--child.md`.

## Limits

| What | Limit |
| --- | --- |
| `agent.yaml` | 256 KB |
| Your own files | 20, up to 256 KB each, 1 MB in all with the instructions |
| Kinds of files | .md, .txt, .yaml, .yml |
| Folders | 3 deep |

## Common errors

| It says | What to do |
| --- | --- |
| The YAML cannot be read | Indent with spaces, not tabs. Put quotes around a value that has a colon in it. |
| The model is not allowed | Use one that you can choose in the app. |
| A helper has a tool that its parent does not | Add the tool to the agent above it too. |
| A helper has no description | Add one. Its agent needs it to know when to use it. |
| The skill is not found | Add the skill in **Plugins** first. |
