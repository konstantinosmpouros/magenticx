# Inference and Streaming Flow

Inference is backend-owned. The UI sends one start request, and the dialogue bridge persists the user-side action, creates the AI placeholder, creates the run, commits, launches the detached task, and returns the hydrated conversation state. The UI observes what the backend owns; it does not separately create durable user messages, AI placeholders, or runs.

The UI subscribes to events over **Server-Sent Events** at `GET /v1/inference/runs/{user_id}/{run_id}/events` (see Phase 4). The connection is automatically re-established with a `since=<last-seen-seq>` cursor on transient failures (capped backoff, 250 ms → 30 s, retried for as long as the run lives). The wire protocol is **snapshot-then-deltas**: a fresh subscribe receives one snapshot frame (the full coalesced event log so far, synthesized from the in-process runtime for live runs, or the DB-built final state for terminal runs), then per-chunk `events` delta frames. Frames are persisted to a per-run **Redis Stream** (`inference:run:{run_id}:events`) by the detached task; the SSE handler reads from that stream, so a brief network blip — or a container restart of `dialogue_bridge` — does not drop chunks. The UI folds the raw AG-UI events into the rendered timeline client-side (`lib/timeline.ts`); the bridge never ships a pre-rendered shape. (SSE replaced the earlier browser WebSocket; the frames are the same.)

Dictation and read aloud do not use this flow; voice mode does — each spoken turn is an ordinary message and run.

---

## Services Involved

```mermaid
flowchart LR
    UI["Agentic UI<br/>React"]
    Bridge["dialogue_bridge<br/>FastAPI :8002"]
    Redis["Redis 7<br/>Streams :6379"]
    PG["Postgres"]
    Agents["agents service"]

    UI -->|"POST /v1/inference/runs/{user_id}/start"| Bridge
    UI -.->|"SSE GET /v1/inference/runs/{user_id}/{run_id}/events"| Bridge
    UI -->|"POST /v1/inference/runs/{user_id}/{run_id}/cancel"| Bridge
    Bridge -->|"XADD inference:run:{id}:events"| Redis
    Bridge -->|"XREAD BLOCK ... since=<seq>"| Redis
    Bridge -->|"SQLAlchemy async (start, terminal snapshot)"| PG
    Bridge -->|"POST /agents/{slug}/stream<br/>inside detached task"| Agents
    Agents -->|"AG-UI SSE frames"| Bridge
```

The event log is durable across container restarts (Redis is its own service) but ephemeral by design: stream keys get a 1 h `EXPIRE` applied on terminal status so reconnecting clients within that window can still replay missed events. The authoritative record of completed runs lives on the assistant `MessageTable` row — there is no separate `inference_runs` table; the row's `streaming_*` columns carry the lifecycle (`streaming_status`, `streaming_started_at`, `streaming_completed_at`, `streaming_message_path`, `streaming_cancel_requested_at`) and the standard `content`/`raw_events`/`reasoning_steps` columns carry the final accumulated state.

---

## Start Modes

`POST /v1/inference/runs/{user_id}/start` accepts a discriminated `mode` payload:

