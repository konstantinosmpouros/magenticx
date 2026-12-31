# Async Sub-agents

Every sub-agent runs as a **background task** (plan 41). The orchestrator calls `start_async_task`, gets a task id back in about a second, and its run ends; the task keeps working in the agents service on its own LangGraph thread, inside our own harness, while the user keeps chatting. A task can start tasks of its own, down to depth 3. When a depth-1 task's whole subtree has settled, the orchestrator is **woken** with a notification and reports the result. While a task works, it and the agent that started it can also ask each other things, without either waiting (plan 56, [below](#agents-half--a-task-and-its-parent-talk-plan-56)). The agents service owns the tasks (`agent_runtime.async_tasks`) and runs them; the **dialogue bridge** mirrors them for the UI (`chat_db.conversation_tasks`), relays their events, wakes the orchestrator, holds the composer's queued messages, and fans everything a watching browser needs out on a per-conversation channel. This document is written in two halves: the bridge (Phases 1–6) and the agents service (the "Agents half" sections).

---

## Services Involved

```mermaid
flowchart LR
  UI["agentic_ui"] <-- "SSE: conversation channel<br/>task drill-down, run stream" --> BR["dialogue_bridge"]
  UI -- "REST: tasks, stop, approve,<br/>queued messages" --> BR
  BR -- "SSE /agents/{slug}/stream<br/>(orchestrator runs, wake-ups)" --> AG["agents service<br/>TaskRunner + /ap"]
  BR -- "internal /tasks API (§14.3)" --> AG
  AG -- "XADD tasks:status · tasks:outbox<br/>task:{id}:events" --> RS[("Redis")]
  RS -- "consumer group 'bridge'" --> BR
  BR -- "XADD conversation:{id}:channel" --> RS
  BR --> PG[("chat_db<br/>conversation_tasks · messages · conversations")]
```

---

## Full Sequence — a task settles while the orchestrator is idle

```mermaid
sequenceDiagram
    participant AG as agents service
    participant R as Redis
    participant BR as dialogue_bridge
    participant DB as chat_db
    participant UI as Browser

    AG->>R: XADD tasks:status {TASK_SETTLED, task}
    R-->>BR: XREADGROUP bridge
    BR->>R: XRANGE task:{id}:events (coalesce)
    BR->>DB: upsert conversation_tasks (+ raw_events, usage booked)
    BR->>R: XADD conversation:{cid}:channel {type: task}
    R-->>UI: conversation channel (SSE): task frame
    AG->>R: XADD tasks:outbox OutboxItem (depth-1 subtree settled)
    R-->>BR: XREADGROUP bridge
    BR->>DB: notice row (kind=task_notification) + send run on the branch leaf
    BR->>AG: POST /agents/{slug}/stream (delta_resume, input = the notice)
    BR->>R: XADD channel {type: run_started}
    BR->>AG: POST /tasks/{id}/notified
    R-->>UI: run_started → attach via the run stream
```

---

## Phase 1 — The mirror (`tasks:status` → `conversation_tasks`)

Every status change of every task is an entry on `tasks:status` (`{"event": "TASK_STARTED"|"TASK_STATUS"|"TASK_SETTLED", "task": TaskOut}`). The bridge consumes it with the consumer group `bridge` (`engine/inference/tasks/consumers.py`) and writes it into `conversation_tasks` (`engine/inference/tasks/tasks.apply_status_entry`), so the task tree, a reload and a drill-down never need the agents service. Ownership is enforced at write time: a task whose conversation does not exist or belongs to someone other than the user it names is **dropped, never stored** — the mirror row is what every route's ownership check reads.

On a **settle** the same transaction also captures the task's whole event stream into `raw_events` (seq-stamped and coalesced by the run log's own `append_coalesced`, capped at `ASYNC_TASKS_RAW_EVENTS_MAX`) and books the task's spend into the usage breakdown: a `message_usage` row with scope `subagent` and `agent_name = subagent_path`, on the answer that launched the tree (`spawned_by_message_id`), plus the conversation's totals and the daily rollups. `usage_booked` remembers what was booked, so a re-opened task or a re-delivered entry books only the delta. Then the entry is announced on the conversation channel as `{"type": "task", "event", "task"}`.

| Key fact | Value / detail |
| --- | --- |
| Delivery | At least once. Handled → `XACK`. A database or Redis failure → left pending, read again on the next pending pass (every `ASYNC_TASKS_CLAIM_IDLE_MS`); entries a dead replica left pending are `XAUTOCLAIM`ed. Malformed → logged and acked |
| Consumer name | `ASYNC_TASKS_CONSUMER_NAME`, else the host name — overlapping replicas never share pending entries |
| Re-opened task | A non-settled status clears `notified_at`: the next settle needs a new wake-up |

---

## Phase 2 — Waking the orchestrator (`tasks:outbox`)

When a depth-1 task's subtree settles the agents service writes an `OutboxItem` to `tasks:outbox` (the doorbell; the durable truth is its `async_tasks.parent_notified_at`). The bridge handles each one in its own background task (`engine/inference/tasks/wakeups.handle_outbox_item`, at most `ASYNC_TASKS_WAKE_CONCURRENCY` at once), modelled on the scheduled-task fire:

```mermaid
flowchart TD
  O["OutboxItem"] --> G{"conversation the user's,<br/>not a trial, account not frozen,<br/>branch + agent still there?"}
  G -- no --> SK["skip"]
  G -- yes --> N["notice row on the branch leaf<br/>+ send run (same thread)"]
  N --> R{"run created?"}
  R -- yes --> W["launch · run_started · notified"]
  R -- 409 --> B["busy: leave unnotified<br/>(the active run pulls it)"]
  R -- 429 --> BO["backoff ×N, then defer<br/>to the reconcile loop"]
  R -- "provider off (409/428)<br/>or any other refusal" --> SK
  SK --> M["notified"]
```

