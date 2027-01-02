# Workflow builder eval

Measures how well an ordinary agent (Omni, asked with `/workflow`) turns a request into a draft. 41 requests in `cases/*.yaml`, about 5 per category: simple schedules, fetch → LLM → tool, routers, loops, approvals, agent steps, MCP tools, and under-specified requests that must ask.

**Cost.** Runs only on the owner's go-ahead: about 40 builds (plus 40 judge calls with `--judge`) on the owner's provider key. Never in CI.

## What it measures

Each case is one `/workflow` turn. It drives the real agent and its real tools, in process, against a real Postgres store. `ask_user` questions get the case's scripted answers. MCP tools come from a fixed fake catalogue (`fixtures/owner.yaml`): they are listed, never called. The eval's user approves the finished workflow and declines every step test, so nothing is sent and testing itself is not measured.

| Metric | Target (plan 50 §3.8.7) |
| --- | --- |
| Strict-valid drafts (the real `validate_strict`) | ≥ 90 % |
| Required-param completeness on valid drafts (every required config field and tool argument filled) | 100 % |
| Asked when required (`must_ask` cases) | ≥ 90 % |
| Asked needlessly (neither `must_ask` nor `may_ask`) | ≤ 10 % |
| p95 build time | ≤ 2 min |
| Median tool calls, expected kinds/shape, question coverage, LLM judge 1-5 | reported, no target |
| Approval steps the case did not ask for, whether a pattern file of the `workflows` skill was read, tokens (input, cached, output) as the model reports them | reported, no target |

Output goes in `--out`, by default `results/<UTC time>/` (git-ignored):
- `results.json`: the summary, the grade of each case, and its transcript (tool names and counts, questions and answers, final draft, card outcome, times).
- `summary.md`: the tables.

## Environment

| Variable | Needed | Value |
| --- | --- | --- |
| `WORKFLOW_EVAL_DATABASE_URL` | always | Postgres DSN allowed to `CREATE DATABASE`. A throwaway database is created and then dropped (`--keep-db` keeps it, `--use-dsn-database` uses the DSN's own database). |
| `WORKFLOW_EVAL_MODEL` | real run | The agent's model, e.g. `anthropic:claude-sonnet-4-6` (or `--model`). |
| `WORKFLOW_EVAL_PROVIDER_CREDENTIALS` | real run | The `X-Provider-Credentials` JSON, e.g. `{"anthropic": "<key>"}`. Held as a secret, never printed or written. |
| `WORKFLOW_EVAL_PROVIDER_OPTIONS` / `_ENDPOINTS` | optional | The `X-Provider-Options` / `X-Provider-Endpoints` JSON. |
| `WORKFLOW_EVAL_JUDGE=1`, `WORKFLOW_EVAL_JUDGE_MODEL` | optional | Turns on the LLM judge (same as `--judge`), and picks its model (default: the agent's). |
| `RUN_WORKFLOW_BUILDER_EVAL=1` | pytest only | Un-skips `test_workflow_builder_eval_gated.py`. |

A throwaway Postgres for the run: `docker run -d --name mx_wb_eval_pg -p 15511:5432 -e POSTGRES_PASSWORD=pg postgres:16`. Remove it afterwards with `docker rm -f mx_wb_eval_pg`.

## Run

From the repository root, with the agents venv.

PowerShell:

```powershell
$env:WORKFLOW_EVAL_DATABASE_URL = "postgresql://postgres:pg@127.0.0.1:15511/postgres"
$env:WORKFLOW_EVAL_MODEL = "anthropic:claude-sonnet-4-6"
$env:WORKFLOW_EVAL_PROVIDER_CREDENTIALS = '{"anthropic": "<key>"}'
.venv\agents\Scripts\python.exe tests\agents\evals\workflow_builder\run_eval.py --judge; echo $LASTEXITCODE
```

bash:

```bash
export WORKFLOW_EVAL_DATABASE_URL=postgresql://postgres:pg@127.0.0.1:15511/postgres
export WORKFLOW_EVAL_MODEL=anthropic:claude-sonnet-4-6
export WORKFLOW_EVAL_PROVIDER_CREDENTIALS='{"anthropic": "<key>"}'
.venv/agents/bin/python tests/agents/evals/workflow_builder/run_eval.py --judge; echo $?
```

Useful flags:
- `--cases a,b` or `--category router` runs a subset.
- `--concurrency 2` builds two cases at once (build times may then be skewed).
- `--fail-on-targets` exits 1 when a target is missed.
- `--list` lists the cases.
- `--help` shows everything.

As pytest: `RUN_WORKFLOW_BUILDER_EVAL=1 pytest tests/agents/evals -q`. Set the same variables first; `WORKFLOW_EVAL_OUT` keeps the results folder.

**Dry run (free).** `--dry-run` replaces the model with a scripted one (`fake_model.py`), for the cases that have a script. It needs only the database. It proves the harness works from end to end (real tools, `ask_user` pause and resume, store, grader). It says nothing about the agent's quality.

## Files

| File | Role |
| --- | --- |
| `cases/*.yaml`, `cases.py` | The requests and the case schema: request, chat context, scripted answers, `must_ask` / `may_ask`, expected question keywords, required and forbidden kinds, shape. |
| `fixtures/owner.yaml` | The eval owner: agents, extra models, fake MCP tools. |
| `driver.py` | Builds one case in process, as `router/inference.py` does. |
| `grader.py` | Structural grading (pure functions) and the markdown summary. |
| `judge.py` | The optional LLM judge: prompt, parser, call. |
| `run_eval.py` | The command line. |

The cases, the grader and the judge's parser are tested in the normal suite by `tests/agents/test_workflow_builder_eval_grader.py`. Nothing there calls a model or a database.
