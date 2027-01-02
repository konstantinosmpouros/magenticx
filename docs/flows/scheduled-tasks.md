# Scheduled Tasks

Scheduled Tasks let a user run an agent **on a schedule, unattended** — once at a future time, on a fixed interval, or on a cron expression. A task fires headlessly inside the bridge, completes and persists **with no browser connected**, and surfaces its result the next time the user looks.

The feature deliberately reuses the existing inference machinery: a fire is just a normal backend-owned run, so it inherits streaming persistence, token accounting, the durable checkpointer, and the one-active-run guard for free. There is no separate execution engine and no separate result store.

---

## Big picture

```text
scheduler loop (bridge lifespan)        normal inference pipeline                 result
  every poll_interval:                                                            (durable)
   claim due tasks  ──fire──►  start_inference_flow ──► inference_run_manager ──► AI message row
   (SKIP LOCKED,                (creates AI placeholder    .launch(run_id)         (content, tokens,
    advance next_run_at,         tagged scheduled_task_id)  (detached asyncio task) raw_events,
    + ledger row, commit)                                                           streaming_status)
        │
        │                                                                   └─ scheduled_task_runs: one row per run
        └─ schedule_fires: claimed ──► started ──► done | failed   (sweeper: stale claimed → re-fire → abandoned)
```

