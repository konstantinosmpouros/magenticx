# Deep Research

Deep Research turns one question into a cited report, in the same conversation. It has two modes, which differ only in their budget: **Research** (`/research`) and **Deep research** (`/deep-research`). The user picks one from the composer's "+" menu or types its command; the bridge routes that one turn to the hidden platform agent `deep-research-v1` with the command on the run, so the mode is set by the entry point, never by the model. Until the research starts it is an ordinary conversation: the agent asks what to research when that is missing, asks a few drill-down questions when something is unclear, and proposes a plan the user starts. Only then does it search the web — with **the user's own web search server** (an MCP server flagged `web_search`) when they have one, else with **the model provider's own web search** on the user's key (OpenAI, Anthropic) — read the best sources and write a Markdown report into the conversation's canvas. The research shows as one live **research card** that appears at the start and turns into the report's tile when it is done. No topic, no research: no plan, no card, no report and no run counted without a real research question. It is the second *agent command* after `/workflow` (plan 50 §3.8) and reuses that pattern: a COMMAND.md of `kind: agent`, a budgeted session, card events in `raw_events`, and a follow-up rule that keeps replies to the report on the same agent. Design: plan 06.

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
    BR->>BR: check_invocation (web search MCP server, or a native-search provider for the research model? else 409); no run counted yet
    BR->>DR: /stream (agent_command, locale)
    Note over U,DR: before the start: ordinary chat, no card events, no budget
    opt no topic yet ("hey")
        DR->>UI: a plain question (or ask_user, required: no Skip)
        U->>BR: the topic (a reply on the same agent and mode)
    end
    opt something is unclear
        DR-->>UI: HITL_INTERRUPT ask_user: 1-3 topic questions
        U->>BR: answers (/resume)
    end
    DR->>UI: the plan, in the answer's text
    DR-->>UI: HITL_INTERRUPT ask_user: "Start this research plan?"
    U->>BR: Start (or Narrow it / Change direction + text)
    DR->>BR: POST /v1/internal/agent-commands/start (5 starts/hour per command; 429 → no research)
    DR->>UI: RESEARCH_PROGRESS stage=searching (the card appears; budget starts)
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

The two commands live in `magenticx/agents/harness/commands/builtin/research/COMMAND.md` and `…/deep-research/COMMAND.md` (each `kind: agent`, `agent: deep-research-v1`, `requires: [web_search]`, `runs-per-hour: 5`, `pause-minutes: 30`). The catalog marks them unavailable (`unavailableCode: "web_search"`) only when the user has neither a runnable MCP server flagged web search nor a research model whose provider searches natively (see *Where the searches run* below); a forced start is a 409 `research_no_web_search` / `deep-research_no_web_search`, which the UI turns into a link to Plugins. Both commands say `counts-on: start` (catalog `countsOn: "start"`): a turn on the agent is not counted, so the conversation before the research — a question, an answer, a plan proposal — costs none of the 5 runs an hour; each of those turns is still under the user's normal chat rate limits. The research is counted when the user starts its plan: the agent calls the bridge's internal `POST /v1/internal/agent-commands/start` (`count_command_start`: the command must be one of that agent's `counts-on: start` commands, else 404; `agentcmd:research:…` / `agentcmd:deep-research:…` in Redis; 429 with the limit's message, which the agent tells the user, and the research does not start; anything else fails closed). The turn runs on the hidden agent; the conversation keeps its own agent.

| Key fact | Value / detail |
| --- | --- |
| Entry points | "+" → **Research** (Search icon) or **Deep research** (Telescope icon) toggle (chip, `useResearchMode`), `/research [question]`, `/deep-research [question]`, or a reply to a research answer (follow-up rule: in the mode that answer ran in — its card events name it, or, before the research has a card, the command of the user turn it answers; the chip stays on through the whole pre-research conversation and ✕ leaves the mode) |
| One mode at a time | Research and Deep research are exclusive (`useComposerCommandModes`) |
| Limits come from the command | `runsPerHour`, `pauseSeconds` in the catalog row — no slug is hardcoded in the bridge |
| Run context | `agent_command` (the turn's command, or on a follow-up the one that started its answers, `chain_command_name` — the mode, with or without a card), `locale` (the plan confirm's language), `command_target.result_id` (the report a follow-up revises) |
| Composer placeholder | the mode's ask ("Describe what to research…") until a report exists; "Ask for changes to the report…" only after one |

