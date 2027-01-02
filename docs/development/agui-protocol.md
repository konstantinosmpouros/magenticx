# AG-UI Protocol

The AG-UI protocol is the event contract that flows between the agents service and every consumer of an inference stream. Agents produce a stream of typed Server-Sent Events; the dialogue bridge keeps them as a seq-stamped, delta-coalesced **event log** (`raw_events`) and forwards them in per-chunk `events` frames; the client observes the run over Server-Sent Events — one snapshot frame on subscribe (the full log so far), then deltas — and folds the raw events into the rendered timeline with a single pure reducer (`lib/timeline.ts`). The protocol has a standard layer (thinking, text, tool calls, and the run lifecycle of workflow runs) and a custom-event layer (plan snapshots, background tasks, HITL interrupts) layered on top of the `CUSTOM` event type.

---

## Services Involved

```mermaid
flowchart LR
    Agent["agents service<br/>LangGraph / DeepAgent"]
    Norm["AGUIStreamNormalizer<br/>(in agents service)"]
    Bridge["dialogue_bridge<br/>InferenceRunRuntime (log keeper)"]
    Client["Browser<br/>useInferenceRuns + lib/timeline.ts"]

    Agent -->|"raw LangGraph chunks<br/>(messages + updates modes)"| Norm
    Norm -->|"AG-UI SSE frames<br/>(text/event-stream)"| Bridge
    Bridge -->|"SSE frames via Redis Stream<br/>(snapshot → events deltas → terminal)"| Client
```

The normalizer and emitter live inside the agents service process. The bridge interprets each AG-UI frame just enough to keep the log and its flat aggregates (`apply_event()`): it seq-stamps every event, appends it to `raw_events` with delta coalescing, tracks `pending_interrupts`, and maintains `content`/`thoughts`/`plan`/`subagents` for previews, search, voice and export. **Timeline semantics live exclusively in the client reducer** — the bridge never ships a rendered shape, so renderer changes never require a bridge deploy.

---

## Full Sequence

```mermaid
sequenceDiagram
    participant Graph as LangGraph graph
    participant Norm as AGUIStreamNormalizer
    participant Bridge as dialogue_bridge
    participant IRM as InferenceRunRuntime
    participant UI as Browser

    UI->>Bridge: GET …/runs/{user_id}/{run_id}/events (SSE, no cursor)
    Bridge-->>UI: event: snapshot {run incl. rawEvents so far}

    Graph->>Norm: updates chunk {ai_msg: tool_calls}
    Norm->>Bridge: ToolCallStartEvent SSE
    Norm->>Bridge: ToolCallArgsEvent SSE
    Bridge->>IRM: apply_event(...) → seq-stamp + append to raw_events
    Bridge-->>UI: {"type":"events","run":<meta>,"events":[chunk events]}
    UI->>UI: reduceTimelineEvents(timeline, events)

    Graph->>Norm: messages chunk {tool_message}
    Norm->>Bridge: ToolCallResultEvent SSE
    Norm->>Bridge: ToolCallEndEvent SSE

    Graph->>Norm: messages chunk {ai_msg: content delta}
    Norm->>Bridge: TextMessageChunkEvent SSE
    Bridge->>IRM: apply_event(TEXT_MESSAGE_CHUNK) → log append (coalesced) + content aggregate

    Graph-->>Norm: stream complete
    Bridge->>IRM: _finish_run() — commit message incl. full raw_events to DB
    Bridge-->>UI: {"type":"terminal","run","message","summary"}
```

---

## Phase 1 — Event Taxonomy

All events are SSE frames with a `data:` prefix containing a JSON object. Every frame includes a `type` field and a `timestamp` field (epoch milliseconds, set by `AGUIEmitter.event()`).

### Standard Events