- The **schedule** lives in the `scheduled_tasks` table.
- Every **fire** (one slot that came due) has a row in the firing ledger, `schedule_fires` — see [The firing ledger](#the-firing-ledger).
- Every **run** (a fire, or the user's ["Run now"](#run-now)) has a row in `scheduled_task_runs`: the history the user sees. The ledger cannot be it: it knows only fires, and is pruned.
- A **run's result** is an ordinary `messages` row, tagged with `scheduled_task_id`. Redis only carries the live frames and expires them an hour after the run ends.

---

## Data model

Migration `0009_add_scheduled_tasks`, and `0108_schedule_chats` for the last two:

- **`scheduled_tasks`** — the schedule (owner, agent, target mode, cadence, lifecycle). Full column reference in [database-schema.md](../architecture/database-schema.md#scheduled_tasks).
- **`messages.scheduled_task_id`** — `FK → scheduled_tasks.id ON DELETE SET NULL`, indexed. Set on the AI run message a fire produces; `NULL` on every other message. SET NULL so deleting a task never deletes the runs/results it produced. The answer to a background sub-agent's result ([wake-up](async-subagents.md)) carries its run's tag too, so the tag alone does not make a run.
- **`conversations.scheduled_task_id`** — `FK → scheduled_tasks.id ON DELETE SET NULL`, indexed. The schedule whose run made the conversation, set as it is made. A fork, a nested (`/btw`) one and any other have none.
- **[`scheduled_task_runs`](../architecture/database-schema.md#scheduled_task_runs)** — one row per run: its answer (`message_id`, `NULL` when none could start), `by_hand`, `outcome` (`started` / `failed` / `skipped`) and why it could not start. How a started run went is its answer's `streaming_status`, never copied.

`scheduled_tasks.last_run_message_id` is a **plain String, not an FK** — an FK there would close a `messages → scheduled_tasks → conversations → messages` cycle. The API does not give it out: what the UI is told of the latest run comes from `scheduled_task_runs` ([below](#live-visibility-is-it-running)).

Model: [`core/database/models.py`](../../magenticx/dialogue_bridge/core/database/models.py) (`ScheduledTaskTable`, `ScheduledTaskRunTable`). Schemas: [`schema/automation/scheduled_tasks.py`](../../magenticx/dialogue_bridge/schema/automation/scheduled_tasks.py) (`ScheduledTaskCreate` / `ScheduledTaskUpdate` / `ScheduledTaskOut` / `ScheduledTaskRunOut`, and the live frames).

---

## The two target modes

Chosen per task at creation:

| Mode | What a fire does | Memory across fires | Result |
| --- | --- | --- | --- |
| `fresh` | `mode="new"` → mints a brand-new conversation each fire | None (isolated) | A new conversation per run |
| `bound` | first fire `mode="new"` (mints + stores `conversation_id`), every later fire `mode="send"` against that conversation's leaf | Yes — the durable checkpointer resumes the branch, so the agent remembers prior fires | One ongoing conversation |

In `bound` mode, while a fire is running the conversation has an active run, so the one-active-run-per-conversation guard applies: a message the user sends there is queued (or read by the run as steering) exactly as during any other run — see [async-subagents § Phase 4](async-subagents.md#phase-4--the-composer-queue).

---

## Lifecycle

### Create

`POST /v1/scheduled-tasks/{user_id}` → `create_scheduled_task` ([`engine/automation/scheduled_tasks.py`](../../magenticx/dialogue_bridge/engine/automation/scheduled_tasks.py)). Caps the user's `active` + `paused` tasks at `SCHEDULER_MAX_TASKS_PER_USER` (one more is a **429**), checks the agent is one the user may use (`get_usable_agent`), and computes the initial `next_run_at` via `compute_next_run_at`. A recurring cadence runs at most every `SCHEDULER_MIN_INTERVAL_SECONDS`, a cron rule too (`utils/cron.cron_gap_minutes`, the least time between two of its slots): more often is a **422**, in an edit as well. A task carries no tool list: when a fire runs, the agent resolves its own tools (declared in `agent.yaml`, minus the owner's per-(user, agent) disables), exactly as an interactive run does.

### Claim (single-fire safe)

Each tick (after the watchdog and the [sweeper](#the-sweeper)), `claim_due_tasks` runs one transaction:

```sql
SELECT * FROM scheduled_tasks
WHERE status='active' AND next_run_at IS NOT NULL AND next_run_at <= now()
  AND NOT EXISTS (open account_deletions row for scheduled_tasks.user_id)
ORDER BY next_run_at ASC LIMIT :batch
FOR UPDATE SKIP LOCKED;
```

For each claimed row it inserts the slot's [ledger row](#the-firing-ledger) (`kind='task'`, `scheduled_for` = the `next_run_at` that was due, `status='claimed'`), advances `next_run_at` to the next slot (or flips `status='completed'` for a spent one-off / `max_runs` / `expires_at`), then **commits before firing** — the advance and the ledger row commit together or not at all. Consequences:

- A user whose account awaits deletion is frozen ([account-deletion](account-deletion.md)): their tasks are **skipped**, not modified, so cancelling the deletion resumes them as they were.
- `SKIP LOCKED` means a concurrent tick — e.g. the ~30s window during an `order: start-first` deploy when two bridge containers overlap — can never claim the same row. `replicas: 1` alone is *not* enough; this claim is the actual guard.
- The row lock is released before the (possibly minutes-long) agent call, so the pool (size 5) never starves.
- A slot that already has a ledger row (`UNIQUE (kind, schedule_id, scheduled_for)`, inserted `ON CONFLICT DO NOTHING`) is advanced but **not fired again**, and `schedule_fire_duplicate_slot` (WARNING) is logged.

### Fire

`fire_task_claim` takes the claim through the ledger (`schedule_fires.execute_claim`): it first moves the row `claimed → started` with a compare-and-set on `(status, attempts)` — no row (the task was deleted), or an attempt the sweeper has re-issued elsewhere, and nothing fires. Then `fire_scheduled_task` locks the task's row and hands it to `_start_run`, the one way any run of a schedule begins: it **refuses if a run of it is still active** (no overlap), resolves the owner and the agent, builds an `InferenceStartPayload` for the mode, and calls `start_inference_flow(..., scheduled_task_id=task.id)`. The run's row and the task's `last_run_*` are written in the same transaction as the answer (`before_commit`), whose commit lets the lock go, so two starts at once can never both begin. Then `inference_run_manager.launch(run_id)` and `publish_run_started` (an open conversation attaches through its channel) — identical to the interactive path, just triggered internally (no HTTP/CSRF). The produced AI message is tagged with the task id. In `bound` mode a deleted conversation (or one with no messages) pauses the task and fails the fire. Its outcome closes the ledger row: `done` with `run_id` = the message, `done` with a note in `error` for a policy skip, else `failed`. An exception closes it `failed`, logs `scheduled_fire_failed` (ERROR) and records the task's `last_error`. A fire that was skipped or could not start has a run row too, with no message and the reason in `error`; the one that could not start is told on its owner's phone, in the same commit ([notifications](notifications.md)).

### Run now

`POST /v1/scheduled-tasks/{user_id}/{task_id}/run` → `run_scheduled_task_now`: the same `_start_run`, by hand (`by_hand` on its row), on an active, paused or finished task. It is no slot of the schedule:

- **The clock is left alone:** `next_run_at`, `status` and `run_count` keep their values, and the firing ledger has nothing of it. Only `last_run_*` change.
- **Still going → `409`:** while a run of the task is active, or its bound conversation is busy; at the cap of active runs `429`. Nothing is recorded.
- **Could not start → the error a run start gives** (a provider that is off, an agent that is gone), and a `failed` row in the history, nothing on the phone. The task stays as it was, where a fire would have failed or paused it.
- It counts against the same rate limit as the answers the user starts (`inference_rate_limit`), and the [watchdog](#safety-properties) covers it.

A workflow's "Run now" is a manual run of its own ([workflows](workflows.md)).

### Persist + observe

The detached run streams, accumulates tokens, and writes its terminal state to Postgres via `_finish_run` — all server-side, **independent of any client**. See [inference-streaming.md](inference-streaming.md) for the run internals.

---

## The firing ledger

`schedule_fires` ([`engine/automation/schedule_fires.py`](../../magenticx/dialogue_bridge/engine/automation/schedule_fires.py), migration `0056`) has one row per slot that came due — for scheduled tasks (`kind='task'`) and [workflow schedules](workflows.md#fire) (`kind='workflow'`). It records the **fire**, not the run: the run's own outcome stays on its message's `streaming_status`. Columns and statuses: [database-schema.md](../architecture/database-schema.md#schedule_fires).

| Status | Set by | Meaning |
| --- | --- | --- |
| `claimed` | the claim transaction | Slot claimed and advanced; nothing has started it |
| `started` | `mark_started` (compare-and-set) | The fire path took it; never re-fired from here |
| `done` | the fire's outcome | A run started (`run_id`), or the slot was skipped by policy (`error` says why) |
| `failed` | the fire's outcome, the watchdog, the sweeper | No run could start; or the watchdog cancelled the run; or it was interrupted after starting; or the account froze first |
| `abandoned` | the sweeper | Never started after `SCHEDULER_FIRE_MAX_ATTEMPTS` attempts |

What it buys:

- **Idempotent per slot.** The unique key `(kind, schedule_id, scheduled_for)` means two containers (the start-first overlap), a sweeper re-fire and a normal claim can never both fire one slot. The `claimed → started` compare-and-set includes `attempts`, so when the sweeper re-issues a claim, the original attempt's late start loses.
- **Nothing claimed is lost.** A claim whose fire never started — a drain cut short, a crash between the commit and the fire — stays `claimed` until the sweeper picks it up.
- **A record of the slots.** Deleting a task deletes its rows in the same commit (and a claim still waiting with them, so it never starts); an account purge deletes them with the account; the data export lists them as `schedule_fires.ndjson`.

### The sweeper

Every tick, before the claim, `sweep_stale_fires` runs one transaction:

1. A `claimed` row older than `SCHEDULER_FIRE_CLAIM_TIMEOUT_SECONDS` whose account awaits deletion → `failed` (the freeze skips it, and it must not fire weeks late if the deletion is cancelled).
2. The other stale `claimed` rows, locked `FOR UPDATE SKIP LOCKED` (so two sweepers never take the same row): with attempts left → `attempts + 1`, `claimed_at = now`, and they are fired again right away (`schedule_fire_recovered`, WARNING); out of attempts → `abandoned` (`schedule_fire_abandoned`, ERROR) and the task's `last_error` says it was given up.
3. A `started` row older than `SCHEDULER_RUN_TIMEOUT_SECONDS` → `failed` (`schedule_fire_interrupted`, WARNING). Never re-fired: it may already have started its run.

### Retention

`prune_old_fires` runs each tick: `done` rows older than `SCHEDULER_FIRE_RETENTION_DAYS` and `failed` / `abandoned` rows older than `SCHEDULER_FIRE_FAILURE_RETENTION_DAYS` (by `claimed_at`), at most 1000 per group per tick.

### Shutdown drain

`Scheduler.stop()` (FastAPI lifespan shutdown, the first thing after the other loops are told to stop) drains the loop instead of cancelling it mid-tick:

1. It sets the stop flag: no new sweep, claim or prune starts, and the loop does not sleep again.
2. The current tick fires everything it already claimed, then sends its heartbeat and exits.
3. It waits at most `SCHEDULER_DRAIN_TIMEOUT_SECONDS`; past that the tick is cancelled (`scheduler_drain_timeout`, WARNING). A fire cut off before it started is still `claimed`, so the next container's sweeper re-fires it; one cut off after it started is closed by the sweeper as interrupted.

On Dennis the bridge has `stop_grace_period: 60s` and runs uvicorn with `--timeout-graceful-shutdown 15` (open streams would otherwise hold the shutdown back until SIGKILL), so the drain always gets its turn — see [deployment](../architecture/deployment.md).

### Alert log events

| Event | Level | Fields | When |
| --- | --- | --- | --- |
| `scheduler_heartbeat` | INFO | `overdue_count`, `oldest_overdue_seconds`, `claimed`, `fired`, `failed`, `recovered` (all integers) | Once per tick, at its end |
| `schedule_fire_recovered` | WARNING | `kind`, `schedule_id`, `attempt` | The sweeper re-fires a stale claim (`attempt` = the new attempt number, ≥ 2) |
| `schedule_fire_abandoned` | ERROR | `kind`, `schedule_id`, `attempts` | The sweeper gives a claim up |
| `scheduled_fire_failed` | ERROR | `task_id` | A task fire raised |

Heartbeat fields: `overdue_count` is active schedules (tasks + workflows, a frozen account's left out) whose `next_run_at` is more than two poll intervals in the past, counted after the tick's claims; `oldest_overdue_seconds` is the age of the oldest of them (0 if none). `claimed` is new slots claimed this tick; `fired` / `failed` are fires this tick that ended `done` / `failed` (including re-fires, watchdog timeouts and sweeper closures); `recovered` is stale claims re-fired. No content is ever logged — ids and counts only. The rule side lives in `../monitoring`; the field list is in [observability](../development/observability.md#scheduler-alert-events).

---

## Live visibility ("is it running?")

[`engine/automation/scheduled_task_views.py`](../../magenticx/dialogue_bridge/engine/automation/scheduled_task_views.py) owns what the UI sees of a schedule. Nothing in it is stored: it is read from the runs, their answers and their conversations, in a few queries for any number of schedules.

1. **The schedule's row (durable, always correct).** `GET /v1/scheduled-tasks/{user_id}` returns each task with its **newest run that has a conversation**: `lastRunConversationId`, `lastRunMessageId`, `liveStatus` (that answer's `streaming_status`), `isUnread`, and `isWaiting` (it is paused on an approval, which only the run manager's memory knows). A run that could not start is passed over, and so is one whose conversation was deleted. `usedAt` is the newest of made, last run and that conversation's last use: the row's place among the chats. `nested` has the not archived `/btw` conversations under any of its conversations, oldest first.
2. **Its runs.** `GET …/{task_id}/runs`, newest first, a page at a time. `status` is the answer's (`running`, `waiting` for an approval, `completed`, `failed`, `cancelled`), or `failed` / `skipped` for one that never started. One the watchdog stopped is `failed`, with the reason.
3. **Live.** The person's list stream ([the list is live too](inference-streaming.md#the-list-is-live-too)) carries `{"type": "scheduled_task", "task": ScheduledTaskOut}` when a schedule is made or changed, a run of it begins, waits, goes on, ends or could not start, and when a conversation of its own, or one nested under it, is read, renamed, archived or deleted (`live_rows` tells the schedule with the conversation's row). `{"type": "scheduled_task_removed", "task_id": "…"}` says it was deleted: a screen reads its list again, since its conversations may be ordinary ones now. A frame that cannot be sent is logged and fails nothing.
4. **Token-by-token (reuse, free).** Because a fire is a real run with a Redis stream + the same SSE stream endpoint, "open result" jumps into the run's conversation where the existing `observeRun` attaches and streams the live timeline — identical to a chat run.

`InferenceRunOut` carries `scheduledTaskId`, so a scheduled fire's active run (recovered on mount by `getActiveInferenceRuns`) is recognized as task-originated and lights the sidebar **Automations** badge in real time.

---

## Its conversations in the lists

- Every `ConversationSummary` and `ConversationDetail` has `scheduledTaskId`.
- **Recent** (`GET /v1/conversations/{user_id}`) leaves them out only with `?unscheduled=true`, for a client that shows them under the schedule's row; without it (the mobile app) nothing is missing. One its user pinned or put in a group is in that list all the same.
- **Deleting the schedule** makes them ordinary conversations; its run rows go with it. With `?with_conversations=true` all of them are deleted for good instead, pinned, grouped and archived ones too, with those nested under them: `409`, with nothing deleted, while one is writing an answer. The task's row is locked meanwhile, so no run begins. What the agents service holds of them goes after the answer (`drain_all_runtime_reaps`).

---

## Safety properties

- **Restart recovery is self-healing.** On startup `cleanup_orphaned_inference_runs` flips any mid-stream run to `failed`; a task's next due tick then sees (via the tag) that no run is active and fires normally. A `next_run_at` that passed during downtime is claimed once at the next poll and re-armed to the next *future* slot — missed ticks are skipped, never backfilled. A slot claimed but never fired before the restart is re-fired by the [sweeper](#the-sweeper).
- **Watchdog, and a run that waits for its user.** Every tick `reap_timed_out_fires` gives up a run, by the clock or by hand, for one of two reasons. It **worked** longer than `SCHEDULER_RUN_TIMEOUT_SECONDS`: the time it waited for an approval or an answer is not work, and is taken off. Or it has been **waiting** longer than `SCHEDULER_WAIT_TIMEOUT_SECONDS` (12 hours), or its schedule's next run is due within two ticks, so that slot is not skipped. It cancels the run, marks the task's last run failed with the reason (`last_error`: "The run waited for an answer that did not come in time." or "The run exceeded the scheduled-task time limit.") and turns its run row and its ledger row `failed`. It goes by the run's own start (`streaming_started_at`): a slot skipped meanwhile moves `last_run_at` on. How long a run has waited is known to the run manager (`InferenceRunManager.waits`), in process like the pause itself, so a restart of the bridge ends a waiting run as it ends any other. A schedule's run that waits takes none of its user's places for active runs.
- **Collision handling.** A fire that 409s (conversation busy) or 429s (per-user active-run cap) — for any reason other than a provider — records a `skipped` outcome (`last_run_status = "skipped"`, a `skipped` run row, the ledger row `done` with a note) and waits for the next slot. So does a fire whose previous run is still streaming, one by hand included.

---

## Schedules from the chat

Any deep agent makes, changes, pauses and deletes its user's schedules in a chat with them: asked in plain words, or with `/schedule [what to do, and when]` (an ordinary prompt command; alone it is for what was asked earlier in the chat). Four tools ([`harness/tools/schedules/`](../../magenticx/agents/harness/tools/schedules/)), in the built-in group **Automations** beside the workflow tools, reached on demand:

| Tool | Arguments | Asks |
| --- | --- | --- |
| `list_schedules` | `id?` | No. Every schedule, and the workflows that start by a clock; with `id` also its instruction |
| `create_schedule` | `title`, `instruction`, `when`, `agent?`, `one_chat?`, `approvals?`, `notify?`, `ends_on?`, `ends_after_runs?` | In **every** approval mode |
| `update_schedule` | `id`, `title` (the one it has), only what changes, `new_title?`, `paused?`, `no_end?` | In every mode |
| `delete_schedule` | `schedules: [{id, title}]`, up to 50. Their chats stay | In every mode |

- **The approval** is a yes or a no, never "Allow for this chat" (a `guarded` built-in, [tool-harness](../development/tool-harness.md)): a schedule acts for its user, on their money, when nobody is looking. The card says everything in words, never a cron expression or an id, and shows the instruction whole and as written ([`scheduleTools.ts`](../../magenticx/agentic_ui/src/features/chat/lib/scheduleTools.ts)).
- **`when`** is one of `{once, timezone}`, `{every_minutes}` and `{cron, timezone}`, checked before the user is asked (`when.py`): five plain cron fields, a known zone, a moment to come, at least 5 minutes between runs. The zone is a required argument, the one the message's context line gives; the agent asks when there is none.
- **The bridge has the last word.** `POST /v1/internal/conversations/{id}/schedules/{list,create,update,delete}` ([`router/internal/schedules.py`](../../magenticx/dialogue_bridge/router/internal/schedules.py), [`engine/automation/agent_schedules.py`](../../magenticx/dialogue_bridge/engine/automation/agent_schedules.py)), behind the conversation tools' check (`calling_run`): an answer in progress in an ordinary chat with its user. Never from a schedule's run, a background task, a trial, a private chat or a hidden agent. At most 5 created for one answer; the 50 per user stand; an active one with the same instruction and time is refused (409), so a Retry does not make a second. An id counts only with the title the schedule has now. Every refusal is one plain sentence.
- **Schedule or workflow** is one rule, written once (`SCHEDULE_OR_WORKFLOW` in `harness/tools/schedules/rules.py`) and read by both families: one instruction an agent can carry out by itself is a schedule; fixed steps, conditions, approvals between steps, another trigger, or the word workflow, a workflow. In doubt, a schedule.
- **The card.** A schedule the agent creates or changes is one card of the conversation ([`ScheduleCard`](../../magenticx/agentic_ui/src/features/chat/components/message_parts/ScheduleCard.tsx), its parts in `ScheduleCardParts.tsx`), from the first word of the call to the schedule that is on; only a call that failed is a step of the thinking, which says why.
  - *While it is made:* its name and instruction fill in as they are written ([`scheduleCall.ts`](../../magenticx/agentic_ui/src/features/chat/lib/scheduleCall.ts)), then its time, then "Waiting for your approval" (the answer is given in the approval box). A change shows the new time and "was 08:00". Not approved, not finished and deleted are one line.
  - *When it is on:* the time in large, how often, the next run and how long until then, its state, and Open, Run now, Pause / Resume. A press anywhere on the card opens the schedule. [`scheduleFace.ts`](../../magenticx/agentic_ui/src/features/chat/lib/scheduleFace.ts) has the words: "08:00" with its days, "15 min" for what repeats, and for several times a day or an unusual cron the next time with all of it under that; never an expression. "In 2 days" is read again at the moment it stops being true and when the tab comes back ([`useNowUntil`](../../magenticx/agentic_ui/src/features/chat/hooks/useNowUntil.ts)), not by a clock that ticks.
  - *Live:* it reads the sidebar's own list, which the `scheduled_task` frames change (§ Live visibility), so when the scheduler starts a run every card of that schedule, in any chat and on any device, turns to "Running now, since 08:00" by itself, then "Waits for your answer", "Last run failed" or the new next run. Nothing polls; after a lost stream the list is read again.
  - *Before the list knows:* until that list knows what the call did (the live frame is late or was lost), the card says what the call itself gave back, with only Open to press, and asks for the list again, once ([`useSchedulesSince`](../../magenticx/agentic_ui/src/features/automations/hooks/useSchedulesSince.ts)). "Deleted" is said only when a read that began after the call finished does not have the schedule.
  - A shared view shows what was asked, with no state and no buttons.
- **Its end** (`ends_on`, `ends_after_runs`) shows on the schedule's page, in its tab and in its Edit panel, where it can be taken away (`clearEnd`).

---

## Workflow schedules: missed slots (plan 50 R9)

A claim always collapses the slots a stopped scheduler missed into the next one from now. Workflow schedules choose what happens to the late slot itself with their trigger's `missed` (`workflow_schedules.missed`, migration `0080`): `once` (default) fires it as one catch-up run; `skip` fires nothing when it is more than `SCHEDULER_MISSED_GRACE_SECONDS` (300, ≥ 30) late — the row is advanced, `last_run_status = skipped`, no ledger row (`workflow_schedule_missed_skipped`). Agent + prompt schedules keep `once`. See [workflows § Schedules](workflows.md#schedules--triggerschedule).

## Model providers (plan 47)

A task inherits its agent's models, with the owner's per-slot `model_overrides`; its form has no model picker. A fire runs through the normal start pipeline, whose `model_availability.require_run_models` checks that every provider the agent tree needs is **active** for the task's owner. When one is not, the fire is **failed** (not skipped like a busy conversation; `providers.block_code` tells the two apart): `last_run_status = "failed"`, `last_error = "provider_inactive: OpenAI is off. Turn it on or pick another model."` (or `provider_key_invalid` / `provider_key_missing`), the fire ledger records the same reason, and `provider_fire_blocked` (INFO) is logged. The run itself, when it starts, carries the owner's keys in `X-Provider-Credentials` on every leg. See [keys-and-providers](keys-and-providers.md).

## API

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `GET` | `/v1/scheduled-tasks/{user_id}` | — | `ScheduledTaskOut[]` (each with its newest run's conversation) |
| `POST` | `/v1/scheduled-tasks/{user_id}` | `ScheduledTaskCreate` | `201` `ScheduledTaskOut` |
| `PATCH` | `/v1/scheduled-tasks/{user_id}/{task_id}` | `ScheduledTaskUpdate` — any field, omitted = unchanged: `status` (pause/resume), title, prompt, agent, target mode, approval mode, `maxRuns`, `expiresAt`, `clearEnd` (takes both ends away), cadence (`scheduleKind` + its field) | `ScheduledTaskOut` |
| `POST` | `/v1/scheduled-tasks/{user_id}/{task_id}/run` | — | `201` `ScheduledTaskRunOut` |
| `GET` | `/v1/scheduled-tasks/{user_id}/{task_id}/runs` `?page=&size=` | — | `Page[ScheduledTaskRunOut]`, newest first |
| `DELETE` | `/v1/scheduled-tasks/{user_id}/{task_id}` `?with_conversations=true` | — | `204` |

Mutations require the CSRF token; all are scoped to the authenticated user, and another user's task is a 404. A cadence change recomputes `next_run_at` and revives a `completed` / `failed` task; switching back to `fresh` drops the bound conversation. Router: [`router/automation/scheduled_tasks.py`](../../magenticx/dialogue_bridge/router/automation/scheduled_tasks.py).

---

## Frontend

- Types + API: [`shared/lib/types/tasks.ts`](../../magenticx/agentic_ui/src/shared/lib/types/tasks.ts), [`shared/lib/api/tasks.ts`](../../magenticx/agentic_ui/src/shared/lib/api/tasks.ts) (`listScheduledTasks` / `createScheduledTask` / `updateScheduledTask` / `deleteScheduledTask` / `runScheduledTask` / `listScheduledTaskRuns`), transform `transformScheduledTask` in [`shared/lib/consts/transforms/task.ts`](../../magenticx/agentic_ui/src/shared/lib/consts/transforms/task.ts).
- The UI calls them **automations** (plan 38); the wire, the table and the API module stay "scheduled tasks". An automation has a *kind*: `schedule` (an agent + prompt on a clock — this flow) or `workflow` (see [workflows.md § Phase 10](workflows.md)). The rows are an `AutomationItem` union (`ScheduleAutomationItem | WorkflowAutomationItem`) and the kinds live in a registry ([`lib/kinds.ts`](../../magenticx/agentic_ui/src/features/automations/lib/kinds.ts)): name, the row's icon tile, and the header's create label. A workflow is scheduled through its own start node in the builder, never here — schedules stay agent + prompt.
- Hook: [`hooks/useAutomations.ts`](../../magenticx/agentic_ui/src/features/automations/hooks/useAutomations.ts) — the first read, create, delete, running-count badge; it hands the list out as `ScheduleAutomationItem`s. The list itself is one for the whole app, in the workspace store (`scheduledTasks`, changed only through [`lib/scheduleList.ts`](../../magenticx/agentic_ui/src/features/automations/lib/scheduleList.ts)): the sidebar, a schedule's page, the side panel and Automations all show it. **Nothing is polled**: the `scheduled_task` / `scheduled_task_removed` frames keep it current (`useLiveSidebar`), and it is read again with the sidebar after a reconnect; what changed here while a read was on its way is newer and stays.
- Actions: [`hooks/useScheduleActions.ts`](../../magenticx/agentic_ui/src/features/automations/hooks/useScheduleActions.ts) — Run now, pause / resume (both shown at once and taken back on failure, unless a frame came meanwhile), edit, delete. The first two stand alone as `useScheduleRunning`, for the card in the chat. Run now's 409 and a provider's refusal are toasts. [`ScheduleDialogs`](../../magenticx/agentic_ui/src/features/automations/components/ScheduleDialogs.tsx) (the Edit panel and the delete question, with "Delete with chats" once it has a chat) is mounted once by the shell, so both open over any page. [`lib/scheduleMenu.ts`](../../magenticx/agentic_ui/src/features/automations/lib/scheduleMenu.ts) is the one menu.
- Sidebar: a schedule is **one row of Recent** ([`SidebarScheduleRow`](../../magenticx/agentic_ui/src/features/chat/components/SidebarScheduleRow.tsx)), placed by `usedAt`, spinning / unread as a conversation's row, with a clock at the right that gives its place to the "⋯", and its `nested` chats under it. It opens the latest run's chat, or its page. The chats it made are never in Recent (the list asks `unscheduled=true`, `mergeLiveRow` drops them), only where the user pinned or grouped them.
- Page: **`/schedules/:id`** ([`pages/ScheduleView.tsx`](../../magenticx/agentic_ui/src/pages/ScheduleView.tsx), [`SchedulePage`](../../magenticx/agentic_ui/src/features/automations/components/SchedulePage.tsx)) — next run, history (runs that got no chat), details. As soon as a run has a chat it replaces itself with `/c/<id>`.
- Side panel: a conversation with a `scheduledTaskId` has a **Schedule** tab ([`ScheduleTab`](../../magenticx/agentic_ui/src/features/chat/components/conversation_panel/ScheduleTab.tsx)), first and the one the panel opens on: cadence, switch, Run now, Edit and the runs ([`useScheduleRuns`](../../magenticx/agentic_ui/src/features/automations/hooks/useScheduleRuns.ts), read again whenever the schedule changes). A run opens its chat, or its message (`?message=`) where all runs share one. On entering such a chat the panel opens by itself, only where it docks and never later when the window widens (`SchedulePanelEntry`); closing it is remembered per schedule for the session; it stays open from run to run (`useOpenSchedule` knows the schedule before the chat has loaded). While the user reads any chat of a schedule the phone stays quiet about its other runs: the screen says "seen" again on their news (`scheduleNews` in `useSeenOnScreen`), and their chats stay unread.
- "Running" uses the one `RUNNING_STATUSES` in [`lib/schedule.ts`](../../magenticx/agentic_ui/src/features/automations/lib/schedule.ts); the schedule wording, cron reading and the form's preview are shared with the workflow builder's schedule trigger in [`shared/lib/schedule.ts`](../../magenticx/agentic_ui/src/shared/lib/schedule.ts) (plus `shared/ui/segmented.tsx`, `shared/ui/schedule-preview.tsx`). The hook owns no open/close state — the page is URL-driven.
- UI: an **Automations** entry in the sidebar header (with a running badge) navigates to **`/automations`**, which renders [`AutomationsPage`](../../magenticx/agentic_ui/src/features/automations/components/AutomationsPage.tsx) — a full page that replaces the chat body while the sidebar stays, cross-fading on enter/leave. Under the header, tabs pick the **Schedules** or **Workflows** area, kept in the URL as `?view=schedules|workflows` (default schedules); the header's primary button follows it ("New schedule" / "New workflow"). On the tabs' row, the toolbar ([`AutomationToolbar`](../../magenticx/agentic_ui/src/features/automations/components/automations_parts/AutomationToolbar.tsx)) holds a search that opens from its icon, a status filter menu (Schedules only: All · Running · Active · Paused · Finished, each with its count) and a sort menu (Next run · Newest · Name).
  - **Rows.** Both areas are one bordered list of rows in one anatomy ([`automations_parts/AutomationRow.tsx`](../../magenticx/agentic_ui/src/features/automations/components/automations_parts/AutomationRow.tsx)): an icon tile, the name and one meta line, then on the right **one** compact status chip and a ⋯ menu (workflows add a run strip and a Run quick action — see [workflows.md § Phase 10](workflows.md)). [`ScheduleRow`](../../magenticx/agentic_ui/src/features/automations/components/automations_parts/ScheduleRow.tsx) fills it with the clock a schedule has in the sidebar, the chip (Active / Paused, or Running / Failed / Finished), "agent · cadence · next run" (the last run when not active; "Last run failed" flagged, with the error as its tooltip), and a menu with Open latest result, Run now, Pause / Resume, Edit and Delete. On a phone the ⋯ opens a bottom sheet with a drag handle instead of a dropdown. A click on the row opens its Edit panel. What the chip and the meta line say is pure logic in [`lib/rows.ts`](../../magenticx/agentic_ui/src/features/automations/lib/rows.ts), so each fact has one home.
  - **Templates.** Below the rows sits **Templates** (the first 4; "Show all" expands in place). With no schedules, a short empty state ("No schedules yet") sits above the full template grid; its only action is the header's New schedule. A search or filter that hides every row shows `NoMatch` ("No schedules match." · Show all).
  - **The schedule panel.** New schedule, a template, a row and its Edit open [`ScheduleDialog`](../../magenticx/agentic_ui/src/features/automations/components/automations_parts/ScheduleDialog.tsx): a centred dialog on desktop (`shared/ui/dialog`, about `max-w-2xl`, at most 85vh; it fades in from a 0.98 scale in 220ms, reduced motion fades only), a bottom sheet with a drag handle on a phone under 768px (the panel pattern's `BottomSheet`, `shared/ui/panel`). A template opens it **filled in**, with a dismissible "From template: …" line; the panel is the preview, there is no separate detail view. The form ([`ScheduleForm.tsx`](../../magenticx/agentic_ui/src/features/automations/components/automations_parts/ScheduleForm.tsx)) has four numbered steps: **Task** (agent, instruction, an optional name), **Timing** ([`ScheduleTimingStep`](../../magenticx/agentic_ui/src/features/automations/components/automations_parts/ScheduleTimingStep.tsx), state in [`hooks/useScheduleTiming.ts`](../../magenticx/agentic_ui/src/features/automations/hooks/useScheduleTiming.ts), mapping in [`lib/timing.ts`](../../magenticx/agentic_ui/src/features/automations/lib/timing.ts): one **Repeats** choice — Every… (a number and minutes / hours / days → `interval`), Daily, Weekdays, Weekly (day pills, at least one), Monthly (a day 1–31), each with a time (→ `cron` `M H * * *`, `M H * * 1-5`, `M H * * d,d`, `M H D * *`), Once (a date and a time → `one_off` `runAt`); a plain-language summary with the next three runs ("Every weekday at 08:00" · "Next: Mon 08:00 · Tue 08:00 · Wed 08:00", from `schedulePreview`); "Times in <zone>" with a Change link to the timezone select; and a "Use a cron expression" link for anything else ("Back to simple" returns). A stored cron opens in the simple mode that writes back the very same expression, otherwise straight in cron mode, so opening and saving an existing schedule sends the same payload), **Results** (new chat each run, or one ongoing chat) and **Approvals** ([`ApprovalRadioList`](../../magenticx/agentic_ui/src/features/automations/components/automations_parts/ApprovalRadioList.tsx): the four approval modes as a radio list, none chosen for a new schedule). A step's number fills in once it is complete and takes the error colour when a submit found a problem in it. The header and the footer (Cancel, Create schedule / Save) stay put while the steps scroll.
  - After a create the new row scrolls into view and pulses once. Opening a task's result and closing the page are `navigate(...)` calls, so browser back/forward work.
- Deep links: `/automations?view=workflows` opens the Workflows area; `/automations?agent=<id>` (an agent's **Schedule it**) and `/automations?template=<id>` open the New schedule panel on that agent / from that template; each parameter is dropped once used. The old **`/tasks`** URL redirects to `/automations` with its query string kept ([`pages/LegacyTasksRedirect.tsx`](../../magenticx/agentic_ui/src/pages/LegacyTasksRedirect.tsx)), for one release.

Tasks are fetched fresh (not cached in the IndexedDB UI snapshot), so no snapshot-version bump was needed.

---

## Configuration

`SchedulerSettings` ([`core/settings.py`](../../magenticx/dialogue_bridge/core/settings.py)):

| Env var | Default | Purpose |
| --- | --- | --- |
| `SCHEDULER_ENABLED` | `true` | Run the loop (disable on a replica that serves traffic only) |
| `SCHEDULER_POLL_INTERVAL_SECONDS` | `30` | Tick cadence |
| `SCHEDULER_CLAIM_BATCH_SIZE` | `10` | Max due tasks claimed per tick |
| `SCHEDULER_RUN_TIMEOUT_SECONDS` | `600` | Watchdog: cancel a run that worked longer than this; waiting for its user does not count |
| `SCHEDULER_WAIT_TIMEOUT_SECONDS` | `43200` (≥ 60) | Watchdog: cancel a run that waited for its user longer than this, or until the schedule's next run |
| `SCHEDULER_MAX_TASKS_PER_USER` | `50` | Per-user task cap |
| `SCHEDULER_MIN_INTERVAL_SECONDS` | `300` | Floor on recurring cadence, interval or cron |
| `SCHEDULER_MISSED_GRACE_SECONDS` | `300` (30–86400) | Workflow schedules with `missed: skip`: a slot later than this fires nothing |
| `SCHEDULER_FIRE_CLAIM_TIMEOUT_SECONDS` | `120` (≥ 30) | Sweeper: a claim not started this long after it was handed out is re-fired |
| `SCHEDULER_FIRE_MAX_ATTEMPTS` | `3` (1–10) | Attempts per claim (the claim counts as the first) before `abandoned` |
| `SCHEDULER_DRAIN_TIMEOUT_SECONDS` | `20` (1–120) | Shutdown drain: how long `stop()` waits for the claimed fires; keep it well under the service's `stop_grace_period` |
| `SCHEDULER_FIRE_RETENTION_DAYS` | `30` (≥ 1) | Ledger retention for `done` rows |
| `SCHEDULER_FIRE_FAILURE_RETENTION_DAYS` | `90` (≥ 1) | Ledger retention for `failed` / `abandoned` rows |

The same loop also fires **workflow schedules** (a workflow whose start node is `trigger.schedule`, plan 38 §3.9): `Scheduler._tick` calls `engine/automation/workflow_schedules.run_due_workflow_schedules()` after the tasks, with the same poll interval, claim batch, enabled switch, interval floor, firing ledger, sweeper and drain. They live in their own table (`workflow_schedules`), never in `scheduled_tasks`, so they never appear in this list or its API; they are edited in the workflow builder. A workflow's schedule follows its **live** version only (plan 50 R5): it is re-synced on **Publish**, never on a draft save or a restore, and a workflow never published has none; a fire re-reads the live spec. See [workflows](workflows.md#schedules--triggerschedule).

---

## Limitations

- **The phone** is told when a run ends or waits and its person is in none of the schedule's chats, and when a fire could not start, unless Settings → Notifications → Schedules (for what waits: Questions and approvals) or the task's "Notify me" (`scheduled_tasks.notify`) is off: [notifications](./notifications.md). No email.
- **Single replica.** The scheduler and `InferenceRunManager` both assume one bridge replica.
- **Tools are the agent's, not the task's.** A task carries no tool list. Every fire runs with the agent's declared tools plus or minus the owner's per-(user, agent) choices (the agent's page → Tools) — the same resolution an interactive run uses. To change a scheduled agent's tools, change them there; there is no per-task tool picker.