---

## Phase 2 — Before the research: the topic, questions if needed, a plan confirm

Until the user starts a plan this is an ordinary conversation, over as many turns as it needs: **no card events** (`ResearchSession.quiet` until `plan_started`), a question still waiting shows on its own, and once answered, skipped or expired it is one of the steps of the "Worked for …" row it stands in, in its place in time (`workStretches`; a stretch that only asked reads "Asked you 2 questions"), no budget and no run counted. The pauses are ordinary `ask_user` interrupts (no new HITL type), raised by **session card tools**, so the plan confirm is machine-readable and never the model's. None asks about depth or the report's shape: the mode sets the budget, and the report follows what the user asked.

| Step | Tool | What the user sees | Who decides |
| --- | --- | --- | --- |
| No topic yet (a greeting, one word) | a plain answer, or `research_clarify` with the question `required` | "What would you like me to research?" — a required question has no Skip (the panel says "Needs your answer", Send waits for an answer; the agents' `resume_value` refuses a skip or a blank answer) | the user; the agent waits |
| Clarify — optional | `research_clarify(questions ≤ 3)` | the model's 1-3 drill-down questions about the topic (scope, angle, what they know, time range), one panel — only when something is unclear | the answers go to the model; nothing in them changes the budget |
| Plan | `research_plan(topic, title, questions ≤ 6, scope)` | the plan in the answer's text, and "Start this research plan?" Start · Narrow it · Change direction (+ own words) | Start (or Skip) starts the research; Narrow / Change with words re-plans (≤ 2 revisions, then the last plan starts with the note); Narrow / Change with **no words** asks the user what to change and never starts |

Guards (session, not prompt): `research_plan` needs the research question in the user's words (`topic`, a required argument) and at least one real sub-question (three words or more): otherwise it returns an error telling the model to ask the user first, and nothing is planned. A search or page read is refused until the plan is started. A new report cannot be written (`write_file` / `edit_file` under `/conversation/output/`) before the plan started and a source was read, and `research_finish` refuses a report with no source read; a follow-up may revise the report it continues. A run nobody watches (`interactive: false`) gets no `research_clarify` and its plan starts as proposed.

**The start.** When the user starts the plan, the agent counts the start with the bridge (Phase 1), then `start_plan` resets the budget — the working-time clock, the output tokens and the run's call cap all count from here — and the first `RESEARCH_PROGRESS` (`stage: searching`, the plan on it) makes the card appear.

---

## Phase 3 — Gathering, within a budget

The agent's only outside tools are its web search tools, bound with no approval gate.

**Where the searches run** — chosen by the server for each run, never by the model and never from a message:

| Order | Source | When | How |
| --- | --- | --- | --- |
| 1 | The user's MCP web search | a runnable server flagged `web_search` | its tools (search and page reads), as before |
| 2 | The model provider's own search | no such server, and the research model (the user's override for Deep research, else their default chat model) comes from a provider with `native_web_search` and that provider is active | one tool, `web_search(query)` (`harness/tools/native_web_search`): each call is a separate call on the run's model and key with only the provider's search tool bound — OpenAI's Responses `web_search` with `max_tool_calls: 1`, Anthropic's `web_search_20250305` with `max_uses: 1` — whose cited pages come back as `{"results": [{url, title, content}]}` |
| 3 | none | neither | the commands are unavailable: "Connect a web search server in Plugins, or pick a model whose provider offers web search" (409 `<command>_no_web_search` on a forced start) |

Google (Gemini) and xAI have no native search here: Gemini's `generateContent` grounding chunks are documented only as a "URI reference" and a title, not the page's own URL, and xAI serves `web_search` on its Responses API, which `langchain-xai` does not call. Admin endpoints and users' custom model servers never search natively. The bridge's availability check (`engine/agents/commands.py`, `native_search_provider`) and the agents' run-time check (`router/inference.py`, `native_search_adapter`) decide the same from the same facts; the provider list is `offering.NATIVE_WEB_SEARCH_PROVIDERS` in the bridge and `ProviderAdapter.native_web_search` in the agents, pinned together by a test. A provider answer with no page URL is an error result, never uncited research (fail closed). The native search runs at the provider on the user's key, so nothing goes through the `mcp_gateway` egress proxy; its pages are untrusted content like any search result; the log keeps counts only.