| `type` | Key fields | When emitted |
| --- | --- | --- |
| `RUN_STARTED` | `thread_id`, `run_id` | **Workflow runs only**: first frame of every leg. A chat run has no start frame |
| `RUN_FINISHED` | `thread_id`, `run_id`, `result` | **Workflow runs only**: the run completed. A chat run's last frame is `CHECKPOINT_COMMITTED`, and the bridge closes it with its own `terminal` frame |
| `THINKING_START` | — | Agent enters a reasoning/thinking phase (a deep agent: before its first thought since the last reply; tool calls may fall inside it) |
| `THINKING_TEXT_MESSAGE_START` | — | Opens one thought |
| `THINKING_TEXT_MESSAGE_CONTENT` | `delta: str` | Text of the open thought: a step a LangGraph agent narrates (sent whole), or a streamed piece of one part of a reasoning model's summary (see **Reasoning summaries**). The pieces between one `THINKING_TEXT_MESSAGE_START` and its `_END` are one thought: the UI grows one step from them and the bridge stores them as one event |
| `THINKING_TEXT_MESSAGE_END` | — | Closes the thought |
| `THINKING_END` | — | Reasoning phase complete: sent right before the reply's `TEXT_MESSAGE_START` (a phase that no reply follows — a HITL pause, a run ending on tool calls — stays open) |
| `TEXT_MESSAGE_START` | `message_id: str` | Agent begins producing a text response — once **per model call** that has text |
| `TEXT_MESSAGE_CHUNK` | `message_id`, `delta: str` | One incremental text chunk (streaming) |
| `TEXT_MESSAGE_CONTENT` | `message_id`, `delta: str` | Full text content (updates-mode synthesis) |
| `TEXT_MESSAGE_END` | `message_id` | Text response complete |
| `TOOL_CALL_START` | `tool_call_id`, `tool_call_name` | The model began writing a tool call (a deep agent: as soon as the streamed call's id and name are known). A repeated START for the same id resets the call's arguments (see **Streamed tool-call arguments**) |
| `TOOL_CALL_ARGS` | `tool_call_id`, `delta: str` | A piece of the call's arguments JSON: the deltas of one call concatenate into the arguments object's own JSON (no wrapper). Streamed fragments while the model writes, or the whole arguments in one delta |
| `TOOL_CALL_RESULT` | `tool_call_id`, `message_id`, `content`, `error?: bool`, `images?: [...]` | Tool returned a result; `error: true` when the tool raised (see tool-error handling below); `images`: thumbnails of the images an MCP tool returned beside its text (see Image results) |
| `TOOL_CALL_END` | `tool_call_id` | The call's arguments are complete (sent when the model call settles, before the tool runs and before its `TOOL_CALL_RESULT`) |
| `RUN_ERROR` | `message: str` | Fatal error — stream will not continue |
| `STEP_STARTED` / `STEP_FINISHED` | `step_name` | **Workflow runs only**: bracket one node execution (`step_name` = node id). See [Workflow Runs](#workflow-runs) |
| `STATE_DELTA` | `delta` (JSON Patch, RFC 6902) | **Workflow runs only**: a node's writes to the declared-state document, emitted before its `STEP_FINISHED` |

`TEXT_MESSAGE_CHUNK` is emitted when the agent's `stream_mode` includes `"messages"` (streaming tokens). `TEXT_MESSAGE_CONTENT` is emitted from the `"updates"` mode when the full AI message is available in a node snapshot but no individual tokens were streamed. Both contribute to the same `content` accumulation in `InferenceRunRuntime`.

### Custom Events

All custom events share a wrapper shape:

```json
{
  "type": "CUSTOM",
  "name": "<custom_event_name>",
  "value": { ... },
  "timestamp": 1234567890000
}
```

| `name` | Payload type | Purpose |
| --- | --- | --- |
| `PLAN_SNAPSHOT` | `PlanSnapshot` | Current state of the agent's task list |
| `TASK_SUBAGENT` / `SUBAGENT_EVENT` / `SUBAGENT_COMPLETED` / `BEFORE_AGENT_EVENT` | — | **Legacy, no longer emitted.** The blocking `task` tool's events: a delegation, a sub-agent's event wrapped in its `task` envelope, the sub-agent's return, and its start marker. The agents service stopped producing them at plan 41's cut-over (every sub-agent is a background task, see `TASK_LAUNCHED`); answers recorded before still carry them in `raw_events`, which the bridge stores and the UI folds as it always did (Phase 6, Phase 8) |
| `TOKEN_USAGE` | `TokenUsageEvent` | Per-AI-message token usage, one per settled `AIMessage` (a background task's in its own event stream). Input/output/total plus `input_token_details` (cached) and `output_token_details` (reasoning); and, from `UsageMetricsMiddleware`, `model`, `latency_ms`, `context_window`, `context_tokens`, `context_breakdown` (`[{part, tokens}]` adding up to `context_tokens`: instructions, platform, personalization, memory, skills, subagents, tools, mcp, messages, replies, tool_results, summary — sorted from the call's final payload, `harness/middlewares/context_breakdown.py`), `context_percent`, `compaction_percent`, `finish_reason` (why the provider ended the call, whichever API shape reported it), `truncated` (`true` when `finish_reason` is `length` / `max_tokens` / `max_output_tokens` — the call hit its output-token ceiling; also logged as `model_call_truncated`) and `ttft_ms` (ms from the call's start to its first streamed text or tool-call chunk, seen by `FirstTokenCallback`; absent when the call did not stream). The middleware stamps them on `AIMessage.response_metadata["mx_usage_metrics"]` — deep agents do not stream the custom channel — and the normalizer folds them into this event. The UI keeps the main agent's latest context on `RunTimeline.context` (the composer gauge). `purpose: "compaction"` marks the summary call of an automatic compaction (plan 34): the bridge books it under its own `compaction` usage scope, never as the context reading. **LangGraph agents** emit it too: `UsageMetricsCallback` (on the run config) times each chat-model call their chains make and the stream loop drains one `TOKEN_USAGE` per call (`message_id` `lg-<run id>`, `model` + `latency_ms` + `finish_reason`/`truncated`, `ttft_ms` only for a call the node streamed, no context fields — a pipeline has no single window) |
| `TOOL_OUTPUT_DELTA` | `ToolOutputDeltaEvent` | A piece of a running `execute` call's output: `{toolCallId, stream: "stdout"\|"stderr", text}` (camelCase). **Live only**: the bridge relays it and never stores it (`LIVE_ONLY_EVENTS`); the call's `TOOL_CALL_RESULT` replaces it, and the model never reads it. From the `custom` stream mode: `RemoteSandboxBackend` writes `{"mx_tool_output": {tool_call_id, stream, text}}` (coalesced to 100 ms / 4 KB, capped at the result cap) for the call `ExecuteStreamMiddleware` bound; the normalizer (`_on_custom`) emits it only on an open, unsettled card and drops anything else written to the writer. See [sandboxed-execution § Live output](../flows/sandboxed-execution.md#live-output) |
| `TOOL_DRAFT` | `ToolDraftEvent` | A call the model is still writing, for the two tools that have an event of their own instead of a card (`start_async_task`, `render_chart`): `{toolCallId, tool, text, done?}` (camelCase). `text` is the arguments' JSON so far, **whole** (not a delta), at most the first 4,000 characters, so usually not valid JSON yet. **Live only**, like `TOOL_OUTPUT_DELTA`. See [Calls without a card](#calls-without-a-card-tool_draft) |
| `TOOL_USAGE` | `ToolUsageEvent` | One settled tool call's metrics (plan 41): `{tool_call_id, tool_name, duration_ms, status: "ok"\|"error", output_chars}` — never its arguments or output. **Deep agents:** `ToolMetricsMiddleware` (directly outside `ToolErrorMiddleware`, so a tool that raised is counted as `status: "error"`) stamps `ToolMessage.response_metadata["mx_tool_metrics"]`, and the normalizer emits `TOOL_USAGE` right after the call's `TOOL_CALL_RESULT`; a background task's lands in its own event stream like its other events. A `Command` result reports `output_chars: 0`. Not emitted for the tools the normalizer hides (`write_todos`, `start_async_task` unless the launch failed, `present_artifact`, `render_chart`, `ask_user` — their result is consumed silently). **LangGraph agents:** `UsageMetricsCallback.on_tool_start/end/error` times the tools their chains call and the stream loop drains them (`drain_tools()`, `tool_call_id` `lg-<run id>`; a `GraphBubbleUp` is a pause, not an error, and is not reported). The bridge dedupes by `tool_call_id` and books `tool_usage` (see [usage-analytics](../flows/usage-analytics.md)); the UI timeline ignores it. |
| `SOURCES` | `SourcesEvent` | The citable pages one tool call returned (plan 42): `{tool_call_id, sources: [{id, url, title, snippet, tool}]}` (1–50 sources). **Only a web search tool's result is ever read for sources**: a tool whose MCP server the bridge flagged `web_search` on its `mcp_access` bundle entry (default `false`), or Deep Research's own search tool — as `BaseAgent.is_web_search_tool` says for the run. `SourcesMiddleware` (directly outside `ToolErrorMiddleware`, inside `ToolMetricsMiddleware`) runs the tool, reads a web search tool's result (`harness/sources/extractors.py`: `extract_generic`, or the tool's own `EXTRACTORS` entry), rewrites the `ToolMessage` so the model sees `[src:ID]` beside each page, and stamps `response_metadata["mx_sources"]`; the normalizer emits `SOURCES` right after the call's `TOOL_CALL_RESULT` → `TOOL_USAGE`, in the same stream (a background task's lands in its own event stream). Every source is re-validated by `harness.sources.Source` (`url` http(s) only ≤ 2048, no credentials; `title`/`snippet` ≤ 300, control and bidi characters stripped; `tool` ≤ 100; `id` `^[0-9a-f]{6,8}$`); a malformed stamp is logged (counts only) and dropped. Not emitted for a tool that is not a web search tool (another MCP server's — GitHub, Notion, … — or a built-in tool, whatever links it returns), an error result, or a hidden tool. When it is emitted, that call's `TOOL_CALL_RESULT` carries an empty `content`: the UI shows the call's pages as source cards (`SourceCards.tsx`, attached to the tool step by `tool_call_id`) and the page contents never reach the browser. The id is the first 6 hex of `sha256(normalised URL)` (8 when 6 clash inside one result); the UI resolves an inline `[src:ID]` / `[src:ID,ID]` marker only against ids it has seen — this event, or the conversation's stored sources (agents `GET /users/{uid}/conversations/{cid}/sources`, plan 42 §3.7). |
| `HITL_INTERRUPT` | `HITLInterruptEvent` | Graph paused — waiting for human input: an approval gate, or an `ask_user` question panel (`interrupt.value.type == "ask_user"`, see below) |
| `CHECKPOINT_COMMITTED` | `{thread_id, checkpoint_id}` | Terminal event emitted by the agent once its durable LangGraph checkpoint is written. The bridge captures it in `apply_event` and `_finish_run` persists `checkpoint_id` on the AI message, so the branch's next turn can resume/fork from the right head. Carries the branch-scoped checkpoint `thread_id`, not the run id. |
| `PRESENT_ARTIFACT` | `PresentArtifactEvent` | A deep-agent deliverable explicitly designated via the `present_artifact` tool. Synthesized by the normalizer when it detects the tool call **by name**, carrying `{artifact_id, path, filename, title, summary, mime, status}` display metadata (no bytes). The bridge captures it in `apply_event` into `runtime.presented_artifacts`, and `_finish_run` reads the files back from the agents service and persists them as `attachments(origin='generated')` on the AI message. Only a chat run's own stream is captured: a background task's call lands in its task's event stream and is never an attachment, so the orchestrator presents a task's files itself (the capabilities prompt says so). Lands in `raw_events` so the artifact card survives reconnection. |
| `CONTEXT_COMPACTION` | `ContextCompactionEvent` | The main agent compacted its context mid-answer (plan 34). `{phase: "started", trigger: "auto"}` with the summary call's first tokens; `{phase: "done", tokens_after, freed, tokens_before, window, summarized_messages, kept_messages}` with the reply of the model call it ran in front of — `tokens_after` is that reply's provider-reported prompt, `freed` the summarizer's estimate (stamped by `ConfigurableSummarizationMiddleware` on `response_metadata["mx_compaction"]`), `tokens_before` their sum. Emitted before that reply's `TOKEN_USAGE`. Lands in `raw_events`; the UI's timeline folds it into a `compaction` block drawn as a divider. A manual compaction never streams — see [context-compaction](../flows/context-compaction.md). |
| `RENDER_CHART` | `RenderChartEvent` | A chart the agent drew via the `render_chart` tool. Synthesized by the normalizer on the same terms as `PRESENT_ARTIFACT`, carrying `{chart_id, type, title, subtitle, x_key, series, data, stacked, horizontal, show_values}` where `type` is one of `bar`, `line`, `area`, `pie`, `radar`, `radial`, `scatter`, `composed`. `x_key` names a category label for every type except `scatter`, which reads it as a number; on a `composed` chart each series additionally carries its own `type` and `axis`. Modifiers arrive already reconciled against the chart type, so an inapplicable flag is false. Unlike an artifact the event **is** the chart — there are no bytes behind it, so the bridge needs no capture step and passes it straight through. The payload is normalized agents-side before emission (bounded to 6 series / 200 rows, numbers coerced, rows projected to `x_key` + series keys) so nothing else a model put in a row reaches the wire. Lands in `raw_events`, so the UI's timeline reducer rebuilds the chart block at its log position on reload and reconnection. Colors are absent by design — the UI assigns them from the viewer's theme. |
| `WORKFLOW_BUILD` | `WorkflowBuildEvent` | A **card event** of [a workflow an agent builds](../flows/workflows.md#workflows-an-agent-builds): `{buildId, workflowId?, stage: asking\|planning\|building\|checking\|approving\|done\|failed, log?: {ts, text≤300}, graph?: {nodes: [{id, kind, label, uses?: {cron?, everySeconds?, runAt?, tool?, model?, host?}}], edges: [{source, target, branch?}]}, progress: 0..1, existing?: true, test?: {stepId, status: running\|passed\|failed}}`. Many per build; `test` while the agent tries one step; `buildId` is the run id, `<run id>:2` for the answer's second build; `graph` only when it changed, a node's `uses` what the step works with (never its arguments, a recipient or the rest of an address: the event is saved and shared with the answer); `existing` while the build changes a workflow the user already saved. See [Card events](#card-events-plan-50-r10) |
| `WORKFLOW_DRAFT` | `WorkflowDraftEvent` | The build's outcome card event: `{buildId, workflowId, name, steps, issues: [{nodeId?, path, message, severity}] (≤50), assumptions (≤10 × 300 chars), summary, status: done\|finished_with_issues\|stopped, existing?: true, approval?: waiting\|approved\|declined\|not_asked, live?, nextRun?, needs?: [sentence]}`. Once when the user is asked (`waiting`) and again with what came of it: the later one of a `buildId` replaces the earlier. No `approval` on answers from before the one approval |
| `RESEARCH_PROGRESS` | `ResearchProgressEvent` | A **card event** of Deep Research (plan 06): `{researchId, documentPath?, title?, stage: searching\|reading\|writing\|done\|failed, log?: {ts, text≤300, kind: plan\|search\|read\|note\|write\|budget\|error}, plan?: {questions: [{id, text, status: pending\|active\|done\|skipped}] (≤6), note?}, counters: {sources, toolCalls, elapsedS, outputTokens}, limits: {sources, toolCalls, seconds, outputTokens}, mode: research\|deep (the run's mode, from its command), searchSource?: {kind: mcp\|native, name} (what the run searches with: the user's MCP server, or the model provider's own search), exhaustedBy?: sources\|tool_calls\|time\|tokens, progress: 0..1}`. Only from the research's start (the user started the plan) — never during the questions and the plan proposal before it — then at every stage, plan and gathering step; log-only updates at most every 2 s. `plan` only when it changed. The bridge registers `documentPath` as a presented document (`REPORT_CARD_EVENTS`), so the report is captured even when the run is stopped. See [deep-research](../flows/deep-research.md) |
| `RESEARCH_REPORT` | `ResearchReportEvent` | The research's outcome card event: `{researchId, documentPath, title, gist≤400, sourceCount, citedCount, citedIds (≤200, the cited source ids in order of first citation in the report), openQuestions (≤10 × 200), status: done\|partial\|stopped, exhaustedBy?}`. Once per research (by `research_finish`, the agent ending with a written report, or the hard stop) |
| `PAGE_STARTED` | `PageStartedEvent` | A **card event** of `start_page`: `{folder, title}`. The agent began a live page; `folder` is its slug, and the `PAGE_READY` of the same folder completes the card ([live-pages](../flows/live-pages.md)). |
| `PAGE_READY` | `PageReadyEvent` | A **card event** of `present_page`, or of the run's end for a page that changed and was not presented: `{folder, title, versionId, version, files: [{path, size, kind}] (≤200), inputs: [{path, size, kind}] (≤200), totalBytes}`. Paths are in the page's tree (`output/naxos/index.html`, `input/IMG_01.jpg`), the page itself first; `kind` is page\|style\|script\|image\|video\|audio\|sheet\|document\|other. The same folder presented again after a change is a new event with `version` + 1. |
| `BRIDGE_RUN_EXPIRED` | `{reason: "pause_timeout", seconds}` | **Bridge-synthesized**: appended by the run manager's pause watchdog before it cancels a run that waited on the user longer than its command's `pause-minutes` (plan 06: `/research`, 30 min). The UI shows the run's card as expired ("send again") |
| `BRIDGE_HITL_RESOLVED` | `{interrupt_id, decision, reason, decisions, answers?}` | **Bridge-synthesized** (never emitted by the agents service): appended to the event log when `/resume` is accepted, so resolution state survives reloads. The client reducer flips the matching approval's status on it. `answers` (the resume's `value.answers`) is present when an `ask_user` panel was answered, so the answered panel survives a reload. |
| `workflow.run` | `{workflowId, versionNo, resumed, mode, snapshotId, startAt, stopAt}` | **Workflow runs only**, right after `RUN_STARTED` of every leg: which workflow and pinned version is running, and whether this leg is a resume. `mode` is `live` \| `test` (plan 50 R7); a test run has `versionNo: null`, the draft `snapshotId`, and the steps it entered at / ends after (`null` when none) |
| `workflow.node_input` | `{config, iteration, skipped?, pinned?}` | **Workflow runs only**, after a node's `STEP_STARTED`: its config with templates resolved (`null` when resolving failed) and the execution count. A turned-off step (`settings.disabled`) sends `config: null, skipped: true`; a pinned step in a test run sends `config: null, pinned: true` |
| `workflow.node_retry` | `{attempt, nextAttempt, error, delaySeconds}` | **Workflow runs only** (plan 50 R6), inside a node's bracket: try `attempt` failed with `error: {code, message}` and the step runs again after `delaySeconds` (`settings.retry`); the step's own events of the next try follow on the same `executionId` |
| `workflow.node_output` | `{output, branch, durationMs, error, attempt, skipped, handled, pinned}` | **Workflow runs only**, closes a node's own events: its output and taken branch, or `error: {code, message}` with `output: null` when it failed. `attempt` — the 1-based try that produced it (`null` when skipped); `skipped` — the step was turned off and `output` is the input it received; `handled` — `continue` / `error_path` when the step's `on_error` kept the run going (branch `error` for the error path), else `null`; `pinned` — `true` when a test run used the step's pinned output instead of running it (`output` is the pin, `attempt: null`), else `false` |
| `bridge.approval_decision` | `{decision, comment?}` | **Bridge-synthesized** into a workflow run's event log when a `waiting` run is resumed; carries the paused node's `workflow` block so the timeline places it on that node |
| `TASK_LAUNCHED` | `TaskLaunchedEvent` `{task_id, name, description}` | **Async sub-agents (plan 41).** A run started a background task (`start_async_task` returned). **Agents side:** the normalizer emits it as a `CUSTOM` event (`name` + `value`) when the launch's ToolMessage arrives and its text carries `task_id: <id>`; `name` is the call's `subagent_type`, `description` its `description` arg (a `/resume` stream learns a gated launch's args through `seed_pending_tasks`). Once per call id, across the run's streams (`_RunMemory.launched`). No tool card opens for a launch; a launch that failed (error result, or no task id in it) is shown instead as an ordinary `start_async_task` tool call ending in error. The UI folds it into a `task_ref` block ("Started task") at the log position, linked to the task's node in the conversation's task tree — the block carries no status of its own. The UI also accepts it as a bare `{"type": "TASK_LAUNCHED", task_id, …}` event; deduplicated by `task_id` (a resume replays the launch) |
| `USER_INTERJECTION` | `UserInterjectionEvent` `{text, queued_at?}` | **Steering (SSE plan phase 5).** A message the user sent while the run worked, read at its next step. **Agents side:** `SteeringMiddleware` (`harness/middlewares/steering.py`, main agent of an interactive run only) adds it before a model call as a `HumanMessage` with `additional_kwargs.lc_source == "user_interjection"` (an `updates` chunk of its `before_model` node); the normalizer emits this `CUSTOM` event for it and never reads it as a task notification. Folded into a `user_interjection` block (`UserInterjectionBlockView`: the user's bubble, smaller, inside the answer, labelled "You, while it worked"), persisted with the run's `raw_events`. Same dual shape as `TASK_LAUNCHED`; top-level only |
| `TASK_SETTLED_INLINE` | `TaskSettledInlineEvent` `{task_id, name, status, text?}` | **Async sub-agents (plan 41).** A task's result was pulled into this busy run instead of waking the orchestrator with a run of its own. **Agents side:** deepagents' `AsyncSubAgentMiddleware` adds a notification message to the running agent's state (an `updates` chunk of its `before_agent` / `before_model` / `after_model` node); the normalizer reads its `TaskEvent` from `additional_kwargs.lc_data` when `lc_source == "async_subagent"` (else the deprecated `deepagents_notification` key) and emits a `CUSTOM` event: `name` = `agent_name`, `status` mapped onto the settled `TaskStatus` (`success`, `error`, `cancelled`; `timeout` → `error`), `text` = the report of one that succeeded, read back from the notification (`notification.report_of`; absent otherwise, and removed from share snapshots). A `waiting` notification is not announced, nor is a `before_agent` rewrite of the run's own input (a message already in state, with an id). Once per `(task_id, run_id, status)` per stream. The notification itself is **never** rendered as user text (a non-AI message produces no `TEXT_MESSAGE_*`). Folded into a `task_settled` block, one per report: the "Received report from Researcher" row, persisted with the run's `raw_events`. Same dual shape and dedupe as `TASK_LAUNCHED` |
| `TASK_MESSAGE` | `TaskMessageEvent` `{message_id, task_id, name, sender, text, needs_reply}` | **A task and its parent talk (plan 56).** A message reached this run from the other side: in a top-level run always from a sub-agent (`sender: "subagent"`), in a task's own stream from its parent (`"parent"`) or from a sub-agent of its own. `task_id` and `name` are the sub-agent's of the pair. Reported where the run read it, once per `message_id` (a resumed run reads its conversation again); the UI folds it into an `agent_message` block |
| `bridge.events_truncated` | `{maxEvents}` | **Bridge-synthesized**, once, when a workflow run hits `WORKFLOW_RUN_MAX_EVENTS`; afterwards only `RUN_*` and `HITL_INTERRUPT` are stored |

#### `PlanSnapshot`

```json
{
  "items": [
    { "content": "Research the topic", "status": "completed" },
    { "content": "Write the report",   "status": "in_progress" },
    { "content": "Send email",          "status": "pending" }
  ],
  "updated_at": 1234567890000,
  "metadata": null
}
```

`status` is a three-value enum: `"pending"`, `"in_progress"`, `"completed"`.

#### Legacy: `TaskSubAgentEvent`, `SubAgentEvent`

The blocking `task` path's payloads — `{task_id, subagent_type, description}` for a delegation, and `{task_id, namespace, event}` wrapping each event a sub-agent emitted — are no longer produced (plan 41's cut-over); the models were removed from `harness/agui/events.py`. Their shape is kept here because stored `raw_events` of older answers still carry them and the UI still folds them.

#### `TokenUsageEvent`

```json
{
  "input_tokens": 5300,
  "output_tokens": 7,
  "total_tokens": 5307,
  "input_token_details": { "cache_read": 0 },
  "output_token_details": { "reasoning": 0 },
  "message_id": "lc_run--...",
  "model": "gpt-4.1",
  "latency_ms": 2140,
  "finish_reason": "stop",
  "truncated": false,
  "ttft_ms": 610
}
```

Emitted once per **settled** `AIMessage` (read from `updates`-mode `usage_metadata` in `_usage()`), for the run's agent — a background task's arrive in its own event stream and are booked when the task settles ([async-subagents](../flows/async-subagents.md)). The bridge sums input/output across the whole run (all model calls + resume legs), deduping by `message_id`, and persists the totals on `messages.input_tokens` / `messages.output_tokens`, and derives per call the cost, `truncated_calls` and the speed figures (`ttft_ms`, `gen_ms = latency_ms − ttft_ms`, `gen_output_tokens`) — see [usage-analytics](../flows/usage-analytics.md). The reply's usage card and the Usage tab render them.

`ttft_ms` and `latency_ms` share one start: `UsageMetricsMiddleware` opens a `first_token_scope()` (a mutable record in a `ContextVar`) around `handler(request)`, and `FirstTokenCallback` — added to the deep agent's run config by `DeepAgent._stream_config()` — stamps that record on the first chunk with text or a tool-call fragment. Under `RetryOnRateLimitMiddleware` (outermost), both time only the attempt that answered, never a 429 wait.

#### `ToolUsageEvent`

```json
{
  "tool_call_id": "call_abc123",
  "tool_name": "web_search",
  "duration_ms": 1830,
  "status": "ok",
  "output_chars": 5240
}
```

One per settled tool call; `tool_name` is capped at 200 characters. A connector's tool also has `mcp_key`, its `server/tool` in the server's own names (`gmail/send_message`). A malformed `mx_tool_metrics` stamp is logged (`tool_usage_skipped`) and dropped — telemetry never breaks the stream.

#### `HITLInterruptEvent`

```json
{
  "thread_id": "checkpoint-thread-uuid (branch-scoped LangGraph thread)",
  "interrupt": { "id": "<langgraph-interrupt-id>", "value": { "action_requests": [...], "review_configs": [...] } },
  "metadata": {}
}
```

When the LangGraph graph hits an `__interrupt__` node, no other events from that chunk are emitted — the HITL event is the entire output of that update cycle.

**Dedup contract:** `thread_id` is the branch-scoped LangGraph checkpoint thread (`checkpoint_thread_id`) — every HITL within a run shares it (and it is shared across the whole branch), so it is **not** a unique identifier. The bridge and UI dedupe by `interrupt.id`, which is the LangGraph interrupt's unique id captured at the normalizer. Using `thread_id` as a dedup key silently drops every interrupt after the first; this is the bug fix that switched the chain to `interrupt.id`.

**Interrupt value shape (LangChain HITL middleware):** `value` is a serialized `HITLRequest` — `{"action_requests": [<one per pending tool call>], "review_configs": [...]}`. The agents-side `/resume` endpoint reads `action_requests` length from the checkpoint snapshot (not from the wire event) to size the resume `Command(resume={"decisions": [...]})` so its length matches what the middleware expects.

`review_configs[i].allowed_decisions` may end with one entry `allow_for_chat:<tool key>`: that action's tool may be allowed for the whole chat ([tool-harness](tool-harness.md#allowed-for-this-chat)). A client offers "Allow for this chat" only when **every** action has that entry with the same key, and shows the key nowhere. An approval without it has no such button.

**Interrupt value shape (`ask_user`):** the agent's `ask_user` tool pauses with its own value, forwarded unchanged as `interrupt.value`:

```json
{"type": "ask_user", "questions": [{"id": "q1", "question": "Which period?", "options": ["Q3 2025", "Q4 2025"], "multiple": false}]}
```

1–3 questions, ids `q1..qN` in order, 0–6 suggested `options` (empty = an open question; there is never an "Other" option — the panel always offers free text). The tool call itself emits no `TOOL_CALL_*` events. The UI resumes through the same `POST …/resume`: `decision: "approve"` with `value: {"answers": [{"id": "q1", "selected": ["Q3 2025"], "text": ""}]}` (a question left out is unanswered), or `decision: "reject"` to skip. The agents `/resume` endpoint recognises the pause by `type`, validates the answers (unknown id → 422) and resumes with `Command(resume={"answers": [...], "skipped": bool})`; the tool turns that into its result text for the model.

---

### Card events (plan 50 R10)

A tool or middleware may emit a validated custom event by writing `{"mx_card_event": {"name", "value"}}` to LangGraph's stream writer (`harness/agui/cards.write_card_event`). The normalizer's `_on_custom` reads it (`read_card_event`), validates `value` against the model registered for `name` (`register_card_event`; unknown names and invalid values are dropped with a warning that names only the event) and emits `CUSTOM {name, value}` — camelCase, `None` fields left out. Tools registered with `register_card_tools` (the seven workflow tools, Deep Research's `research_clarify` / `research_plan` / `research_note` / `research_finish`) draw **no tool card**: their `TOOL_CALL_*` events are suppressed, their cards are the events they write. The bridge needs nothing new: every CUSTOM event is kept in `messages.raw_events` and replayed with the answer, so the build card rebuilds from the log on reload (the last `WORKFLOW_BUILD` is the card's state; `WORKFLOW_DRAFT` is the tile). A build the user stopped has no `WORKFLOW_DRAFT`; the UI reads "stopped" from the run's own status. A build that ends with `stage: "done"` and no `WORKFLOW_DRAFT` answered in chat without building (not a failure); `failed` is kept for real errors (a tool error, the store down, a limit before any draft).

---

## Phase 2 — AGUIEmitter

`AGUIEmitter` is a stateless builder: every method returns its AG-UI event as a JSON-ready **dict** (`Event`; `thought()` returns its three). Nothing is encoded until the edge.

```python
emitter = AGUIEmitter()
event = emitter.tool_call_start(tool_call_id, name)   # {"type": "TOOL_CALL_START", ..., "namespace": None}
frame: bytes = encode(event)                          # b'data: {...}\n\n'
send(writer, emitter.thought("**Plan**\n\nLook it up."))  # a LangGraph node: one SSE frame per event
```

**`event()`** — every method goes through it: it stamps `timestamp` (epoch ms) when the `ag_ui` model has none, dumps the model as the wire dict (camelCase, nulls dropped) and adds the top-level `namespace` (`None` for every event a deep agent's normalizer emits; stored answers from before plan 41 may name a sub-agent there). `custom(name, value)` does the same for a `CUSTOM` event, dumping a Pydantic value model first.

**`encode(event) -> bytes`** — the SSE frame (`data: {json}\n\n`, non-ASCII kept). `AGUIStreamNormalizer.handle_chunk` encodes its events once, so `BaseAgent.astream` still yields bytes; every other caller encodes at its own edge (`utils/checkpointer.py`, `LangGraphAgent._pending_frames`, the workflow runner).

**`send(writer, events)`** — writes an event, or a list of them, to a LangGraph stream writer as SSE frames: how the LangGraph agents' nodes and the workflow nodes stream in `custom` mode. A node that writes an event dict as is still works: `BaseAgent.astream` recognises emitter events (`is_agui_events`: a dict whose `type` is an AG-UI event type, or a non-empty list of them) and encodes them, instead of handing them to the normalizer, which would take a dict for an `updates` payload and drop it.

**Extra fields hook** — `_extra_fields()` returns fields stamped onto every event beside `namespace`. The base returns `{}`; `WorkflowEmitter` overrides it to stamp the workflow run envelope, so a node's own tool-call and text events carry it without any call site adding it.

---

## Workflow Runs

A workflow run ([workflows](../flows/workflows.md)) streams ordinary AG-UI frames from `POST /workflows/runs/stream` — not through the normalizer: the engine's `WorkflowNode` wrapper builds them with one `WorkflowEmitter` per node execution and writes them with `send(writer, …)`; the runner encodes its run-level events itself. Every frame carries a **run envelope**:

```json
"workflow": {"runId": "<run id>", "nodeId": "poll", "executionId": "poll#2", "parentExecutionId": "retry#1", "iteration": 2}
```

| Field | Meaning |
| --- | --- |
| `executionId` | `<nodeId>#<n>`, `n` = 1-based count of that node's executions in the run |
| `iteration` | That same `n` |
| `parentExecutionId` | The innermost active `loop` execution; `null` outside loops. Inside an `agent` step (plan 50 R9): the step's own execution |
| `agent` | Only on an `agent` step's forwarded events: `{agentId, name}` — their `executionId` is `<step>#<n>/agent` and `parentExecutionId` `<step>#<n>`. Forwarded: `TEXT_MESSAGE_*`, `THINKING_*`, `TOOL_CALL_*`, `CUSTOM` `TOKEN_USAGE` / `TOOL_USAGE` / `SOURCES` / `PLAN_SNAPSHOT`; never the agent's `RUN_*` or HITL frames |
| Run-level frames | `RUN_STARTED`, `workflow.run`, `CHECKPOINT_COMMITTED`, `RUN_FINISHED`, `RUN_ERROR`: `nodeId` and the rest `null` |

| Stream part | Frames |
| --- | --- |
| Leg start | `RUN_STARTED` → `CUSTOM workflow.run` |
| Each node | `STEP_STARTED` → `workflow.node_input` → own events (`TOOL_CALL_*`) → `workflow.node_output` → `STATE_DELTA` → `STEP_FINISHED`. A failure closes the bracket with `node_output.error` and no `STATE_DELTA`; a retried try adds `workflow.node_retry` before the next try's events; a turned-off step is `node_input {skipped}` → `node_output {skipped}` → `STATE_DELTA []` → `STEP_FINISHED`; a pinned step (test runs only) the same with `pinned` instead of `skipped` |
| Completed | `CHECKPOINT_COMMITTED` → `RUN_FINISHED {result: {status: "completed", output}}` |
| Paused | `CUSTOM HITL_INTERRUPT` (`metadata.source = "workflow.approval"`, `nodeId`, `executionId`; `interrupt.value.type = "workflow.approval"`, or `"workflow.agent_approval"` when an `agent` step's agent asks to use a tool — `{message, payload: {agent, actions[{name, args, description}]}, allowedDecisions, agentInterruptIds}`, answered by the same resume) → `CHECKPOINT_COMMITTED`; no `RUN_FINISHED`, the step stays open |
| Failed | `RUN_ERROR {message, code}` — `node_failed`, `step_limit`, `run_failed` |

The bridge does **not** coalesce workflow events: each is stored as-is in `workflow_run_events` with a bridge-assigned `seq` and the envelope ids lifted into columns (past `WORKFLOW_RUN_MAX_EVENT_BYTES` the payload becomes a truncation marker). The two `bridge.*` events in the custom table are the only ones it writes itself.

---

## Phase 3 — AGUIStreamNormalizer

The normalizer bridges the gap between LangGraph's raw stream format and the AG-UI event contract. A deep agent streams `["messages", "updates", "custom"]` without subgraphs (`custom`: what a tool wrote to the stream writer — a running command's output, as `TOOL_OUTPUT_DELTA`, and card events): every sub-agent is a background task on its own thread with a normalizer of its own, so one normalizer always speaks for one actor; a LangGraph agent with `stream_mode=["messages", "updates"]` goes through it too. Each chunk becomes 0..N event dicts, encoded once by `handle_chunk`.

### Envelope Unwrapping

Every LangGraph chunk is a sequence. `_unwrap()` scans for the first element matching a mode string (`"messages"` or `"updates"`), then extracts:

- **`mode`** — `"messages"` or `"updates"`
- **`payload`** — the element immediately after mode
- **`metadata`** — optional dict after payload

A `"messages"` payload is a `(msg, meta)` pair; the meta dict is taken from it. A bare dict chunk is an `updates` payload.

### Messages Mode (`"messages"`)

Used for streaming token-by-token output. The payload is a single message object.

**Summarization suppression.** deepagents/langchain compresses history via an internal LLM call. LangGraph streams that call's tokens on the `messages` channel (it carries no `nostream` tag), stamped `metadata.lc_source == "summarization"` on both the streamed chunks and the final aggregated message. That output is internal context bookkeeping — a `SESSION INTENT / SUMMARY / ARTIFACTS / NEXT STEPS` block — never the assistant's reply, so `_on_message` hands any chunk carrying that marker to `_on_summary_call`, which drops its text. What it keeps (plan 34): a `CONTEXT_COMPACTION {phase: started}` on the first such chunk, and one `TOKEN_USAGE {purpose: compaction}` per summary call (the chunks and the aggregated message share an id), so the compaction is visible and its cost booked.

```mermaid
flowchart TD
    A["messages chunk"] --> Z{"metadata.lc_source<br/>== summarization?"}
    Z -->|Yes| Y["_on_summary_call()<br/>(compaction start + usage only)"]
    Z -->|No| B["message_kind(msg)"]
    B -->|"tool"| C["_on_tool_result()"]
    B -->|"ai"| R["reasoning_parts() → stream each part<br/>(START on its first text, CONTENT per piece;<br/>a new part ENDs the one before)"]
    R --> D["message_text()"]
    D -->|empty| E["done"]
    D -->|non-empty| F["END the open thought<br/>(THINKING_START was sent once per phase)"]
    F --> G{"text message open<br/>for this model call?"}
    G -->|No| H["THINKING_END if a phase is open<br/>emit TEXT_MESSAGE_START"]
    G -->|Yes| I["skip"]
    H & I --> J["emit TEXT_MESSAGE_CHUNK(delta)<br/>mark the reply streamed"]
    B -->|"other"| L["done"]
```

**Reasoning summaries.** OpenAI never returns a reasoning model's reasoning (through the Responses API it is an encrypted item, sent back unread next turn), only — when asked — its own summary of it, in parts (`**Title**

body`). Every OpenAI reasoning model is built asking for it (`harness/models/providers/openai.py::reasoning_summary_kwargs`: `reasoning={"summary": REASONING_SUMMARY}` when the build goes through `build_chat_model`; which models reason: the model catalogue's `reasoning` fact; `REASONING_SUMMARY=off` asks for none). The normalizer streams each part as **one** thought (`reasoning_parts()`): `THINKING_TEXT_MESSAGE_START` when the part's first visible text arrives, a `THINKING_TEXT_MESSAGE_CONTENT` per streamed piece at once, and `_END` when the next part, the first text delta or the model call's final message in `updates` arrives. (It used to hold each part until it was complete, so a thought appeared as one block after a pause; the bridge now coalesces a thought's pieces into one stored event, and the UI grows one step from them — `fold.openThought`.) The final message then sends nothing again (`streamed` flag); on an updates-only stream it sends every part, before the message's text and tool calls. A thought is a markdown step in the same CoT as the tool calls, in order (a background task's, in its drill-down), filling in as it streams. Encrypted reasoning alone yields nothing.

**Every provider.** `message_text()` and `reasoning_parts()` read a message through LangChain's standard `content_blocks` (translated per `response_metadata["model_provider"]`, which every integration sets), falling back to the raw content list when a translator raises. Reply text is only `text` blocks — never reasoning or tool input; a bare string in a content list, as Gemini sends, is text. Reasoning is OpenAI summary parts, Anthropic and Bedrock thinking, Gemini thoughts and LangChain v1 `reasoning` blocks, plus `additional_kwargs["reasoning_content"]` (DeepSeek, xAI, Groq, Ollama), which the OpenAI translator skips. Tool calls come from `msg.tool_calls`, which every integration fills (`tool_calls()`).

`message_kind()` classifies messages by duck-typing — it checks for `tool_call_id` attribute, `role`, `type`, and class name substrings to identify `ToolMessage`, `AIMessage`, or unknown.

### Updates Mode (`"updates"`)

Used for structured node snapshot output. The payload is a dict keyed by node name. This mode provides tool call intent (args included) and full message content, but individual tokens are not available.

```mermaid
flowchart TD
    A["updates chunk"] --> B{__interrupt__ key?}
    B -->|Yes| C["emit HITL_INTERRUPT<br/>return immediately"]
    B -->|No| D["walk node updates"]
    D --> G{"todos" key in update?}
    G -->|Yes| H["fingerprint check<br/>if changed → emit PLAN_SNAPSHOT"]
    D --> I["process messages list"]
    I --> J["ToolMessage → _on_tool_result()"]
    I --> K["AIMessage → check tool_calls"]
    K --> L["write_todos → PLAN_SNAPSHOT + ignore"]
    K --> M2["start_async_task → remember args + ignore<br/>(its result → TASK_LAUNCHED)"]
    I --> M3["task notification (HumanMessage / dict)<br/>→ TASK_SETTLED_INLINE"]
    K --> N["streamed call → rest of its ARGS + TOOL_CALL_END<br/>other → TOOL_CALL_START + TOOL_CALL_ARGS + TOOL_CALL_END"]
    I --> O["AIMessage (model node) → its thoughts, then its text:<br/>TEXT_MESSAGE_CONTENT unless streamed,<br/>TEXT_MESSAGE_END, TOKEN_USAGE"]
```

**One text message per model call.** The model call's settled message in `updates` ends its text message: `TEXT_MESSAGE_CONTENT` with the whole text only when no chunk streamed over `messages` (an updates-only stream), then `TEXT_MESSAGE_END`, and the reply state is dropped — the next model call opens its own `TEXT_MESSAGE_START`. A middleware node (`Name.hook`, e.g. `HumanInTheLoopMiddleware.after_model` on a resume) re-emits a message the model node already sent: only its tool calls can be new, so its text, thoughts and usage are skipped.

### Streamed tool-call arguments

A deep agent's tool card opens while the model is still writing the call, so a big `write_file` shows its text as it is written instead of all at once at the end. `_on_tool_call_chunks()` reads each `messages` chunk's `AIMessageChunk.tool_call_chunks` (`index`, `id`, `name`, `args` fragment), keyed by `index` (one per parallel call; a chunk with no index is keyed by its id, a bare fragment joins the last call):

| Step | Events |
| --- | --- |
| The call's id and name are known | the open reasoning part ends (`THINKING_TEXT_MESSAGE_END`), the open reply text ends (`TEXT_MESSAGE_END`, `_reply.ended`), then `TOOL_CALL_START`. Fragments that came before are held |
| Each fragment | appended to `pending`; sent as one `TOOL_CALL_ARGS` (`tool_call_args_delta`, the raw text) once **80 ms** passed since the last one or **2048 chars** are held, whichever first (`_ARGS_FLUSH_SECONDS` / `_ARGS_FLUSH_CHARS`) — one event per token would flood the run's Redis event log. There is no timer: a pause in the stream sends the held text with the next chunk or at the settle |
| The next call's first fragment arrives | `_end_written_calls()`: what is held of every call before it, and its `TOOL_CALL_END` when its text is a whole JSON object. A written file does not wait for the ones after it; calls a provider interleaves stay open until they are whole |
| The model call settles (`updates`, model node) | `_settle_streamed_calls()`: the held rest as one `TOOL_CALL_ARGS`, then `TOOL_CALL_END` (not again for a call that has it). The settled `tool_calls` entry for that id is **not** sent again (`_started_tools`) |

**`use_tool` is never sent.** A model reaches most tools through that envelope ([tools on demand](tool-harness.md#phase-3b--what-the-model-is-shown-tools-on-demand-plan-59)). The card starts once the name of the tool inside it has streamed, under that name, and its arguments stream as the tool's own (`StreamedEnvelope` cuts them out of the envelope). Only the usual order is read, the name first and the arguments as an object; anything else goes out whole when the call settles. The result of `load_tools` is sent empty (it holds definitions, which are for the model), and `discover_tools`' is `{"found": [{"id", "title", "builtin", "tools"}]}`: what was looked at and how many tools each has.

Edge cases, all settled from the final `AIMessage.tool_calls`:

- **One-chunk provider** (the whole call in one chunk): START at once, its args go out at the settle — the same three events.
- **Nothing streamed** (a call without arguments): the settled args as one delta (`{}`).
- **Streamed text ≠ settled args** (a provider that repaired the JSON): `TOOL_CALL_START` again plus the settled args whole — the UI resets a call's arguments on a repeated START. The same when the call already had its END.
- **A streamed call that never settles** (its arguments could not be read, so LangChain listed it as invalid): `TOOL_CALL_END` + an errored `TOOL_CALL_RESULT`, so its card does not stay open.
- **Special tools** (`write_todos`, `present_artifact`, `render_chart`, `ask_user`, `start_async_task`) never open a streamed card; they keep their own event from the settled call. Two of them are drafted meanwhile, see below.
- **A call that arrived cut** (`mx_cut_calls`, see `WholeCallsMiddleware` in [the agents reference](agents-service-reference.md#15-middlewares)): its card gets what arrived and then an errored result; half a plan, file card or chart is never shown.
- **Only the agent's model node** (`langgraph_node == "model"`, or no node in the metadata) opens cards: a model called inside a tool streams on `messages` too, and its tool calls are not the agent's.

A call whose arguments were not streamed (an updates-only stream, a resume's re-emitted message) gets `TOOL_CALL_START`, one `TOOL_CALL_ARGS` with the whole arguments, and `TOOL_CALL_END` at the settle. Either way `TOOL_CALL_END` means "arguments complete" and comes **before** the result. A sub-agent is a background task with its own normalizer, so its streamed calls land in its own event stream unchanged.

**How finely a provider streams.** Anthropic holds each argument back until it is complete unless the tool says `eager_input_streaming`, so our adapter says it for every tool of ours (`EagerToolsChatAnthropic`, `harness/models/providers/anthropic.py`; never on the server-side web search). OpenAI streams argument pieces by itself. Google's integration hands over each call whole. xAI and OpenAI-compatible servers give what they give.

### Calls without a card (`TOOL_DRAFT`)

Starting three sub-agents would be a silence until all three are written: `start_async_task` shows only its `TASK_LAUNCHED`, `render_chart` only its `RENDER_CHART`. So while the model writes such a call the normalizer sends `TOOL_DRAFT`, one series per `toolCallId`:

- the first when the call's id and name are known (`text` may be empty), then at most one per **150 ms**, and only when `text` changed. Past 4,000 characters nothing changes any more;
- the last has `done: true` and comes right before the tool's own event (`TASK_LAUNCHED`, or the errored tool card of a start that failed; `RENDER_CHART`), or when the call will not come: it never settled, it was cut, an approval is asked (before `HITL_INTERRUPT`) or the stream ended (`finish()`). A **stopped** run is cut off without it: a client drops its drafts when the run ends.

The bridge relays it and never stores it, and a client that does not know it ignores it. In a sub-agent's own stream it works the same. A workflow's agent step does not forward it.

### Stream State

| State | Holds |
| --- | --- |
| `_reply` (`_Reply`) | `started` (`TEXT_MESSAGE_START` sent for this model call), `streamed` (chunks came over `messages`), `ended` (`TEXT_MESSAGE_END` sent early because a tool call began streaming after the text) |
| `_streamed` (`_StreamedCall` by chunk index) | the current model call's streaming tool calls: id, name, `started`, `skipped` (a special tool or an id already shown), every fragment so far (`text`) and the ones not yet sent (`pending`) |
| `_thought` (`_Thought`) | the summary part being streamed (`part`, `sent` = its START is out and its END not yet), `streamed` (this model call's parts came over `messages`), `open` (`THINKING_START` sent, `THINKING_END` not yet) |

`THINKING_START` goes out before the first thought since the last reply; the phase spans every thought and tool call until the next reply, whose `TEXT_MESSAGE_START` is preceded by `THINKING_END`. A phase no reply follows (a HITL pause, a run that ends on tool calls) is left open — the UI closes it with the run.

### Tool Call Correlation

Tool calls span both modes: the arguments stream over `messages` (`tool_call_chunks`, see below) and settle in the `updates` chunk (the `AIMessage.tool_calls` list), and the result arrives as the subsequent `ToolMessage`. Five sets track state to prevent double-emission:

| Set | Purpose |
| --- | --- |
| `_started_tools` | `TOOL_CALL_START` emitted (dedup guard: a settled call already streamed is not sent again) |
| `_ended_tools` | `TOOL_CALL_END` emitted: the arguments are complete |
| `_open_tools` | Waiting for a matching `ToolMessage` result |
| `_finished_tools` | `TOOL_CALL_RESULT` emitted (dedup guard) |
| `_silent_tools` | A special tool (Phase 4): its result message is expected but discarded |

`_on_tool_result()` routes a `ToolMessage`: a background-task start/update → `TASK_LAUNCHED`; a silent call is consumed with no events — including no `TOOL_USAGE`; an open card closes with `TOOL_CALL_RESULT` (→ `TOOL_CALL_END` only if its arguments never ended) → `TOOL_USAGE` → `SOURCES` (`TOOL_USAGE` only when the message carries an `mx_tool_metrics` stamp, `SOURCES` only with an `mx_sources` stamp; a malformed stamp is logged and dropped, `_tool_usage()` / `_sources_event()`).

---

## Phase 4 — Special Tool Handling

These tool names break the standard start/args/result/end lifecycle. Each has a handler in the normalizer's `_special_tools` table, called with the call (`_Call`: id, name, args, metadata); the call's id then goes into `_silent_tools`, so its result is never a tool card.

| Tool | Event | Handler |
| --- | --- | --- |
| `write_todos` | `PLAN_SNAPSHOT` (deduplicated) | `_plan_call` |
| `present_artifact` | `PRESENT_ARTIFACT` | `_present_artifact_call` |
| `render_chart` | `RENDER_CHART` (payload normalized by `normalize_chart_payload`) | `_render_chart_call` |
| `ask_user` | nothing: its interrupt is the event | `_ask_user_call` |
| `start_async_task` | `TASK_LAUNCHED` on its result | `_async_task_call` |

### `write_todos` — Plan Snapshot

The `write_todos` tool is called by the agent's internal planning system to update its task list. Its `ToolMessage` result has no meaning to the client; only the `PlanSnapshot` matters.

`_plan()` fingerprints the todos (a stable `json.dumps` with `sort_keys=True`) and emits `PLAN_SNAPSHOT` only when the fingerprint changed (LangGraph replays the same AIMessage). The `"todos"` key inside a node update goes through the same `_plan()`, so only one `PLAN_SNAPSHOT` is emitted however often LangGraph replays the state.

### `start_async_task` — Background Task (plan 41)

`start_async_task` (deepagents' async sub-agent tool) returns at once with `Launched async subagent. task_id: <id>`; the task runs on its own thread and streams on its own channel, never inside this run.

1. On the call: `{name, description, args, action}` is kept in `_async_calls[tool_call_id]` and the id goes into `_silent_tools` — no `TOOL_CALL_START`.
2. On its ToolMessage (from `messages` or `updates`, recognised by call id or by tool name): `TASK_LAUNCHED {task_id, name, description}`, once per call id for the whole run.
3. A failed launch (error status, or no task id in the text) emits the full tool lifecycle instead — start, args, result with `error: true`, end — so the failure is visible.

`message_agent`, `check_subagent`, `cancel_async_task` and `list_async_tasks` keep the ordinary tool lifecycle; a `message_agent` that made a finished task go on is also a `TASK_LAUNCHED` with `action: "update"`. A `/resume` stream learns a gated start's arguments from the paused checkpoint (`seed_pending_tasks`), and the run memory (`_RUNS`, one `_RunMemory` per `run_id`, released by `release_run_memory` when a run ends not paused) keeps a replayed result from being announced twice. There is no `task` tool any more: a call to it — only possible in a run paused before plan 41's cut-over — is answered by LangGraph with an error result and shown as an ordinary errored tool call.

### `__interrupt__` — HITL

`__interrupt__` is a LangGraph built-in — it appears as a key in the updates payload when the graph's execution is paused. The normalizer treats HITL as a pre-emption: when `__interrupt__` is present in a payload dict, all other node updates in that dict are ignored.

The interrupt value is normalized to `{"id": ..., "value": ...}` if the raw value has attributes (LangGraph `Interrupt` object); otherwise it is passed through as-is.

---

## Phase 5 — No Nested Streams (retired)

Until plan 41's cut-over a deep agent streamed with `subgraphs=True`, its blocking `task` sub-agents ran inside its graph, and the normalizer bound each sub-agent's LangGraph namespace to its `task` call and wrapped its events in `SUBAGENT_EVENT`. All of that is gone: every sub-agent is a background task running on its own thread, whose events reach the UI through the task drill-down ([async-subagents](../flows/async-subagents.md)). Answers recorded before the cut-over keep their wrapped events in `raw_events`; the bridge (Phase 6) and the UI (Phase 8) still read them.

---

## Phase 6 — Bridge Log Keeping

The dialogue bridge parses frames via `parse_sse_bytes()` (`utils/sse.py`) and feeds each event to `InferenceRunRuntime.apply_event()`. Its primary output is the **event log**: every event gets a monotonic `seq` stamp and is appended to `raw_events` — the durable per-run log that the client replays into the rendered timeline and that `_finish_run` persists onto the `MessageTable` row. The chunk's stamped events are then published as one `{"type":"events"}` delta frame to the Redis stream.

`parse_sse_bytes(buffer, chunk)` accumulates bytes into a string buffer, splits on `\n\n` (SSE frame boundary), parses lines starting with `data:`, JSON-decodes each payload, and filters to dicts that have a `"type"` field. The unparsed remainder is returned as the new buffer.

**Log coalescing** (`_append_raw` / `_coalesce_key`): consecutive `TEXT_MESSAGE_CHUNK`/`TEXT_MESSAGE_CONTENT` (same `messageId` + namespace) and `TOOL_CALL_ARGS` (same `toolCallId`) merge into one stored event with a concatenated `delta`, keeping the `seq` of the last merged wire event and gaining `timestampEnd`. `THINKING_TEXT_MESSAGE_CONTENT` pieces merge the same way: every thought is bracketed by its START and END, so consecutive pieces are always one thought. `SUBAGENT_EVENT` envelopes (older answers) merge one level down when they share a `task_id`. `TOOL_CALL_RESULT` content is truncated at `settings.inference.tool_result_max_chars` with a `"truncated": true` flag — except for image results, which the agents service has already bounded (see **Image results** below). Note this runs *before* the event is published, so it caps the live stream as well as what is stored.

Alongside the log, `apply_event()` maintains a few flat aggregates used for previews / search / voice / export and the pause decision — never for the timeline. Plan and sub-agent state are **not** aggregated: they are reconstructed by the UI from the `PLAN_SNAPSHOT` entries (and, in answers recorded before plan 41's cut-over, the `TASK_SUBAGENT` / `SUBAGENT_EVENT` entries) in `raw_events`, so the bridge keeps no `self.plan`/`self.subagents` and no `messages.plan`/`messages.subagents` columns.

```mermaid
flowchart TD
    A["apply_event(event)"] --> S["seq-stamp event<br/>(+ truncate TOOL_CALL_RESULT)"]
    S --> B{event.type}
    B -->|"CUSTOM"| C{event.name}
    C -->|"SUBAGENT_EVENT"| F["if inner is HITL_INTERRUPT:<br/>register_interrupt(inner.value)<br/>elif inner is TOKEN_USAGE:<br/>_accumulate_usage(inner.value, main_agent=False)<br/>elif inner is TOOL_USAGE:<br/>_accumulate_tool_usage(inner.value, main_agent=False)"]
    C -->|"HITL_INTERRUPT"| H["register_interrupt(value)<br/>(also settles first_token_ms as None<br/>if no text was seen yet)"]
    C -->|"TOKEN_USAGE"| N["_accumulate_usage(value, main_agent=True)<br/>(only the main agent moves the context snapshot;<br/>_call_metrics: cost, truncation, ttft / gen)"]
    C -->|"TOOL_USAGE"| TU["_accumulate_tool_usage(value, main_agent=True)<br/>(dedupe by tool_call_id → tool_groups)"]
    C -->|"CHECKPOINT_COMMITTED"| CC["capture checkpoint_id<br/>(persisted by _finish_run)"]
    B -->|"THINKING_START"| I["thinking_start = perf_counter()<br/>thinking_end = 0.0"]
    B -->|"THINKING_TEXT_MESSAGE_CONTENT"| J["thoughts.append(delta)"]
    B -->|"TOOL_CALL_START"| K["thoughts.append('[tool] {name}')"]
    B -->|"THINKING_END"| L["thinking_end = perf_counter()"]
    B -->|"TEXT_MESSAGE_CHUNK<br/>or TEXT_MESSAGE_CONTENT"| M["content += delta<br/>_note_first_text(delta) → first_token_ms (once)<br/>if not closed_thinking:<br/>  closed_thinking=True<br/>  thinking_end = perf_counter()"]
    B & C --> Z["_append_raw(event)<br/>(coalesced log append)"]
```

**Usage accumulation** (plan 33 / 41): `TOKEN_USAGE` and `TOOL_USAGE` are folded once each — by `message_id` and `tool_call_id` — into run totals and `(scope, agent, model)` / `(scope, agent, tool)` groups; a call first seen bare and then wrapped in `SUBAGENT_EVENT` (a legacy, pre-cut-over stream) moves to its sub-agent (`_book_once`); a background task's spend is booked when the task settles ([async-subagents](../flows/async-subagents.md)). `_finish_run` books them (see [usage-analytics](../flows/usage-analytics.md)).

**First token** is measured by the bridge itself, not reported by the agents: `first_token_ms` is the time from the runtime's creation (the run task's start, monotonic clock) to the first non-empty top-level text delta — a sub-agent's text arrives wrapped and never counts. It is settled once; a `HITL_INTERRUPT` registered before any text settles it as `None` (the wait was the human's).

`thinking_duration_seconds()` computes the elapsed time from `first_event_ts` (or `thinking_start`) to `thinking_end` (or now). This value is stored on the `MessageTable` row as `thinkingTime` and used as the fallback duration label on legacy timelines.

`pending_interrupt_ids` (exposed as the `pending_interrupts` count) is what the inference manager inspects after the upstream `/stream` call ends to decide whether the run is genuinely terminal or paused on a HITL checkpoint. It is a set of **interrupt identities** keyed by `interrupt.id`, never a bare counter: a sub-agent interrupt is delivered twice (top-level `HITL_INTERRUPT` with namespace metadata + the same event wrapped in `SUBAGENT_EVENT`), so `register_interrupt` makes the second envelope a no-op, and each resume round-trip (see below) removes exactly one identity — the payload's `interrupt_id`, or the oldest pending entry as a fallback. A counter here double-counts every sub-agent pause, drifts upward across resume legs, and leaves the bridge waiting for a resume after the run has actually finished.

---


## Image results

A tool that returns an image (`read_file` on a PNG) hands back content blocks
carrying the whole file as base64. The **model** needs that. The event stream
does not: it is persisted twice — the Redis event log and the message row — so
the emitter replaces each image block with a thumbnail before emitting.

```json
[{"type": "image",
  "mime_type": "image/jpeg",
  "preview_base64": "…",
  "bytes": 184320,
  "omitted": false}]
```

`base64` is **dropped**, not renamed: nothing downstream should ever see the
original, and a distinct key makes that unmistakable. `bytes` is the original
size, so the UI can caption it honestly.

Bounded by `AGUI_IMAGE_PREVIEW_MAX_EDGE` (512 px) and
`AGUI_IMAGE_PREVIEW_MAX_BYTES` (48 KB). Over the ceiling — or undecodable, or
Pillow missing — the block is marked `omitted` and the UI says so rather than
rendering a broken image. A representative screenshot shrinks from ~146,000
payload chars to ~10,000.

**An MCP tool's images are multimodal, end to end.** The adapter keeps a
result's non-text blocks in the `ToolMessage` artifact, which the model never
reads. `utils.mcp_sessions._readable_result` turns every image (an image block,
or a resource holding an `image/*` blob) into an **image content block** in the
message content — the shape `view_image` returns — through
`utils.mcp_images.model_image_blocks` (≤ 2048 px on the long side, converted
when a model cannot read the format, refused past `VIEW_IMAGE_MAX_BYTES`, an
unreadable one named in the text). The artifact keeps only each image's card
thumbnail, never a second full copy.

- **Every image is saved**, and the model is shown at most
  `TOOL_RESULT_INLINE_IMAGES` (4) of one result: `ToolImagesMiddleware` writes
  each under `/large_tool_results/images/<call>/image-<n>.<ext>` (the same
  read-only mount as offloaded large tool results, `agent_runtime` rows) and
  names every path in a note, marking the ones shown
  (`response_metadata["mx_tool_images_note"]`); the agent opens any of them,
  then or later, with `view_image`, which reads that folder. `view_image` and
  `read_file` results are left alone (their image is already a file). To give
  the user one of them, the agent calls `present_artifact` with its path: the
  tool copies it to `/conversation/output/images/` and the `PRESENT_ARTIFACT`
  card names the copy (`paths.presented_copy`), which the bridge fetches at
  finalize like any deliverable. An image a search tool only linked to can be
  presented by its https URL: the card's `path` is the link and its `filename`
  the link's last path segment (`image_link_filename`); at finalize the bridge
  fetches it through the egress proxy (`get_remote_image`) and stores it as the
  presented deliverable with `source_url` set (`output_capture._store_linked_images`).
- **Images in an answer's Markdown.** The page loads only its own images
  (`img-src 'self' data: blob:`), so a remote `![alt](https://…)` an agent
  writes is rendered by `shared/ui/markdown-image.tsx` (`MarkdownImage`, used
  by both `Response` and `MarkdownRenderer`) through the bridge:
  `GET /v1/remote-images/{user_id}?url=…` (`engine/conversations/remote_images.py`)
  fetches it through the `mcp_gateway` egress proxy (it refuses every
  non-public destination; https on 443 only, no credentials, at most 3
  redirects each checked the same way), passes only a real PNG / JPEG / GIF /
  WebP (declared type and bytes; never SVG) up to `REMOTE_IMAGE_MAX_BYTES`,
  caches it in Redis, and serves it with `nosniff` and a sandboxing CSP. The
  chat shows the picture (a click opens it large) with a link to its site; when
  the bridge has none, or there is no signed-in user, it is a link chip — never
  a broken picture with Streamdown's download button.
  **Saved on the answer.** The first time the chat shows such an image on a
  finished answer, it asks the bridge once to keep it:
  `POST /v1/remote-images/{user_id}/messages/{conversation_id}/{message_id}`
  `{"url": …}` (CSRF) fetches it the same way and stores it on that answer as
  an attachment with `origin = "remote_image"` and the URL in `source_url`
  (migration `0061`), returning the `AttachmentOut`; asked again, it returns the
  saved row without fetching. Only the caller's own assistant answer, and only a
  URL its stored text contains (else `404` / `422`), at most
  `REMOTE_IMAGE_PER_MESSAGE_MAX` per answer; a failed fetch stores nothing
  (`404 "No image."`). On a reload the chat finds the saved copy among the
  message's `attachments` by `source_url` and shows it from the conversation,
  with no new request — share links, forks and continued shares carry it too.
  Full contract: [attachments § Images an answer shows](../flows/attachments.md#images-an-answer-shows-origin--remote_image).
  The model still has not seen such an image, saved or not (the prompt says
  so: describe it from where it came from): a saved copy is never sent to the
  agents service; downloading linked images for the model is a separate, not
  yet built step.
  **In the chat** (no button, no prompt): `MarkdownImage` reads the answer it
  sits in from `MessageImagesContext`, which wraps only an answer's own text
  blocks. A saved copy (matched by `URL.href` of `sourceUrl`) is shown from its
  blob through the attachment download route; otherwise, on a stored, finished
  answer, a skeleton frame holds the image's place while the chat asks the
  bridge to save it — once per URL and answer for the session, however often
  it renders — then shows the saved copy, or the link chip on `404` / `422` /
  `429`. While the answer is still streaming the image is displayed through
  `GET /remote-images` and saved once the answer is stored. The saved row is
  put into the message on screen and is never listed as one of its files.
  Where the pieces live: [frontend-architecture § Images in an answer's Markdown](frontend-architecture.md#images-in-an-answers-markdown).
- **OpenAI Chat Completions** (and OpenAI-compatible servers) carry text only
  in a tool message, so for a `ChatOpenAI` call that will not use the Responses
  API the middleware moves the tool images into one user message right after
  that turn's tool results, for the request only (`move_tool_images`). Measured
  on real calls: gpt-5-mini (Responses) and gpt-4.1-mini (Chat Completions,
  moved) both read four charts' colours and bar counts right; unmoved,
  gpt-4.1-mini guessed.
- **The stream** gets the text alone (without the model's note) as `content`,
  and every image's thumbnail as the extra `images` field
  (`AGUI_IMAGE_PREVIEW_MAX_COUNT`, 24 at most, each ≤
  `AGUI_IMAGE_PREVIEW_MAX_BYTES`); the UI shows them as tiles
  (`ResultImageTiles.tsx`) that open `ImageLightbox`.

Sharp edges:

- **The shrink lives in the emitter, never in the tool result.** The emitter
  observes the run; the tool result is the model's input. Touching it would
  silently blind the agent to images it can read today, and nothing in the UI
  would look wrong. `test_agui_previews.py` asserts the output object handed to
  the emitter is unchanged.
- **It never raises.** This is the streaming path — an exception would abort the
  run mid-answer. Every failure degrades to `omitted`.
- **Previews are exempt from the bridge's length cap.** They are already
  bounded, and cutting a base64 string only makes it undecodable — which is
  precisely what used to reach the UI.
- **A preview is user content in the event log.** Small, but it is there; the
  retention sweeper and redaction rules apply to it like any other stored event.

## Phase 6.5 — HITL Resume Round-Trip

When LangGraph emits `__interrupt__`, the agents-service normalizer translates it into an AG-UI `HITL_INTERRUPT` event. An approval inside a background task pauses that task (`waiting`), not the chat run ([async-subagents](../flows/async-subagents.md)). The graph state is auto-saved by the LangGraph checkpointer keyed by `thread_id`. The upstream `/stream` HTTP body ends naturally after the interrupt — no error frame.

```mermaid
sequenceDiagram
    autonumber
    participant UI as Browser
    participant Bridge as dialogue_bridge
    participant Task as Run task
    participant Redis as Redis Stream
    participant Agents as agents service

    Note over Task: First /stream leg ends with pending_interrupts > 0
    Task->>Task: await resume_event vs cancel_event

    UI->>Bridge: POST /v1/inference/runs/{user}/{run}/resume<br/>{interruptId, threadId, decision, reason?, value?}
    Bridge->>Bridge: validate ownership; request_run_resume(run, payload)
    Bridge->>Task: set resume_event + store payload (incl. interrupt_id)
    Bridge-->>UI: 200 InferenceRunOut (snapshot)

    Task->>Task: pop payload; pending_interrupts -= 1
    Task->>Redis: XADD events frame carrying CUSTOM BRIDGE_HITL_RESOLVED<br/>(also appended to raw_events — resolution survives reloads)
    Task->>Agents: POST /agents/{slug}/resume<br/>AgentResumeRequest{thread_id, interrupt_id, decision, value, reason}
    Agents->>Agents: compile against shared AsyncPostgresSaver; select thread_id
    Agents->>Agents: aget_state(config) — read durable paused state
    Agents->>Agents: match req.interrupt_id against the pending interrupts
    Agents->>Agents: size decisions[] = len(action_requests)
    Agents->>Agents: graph.astream(Command(resume={interrupt_id: ...}), config)
    Agents-->>Task: AG-UI SSE frames
    loop For each resume chunk
        Task->>Task: runtime.apply_event(event)
        Task->>Redis: XADD inference:run:{id}:events
        Redis-->>UI: SSE frame
    end
    Note over Task: Run can pause again; the loop in _run re-enters this flow.

    alt no pending interrupt for thread
        Agents-->>Task: 409 Conflict (no paused interrupt)
        Task->>Bridge: _finish_run("failed", "no paused interrupt")
        Bridge->>Redis: terminal XADD + EXPIRE
    end
    alt interrupt_id mismatch
        Agents-->>Task: 409 Conflict (stale interrupt)
        Task->>Bridge: _finish_run("failed", ...)
    end
```

**LangChain `Command(resume=...)` decision payload:** the middleware expects `{"decisions": [<decision>, ...]}` where the list length equals the number of pending tool calls in the interrupted state. The agents `/resume` endpoint reads the interrupt's `value.action_requests` to compute the count: `decisions` gives one per action, a single `decision` is replicated N times.

| User intent | Decision dict | LangChain behaviour |
| --- | --- | --- |
| `approve` | `{"type": "approve"}` | Tool executes. `reason`/`value` are dropped — `ApproveDecision` has no `message` slot. |
| `reject` | `{"type": "reject", "message": req.reason or "User rejected this action."}` | Tool does **not** execute; a `ToolMessage` with `content=<message>` is appended in its place and the agent loop continues, so the agent can react to the rejection. `message` is mandatory — the default text prevents a `KeyError` when the user rejects without typing a reason. |

The checkpoint itself is now durable and shared: every `/stream` and `/resume` request compiles against one process-wide `AsyncPostgresSaver` over the `agent_runtime` database, so resume reads the paused state with `aget_state` (no per-thread cache to rehydrate). The normalizer's run memory (`_RUNS`, Phase 4) is the remaining **in-process** state: it is keyed by `run_id` (the per-run assistant-message id, **not** the branch-scoped checkpoint `thread_id`), shared by each resume leg so a replayed background-task launch is announced once, and dropped by `release_run_memory(run_id)` when the run ends not-paused (via `release_checkpoint_unless_paused`, which no longer touches the durable checkpoint).

---

## Phase 7 — Client-Side Observation

The UI uses `useInferenceRuns` to manage the full lifecycle: starting runs, observing their event streams, stopping them, and hydrating on page load.

### Run Observation

`connectInferenceStream(userId, runId, callback, signal)` (`shared/lib/api/inference-stream.ts`) reads `GET /v1/inference/runs/{userId}/{runId}/events?since=<lastSeenSeq>` as Server-Sent Events (`fetch` + `readSseStream`). Every server frame is normalized into an `InferenceRunEvent` shape and passed to `applyRunEvent()`, which merges it via `mergeRunEvent()`:

```mermaid
flowchart TD
    A["SSE frame arrives"] --> A2{"frame.type"}
    A2 -->|"event / snapshot / terminal"| A3["Map to InferenceRunEvent"]
    A3 --> B{"event.type"}
    B -->|"snapshot"| C["Full state — foldTimeline(run.rawEvents)<br/>(live snapshot or terminal/DB path)"]
    B -->|"events"| D["Incremental — reduceTimelineEvents(<br/>run.timeline, frame.events) + merge slim meta"]
    B -->|"update (client-local REST merge)"| D2["Meta-only merge, timeline preserved"]
    B -->|"terminal"| E["Final state — run + message + summary"]
    C & D & D2 & E --> F["Determine active: run.status in active set?"]
    F -->|"active"| G["runsByConversation[conv_id] = run (with timeline)"]
    F -->|"not active"| H["delete runsByConversation[conv_id]"]
    G & H --> I["Update conversation list flags<br/>(activeRunId, isStreaming)"]
    I --> J["Patch message into conversation detail<br/>(snapshot/terminal frames only)"]
    J --> K["If run for current conversation:<br/>update ThinkingState"]
    K --> L["If not active:<br/>abort controller → close the stream"]
```

Per-event `seq` numbers (stamped by the bridge, distinct from the Redis entry-id `seq` in the SSE `id:` line) make the fold idempotent: events already folded — e.g. the overlap between the live snapshot and the first deltas — are skipped via `timeline.lastSeq`. The `ThinkingState` update derives its flat thought strings from the folded timeline (`timelineThoughtStrings`), falling back to `message.thinking` on terminal frames.

Every successful frame updates `lastSeenInferenceSeq[runId]` with the server-assigned `seq` (Redis stream ID). On any drop before the terminal frame (`0`/`429`/`5xx`, or the stream ending early), the client reconnects with backoff `[250, 500, 1000, 2000, 5000, 10000, 15000, 30000]` ms, held at 30 s, with `?since=` the latest cursor — missed events replay from Redis (1 h post-terminal TTL). Any frame resets the backoff, and an offline tab waits for `online`. `400` / `401` (after the silent refresh in `requestRaw`) / `403` / `404` are final and raised as `PermanentInferenceStreamError` without retry.

### Run Lifecycle

```mermaid
sequenceDiagram
    participant UI as useInferenceRuns
    participant Bridge as dialogue_bridge
    participant Redis as Redis Stream
    participant IRM as InferenceRunRuntime

    UI->>Bridge: POST /v1/inference/runs/{user_id}/start
    Bridge-->>UI: InferenceStartResponse {detail, summary, run, message}
    UI->>UI: applyRunEvent({type:"snapshot", ...})
    UI->>Bridge: GET /v1/inference/runs/{user_id}/{run_id}/events (SSE)
    Bridge->>Redis: XREAD BLOCK STREAMS inference:run:{id}:events 0
    Redis-->>Bridge: (seq, payload)
    Bridge-->>UI: event: event (id = seq)
    Bridge-->>UI: event: terminal (final state), end of response
    UI->>UI: abort controller — stop observing
```

The frames arrive as `event: snapshot` / `event: event` (with `id: <seq>`) / `event: terminal`, with `: ping` heartbeats in between; a reconnect passes `?since=` — see `docs/flows/inference-streaming.md` § Phase 4.

`beginRun()` calls `startInference()`, applies the returned conversation detail/summary plus the run placeholder state, and immediately begins observing via `observeRun()` → `connectInferenceStream()`. The start endpoint is backend-owned: normal send, edit, retry, new conversation, and shared conversation continuation all persist their user-side action, create the AI placeholder, and return hydrated state from one request. The abort controller stored in `controllersRef` is used both to close the stream on unmount and to signal that a run has ended (triggered by `applyRunEvent` when the terminal event arrives).

**Page load hydration** — on mount, `useEffect` calls `getActiveInferenceRuns(userId)`. They mark the running and waiting rows. Only the open conversation's run is observed (`observeRunId()`), from the `activeRunId` its detail names: see `docs/flows/inference-streaming.md` § Phase 7.

**Sidebar streaming state** — terminal run status is authoritative. When a terminal event arrives, the UI clears `runsByConversation`, `activeRunId`, and `isStreaming` for that conversation. IndexedDB snapshots also strip those transient flags, so a refresh cannot resurrect a stale spinner without a matching active run from the backend.

---

## Phase 8 — UI Rendering: the Run Timeline

The AI message body is the **derived run timeline**: a temporal block sequence `[Thinking, Content, Subagent, Content, Thinking, …]` folded from the raw event log by `lib/timeline.ts`. The same reducer runs incrementally on live `events` frames (`reduceTimelineEvents`) and in batch on hydration (`foldTimeline` via the memoized `useRunTimeline` hook, keyed to the message's final event state) — live and hydrated views cannot drift because they are the same function. Nothing derived is ever persisted.

**Copy-on-write, frame by frame (plan 45).** Each `reduceTimelineEvents` call copies the block list and the interrupts, then copies only what the frame writes: a block on its first write (untouched blocks keep their identity, so memoized block views skip the render), and each fold map (`subagentIndexByKey`, `taskIdRemap`, `namespaceToKey`, `toolPaths`, `subFolds`) and each sub-agent's fold on its first write (`foldMapForWrite`, `subFoldForWrite`). A text delta therefore copies no fold map, so a token's cost no longer grows with the number of tool calls and sub-agents the run has seen. An earlier state is never mutated. A new write to fold state must go through those two accessors; checked against 366 recorded runs (7,404 frame-sized steps: identical states, no earlier state mutated).

Block semantics (`reduceTimelineEvents`):

| Event | Effect on blocks |
| --- | --- |
| `THINKING_START` / `THINKING_TEXT_MESSAGE_*` | Opens the open Thinking block or adds to it: one thought item per START … END, grown by its CONTENT pieces; thinking after content starts a **new** Thinking block — that's the alternation |
| `THINKING_END` / `TEXT_MESSAGE_START` | Closes the open Thinking block |
| `TOOL_CALL_*` | Tool item inside the open Thinking block (implicitly opening one when no thinking phase is open — a tool call with no thought before it); lifecycle maps to `input-streaming → input-available → output-available`, durations from event timestamps |
| `TEXT_MESSAGE_CHUNK`/`CONTENT` | Closes the open Thinking block, appends to the open Content block |
| `TASK_SUBAGENT` / `SUBAGENT_EVENT` | Opens a Subagent block at its log position (closing open blocks) and folds the inner events into the panel's own nested mini-timeline. The reducer keys the block by the **stable LangGraph namespace** (`fold.namespaceToKey`), aliased to the `task_id` on first sighting — so a sub-agent's post-resume continuation (which may arrive under a fallback `task_id` after a HITL pause) rejoins the same block instead of orphaning |
| `HITL_INTERRUPT` | Binds the approval onto the stalled tool item it gates (`tool.approval`, nearest resultless tool in the open Thinking block, name-matched via the action request) + entry in `timeline.interrupts`; a standalone approval item is the fallback for interrupts that don't gate a tool call, in a Thinking block of its own when none is open (a card tool such as `workflow_open` has no tool step: without it the chat would sit empty above the takeover). Once approved, the start of a sub-agent keeps no record: its card is the record (`actionsToTell` in `hitl.ts`); a refused one is told once, by its own step ("Rejected"), which comes with the call's result |
| `BRIDGE_HITL_RESOLVED` | Flips the matching approval to approved/rejected. On approve it arms a single-shot `pendingRetool` marker: the resumed graph re-executes the tool under a **fresh `toolCallId`**, and the next matching `TOOL_CALL_START` merges into the stalled item (args re-stream, result lands there) instead of creating a duplicate step |
| `PLAN_SNAPSHOT` | Replaces `timeline.plan` (not a block) |

**Live header.** While a Thinking block runs, its header names the latest step (`liveCoTTitle()` in `features/chat/lib/cotTitle.ts`): a thought's bold headline (a reasoning summary part opens with one; a thought without one reads `Reasoning...`, since its text stands right under the header), a known tool as an action (`Reading report.pdf…`, `Running a command…`; `liveStepTitle()`, the step under the header has the details) or `Using <tool>`, a hand-off (`Delegating to the … sub-agent`); `Reasoning...` before any step, and the approval/answer wording while the run waits on a person. Once the block is done its header is the row's (`workTitle()`, below): `Worked for 9s` with what was done counted beside it, or `Thought for 4s`; the counts fade in when the block finishes live (instantly on a reload, never with reduced motion). A card of the agent map shows the title alone, so there a thought gives its first line (`latestStepTitle()`).

The **Done sentinel** (`finalizeTimeline`) closes all open blocks and stamps `terminal`/`terminalStatus` — it fires **only** from a terminal run status (completed/cancelled/failed), never from `THINKING_END`, so a HITL-paused run keeps an open, done-less timeline. Rendering lives in `message_parts/TimelineSequence.tsx` behind `AgentRunTimeline.tsx`: the Thinking block interior is a column of one-line rows (*The rows inside*, below), each opening in place. A HITL-gated tool carries its whole approval lifecycle on that one row — amber "Needs approval" while pending (the composer takeover is the approval surface), an emerald "Approved" trace plus the result once re-executed, or an orange "Rejected" with the reason (the tool never ran). A closed Thinking block ends with its last real step; a run that was stopped or failed says so in its last block's header. Once terminal, the plan card and sub-agent panels leave the body for two AI-action-bar buttons that open right-side panels (`RunSidePanels.tsx`); the pending HITL approval takes over the composer (`HitlInputTakeover.tsx`).

Legacy messages persisted before the full-log change carry CUSTOM-only logs; `foldTimeline` detects the absence of text/thinking/tool events and reconstructs a coarse `[Thinking, …subagents…, Content]` timeline from the aggregated `content`/`thinking` columns instead.

### The "Worked for …" rows

In a finished answer everything the agent wrote stays in view, wherever it stands. Only its work folds: each **stretch** of thoughts and tools between two things that stay in view is one closed row, the chain of thought (`CoTBlock`). `workStretches` (`features/chat/lib/workedRow.ts`) decides it, over the block kinds alone:

| Blocks | Where |
| --- | --- |
| `thinking` — the agent's thoughts and tools | One row per stretch of consecutive ones, in their place |
| Everything else — `content`, the sub-agents' cards (`subagent`, `task_ref`), `artifact`, `chart`, `research`, `workflow_build`, `started_conversation`, `compaction`, `task_settled` ("Received report from …"), `task_input`, `agent_message`, `agent_talk`, `user_interjection` | In view, in its place; it ends the stretch before it |
| A question to the user still waiting | On its own, until it is answered, skipped or expired |

There is no outer row and never a section inside a section: two stretches with a text between them are two rows, each with its own time and counts. The row says (`workTitle`, `lib/cotTitle.ts`):

| In the stretch | Header |
| --- | --- |
| A tool or an approval, with or without thoughts | `Worked for 1m 12s · 3 MCP tools, 2 file edits, 1 web search` |
| Thoughts alone | `Thought for 4s` (`Reasoning` when it took under a second) |
| Only the agent's questions | `Asked you 2 questions` |

The counts are `workSummary` (`lib/workSummary.ts`): totals only, in the order each kind first came up; a file or an agent once; a connector's tool as an MCP tool, any other without words of its own as a tool, never by name. Steps that failed or were turned down are left out; when nothing went through, the failure stands in their place (*Couldn't start the analyst sub-agent*). A line too long for the row fades out at its right edge. Opened, the row shows what was really done, one line under the other, and nothing else: no closing "Done". A cancelled or failed run adds `· Cancelled` / `· Failed` to its last row.

**The rows inside.** `stepGroups` (`lib/stepGroups.ts`) turns the block's items into its rows (`StepRows.tsx`), 12px apart; an arrow marks each one that opens, and what it opens to stands beside a thin line:

| Row | Says | Opens to |
| --- | --- | --- |
| A thought | `Thought for 6s` and its headline (`Thought` without a time) | Its text |
| Steps of one kind next to each other | `Read 3 files setup.md, …`, `Wrote 2 files …`, `Edited 2 files …`, `Searched files 3 searches`, `Searched the web 2 searches`, `Tavily 4 searches` (a connector; `N tools` when they are not all searches), our other tools by name with `2 times`; `✓ Approved` when the user let any of them through | The steps, each opening to its own view |
| A command that went well, even alone | `Ran 1 command` and what it was for | Its panel |
| Any other single step | Its own title, note and time | Its own view |

A file counts once however often it was touched. Only steps that went through share a row: one that failed, was turned down, waits or still runs always has its own. A thought still being written, or the only thing in the block, shows its text at once; a finished block's only row starts open. A thought's time runs from the end of the step before it (else the block's start) to its last piece (`TimelineThought.startedAt` / `endedAt`), read from the log's timestamps, so it is the same after a reload.

**Time.** A stretch's time is its thinking blocks' own, added up (`stretchMs`). `workedMs` takes out what the run waited on the user inside that span: the fold keeps those waits in `RunTimeline.timing` (`features/inference/runTiming.ts`) as it walks the log (`waits`, and `waitingSince` for the open one). A wait opens when the fold's pending-interrupt count rises (`HITL_INTERRUPT`, top-level or inside a `SUBAGENT_EVENT`) and closes when no interrupt is pending (`BRIDGE_HITL_RESOLVED`) or the resumed leg's `RUN_STARTED` arrives — the latter so an old log without resolution markers does not count the rest of the run as waiting. No known times, no time: `Worked · 2 tools`.

**While the run streams** a finished thinking block is already its own closed row; the running one shows its newest step under its header. The sub-agents' cards look the same before and after, only their status changes. Which rows are open sits in `expandedThinking` under `<runId>:<first block's id>`.

**Answer groups.** An orchestrator that starts background tasks answers in several runs — its reply, then a wake-up per finished task, each parented on a hidden `task_notification` row — which `groupAnswers` (`features/chat/lib/answerGroups.ts`) groups into one answer. Each message draws its own part in its place, with the reports between them as rows of their own, all at the distance the blocks of one message have: one visible gap of 18px stands between any two parts of an answer, whatever they are (`--answer-gap` in `styles/answer.css`; no part has an outer margin of its own); only the last has the action bar. The share page renders through ChatBody and gets the same; the agent map and the side panels leave `fold` out of `TimelineSequence`, so there every thinking block is a row of its own, with the same headers.

### Plan Snapshot

`timeline.plan` (type `PlanSnapshot`) drives the plan under the working answer, the Plan tab of the conversation panel and the full plan it opens, live while the run streams (`docs/flows/conversation-management.md` § The conversation panel). Each `PlanItem` has a `content` string and a `status` that maps to a visual indicator (pending / in-progress spinner / completed checkmark); each `PLAN_SNAPSHOT` event wholesale-replaces the plan.

### Sub-Agent Events

Sub-agent rendering folds entirely from the `TASK_SUBAGENT` / `SUBAGENT_EVENT` events in the log — each delegation becomes a Subagent block whose nested blocks reuse the same Thinking/Content primitives. There is no separate persisted sub-agent aggregate: the `messages.subagents` column was removed, since `raw_events` already carries every event the fold needs.

---

## Phase 9 — Async Sub-Agent Tasks on the Client (plan 41)

Under plan 41 every sub-agent is a background **task** that outlives the run that started it. A run's own stream only says that it launched one (`TASK_LAUNCHED`) or that a result was pulled into it (`TASK_SETTLED_INLINE`); everything live about a task arrives on two conversation-scoped channels and is folded into a **conversation-level task tree**, never into a run's timeline. The shapes are in [async-subagents](../flows/async-subagents.md).

```mermaid
flowchart LR
    REST["GET /v1/conversations/{user}/{conv}/tasks<br/>(on open + every channel reconnect)"] --> TREE
    CH["SSE …/conversations/{user}/{conv}/events<br/>task · run_started · queue"] --> TREE["taskTree.ts<br/>flat by task_id"]
    CH -->|run_started| RUNS["useScreenSync: read the conversation<br/>when its answer is missing"]
    CH -->|queue| CHIP["composer queued messages"]
    TS["SSE …/tasks/{user}/{task}/events<br/>(agents open in a view + waiting tasks)"] -->|"AG-UI events"| NODE["node timeline<br/>(reduceTimelineEvents)"]
    NODE --> TREE
    TREE --> CARDS["SubagentTreeCard via taskTreeAdapter<br/>+ the side panel's Agents tab"]
```

Both streams are Server-Sent Events, followed through `shared/lib/api/reconnecting-stream.ts` (`runReconnectingStream`) with the same reconnect rules as the run stream; each event's `data` is the frame below, its `id` the frame's `seq`.

**The conversation channel** (`connectConversationChannel`; no cursor):

| Frame | Client effect |
| --- | --- |
| `{"type":"task","event":"TASK_STARTED"\|"TASK_STATUS"\|"TASK_SETTLED","task":TaskOut}` | `applyTaskFrame` — upsert by `task_id` |
| `{"type":"task_activity","task_id","activity":{"kind":"tool","name","args"}\|{"kind":"writing"}}` | What a running task does now: `applyTaskActivity` keeps the latest per task, for its card's line. Live only |
| `{"type":"run_started","run":RunOut,"from_queue"?:bool}` | Sent for every run, this screen's own included. Once a start of its own on its way is answered, the screen looks for the answer's row: when it is missing, the conversation is read again (`useScreenSync`), which brings the messages and the active run to follow. `from_queue: true` (UI-side extension, optional) marks a run started from the queue; it does not clear the queue display — the `queue` frame published just before it says what is left |
| `{"type":"queue","queued_messages":[…]}` | Replaces the composer's queued messages with this list (oldest first, `[]` when empty) |
| `{"type":"conversation","conversation":ConversationSummary,"waiting":bool\|null}`, `{"type":"conversation_removed","conversation_id"}` | The person's list, for any of their conversations: `useLiveSidebar` places the row, or takes it out. With no conversation open they come from `connectSidebarChannel` ([inference-streaming](../flows/inference-streaming.md#the-list-is-live-too)) |
| `{"type":"conversation_groups","groups":[ConversationGroupOut…]}` | The person's own groups in the sidebar, all of them: replaces the ones held |

Frames sent while the stream was down are not replayed, so every (re)connect re-reads `GET …/tasks` (throttled to one read per 2 s) and the open conversation (`useScreenSync`, one read per 3 s; also when the tab comes back into view).

**Ordering rules of the tree** (`features/inference/taskTree.ts`), so frames may land in any order:

- flat by id, children linked by `parent_task_id` when drawn — a child may arrive before its parent;
- a `TASK_STARTED` for a known task never moves its status (only fills in what was missing);
- a hydration answer never overwrites a task a frame wrote after the read went out (a per-tree `clock` and per-task `touchedAt`);
- usage only grows;
- Stop is optimistic (`stopping` until the task settles); for `STOP_GRACE_MS` (10 s) after a user stop, a non-settled frame for that cancelled task is treated as emitted before the cancel and ignored; after it, a settled task may reopen (plan §3.4).

**The task stream** (`connectTaskStream`; `?since=<last stream id>` on reconnect) behaves like the run stream: `snapshot` (optionally carrying `task` and the coalesced `events` so far) re-folds the node, `{"type":"event","seq","event"}` folds one AG-UI event with the **same reducer as a top-level run** (a task's stream is exactly what the normalizer emits for one; its own children appear as `task_ref` blocks), `terminal` closes the node's timeline. The UI opens one for the task in the drill-down and for every task in `waiting` (its approval card needs the interrupt from its events).

**What the timeline no longer does.** `finalizeTimeline` ends only the blocking `task` sub-agent blocks of the run (which only answers recorded before plan 41's cut-over contain); it never touches `task_ref` blocks or a sub-agent block flagged `asyncTask` (the adapter's cards). `subagentRunStatus` returns an `asyncTask` card's own status, so a task still running after its run ended is never shown as cancelled.

**Rendering.** A `task_ref` block renders the task's live card (`SubagentContainer.tsx`): Orbi, whose face shows how it goes (still once the task settled), the name with the elapsed time, and one line under it: the latest action while it runs, "Typing" with three dots while it writes, else how it stands (`pending`/`waiting_children`/`waiting_parent`/`waiting`/`success`/`error`/`cancelled`, plus a client-only `stopping`). The action comes from the channel's `task_activity` frames (`tree.activity`, live only: after a reload the line is the task's brief until its next action). Its subtree is nested under it; a card opens that task, at any depth, in the conversation's side panel (Agents tab, `docs/flows/conversation-management.md` § Sub-agents open in the panel); every active node — and the tab's bar — has Stop (`POST /v1/tasks/{user}/{task}/cancel`). The tree stays on the AI message whose id is the tasks' `spawned_by_message_id`. A message with `kind == "task_notification"` (a wake-up's input row) renders from `task_notice` as one more row of the talk between agents (`AgentReportRow` in `AgentTalk.tsx`; a `task_settled` block draws the same): "Received report from Researcher" and the start of the report, which opens to all of it, or "Researcher failed" / "Researcher was stopped"; the name opens the task. Never a user bubble. Without the text (a share, a row from before it was kept) the line has what the task's `result_preview` holds, or stands alone. Only a conversation the agent had started keeps a centred marker ("“Rome hotels” finished · 2m 14s", `TaskMarker` in `ConversationMarkers.tsx`); `transformMessage` whitelists `kind` and `task_notice`. A waiting task's approval is the same `ApprovalCard` as the composer's, at the foot of its conversation there (`TaskApprovals`, naming the sub-agent that asks), resumed through `POST /v1/tasks/{user}/{task}/resume` with the run-resume body (per-call `decisions` included); a line above the composer points to it.

**Composer queue.** Every send in a persisted conversation goes out with `queue_if_busy: true`, since a run may be going that only another of the user's screens knows. While this screen sees a run streaming, the send has no optimistic bubble; otherwise it has one, taken back if the bridge answers that the message was queued. A 202 `{queued: true, queued_messages: [...]}` carries the whole queue, the new message last; a later send is appended, up to `INFERENCE_QUEUE_MAX_MESSAGES` (default 5) — one more is a 409 ("You can queue up to N messages while an answer is running.") and its text stays in the composer. `useBackgroundTasks` holds the list (`queuedMessages: QueuedMessage[]`, `holdQueuedMessages`, `cancelQueuedMessage(messageId)`); every `queue` frame replaces it. `ComposerTaskNotices` shows one queued message as one compact line and several as a small stack: a header (clock, "Queued · N", the hint, Send now) and one numbered line per message. Each message has its own ×, which calls `DELETE /v1/conversations/{user}/{conv}/queued-messages/{message_id}` (`deleteQueuedMessage`) and puts its text back into an empty composer. A `run_started` with `from_queue` does not clear the display by itself; the `queue` frame published just before it says what is left. The hint says when the messages go in: "Read at the next step, or sent after this answer" ("…sent together after this answer" for several) when the first is plain text (steering: the run claims the leading plain messages, each appears in the answer as its own `user_interjection` block, and the `queue` frame drops them), "Sent when this answer ends" when the first is a slash command. While the answer runs, the queue also has **Send now** (`ComposerTaskNotices.tsx`, `onSendNow`): it is the normal stop (`handleStopStreaming`), and the run-end hook sends the queue's next batch whenever a run ends, a cancelled one included — the leading plain messages for one agent, stacked on that run's leaf and answered once.

---

## Sharp Edges and Behavioral Notes

- **`THINKING_END` comes only with a reply.** The normalizer sends `THINKING_END` right before the `TEXT_MESSAGE_START` that follows a thinking phase; tool calls fall inside the phase. An agent that never replies after thinking (a HITL pause, a run ending on tool calls) leaves the phase open until the stream ends. The bridge handles this by storing `thinking_end = 0.0` and using `perf_counter()` as the end time in `thinking_duration_seconds()` if `thinking_end` is not set.

- **A thought is one step, however many pieces it streams in.** Each summary part is one START … END (see **Reasoning summaries**); a consumer must grow one step from the pieces, not add one per piece.

- **`TEXT_MESSAGE_CONTENT` and `TEXT_MESSAGE_CHUNK` both accumulate to `content`.** The bridge accumulates both event types via `content += delta`. A well-behaved agent emits one or the other, not both — but the accumulator does not prevent double-counting if a buggy agent emits both for the same text.

- **One text message per model call, all with the run's id.** Each model call with text is its own `TEXT_MESSAGE_START … END`. The `message_id` in `TEXT_MESSAGE_START` is the per-run `run_id`, not a per-text-message UUID. `AGUIStreamNormalizer` is constructed with `context.run_id` (the assistant message id) — its constructor parameter is still named `thread_id`, but the bridge now feeds it `run_id`, **not** the branch-scoped checkpoint `thread_id`. All text events in one run share this single `message_id`. Consumers that expect a unique per-message ID will be surprised; the bridge's log coalescing leans on it as part of the text merge key.

- **`TOOL_CALL_ARGS` carries JSON text, not an object, and in pieces.** A call's deltas concatenate into `json.dumps(args)` (the arguments object itself), cut anywhere while the model writes it: a client parses the joined text, leniently until `TOOL_CALL_END`. Runs stored before the arguments streamed hold one delta `{"name": <tool>, "args": {…}}`; the UI timeline (`legacyArgsDelta` in `timeline.ts`) and the workflow run reducer unwrap that exact two-key shape, so the stored logs read unchanged.

- **The run memory is per run, not per thread.** `_RUNS` holds one `_RunMemory` per `run_id` (the per-run assistant-message id, not the branch-scoped checkpoint `thread_id`), shared by every `/resume` leg's normalizer, so a background-task launch replayed on a resume is announced once.

- **HITL pre-empts everything.** When `__interrupt__` appears in an updates payload, all other node updates in that dict are skipped. If a graph node emits both a tool call and an interrupt in the same update (unusual but possible), the tool call start/args events are not emitted. The agent graph still has the tool call recorded in its checkpoint; it will re-emit when the human resumes.

- **`RUN_ERROR` bypasses the normalizer.** When `agent.astream()` raises an unhandled exception, `BaseAgent._encode_run_error()` directly encodes a `RUN_ERROR` SSE frame without going through the normalizer. The bridge forwards it to the client, which marks the run as failed and displays an error state.

- **A failing tool no longer escalates to `RUN_ERROR` (deep agents).** The base `DeepAgent` installs a `ToolErrorMiddleware` (in `harness/middlewares/tool_error.py`, guaranteed by `_ensure_platform_middleware` on the main agent and every background task) whose `wrap_tool_call`/`awrap_tool_call` catches any tool exception and returns a `ToolMessage(status="error")` instead of raising. The model sees the error and can recover, and the normalizer emits a normal `TOOL_CALL_RESULT` with `error: true` (the flag rides as an extra field — `ToolCallResultEvent` allows extras). The UI fold maps `error: true` to the `output-error` tool state (a red, failed step). Only non-tool exceptions still reach `RUN_ERROR`. (LangGraph non-deep agents are not covered — they would use `ToolNode(handle_tool_errors=True)`.)

- **The `namespace` field `AGUIEmitter.event()` adds is not part of the AG-UI spec.** It is a platform extension: an extra top-level JSON field on every event. Clients that use a strict AG-UI parser may reject these frames. The bridge's `parse_sse_bytes()` parses them correctly because it uses plain JSON decoding.

- **The plan fingerprint (`_plan()`) uses `sort_keys=True` but not `default=str`.** If a todos list contains non-JSON-serializable values (e.g., Python `datetime` objects from a misconfigured agent), `json.dumps` will raise and the plan snapshot will never be emitted. The exception is not caught.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Async task contracts (UI) | [shared/lib/schemas.ts](../../magenticx/agentic_ui/src/shared/lib/schemas.ts), [shared/lib/api/asyncTasks.ts](../../magenticx/agentic_ui/src/shared/lib/api/asyncTasks.ts) | `AsyncTaskSchema`, `toConversationChannelFrame`, `toTaskSocketFrame`, `InferenceStartOrQueueSchema`; REST + both sockets |
| Async task tree (UI) | [features/inference/taskTree.ts](../../magenticx/agentic_ui/src/features/inference/taskTree.ts), [useBackgroundTasks.ts](../../magenticx/agentic_ui/src/features/inference/useBackgroundTasks.ts) | `applyTaskFrame`, `hydrateTaskTree`, `requestTaskStop`, `applyTaskSocketFrame` |
| Custom event type constants | [magenticx/agents/harness/agui/events.py](../../magenticx/agents/harness/agui/events.py) | `HITL_INTERRUPT_EVENT_TYPE`, `PLAN_SNAPSHOT_EVENT_TYPE`, `CHECKPOINT_COMMITTED_EVENT_TYPE`, `PRESENT_ARTIFACT_EVENT_TYPE`, `RENDER_CHART_EVENT_TYPE`, etc. |
| Custom event Pydantic models | [magenticx/agents/harness/agui/events.py](../../magenticx/agents/harness/agui/events.py) | `HITLInterruptEvent`, `PlanSnapshot`, `PlanItem`, `TaskLaunchedEvent`, `TaskSettledInlineEvent`, `ContextCompactionEvent`, `SourcesEvent`, `TokenUsageEvent`, `ToolUsageEvent`, `CheckpointCommittedEvent`, `PresentArtifactEvent` |
| Per-call metrics stamps | [magenticx/agents/harness/middlewares/usage_metrics.py](../../magenticx/agents/harness/middlewares/usage_metrics.py), [first_token.py](../../magenticx/agents/harness/middlewares/first_token.py), [tool_metrics.py](../../magenticx/agents/harness/middlewares/tool_metrics.py) | `mx_usage_metrics` (incl. `ttft_ms` via `first_token_scope` / `FirstTokenCallback`), `mx_tool_metrics` (`ToolMetricsMiddleware`) |
| `TOOL_USAGE` synthesis | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py), [usage_callback.py](../../magenticx/agents/harness/agui/usage_callback.py) | `_tool_card_close()` → `_tool_usage()` after `TOOL_CALL_RESULT`; LangGraph: `UsageMetricsCallback.drain_tools()` |
| `SOURCES` synthesis | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py), [middlewares/sources.py](../../magenticx/agents/harness/middlewares/sources.py) | `_tool_card_close()` → `_sources_event()` after `TOOL_USAGE`, from the `mx_sources` stamp |
| Usage / first-token accumulation (bridge) | [magenticx/dialogue_bridge/engine/inference/runs/runtime.py](../../magenticx/dialogue_bridge/engine/inference/runs/runtime.py) | `_accumulate_usage()`, `_accumulate_tool_usage()`, `_call_metrics()`, `_note_first_text()`, `register_interrupt()` |
| `present_artifact` / `render_chart` detection | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `_special_tools` → `_present_artifact_call()` / `_render_chart_call()` |
| `present_artifact` tool | [magenticx/agents/harness/tools/present_artifact/tool.py](../../magenticx/agents/harness/tools/present_artifact/tool.py) | `build_present_artifact_tool()` — validates the output/ path, returns a confirmation (never emits) |
| Presented-file read-back | [magenticx/agents/router/conversation_files.py](../../magenticx/agents/router/conversation_files.py) | `GET /users/{uid}/conversations/{cid}/files` → `utils.conversation_files.read_output_files()` (output/ only, size-capped) |
| `PRESENT_ARTIFACT` capture + persist (bridge) | [magenticx/dialogue_bridge/engine/inference/output_capture.py](../../magenticx/dialogue_bridge/engine/inference/output_capture.py), [runs/finish.py](../../magenticx/dialogue_bridge/engine/inference/runs/finish.py) | `capture_presented_files()`, called from `_finish_run()` with `InferenceRunRuntime.presented_artifacts` |
| `RENDER_CHART` payload normalizer (agents) | [magenticx/agents/harness/tools/charts/tool.py](../../magenticx/agents/harness/tools/charts/tool.py) | `normalize_chart_payload()` — bounds, coerces, and projects rows before the event is emitted |
| `RENDER_CHART` fold + render (UI) | [magenticx/agentic_ui/src/features/inference/timeline.ts](../../magenticx/agentic_ui/src/features/inference/timeline.ts) | `pushChartBlock()` → `ChartBlock` → `ChartCard` via `BLOCK_REGISTRY` |
| AG-UI event building + encoding | [magenticx/agents/harness/agui/emitter.py](../../magenticx/agents/harness/agui/emitter.py) | `AGUIEmitter` (every method returns an event dict), `encode()`, `send()`, `is_agui_events()` |
| Namespace + extra fields | [magenticx/agents/harness/agui/emitter.py](../../magenticx/agents/harness/agui/emitter.py) | `AGUIEmitter.event()`, `_extra_fields()` |
| Workflow envelope + events | [magenticx/agents/harness/workflows/events.py](../../magenticx/agents/harness/workflows/events.py), [nodes/base.py](../../magenticx/agents/harness/workflows/nodes/base.py) | `WorkflowEmitter`, `WorkflowEnvelope`, `WorkflowNode.__call__` |
| Workflow event persistence (bridge) | [magenticx/dialogue_bridge/engine/automation/workflow_runs/manager.py](../../magenticx/dialogue_bridge/engine/automation/workflow_runs/manager.py), [events.py](../../magenticx/dialogue_bridge/engine/automation/workflow_runs/events.py) | `WorkflowRunManager._buffer()`, `_event_row()`, `_bounded_payload()` |
| LangGraph → AG-UI translation | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `AGUIStreamNormalizer.handle_chunk()` |
| Envelope unwrapping | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `_unwrap()` |
| Messages mode handling | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `_on_message()`, `_open_reply()` |
| Reasoning-summary thoughts | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py), [harness/models/providers/openai.py](../../magenticx/agents/harness/models/providers/openai.py) | `reasoning_parts()`, `message_text()`, `_buffer_thought()` / `_flush_thought()` / `_send_thought()` / `_close_thinking()` / `_settle_thoughts()`; `reasoning_summary_kwargs()` |
| Updates mode handling | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `_on_updates()`, `_on_model_reply()`, `_on_tool_call()`, `_on_tool_result()` |
| Tool call correlation sets | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `_open_tools`, `_started_tools`, `_finished_tools`, `_silent_tools` |
| Plan snapshot deduplication | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `_plan()`, `_last_plan` |
| Run memory across resume | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `_RUNS` / `_RunMemory` (keyed by `run_id`), `seed_pending_tasks()`, `release_run_memory()` (cleared via `utils/checkpointer.py` `release_checkpoint_unless_paused()`) |
| Durable checkpointer accessor | [magenticx/agents/harness/checkpointer/store.py](../../magenticx/agents/harness/checkpointer/store.py) | `get_checkpointer()` — single process-wide `AsyncPostgresSaver` resume reads via `aget_state` |
| `CHECKPOINT_COMMITTED` capture (bridge) | [magenticx/dialogue_bridge/engine/inference/runs/](../../magenticx/dialogue_bridge/engine/inference/runs/) | `InferenceRunRuntime.apply_event()`, `_finish_run()` persisting `checkpoint_id` |
| Protocol package exports | [magenticx/agents/harness/agui/\_\_init\_\_.py](../../magenticx/agents/harness/agui/__init__.py) | All exported symbols |
| Bridge log keeping | [magenticx/dialogue_bridge/engine/inference/runs/runtime.py](../../magenticx/dialogue_bridge/engine/inference/runs/runtime.py) | `InferenceRunRuntime.apply_event()`, `_append_raw()`, `_coalesce_key()`, `truncate_tool_result()` |
| Delta frame publishing | [magenticx/dialogue_bridge/engine/inference/runs/manager.py](../../magenticx/dialogue_bridge/engine/inference/runs/manager.py) | `InferenceRunManager._publish_delta()`, `build_live_snapshot()` |
| Thinking duration calculation | [magenticx/dialogue_bridge/engine/inference/runs/runtime.py](../../magenticx/dialogue_bridge/engine/inference/runs/runtime.py) | `thinking_duration_seconds()` |
| SSE frame parsing | [magenticx/dialogue_bridge/utils/sse.py](../../magenticx/dialogue_bridge/utils/sse.py) | `parse_sse_bytes()` |
| Client-side type definitions | [magenticx/agentic_ui/src/shared/lib/types/](../../magenticx/agentic_ui/src/shared/lib/types/) | `InferenceRun`, `InferenceRunEvent`, `MessageOut`, `RunTimeline`, `TimelineBlock`, `ThinkingState` |
| Client AG-UI Zod schemas | [magenticx/agentic_ui/src/features/inference/agui.ts](../../magenticx/agentic_ui/src/features/inference/agui.ts) | `PlanSnapshotSchema`, `HITLInterruptPayloadSchema`, and the other `*PayloadSchema` gates. Payload schemas only — there is deliberately no envelope/union layer (it existed, was never executed, and could silently drift from the reducer). |
| Timeline reducer | [magenticx/agentic_ui/src/features/inference/timeline.ts](../../magenticx/agentic_ui/src/features/inference/timeline.ts) | `reduceTimelineEvents()`, `foldTimeline()`, `finalizeTimeline()`, `pendingTimelineInterrupts()` |
| Run observation and lifecycle | [magenticx/agentic_ui/src/features/inference/useInferenceRuns.ts](../../magenticx/agentic_ui/src/features/inference/useInferenceRuns.ts) | `applyRunEvent()`, `mergeRunEvent()`, `observeRunId()`, `beginRun()`, `stopRun()` |
| Settled-message timeline | [magenticx/agentic_ui/src/features/inference/useRunTimeline.ts](../../magenticx/agentic_ui/src/features/inference/useRunTimeline.ts) | `useRunTimeline()` memoized fold |
| Inference runtime | [magenticx/agentic_ui/src/features/inference/inference.ts](../../magenticx/agentic_ui/src/features/inference/inference.ts) | `handleSendMessage()`, `handleStopStreaming()`, edit/retry/shared continue start requests |
| Timeline rendering | [magenticx/agentic_ui/src/features/chat/components/message_parts/TimelineSequence.tsx](../../magenticx/agentic_ui/src/features/chat/components/message_parts/TimelineSequence.tsx) | `TimelineSequence`, one row per stretch, tool cards |
| "Worked for …" rows | [magenticx/agentic_ui/src/features/chat/lib/workedRow.ts](../../magenticx/agentic_ui/src/features/chat/lib/workedRow.ts), [cotTitle.ts](../../magenticx/agentic_ui/src/features/chat/lib/cotTitle.ts), [workSummary.ts](../../magenticx/agentic_ui/src/features/chat/lib/workSummary.ts), [CoTBlock.tsx](../../magenticx/agentic_ui/src/features/chat/components/message_parts/CoTBlock.tsx) | `workStretches()`, `workedMs()`, `stretchMs()`, `workTitle()`, `workSummary()`, `CoTBlock` |
| The answer still working | [magenticx/agentic_ui/src/features/chat/hooks/useWorkingAnswer.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useWorkingAnswer.ts), [settledTimeline.ts](../../magenticx/agentic_ui/src/features/inference/settledTimeline.ts) | `useWorkingAnswer()`, `groupHasRunningTask()`, `settledTimeline()` |
| The run's waits on the user (fold) | [magenticx/agentic_ui/src/features/inference/runTiming.ts](../../magenticx/agentic_ui/src/features/inference/runTiming.ts) | `advanceRunTiming()` → `RunTimeline.timing` |
