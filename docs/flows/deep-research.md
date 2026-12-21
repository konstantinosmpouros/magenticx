# Deep Research

Deep Research turns one question into a cited report, in the same conversation. It has two modes, which differ only in their budget: **Research** (`/research`) and **Deep research** (`/deep-research`). The user picks one from the composer's "+" menu or types its command; the bridge routes that one turn to the hidden platform agent `deep-research-v1` with the command on the run, so the mode is set by the entry point, never by the model. The agent asks a few drill-down questions when something is unclear, then proposes a plan the user starts, then searches the web with **the user's own web search servers** (an MCP server flagged `web_search`), reads the best sources and writes a Markdown report into the conversation's canvas. The work shows as one live **research card** in the answer, which turns into the report's tile when it is done. It is the second *agent command* after `/workflow` (plan 50 §3.8) and reuses that pattern: a COMMAND.md of `kind: agent`, a budgeted session, card events in `raw_events`, and a follow-up rule that keeps replies to the report on the same agent. Design: plan 06.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>composer modes, research card"] -->|"send {command: research | deep-research}"| BR["dialogue_bridge<br/>route_turn, limits, pause watchdog"]
    BR -->|"/stream, /resume<br/>command_target"| AG["agents<br/>deep-research-v1"]
    AG -->|"web search / page read"| MCP["mcp_gateway egress proxy<br/>→ the user's search server"]
    AG -->|"report .md"| FS[("agent_runtime<br/>conversation files")]
    BR -->|"capture at finalize"| DB[("chat_db<br/>canvas document, raw_events")]