**When the user's search server stops mid-run** (a free plan's limit, an outage), `SearchFallbackMiddleware` (`harness/middlewares/search_fallback.py`) keeps the research going on source 2, on the same key: a search that fails, or comes back without a single page (some servers report a limit as plain text), is asked again at the provider inside the same tool call, so the model gets results and the budget counts one search. After two such searches in a row (`SEARCH_FAILURES_BEFORE_SWITCH`) the run stops asking the server; the card's log says so and `searchSource` becomes the provider, for the rest of the run. A success in between resets the count. A page read is not replaced (the provider searches words, not a URL): after the switch its error tells the model to search instead. When the provider fails too, the server's own error comes back. A model whose provider has no search of its own gets no fallback: the research ends with what it found.

Either way the rest is one path: `SourcesMiddleware` marks each result's pages with `[src:ID]` and emits `SOURCES`; `ResearchLedgerMiddleware` (outside it) adds them to the run's source ledger and writes the card's log line. The budget is `BuildBudgetMiddleware` over the `ResearchSession`, set once from the run's mode (`agent_command` → `presets.mode_of_command`) when the session is made:

| Mode (command) | Sources | Searches + reads | Working time | Output tokens |
| --- | --- | --- | --- | --- |
| Research (`/research`) | 25 | 60 | 8 min | 60 k |
| Deep research (`/deep-research`) | 50 | 120 | 15 min | 120 k |

**How much of the budget a run uses** is the model's judgement of what the user asked, in any wording or language: the prompt tells it to follow the user — brief or fast means fewer searches, an early stop and a short report — and no code reads the user's text to decide it. The budget is a ceiling, not a target: the model may finish under it, and nothing in a message, an answer or a tool call can raise it (no tool takes a budget, a depth or a mode; pinned by `test_no_message_content_changes_the_session_limits`).