| Mode | Backend action before run creation | Run parent |
| --- | --- | --- |
| `new` | Create conversation and first user message; with `nestedIn`, under another conversation ([nested conversations](conversation-management.md#nested-conversations)) | New first user message |
| `send` | Append a user message to an existing conversation | New user message |
| `edit` | Create an edited user-message sibling branch | New edited user message |
| `retry` | Create no user message; retry an AI response | Original AI message's parent user message |
| `shared_continue` | Clone a full shared snapshot into the user workspace and append the first continuation message | New continuation user message |

**Per-message agent.** The agent is a per-message property, not a per-conversation one. `start_inference_flow` resolves the agent for each run and `create_inference_run_record(mode=...)` stamps it onto the AI placeholder (`messages.agent_id` + denormalized `agent_name`) while updating `conversations.agent_id` as a last-used pointer. Resolution by mode: `new`/`send` use the client-supplied `agentId` (the currently-selected agent — `send` now requires it); `edit`/`retry` also run on the client-supplied `agentId` — the header picker's agent, exactly like a send (`_resolve_rerun_agent`): it is resolved strictly (unknown or inactive → 400, never swapped for another), and `create_inference_run_record` refuses someone else's private agent (403) as for every run. Without an `agentId` (a queued start, an older client) they inherit the original branch's agent (the AI message being retried, or the original reply to the user message being edited), falling back to the conversation's agent if that agent was deactivated. A slash command the run's agent does not offer is a 422 before anything commits: the edit's kept command is checked against its agent like a send's, and a retry handed to another agent than the retried answer's re-checks its prompt's stored command (`_check_stored_command`); a same-agent retry is not re-checked. In the UI, the answer's **Try again** says **Try again with <agent>** (label and tooltip) when the picker's agent is not the answer's (`useRetryAgent`, same rule as `rerunAgent` in `features/inference/messagePayload.ts`). The detached task then resolves `get_agent_by_id(run.agent_id or conversation.agent_id)` and builds `/agents/{slug}/stream|resume` from it — so one conversation can mix agents.

**Agent access.** `create_inference_run_record` is the one place every run is created, whatever the route, so it is where access is enforced: the agent must be a platform agent or a custom agent the user owns, else **403** *"This agent is private to its owner."* An agent id is otherwise just a string the client sends or a share snapshot carries (plan 32 closed this; before it, a known id was enough to run someone else's private agent).

**Checkpoint thread vs run id.** `create_inference_run_record` also allocates the run's durable LangGraph checkpoint thread (`messages.checkpoint_thread_id`) by mode: `send` inherits the branch leaf's thread, `new` mints one, `edit`/`retry` mint a fresh thread seeded copy-on-fork from the parent branch's checkpoint. The checkpoint `thread_id` is therefore **branch-scoped** (shared by every run on a branch), distinct from `run.id` (the per-run assistant-message id used for the stream path, Redis key, and AG-UI `message_id`). See [Delta-Payload Inference](#delta-payload-inference--durable-checkpoint-resume) below.

**Composer queue (plan 41).** A `send` with `"queue_if_busy": true` to a conversation that already has an active run is not refused: the message (text, slash command and reasoning effort only — a send with files keeps the 409) is appended to `conversations.queued_messages` (a list, oldest first, at most `INFERENCE_QUEUE_MAX_MESSAGES`, default 5 — one more is a 409 and the text stays in the composer), the route answers **202** `{"queued": true, "queued_messages": [...]}` (the whole queue, the new message last), and when that run ends the bridge sends the leading batch stacked on its leaf: each message its own user row, one answer under the last. A slash command is a turn of its own. Without the flag the 409 stays. Full rules in [async-subagents](async-subagents.md).

**Steering (SSE plan phase 5).** Queued messages that are plain text (no slash command) for the agent that is running do not have to wait for the end: the run reads them at its next step, just before its next model call, once that step's tool results are in. The bridge rings a Redis doorbell `run:{run_id}:steer` (`engine/inference/steering.py`, after the queue's commit); the agents service's `SteeringMiddleware` checks it before each model call (one `EXISTS`) and, when it is rung, claims them through `POST /v1/internal/conversations/{conversation_id}/interjection/claim` (internal secret, owner-checked), answered `200 {"messages": [{content, queued_at}, ...]}` or `204`. The claim takes the **leading** messages of `queued_messages` the run may read — queued behind this run, plain text, for this agent, while the run is still active — under the same row lock as the run-end send, so each message is read by the run **or** sent after it, exactly once. The first message that does not qualify ends the claim, so it and everything after it keep their order and wait for the run end; the doorbell is cleared. Each claimed message enters the agent's state as its own `HumanMessage` (`additional_kwargs.lc_source = "user_interjection"`), in order, so it is in the checkpoint like any message, and the normalizer emits one `USER_INTERJECTION` `{text, queued_at}` per message, which the timeline draws as a `user_interjection` block where it was read. Only the main agent of an interactive run steers (`STEERING_ENABLED`); everything fails open — a Redis or bridge failure means the message is sent at the run end, as before. **Each is also kept as its own message** (migration `0052`): the claim writes one `messages` row per claimed message — sender `user`, `kind = 'interjection'`, parented on the answer that read it — in the same transaction that takes it off the queue. It is **not a turn of the branch tree**: `ConversationTable.messages` leaves these rows out (so no branch, no leaf, no conversation-list entry, and compaction still sees the answer as the last turn); search, embeddings and the data export read `messages` directly and include it. When the bridge sends a full history (`full_seed`), each one goes right before the answer that read it (`history.with_interjections`). A **retry** carries the retried answer's interjections onto the new answer (`steering.carry_interjections`, in the start's `before_commit`), which gets them after its user message and shows them as `USER_INTERJECTION` at its start; an **edit** starts clean. Rolling the bridge back below that migration fails to load a conversation with such a row (see the migration's docstring).

**Send now (SSE plan phase 6).** While queued messages wait (they are not steerable, or the run has not reached its next step yet), the composer's queue (`features/chat/components/ComposerTaskNotices.tsx`) has a **Send now** button. It is the normal stop: the UI cancels the run, and the run-end hook (`engine/inference/tasks/wakeups.on_run_finished`) sends the queue's next batch whenever a run ends, a cancelled one included — the leading plain messages for one agent, stacked on that run's leaf and answered once. No extra endpoint is involved.

**Reasoning effort.** A user message may carry `"effort"` — how hard a reasoning model thinks on this turn: `minimal`, `low`, `medium`, `high` or `xhigh` (`schema.base.EffortLevel`; anything else is a 422, and so is an effort on a non-user message). `init_message` stores it in `messages.effort` for `new`, `send`, `edit` and `shared_continue`; the composer queue parks it with each message's text and re-sends it. When the run is built, `effort_context` (`engine/inference/effort.py`) adds `context.effort` from the run's user message — **only** when it has one, so a run without it sends exactly the config it sent before. `retry` reuses the same user message and the HITL `/resume` legs share the same config block, so both keep it. **A retry handed to another agent** (the picker's) runs with the effort a send to that agent would use: the client sends it as the payload's top-level `effort` (retry only, else a 422), the bridge stores it on the new **answer** row's `messages.effort`, and `effort_context(user_message, answer=run)` prefers the answer's level over the prompt's (the prompt is never rewritten). Without one (the picker agent takes no effort) the prompt's applies, and the agents service runs a model that does not list the level on its nearest one (`nearest_effort`). A same-agent retry copies the retried answer's own effort, so it runs as that answer did. An **edit** carries its effort on its message: the composer's pick when the edit goes to the picked agent (`effortForEdit`), else the original message's. The agents service sends the level on every model call of the run — the main agent, every sub-agent and background task — and maps it onto each provider's setting; a model that does not list it gets its **nearest** listed level (ties go to the lower one; `none` only for `none`, so Off on a model without it runs on its lowest level), and a model that takes no effort gets nothing; the composer learns which levels to offer from `GET /v1/agents/{user_id}/{agent_id}/model` (`{agentSlug, model, efforts, defaultEffort}`, proxied from the agents service). In the UI, `RunSettingsPicker` (`features/chat/components/`), one button left of the dictation button ("⚙ Auto · Med"; the icon alone on a phone, amber on Autopilot), opens a panel with the approval mode as four icon tabs and the effort as a scale of the model's levels; the effort part shows only while that list is non-empty; the pick is remembered per agent in localStorage (`effortStorage.ts`) and falls back to `defaultEffort`, then the middle level (`features/chat/lib/effort.ts`). `buildUserMessage` (`features/inference/messagePayload.ts`) adds `effort` only for the agent the pick was made for; while the model info loads, or if it fails, messages go without one and sending is never blocked.

<a id="local-time"></a>**Local time (time zone and locale).** Every run start — `new`, `send`, `edit`, `retry`, `shared_continue`, a send that may be queued, and a "Try it" message (`POST /v1/agents/{user_id}/custom/try`) — carries the browser's `"timeZone"` (IANA, `Intl.DateTimeFormat().resolvedOptions().timeZone`) and `"locale"` (`navigator.language`), added by the API layer (`shared/lib/clientClock.ts`, contract `ClientClockSchema`). Both are **hints, never trusted and never an error**: `schema.base.ClientTimeZone` keeps a zone only if it is in `zoneinfo.available_timezones()` and `ClientLocale` a tag only if it has a BCP-47 shape (≤ 35 chars); anything else validates to `None`. The route keeps the valid pair on the user's row (`users.time_zone` / `users.locale`, `remember_client_clock` in `engine/inference/local_time.py`; a missing value never clears a stored one, `updated_at` untouched) **before** the queue check, so a queued send uses it too. When the run is built, `local_time_context` reads them back — the scheduled task's own `timezone` wins for a scheduled fire — re-checks them, and adds `context.time_zone` / `context.locale` next to `effort` and `model_overrides`, each **only** when known. That is how headless runs (scheduled fires, task wake-ups, queued sends) get the user's last known zone. Same shared block, so retry and `/resume` legs keep it. Which app sent the message goes the same way: the route reads it off the request (`engine.account.devices.device_of`: a session cookie is the website, a bearer token the mobile app), keeps it as `users.last_client` and adds `context.client` (`web` / `app`), except on a scheduled fire, which nobody sent. Only the zone *name* travels: the time itself is always the agents service's clock. The agents service re-validates both and puts a `<context>` line in that zone in front of the run's **new user message** — `<context>Sent Saturday, 5 December 2026, 18:42 (Europe/Athens, UTC+02:00) — 16:42 UTC · locale el-GR · user likely in or near Athens</context>`, UTC only without a zone — never in the system prompt: a minute-resolution clock there changed the provider's cached prefix every minute and lost the cache for the whole history behind it. The line is stored in the agent's checkpoint with that message, so later turns replay it unchanged; a HITL `/resume` adds no message and no line (see [agents-service reference](../development/agents-service-reference.md#message-context-line)). The chat never shows it: the UI reads messages from `chat_db`, which keeps what the user typed. A background sub-agent inherits the zone through its launch token and its brief is stamped the same way. Workflow runs carry neither, and a compaction summary is made from the messages without the line.

The response is always (except the 202 above):

```json
{
  "detail": "ConversationDetail",
  "summary": "ConversationSummary",
  "run": "InferenceRunOut (built from the AI message row by build_run_out_from_message)",
  "message": "MessageOut for the AI placeholder"
}
```

The `detail` and `summary` are the source of truth for the UI immediately after start. The `run` shape is a view over the AI message — its `id` is the assistant `message_id`, and `runId` and `message_id` are interchangeable everywhere a run is referenced (URL params, stream path, cancel endpoint, Redis stream key). If the user switches conversations after the request returns, a later conversation detail fetch plus active-run hydration can reconstruct the same state.

---

## Full Sequence

```mermaid
sequenceDiagram
    participant UI as Agentic UI
    participant Bridge as dialogue_bridge
    participant PG as Postgres
    participant Redis as Redis Stream
    participant Task as InferenceRunManager task
    participant Agents as agents service

    UI->>Bridge: POST /v1/inference/runs/{user_id}/start {mode, message, path}
    Bridge->>PG: Validate user ownership and active-run conflicts
    Bridge->>PG: Persist user-side action for mode
    Bridge->>PG: INSERT AI placeholder (streaming_status='queued', streaming_message_path)
    Bridge->>PG: SET conversation.active_assistant_message_id
    Bridge->>PG: COMMIT
    Bridge->>PG: Reload conversation detail and placeholder; build InferenceRunOut from message
    Bridge->>Task: launch(message.id)
    Bridge-->>UI: {detail, summary, run, message}

    UI->>UI: Apply returned detail/summary/run/message
    UI->>Bridge: GET /v1/inference/runs/{user_id}/{run_id}/events (SSE, no cursor)
    Bridge-->>UI: event: snapshot {run incl. rawEvents so far}

    Task->>PG: UPDATE message streaming_status=running
    Task->>PG: Load conversation + message history
    Task->>Agents: POST /agents/{slug}/stream

    loop AG-UI chunks
        Agents-->>Task: AG-UI SSE frame
        Task->>Task: apply_event: seq-stamp + append to coalesced log + aggregates
        Task->>Redis: XADD {"type":"events","run":<meta>,"events":[chunk events]}
        Redis-->>Bridge: XREAD BLOCK ... -> {seq, payload}
        Bridge-->>UI: event: event, id: seq, data: frame
        UI->>UI: reduceTimelineEvents(run.timeline, payload.events)
    end

    Task->>PG: Terminal write: AI message + conversation (single transaction)
    Task->>Redis: XADD terminal payload + EXPIRE stream 1h
    Bridge-->>UI: event: terminal {final state}
    UI->>UI: Apply payload, clear active run and sidebar streaming state
```

## Database Execution Map

The inference flow is designed so live streaming does not write to Postgres per chunk. Postgres work happens at start, task startup, terminal finalization, hydration, and cancel. Per-chunk durability lives in Redis Streams (`inference:run:{message_id}:events`), not the database.

```mermaid
sequenceDiagram
    participant UI as Agentic UI
    participant Start as start_inference_flow
    participant Runs as create_inference_run_record
    participant Task as InferenceRunManager task
    participant H as SSE handler
    participant Redis as Redis Stream
    participant PG as Postgres

    UI->>Start: POST /runs/{user_id}/start

    rect rgb(35, 35, 35)
        Note over Start,PG: Start request transaction
        Start->>PG: SELECT current user for route ownership dependency
        Start->>PG: SELECT conversation + messages + attachments for ownership/path validation
        alt mode = new
            Start->>PG: INSERT conversation
            Start->>PG: INSERT first user message + attachments/blobs
        else mode = send
            Start->>PG: INSERT user message + attachments/blobs
            Start->>PG: UPDATE conversation preview/timestamps from user message
        else mode = edit
            Start->>PG: INSERT edited user sibling + attachments/blobs
            Start->>PG: UPDATE conversation preview/timestamps from user message
        else mode = retry
            Start->>PG: No user message INSERT
        else mode = shared_continue
            Start->>PG: SELECT active share
            Start->>PG: INSERT copied conversation
            Start->>PG: INSERT copied snapshot messages + attachments/blobs
            Start->>PG: INSERT continuation user message + attachments/blobs
        end
        Runs->>PG: SELECT stale queued AI messages (streaming_status='queued') for conversation
        opt stale queued message without live task
            Runs->>PG: UPDATE stale AI message streaming_status=failed + error fields
            Runs->>PG: CLEAR conversation.active_assistant_message_id if needed
        end
        Runs->>PG: SELECT count(active streaming messages for user)
        Runs->>PG: SELECT active streaming message for conversation
        Runs->>PG: INSERT AI placeholder (streaming_status='queued', streaming_message_path, streaming_started_at)
        Runs->>PG: UPDATE conversation.active_assistant_message_id + last_message_at
        Start->>PG: COMMIT
    end

    rect rgb(30, 42, 55)
        Note over Start,PG: Response hydration after commit
        Start->>PG: SELECT conversation detail + messages + attachments
        Start->>PG: SELECT AI placeholder + attachments/blobs (build_run_out_from_message)
    end

    par Observer connects
        UI->>H: GET /runs/{user_id}/{run_id}/events?since=<seq>
        H->>PG: SELECT AI message (by id + ownership), then release the session
        alt streaming_status terminal
            H->>PG: SELECT conversation + agent for snapshot
            H-->>UI: event: snapshot
            H-->>UI: event: terminal, end of response
        else still streaming
            H->>Redis: XREAD BLOCK ... STREAMS ...:events <since|0>
        end
    and Task starts
        Task->>PG: SELECT AI message by id
        Task->>PG: UPDATE message streaming_status=running
        Task->>PG: COMMIT
        Task->>PG: SELECT conversation detail + messages + attachments
        Task->>PG: SELECT agent metadata if not already cached
    end

    loop Every AG-UI stream chunk
        Task->>Task: Accumulate content/thinking/rawEvents in memory
        Task->>Redis: XADD inference:run:{id}:events MAXLEN~20000 payload=<json>
        Redis-->>H: replay frame to every connected observer
        H-->>UI: event: event (id = stream id)
        Note over Task,PG: No Postgres read or write per chunk
    end

    rect rgb(55, 40, 35)
        Note over Task,PG: Terminal finalization
        Task->>PG: SELECT AI message + attachments/blobs
        Task->>PG: UPDATE AI message: content / reasoning_steps / reasoning_time_seconds / raw_events / error fields / streaming_status / streaming_completed_at
        Task->>PG: SELECT conversation by id
        Task->>PG: CLEAR conversation.active_assistant_message_id (if pointing at this message)
        Task->>PG: UPDATE conversation preview/timestamps
        Task->>PG: COMMIT
    end

    Task->>Redis: XADD terminal payload
    Task->>Redis: EXPIRE inference:run:{id}:events 3600s
    Redis-->>H: terminal frame
    H->>PG: build final payload (build_terminal_payload)
    H-->>UI: event: terminal (final state)
    H-->>UI: end of response
```

| Moment | Database work | Redis work | Why it exists |
| --- | --- | --- | --- |
| Start request | Ownership/path reads, mode-specific writes, active-stream checks, AI placeholder insert with `streaming_*` columns, conversation active pointer update, one commit | — | Makes the whole user action durable before the UI observes it |
| Response hydration | Conversation detail + placeholder reloads, run shape built from the message row | — | Returns canonical backend state to the UI |
| Stream connect/reconnect | AI message + conversation summary reads (terminal snapshot path), or message lookup only (live path) | `XREAD BLOCK` from the supplied `since` cursor (or `0` for full backlog) | Lets the UI recover from refresh, navigation, container restart, or transient network blips |
| Task startup | Message `streaming_status` update, conversation/history read, agent metadata read | — | Prepares the request sent to the agents service |
| Stream chunks | No database execution | `XADD` per parsed AG-UI event with `MAXLEN ~ 20000` trim | Keeps token streaming latency independent of DB writes; durable in Redis up to the trim cap |
| Terminal finalization | AI message + conversation update, conversation active pointer clear, one commit | Final terminal `XADD` + `EXPIRE 3600s` on the stream key | Persists the final answer and removes active streaming state |
| Cancel, optional | Message `streaming_status='cancelling'`; if no live task, full cleanup + commit | Cancel event published into the stream | Makes cancellation visible immediately and clears orphaned active state |

---

## Phase 1 - Backend-Owned Start

The router is intentionally thin. `router/inference/runs.py::startInferenceFlow()` validates CSRF/session/rate limit, calls `engine/inference/start.py::start_inference_flow()`, launches the run, and returns the already-built response.

`start_inference_flow()` does the orchestration:

1. Dispatches by `payload.mode`.
2. Validates conversation ownership before any existing-conversation write.
3. Rejects unsupported modes or missing mode-specific fields.
4. Persists the user-side action for `new`, `send`, `edit`, and `shared_continue`.
5. Uses the existing user prompt for `retry`.
6. Calls `create_inference_run_record()` to create the AI placeholder with `streaming_status='queued'` and the run snapshot columns.
7. Commits once.
8. Reloads and returns `ConversationDetail`, `ConversationSummary`, the `InferenceRunOut` shape built from the message row, and the placeholder `MessageOut`.

```mermaid
flowchart TD
    A["POST /runs/{user_id}/start"] --> B{mode}
    B -->|"new"| C["init_conv()<br/>conversation + first user message"]
    B -->|"send"| D["validate conversation + path<br/>init_message(user)"]
    B -->|"edit"| E["validate target user message<br/>init_message(user sibling)"]
    B -->|"retry"| F["validate target AI message<br/>use its parent user message"]
    B -->|"shared_continue"| G["load active share<br/>clone snapshot + continuation user message"]
    C & D & E & F & G --> H["create_inference_run_record()"]
    H --> I["INSERT AI placeholder<br/>(streaming_status='queued',<br/> streaming_message_path,<br/> streaming_started_at)"]
    I --> K["SET conversation.active_assistant_message_id"]
    K --> L["COMMIT"]
    L --> M["Reload detail/message;<br/>build_run_out_from_message"]
    M --> N["launch(message.id)"]
    N --> O["Return start response"]
```

`create_inference_run_record()` also enforces:

- one active stream per conversation, backed by `uq_messages_one_active_stream_per_conversation` (partial unique index on `streaming_status IN ('queued','running','cancelling')`)
- per-user active-run limits (`SELECT COUNT(*) FROM messages WHERE user_id = ? AND streaming_status IN active`)
- stale queued-message cleanup before creating a new placeholder
- no compaction in progress on the conversation: the Redis lock `compaction:{conversation_id}` that a manual compaction holds turns a run start into a 409 (plan 34, [context-compaction](context-compaction.md))
- message lineage validation before storing `streaming_message_path`

If `launch()` raises after the DB commit, the router marks the run as failed with `mark_run_launch_failed()` and returns a 500. That prevents a queued run from being left active forever.

---

## Lineage Rules

Inference history is branch-aware. The backend does not blindly trust the client path.

- `messagePath` entries must all belong to the conversation.
- Each entry must be parent-linked to the next entry.
- For `send`, the path must end at the selected parent before the new user message is inserted.
- For `edit`, the target must be a user message; the new user message is a sibling under the original parent.
- For `retry`, the target must be an AI message; the run parent is that AI message's parent user message.
- The stored run `message_path` is rebuilt by the backend and ends in the new AI placeholder.

This matters for branching: editing and retrying should create siblings, not overwrite existing messages or accidentally run against a stale branch.

---

## Delta-Payload Inference & Durable Checkpoint Resume

The agents service keeps a **durable LangGraph checkpoint** per branch (an `AsyncPostgresSaver` over the `agent_runtime` database — see [agent-development.md](../development/agent-development.md)). Because the branch's graph state survives across turns, the bridge no longer re-sends the full reconstructed conversation on every turn. `InferenceRunManager._run` ([`engine/inference/runs/manager.py`](../../magenticx/dialogue_bridge/engine/inference/runs/manager.py)) chooses a payload mode, re-derived from the message tree via `nearest_committed_ai` ([`inference.py`](../../magenticx/dialogue_bridge/engine/inference/history.py)):

| Payload mode | When | What the bridge sends to `/agents/{slug}/stream` |
| --- | --- | --- |
| `delta_resume` | `send` on a branch whose leaf AI ancestor already committed a checkpoint on the run's `checkpoint_thread_id` | **Only the new user turn** (the run's user message and any user messages stacked right above it, `history.stacked_user_turn`) + `configurable.thread_id = checkpoint_thread_id`; the agent resumes its durable checkpoint |
| `delta_fork` | `edit`/`retry` where the parent branch has a committed checkpoint | The new message + `fork_from: {thread_id, checkpoint_id}`; `/stream` seeds the fresh thread from the parent's checkpoint (`seed_thread_from_checkpoint`) before running |
| `full_seed` | No committed checkpoint to resume/fork from — new conversation, a pre-migration branch, `shared_continue`, or a never-committed fork target | The **full reconstructed history** (`prepare_inference_history`; a nested conversation's begins with its parent's branch) as the cold seed; the branch becomes checkpoint-backed once this run commits |

`prepare_inference_history` (full reconstruction) is now used **only** on the `full_seed` path — it is the cold-start fallback, not the every-turn default. The agents `/stream` endpoint no longer wipes the checkpoint at stream start (durable threads must survive a re-issued run).

### Capture-back — `CHECKPOINT_COMMITTED`

So the bridge can record which durable checkpoint a run produced (for the next turn's resume/fork), the agent emits a **terminal AG-UI custom event** `CHECKPOINT_COMMITTED {thread_id, checkpoint_id}` (emitter method `checkpoint_committed`, type `CHECKPOINT_COMMITTED` in [`events.py`](../../magenticx/agents/harness/agui/events.py)). `InferenceRunRuntime.apply_event` captures it, and `_finish_run` persists `checkpoint_id` (alongside the already-stamped `checkpoint_thread_id`) on the AI message row. A branch's leaf AI message therefore always carries the head its next turn resumes from.

### The run's MCP access bundle (plan 46)

Which MCP servers a run may open, and the credentials for them, travel beside the run config — never inside it. Every `/agents/{slug}/stream` and `/agents/{slug}/resume` body gets a **top-level** `mcp_access` field (`{"servers": [...]}`), built by `_mcp_access_field` in [`engine/inference/runs/legs.py`](../../magenticx/dialogue_bridge/engine/inference/runs/manager.py) from the run owner's registry and secrets (`engine/agents/mcp_access.py` `build_bundle`). The full rules are in [mcp-servers.md § Phase 5](mcp-servers.md); what matters for a run:

| Rule | Detail |
| --- | --- |
| Rebuilt for every leg | `_do_stream` and `_do_resume` each build it just before their request, so a resume after a long HITL pause carries a fresh OAuth token. An access token with less than `MCP_OAUTH_REFRESH_LEEWAY_SECONDS` (300 s) left is refreshed while the bundle is built |
| One request body only | Added to the outgoing body, never to `request_payload`, the run config (`configurable` / `context` are checkpointed), Redis, the event log or a log line |
| Absent when there is nothing to send | MCP off on the bridge (`MCP_GATEWAY_URL` empty) → no field. The registry unreadable (`SQLAlchemyError`) → no field, logged `mcp_access_unavailable`. Without the field the run has no MCP tools |
| A server, never the run | A server whose secret cannot be opened (KMS down, rate-limited) or that has no saved credential is left out, logged `mcp_server_skipped`; the run goes on without its tools |
| Stripped on arrival | The agents take it out of the request before anything reads the config (`utils/mcp_access.py` `take_mcp_access`); a copy a caller put inside `config.context` is removed (`mcp_access_in_context`). An invalid bundle is a 422 that never echoes its content |

The run's `tool_config` also changes once per run: after the plan 39 filter, `default_ask_first` turns **Ask first** on for every tool of the user's own servers that has no explicit choice (see [user-preferences.md § User-server tools](user-preferences.md#user-server-tools-plan-46)).

---

## Phase 2 - Detached Task Lifecycle

`InferenceRunManager.launch(run_id)` creates an `asyncio.Task` for `_run(run_id, cancel_event)` and stores the task and cancellation event in memory. The task:

1. Marks the run as `running`.
2. Loads static run metadata and the prepared message history.
3. Starts `_do_stream()` against the agents service.
4. Races the stream task against `cancel_event.wait()`.
5. Finishes as `completed`, `cancelled`, or `failed`.

```mermaid
flowchart TD
    A["_run starts"] --> B["SET run.status=running"]
    B --> C["Load run metadata and inference history"]
    C --> D["stream_task = _do_stream(...)"]
    C --> E["cancel_waiter = cancel_event.wait()"]
    D & E --> F["asyncio.wait(FIRST_COMPLETED)"]
    F --> G{winner}
    G -->|"cancel"| H["cancel stream task<br/>_finish_run(cancelled)"]
    G -->|"stream raises"| I["_finish_run(failed)"]
    G -->|"RUN_ERROR event"| I
    G -->|"stream completes"| J["_finish_run(completed)"]
    H & I & J --> K["publish terminal snapshot"]
```

Terminal status is idempotent and authoritative. A run that has already failed or cancelled cannot later be marked completed by a late stream result.

---

## Phase 3 - AG-UI Event Log Keeping

The bridge streams the agents service response as AG-UI events. Its primary job is **log keeping**: every event is stamped with a monotonic `seq` and appended to `raw_events` — the full per-run event log the UI replays into its timeline, both live and on hydration. Runtime updates do not write to the database; the log is persisted once at terminal.

Appending coalesces consecutive delta events so the stored log stays block-lossless without per-token entries:

- `TEXT_MESSAGE_CHUNK`/`TEXT_MESSAGE_CONTENT` with the same `messageId` + namespace merge into one event with a concatenated `delta`; the merged event keeps the `seq` of the **last** merged wire event and gains `timestampEnd`.
- `TOOL_CALL_ARGS` with the same `toolCallId` merge the same way. The agents service streams a call's arguments as fragments while the model writes them (coalesced there to one event per ~80 ms or 2 KB — see [agui-protocol.md § Streamed tool-call arguments](../development/agui-protocol.md#streamed-tool-call-arguments)); the live relay passes every fragment through as it came, and the stored log keeps one event per call. Parallel calls whose fragments interleave stay separate entries, joined per `toolCallId` by the UI.
- The UI timeline concatenates a call's `TOOL_CALL_ARGS` deltas into `argsText` (the arguments' JSON) and reads it leniently while it streams (`shared/lib/partialToolArgs.ts`): `write_file` shows its file pane with the newest lines, `execute` its command typing in, `edit_file` its diff building, an MCP tool its argument rows. A stored run's single `{"name", "args"}` delta is unwrapped on fold.
- `SUBAGENT_EVENT` envelopes merge one level down when they share a `task_id` and carry mergeable inner deltas. The agents service no longer emits them (every sub-agent is a background task since plan 41's cut-over); the rule stays for the legacy streams of older answers.
- `THINKING_TEXT_MESSAGE_CONTENT` pieces merge the same way: every thought is bracketed by its START and END, so consecutive pieces are always one thought, and hydration shows the steps the live stream did.
- `TOOL_CALL_RESULT` content (top-level and SUBAGENT_EVENT-wrapped) is truncated at `settings.inference.tool_result_max_chars` (default 16000) with a `"truncated": true` flag; the agent saw the full output, only the stored/streamed copy is cut.
- CUSTOM `TOOL_OUTPUT_DELTA` (a running `execute` call's output, see [sandboxed-execution.md § Live output](sandboxed-execution.md#live-output)) is relayed live but **never stored** — not in `raw_events`, not in a task's captured log (`LIVE_ONLY_EVENTS` in `append_coalesced`, top level or inside `SUBAGENT_EVENT`): the call's `TOOL_CALL_RESULT` replaces it. A reload mid-command shows the output from then on. `TOOL_DRAFT` (a sub-agent's start or a chart while the model writes it, see [agui-protocol § Calls without a card](../development/agui-protocol.md#calls-without-a-card-tool_draft)) is live only in the same way: `TASK_LAUNCHED` or `RENDER_CHART` replaces it.
- Every other event passes through unchanged. In particular the citation event of plan 42 — CUSTOM `SOURCES`, value `{"tool_call_id", "sources": [{id, url, title, snippet, tool}]}`, emitted right after its tool card — has no coalesce key and is not a tool result, so it is stored, streamed, snapshotted and persisted to `messages.raw_events` exactly as the agents service sent it (two consecutive `SOURCES` events stay two entries). A background task's captured log (`conversation_tasks.raw_events`) keeps it the same way. The logs are capped by event count, not bytes (`REDIS_STREAM_MAXLEN` for the stream, `ASYNC_TASKS_RAW_EVENTS_MAX` for a task's log, whose oldest events are dropped past it), so a ~15 KB `SOURCES` event is never cut; a task log trimmed past its cap can lose an old one, which is why the sources are also stored per conversation and read through `GET /v1/conversations/{uid}/{cid}/sources` (see [conversation-management.md](conversation-management.md)).

Alongside the log, `apply_event` maintains flat aggregates — `content`, `thoughts`, the usage totals, `pending_interrupts` — for previews, search, voice read-aloud, export, usage and the HITL pause decision only. **They are never the source of the rendered timeline**; that is always a fold over `raw_events`, plans and sub-agents included.

After each upstream chunk the task publishes one delta frame to the Redis stream:

```json
{"type": "events", "run": {"<slim run meta>": "...", "pendingInterrupts": 0, "updatedAt": "..."}, "events": ["<the chunk's seq-stamped AG-UI events>"]}
```

Frames are O(chunk), not O(run). `RUN_ERROR` is appended to the log, then the run is marked failed and the terminal snapshot published.

---

## Phase 4 - Observation (SSE)

A run is observed over **Server-Sent Events**: `GET /v1/inference/runs/{user_id}/{run_id}/events` (`text/event-stream`, `router/inference/runs.py` `stream_inference_run_events`). The frames are a snapshot on a fresh subscribe, one event per Redis stream entry with its `seq`, then the DB-built terminal state. The body is `stream_run_sse` (`engine/inference/runs/stream.py`), which frames the output of `stream_run_events` below.

```text
event: snapshot                       ← fresh subscribe only; no id (the sentinel is never a cursor)
data: {run incl. the full coalesced rawEvents so far}

id: 1732300000000-0                   ← the Redis entry id = the resume cursor
event: event
data: {"type":"events","run":{…},"events":[…the new AG-UI events of ONE upstream chunk…]}

: ping                                ← after INFERENCE_SSE_HEARTBEAT_SECONDS (15) without a frame

event: terminal                       ← DB-built final state; then the stream ends
data: {…}
```

```mermaid
sequenceDiagram
    participant UI as Browser
    participant H as SSE handler
    participant SR as stream_run_events
    participant Redis as Redis Stream
    participant PG as Postgres

    UI->>H: GET …/events?since=<seq> (session cookie)
    H->>PG: SELECT AI message (id + ownership), release the session
    H->>SR: stream_run_events(run_id, since=since)
    alt message is terminal
        SR->>PG: build snapshot from message + conversation + agent
        SR-->>H: ("__snapshot__", payload)
        H-->>UI: event: snapshot
    else fresh subscribe (no cursor) on an in-flight run
        SR->>Redis: capture last entry id (cursor anchor)
        SR->>SR: build_live_snapshot() from the in-process runtime
        SR-->>H: ("__snapshot__", {run incl. full coalesced rawEvents})
        H-->>UI: event: snapshot
        loop live-tail from the captured cursor until terminal
            SR->>Redis: XREAD BLOCK <read_block_ms> STREAMS ...:events <cursor>
            Redis-->>SR: [(seq, payload), ...]
            H-->>UI: event: event (id = seq)
        end
    else reconnect with a since cursor
        loop replay + live-tail until terminal seq seen or client disconnect
            SR->>Redis: XREAD BLOCK <read_block_ms> STREAMS ...:events <since>
            Redis-->>SR: [(seq, payload), ...]
            H-->>UI: event: event (id = seq)
        end
    end
    H->>PG: build final payload (build_terminal_payload)
    H-->>UI: event: terminal (final state), end of response
```

- **Resume** with `?since=<seq>` or the `Last-Event-ID` header (the query wins); anything that is not a Redis entry id (`<ms>-<n>`) is a `400` (`utils/validators.validate_stream_cursor`). A run that is not the caller's, or does not exist, is a `404` — answered before any byte is streamed.
- **Auth and limits** are the normal HTTP dependencies: `validate_userId` (the session cookie, bound to the path's user; `401`) and `stream_connect_rate_limit` (per user, `STREAM_CONNECT_RATE_LIMIT_*`, 20 per 60 s; `429`). The same budget covers the conversation channel and the task drill-down. The DB session is released before streaming. Being plain HTTP, the stream is covered by CORS: a page on a foreign origin is never allowed to read the response.
- **Smooth by construction** — the rules that keep the stream free of bursty lag: deltas only, never the whole run per token; one SSE event per stream entry, written as soon as it is read; the heartbeat (`utils/sse.py` `with_heartbeat`) waits on the *same* pending Redis read, so nothing is buffered, dropped or cancelled in between and a slow client simply reads behind; `Cache-Control: no-cache, no-transform` (no compression on the way, e.g. Cloudflare) and `X-Accel-Buffering: no`, which the agentic_ui nginx passes on (`proxy_pass_header`) so Nginx Proxy Manager does not buffer either. The nginx stream locations also set `proxy_buffering off`, `gzip off`, `Connection ""` and 3600 s timeouts.

The live snapshot makes Redis `MAXLEN` trimming irrelevant for late subscribers: instead of replaying the stream from 0, a fresh subscriber gets the full coalesced log in one frame and tails only new deltas. The cursor anchor is captured **before** the snapshot is built, so events published in between appear both in the snapshot and as deltas — harmless, because the client skips any event whose per-event `seq` it has already folded (`timeline.lastSeq`). If the run is active but this process has no live runtime for it (e.g. a different replica owns the task), the generator falls back to a plain replay from the beginning of the stream.

**Terminal delivery is defended at three layers**, so a run can never finish on the backend while the UI stays in streaming state:

1. **Idle guard in the tail loop** — when an `XREAD` poll times out with no events, `read_since` invokes an `on_idle` callback that checks the run's `streaming_status` in Postgres; a terminal status ends the generator. This unblocks consumers whose terminal stream entry was lost (publish raced the subscribe, stream trimmed) — without it the loop would block forever and the response would never end.
2. **Terminal frame carries the payload** — the closing `event: terminal` is built fresh from the DB by the handler. The client applies it like a snapshot before resolving, so the run flips to its real status even if the terminal stream entry never reached this connection. A `null` payload (build failure) degrades to a bare terminal.
3. **Clean-resolve safety net in the client** — when the stream resolves cleanly but the run is somehow still active in state, `observeRunId` re-subscribes once after ~1 s; the server answers a finished run with its DB snapshot. The resolve path also clears the run's `AbortController` registration, so the run can be observed again.

The client (`shared/lib/api/inference-stream.ts`, `connectInferenceStream`) reads the stream with `fetch` + the shared reader (`shared/lib/api/sse.ts` `readSseStream`, also used by workflow runs), through `requestRaw`, so a 401 gets the usual silent refresh-and-retry. It tracks `lastSeenInferenceSeq` per run (the Redis entry id, distinct from the per-event `seq`); on any drop that is not user-initiated — `0`/`429`/`5xx`, or a stream that ends without its terminal frame — it reconnects with backoff (250 ms → 500 → 1 s → 2 s → 5 s → 10 s → 15 s → 30 s, then holding at 30 s — a run paused at an approval may wait for minutes) and `?since=` the latest cursor. Any frame received resets the backoff; an offline tab waits for `online` (`waitUntilOnline`) instead of retrying. Missed events are replayed from Redis up to the 1 h post-terminal TTL. `400`/`401`/`403`/`404` are final and stop it (`PermanentInferenceStreamError`).

Multiple observers per run are supported natively — Redis Streams fan out reads, so each SSE response is an independent `XREAD` consumer.

---

## Phase 5 - Terminal Write

`_finish_run()` is the only durable Postgres write after start. In one transaction it updates:

- AI `MessageTable` row: `content`, `reasoning_steps`, `reasoning_time_seconds`, `raw_events`, `is_error`, `error_message`, `streaming_status`, `streaming_completed_at`, and `checkpoint_id` (the durable checkpoint head captured from the terminal `CHECKPOINT_COMMITTED` event; `checkpoint_thread_id` was already stamped at run creation)
- `ConversationTable`: clears `active_assistant_message_id` (if pointing at this message), updates `last_message_preview` and `last_message_at`

After commit, the task emits one final terminal event to the Redis stream and applies `EXPIRE` with `terminal_ttl_seconds` (default 3600). Then it runs the **run-finished hooks** (`register_run_finished_hook`, called with the run id once the terminal frame is out): plan 41's hook (`engine/inference/tasks/wakeups.on_run_finished`) sends the conversation's **queued messages first** (the next batch, stacked), and only when nothing was queued (or the batch could not be sent) wakes the orchestrator **once** for a background task whose settle is still unhandled — the safety net for the window "last model call done, slot not yet freed". See [async-subagents](async-subagents.md). Connected SSE observers receive the terminal frame and the response ends. Late reconnects within the TTL window can still replay the full backlog from Redis; reconnects after expiry get a one-shot Postgres snapshot from `stream_run_events`. The UI treats terminal `streaming_status` as authoritative and clears `activeRunId`/`isStreaming` even if an older summary still contains active flags.

---

## Phase 6 - Cancel Flow

```mermaid
sequenceDiagram
    participant UI as Browser
    participant Bridge as dialogue_bridge
    participant PG as Postgres
    participant Manager as InferenceRunManager
    participant Task as Run task

    UI->>Bridge: POST /runs/{user_id}/{run_id}/cancel
    Bridge->>PG: UPDATE message streaming_status=cancelling, streaming_cancel_requested_at=now()
    Bridge->>Manager: request_cancel(message_id)
    Bridge-->>UI: InferenceRunOut(status=cancelling)
    Bridge-->>Redis: XADD {"type":"events","events":[],"run":{status:"cancelling",...}}
    Redis-->>UI: SSE event: event (status-only delta)

    alt live task exists
        Manager->>Task: cancel_event.set()
        Task->>Task: cancel agents HTTP stream
        Task->>PG: _finish_run(cancelled)
        Task->>Redis: terminal XADD + EXPIRE
        Redis-->>UI: SSE event: terminal (final state)
    else task not live
        Bridge->>PG: mark cancelled and clear conversation active pointer
    end
```

Cancel interrupts the agents HTTP stream at the next await inside the bridge task; it does not wait for the next agent chunk.

---

## Phase 6.5 - HITL Approval (Resume Flow)

When the underlying LangGraph graph hits `__interrupt__`, the upstream `/stream` HTTP body ends *without* an error frame — the run is alive but paused. The bridge needs to recognise this and wait for an approve/reject signal from the user before re-launching the graph with `Command(resume=...)`.

### Detection

The bridge's `InferenceRunRuntime.apply_event` registers pending interrupt **identities** in `pending_interrupt_ids`, keyed by `interrupt.id`:

- Top-level `CUSTOM HITL_INTERRUPT` → `register_interrupt(value)`
- `CUSTOM SUBAGENT_EVENT` whose inner `event` is a `CUSTOM HITL_INTERRUPT` → `register_interrupt(inner.value)` (the blocking `task` path's shape; no longer emitted since plan 41's cut-over — an approval inside a background task pauses the task, not the run, see [async-subagents](async-subagents.md))

In those legacy streams a **sub-agent interrupt arrives through both shapes** (same `interrupt.id`), so registration dedupes — the second envelope is a no-op. This must never be a bare counter: counting both envelopes (+2) while each resume resolves one (−1) drifts the count upward across resume legs, and the run then waits for a resume forever after its genuine completion.

When `_do_stream` returns "completed", `_run` inspects the set:

- empty (`pending_interrupts == 0`) → genuine terminal → `_finish_run("completed")`.
- non-empty → keep the task alive and race `cancel_waiter` vs a per-run `resume_event`.

### Resume round-trip

```mermaid
sequenceDiagram
    participant UI as Browser
    participant Bridge as dialogue_bridge
    participant Manager as InferenceRunManager
    participant Task as Run task
    participant Agents as agents service
    participant Redis as Redis Stream

    Note over Task: _do_stream returned; pending_interrupts > 0
    Task->>Task: await resume_event vs cancel_event

    UI->>Bridge: POST /v1/inference/runs/{user}/{run}/resume<br/>{interruptId, threadId, decision, reason?, value?}
    Bridge->>Manager: request_resume(run_id, payload)
    Manager->>Task: store payload + set resume_event
    Bridge-->>UI: 200 InferenceRunOut

    Task->>Task: pop payload, resolve_interrupt(interrupt_id)
    Task->>Redis: XADD events frame with CUSTOM BRIDGE_HITL_RESOLVED<br/>{interrupt_id, decision, reason} — also appended to raw_events
    Task->>Agents: POST /agents/{slug}/resume<br/>AgentResumeRequest{thread_id, interrupt_id, decision, value, reason}
    Agents->>Agents: compile against shared AsyncPostgresSaver; select thread_id
    Agents->>Agents: aget_state → verify pending interrupt id matches request
    Agents->>Agents: build Command(resume={interrupt_id: {"decisions": [...]}})
    Agents->>Agents: graph.astream(command, config)
    Agents-->>Task: AG-UI SSE frames (resumed run)
    Task->>Redis: XADD inference:run:{id}:events
    Redis-->>UI: SSE frames via existing observer
    Note over Task: loop again if another interrupt arrives,<br/>otherwise normal terminal flow
```

The agents service compiles every `/stream` and `/resume` request against **one process-wide `AsyncPostgresSaver`** (accessor in `harness/checkpointer/store.py`: `get_checkpointer()`), opened in the FastAPI lifespan over a durable connection pool. The resume request — which creates a fresh agent instance — just selects the same `thread_id` and `aget_state` returns the paused state from the `agent_runtime` database. If the targeted interrupt is no longer pending (advanced/duplicate click) the resume endpoint returns 409 and the bridge marks the run failed with a user-readable message.

**`thread_id` is the branch-scoped `checkpoint_thread_id`, not `run.id`.** The bridge sets `configurable.thread_id = run.checkpoint_thread_id` ([`engine/inference/runs/`](../../magenticx/dialogue_bridge/engine/inference/runs/)) — durable and **shared by every run on a branch**, so a continue resumes the branch's prior state and a HITL resume rehydrates the same paused checkpoint. Edit/retry mint a fresh thread (seeded copy-on-fork from the parent), keeping sibling branches isolated. The per-run identity — AG-UI `message_id`, the normalizer's `_RUNS` key, the stream/Redis run key — is `run.id`, passed separately as `context.run_id`. (Keying the checkpoint by `conversation_id` was the original "agent sees every branch" bug; keying it by `run.id` then prevented any cross-turn resume, which the branch-scoped thread now restores without leaking across branches.)

**Checkpoint lifecycle — durable, reaped only on conversation delete.** The checkpoint is durable history, not scratch space:

- `/stream` no longer releases anything on entry — a re-issued run must keep its committed checkpoint so it can resume.
- At the end of every `/stream` and `/resume` leg, the agents service probes `compiled.aget_state(run_config).interrupts` via `utils.release_checkpoint_unless_paused`. This now manages **only the normalizer's in-process run memory** (keyed by `run_id`: the background-task launches it already announced): if an interrupt is parked → keep it for the next `/resume`; otherwise drop it. It **never deletes the Postgres checkpoint**. Threads are removed only by the conversation-delete reap (`adelete_thread`).

### Decision payload shape

LangChain's `HumanInTheLoopMiddleware` expects `Command(resume={"decisions": [...]})` where the decisions list has one entry per pending tool call (the middleware validates the count). The agents-side `/resume` endpoint reads the pending interrupt's `action_requests` from the checkpoint snapshot: `decisions` gives one per action, a single `decision` is replicated N times. Per-decision shape:

| User intent | Decision dict | Effect inside LangChain middleware |
| --- | --- | --- |
| approve | `{"type": "approve"}` | Tool executes normally. `reason`/`value` from the bridge are dropped — LangChain's `ApproveDecision` has no `message` slot. |
| reject | `{"type": "reject", "message": req.reason or "User rejected this action."}` | Tool does **not** execute. A `ToolMessage` with `content=<message>` is appended in its place and the agent loop continues, so the agent can adapt to the rejection rather than terminating. The default message is mandatory — LangChain raises `KeyError` if `message` is missing. |

### `ask_user` pauses

The agent's `ask_user` tool pauses on its own interrupt (`interrupt.value = {"type": "ask_user", "questions": [{id, question, options, multiple}]}`), resumed through the same route. `approve` + `value: {"answers": [{"id": "q1", "selected": [...], "text": "..."}]}` becomes `Command(resume={"answers": [...], "skipped": false})`; `reject` becomes `Command(resume={"answers": [], "skipped": true})`. A malformed value or an unknown question id is a 422. The bridge's `BRIDGE_HITL_RESOLVED` marker also carries the `answers`.

### The approval card

While a tool approval is pending, the composer is replaced by the approval card ([`HitlInputTakeover.tsx`](../../magenticx/agentic_ui/src/features/chat/components/HitlInputTakeover.tsx); the same card in the agent builder's Try it; the card itself is [`ApprovalCard.tsx`](../../magenticx/agentic_ui/src/features/chat/components/ApprovalCard.tsx)). Each gated call is presented by [`lib/approvalActions.ts`](../../magenticx/agentic_ui/src/features/chat/lib/approvalActions.ts) as one sentence (a verb and what it acts on, worded as its step is: `Write report.md`, `Search the web for "…"`), a line of facts (`via Tavily · 5 results`, `+16 · Markdown · 16 lines`) and the one detail worth reading, opened as the card's own lower panel: a file as highlighted code with line numbers, an edit as a diff, a command in a black terminal (never cut), a brief as Markdown, pages, or any other call's arguments as fields (a list of plain values as comma text, a value written in Markdown rendered). Lines wrap; a long file or brief starts cut with a fade and a full-width "Show all". The tool tile's colour says how far the call reaches (amber runs code or reaches an outside service, red cannot be undone); there is no risk label. An MCP tool is matched to its server in the user's server list ([`lib/mcpToolDirectory.ts`](../../magenticx/agentic_ui/src/features/chat/lib/mcpToolDirectory.ts): a `<prefix>__` name by the prefix the bridge derives from the server id, a bare name by the server that serves it), so its tile shows that server's logo or site icon on a white plate (outlined in the tone), the facts line says `via GitHub`, and the server's own hints set the tone (a trusted read-only tool is neutral, a destructive one red). The card lays itself out by its own width (a container query at 30rem), not the screen's, since it is narrow in the Try it panel too. Once answered, the ask leaves the flow and fades into its one-line receipt in 200 ms (`approval_parts/ApprovalSurface.tsx`): only transform and opacity move, the room it gives back is given at once.

- **One call:** Deny / Allow sit beside the ask (on a narrow card, two equal halves under it). One click on either is the whole answer: an optional reason can be written before, in the field under the ask, and goes with Deny; no key in it sends or decides anything. With other approvals queued, the facts line says `1 of N waiting`.
- **Several calls in one turn:** one row each with its own ✕ / ✓ (✕ marks it denied and offers an optional reason, again undoes it), a row's panel opened on demand (a panel opens and closes as an accordion, its height and opacity animated over 0.3 s so the rows below and the card's edge follow smoothly; an exception to the no-height-animation rule, taken because transform-only layout animation still jumped; reduced motion swaps at once), and a footer with one dot per row, "N of M decided", Deny all (sends at once) and Send. Every row must be decided before Send; the decisions go together, one per `action_request`. On Autopilot, an undecided batch offers **Allow all N** as one explicit click.
- **Allow for this chat** stands between Deny and Allow when the approval offers it (a row of its own on a card under 42rem), and in the footer of several calls of the same tool while none is decided. It allows them all and stops asking for that tool in this conversation.
- **The approval mode is not on the card.** It is set in the row under the composer only (plan 39), or with Shift+Tab while typing.

After the send the card collapses to one line (`Allowed · …` / `Denied · … — "reason"`); a failed send shows the error with **Try again**, which resends the same decisions. A sub-agent task's approval is the same card, at the foot of the agent's conversation in the side panel and the agent map, and inline in the task's drill-down ([`TaskApprovals.tsx`](../../magenticx/agentic_ui/src/features/chat/components/message_parts/TaskApprovals.tsx)): a line above the ask names the sub-agent and its task, the decisions — one per call, as here — go to the task's own run (`POST /v1/tasks/{user}/{task}/resume`), and a card mounted again after its decision went out shows a neutral `Decision sent` line until the task's log resolves the interrupt.

### Allow for this chat

One exact tool that no longer asks in one conversation ([`chat_allows.py`](../../magenticx/dialogue_bridge/engine/inference/chat_allows.py); the rule itself is the agents service's, [tool-harness](../development/tool-harness.md#allowed-for-this-chat)).

- **Allowing:** the resume body of a run or a task carries `"allowForChat": true`, with `interruptId` and an approval of every action (else 422). The bridge reads the tool's key from the pending interrupt (`offered_chat_allow`; for a task, from the task's own events) and answers 409 when it offers none. It stores the key in `conversations.allowed_tools`, publishes it to `approval:{conversation_id}` (`allowed`, the live mode and gates untouched), and only then sends the approval on, so it holds from the agent's next model call. A refused approval undoes it. Approvals already waiting keep their cards.
- **Taking back:** `DELETE /v1/conversations/{user}/{conversation}/allowed-tools?key=<tool key>` → `{"allowedTools": [...]}`. The running agent is told first; when Redis cannot be reached the answer is 503 and nothing changes. The composer's Approvals panel lists the tools under the modes, five rows and then a scroll of its own ([`AllowedToolsList.tsx`](../../magenticx/agentic_ui/src/features/chat/components/AllowedToolsList.tsx)).
- **Where it shows:** `allowedTools` (tool keys) on the conversation's detail and summary. Every change goes to the person's other screens as the conversation's row; a private chat's goes on its own stream.
- **What starts empty:** a new, forked, nested or shared-continued conversation. A shared link never carries it.

### interrupt_id contract

Every `HITL_INTERRUPT` event carries `value.interrupt.id` — the LangGraph interrupt's unique id, captured in [`normalizer.py`](../../magenticx/agents/harness/agui/normalizer.py). The full chain uses this id, **not** `thread_id`, for dedup and resolution tracking:

- UI: the timeline reducer ([`lib/timeline.ts`](../../magenticx/agentic_ui/src/features/inference/timeline.ts)) dedupes interrupts on `interrupt.id` and flips their status when the `BRIDGE_HITL_RESOLVED` marker arrives; `isDecisionInFlight(runId, interruptId)` (`useInferenceRuns`, shared through `useHitl()`) covers the window between the accepted resume and the marker frame: the card says "Decision sent", and only the marker settles it.
- Bridge → agents: `ResumeInferenceRunBody.interruptId` (`shared/lib/api/inference.ts`) → `InferenceRunResumeIn.interruptId` → `_do_resume` body field `interrupt_id` → `AgentResumeRequest.interrupt_id`.
- Agents: `build_resume_command` ([`utils/hitl_resume.py`](../../magenticx/agents/utils/hitl_resume.py)) looks the id up among the pending interrupts and answers 409, listing the stale and the pending ids, when it is not one of them (e.g., a duplicate click after the run advanced).

Why this matters: every HITL within a single run shares that run's checkpoint `thread_id` (now the branch-scoped `checkpoint_thread_id`). Deduping on `thread_id` would silently drop every interrupt after the first in a multi-interrupt run — exactly the "second HITL never shows" bug.

### Failure modes

- **Cancel during wait** — the `cancel_waiter` wins the race, `_finish_run("cancelled")` runs, terminal Redis event published, the SSE response ends.
- **Pause past its limit** (plan 06) — a run of a hidden agent whose command sets `pause-minutes` (the catalog's `pauseSeconds`; `/research`: 30 min) waits on the user at most that long, counted from the start of the pause. The wait then times out: the manager appends `CUSTOM BRIDGE_RUN_EXPIRED {reason: "pause_timeout", seconds}` to the answer and ends the run `cancelled`, which frees the conversation's slot. The limit is read once per run (`command_agents.pause_limit_seconds`); every other agent waits as long as it takes, and a catalog outage applies no limit (fail-open). In process: a bridge restart ends the run anyway.
- **No paused task on the bridge** (e.g., bridge process restart, run already terminated) — `request_resume` returns False, route returns 409.
- **No pending interrupt on the agents service** — if `aget_state` finds no parked interrupt for the thread (e.g. already drained), `/agents/{slug}/resume` returns 409; `_do_resume` catches it and marks the run failed.
- **Stale interrupt click** — agents `/resume` returns 409 ("targeted interrupt is no longer pending") if `req.interrupt_id` is not one of the pending interrupts.
- **Multiple interrupts in one run** — the loop in `_run` simply runs again. Each resume call decrements the counter and re-enters `_do_resume`. The UI surfaces the next card because dedup is by `interruptId`, not `threadId`.
- **Reject is non-terminal** — after `_do_resume` returns "completed" following a reject, `_run` checks `pending_interrupts`. If the agent emitted another HITL in response to the rejection it loops; otherwise it falls into normal terminal completion.

---

## Phase 7 - UI Hydration and Sidebar State

`useInferenceRuns` is the only AG-UI observer in the frontend.

- `beginRun()` calls `startInference(userId, request)`.
- It applies the returned `detail`, `summary`, `run`, and placeholder `message`.
- It opens the run stream via `connectInferenceStream(userId, runId, applyRunEvent, controller.signal)`: SSE at `/v1/inference/runs/{user_id}/{run_id}/events`.
- The client tracks the last-seen `seq` per run in `lastSeenInferenceSeq`. Transient drops trigger backoff reconnects with `since=<seq>`; missed events replay from Redis. A final status (`400`/`401`/`403`/`404`) ends the stream; the hook then re-observes the run on a timer instead of showing an error toast, and a dead session surfaces through the usual sign-out path.
- On mount, it calls `getActiveInferenceRuns(userId)` for the running rows; each run says how many approvals it waits for (`pendingInterrupts`).
- **Only the open conversation's run is observed.** Each stream is a connection held open, and over HTTP/1.1 (local, `http://localhost:8050`) a browser allows six per site for all its tabs: with one per running conversation, a few windows used them up and a conversation just opened stayed empty until another run ended. Leaving a conversation closes its stream but keeps what was folded, so coming back shows it at once; the new stream starts with a whole snapshot. The other rows (working, waiting, done) follow from the person's stream.
- When active-run hydration returns, conversations not returned as active are cleared locally.
- Terminal events always clear `runsByConversation`, `activeRunId`, and `isStreaming` for that conversation.
- **Fold every frame, publish once per animation frame** (plan 45). `applyRunEvent` folds each frame into `runsRef` synchronously and in order (`mergeRunEvent` → `reduceTimelineEvents`), so no event — no thinking delta — is ever dropped or merged. Only the hand-off to React waits: an ordinary token frame marks its conversation for the next animation frame (`createFrameScheduler` in `features/inference/frameScheduler.ts`, with a 100 ms timer beside `requestAnimationFrame` for background tabs), and `publishRun` then sets the run map, the sidebar row, the open conversation and the thinking state once for the whole burst. A frame is published **at once** when it is a snapshot, terminal or update frame, carries a message or a summary, is the run's first, changes its status, ends it, or changes its pending approvals — so approval cards and the end of a run never wait a frame. The "decision sent" bookkeeping (`settleDecisionsForRun`) still runs per frame, with the frame's own arrival time.

### Send UX lifecycle (optimistic echo → transition dot → first signal)

The composer send path (`createInferenceHandlers.handleSendMessage`) renders ChatGPT-style perceived latency around the backend-owned start:

1. **Optimistic echo.** On submit, a `temp-`-prefixed user `MessageOut` (content + base64 attachment previews) is appended immediately — before `POST /start`. On a brand-new chat, `createConversationMessageSetter` builds a temporary conversation shell (**empty id**) so the hero view swaps to the conversation instantly; `beginRun()` replaces any empty-id shell with the server detail, and ChatPage's URL-promotion effect treats the empty id as "no conversation yet" so the shell is never navigated to. On start failure the temp row (and shell) roll back and the draft + attachments are restored to the composer.
2. **Transition dot until the agent's first signal.** `showAiTransition` turns on at submit and is cleared by `applyRunEvent` only when the run shows real activity — a timeline block, a thought, a pending HITL interrupt, or a terminal status. The `/start` snapshot alone is *not* a signal: until the first real frame, `thinkingState` stays unset (a stale done-state from a previous run is dropped so the dot's branch-visibility check passes on retry/edit branches) and the assistant placeholder renders nothing (`ChatMessage` suppresses `AgentRunTimeline` for a live reply whose timeline has zero blocks — otherwise the empty-timeline "Reasoning…" shimmer would double up with the dot).
3. **Run-gated reply identity.** `ChatBody` resolves the streaming reply as `activeRunAssistantMessageId ?? thinkingState.branchPath[last]` — the active run is authoritative for its whole lifetime, so the reply's action bar stays hidden and its live timeline stays attached from `/start` through terminal/stop, including the pre-first-signal window and reload-mid-run. The AI action bar appears only when the run ends (completed, failed, or cancelled).

Edit and retry share the same dot semantics (set at submit, cleared on first signal / rolled back on error). Send/edit/retry all clear the dot in their error paths only — the success path leaves clearing to `applyRunEvent`.

**Edit and retry switch branches first, then show the dot.** Before `POST /start`, `showOptimisticBranch` (`features/inference/inference.ts`) appends a `temp-` row as the newest sibling under the parent and selects it: for an edit, the edited prompt (with its kept and new files); for a retry, an empty AI placeholder, which `ChatMessage` renders as nothing. The old branch's later messages leave the screen at once, and only then does `showAiTransition` turn on, so the dot never sits under the old answers during the round-trip. The server detail replaces the temp row when the run starts (the new sibling lands at the same index); a failed start removes it and restores the previous selection.

### The live chain of thought

A thinking block that is still running stays **collapsed**: its header follows the run's events (`liveCoTTitle` — the newest thought's headline, the tool in use, *Writing summary.md…* while a write's arguments stream) and under it a greyed **peek** shows the newest step (`ChainOfThoughtPeek` in `shared/ui/ai-elements/chain-of-thought.tsx`; a long thought clamped to three lines, never cut by a fixed height). When the next step arrives the old one lifts out and the new one rises in; opening the block replaces the peek with its rows (finished thoughts on one line, steps of one kind together; [agui-protocol.md](../development/agui-protocol.md) § The "Worked for …" rows), and the peek is gone once the block is done, when the header says how long it took and what was done, counted (*Worked for 9s · 3 file reads, 2 MCP tools*; *Thought for 4s* with thoughts alone; [agui-protocol.md](../development/agui-protocol.md) § The "Worked for …" rows). It stays on one line: what does not fit fades out at the right edge (`FadingLine`), and the whole text is on hover. The whole line of every such row opens and folds it, not only its arrow; a sub-agent's name inside a row opens that agent's panel instead. Nothing opens by itself (`TimelineSequence`: a block is open only when the user opened it). The block's content, each tool step and the sub-agent card all open and fold as a height animation (`shared/ui/reveal.tsx`, used by the shared `Collapsible`), interruptible and reduced-motion aware, so nothing below jumps. How each tool step looks: [tool-harness.md](../development/tool-harness.md).

### Scrolling while a run streams

`ChatBody` owns the chat's scroll position (`features/chat/components/ChatBody.tsx`, the geometry in `lib/streamScroll.ts`): a new turn glides the question to the top, then a spring follows the answer while the reader is pinned. The rules that keep it still:

| Situation | What happens |
| --- | --- |
| The reader scrolls | Only their own input detaches the follow: a wheel or touch drag upward, a scroll key (outside a field), the scrollbar (a pointer held on the scroller). A scroll event with no such input in the last 250 ms is the layout moving the view — content shrinking under it and the browser clamping it, another feature holding a spot, an over-scroll bounce — and never detaches (it used to, which stopped the follow for the rest of the run). Back within reach of the bottom re-attaches |
| Content shrinks under the view while streaming | A `ResizeObserver` (after layout, before paint) grows the spacer below the content and puts the view back, so the clamp is never painted |
| The column re-wraps while streaming (the canvas opening or closing) | The question held at the top (or, without one, the newest line) keeps its place on screen in that frame; the follow continues from there |
| At rest, the reader at the newest content | Stays there through any resize — the conversation's rows finishing their layout as it opens, the composer growing (an approval card), an image loading at the end |
| At rest, the reader further up | The browser's scroll anchoring (`overflow-anchor: auto`, only then) keeps what they are reading in place when something above changes size; while streaming, or pinned at the bottom, anchoring is off (`none`): two writers would read as a jump |
| A run ends | Before paint, the spacer keeps the room the view needs where it was |
| The edges | The viewport has `overscroll-behavior-y: none`: pushing past the top or the bottom neither bounces nor scrolls the page around the chat |
| Opening the canvas from a message | `keepInView` holds the clicked element in place while the column re-wraps — unless the chat is following a stream (`data-follow` on the viewport), where the follow owns the view |

The collapsed chain of thought's peek keeps its tallest height while it shows (a short step replacing a tall one does not pull the answer up), and a running command's panel stays interactive inside it (scroll its output, open or close it).

### Re-entering a mid-stream conversation

`MessageTable.content` / `raw_events` are written to the DB only inside `_finish_run`. A `getConversationDetail` fetched while a run is mid-stream therefore returns the empty placeholder row. The placeholder is mounted as-is: the streaming assistant message renders from the **live run timeline** (`runsByConversation[conversationId].timeline`), which `useInferenceRuns` folds incrementally from SSE frames — and which the fresh-subscribe snapshot frame fully reconstructs the moment the observer attaches, including for a HITL-paused run where no further delta is coming. There is no message-overlay step anymore; the live state never flows through `ConversationDetail`.

One helper still bridges branching:

- **`deriveBranchSelectionsForActiveRun(detail)`** — walks `run.messagePath` and returns a `{parentId → siblingIndex}` map so the visible branch contains the running assistant message. Without this, the conversation can load on a default sibling branch where the streaming message isn't rendered at all (typical when the run is on a retried/edited branch).

Call sites:

- [`handlers/conversations.ts::handleConversationSelect`](../../magenticx/agentic_ui/src/features/chat/handlers/conversations.ts) — branch-snap runs between `getConversationDetail` and `setCurrentConversation` so the very first render is on the right path.
- [`useActiveRunBranchSnap.ts`](../../magenticx/agentic_ui/src/features/chat/hooks/useActiveRunBranchSnap.ts) session-restore effect — same snap, for users reopening the app on a mid-stream conversation.
- [`useActiveRunBranchSnap.ts`](../../magenticx/agentic_ui/src/features/chat/hooks/useActiveRunBranchSnap.ts) once-per-run effect — guarded by `snappedRunIdRef`, fires when `runsByConversation` populates *after* the conversation is already mounted. Closes the race in the session-restore case where `getConversationDetail` returns before `getActiveInferenceRuns` does. The ref guard ensures the user is free to navigate branches manually after the initial snap; a brand-new run later in the same session gets its own snap.

The IndexedDB UI snapshot intentionally does not persist transient streaming state. Serialized and deserialized conversation summaries force `activeRunId: null` and `isStreaming: false`; after rehydrating a snapshot, the app fetches fresh conversations and active runs from the backend.

---

## One Conversation on Every Screen — the Conversation Channel

A user can have the same conversation open on the web and on the phone at once, and both show the same thing. Every run, whoever started it, is announced as `{"type": "run_started", "run": InferenceRunOut, "from_queue": bool}` on the **conversation channel**: a per-conversation Redis Stream (`conversation:{id}:channel`, capped, EXPIREd a day after its last frame) tailed by `GET /v1/conversations/{user_id}/{conversation_id}/events` (SSE). That covers a start a person makes on any device (`new`, `send`, `edit`, `retry`, `shared_continue`: `startInferenceFlow` publishes it right after the launch) and the runs the server starts itself (plan 41): a **wake-up run** (a background task's subtree settled; its input is a `kind = task_notification` notice row), the **queued composer messages** being sent, and a **scheduled fire**. A builder's "Try it" trial is not announced. The same channel carries background-task frames (`task`) and the composer queue's state (`queue`). A stream rather than pub/sub so a reconnect with `since` loses nothing, and so no state lives in process memory. Details: [async-subagents](async-subagents.md).

The frame goes out after the start is committed, so the user message and the answer's placeholder can be read at once. What a screen does with it:

```mermaid
sequenceDiagram
    participant A as Screen A (sends)
    participant B as Bridge
    participant S as Screen B (same conversation)
    A->>B: POST …/start
    B->>B: commit the message + placeholder, launch
    B-->>A: run_started (it has the answer's row: nothing to do)
    B-->>S: run_started
    B-->>A: 201 detail + run
    S->>B: GET the conversation (the answer's row is new here)
    S->>B: GET …/runs/{run}/events
    B-->>A: answer frames
    B-->>S: the same answer frames
```

**One rule on every screen:** when the server says a run began, or the screen is back after not listening, it reads again what it lacks.

- **A run began.** The screen looks for the answer's row in the open conversation. If it is there, there is nothing to do: that is the case for the screen that started the run, which first waits for its own start to be answered (`startSettled`), since the frame can come earlier. If it is missing, the conversation is read again. That brings the messages and `activeRunId`; the run is then followed through the ordinary run stream, and `useActiveRunBranchSnap` moves once to the branch that holds it, so an edit or a retry made elsewhere shows too.
- **The screen is back.** Frames are not replayed to a client that gives no `since`, and the web gives none. When its tab comes back into view it reads the open conversation and the sidebar's first page again, so chats made, renamed or deleted elsewhere follow too; when the channel opens again, the conversation. At most once every 3 seconds (`useScreenSync`).

The merge (`mergeStoredConversation`) keeps optimistic messages, rows that are newer on this screen and the branch the user is reading, and returns the same object when nothing changed.

**Sending from a screen that is behind.** The web sends every message of a stored conversation with `queue_if_busy: true`, so a run it does not know of queues the message instead of refusing it (files and canvas edits keep the 409). When that run has already ended, `_append_user_message_start` puts the message after the newest one that follows the parent it named (`newest_message_below`) instead of opening a hidden branch. Only what follows that parent is looked at, so a send on an older branch the user chose stays on it; a follow-up to a hidden agent's answer (a workflow draft, a research report) stays under that answer when the conversation has moved on with another agent. The start's `detail` always says where the message went.

### The list is live too

A conversation that is not open has no channel on this screen, yet its row must go up and spin the moment it starts working on the phone. So each person has a stream of their own, `user:{id}:rows` (same class, caps and expiry as the channel), with five frames:

| Frame | When |
| --- | --- |
| `{"type": "conversation", "conversation": ConversationSummary, "waiting": bool \| null}`: the row as it now is (`null`: the change does not say whether the answer waits, so a screen keeps what it knows) | An answer begins (`publish_run_started`, whoever started it), waits for an approval (`waiting: true`), goes on or ends; a rename (also a written title), pin, archive, unread or read mark, "Save chat", a fork, a change made by an agent |
| `{"type": "conversation_removed", "conversation_id"}` | A delete; those nested under it went with it |
| `{"type": "conversation_groups", "groups": [...]}`: all the user's [groups](conversation-management.md#groups) as they now are | One was made, renamed, moved or deleted, or a workflow went into or out of one |
| `{"type": "scheduled_task", "task": ScheduledTaskOut}`: a [schedule](scheduled-tasks.md) as its row now is | It was made or changed; a run of it began, waits, ended or was skipped; one of its chats changed (also by being read) |
| `{"type": "scheduled_task_removed", "task_id"}` | It was deleted; its chats may be ordinary ones now, so a screen reads its list again |

`engine/conversations/live_rows.py` tells it (`tell_screens`, and `tell_screens_of_run` as a run-finished hook). A private or trial conversation is in no list and is never told.

**One connection for each screen.** A browser allows six connections to one host over HTTP/1.1, so the list has none of its own while a conversation is open: that conversation's channel carries these frames too, without a `seq` (they never move its cursor). A screen with no conversation open listens to `GET /v1/conversations/{user_id}/sidebar/events` (SSE), the list alone. The channel starts with the `queue` frame, the list's stream with nothing.

On the web `useLiveSidebar` puts the row in its place (`mergeLiveRow`), and each time either stream opens it reads the sidebar's first page again for what was missed before. A row of a page not loaded yet is left for that page. The open conversation's unread mark stays the screen's own to say (`useSeenOnScreen`). Not told live: chats put away by the automatic archive, which the next read brings.

**Tasks outlive runs.** A sub-agent is no longer part of the run that started it: the run ends right after `start_async_task` returns, while the task keeps running in the agents service. Its events are on its own stream (`task:{id}:events`, drill-down stream `/v1/tasks/{user_id}/{task_id}/events` (SSE)), its state in `conversation_tasks`.

---

## Shared Conversation Continuation

Shared continuation uses the same start endpoint and run lifecycle as normal chat.

```mermaid
flowchart TD
    A["Shared page Continue"] --> B["POST /v1/inference/runs/{user_id}/start<br/>mode=shared_continue"]
    B --> C["load active share token"]
    C --> D["clone full share snapshot into user's workspace"]
    D --> E["append continuation user message"]
    E --> F["create AI placeholder + run"]
    F --> G["return owner conversation detail + run"]
    G --> H["UI navigates to the owned copied conversation"]
```

The original shared conversation is not mutated. The copied conversation belongs to the authenticated user and behaves like any normal conversation after creation.

---

## Provider keys and blocking (plan 47)

Every run runs on the **run owner's** own provider keys. Before a run row exists (`create_run_and_respond` → `model_availability.require_run_models`, for new / send / edit / retry / shared-continue starts, the composer queue, task wake-ups, Try it and scheduled fires alike), the bridge asks the agents service for the agent's model slots (`GET /agents/{uid}/{slug}/model-slots`), applies the user's per-slot overrides (`user_agent_model_overrides`) and refuses unless every effective slot's provider is **active**: `409 {code: "provider_inactive" | "provider_key_invalid", providers, agentId}`, or `428 {code: "provider_key_missing"}` when nothing usable is set up. A new conversation is refused before its title call. There is no fallback to another provider.

The run worker checks again when it starts (a provider may go off while a run is queued) and keeps the provider ids (never keys) for the run. **Every leg** — the `/stream` call and each `/resume` — opens the keys again from the run owner, each checked active, and sends them in one header, `X-Provider-Credentials: {"<provider_id>": "<key>"}`. The overrides ride the run context as `model_overrides` (next to `effort`, `time_zone` and `locale`; absent for a trial, which runs its draft as written). The key is never in the body, the run config, the checkpoint, the Redis event log or a database row.

| Upstream answer | What the bridge does |
| --- | --- |
| `401 {detail: {code: "provider_key_invalid", provider}}` on a leg | Marks that provider `broken`, fails the run with "… rejected your key …" |
| A `RUN_ERROR` event with `code: "provider_key_invalid"` and `provider` | Marks that provider `broken`; the run fails as for any run error |
| `428 provider_key_missing` | Fails the run with the set-up message |
| A provider off before a resume leg | That leg fails with "OpenAI is off. Turn it on or pick another model." — no call is made |

See [keys-and-providers](keys-and-providers.md).

## Sharp Edges and Behavioral Notes

- **A silent agent sends keepalives.** The bridge reads the agents stream with a 180 s read timeout (`HTTP_INFERENCE_READ_SECONDS`) and fails the run with `httpx.ReadTimeout` when no byte arrives for that long. A working agent can be silent longer — a reasoning model thinking before a long tool call, a slow tool — so `/stream`, `/resume` and the workflow stream go through `with_keepalive()` (`harness/agui/keepalive.py`): after every 15 s of silence it sends `: keepalive`, an SSE comment `parse_sse_bytes` skips. Only an agent that is truly gone times out. The stream runs in one task of its own (the MCP session's anyio scopes and the context variables need that), feeding a queue the response reads; a client that goes away cancels it.
- **MCP credentials ride the leg, not the run.** The `mcp_access` bundle is rebuilt for each `/stream` and `/resume` request and lives only in that request body; nothing about it is in the run config, the checkpoint, Redis or the event log. A server dropped from one leg's bundle (a secret that would not open) can be back on the next.
- **Start is atomic; launch is not part of the DB transaction.** The AI placeholder commits before `launch()`. If launch fails, the bridge marks the message `streaming_status='failed'` so the conversation is not left active.
- **The run id is the assistant message id.** There is no separate `inference_runs` table — every reference to `run_id` in URLs, SSE frames, Redis stream keys, and runtime caches is the AI `messages.id`. The LangGraph checkpoint key is a **different** id — the branch-scoped `checkpoint_thread_id` — shared across a branch's runs.

- **The bridge sends a delta payload, not the full history, when a branch is checkpoint-backed.** `delta_resume`/`delta_fork` send only the new user turn — the run's user message and the user messages stacked right above it, oldest first (`history.stacked_user_turn`; more than one only when queued messages went out stacked) — plus the durable `thread_id` or `fork_from`; the agent resumes/seeds from its `agent_runtime` checkpoint. Full reconstruction (`full_seed`) is the cold-start fallback only — a branch with no committed checkpoint yet (new conversation, pre-migration branch, `shared_continue`, never-committed fork target).
- **One active stream per conversation.** The backend pre-checks, and the partial unique index `uq_messages_one_active_stream_per_conversation` enforces active statuses `queued`, `running`, and `cancelling`. A `send` with `queue_if_busy` is queued (202) instead of refused; a wake-up that finds the slot taken does nothing and lets the active run pull the task's result.
- **A wake-up run inherits `scheduled_task_id` from the run that started the task tree**, so a scheduled task's wake-ups stay non-interactive (`run_is_interactive`) and count as that task's runs (a fire is skipped while one is active).
- **Streaming has no intermediate DB writes.** Per-chunk durability lives in Redis Streams (`MAXLEN ~ 20000` delta frames). A refresh during a live run doesn't even need the backlog: the fresh-subscribe snapshot frame carries the full coalesced log from the in-process runtime, and only new deltas tail after it. Terminal commits the final state to Postgres.
- **Reconnect is transparent up to 1 h after terminal.** The SSE client resumes with `since=<lastSeenSeq>`; the Redis stream is kept alive for `terminal_ttl_seconds` (default 3600 s) after `streaming_status` flips terminal.
- **Startup cleanup fails orphaned active streams.** On bridge startup, AI messages stuck in `streaming_status IN ('queued','running','cancelling')` from a previous process are transitioned to `failed` and conversation active pointers are cleared (`cleanup_orphaned_inference_runs`).
- **Stale queued messages are cleaned before creating a new placeholder.** This protects conversations from a queued AI row left behind before task launch.
- **`RUN_ERROR` is terminal failed.** It cannot later become completed.
- **Frontend snapshots must not restore spinners.** Sidebar streaming indicators come from fresh backend summary/detail or active-run hydration, not persisted UI cache.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Start endpoint | [magenticx/dialogue_bridge/router/inference/runs.py](../../magenticx/dialogue_bridge/router/inference/runs.py) | `startInferenceFlow()` |
| Backend start orchestration | [magenticx/dialogue_bridge/engine/inference/start.py](../../magenticx/dialogue_bridge/engine/inference/start.py) | `start_inference_flow()` and mode helpers |
| Run creation and lineage | [magenticx/dialogue_bridge/engine/inference/runs/records.py](../../magenticx/dialogue_bridge/engine/inference/runs/records.py) | `create_inference_run_record()` |
| Lineage validation | [magenticx/dialogue_bridge/engine/inference/history.py](../../magenticx/dialogue_bridge/engine/inference/history.py) | `resolve_inference_message_path()` |
| Task lifecycle | [magenticx/dialogue_bridge/engine/inference/runs/manager.py](../../magenticx/dialogue_bridge/engine/inference/runs/manager.py) | `InferenceRunManager._run()` |
| Stream loop | [magenticx/dialogue_bridge/engine/inference/runs/legs.py](../../magenticx/dialogue_bridge/engine/inference/runs/legs.py) | `RunLegs._do_stream()` (inherited by `InferenceRunManager`) |
| MCP access bundle per leg | [magenticx/dialogue_bridge/engine/inference/runs/legs.py](../../magenticx/dialogue_bridge/engine/inference/runs/legs.py) + [engine/agents/mcp_access.py](../../magenticx/dialogue_bridge/engine/agents/mcp_access.py) | `_mcp_access_field()`, `build_bundle()`, `default_ask_first()` |
| MCP bundle intake (agents) | [magenticx/agents/router/inference.py](../../magenticx/agents/router/inference.py) + [utils/mcp_access.py](../../magenticx/agents/utils/mcp_access.py) | `_run_mcp_access()`, `take_mcp_access()`, `open_mcp_sessions()` |
| Runtime accumulator | [magenticx/dialogue_bridge/engine/inference/runs/runtime.py](../../magenticx/dialogue_bridge/engine/inference/runs/runtime.py) | `InferenceRunRuntime.apply_event()` |
| Terminal write | [magenticx/dialogue_bridge/engine/inference/runs/finish.py](../../magenticx/dialogue_bridge/engine/inference/runs/finish.py) | `_finish_run()` |
| Observer generator | [magenticx/dialogue_bridge/engine/inference/runs/](../../magenticx/dialogue_bridge/engine/inference/runs/) | `stream_run_events()`, `SNAPSHOT_SEQ_SENTINEL`, `InferenceRunManager.build_live_snapshot()` |
| Redis event log | [magenticx/dialogue_bridge/engine/inference/event_log.py](../../magenticx/dialogue_bridge/engine/inference/event_log.py) | `RedisEventLog.append()`, `.read_since()`, `.last_entry_id()`, `.mark_terminal()` |
| Run stream endpoint (SSE) | [magenticx/dialogue_bridge/router/inference/runs.py](../../magenticx/dialogue_bridge/router/inference/runs.py) + [engine/inference/runs/stream.py](../../magenticx/dialogue_bridge/engine/inference/runs/stream.py) | `stream_inference_run_events()`, `stream_run_sse()`, `build_terminal_payload()` |
| Cancel path | [magenticx/dialogue_bridge/engine/inference/runs/](../../magenticx/dialogue_bridge/engine/inference/runs/) | `request_run_cancel()`, `InferenceRunManager.publish_run_status()` |
| HITL resume path | [magenticx/dialogue_bridge/engine/inference/runs/](../../magenticx/dialogue_bridge/engine/inference/runs/) | `InferenceRunRuntime.pending_interrupts`, `InferenceRunManager.request_resume()`, `_do_resume()`, `request_run_resume()` |
| Bridge resume route | [magenticx/dialogue_bridge/router/inference/runs.py](../../magenticx/dialogue_bridge/router/inference/runs.py) | `resumeInferenceRun()` route |
| Agents resume endpoint | [magenticx/agents/router/inference.py](../../magenticx/agents/router/inference.py), [utils/hitl_resume.py](../../magenticx/agents/utils/hitl_resume.py) | `resume_agent()` route, `build_resume_command()` |
| Durable checkpointer accessor | [magenticx/agents/harness/checkpointer/store.py](../../magenticx/agents/harness/checkpointer/store.py) | `set_checkpointer()`, `get_checkpointer()`, `has_checkpointer_initialized()` — single process-wide `AsyncPostgresSaver` |
| Copy-on-fork seeding | [magenticx/agents/harness/checkpointer/fork.py](../../magenticx/agents/harness/checkpointer/fork.py) | `seed_thread_from_checkpoint()` (used by `/stream` on `fork_from`) |
| Run-memory release | [magenticx/agents/utils/checkpointer.py](../../magenticx/agents/utils/checkpointer.py) | `release_checkpoint_unless_paused()` — drops the normalizer's per-`run_id` run memory only; never deletes Postgres |
| Payload-mode decision + thread allocation | [magenticx/dialogue_bridge/engine/inference/runs/](../../magenticx/dialogue_bridge/engine/inference/runs/) | `_run()` (delta_resume / delta_fork / full_seed), `create_inference_run_record(mode=...)` |
| Committed-ancestor lookup | [magenticx/dialogue_bridge/engine/inference/history.py](../../magenticx/dialogue_bridge/engine/inference/history.py) | `nearest_committed_ai()`, `prepare_inference_history()` |
| Conversation reap (checkpoints + files) | [magenticx/agents/router/conversation_files.py](../../magenticx/agents/router/conversation_files.py) | `reap_deleted_conversation()` route |
| Run shape builder | [magenticx/dialogue_bridge/engine/inference/runs/payloads.py](../../magenticx/dialogue_bridge/engine/inference/runs/payloads.py) | `build_run_out_from_message()` |
| Run-finished hooks | [magenticx/dialogue_bridge/engine/inference/runs/](../../magenticx/dialogue_bridge/engine/inference/runs/) | `register_run_finished_hook()`, `_run_finished()` (called from `_publish_snapshot(..., "terminal")`) |
| Steering: doorbell + claim | [magenticx/dialogue_bridge/engine/inference/steering.py](../../magenticx/dialogue_bridge/engine/inference/steering.py), [magenticx/agents/harness/middlewares/steering.py](../../magenticx/agents/harness/middlewares/steering.py) | `ring_doorbell()`, `claim_interjection()`, `SteeringMiddleware` |
| Queue on start / queued send | [magenticx/dialogue_bridge/engine/inference/composer_queue.py](../../magenticx/dialogue_bridge/engine/inference/composer_queue.py) | `queue_if_busy()`, `send_queued_messages()`, `next_batch()` |
| Wake-up runs, run-end hook | [magenticx/dialogue_bridge/engine/inference/tasks/wakeups.py](../../magenticx/dialogue_bridge/engine/inference/tasks/wakeups.py) | `handle_outbox_item()`, `on_run_finished()` |
| Conversation channel | [magenticx/dialogue_bridge/engine/inference/channel.py](../../magenticx/dialogue_bridge/engine/inference/channel.py) + [router/inference/tasks.py](../../magenticx/dialogue_bridge/router/inference/tasks.py) | `publish_run_started()`, `channel_frames()`, `conversation_events()` |
| The live conversation list | [live_rows.py](../../magenticx/dialogue_bridge/engine/conversations/live_rows.py) + [channel.py](../../magenticx/dialogue_bridge/engine/inference/channel.py) | `tell_screens()`, `tell_screens_of_run()`, `publish_row()`, `row_frames()`, `sidebar_events()` |
| A send from a screen that is behind | [magenticx/dialogue_bridge/engine/inference/history.py](../../magenticx/dialogue_bridge/engine/inference/history.py) + [start.py](../../magenticx/dialogue_bridge/engine/inference/start.py) | `newest_message_below()`, `_append_user_message_start()` |
| Catching up with the other screens (web) | [useScreenSync.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useScreenSync.ts) | `useScreenSync()`, `useLiveSidebar()`, `mergeLiveRow()`, `mergeStoredConversation()`, `mergeSidebarPage()` |
| Orphaned-run cleanup | [magenticx/dialogue_bridge/engine/inference/runs/records.py](../../magenticx/dialogue_bridge/engine/inference/runs/records.py) | `cleanup_orphaned_inference_runs()` |
| Shared clone helper | [magenticx/dialogue_bridge/engine/conversations/sharing.py](../../magenticx/dialogue_bridge/engine/conversations/sharing.py) | `create_conversation_from_share_record()` |
| Redis settings | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `RedisSettings` — `url`, `password`, `stream_maxlen`, `terminal_ttl_seconds`, `read_block_ms` |
| Stream cursor, connect limit | [magenticx/dialogue_bridge/utils/validators.py](../../magenticx/dialogue_bridge/utils/validators.py) + [core/security/rate_limit.py](../../magenticx/dialogue_bridge/core/security/rate_limit.py) | `validate_stream_cursor()`, `stream_connect_rate_limit` |
| Frontend inference runtime | [magenticx/agentic_ui/src/features/inference/inference.ts](../../magenticx/agentic_ui/src/features/inference/inference.ts) | `handleSendMessage()`, edit/retry/shared continue start requests |
| Frontend observer hook | [magenticx/agentic_ui/src/features/inference/useInferenceRuns.ts](../../magenticx/agentic_ui/src/features/inference/useInferenceRuns.ts) | `beginRun()`, `applyRunEvent()`, `mergeRunEvent()`, `observeRunId()`, `deriveBranchSelectionsForActiveRun()` |
| Timeline reducer | [magenticx/agentic_ui/src/features/inference/timeline.ts](../../magenticx/agentic_ui/src/features/inference/timeline.ts) | `reduceTimelineEvents()`, `foldTimeline()`, `finalizeTimeline()`, `pendingTimelineInterrupts()` — one fold for live and hydrated |
| Settled-message timeline | [magenticx/agentic_ui/src/features/inference/useRunTimeline.ts](../../magenticx/agentic_ui/src/features/inference/useRunTimeline.ts) | memoized replay of `message.rawEvents` |
| Citation sources in the UI (plan 42) | [features/inference/timeline.ts](../../magenticx/agentic_ui/src/features/inference/timeline.ts), [features/chat/lib/sources.ts](../../magenticx/agentic_ui/src/features/chat/lib/sources.ts) | `SOURCES` (top-level or in `SUBAGENT_EVENT`) folds into `RunTimeline.sources` live and on replay; `collectRunSources()` reads a settled log; the registry merges them with the durable list for the citation pills |
| Mid-stream branch snap | [magenticx/agentic_ui/src/features/chat/handlers/conversations.ts](../../magenticx/agentic_ui/src/features/chat/handlers/conversations.ts) + [magenticx/agentic_ui/src/features/chat/hooks/useActiveRunBranchSnap.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useActiveRunBranchSnap.ts) | `handleConversationSelect` branch snap, session-restore snap, once-per-run snap effect |
| Frontend stream client (SSE) | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `connectInferenceStream()` (`inference-stream.ts`), `lastSeenInferenceSeq`, `PermanentInferenceStreamError`; `sse.ts` `readSseStream`; `reconnecting-stream.ts` for the channel and task streams |
| Frontend API calls | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `startInference()`, `getActiveInferenceRuns()`, `resumeInferenceRun()` |
| Frontend HITL UI | [magenticx/agentic_ui/src/features/chat/components/ApprovalCard.tsx](../../magenticx/agentic_ui/src/features/chat/components/ApprovalCard.tsx) + [HitlInputTakeover.tsx](../../magenticx/agentic_ui/src/features/chat/components/HitlInputTakeover.tsx) + [message_parts/TaskApprovals.tsx](../../magenticx/agentic_ui/src/features/chat/components/message_parts/TaskApprovals.tsx) | `<ApprovalCard>` the one approval card: in the composer's slot via `<HitlInputTakeover>` (see below), inline in a sub-agent task via `<TaskApprovals>` |
| Frontend HITL context | [magenticx/agentic_ui/src/features/inference/hitl-context.tsx](../../magenticx/agentic_ui/src/features/inference/hitl-context.tsx) | `<HitlProvider>`, `useHitl()` — shares `resumeRun` + `isDecisionInFlight` |
| Agent run timeline | [magenticx/agentic_ui/src/features/chat/components/AgentRunTimeline.tsx](../../magenticx/agentic_ui/src/features/chat/components/AgentRunTimeline.tsx) + [message_parts/TimelineSequence.tsx](../../magenticx/agentic_ui/src/features/chat/components/message_parts/TimelineSequence.tsx) | block sequence renderer: Thinking/Content/Subagent blocks, Done sentinel |
| Plan of the working answer | [magenticx/agentic_ui/src/features/chat/components/plan/LivePlan.tsx](../../magenticx/agentic_ui/src/features/chat/components/plan/LivePlan.tsx) | `<LivePlan>` at the foot of the chat while the latest answer works (`docs/flows/conversation-management.md` § The plan under the working answer) |
| Nginx stream locations | [magenticx/agentic_ui/nginx.conf.template](../../magenticx/agentic_ui/nginx.conf.template) | `^~ /api/v1/inference/runs/` and `~ ^/api/v1/(conversations\|tasks)/[^/]+/[^/]+/events$` — unbuffered, `gzip off`, 3600 s timeouts |
| UI snapshot storage | [magenticx/agentic_ui/src/shared/lib/uiStateStorage.ts](../../magenticx/agentic_ui/src/shared/lib/uiStateStorage.ts) | transient run flags are stripped |
