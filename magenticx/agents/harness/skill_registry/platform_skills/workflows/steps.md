# Choosing steps

Take the first row that fits. `workflow_node_schema` has the exact fields of each kind.

| You need to | Kind | Not this one |
| --- | --- | --- |
| Read a connected service | `tool` | `fetch`: it has no sign-in of the user's |
| Read or call a public address | `fetch` (GET or POST, JSON) | `agent` |
| Write, translate, summarise, sort text | `llm` | `agent`: slower, costs more |
| Pull fields out of a text | `llm` with `"output": "json"` | `code` |
| Calculate, filter, compare lists, work with dates | `code` | `llm`: it guesses |
| Do a task whose way depends on what it finds | `agent` | a long chain of `llm` steps |
| Go one of two ways | `condition` | `llm` |
| Go one of many ways | `router` | several `condition` steps |
| Repeat | `loop` | copies of the same step |
| Do independent reads at once | two connections from one step, then `join` | `loop` |
| Ask the user | `approval` | `agent`: it cannot ask questions in a workflow |
| Remember a value | `set`, and `keep` on `end` for the next run | |

## What each one gives and its limits

| Kind | Its result is at | Limits |
| --- | --- | --- |
| `trigger.manual` | `input.<name>` | asks the user for the inputs |
| `trigger.schedule` | `output.firedAt` (UTC) | every 5 minutes at most; inputs take their defaults |
| `trigger.workflow` | `output.source.output` | inputs take their defaults |
| `fetch` | `output.body`, `output.ok`, `output.status` | 15 s, up to 30; answer up to 1 MiB; public addresses only |
| `tool` | `output.result` | 60 s, up to 300; result up to 1 MiB |
| `llm` | `output.text` or `output.data.<field>` | 60 s, up to 120; prompt up to 20,000 characters when filled in; reply 2,000 tokens unless `max_output_tokens` says more (up to 16,000) |
| `agent` | `output.text` | 300 s, up to 900; prompt up to 20,000 characters; no retry |
| `code` | `output.result.<field>` | 30 s, up to 120; inputs up to 64 KiB; no internet |
| `condition`, `router` | the branch taken | 20 rules; 16 cases |
| `loop` | `output.iteration`, from 1 | 5 passes unless `max_iterations` says more (up to 20) |
| `wait` | | 600 seconds |
| `approval` | `output.decision` (`approve` or `reject`), `output.comment` | message up to 2,000 characters when filled in; 24 hours |

A workflow has at most 50 steps. One live run of a workflow at a time: a time on the clock that comes while one is running or waiting is skipped.

## Details that decide
- **condition / router**: `eq` is exact: `200` is not `"200"`, `Yes` is not `yes`. `gt` and `lt` between a number and a text are simply false. `contains` minds capitals. A path that is not there fails the step, except with `exists` and `empty`. A rule's `path` has no braces; its `value` may be a placeholder.
- **Every branch needs a step**: both sides of a condition, `default` of a router, `rejected` of an approval, `done` of a loop. If nothing should happen there, connect an `end`. There may be several.
- **Branches meet** by leading to the same step. `join` is only for paths that run at the same time.
- **join**: a path between the split and the `join` is a plain chain: no branching step, no loop, no approval, no error path, no end.
- **loop**: the last step of the body connects back to the loop. Do not put a loop in a loop: the inner one does not start counting again.
- **agent**: it does not see the conversation, and nobody answers its questions. Write everything in its prompt. With `approval_mode` `ask_changes` it pauses the run before it changes something.
- **tool**: some tools of a connector always ask the user, such as sending a mail. `workflow_options` names them under `alwaysAsk`. Use an `agent` step that has the connector, and write in its prompt which tool to use and all it needs (address, subject, whole text). The run pauses for the user by itself, so add no `approval` before it, and say in `assumptions` that each run waits for their OK. Without waiting, a tool that only writes a draft is the other way.
- **code**: read `/conversation/input/input.json`, print one JSON value and nothing else. Placeholders work in `inputs`, never in `code`. pandas and numpy are there. Not every deployment has this kind: use only kinds that `build_workflow` listed.
- **fetch with a key**: put it in a header with an empty value and say in `assumptions` that the user enters it in the step. Never in `query` or the address, where it would be stored as plain text.

## When a step fails
`settings_patch` of `update_node` takes:
- `{"retry": {"enabled": true, "max_attempts": 3, "backoff_seconds": 10}}` for `fetch`, `llm`, `code` and reading `tool` steps. Up to 5 tries, up to 60 seconds between them.
- `{"timeout_seconds": 30}` within the limits above.
- `{"on_error": "stop"}`: the run fails here. Right for most steps: a failure the user sees is better than a wrong result.
- `{"on_error": "continue"}`: the run goes on and the step's whole output is null. A later step that reads a field of it, such as `output.body`, then fails. Use it only where the later steps read the whole output or check it with `empty`.
- `{"on_error": "error_path"}`: the run takes the branch `error`, which you must connect. Steps there can read `{{nodes.<id>.error.message}}`.