Each clamped to `RESEARCH_MAX_*` ([configuration](../architecture/configuration.md#deep-research-researchsettings)). Only the gathering calls count as tool calls; every call of the run is still capped at twice that plus 20. The pauses do not count as time. When a budget is reached the card shows "… budget reached · writing the report" (`exhaustedBy`), searches are refused with "write the report now", and only `read_file` / `write_file` / `edit_file` / `research_note` / `research_finish` still run; the hard stop comes 8 calls or ×1.25 the time later and keeps the draft as a `stopped` report.

| Key fact | Value / detail |
| --- | --- |
| Ask rounds | 5 per run at most (clarify 1, optional + plan 1 + 2 revisions + 1 refused spare); `BudgetedBuild.pausing_tools` = `research_clarify`, `research_plan` |
| Budget starts | at the plan's start, not at the first message: questions and replies before it cost none of it |
| Sources | distinct source ids (one per normalised URL) the `SOURCES` stamps named |
| Card throttle | log-only `RESEARCH_PROGRESS` at most every 2 s; stage and plan changes always go |

---

## Phase 4 — The report

The agent writes Markdown with deepagents' file tools, which permission rules confine to `/conversation/output/` (read also `/large_tool_results/`, where a long page is offloaded; everything else denied). `SourcesMiddleware` turns every `[src:ID]` in the text into a markdown link to the page (unknown ids dropped). `research_finish(path, title, gist, open_questions)` checks the file exists, appends an `## Open questions` section when it has none, lists the cited ledger sources in order of their first link in the text (`citedIds`, which numbers them on the Sources tab) and emits `RESEARCH_REPORT`.

The report has one standard structure, in the system prompt: a title and a short **Summary** (with its confidence), `## Findings` with one `###` per plan question, `## Open questions` and `## Sources`. The agent follows what the user actually asks for — a table, a particular structure, only the key points — judged from the conversation like any instruction (no code inspects the wording); Open questions and Sources stay whatever the shape. There is no fixed set of formats and no format question.

The bridge captures the report like a presented file: `RESEARCH_PROGRESS` / `RESEARCH_REPORT` `documentPath` (a `.md` under `/conversation/output/`, checked by `is_report_document_path`) registers it on the run (`REPORT_CARD_EVENTS`), so `_finish_run` stores it as a canvas document version — also when the user stops the run mid-way (the draft is kept). A follow-up reply names the same path (`RESULT_EVENTS` → `command_target.result_id`), so edits land as new versions of the same document.

---

## Phase 5 — The research card (UI)

One `research` block per answer, folded from the card events in `features/inference/timeline.ts` (`foldResearchProgress`, `foldResearchReport`). An answer before the research started has no card event, so no block: on reload it is just the chat messages. Counters, limits, stage and progress take the latest value; the plan is replaced only when an event carries one; log lines accumulate (the last 200 are kept). Replaying a stored answer gives the same block. Every payload goes through its Zod schema in `agui.ts`; a malformed event is dropped.

The block renders `ResearchCard` (`block-registry.tsx`). In an answer that has one, `TimelineSequence` drops the search and read tool steps (thoughts and the ask-user record stay) and skips a presented file whose path is the report, so the report shows once.

The card is one of the chat's work cards (`command_card/`, [frontend-architecture](../development/frontend-architecture.md)), 440 px wide, the message's width on a phone or in a narrower chat. It keeps its size and its places from the start to the report. The two modes are two cards (`research_card/`).

**Research is a sheet of paper** (`ResearchPaper.tsx`), from the top:

- Orbi with the mode's mark, "Research · 9 sources" and the time, Details; then the title;
- in one room of fixed height: the question it looks into now with the icons of the sites it has read round it (`scenes/ResearchScene.tsx`, each host once, `researchSites`; ten places, eight on a phone, where more sites than that take turns, `useSiteRota`: one or two every 1.8 s, the one being read at once, each only when its icon has loaded; no turns off screen, in a hidden tab or with less motion asked for), then lines of text while the report is written, then its summary;
- at the foot the **live line** (the newest log line, "Reading eur-lex.europa.eu…") over a bar with one piece per question of the plan (`researchSegments`): done, live, ahead. One piece is always live, because a full bar would say the research is over. Without a plan (a follow-up that only revises) it is one continuous bar at `researchProgress`. A `progressbar` either way, with the percentage and, with a plan, "2 of 5 done" as its text. Beside it Stop. From the writing on, the sites the report stands on: icons one over the other, then "+10" (`SiteStack.tsx`).

**Deep research is a book** (`ResearchBook.tsx`): its cover beside its contents, on a phone over them. The cover (`scenes/DeepResearchScene.tsx`) is the night sky in every theme: the title, one small star for every source, and a telescope. The contents are the plan, each question with a mark of its own shape and its state in words, then the live line and Stop. The telescope's light ends on the cover's edge exactly where the row of the question it studies begins and ends (`features/chat/lib/researchBook.ts` has the measures both sides use), with the same strength for every row; where the cover is over the contents there is no light, the telescope rests and the row alone is lit. While it works, pressing the card opens the details. Every question has up to two lines and every row the same height; a plan has six questions at most, so the book never grows past that. Without a plan its last steps stand in the contents' place.

**Long texts** are never cut inside a word (`command_card/FittedText.tsx`, rules in `features/chat/lib/fitText.ts`): a title or question is measured, first set smaller, then ended after a whole word; the cover shows a title's part before its colon when the whole does not fit. Research's title has up to two lines, and the room under it gives one up, so the card keeps its size. A screen reader always has the whole text, and the report and the details show it.

The time is the last event's `counters.elapsedS` plus the time since that event arrived (`useResearchElapsed`): it ticks between events and never goes back — when the service has counted less (a wait it leaves out), the number holds until the clock catches up. While the report is being written (`stage: writing`) the question the agent left active reads done (`researchQuestions`), as `finish_plan` closes it at the end.

Every site icon is the app's `SiteIcon`: our own favicon endpoint, never the site, and its first letter where there is none or no session (a share). The log, the meters and the list of sources are never on the card: they are the details panel's.

| Phase (`researchCardPhase`) | Card |
| --- | --- |
| running | the working card above |
| tile (a `RESEARCH_REPORT` arrived) | the same card with the report: Research's summary (lines of text when it has none), Deep research's questions, numbered (the summary when there was no plan). It is drawn from the event (`title`, `gist`) and the plan, never fetched, so it is there at once, in a share and offline. A line says what the report holds: the mode, the sources, and what is still open (`researchStillOpen`; where a phone has no room, the details say it), then "· Partial" in warning text when a budget ended it (named in its accessible text, its tooltip and the panel), "· Stopped" after a hard limit, "· Updating…" while a follow-up revises it. **No question is marked open by itself:** the plan's statuses at the end are not reliable, since `finish_plan` closes an active question as done also when a budget cut it short and leaves one the agent never marked as skipped; what is still open is the report's own `openQuestions`. Actions: Open report, Details, and a download icon when the answer has the report's stored file (`reportAttachment`: the generated attachment at the report's path) and the render has the answer's download handler. The whole card opens the report in the canvas: it is one button ("Open report: <title>") laid under its content, with hover and pressed washes and a focus ring (`CommandCardSurface`'s `press`); Details and the download are sibling buttons over it (their click never opens the canvas), and Open report is only the visual cue (`CommandCardCue`). Without a canvas (a public share, the agent map) neither the button nor the cue is there |
| stopped | a compact card: "Stopped · draft kept" with Open draft when the report file existed — then the whole card opens the draft ("Open draft: <title>"), Details its own button over it — else "Stopped before writing a report" |
| failed | the same compact card, "Failed before writing a report"; no Retry button: sending again is the retry |
| answered | the same compact card, "Answered in chat, no report": it replied in chat without a report, never a failure |
| tile, revised by a later answer | the same compact card: the title and "Earlier version, the new report is below" |

