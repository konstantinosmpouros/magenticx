# Deep Research

Deep Research turns one question into a cited report, in the same conversation. The user arms it from the composer's "+" menu (**Deep research**) or types `/research <question>`; the bridge routes that one turn to the hidden platform agent `deep-research-v1`, which first asks a few drill-down questions, then proposes a plan the user starts, then searches the web with **the user's own web search servers** (an MCP server flagged `web_search`), reads the best sources and writes a Markdown report into the conversation's canvas. The work shows as one live **research card** in the answer, which turns into the report's tile when it is done. It is the second *agent command* after `/workflow` (plan 50 §3.8) and reuses that pattern: a COMMAND.md of `kind: agent`, a budgeted session, card events in `raw_events`, and a follow-up rule that keeps replies to the report on the same agent. Design: plan 06.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>composer mode, research card"] -->|"send {command: research}"| BR["dialogue_bridge<br/>route_turn, limits, pause watchdog"]
    BR -->|"/stream, /resume<br/>research_policy, command_target"| AG["agents<br/>deep-research-v1"]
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
    U->>UI: "+" → Deep research, types question
    UI->>BR: send {command: {name: "research"}}
    BR->>BR: check_invocation (web search server? 409), 5 runs/hour (429)
    BR->>DR: /stream (research_policy, locale)
    DR->>UI: RESEARCH_PROGRESS stage=waiting, waitingFor=answers
    DR-->>UI: HITL_INTERRUPT ask_user: drill-down questions + depth + format
    U->>BR: answers (/resume)
    DR->>UI: RESEARCH_PROGRESS planning → waiting (plan on the card)
    DR-->>UI: HITL_INTERRUPT ask_user: "Start this research plan?"
    U->>BR: Start (or Narrow it / Change direction + text)
    loop until written or budget reached
        DR->>DR: web search / read (user's MCP tools), research_note
        DR->>UI: RESEARCH_PROGRESS (log, plan status, counters, tiers) + SOURCES
    end
    DR->>DR: write_file /conversation/output/<name>.md, research_finish
    DR->>UI: RESEARCH_REPORT (tile), RESEARCH_PROGRESS stage=done
    BR->>BR: finalize: capture the report as a canvas version
    U->>UI: Open report → canvas
```

---

## Phase 1 — Starting a research

The command lives in `magenticx/agents/harness/commands/builtin/research/COMMAND.md` (`kind: agent`, `agent: deep-research-v1`, `requires: [web_search]`, `runs-per-hour: 5`, `pause-minutes: 30`). The catalog marks it unavailable (`unavailableCode: "web_search"`) when the user has no runnable MCP server flagged web search; a forced start is a 409 `research_no_web_search`, which the UI turns into a link to Plugins. Every start (and every follow-up, counted under the agent's command) takes one of the user's 5 runs an hour (`agentcmd:research:…` in Redis; 429 with `Retry-After`). The turn runs on the hidden agent; the conversation keeps its own agent.

| Key fact | Value / detail |
| --- | --- |
| Entry points | "+" → **Deep research** toggle (chip, `useDeepResearch`), `/research [question]`, or a reply to a research answer (follow-up rule) |
| One mode at a time | Deep research and Workflow are exclusive (`useComposerCommandModes`) |
| Limits come from the command | `runsPerHour`, `pauseSeconds` in the catalog row — no slug is hardcoded in the bridge |
| Run context | `locale` (the fixed questions' language), `research_policy` (Settings → Research), `command_target.result_id` (the report a follow-up revises) |

---

## Phase 2 — Clarifying questions, then a light plan confirm

Like OpenAI's deep research, the agent asks before it spends anything. Both pauses are ordinary `ask_user` interrupts (no new HITL type), raised by **session card tools**, so the fixed parts are machine-readable and never the model's.

| Stage | Tool | What the user sees | Who decides |
| --- | --- | --- | --- |
| `clarifying` → `waiting` (answers) | `research_clarify(questions ≤ 3)` | the model's drill-down questions plus two the session appends: **How deep?** (Quick · Standard · Deep) and **Report format** (Executive summary · Annotated bibliography · Comparison matrix · Decision memo) — one panel, ≤ 5 questions | depth → the run's budget and format → the report template are set by the session from the answers (labels in 7 languages, matched in any of them); skipped or unmatched = the user's defaults, else Standard + Executive summary |
| `planning` → `waiting` (plan) | `research_plan(title, questions ≤ 6, scope)` | the plan on the card, and "Start this research plan?" Start · Narrow it · Change direction (+ own words) | Start or Skip starts it — this approves the run's searches; Narrow / Change / free text sends the note back and the model re-plans (≤ 2 revisions, then the last plan starts with the note) |

Guards (session, not prompt): a search or page read is refused until the plan is started; `research_plan` is refused until the clarifying round is answered (a follow-up revising a report skips clarifying but keeps the plan confirm before any new search); a first reply that would end without asking becomes `research_clarify` with the session's localized opening questions (`must_ask_first`). A run nobody watches (`interactive: false`) gets no `research_clarify` and its plan starts as proposed.

---

## Phase 3 — Gathering, within a budget

The agent's only outside tools are the user's web search tools (the MCP tools of servers flagged `web_search`, bound with no approval gate). `SourcesMiddleware` marks each result's pages with `[src:ID]` and emits `SOURCES`; `ResearchLedgerMiddleware` (outside it) adds them to the run's source ledger with a trust tier and writes the card's log line. The budget is `BuildBudgetMiddleware` over the `ResearchSession`:

| Preset | Sources | Searches + reads | Working time | Output tokens |
| --- | --- | --- | --- | --- |
| Quick | 10 | 25 | 3 min | 30 k |
| Standard | 25 | 60 | 8 min | 60 k |
| Deep | 50 | 120 | 15 min | 120 k |

Each clamped to `RESEARCH_MAX_*` ([configuration](../architecture/configuration.md#deep-research-researchsettings)). Only the gathering calls count as tool calls; every call of the run is still capped at twice that plus 20. The pauses do not count as time. When a budget is reached the card shows "… budget reached · writing the report" (`exhaustedBy`), searches are refused with "write the report now", and only `read_file` / `write_file` / `edit_file` / `research_note` / `research_finish` still run; the hard stop comes 8 calls or ×1.25 the time later and keeps the draft as a `stopped` report.

| Key fact | Value / detail |
| --- | --- |
| Ask rounds | 5 at most (clarify 1 + plan 1 + 2 revisions + 1 refused spare); `BudgetedBuild.pausing_tools` = `research_clarify`, `research_plan` |
| Sources | distinct source ids (one per normalised URL) the `SOURCES` stamps named |
| Card throttle | log-only `RESEARCH_PROGRESS` at most every 2 s; stage, plan and waiting changes always go |

---

## Phase 4 — The source policy (Settings → Research)

The user's research preferences (`user_preferences.research`, own route `GET/PUT /v1/preferences/{user_id}/research`) travel in the run context as `research_policy` and are re-validated by the agents service (`harness/tools/deep_research/policy.py`): a malformed policy falls back to neutral defaults, but a readable deny list is never dropped.

| Control | Enforcement | Where |
| --- | --- | --- |
| Deny domains | **Enforced**: a read of a denied URL is refused before it is sent; denied hits are dropped from search results before any source id is minted (the card's "Blocked n") | `ResearchPolicyMiddleware`, directly inside `SourcesMiddleware` |
| Allow domains | Enforced the same way when non-empty: only those domains and their subdomains | same |
| Prefer primary | Hint: a prompt section, and the tiers on the Sources tab | `ResearchFormatMiddleware` |
| Trust tier | `primary` (allow list, `.gov`/`.edu`/`.int` and national equivalents, EU and UN bodies, DOIs, standards bodies), `reputable` (a curated list of publishers, journals, reference works), `other` | `harness/tools/deep_research/trust.py` |

Hostnames are normalised before matching (IDNA, case, trailing dot, `www.`, credentials, port); a domain covers its subdomains, never a look-alike suffix. Only result shapes the source readers know (JSON objects with a link, `Title:`/`URL:` blocks) are filtered; anything else passes untouched. Logs carry counts only — never URLs or search terms.

---

## Phase 5 — The report

The agent writes Markdown with deepagents' file tools, which permission rules confine to `/conversation/output/` (read also `/large_tool_results/`, where a long page is offloaded; everything else denied). `SourcesMiddleware` turns every `[src:ID]` in the text into a markdown link to the page (unknown ids dropped). `research_finish(path, title, gist, open_questions)` checks the file exists, appends an `## Open questions` section when it has none, lists the cited ledger sources in order of their first link in the text (`citedIds`, which numbers them on the Sources tab) and emits `RESEARCH_REPORT`. The report format (one of four prompt modules in `deep_agents/deep_research/templates/`) is appended to the system prompt once chosen.

The bridge captures the report like a presented file: `RESEARCH_PROGRESS` / `RESEARCH_REPORT` `documentPath` (a `.md` under `/conversation/output/`, checked by `is_report_document_path`) registers it on the run (`REPORT_CARD_EVENTS`), so `_finish_run` stores it as a canvas document version — also when the user stops the run mid-way (the draft is kept). A follow-up reply names the same path (`RESULT_EVENTS` → `command_target.result_id`), so edits land as new versions of the same document.

---

## Phase 6 — The research card (UI)

One `research` block per answer, folded from the card events in `features/inference/timeline.ts` (`foldResearchProgress`, `foldResearchReport`, and `BRIDGE_RUN_EXPIRED`, which marks the block expired). Counters, limits, stage and progress take the latest value; the plan is replaced only when an event carries one; log lines accumulate (the last 200 are kept); `sourceTiers` merge by source id. Replaying a stored answer gives the same block. Every payload goes through its Zod schema in `agui.ts`; a malformed event is dropped.

The block renders `ResearchCard` (`block-registry.tsx`). In an answer that has one, `TimelineSequence` drops the search and read tool steps (thoughts and the ask-user record stay) and skips a presented file whose path is the report, so the report shows once.

The card is one compact row while the research works (design A): a telescope, the title on one line, and under it the single live step with a shimmer — the newest log line ("Reading eur-lex.europa.eu…"), or what it waits for — with Details on the right, a small Stop icon while it runs, and a thin progress bar along the bottom edge. The line cross-fades when it changes; the bar scales with `scaleX`. The plan, the log, the meters and the sources are never on the card: they are the details sheet's.

| Phase (`researchCardPhase`) | Card |
| --- | --- |
| running | the row: title, live step (shimmer), Stop icon, Details, progress bar |
| waiting | the row: "Waiting for your answers" / "Waiting for you to start the plan", no Stop; the questions themselves are the ask-user takeover (up to 5: three of its own, depth, format) |
| tile (a `RESEARCH_REPORT` arrived) | the row morphs (shared `layoutId`) into a document tile (design 1): a small page thumbnail, the title, "Research report · Executive summary · 18 sources" (a phone drops "Research report"), "· Partial" in warning text when a budget ended it (named in its accessible text, its tooltip and the sheet), Open (opens the report in the canvas) and a Details icon |
| stopped | the same row: "Stopped · draft kept" with Open draft when the report file existed, else "Stopped before writing a report" |
| expired | the same row, after `BRIDGE_RUN_EXPIRED`: "Plan expired — send again" |
| failed | the same row, "Failed before writing a report"; no Retry button: sending again is the retry |
| answered | the same row, "Answered in chat, no report": it replied in chat without a report, never a failure |

The details panel (`ResearchDetails`) docks beside the chat when there is room: it takes the chat's side slot in `CanvasDock` (the canvas's slot, `SideDockContext` in `shared/lib/sideDock.ts`) at the chat's level — no scrim, no focus trap, the chat narrowed and still scrollable — and renders into it through a portal, so it reads its live block where the card is. Esc or its close button closes it; opening the canvas (Open on the tile) replaces it, and opening it closes the canvas. Where the chat cannot share its room — a phone, or an area under the canvas's `dockMinArea` — it is the overlay sheet instead (bottom sheet on a phone, with scrim and focus trap). Opening and closing keep the reader's place (`useChatSideDock`): what was clicked stays put as the column narrows, and on close the line at the top of the view (`readingAnchor`) stays put as it widens; a chat following a live run stays pinned. The panel slides in with `translateX`; the chat's width changes at once, like the canvas's. It has Overview (stage, depth, format, sources — "18 sources · 11 cited" once reported — the budget that ended it, then the report's gist and open questions) · Plan (with the user's note) · Activity (the answer's search and read steps as the chat's own tool rows, then the full research log; a line that names one of the answer's sites wears its logo in place of the dot) · Sources (the answer's own Sources list, `SourcesList` — the same rows, logos, titles, snippets and new-tab links as an answer's Sources panel — with two words added on each row after the host, in its muted metadata: "· [n]" in success colour when the report cites it — its place in the report's citation order, from `RESEARCH_REPORT.citedIds` — and "· Primary/Reputable/Other", the trust tier. Cited sources are the list's top part, by number; the rest are its "More" part, by tier. Then one quiet line, "2 blocked by your settings", with a link to Settings → Research) · Budget (each meter — sources read, searches, time, output tokens — against the limits of the depth the user chose; the model never sets them). Every site logo is the app's `SiteIcon` (our own favicon endpoint; the site's initial while it loads or when it has none). Motion uses transform and opacity only, ≤ 400 ms, and stops under reduced motion.