* **A user's Stop wakes it too.** The notification says that the user stopped the sub-agent, that it is not to be started again or replaced unless they ask, and to go on with what there is (`notification.py`, `_USER_STOPPED`, in place of upstream's "decide whether to start it again"). While the orchestrator works, its run pulls the stop like any other settle.
* **The leaf** is the newest answer on the task's `branch_thread_id` — the branch the task was started from, even if the user has since switched branch.
* **The notice row** is a `messages` row with `sender = user`, `kind = task_notification`, content = the notification's text, and `task_notice = {task_id, name, status, duration_ms, text, agent_kwargs}`. `text` is the report of a task that succeeded (`OutboxItem.report`): the chat shows it as *Received report from Researcher*, a row that opens like any message between agents. It is persisted, append-only, forks with branches, and is the orchestrator's input: the history message the bridge sends for it carries `"kind": "task_notification"` and `"additional_kwargs"` (the notification's own), so the agents service rebuilds the exact HumanMessage its middleware recognises. `agent_kwargs` never reaches the browser.
* **The run** is an ordinary `send` (`create_run_and_respond`), so it is a `delta_resume` on the same thread. It inherits the root run's `scheduled_task_id`: a scheduled task's wake-ups stay non-interactive.
* **A refused run** rolls the notice row back. A busy conversation (409) or the run cap (429) is retried later; a provider the agent needs that is not active (`providers.block_code`: `provider_inactive` / `provider_key_invalid` / `provider_key_missing`, plan 47) or any other refusal skips the wake-up (`task_wake_refused`), since waiting would never fix it.
* **A message from a sub-agent** (plan 56, `OutboxItem.kind` = `message`, with a `message_id`) wakes it the same way, with three differences. It is first checked to be still unread, since a busy run may have taken it in. The notice row's status is `running` and it also carries `text` (the bare words, for the UI; a shared conversation leaves them out). And it is marked by its own id, `POST /tasks/messages/{message_id}/notified {"user_id", "held"}`: `held: false` once the run exists (it counts as read), `held: true` when nobody was woken (it stays unread for the next run). The mirror's `notified_at` is about the settle only and is not touched.
* **Notified** (a settle: `POST /tasks/{id}/notified`, plus `conversation_tasks.notified_at`) only once the run exists, or the wake-up was deliberately skipped. Never on a busy 409 or a 429 — an unnotified row is what the safety nets look for.

---

## Phase 3 — Safety nets: run end and reconcile

**Run end** (`on_run_finished`, a run-finished hook called after every run's terminal frame): the conversation's **queued messages are sent first** (`send_queued_messages`, the next batch, stacked) — the user asked for them, and the run it starts pulls any settled result before its first model call anyway. Only when nothing was queued (or the queued batch was refused) does the hook wake the orchestrator, **once**, for a depth-1 task the mirror shows as settled and unhandled, or as still at work (it may have asked or answered something while the run was busy); it asks the agents service (`GET /tasks/unnotified?user_id=&conversation_id=`) only when the mirror has such a task, so an ordinary run end costs one query. After a run the **user stopped**, whatever waits is held for the next run instead.

**Reconcile loop** (at startup — after orphaned runs are failed — and every `ASYNC_TASKS_RECONCILE_INTERVAL_SECONDS`): sends queued messages older than `ASYNC_TASKS_QUEUE_SWEEP_AFTER_SECONDS` whose conversation has no active run (what a restart left behind), then works through `GET /tasks/unnotified`, one wake per conversation per pass. Redis has no persistence; this is why no notification is lost across a bridge or Redis restart.

---

## Phase 4 — The composer queue

While the conversation has an active run (usually a wake-up run reporting results), a `send` with `"queue_if_busy": true` is appended to `conversations.queued_messages` — a list, oldest first — and answered **202** `{"queued": true, "queued_messages": [{id, content, command, effort, agent_id, queued_at}, ...]}`, the whole queue with the new message last. The list holds up to `INFERENCE_QUEUE_MAX_MESSAGES` (default 5); one more is a **409** "You can queue up to N messages while an answer is running." and the text stays in the composer. `DELETE /v1/conversations/{user_id}/{conversation_id}/queued-messages/{message_id}` cancels one message. When the run they wait for ends, `engine/inference/composer_queue.send_queued_messages` claims the whole list and splits it (`next_batch`): the batch is the leading run of plain messages for one agent, or — when the first is a slash command — that command alone. The batch goes out **stacked**: each message its own user row, each parented on the one before (the first on the leaf of the run that ended), and one answer under the last. The rest go back to the front of the list, waiting for that answer (`after_run_id` = the new run), and go out when it ends. Plain-text messages for the agent that runs are usually read earlier, by the run itself at its next step (steering — see [inference-streaming § Steering](inference-streaming.md)); the run-end send is then the fallback for whatever the run did not read.

**Send now.** While the answer runs, the composer queue (`features/chat/components/ComposerTaskNotices.tsx`) has a **Send now** button (`onSendNow`). It is the normal stop (`handleStopStreaming`): the run-end hook `on_run_finished` sends the queue's next batch whenever a run ends, a cancelled one included, so stopping the run is all it takes — the leading plain messages go out at once, stacked on that run's leaf and answered once. There is no separate endpoint.

| Key fact | Value / detail |
| --- | --- |
| What can be queued | Text, a slash command and a reasoning effort, validated when queued (agent usable, command known). A send with **files** keeps the 409 — bytes are never parked in a JSON column |
| Cap | `INFERENCE_QUEUE_MAX_MESSAGES` (default 5, 1–20); one more queued send is a 409 |
| Exactly once | Sending locks the row and claims the whole list in one transaction (`_claim_all`); racing senders (run-end hook, reconcile loop, the queue route itself, a steering claim) cannot both get a message. What is not sent now goes back to the front (`_requeue_front`), ahead of anything queued meanwhile |
| Batches | The leading plain messages for one agent go out together, stacked (one user row each, one answer); a slash command is a turn of its own; a message for another agent waits for the answer before it |
| Refusal | Transient — 409 (another run started first) or 429 (the user's run cap): everything goes back to the front, sent at the next run end or loop pass. Permanent — any other refusal, a provider that is not active included (plan 47; no run end would ever send it): the batch is dropped, the rest are kept |
| Race at queue time | If the run ended between the check and the commit, the queue route sends it at once |
| UI | `queue` frames on the conversation channel (`queued_messages`, `[]` when empty); one compact line for one message, a numbered stack for several, each with its own × (cancel by id), and, while the answer runs, Send now (stop the run) |

---

## Phase 5 — The conversation channel and the drill-down

**Conversation channel** — one Redis Stream per conversation, `conversation:{id}:channel` (`ASYNC_TASKS_CHANNEL_MAXLEN` entries, EXPIREd `ASYNC_TASKS_CHANNEL_TTL_SECONDS` after the last frame), tailed by `GET /v1/conversations/{user_id}/{conversation_id}/events` (SSE). A stream rather than pub/sub: a reconnect with `since` loses nothing, and nothing lives in process memory, so it works with one bridge process, several, or across a restart. Frames: `task`, `run_started` (every run of the conversation: one a person starts on any device, a wake-up, a queued send — then `from_queue: true` —, a scheduled fire; a screen that lacks its answer reads the conversation again and follows the run, see [inference-streaming](inference-streaming.md#one-conversation-on-every-screen--the-conversation-channel)), `queue` (`{"queued_messages": [...]}`, the whole list after every change — a queued send, a steering claim, a run-end send, a cancel — and `[]` when it is empty), `conversations` (`{"conversations": [summary, …], "run": run or null}`: the agent started a conversation, or renamed, pinned or archived some, and the sidebar follows; an archived row takes those nested under it along); each carries its `seq`. The first frame of every connect is always the queue's current list, read from the database.

**Drill-down** — `GET /v1/tasks/{user_id}/{task_id}/events` (SSE): `snapshot` (the task; `events` only when it carries the full stored log — a settled task with no `since` — then `terminal` at once; without `events` the UI keeps what it has already folded), then one `event` frame per entry of `task:{id}:events` (`seq` = the Redis entry id), then `terminal {status}` once the task has settled and the stream is drained.

Both streams are Server-Sent Events. Each frame is one event (`utils/sse.frames_to_sse`) — `event:` the frame's `type`, `id:` its `seq`, `data:` the frame unchanged — resumed with `?since=` or `Last-Event-ID`. The normal HTTP dependencies run before the stream opens: the session cookie bound to the path's `{user_id}` (`401`), `stream_connect_rate_limit` (`429`), ownership (`404`) and the cursor (`400`, `validate_stream_cursor`). A `: ping` every `INFERENCE_SSE_HEARTBEAT_SECONDS` keeps a quiet channel open; the drill-down checks for a settled task every `ASYNC_TASKS_TASK_STREAM_BLOCK_MS` (5000) while its event stream is quiet.

| Route (bridge) | Purpose | Limits |
| --- | --- | --- |
| `GET /v1/conversations/{user_id}/{conversation_id}/tasks?limit=` | `[TaskOut]` from the mirror, parents before children (default `limit` 200) | `task_read_rate_limit`; `limit` ≤ `ASYNC_TASKS_LIST_LIMIT_MAX` |
| `GET /v1/tasks/{user_id}/active-conversations` | `{conversationIds}`: the caller's conversations whose tasks are still working (at most 200), polled by the sidebar for its spinners | `task_read_rate_limit` |
| `POST /v1/tasks/{user_id}/{task_id}/cancel` | Stop: proxies `POST /tasks/{id}/cancel {"user_id", "reason": "user"}`; cascades; the settle wakes the orchestrator | CSRF, `task_mutate_rate_limit` |
| `POST /v1/tasks/{user_id}/{task_id}/resume` | Approval for a `waiting` task: the run-resume body (`allowForChat` too), `interruptId` required; proxied as `{"user_id", "decisions": {interruptId: item}}` | CSRF, `task_mutate_rate_limit` |
| `DELETE /v1/conversations/{user_id}/{conversation_id}/queued-messages/{message_id}` | Cancel one queued message: 204, or 404 when it is gone (already sent, read or cancelled) | CSRF, `task_mutate_rate_limit` |
| `GET /v1/conversations/{user_id}/{conversation_id}/events` | The conversation channel over SSE | `stream_connect_rate_limit` |
| `GET /v1/conversations/{user_id}/sidebar/events` | The person's conversation list over SSE, for a screen with no conversation open ([inference-streaming](inference-streaming.md#the-list-is-live-too)); the channel above carries the same frames | `stream_connect_rate_limit` |
| `GET /v1/tasks/{user_id}/{task_id}/events` | A task's drill-down over SSE; ends after `terminal` | `stream_connect_rate_limit` |
| `POST /v1/inference/runs/{user_id}/start` + `queue_if_busy` | 202 `{queued, queued_messages}` instead of 409 (409 when the queue is full) | `inference_rate_limit` |

A task not yet in the mirror (its `TASK_STARTED` not consumed yet) is authorised through the agents service (`GET /tasks/{id}?user_id=`, 404 for another user's) and must belong to a conversation the caller owns.

---

## Phase 6 — Delete, purge, export

* **Conversation delete** — the reap outbox (`pending_runtime_reaps`) now lists the conversation's task ids among its threads (a task's thread id is its task id) and, before the reap, calls `POST /tasks/cancel-scope {"user_id", "conversation_id"}` (a 404 — an agents service without the task API — counts as nothing to stop). `conversation_tasks` rows are deleted in the delete's transaction.
* **Account purge** — a new first step `agent_tasks` (`POST /tasks/cancel-scope {"user_id"}`), task ids in the `agent_threads` batches, `conversation_tasks` deleted with each conversation batch and by user in the final step.
* **Export** — `conversations/tasks.ndjson` (the mirror without `raw_events`); `messages.ndjson` gains `kind` and `task_notice`. Forks copy `kind`/`task_notice`; share snapshots carry `kind` and the public notice keys (`task_id`, `name`, `status`, `duration_ms`, `part`), never what the agents wrote each other (`text`), revalidated on import.

---

## Agents half — the TaskRunner and `/ap`

Background tasks are the **only** way a sub-agent runs; there is no blocking `task` tool and no switch. `DeepAgent.build_deep_agent` gives the orchestrator `AsyncTaskMiddleware` — deepagents' `AsyncSubAgentMiddleware`, of which three tools are offered (`start_async_task`, `cancel_async_task`, `list_async_tasks`) — and our `TaskTalkMiddleware` with `message_agent` and `check_subagent`, which replace its `update_async_task` and `check_async_task` ([below](#agents-half--a-task-and-its-parent-talk-plan-56)). Every top-level sub-agent, the general-purpose one included, is one `AsyncSubAgent` spec; deepagents' auto-added blocking general-purpose sub-agent (and its `task` tool) is switched off through the model's harness profile, and `create_deep_agent` is never given a sub-agent of its own to build. A run with no user, conversation or branch thread to bind tasks to gets no task tools at all (logged `async_tasks_no_identity`; every chat, task and compaction run has them).

| Tree rule (`validate_subagent_tree`, `AgentSpec`) | Why |
| --- | --- |
| Every node is a spec dict — a pre-compiled (`runnable`) sub-agent fails the build | A task run rebuilds its node from a path in the tree; an opaque in-memory graph cannot be rebuilt |
| At most 3 levels, unique sibling names, no name repeated below itself, tools only narrow downwards | Unchanged from the definition rules (`MAX_SUBAGENT_DEPTH`) |

**"Try it" trials** (plan 40) run an unsaved draft, which is in no store a task run could rebuild from. The agents service therefore **remembers the drafts it ran** (`utils.agents._TRIAL_DRAFTS`): `build_trial_definition` records each one, keyed by owner, slug and content digest, at most 64, oldest dropped first (a trial resends its draft on every turn, which keeps a draft in use at the newest end). `definition_candidates` yields them, for the owner only, after the current definition and before the kept versions, and the runner keeps the first whose fingerprint is the task's pinned `definition_version` — the same rule as for any tree. The memory is per process and lost on restart, as the task runs themselves are: a follow-up to a forgotten draft's task fails closed ("definition unavailable"), it never runs a different agent. Account deletion drops a user's remembered drafts (`forget_user_agents`).

**Runs and conversations from before the cut-over.** No new event of the blocking path is produced: an orchestrator's stream runs without `subgraphs`, so nothing nested is streamed and no `TASK_SUBAGENT` / `SUBAGENT_EVENT` / `SUBAGENT_COMPLETED` / `BEFORE_AGENT_EVENT` is emitted. What older data needs:

| Old data | What happens |
| --- | --- |
| A stored answer whose `raw_events` hold the blocking path's events | Replayed by the UI from `raw_events` as before; the agents service is not involved |
| A run paused on an approval before the cut-over, whose pending call is the orchestrator's `task` (or a gate inside a `task` sub-agent) | Resumed on today's build, which has no `task` tool: LangGraph answers the call with an error tool result ("task is not a valid tool, try one of …"), the model reads it and can delegate again with `start_async_task`. The run never crashes and nothing of the old path is kept for it. In production every sub-agent has been async since 2026-11-07, so only an approval left waiting since then can meet this |
| A stored definition whose `hitl` names `task` | Read as `start_async_task` (`AgentSpec`, `builtins.DEPRECATED_GATE_KEYS`); stored per-user preferences were migrated by the bridge (`0046_async_tasks`) |

```mermaid
sequenceDiagram
    participant O as Orchestrator run<br/>(AsyncTaskMiddleware)
    participant AP as /ap router<br/>(in process)
    participant TR as TaskRunner
    participant DB as agent_runtime
    participant R as Redis

    O->>AP: threads.create {metadata.subagent_name} + launch token
    AP->>TR: create_task (depth, caps)
    TR->>DB: INSERT async_tasks (status pending)
    TR->>R: XADD tasks:status TASK_STARTED
    O->>AP: runs.create {assistant_id = graph_id, input}
    AP->>TR: create_run → asyncio task
    AP-->>O: run (pending) — the tool returns the task id
    TR->>TR: build the node via build_deep_agent
    TR->>TR: owner's MCP bundle from the bridge (POST /v1/internal/credentials), own MCP sessions
    loop the run streams
        TR->>R: XADD task:{id}:events (AG-UI event)
    end
    TR->>DB: run success, result stored; settle (§3.5)
    TR->>R: XADD tasks:status TASK_SETTLED (+ tasks:outbox at depth 1)
```

**The six endpoints** (`router/agent_protocol.py`, mounted at `/ap`, logic in `utils/async_tasks.py`, schemas in `schema/agent_protocol.py`) are exactly what `langgraph_sdk` sends: `POST /ap/threads`, `GET /ap/threads/{id}`, `POST /ap/threads/{id}/runs`, `GET /ap/threads/{id}/runs`, `GET /ap/threads/{id}/runs/{run_id}`, `POST /ap/threads/{id}/runs/{run_id}/cancel`. A task is a thread (`task_id` = thread id = its LangGraph checkpoint thread).

| Thread status | When |
| --- | --- |
| `busy` | the task is `pending`, `running`, `waiting_children` or `waiting_parent` — its own run **or a descendant** is unsettled |
| `interrupted` | `waiting`: its run paused on an approval (`interrupts` lists `{id, value}`) |
| `idle` | `success` (then `values.messages` is its final message) or `cancelled` |
| `error` | `error` |

A paused run ends as `success`, so the last run of a `cancelled` task always reads `interrupted` (`run_view`): a parent that reads the task itself is told it was stopped, not that it finished with nothing to say.

**In process, never over the network.** The middleware's `langgraph_sdk` client uses an in-process ASGI transport onto the app (`harness/async_tasks/client.py`): on Dennis an internal call needs our mTLS client certificate, which deepagents' own transport lacks, and a task's active run is an `asyncio` task in *this* process, which a request routed to another replica could not cancel. The request still goes through the whole router (internal-caller gate, token, task-row authorisation, Pydantic in and out), in its own task (so the caller's log context does not leak) and shielded (a cancelled caller never leaves a half-written task). `url` is still set (`ASYNC_TASKS_SELF_URL`, a name only): deepagents then forwards no context and never tries to wake a parent itself. **One agents replica** is assumed, as on Dennis today.

**The task-launch token** (`harness/async_tasks/token.py`). The caller's identity never comes from the request body. Each agent build that gets task tools mints a token — `base64url(zlib(claims)).HMAC-SHA256` with `ASYNC_TASKS_LAUNCH_SECRET` (on Dennis its own key, KMS-wrapped in `ASYNC_TASKS_LAUNCH_SECRET_WRAPPED` and unwrapped at boot, plan 48), or, only when no launch secret is set at all (local dev), a key derived from `INTERNAL_SERVICE_SECRET` under a domain label. With a launch secret set (always on Dennis), only that key signs and verifies; the derived key is never accepted alongside it. The token is sent as `X-Task-Launch-Token` on every call. It binds the user, conversation, root run (the bridge's assistant message id), branch thread, the caller's task (none for the orchestrator), depth and path, the agent's slug and definition version, and what children inherit (`InheritedContext`: `interactive`, tool choices, `use_memory`, `search_past_convs`, the agent's owner, the turn's slash command, the reasoning effort, the user's per-slot `model_overrides`, and their time zone and locale for the `<context>` time line). TTL `ASYNC_TASKS_LAUNCH_TOKEN_TTL_SECONDS` (it must outlive the longest run; a new one is minted on every build). Then **every call on a task is authorised against its row**: same user, same conversation, same agent and version, and the caller is the task's parent — the orchestrator on the task's branch for depth 1, the parent task otherwise. Anything else is a **404**, so a task id reveals nothing. A missing, forged or expired token is a 401; a missing internal secret a 403. A client-chosen thread id, a `webhook` (an outbound URL) and a `command` (an approval — the user's, never a model's) are refused.

**`graph_id`** is `<slug>@<definition_version>:<sub>/<subsub>/…` (URL-quoted segments). The version is the definition's fingerprint (`DeepAgent.definition_fingerprint()`: the class and `version` of a code agent, a hash of the spec, prompt and files of a declarative one) at the moment the root run was built. A task run rebuilds that exact definition: `utils.agents.definition_candidates` yields the current definition and then a user agent's kept versions; the first whose fingerprint matches is used, none matching fails the run closed (the agent is never silently swapped).

**The runner** (`harness/async_tasks/runner.py`: `TaskRunner`, assembled from `launch.py`, `execution.py`, `settlement.py`, `messaging.py` and `control.py`, one per phase below) runs one `asyncio` task per active run. A run:

1. rebuilds the run context **from the task row** — `user_id`, `conversation_id`, `run_id` (the task run's id), `thread_id` = task id, `branch_thread_id` = the root's branch (the shared scratch store reads it), `async_task_id` (no `ask_user`; the tool is not even attached), and the inherited fields;
2. builds the agent through the **same** `build_deep_agent` with `agent.async_task_node` set: the node is resolved down the tree (model and tools inherit from above, a spec can only narrow tools, never `ask_user`; gates are the run's re-resolved for its tools with the spec's on top), then built as a deep agent of its own — planning, our filesystem with the write-deny rules, our summarizer, the platform middleware, and, if it has children, its own `AsyncTaskMiddleware` whose `graph_id`s continue its path;
3. before the build, binds its owner's provider keys, fetched from the bridge for this run ([below](#provider-keys-for-tasks-plan-47)); then opens its own MCP sessions (below), streams through the AG-UI normalizer into `task:{task_id}:events`, sums `TOKEN_USAGE` into the run's `usage`, and stores the final message (encrypted) as the task's result.

**MCP credentials for a task run** (plan 46). A task outlives the request that started it, so the chat run's `mcp_access` bundle is not available to it — and it is never copied into the task row, its `context` or Redis. Instead every task run asks the bridge for its owner's bundle (`task_mcp_tools` in `run_context.py` → `utils/mcp_access.py` `fetch_background_mcp_access`): `POST /v1/internal/credentials` with `{"user_id", "task_id"}`, over the internal hop (internal-caller header, mTLS on Dennis; `BRIDGE_CREDENTIALS_PATH`). The bridge (`engine/inference/credentials.py`) answers only for a task it knows as **live** and **owned by that user**:

| Case | Bridge answer | Task run |
| --- | --- | --- |
| Mirror row in `conversation_tasks`, same user, not settled | `200 {"mcp_access": {...}, "providers", "endpoints", "options"}`, the bundle built like a chat leg's (`build_bundle`), `Cache-Control: no-store`, logged `mcp_credentials_issued` | opens one session per server, as a chat run does |
| No mirror row yet, or still settled for a finished task that goes on (the `tasks:status` mirror lags the task's request) | looked up again every 0.25 s for up to `MCP_CREDENTIALS_TASK_WAIT_SECONDS` (3 s), then as below | — |
| Unknown, settled or another user's task | `404` (one answer for all, so an id reveals nothing), logged `mcp_credentials_refused` | no MCP tools, logged `mcp_credentials_unavailable` (`reason=not_found`) |
| MCP off on the bridge | `200` with `"mcp_access": null` | no MCP tools |
| Bridge unreachable or a bad answer | — | no MCP tools, `mcp_credentials_unavailable` (`reason=fetch_failed`) |

Nobody can answer a question inside a task's MCP call: a server that asks for its own confirmation (`utils/mcp_approvals.py`) is refused there. With MCP off on the agents service no MCP request is made (the provider-key request below still is). The bundle lives in memory for that run only; each run of the task (start, update, resume, wake) fetches it again. See [mcp-servers.md § Phase 9](mcp-servers.md).

**`agent_runtime` tables** (`harness/async_tasks/store.py`, DDL on boot like the other stores): `async_tasks` (identity, tree position, `definition_version`, `subagent_path`, encrypted `context` and `result`, `status`, `name`, `description`, `model`, `result_preview`, `error`, `cancel_reason`, `settled_at`, `parent_notified_at`) and `async_task_runs` (`kind` start / update / resume / wake / message, `multitask_strategy`, `status` pending / running / success / error / interrupted / timeout, `waiting`, `error`, `usage`), and `async_task_messages` (`mail_store.py`: one row per message, its text encrypted). The runner starts with the service (`main.py` lifespan) and is the only one; before it is up, the task routes answer 503.

| Cap (fails closed — the model reads a tool error) | Setting | Default |
| --- | --- | --- |
| Unsettled tasks per user | `ASYNC_TASKS_MAX_ACTIVE_PER_USER` | 16 |
| Open children per parent | `ASYNC_TASKS_MAX_CHILDREN_PER_TASK` | 8 |
| One run's duration (watchdog → `timeout`, task `error`) | `ASYNC_TASKS_RUN_TIMEOUT_SECONDS` | 1800 |
| Runs per task | `ASYNC_TASKS_MAX_RUNS_PER_TASK` | 50 |
| Depth | `MAX_SUBAGENT_DEPTH` | 3 |

**Follow-ups** (`runs.create` on a task that already ran). The default `multitask_strategy` is `interrupt` (D2): the active run is marked `interrupted` and cancelled, and the follow-up runs next on the same thread, seeing the whole history. **Pending guard:** a run that has not started yet is not cancelled — the follow-up joins its input and the same run is returned, so the original task text is never lost. `enqueue` queues behind the active run; `reject` is a 409. A task waiting (on children or an approval) runs the follow-up at once. A **settled task is reopened**: back to `running`, `settled_at`, `parent_notified_at`, result and error cleared, its event stream's TTL removed.

**The notification adapter** (`harness/async_tasks/notification.py`) is the only place that knows the shape of a task notification — deepagents 0.7.34's `HumanMessage` with `lc_source="async_subagent"`, `lc_data` = the task event, and `deepagents_notification` — built with deepagents' own private helpers and pinned by a test against the real middleware's dedupe. It also turns the bridge's replayed notice row (`"kind": "task_notification"` in a seed or delta) back into that `HumanMessage` in `/agents/{slug}/stream`, keeping only those three `additional_kwargs`.

**Metrics** are log events (the app containers are not scraped): `async_tasks_active` (`value` = runs in flight, on every change) and `async_task_run_seconds` (`seconds`, `status`, `kind`, `depth` per finished run).

## Agents half — settle rules and parent wake-ups

A task is **settled** when its latest run has ended, nothing is queued, it is not waiting for an approval or for its parent's answer, and every child has settled. `_evaluate` runs whenever a task has no run in flight (a run ended, a child settled, startup):

```mermaid
flowchart TD
  E["no run in flight"] --> W{"latest run paused<br/>on an approval?"}
  W -- yes --> WT["waiting"]
  W -- no --> U{"a settled child<br/>not yet delivered?"}
  U -- yes --> WK["wake: new run, input =<br/>that child's notification"]
  U -- no --> ML{"a question or an answer<br/>it has not read?"}
  ML -- yes --> MR["new run (kind message),<br/>input = that message"]
  ML -- no --> C{"a child unsettled?"}
  C -- yes --> WC["waiting_children"]
  C -- no --> Q{"its own question<br/>still unanswered?"}
  Q -- yes --> WP["waiting_parent"]
  Q -- no --> S["settle: success / error / cancelled<br/>result_preview, TASK_SETTLED,<br/>event stream EXPIRE"]
  S --> P{"parent?"}
  P -- "a task" --> PT{"parent's run active?"}
  PT -- yes --> PULL["nothing: its middleware pulls the<br/>result before its next model call"]
  PT -- "no (waiting_children)" --> WK2["wake the parent"]
  P -- "the orchestrator" --> OB["XADD tasks:outbox<br/>(parent_notified_at stays NULL)"]
```

* **Settle-only reporting (D3).** While a task is `waiting_children` its thread reads `busy` and its latest run reads `success` even if that run failed, so the parent's middleware reports it as running and hears **once**, when the subtree has settled.
* **`parent_notified_at`** is the durable record that a task's parent has its result. It is set when: the runner wakes a task parent with it; the parent **reads the settled task** through `/ap` (`threads.get`, or `runs.get` / `runs.list` of its latest run — the pull before a model call, `check_subagent`, `list_async_tasks`), so a result pulled into a busy orchestrator run is never woken for a second time; the bridge calls `POST /tasks/{id}/notified` after a wake-up; the parent cancelled it (`cancel_async_task`); a scope cancel; or the parent is itself cancelled. A **user stop** (`POST /tasks/{id}/cancel`) leaves it NULL at every depth: what started the task is told as of any settled one, with the `cancelled` notification.
* **The race at a run's end.** A child that settles after its busy parent's last pull stays undelivered; when the parent's run ends, `_evaluate` finds it and wakes the parent with it instead of settling.
* **Streams.** `tasks:status` gets `TASK_STARTED` at creation and `TASK_STATUS` / `TASK_SETTLED` on every change (with the full `TaskOut`), and `TASK_ACTIVITY` (`{task_id, conversation_id, activity}`) when a running task starts another action: its latest tool call with the arguments cut short, or `{"kind": "writing"}` (`current_action.py`). The bridge stores nothing of it and sends `{"type": "task_activity", "task_id", "activity"}` over the conversation channel, so every card in the chat is live over the one connection the page already has; `tasks:outbox` an `OutboxItem` when a depth-1 task settles; `task:{id}:events` every AG-UI event, bounded in entries (`ASYNC_TASKS_EVENTS_MAXLEN`) and bytes (`ASYNC_TASKS_EVENTS_MAX_BYTES`, 8 MiB), `EXPIRE ASYNC_TASKS_EVENTS_TTL_SECONDS` after settle. Redis is only the doorbell: a write failure is logged and the run goes on; `GET /tasks/unnotified` rebuilds the outbox from the rows.
* **Concurrency.** Every transition of a task happens under that task's lock; a child's settle reaches its parent only after the child's lock is released, so two locks are never held at once.

| Internal route (`router/tasks.py`, `require_internal_caller`, `user_id` checked against the row) | Returns |
| --- | --- |
| `GET /tasks/{task_id}?user_id=` | `TaskOut` (404 if not that user's) |
| `GET /tasks?user_id=&conversation_id=&limit=` | `[TaskOut]`, oldest first |
| `GET /tasks/unnotified?limit=&user_id=&conversation_id=` | `[OutboxItem]` |
| `POST /tasks/{task_id}/notified` `{"user_id"}` | 204 |
| `POST /tasks/messages/{message_id}/notified` `{"user_id", "part", "held"}` | 204 (404 if not that user's) |
| `POST /tasks/{task_id}/cancel` `{"user_id", "reason": "user"}` | `TaskOut`; cascades to the subtree |
| `POST /tasks/{task_id}/resume` `{"user_id", "decisions": {interrupt_id: item}}` | `TaskOut` |
| `POST /tasks/cancel-scope` `{"user_id", "conversation_id"?, "root_run_id"?}` | `{"cancelled": n}` |

`TaskOut.usage` sums the task's runs: `input_tokens`, `output_tokens`, `cached_input_tokens`, `reasoning_tokens`, `calls`, `model_latency_ms`. `spawned_by_message_id` is the root run id.

## Agents half — a task and its parent talk (plan 56)

An agent talks only with the agent that started it and with those it started, in both directions and at every level: orchestrator ↔ A ↔ B, never orchestrator ↔ B or A ↔ its sibling. **Nobody waits**: a message goes out at once, its sender goes on (or ends its turn), and what comes back reaches it later.

| Tool | Who has it | What it does |
| --- | --- | --- |
| `message_agent(to, message, needs_reply)` | Every agent | Writes to a sub-agent of its own (`to` = its task id) or, in a sub-agent, to the agent that started it (`to` = `parent`). `needs_reply` exists only upwards: the task cannot finish without the answer. A sub-agent that had finished goes on with the message as its new instruction |
| `check_subagent(task_id, …)` | An agent with sub-agents | Looks into the work of a sub-agent of its own, never into another conversation. First an **overview**: one short entry for each action in order (received, thought, said, tool run), with how a tool went and how many characters it gave back, not the text. Then `actions: [3, 7]` opens those in full. The overview narrows by kind (`show`), by `tool`, from either end with an `offset` (the last ten actions, then ten further back), and by `search`, a regular expression without case or accents that shows the words around each match. Never its system prompt; the sub-agent does not notice |

A session can hold far more than its parent needs, so nothing long enters the parent's context unless it asks for that action. The thoughts are what the provider gives for reading, the same the user sees. The search runs in a thread with a limit of 2 seconds, since a regular expression written by a model could otherwise hold the service.

```mermaid
sequenceDiagram
    participant P as Parent
    participant DB as async_task_messages
    participant T as Task

    T->>DB: message_agent(parent, needs_reply)
    Note over T: goes on with what it can, then ends its run → waiting_parent
    alt the parent is running
        P->>DB: reads it before its next model call → read_at
    else the parent is idle
        DB-->>P: a new run (task) or a wake-up (orchestrator, tasks:outbox)
    end
    P->>DB: message_agent(task id) → replied_at
    DB-->>T: before its next model call, or a new run (kind message)
```

* **One row per message.** `async_task_messages`: `direction` `down` (parent → task) or `up`, its text encrypted with the checkpointer's key, `needs_reply`, and when it was read, replied to or closed. Redis only rings.
* **Reading it.** `TaskTalkMiddleware` adds what is unread before each model call and marks it read only after that call returned, so a run that dies in between loses nothing. The message is a `HumanMessage` with `lc_source="task_message"`, framed as coming from another agent and never from the user, its text escaped. A run that already holds a message in its conversation never takes it in twice.
* **Waking.** An idle task gets a run of kind `message`; the orchestrator gets an `OutboxItem` of kind `message` ([Phase 2](#phase-2--waking-the-orchestrator-tasksoutbox)). `wake_held_at` keeps an item from waking it after the user's Stop.
* **`waiting_parent`** — the task ended its run and still needs a reply. It takes no working slot, survives a restart, and its parent sees it as still open. The UI reads it *Waiting for a reply*.
* **Nothing hangs.** When a parent would settle, or every child it waits for is itself waiting for it, the open requests are answered with "no reply, decide yourself and say so". A non-interactive orchestrator (a scheduled task) does the same at the end of its run. A settle or a stop closes them all.
* **No rights travel with a message.** It is information from another agent: approvals, tools and permissions stay each agent's own. The caller is the signed launch token, never a field of the call, and a task that is not the caller's own reads as unknown.

| Limit | Value |
| --- | --- |
| Messages per task, each direction | 20 |
| One message | 4,000 characters |
| `check_subagent` | 30 actions in one overview (at most 50), 10 actions opened at once, 12,000 characters a page |

**In the conversation.** A message is a one-line row between the answer's steps, the same for both directions, only the arrow changes: *Received message from Researcher* / *Message to Researcher* and the start of its words; it opens to all of them. A look into a session is a row too (*Looked into the session of Writer*, what it searched, how many actions), and opens to what that sub-agent did: its tool runs and messages, a line each, without its thoughts or the tools' results. A received message is the timeline's `agent_message` block (`TASK_MESSAGE`); a sent one is the `message_agent` call itself, taken out of the thinking block when it is drawn (`withAgentTalk`), unless it waits for approval or failed. A message that woke the orchestrator is a notice row with status `running` and its `text`: drawn as a received message, never as a divider. The divider *Researcher finished* shows only for a sub-agent the orchestrator itself started. In the agent map's flow view, hovering a sub-agent at work says what it is doing now.

## Agents half — HITL inside tasks and restarts

**An approval inside a task.** A gate fires in a task run: the run ends with the graph paused, the run row records `waiting`, and the task becomes **`waiting`** — durable, and it holds no conversation slot. Its thread reads `interrupted` with `interrupts` (`{task_id: [{id, value}]}`, read from the durable checkpoint), so the parent's middleware reports `waiting` and is told it cannot answer. `/ap` refuses a `command`: only the user answers, through the bridge's `POST /tasks/{id}/resume` → agents `POST /tasks/{id}/resume`. The runner reads the pending interrupts from the checkpoint, builds the `Command(resume={interrupt_id: …})` with the same `build_resume_command` the `/agents/{slug}/resume` route uses (a stale interrupt is a 409, a bad decision count a 422), and starts a `resume` run. A child that settles while its parent waits for an approval is delivered after the resumed run ends. `start_async_task` is gated by default (it replaces `task`'s gate); `message_agent` and `cancel_async_task` are not.

**Restart of the agents service.** No run survives a restart. At startup (`TaskRunner.recover`, after the checkpointer pool is up) every `pending` or `running` run becomes `error("interrupted by restart")` and the unsettled tasks are evaluated deepest first: they settle as `error` and notify their parent (an outbox row at depth 1), but are **never woken** — the parent decides. It continues a task with `message_agent(task_id, "continue where you stopped")`, which **reopens** it on the same thread: the sub-agent sees its whole history up to its last checkpoint, and the step the restart cut is patched as not completed. A `waiting` task stays waiting. On shutdown the runner stops starting runs and cancels the active ones without touching their rows, so recovery sees exactly what was cut.

**One shared filesystem.** A task run's context carries the root's `branch_thread_id`, so its default `/` route — the branch scratch store (§3.7) — is the orchestrator's: the whole tree reads and writes the same scratch files. `/conversation/`, `/memories/` and the other store routes are keyed by conversation or user and were shared already. Conversation delete reaps the conversation's tasks (their checkpoint threads, then rows); account purge deletes a user's tasks and their threads.

---

## Provider keys for tasks (plan 47)

A task outlives the request that started it, so before each run builds its node, the runner asks the bridge for its owner's keys (`task_provider_credentials` → `utils/mcp_access.py` `fetch_background_provider_credentials`) over plan 46's `POST /v1/internal/credentials` (`{user_id, task_id}`) — a request of its own, made whether MCP is on or not. The keys are bound to the run's own asyncio task (`bind_credentials`), so nothing the starting request had bound reaches it.

| Case | Bridge answer (`background_credentials`) | Task run |
| --- | --- | --- |
| A **live** task (mirror row not settled) **owned by that user** | `{"mcp_access", "providers": {"<id>": "<key>"}, "endpoints", "options"}`: the owner's **active** providers among those the task's tree needs (every model slot of its root run's agent, the user's overrides applied, plus the task's own model); `endpoints` the owner's custom servers among them (the `X-Provider-Endpoints` shape), `options` the non-secret provider settings (`X-Provider-Options`) | Runs on those keys; the node is built on the user's `model_overrides` from the launch token |
| A needed provider is not active | Left out | Its model call fails the way a run's would |
| Unknown, settled or another user's task | The same `404` | No keys (`provider_credentials_unavailable`, `reason=not_found`): its models fail with `provider_key_missing` |
| Bridge unreachable or a bad answer | — | No keys (`provider_credentials_unavailable`, `reason=fetch_failed` / `invalid`) |

The answer is held in memory for that task run only and never written to the task row, its `context`, Redis or a log. See [keys-and-providers](keys-and-providers.md).

## Sharp Edges and Behavioral Notes

- **Queue before wake.** At a run's end the queued user message goes first; the wake-up waits for the end of the run it started (whose middleware has normally already pulled the result, so the agents service no longer lists it as unnotified).
- **A pulled result must be marked notified by the agents service.** The bridge never sees the pull; if a pulled task stayed unnotified, the run-end hook or the reconcile loop would wake the orchestrator for it a second time.
- **One wake-up at a time per conversation.** A second settled task meets a busy conversation (409) and is pulled by the first wake-up run.
- **"Try it" trials are never woken**; their next turn pulls the result. Their tasks are rebuilt from the draft the agents service remembers (see "Agents half"). A conversation of an account awaiting deletion is not woken either.
- **Raw events are captured at settle only.** A live node is read from Redis; if the bridge first sees a settle after the agents service's stream TTL (3600 s after settle) the mirror has no `raw_events`. A task settling more than once (re-opened) is captured again.
- **Interactive comes from the root run's `scheduled_task_id`.** An outbox item with `interactive=false` whose root run carries no scheduled task is woken interactively and logged (`task_wake_interactive_unknown`).
- **Usage is booked on the answer that launched the tree**, not on the wake-up answer, and adds no answer to `usage_answers`.
- **A task's MCP tools depend on the bridge at run start.** A task run whose credentials request is refused or fails still runs, without MCP tools: those of the user's servers that its parent had are missing for that run (logged `mcp_credentials_unavailable`). A task that settled is never given credentials again until it is reopened (its mirror row is live again).

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Contracts (§14) | [magenticx/dialogue_bridge/schema/inference/tasks.py](../../magenticx/dialogue_bridge/schema/inference/tasks.py) | `TaskOut`, `TaskStatusEntry`, `OutboxItem`, `QueuedMessageOut`, `TaskFrame`, `RunStartedFrame`, `QueueFrame` |
| Notice in `MessageOut` | [magenticx/dialogue_bridge/schema/conversations/messages.py](../../magenticx/dialogue_bridge/schema/conversations/messages.py) | `TaskNoticeOut`, `MessageOut.kind` / `.task_notice` |
| Mirror, agents client, usage, drill-down | [magenticx/dialogue_bridge/engine/inference/tasks/tasks.py](../../magenticx/dialogue_bridge/engine/inference/tasks/tasks.py) | `apply_status_entry()`, `capture_task_events()`, `book_task_usage()`, `cancel_task_for_user()`, `resume_task_for_user()`, `stream_task_events()` |
| Wake-up, run-end hook, reconcile | [magenticx/dialogue_bridge/engine/inference/tasks/wakeups.py](../../magenticx/dialogue_bridge/engine/inference/tasks/wakeups.py) | `find_branch_leaf()`, `handle_outbox_item()`, `on_run_finished()`, `reconcile_once()` |
| Consumers and loops | [magenticx/dialogue_bridge/engine/inference/tasks/consumers.py](../../magenticx/dialogue_bridge/engine/inference/tasks/consumers.py) | `TaskConsumers`, `handle_status_entry()` |
| Redis access to task streams | [magenticx/dialogue_bridge/engine/inference/tasks/streams.py](../../magenticx/dialogue_bridge/engine/inference/tasks/streams.py) | `STATUS_STREAM`, `OUTBOX_STREAM`, `CONSUMER_GROUP`, `TaskStreams` |
| Conversation channel | [magenticx/dialogue_bridge/engine/inference/channel.py](../../magenticx/dialogue_bridge/engine/inference/channel.py) | `ConversationChannel`, `publish_*()`, `channel_frames()` |
| Steering (the run reads queued messages) | [magenticx/dialogue_bridge/engine/inference/steering.py](../../magenticx/dialogue_bridge/engine/inference/steering.py) | `ring_doorbell()`, `claim_interjection()` |
| Composer queue | [magenticx/dialogue_bridge/engine/inference/composer_queue.py](../../magenticx/dialogue_bridge/engine/inference/composer_queue.py) | `queue_if_busy()`, `send_queued_messages()`, `next_batch()`, `cancel_queued_message()` |
| Routes and streams | [magenticx/dialogue_bridge/router/inference/tasks.py](../../magenticx/dialogue_bridge/router/inference/tasks.py) | `router`, `conversation_router`, `listActiveConversations()`, `conversation_events()`, `task_events()` |
| Stream ownership, SSE framing | [engine/inference/tasks/tasks.py](../../magenticx/dialogue_bridge/engine/inference/tasks/tasks.py) + [utils/sse.py](../../magenticx/dialogue_bridge/utils/sse.py) | `owned_conversation()`, `get_owned_task()`; `frames_to_sse()` |
| Queued messages, Send now (UI) | [magenticx/agentic_ui/src/features/chat/components/ComposerTaskNotices.tsx](../../magenticx/agentic_ui/src/features/chat/components/ComposerTaskNotices.tsx) | `ComposerTaskNotices` (one line or a numbered stack), `onSendNow`; state in `features/inference/useBackgroundTasks.ts` |
| Notice in the agent's history | [magenticx/dialogue_bridge/engine/inference/history.py](../../magenticx/dialogue_bridge/engine/inference/history.py) | `serialise_message_with_images_for_agent()` |
| Run-finished hooks, shared coalescing | [magenticx/dialogue_bridge/engine/inference/runs/](../../magenticx/dialogue_bridge/engine/inference/runs/) | `register_run_finished_hook()`, `append_coalesced()` |
| Schema | [magenticx/dialogue_bridge/core/database/models.py](../../magenticx/dialogue_bridge/core/database/models.py) + migrations `0046_async_tasks`, `0053_queued_messages_list` | `ConversationTaskTable`, `MessageTable.kind` / `.task_notice`, `ConversationTable.queued_messages` |
| Settings | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `AsyncTaskSettings` (`ASYNC_TASKS_*`), `TASK_READ_*` / `TASK_MUTATE_*` rate limits |
| Agent Protocol router (agents) | [magenticx/agents/router/agent_protocol.py](../../magenticx/agents/router/agent_protocol.py) + [utils/async_tasks.py](../../magenticx/agents/utils/async_tasks.py) | the six `/ap` endpoints, `is_parent()`, `run_view()` (settle-only masking), `_delivered()` |
| Internal task API (agents) | [magenticx/agents/router/tasks.py](../../magenticx/agents/router/tasks.py) | `/tasks/*` (§14.3) |
| TaskRunner (agents) | [magenticx/agents/harness/async_tasks/runner.py](../../magenticx/agents/harness/async_tasks/runner.py) | `TaskRunner` (locks, active/queued runs, `_set_status`); `get_task_runner()` in [current.py](../../magenticx/agents/harness/async_tasks/current.py) |
| Task launch (agents) | [launch.py](../../magenticx/agents/harness/async_tasks/launch.py) | `create_task()`, `create_run()` (pending guard, reopen), `_start()` |
| Task run execution (agents) | [execution.py](../../magenticx/agents/harness/async_tasks/execution.py) | `_execute()`, `build_agent()`, `_finish()`, `_reconcile_deliveries()`, `RunUsage` |
| Settle and wake (agents) | [settlement.py](../../magenticx/agents/harness/async_tasks/settlement.py) | `_evaluate()`, `_wake()`, `_child_settled()`, `notification_for()`, `outbox_item()`, `interrupts_view()` |
| Messages and sessions (agents) | [messaging.py](../../magenticx/agents/harness/async_tasks/messaging.py), [talk.py](../../magenticx/agents/harness/async_tasks/talk.py), [mail_store.py](../../magenticx/agents/harness/async_tasks/mail_store.py), [mail.py](../../magenticx/agents/harness/async_tasks/mail.py), [activity.py](../../magenticx/agents/harness/async_tasks/activity.py) | `message_child()`, `message_parent()`, `check_subagent()`, `release_unanswered()`; the two tools; `async_task_messages`; the message as the model reads it; a session as text |
| Messages and sessions (UI) | [AgentTalk.tsx](../../magenticx/agentic_ui/src/features/chat/components/message_parts/AgentTalk.tsx), [agentTalk.ts](../../magenticx/agentic_ui/src/features/chat/lib/agentTalk.ts) | The rows; `withAgentTalk()`, `parseSessionLook()` |
| Talk tools and a task's steps (agents) | [talk.py](../../magenticx/agents/harness/async_tasks/talk.py), [activity.py](../../magenticx/agents/harness/async_tasks/activity.py), [parent_prompt.py](../../magenticx/agents/harness/prompt_engineering/prompts/parent_prompt.py) | `talk_tools()`, `TaskTalkMiddleware`, `HeadlessTalkMiddleware`; `read_messages()`, `render_activity()` |
| Stop, resume, recovery (agents) | [control.py](../../magenticx/agents/harness/async_tasks/control.py) | `cancel()`, `resume()`, `recover()` |
| A run's inputs and shapes (agents) | [run_context.py](../../magenticx/agents/harness/async_tasks/run_context.py), [run_state.py](../../magenticx/agents/harness/async_tasks/run_state.py), [payloads.py](../../magenticx/agents/harness/async_tasks/payloads.py) | `task_context()`, `task_mcp_tools()`, `task_provider_credentials()`; `RunOutcome`, `TaskRefused`; `parse_sse_frames()`, `task_out_from_row()` |
| Background MCP credentials and provider keys | [magenticx/agents/utils/mcp_access.py](../../magenticx/agents/utils/mcp_access.py) + bridge [engine/inference/credentials.py](../../magenticx/dialogue_bridge/engine/inference/credentials.py), [router/internal/credentials.py](../../magenticx/dialogue_bridge/router/internal/credentials.py) | `fetch_background_mcp_access()`, `fetch_background_provider_credentials()`; `background_credentials()`, `_task_is_live()`, `_task_providers()`, `POST /v1/internal/credentials` |
| Launch token, specs, in-process client (agents) | [magenticx/agents/harness/async_tasks/](../../magenticx/agents/harness/async_tasks/) | `token.py`, `specs.py` (`graph_id_for()`, `resolve_chain()`), `client.py` (`AsyncTaskMiddleware`) |
| Notification shape (agents) | [magenticx/agents/harness/async_tasks/notification.py](../../magenticx/agents/harness/async_tasks/notification.py) | `build_notification()`, `normalize_payload_messages()` |
| Task tables (agents) | [magenticx/agents/harness/async_tasks/store.py](../../magenticx/agents/harness/async_tasks/store.py) | `async_tasks`, `async_task_runs` (`async_task_messages` in `mail_store.py`) |
| Node build (agents) | [deep_agent/tasks.py](../../magenticx/agents/harness/abstractions/deep_agent/tasks.py), [deep_agent/build.py](../../magenticx/agents/harness/abstractions/deep_agent/build.py) | `_has_task_identity()`, `_launch_token()`, `definition_fingerprint()`; `_build_task_node()` |
| Tree rules (agents) | [magenticx/agents/harness/abstractions/subagent_tree.py](../../magenticx/agents/harness/abstractions/subagent_tree.py) | `validate_subagent_tree()` |
| Definitions a task tree is pinned to (agents) | [magenticx/agents/utils/agents.py](../../magenticx/agents/utils/agents.py) | `definition_candidates()`, `build_trial_definition()`, `_TRIAL_DRAFTS` |
| Settings (agents) | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `AsyncTasksSettings` (`ASYNC_TASKS_*`), `RedisSettings` |