The details panel (`ResearchDetails`) docks beside the chat when there is room: it takes the chat's side slot in `CanvasDock` (the canvas's slot, `SideDockContext` in `shared/lib/sideDock.ts`) at the chat's level — no scrim, no focus trap, the chat narrowed and still scrollable — and renders into it through a portal, so it reads its live block where the card is. Esc or its close button closes it; opening the canvas (Open on the tile) replaces it, and opening it closes the canvas — a handover in one step: the slot keeps its width and only the content cross-fades (see canvas.md, *One side slot*). Where the chat cannot share its room — a phone, or an area under the canvas's `dockMinArea` — it is the overlay sheet instead (bottom sheet on a phone, with scrim and focus trap). Opening and closing keep the reader's place (`useChatSideDock`): what was clicked stays put as the column narrows, and on close the line at the top of the view (`readingAnchor`) stays put as it widens; a chat following a live run stays pinned. The panel slides in with `translateX`; the chat's width changes at once, like the canvas's. It has Overview (stage, mode, sources — "18 sources · 11 cited" once reported — the budget that ended it, then the report's gist and open questions) · Plan (with the user's note) · Activity (the answer's search and read steps as the chat's own tool rows, then the full research log; a line that names one of the answer's sites wears its logo in place of the dot) · Sources (the answer's own Sources list, `SourcesList` — the same rows, logos, titles, snippets and new-tab links as an answer's Sources panel — with one addition on each cited row after the host, in its muted metadata: "· [n]" in success colour — its place in the report's citation order, from `RESEARCH_REPORT.citedIds`. Cited sources are the list's top part, by number; the rest are its "More" part, in the order found.) · Budget (each meter — sources read, searches, time, output tokens — against the limits of the run's mode, Research or Deep research; the model never sets them). Every site logo is the app's `SiteIcon` (our own favicon endpoint; the site's initial while it loads or when it has none). Motion uses transform and opacity only, ≤ 400 ms, and stops under reduced motion.

When the user has neither a web search server nor a native-search model, the "+" menu's Research and Deep research rows show that reason and stay clickable, leading to Plugins (`onOpenPlugins`). The Overview and the Activity tab name what the run searched with, as one quiet line (`RESEARCH_PROGRESS.searchSource`: "Web search: tavily (MCP)" or "Web search: OpenAI").

---

## Sharp edges

- **Pause expiry.** A question or plan confirm waiting on the user longer than its `pause-minutes` (30) is cancelled by the bridge's run manager, which first appends `BRIDGE_RUN_EXPIRED {reason: "pause_timeout", seconds}` ([inference-streaming § Failure modes](inference-streaming.md#failure-modes)). Before the research there is no card to mark, so the answer shows one plain line under it (`RunTimeline.pauseExpiredAfter`): "This waited 30 minutes for your answer and was closed. Send your message again to continue." In process: a bridge restart ends the run anyway.
- **No report without research.** A run that never researched ends as a normal chat answer: no canvas document, no tile, no "0 sources" report — the write guard and `research_finish` refuse it, so no `documentPath` is ever announced and the bridge captures nothing.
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
| The provider's own search (`web_search`), its citation mapping | [`agents/harness/tools/native_web_search/`](../../magenticx/agents/harness/tools/native_web_search/), adapters in [`agents/harness/models/providers/`](../../magenticx/agents/harness/models/providers/) |
| The switch to the provider when the MCP search stops | [`agents/harness/middlewares/search_fallback.py`](../../magenticx/agents/harness/middlewares/search_fallback.py), [`tests/agents/test_research_search_fallback.py`](../../tests/agents/test_research_search_fallback.py) |
| Availability (MCP or native), the bridge's provider list | [`dialogue_bridge/engine/agents/commands.py`](../../magenticx/dialogue_bridge/engine/agents/commands.py), [`engine/account/providers/offering.py`](../../magenticx/dialogue_bridge/engine/account/providers/offering.py) |
| Ledger middleware | [`agents/harness/middlewares/research.py`](../../magenticx/agents/harness/middlewares/research.py) |
| Budget (pausing tools, hooks) | [`agents/harness/middlewares/build_budget.py`](../../magenticx/agents/harness/middlewares/build_budget.py) |
| Card events | [`agents/harness/agui/events.py`](../../magenticx/agents/harness/agui/events.py), [`cards.py`](../../magenticx/agents/harness/agui/cards.py) |
| Platform ceilings | [`agents/core/settings.py`](../../magenticx/agents/core/settings.py) `ResearchSettings` |
| Limits, follow-up target, pause limit | [`dialogue_bridge/engine/agents/command_agents.py`](../../magenticx/dialogue_bridge/engine/agents/command_agents.py) |
| Report capture | [`dialogue_bridge/engine/inference/runs/runtime.py`](../../magenticx/dialogue_bridge/engine/inference/runs/runtime.py) |
| Pause watchdog | [`dialogue_bridge/engine/inference/runs/manager.py`](../../magenticx/dialogue_bridge/engine/inference/runs/manager.py) |
| Composer modes | [`agentic_ui/src/features/chat/hooks/useResearchMode.ts`](../../magenticx/agentic_ui/src/features/chat/hooks/useResearchMode.ts), mode specs and cards per mode in [`features/chat/lib/researchRuns.ts`](../../magenticx/agentic_ui/src/features/chat/lib/researchRuns.ts) |
| Event schemas, the fold | [`agentic_ui/src/features/inference/agui.ts`](../../magenticx/agentic_ui/src/features/inference/agui.ts), [`timeline.ts`](../../magenticx/agentic_ui/src/features/inference/timeline.ts) (block type in `shared/lib/types/timeline.ts`) |
| Card, report tile, details panel | [`agentic_ui/src/features/chat/components/message_parts/ResearchCard.tsx`](../../magenticx/agentic_ui/src/features/chat/components/message_parts/ResearchCard.tsx), its two looks in `research_card/`, `ResearchDetails.tsx`, `ResearchParts.tsx` (the panel's meters and plan rows), `SiteStack.tsx`, the shared parts and the scenes in `command_card/`, the time in `features/chat/hooks/useResearchElapsed.ts`; view rules in [`features/chat/lib/researchView.ts`](../../magenticx/agentic_ui/src/features/chat/lib/researchView.ts); plan rows [`shared/ui/ai-elements/task.tsx`](../../magenticx/agentic_ui/src/shared/ui/ai-elements/task.tsx) |
| Eval set | [`tests/agents/evals/deep_research/`](../../tests/agents/evals/deep_research/README.md) (offline parts tested by `tests/agents/test_deep_research_eval_grader.py`) |
| Tests | `tests/agents/test_deep_research.py`, `tests/dialogue_bridge/inference/test_research_runs.py`, `tests/dialogue_bridge/agents/test_command_agents.py` |
| UI tests | `tests/agentic_ui/deep-research-card.test.tsx`, `composer-plus-menu.test.tsx`, `ask-user.test.tsx` |
