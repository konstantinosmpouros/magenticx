# Deep Research eval

Measures how well `deep-research-v1` (the `/research` command, plan 06) turns a question into a cited report. 20 questions in `cases.yaml`, spread over the three depths (Quick, Standard, Deep) and the four report formats.

**Cost.** Runs only on purpose: 20 researches on the owner's provider key and web search server — the Deep cases alone can each spend up to 120 searches and 15 minutes. Never in CI.

## What it measures

Each case is one `/research` turn. It drives the real agent, its real tools and middlewares, in process. The pauses are answered: the case's depth and format on the session's fixed questions, **Start** on the plan, the case's script (`answers`) on the agent's own questions. The conversation's files and the source ledger stay in memory; no database.

| Metric | Target |
| --- | --- |
| Report written (`done` or `partial`, with a file) | ≥ 95 % |
| Citations valid: every link is a page the run read, no raw `[src:…]` left, ≥ 1 (Quick) or ≥ 3 citations | 100 % of reports |
| `## Open questions` section | 100 % of reports |
| The format's headings present | ≥ 90 % of reports |
| Coverage of the case's `must_cover` groups (mean) | ≥ 0.8 |
| Asked depth + format first, and a plan confirmed | 100 % |
| The card reports the case's depth and format | 100 % |
| Within the hard stop (calls, sources, time) | 100 % |
| A primary source cited, where `primary_expected` | ≥ 80 % |
| p95 time, median tool calls | reported |

Output goes in `--out`, by default `results/<UTC time>/` (git-ignored): `results.json` (summary, grades and each transcript, with its report and source ledger) and `summary.md` (the tables).

## Environment

| Variable | Needed | Value |
| --- | --- | --- |
| `RESEARCH_EVAL_MODEL` | real run | The agent's model, e.g. `anthropic:claude-sonnet-4-6` (or `--model`). |
| `RESEARCH_EVAL_PROVIDER_CREDENTIALS` | real run | The `X-Provider-Credentials` JSON, e.g. `{"anthropic": "<key>"}`. A secret: never printed or written. |
| `RESEARCH_EVAL_PROVIDER_OPTIONS` / `_ENDPOINTS` | optional | The `X-Provider-Options` / `X-Provider-Endpoints` JSON. |
| `RESEARCH_EVAL_MCP_URL` | real run | Your web search MCP server (streamable HTTP), e.g. Tavily's remote URL. Every tool it lists counts as web search. Connected directly, not through the stack's egress proxy. |
| `RESEARCH_EVAL_MCP_HEADERS` | optional | JSON object of headers for it (its key). A secret. |
| `RUN_DEEP_RESEARCH_EVAL=1` | pytest only | Un-skips `test_deep_research_eval_gated.py`. |

## Run

From the repository root, with the agents venv.

```powershell
$env:RESEARCH_EVAL_MODEL = "anthropic:claude-sonnet-4-6"
$env:RESEARCH_EVAL_PROVIDER_CREDENTIALS = '{"anthropic": "<key>"}'
$env:RESEARCH_EVAL_MCP_URL = "https://<your search server>/mcp"
.venv\agents\Scripts\python.exe tests\agents\evals\deep_research\run_eval.py; echo $LASTEXITCODE
```

Useful flags: `--cases a,b`, `--depth quick` (repeatable), `--concurrency 2`, `--fail-on-targets`, `--list`, `--help`.

As pytest: `RUN_DEEP_RESEARCH_EVAL=1 pytest tests/agents/evals/deep_research -q`.

**Dry run (free).** `--dry-run` replaces the model with a scripted one (`fake_model.py`) and the server with two canned pages per case (`search.py`). It needs nothing. It proves the harness end to end (the real tools, both pauses and their answers, the card events, the report, the grader); it says nothing about the agent's quality. The gated pytest runs it on two cases.

## Files

| File | Role |
| --- | --- |
| `cases.yaml`, `cases.py` | The questions and the case schema: depth, format, scripted answers, `must_cover`, `primary_expected`; the headings each format asks for. |
| `search.py` | The real server's tools (flagged web search) or the dry run's canned `web_search`. |
| `driver.py` | Researches one case in process, as `router/inference.py` does. |
| `grader.py` | Grading (pure functions) and the markdown summary. |
| `fake_model.py` | The dry run's script. |
| `run_eval.py` | The command line. |

The cases and the grader are tested in the normal suite by `tests/agents/test_deep_research_eval_grader.py`. Nothing there calls a model or the network.