When the user has no web search server, the "+" menu's Deep research row stays clickable and leads to Plugins (`onOpenPlugins`).

**Settings → Research** (`ResearchTab`) edits the Phase 4 policy through `GET`/`PUT /v1/preferences/{user}/research`: the never-use and only-use lists (badged **Enforced**; removing a site asks first), prefer primary sources (badged **Hint**), and the default depth and report format. Every change saves at once, optimistically, and rolls back with a toast if the bridge refuses it; the form then shows the bridge's normalised lists. The field normalises what was typed (scheme, path, port, `www.` dropped) and refuses a non-hostname, a duplicate, or a 201st site before sending.

---

## Sharp edges

- **Pause expiry.** A research waiting on the user longer than its `pause-minutes` (30) is cancelled by the bridge's run manager, which first appends `BRIDGE_RUN_EXPIRED {reason: "pause_timeout", seconds}` ([inference-streaming § Failure modes](inference-streaming.md#failure-modes)). In process: a bridge restart ends the run anyway.
- **Sessions are in-process.** The run's `ResearchSession` (counters, plan, ledger) is kept in the agents process by run id, shared by the run's legs. An agents restart mid-run fails the run like any chat turn; the report keeps its last captured version.
- **Untrusted pages.** Search results are data: the prompt says so, the agent has no side-effecting tools, and writes only under `/conversation/output/`. The report is the user's to review.
- **Stopped by the user** sends no `RESEARCH_REPORT`; the UI reads "stopped" from the run's status, and the draft (if written) is captured.
- **Eval set.** `tests/agents/evals/deep_research/` (plan 06 P4): 20 questions over the three depths and four formats, run in process on a real model and the owner's web search server, graded on valid citations (every link a page the run read), the Open questions section, the format's headings, coverage, asking first, the budget and primary sources. Gated (`RUN_DEEP_RESEARCH_EVAL=1`) and never in CI: it spends real model calls and searches. `--dry-run` (scripted model, canned pages) is free and proves the harness; how to run it is in its `README.md`.