```

---

## The run — full sequence

```mermaid
sequenceDiagram
    participant U as User
    participant UI as Chat UI
    participant BR as bridge
    participant DR as deep-research-v1
    U->>UI: "+" → Research or Deep research, types question
    UI->>BR: send {command: {name: "research" | "deep-research"}}
    BR->>BR: check_invocation (web search server? 409), 5 runs/hour per command (429)
    BR->>DR: /stream (agent_command, locale)
    opt something is unclear
        DR->>UI: RESEARCH_PROGRESS stage=waiting, waitingFor=answers
        DR-->>UI: HITL_INTERRUPT ask_user: 1-3 topic questions
        U->>BR: answers (/resume)
    end
    DR->>UI: RESEARCH_PROGRESS planning → waiting (plan on the card)
    DR-->>UI: HITL_INTERRUPT ask_user: "Start this research plan?"
    U->>BR: Start (or Narrow it / Change direction + text)
    loop until written or budget reached
        DR->>DR: web search / read (user's MCP tools), research_note
        DR->>UI: RESEARCH_PROGRESS (log, plan status, counters) + SOURCES
    end
    DR->>DR: write_file /conversation/output/<name>.md, research_finish
    DR->>UI: RESEARCH_REPORT (tile), RESEARCH_PROGRESS stage=done
    BR->>BR: finalize: capture the report as a canvas version
    U->>UI: Open report → canvas
```

---

## Phase 1 — Starting a research

The two commands live in `magenticx/agents/harness/commands/builtin/research/COMMAND.md` and `…/deep-research/COMMAND.md` (each `kind: agent`, `agent: deep-research-v1`, `requires: [web_search]`, `runs-per-hour: 5`, `pause-minutes: 30`). The catalog marks them unavailable (`unavailableCode: "web_search"`) when the user has no runnable MCP server flagged web search; a forced start is a 409 `research_no_web_search` / `deep-research_no_web_search`, which the UI turns into a link to Plugins. Every start takes one of the user's 5 runs an hour of that command (`agentcmd:research:…` / `agentcmd:deep-research:…` in Redis; 429 with `Retry-After`); a follow-up is counted under the command that started its answers (`chain_command_name`). The turn runs on the hidden agent; the conversation keeps its own agent.

| Key fact | Value / detail |
| --- | --- |
| Entry points | "+" → **Research** (Search icon) or **Deep research** (Telescope icon) toggle (chip, `useResearchMode`), `/research [question]`, `/deep-research [question]`, or a reply to a research answer (follow-up rule: in the mode that answer ran in, which its card events name) |
| One mode at a time | Research, Deep research and Workflow are exclusive (`useComposerCommandModes`) |
| Limits come from the command | `runsPerHour`, `pauseSeconds` in the catalog row — no slug is hardcoded in the bridge |
| Run context | `agent_command` (the turn's command, or on a follow-up the one that started its answers — the mode), `locale` (the plan confirm's language), `command_target.result_id` (the report a follow-up revises) |

---

## Phase 2 — Clarifying questions if needed, then a light plan confirm

Like OpenAI's deep research, the agent asks before it spends anything. Both pauses are ordinary `ask_user` interrupts (no new HITL type), raised by **session card tools**, so the plan confirm is machine-readable and never the model's. Neither asks about depth or the report's shape: the mode sets the budget, and the report follows what the user asked.

| Stage | Tool | What the user sees | Who decides |
| --- | --- | --- | --- |
| `clarifying` → `waiting` (answers) — optional | `research_clarify(questions ≤ 3)` | the model's 1-3 drill-down questions about the topic (scope, angle, what they know, time range), one panel — only when something is unclear; a clear question goes straight to the plan | the answers go to the model; nothing in them changes the budget |
| `planning` → `waiting` (plan) | `research_plan(title, questions ≤ 6, scope)` | the plan on the card, and "Start this research plan?" Start · Narrow it · Change direction (+ own words) | Start or Skip starts it — this approves the run's searches; Narrow / Change / free text sends the note back and the model re-plans (≤ 2 revisions, then the last plan starts with the note) |

Guards (session, not prompt): a search or page read is refused until the plan is started (a follow-up revising a report keeps the plan confirm before any new search); a first reply that would end without asking anything — no questions, no plan — becomes `research_clarify` with the session's localized opening questions (`must_ask_first`). A run nobody watches (`interactive: false`) gets no `research_clarify` and its plan starts as proposed.

---

## Phase 3 — Gathering, within a budget

The agent's only outside tools are the user's web search tools (the MCP tools of servers flagged `web_search`, bound with no approval gate). `SourcesMiddleware` marks each result's pages with `[src:ID]` and emits `SOURCES`; `ResearchLedgerMiddleware` (outside it) adds them to the run's source ledger and writes the card's log line. The budget is `BuildBudgetMiddleware` over the `ResearchSession`, set once from the run's mode (`agent_command` → `presets.mode_of_command`) when the session is made:

| Mode (command) | Sources | Searches + reads | Working time | Output tokens |
| --- | --- | --- | --- | --- |
| Research (`/research`) | 25 | 60 | 8 min | 60 k |
| Deep research (`/deep-research`) | 50 | 120 | 15 min | 120 k |

**How much of the budget a run uses** is the model's judgement of what the user asked, in any wording or language: the prompt tells it to follow the user — brief or fast means fewer searches, an early stop and a short report — and no code reads the user's text to decide it. The budget is a ceiling, not a target: the model may finish under it, and nothing in a message, an answer or a tool call can raise it (no tool takes a budget, a depth or a mode; pinned by `test_no_message_content_changes_the_session_limits`).

Each clamped to `RESEARCH_MAX_*` ([configuration](../architecture/configuration.md#deep-research-researchsettings)). Only the gathering calls count as tool calls; every call of the run is still capped at twice that plus 20. The pauses do not count as time. When a budget is reached the card shows "… budget reached · writing the report" (`exhaustedBy`), searches are refused with "write the report now", and only `read_file` / `write_file` / `edit_file` / `research_note` / `research_finish` still run; the hard stop comes 8 calls or ×1.25 the time later and keeps the draft as a `stopped` report.

| Key fact | Value / detail |
| --- | --- |
| Ask rounds | 5 at most (clarify 1, optional + plan 1 + 2 revisions + 1 refused spare); `BudgetedBuild.pausing_tools` = `research_clarify`, `research_plan` |
| Sources | distinct source ids (one per normalised URL) the `SOURCES` stamps named |
| Card throttle | log-only `RESEARCH_PROGRESS` at most every 2 s; stage, plan and waiting changes always go |

---

## Phase 4 — The report

The agent writes Markdown with deepagents' file tools, which permission rules confine to `/conversation/output/` (read also `/large_tool_results/`, where a long page is offloaded; everything else denied). `SourcesMiddleware` turns every `[src:ID]` in the text into a markdown link to the page (unknown ids dropped). `research_finish(path, title, gist, open_questions)` checks the file exists, appends an `## Open questions` section when it has none, lists the cited ledger sources in order of their first link in the text (`citedIds`, which numbers them on the Sources tab) and emits `RESEARCH_REPORT`.

The report has one standard structure, in the system prompt: a title and a short **Summary** (with its confidence), `## Findings` with one `###` per plan question, `## Open questions` and `## Sources`. The agent follows what the user actually asks for — a table, a particular structure, only the key points — judged from the conversation like any instruction (no code inspects the wording); Open questions and Sources stay whatever the shape. There is no fixed set of formats and no format question.

The bridge captures the report like a presented file: `RESEARCH_PROGRESS` / `RESEARCH_REPORT` `documentPath` (a `.md` under `/conversation/output/`, checked by `is_report_document_path`) registers it on the run (`REPORT_CARD_EVENTS`), so `_finish_run` stores it as a canvas document version — also when the user stops the run mid-way (the draft is kept). A follow-up reply names the same path (`RESULT_EVENTS` → `command_target.result_id`), so edits land as new versions of the same document.

---

## Phase 5 — The research card (UI)

One `research` block per answer, folded from the card events in `features/inference/timeline.ts` (`foldResearchProgress`, `foldResearchReport`, and `BRIDGE_RUN_EXPIRED`, which marks the block expired). Counters, limits, stage and progress take the latest value; the plan is replaced only when an event carries one; log lines accumulate (the last 200 are kept). Replaying a stored answer gives the same block. Every payload goes through its Zod schema in `agui.ts`; a malformed event is dropped.

The block renders `ResearchCard` (`block-registry.tsx`). In an answer that has one, `TimelineSequence` drops the search and read tool steps (thoughts and the ask-user record stay) and skips a presented file whose path is the report, so the report shows once.

The card is one compact row while the research works (design A): its mode's icon (Search for Research, Telescope for Deep research), the title on one line, and under it the single live step with a shimmer — the newest log line ("Reading eur-lex.europa.eu…"), or what it waits for — with Details on the right, a small Stop icon while it runs, and a thin progress bar along the bottom edge. The line cross-fades when it changes; the bar scales with `scaleX`. The plan, the log, the meters and the sources are never on the card: they are the details sheet's.

| Phase (`researchCardPhase`) | Card |
| --- | --- |
| running | the row: title, live step (shimmer), Stop icon, Details, progress bar |
| waiting | the row: "Waiting for your answers" / "Waiting for you to start the plan", no Stop; the questions themselves are the ask-user takeover (1-3, headed with the mode's name) |
| tile (a `RESEARCH_REPORT` arrived) | the row morphs (shared `layoutId`) into a document tile (design 1): a small page thumbnail, the title, "Research report · 18 sources" (or "Deep research report", by the mode), "· Partial" in warning text when a budget ended it (named in its accessible text, its tooltip and the sheet), Open (opens the report in the canvas) and a Details icon |
| stopped | the same row: "Stopped · draft kept" with Open draft when the report file existed, else "Stopped before writing a report" |
| expired | the same row, after `BRIDGE_RUN_EXPIRED`: "Plan expired — send again" |
| failed | the same row, "Failed before writing a report"; no Retry button: sending again is the retry |
| answered | the same row, "Answered in chat, no report": it replied in chat without a report, never a failure |

The details panel (`ResearchDetails`) docks beside the chat when there is room: it takes the chat's side slot in `CanvasDock` (the canvas's slot, `SideDockContext` in `shared/lib/sideDock.ts`) at the chat's level — no scrim, no focus trap, the chat narrowed and still scrollable — and renders into it through a portal, so it reads its live block where the card is. Esc or its close button closes it; opening the canvas (Open on the tile) replaces it, and opening it closes the canvas. Where the chat cannot share its room — a phone, or an area under the canvas's `dockMinArea` — it is the overlay sheet instead (bottom sheet on a phone, with scrim and focus trap). Opening and closing keep the reader's place (`useChatSideDock`): what was clicked stays put as the column narrows, and on close the line at the top of the view (`readingAnchor`) stays put as it widens; a chat following a live run stays pinned. The panel slides in with `translateX`; the chat's width changes at once, like the canvas's. It has Overview (stage, mode, sources — "18 sources · 11 cited" once reported — the budget that ended it, then the report's gist and open questions) · Plan (with the user's note) · Activity (the answer's search and read steps as the chat's own tool rows, then the full research log; a line that names one of the answer's sites wears its logo in place of the dot) · Sources (the answer's own Sources list, `SourcesList` — the same rows, logos, titles, snippets and new-tab links as an answer's Sources panel — with one addition on each cited row after the host, in its muted metadata: "· [n]" in success colour — its place in the report's citation order, from `RESEARCH_REPORT.citedIds`. Cited sources are the list's top part, by number; the rest are its "More" part, in the order found.) · Budget (each meter — sources read, searches, time, output tokens — against the limits of the run's mode, Research or Deep research; the model never sets them). Every site logo is the app's `SiteIcon` (our own favicon endpoint; the site's initial while it loads or when it has none). Motion uses transform and opacity only, ≤ 400 ms, and stops under reduced motion.

When the user has no web search server, the "+" menu's Research and Deep research rows stay clickable and lead to Plugins (`onOpenPlugins`).

---

## Sharp edges

- **Pause expiry.** A research waiting on the user longer than its `pause-minutes` (30) is cancelled by the bridge's run manager, which first appends `BRIDGE_RUN_EXPIRED {reason: "pause_timeout", seconds}` ([inference-streaming § Failure modes](inference-streaming.md#failure-modes)). In process: a bridge restart ends the run anyway.
- **Sessions are in-process.** The run's `ResearchSession` (counters, plan, ledger) is kept in the agents process by run id, shared by the run's legs. An agents restart mid-run fails the run like any chat turn; the report keeps its last captured version.
- **Untrusted pages.** Search results are data: the prompt says so, the agent has no side-effecting tools, and writes only under `/conversation/output/`. The report is the user's to review.
- **Stopped by the user** sends no `RESEARCH_REPORT`; the UI reads "stopped" from the run's status, and the draft (if written) is captured.
- **Eval set.** `tests/agents/evals/deep_research/` (plan 06 P4): 20 questions over the two modes, run in process on a real model and the owner's web search server, graded on valid citations (every link a page the run read), the Open questions section, the format's headings, coverage, asking first and the budget. Gated (`RUN_DEEP_RESEARCH_EVAL=1`) and never in CI: it spends real model calls and searches. `--dry-run` (scripted model, canned pages) is free and proves the harness; how to run it is in its `README.md`.

---

## File map

| Concern | File |
| --- | --- |
| The two commands | [`agents/harness/commands/builtin/research/COMMAND.md`](../../magenticx/agents/harness/commands/builtin/research/COMMAND.md), [`deep-research/COMMAND.md`](../../magenticx/agents/harness/commands/builtin/deep-research/COMMAND.md) |
| The agent, slot, prompt (with the report structure) | [`agents/deep_agents/deep_research/`](../../magenticx/agents/deep_agents/deep_research/) |
| Session, card tools, presets, labels | [`agents/harness/tools/deep_research/`](../../magenticx/agents/harness/tools/deep_research/) |
| Ledger middleware | [`agents/harness/middlewares/research.py`](../../magenticx/agents/harness/middlewares/research.py) |
| Budget (pausing tools, hooks) | [`agents/harness/middlewares/build_budget.py`](../../magenticx/agents/harness/middlewares/build_budget.py) |
| Card events | [`agents/harness/agui/events.py`](../../magenticx/agents/harness/agui/events.py), [`cards.py`](../../magenticx/agents/harness/agui/cards.py) |
| Platform ceilings | [`agents/core/settings.py`](../../magenticx/agents/core/settings.py) `ResearchSettings` |
| Limits, follow-up target, pause limit | [`dialogue_bridge/engine/agents/command_agents.py`](../../magenticx/dialogue_bridge/engine/agents/command_agents.py) |
| Report capture | [`dialogue_bridge/engine/inference/runs/runtime.py`](../../magenticx/dialogue_bridge/engine/inference/runs/runtime.py) |
| Pause watchdog | [`dialogue_bridge/engine/inference/runs/manager.py`](../../magenticx/dialogue_bridge/engine/inference/runs/manager.py) |
| Composer modes | [`agentic_ui/src/features/chat/hooks/useResearchMode.ts`](../../magenticx/agentic_ui/src/features/chat/hooks/useResearchMode.ts), mode specs and cards per mode in [`features/chat/lib/researchRuns.ts`](../../magenticx/agentic_ui/src/features/chat/lib/researchRuns.ts) |
| Event schemas, the fold | [`agentic_ui/src/features/inference/agui.ts`](../../magenticx/agentic_ui/src/features/inference/agui.ts), [`timeline.ts`](../../magenticx/agentic_ui/src/features/inference/timeline.ts) (block type in `shared/lib/types/timeline.ts`) |
| Row, report tile, details sheet | [`agentic_ui/src/features/chat/components/message_parts/ResearchCard.tsx`](../../magenticx/agentic_ui/src/features/chat/components/message_parts/ResearchCard.tsx), `ResearchReportTile.tsx`, `ResearchDetails.tsx`, `ResearchParts.tsx` (the sheet's meters and plan rows); view rules in [`features/chat/lib/researchView.ts`](../../magenticx/agentic_ui/src/features/chat/lib/researchView.ts); plan rows [`shared/ui/ai-elements/task.tsx`](../../magenticx/agentic_ui/src/shared/ui/ai-elements/task.tsx) |
| Eval set | [`tests/agents/evals/deep_research/`](../../tests/agents/evals/deep_research/README.md) (offline parts tested by `tests/agents/test_deep_research_eval_grader.py`) |
| Tests | `tests/agents/test_deep_research.py`, `tests/dialogue_bridge/inference/test_research_runs.py`, `tests/dialogue_bridge/agents/test_command_agents.py` |
| UI tests | `tests/agentic_ui/deep-research-card.test.tsx`, `composer-plus-menu.test.tsx`, `ask-user.test.tsx` |