---

## File map

| Concern | File |
| --- | --- |
| The command | [`agents/harness/commands/builtin/research/COMMAND.md`](../../magenticx/agents/harness/commands/builtin/research/COMMAND.md) |
| The agent, slot, prompt, report formats | [`agents/deep_agents/deep_research/`](../../magenticx/agents/deep_agents/deep_research/) |
| Session, card tools, presets, labels, policy, trust | [`agents/harness/tools/deep_research/`](../../magenticx/agents/harness/tools/deep_research/) |
| Ledger, policy and format middlewares | [`agents/harness/middlewares/research.py`](../../magenticx/agents/harness/middlewares/research.py) |
| Budget (pausing tools, hooks) | [`agents/harness/middlewares/build_budget.py`](../../magenticx/agents/harness/middlewares/build_budget.py) |
| Card events | [`agents/harness/agui/events.py`](../../magenticx/agents/harness/agui/events.py), [`cards.py`](../../magenticx/agents/harness/agui/cards.py) |
| Platform ceilings | [`agents/core/settings.py`](../../magenticx/agents/core/settings.py) `ResearchSettings` |
| Limits, follow-up target, pause limit | [`dialogue_bridge/engine/agents/command_agents.py`](../../magenticx/dialogue_bridge/engine/agents/command_agents.py) |
| Report capture | [`dialogue_bridge/engine/inference/runs/runtime.py`](../../magenticx/dialogue_bridge/engine/inference/runs/runtime.py) |
| Pause watchdog | [`dialogue_bridge/engine/inference/runs/manager.py`](../../magenticx/dialogue_bridge/engine/inference/runs/manager.py) |
| Composer mode | [`agentic_ui/src/features/chat/hooks/useDeepResearch.ts`](../../magenticx/agentic_ui/src/features/chat/hooks/useDeepResearch.ts) |
| Event schemas, the fold | [`agentic_ui/src/features/inference/agui.ts`](../../magenticx/agentic_ui/src/features/inference/agui.ts), [`timeline.ts`](../../magenticx/agentic_ui/src/features/inference/timeline.ts) (block type in `shared/lib/types/timeline.ts`) |
| Row, report tile, details sheet | [`agentic_ui/src/features/chat/components/message_parts/ResearchCard.tsx`](../../magenticx/agentic_ui/src/features/chat/components/message_parts/ResearchCard.tsx), `ResearchReportTile.tsx`, `ResearchDetails.tsx`, `ResearchParts.tsx` (the sheet's meters and plan rows); view rules in [`features/chat/lib/researchView.ts`](../../magenticx/agentic_ui/src/features/chat/lib/researchView.ts); plan rows [`shared/ui/ai-elements/task.tsx`](../../magenticx/agentic_ui/src/shared/ui/ai-elements/task.tsx) |
| Settings → Research | [`agentic_ui/src/features/settings/components/profile_parts/ResearchTab.tsx`](../../magenticx/agentic_ui/src/features/settings/components/profile_parts/ResearchTab.tsx), `hooks/useResearchPreferences.ts`, `lib/researchDomains.ts`; API [`shared/lib/api/research.ts`](../../magenticx/agentic_ui/src/shared/lib/api/research.ts) |
| Eval set | [`tests/agents/evals/deep_research/`](../../tests/agents/evals/deep_research/README.md) (offline parts tested by `tests/agents/test_deep_research_eval_grader.py`) |
| Tests | `tests/agents/test_deep_research.py`, `tests/dialogue_bridge/inference/test_research_runs.py`, `tests/dialogue_bridge/agents/test_command_agents.py` |
| UI tests | `tests/agentic_ui/deep-research-card.test.tsx`, `research-settings.test.tsx`, `composer-plus-menu.test.tsx`, `ask-user.test.tsx` |
