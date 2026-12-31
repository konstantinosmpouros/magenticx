# Conversation Management

A conversation is the top-level container for every chat session — it owns a message tree, belongs to one user, remembers the agent last used in it, and carries metadata for sidebar display, privacy, pinning, archiving, sharing, and reporting. The message tree is a self-referencing structure (each message has a `parent_message_id`) that supports branching: editing a user message or retrying an AI response creates a sibling rather than overwriting the existing row. All CRUD, branching, sharing, and export operations are served by the dialogue bridge; the UI aggregates state across the sidebar's Pinned and Chats sections and the archived and shared lists.

---

## Client-side routing — the URL is the source of truth

The browser URL decides which view is shown. `App.tsx` is a **layout route**: a persistent `WorkspaceShell` ([app/WorkspaceShell.tsx](../../magenticx/agentic_ui/src/app/WorkspaceShell.tsx)) wraps an `<Outlet/>` and **never unmounts** across the chat routes; only the routed view inside it changes:

| Route | View (in the shell's `<Outlet/>`) |
| --- | --- |
| `/` | [`ChatView`](../../magenticx/agentic_ui/src/pages/ChatView.tsx) — empty **new-chat** state |
| `/c/:conversationId` | `ChatView` — that conversation |
| `/automations` | [`AutomationsView`](../../magenticx/agentic_ui/src/pages/AutomationsView.tsx) — the Automations page (scheduled tasks; see [scheduled-tasks.md](scheduled-tasks.md)). The old `/tasks` redirects here, query kept |
| `/login`, `/share/:token`, … | their own pages |

The shell's workspace logic lives in the `useChatWorkspace` hook; shared state is in the Zustand `workspaceStore` and the per-render bundle is read by the views via `useChatWorkspaceContext()` (see [architecture/overview.md](../architecture/overview.md#state-architecture--routing)). `SharedConvPage` renders `<ChatShell><ChatView/></ChatShell>` directly for full shared conversations.

**One generation-guarded effect in `useChatWorkspace` keyed on `useParams().conversationId` owns all conversation loading.** It is intentionally never blocked:

- Every navigation bumps a `loadGenRef` counter; a slower, superseded `getConversationDetail` fetch drops its own result (`gen !== loadGenRef.current`). Rapid `A→B→C` switching always converges to the last route — there is **no `if (loadingConversation) return` guard** (that guard, plus the old click-handler `setTimeout` choreography, was the bug that made mid-animation switches silently stall).
- No `:conversationId` (`/` or `/automations`) → conversation-scoped state is erased synchronously (no timers). Leaving a conversation fully clears it; **Back re-fetches** from the route.
- Selecting a sidebar row, New chat, fork, and open-task-result are all just `navigate(...)` calls; the effect reacts. Browser **back/forward work for free**.
- A conversation created from `/` (first message sent) is promoted into the URL by a small effect (`navigate('/c/:id', { replace:true })`); the load effect short-circuits (id already current) instead of refetching.
- **Voice mode is URL-less** — in-component state on whatever conversation is current; it is force-closed on every navigation (see [voice-mode.md](voice-mode.md)).
- Background inference runs are **not** stopped on navigation (they persist in `useInferenceRuns`, keyed by conversation id); returning to `/c/:id` reattaches the live run via the branch-snap below.

There is no `lastConversationId` auto-resume any more — refreshing on `/c/:id` resumes that conversation because the URL carries it; the bare `/` always loads empty.

---

## Services Involved

```mermaid
flowchart LR
    Browser["Browser"]
    Bridge["dialogue_bridge<br/>(:8002)"]
    PG["Postgres"]
    Agents["agents service<br/>(:8003)"]

    Browser -->|"REST + CSRF"| Bridge
    Bridge -->|"SQLAlchemy async"| PG
    Bridge -->|"POST /titles/generate"| Agents
    Bridge -->|"POST /suggestions/generate"| Agents
    Bridge -->|"reap · files/copy · sources/copy"| Agents
```

---

## Full Sequence — Send Message (Existing Conversation)

```mermaid
sequenceDiagram
    participant Browser
    participant Bridge as dialogue_bridge
    participant PG as Postgres

    Browser->>Bridge: POST /v1/inference/runs/{userId}/start {mode:"send", message, parentMessageId, messagePath}
    Bridge->>PG: Validate conversation ownership and message path
    Bridge->>PG: INSERT user message + attachments + blobs
    Bridge->>PG: INSERT AI placeholder (streaming_status="queued", streaming_message_path)
    Bridge->>PG: UPDATE conversations (active_assistant_message_id)
    Bridge-->>Browser: {detail, summary, run, message}
    Note over Browser,Bridge: inference stream begins (see inference-streaming.md)
```

---

## Phase 1 — Conversation Creation

Normal chat starts are owned by the inference endpoint. For `mode: "new"`, the bridge creates the conversation, first user message, AI placeholder, and inference run in one committed flow, then returns hydrated conversation state.

```mermaid
flowchart TD
    A["handleSendMessage()<br/>messages.length === 0"] --> B["POST /api/v1/inference/runs/{userId}/start<br/>mode=new"]
    B --> C["Bridge: fetch agent by agentId"]
    C --> C2["require_run_models()<br/>a provider not active → 409 / 428, nothing written"]
    C2 --> D{title in payload?}
    D -->|No| H["fallback for now: message preview or agent name"]
    D -->|Yes| F["use provided title"]
    F & H --> J["init_conv() — INSERT conversation + first message"]
    J --> K["create AI placeholder (streaming_status='queued')"]
    K --> L["Return InferenceStartResponse<br/>{detail, summary, run, message}"]
    K --> E["title_in_background(): generate_conversation_title()<br/>agents POST /titles/generate → UPDATE title over the fallback"]
```

**Request shape:**

```json
{
  "mode": "new",
  "agentId": "...",
  "isPrivate": false,
  "title": null,
  "message": {
    "sender": "user",
    "type": "text",
    "content": "Hello",
    "parentMessageId": null,
    "attachments": []
  }
}
```

**Models first** — before anything is written (and before the title call spends anything), `model_availability.require_run_models` checks that every model the agent tree uses is on an active provider of the user's; otherwise the start is refused with the plan 47 `409 provider_inactive` / `provider_key_invalid` or `428 provider_key_missing`.

**Title generation** — `resolve_conversation_title()` (`engine/conversations/titles.py`) keeps a title given in the payload; otherwise `generate_conversation_title()` calls the agents service `POST /titles/generate` with the first message content, on the agent's **own effective main model** (the user's `main` override, else the default) and that provider's key alone (plan 47 §3.6). The agents service runs it at the lowest effort the model lists (`harness/models/side_calls.py`) and answers `204` when it has no key for the model's provider. A side call: any miss (no main model, the provider not active, the agents service unavailable, too few usable candidates) falls back to the first 40 characters of the message (whitespace collapsed) → agent name → `"New conversation"`; it never fails the start.

**A conversation started by a run opens under the fallback title** (`_create_new_conversation_start`, `fallback_title()`), so the agent starts answering without waiting for the title call. Once the start commits, `title_in_background()` generates the title and writes it — only over the fallback, so a rename made meanwhile stays. The run's terminal frame waits up to `TITLE_SETTLE_SECONDS` (5 s) for it (`settle_pending_title()` in `build_run_event_payload`), so its conversation summary carries the generated title to the sidebar. `POST /v1/conversations/{uid}` (create without a run) still resolves the title before answering.

**`agent_name` denormalization** — the agent's label is stored directly on the `ConversationTable` row (and on each AI message). This survives agent renames/deactivation: messages always show the name the user saw at the time.

**Per-message agent** — the agent is chosen per message, not per conversation. Each AI message records the agent that produced it (`messages.agent_id` + `agent_name`) and renders that agent's name + icon in its action bar, so a single conversation can mix agents. `conversations.agent_id` is a last-used pointer (updated to each new run's agent) used for the sidebar/header default and to seed the header picker on conversation switch. Switching the header agent picker no longer clears the chat — it sets the agent the next message goes to, in the same conversation. Forking clones each message's `agent_id`/`agent_name`, preserving mixed-agent threads. See [inference-streaming.md](inference-streaming.md) for how each run resolves its agent (`new`/`send`/`edit`/`retry` all use the selected agent; an `edit`/`retry` without one — a queued start, an older client — inherits the original branch's agent). The answer's **Try again** reads **Try again with <agent>** when the header picker holds another agent than the one that wrote it.

**Response** — the bridge returns both `ConversationDetail` (full message list, used to populate the chat view immediately) and `ConversationSummary` (sidebar entry). The frontend appends the summary to the top of the conversation list and sorts by `updated_at DESC`.

---

## Phase 2 — Message Threading and Branching

Every message in a conversation is connected to its predecessor via `parent_message_id`. The root message has `parent_message_id = NULL`. The full history is a tree, not a list; the UI maintains a `branchSelections` map (`parentId → child index`) to track which branch is visible at each fork point.

### Adding a Message

`POST /v1/messages/{user_id}/{conversation_id}` — `init_message()` validates that `parent_message_id` (if provided) belongs to the same conversation, inserts the row, then updates `last_message_preview` and `last_message_at` on the conversation.

**Attachments** — each `AttachmentIn` becomes an `AttachmentTable` row linked to the message. Binary data is stored in a separate `BlobTable` row (`LargeBinary` column). Images are base64-encoded into the response payload so the UI can render them inline without a separate fetch.

### Editing a User Message

A click (or Enter) on the user's own bubble opens it for editing, as does the pencil in its action bar; a click that ends a text selection, or lands on a link, does not. The bubble glides to full width (a Framer Motion `layout` animation measured only when the edit state flips, with the content moving by position so it never stretches; off under reduced motion) and becomes a small editor: the text box grows with its text, Enter sends, Shift+Enter adds a line, Esc cancels, and an empty draft cannot be sent (`ChatMessage.tsx`, `message_parts/Content.tsx`). Read-only views (a shared conversation) have no click-to-edit.

The editor holds the message's files too (`message_parts/EditAttachmentStrip.tsx`): it opens with every upload the message carried, each with a remove button, and its **+** button adds new files (the same size checks as a send). The agent's own files are not offered — they are not the user's to resend.

When a user edits a message, the UI does not `PATCH` the existing row. Instead it calls the backend-owned inference start endpoint with `mode: "edit"`:

1. The payload includes `conversationId`, `targetMessageId`, the edited user `message` (new files in `message.attachments`, as on a send), and `keepAttachmentIds` — the edited message's uploads to carry over. The field is accepted on an edit only; an empty list keeps none.
2. The bridge validates that `targetMessageId` is a user message in the conversation, and that every kept id is an upload of that very message (anything else is a 400). Kept and new files together stay within one message's count and size limits.
3. The bridge creates a sibling user message under the original parent, and gives it its own copy of each kept upload (`copy_uploads`: a new attachment row and blob, the same hash and `/conversation/input/` name). A copy, because a blob goes with its attachment: deleting the old branch must not take the new one's file. A file the user removed stays on the old branch only. The agent's `/conversation/input/` folder lists only the uploads on its own branch ([attachments § Uploads](attachments.md#uploads--conversationinput-no-copy)), so the agent on the new branch cannot open a removed file. The files the agent writes (`/conversation/`, `/large_tool_results/`, `/conversation_history/`, and the canvas documents with their versions, comments and suggestions) are kept per branch too: `fork_from` carries the answers up to the fork point (`answers_up_to`), and the agents service gives the new branch each file as the latest of those answers wrote it, before anything of the run reads the branch (`copy_branch_files` in `harness/checkpointer/fork.py`). The branch's scratch files (`branch_scratch_files`, everything outside the mounted routes) are cut the same way, from their own write log (`branch_scratch_writes`, `copy_branch_scratch`). So an edit of the last message leaves behind every file the replaced answer wrote.
4. The same transaction creates the AI placeholder and queued run under that new user message.
5. The UI hydrates from the returned `detail`, `summary`, `run`, and `message`.

The original message is preserved. The user can navigate between branches using the branch selector arrows in the UI.

### Retrying an AI Response

`handleRetryAiMessage(message)` calls the inference start endpoint with `mode: "retry"` and the AI `targetMessageId`. The bridge validates that the target is an AI message, uses its parent user message as the run parent, and creates only a new AI placeholder sibling plus the run. No new user message is created for retry.

### One Action Bar per Answer

An orchestrator that starts background tasks answers in several runs: its reply, then one more reply each time a task finishes (the wake-up, parented on a hidden `task_notification` row). Each run stays its own message in the tree, but the chat treats them as one **answer group** (`features/chat/lib/answerGroups.ts`: consecutive AI messages with only task notices between them) and shows a single action bar, on the group's last message. Its actions target the right member:

| Action | Target | Why |
| --- | --- | --- |
| Try again | the group's **first** message | Regenerates the whole answer from the user's message; the old answer, notices included, stays on the previous branch. Retrying a later member would redo only the part after the previous task finished |
| Fork | the **last** message | The fork copies the path up to it, so every part of the answer is kept |
| Copy | every member, joined | The answer reads as one text |
| Like / dislike, read aloud, report | the last message | The final answer, after every task |
| Branch switcher | the first message's siblings | The alternatives a Try again created |

Earlier members show nothing under their text; their background tasks stay visible in the task tree inside the message.

### Branches and Durable Checkpoint Threads

Each branch is backed by its own durable LangGraph checkpoint thread in the agents-service `agent_runtime` database, recorded on the AI message as `checkpoint_thread_id`. `create_inference_run_record(mode=...)` allocates the thread per mode:

- **`send`** — inherits the leaf AI message's `checkpoint_thread_id` (the nearest committed AI ancestor), so a continuation resumes the same branch's durable state.
- **`new`** — mints a fresh thread (a brand-new conversation has no committed checkpoint).
- **`edit` / `retry`** — mint a **fresh** thread and **copy-on-fork**: the stream config carries `fork_from: {thread_id, checkpoint_id}` pointing at the parent branch's committed checkpoint, and the agents `/stream` endpoint seeds the new thread from that checkpoint (`seed_thread_from_checkpoint`) before running. The new branch starts from the parent's state but never mutates it.

A branch with no committed checkpoint yet (new conversation, pre-migration branch, `shared_continue`, or a never-committed fork target) takes the full-history cold-seed path on its next turn, then becomes checkpoint-backed once the run commits its `checkpoint_id`. See [inference-streaming.md](inference-streaming.md) for the delta-vs-seed payload decision and the `CHECKPOINT_COMMITTED` capture-back.

### Compaction on an Answer

The **Compact** button in the context panel, opened from the ring under the composer (or `/compact`) compacts the conversation after the visible branch's latest answer (plan 34). Nothing is added to the tree: the compaction is recorded on that answer (`messages.compaction`) and its `checkpoint_id` moves to the compacted head, so a `send` after it resumes from the compacted state, an edit of a later message forks from it, and a retry of the compacted answer forks from the answer before it (without the compaction). Edit/retry forks of a branch an automatic compaction already compacted keep it too. Undo restores the previous head while nothing was sent after it. See [context-compaction.md](context-compaction.md).

### Branch Selection vs Active Runs

A run lives on a specific path through the message tree — `MessageTable.streaming_message_path` records the root-to-running-AI-message lineage, exposed to the frontend as `InferenceRun.messagePath`. When the user re-enters a conversation that has an active run, the run's branch may not be the default branch (e.g., they retried an AI message, putting the streaming reply on a sibling), so the default `branchSelections` (index 0 at every fork) would hide the running message.

`useInferenceRuns.deriveBranchSelectionsForActiveRun(detail)` walks `run.messagePath` against the fetched `messages` list and returns the `{parentId → childIndex}` map that puts the running message on the visible path. One effect in [`useActiveRunBranchSnap.ts`](../../magenticx/agentic_ui/src/features/chat/hooks/useActiveRunBranchSnap.ts) owns both the reset on a conversation change and every snap, so a reset can never clobber a fresh snap. On entering a conversation, once its messages are in, the branch is chosen in this order:

| Priority | Branch shown | Source |
| --- | --- | --- |
| 0 | A link to one message (`?message=<id>`, the Artifacts page's "Open in chat"): the branch that holds it; an active run does not move it | `branchSelectionsForMessage(deepLinkMessageId)` |
| 1 | A reload of the tab: the branch the user was reading before it (first conversation after the reload only) | `loadBranchSelections` (sessionStorage `mx.branch.<conversationId>`), reconciled against the current tree |
| 2 | An active run: that run's branch | `deriveBranchSelectionsForActiveRun` |
| 3 | Background tasks still working: the branch of the answer that started the latest of them | `branchSelectionsForMessage(activeTaskMessageId)` |
| 4 | The branch last read in this tab, else the default (index 0 at every fork) | `loadBranchSelections`, else `{}` |

On a refresh the detail can arrive before `getActiveInferenceRuns` has filled `runsByConversation`; a later pass then snaps once the run appears (2 outranks 3 and 4, never a restored reload branch). `snappedRunIdRef` makes the snap fire exactly once per run id, so the user can navigate branches manually without being snapped back, and a brand-new run (the next user turn) gets its own one-time snap. Every change of `branchSelections` is saved per conversation (`saveBranchSelections`; never for a shared view), and storage that is missing or throws just falls back to the default branch (`features/chat/lib/branchMemory.ts`). When the linked conversation is already open (no entry), `useMessageDeepLink` selects the linked message's branch itself before scrolling to it.

---

## Phase 3 — Conversation Lifecycle Operations

### Archive and Unarchive

Archiving is a soft-delete — the conversation is hidden from the default list but not deleted. The bridge sets `is_archived=True` and `archived_at=now()` (unarchive reverses this). The archived ones are listed on their own page, Settings → Data controls → Archived chats ([below](#archived-chats-and-shared-links)).

**Auto-archive.** Once a day the bridge archives every user's chats with nothing new in them for longer than that user chose (Settings → Data controls: never, or after 1, 3 or 6 months; 1 until they choose). One background loop for everybody (`run_auto_archive`, at boot and every 24 hours) sends one `UPDATE`; there is no job per user, and running it twice changes nothing.

- **The clock is `updated_at`**: a new message, a rename or an unarchive counts as use; opening a chat only to read it does not. A month is 30 days.
- **Left alone:** pinned, private and trial chats, one with an answer running or messages waiting in its queue, and one that an active or paused scheduled task belongs to.
- **Archiving is not activity:** `updated_at` and `last_message_at` keep their values.
- **Groups make no difference:** a chat in a group goes like any other, and comes back to its group when unarchived.
- **Several bridge processes** may run a pass at the same time without harm: the second one finds nothing left.

### Pin and Unpin

`PATCH /{user_id}/{conversation_id}/pin` and `/unpin` move a conversation between the sidebar's **Pinned** section and its [group](#groups) or **Recent**. The bridge sets `is_pinned` and `pinned_at` (unpin clears both); both endpoints return the refreshed `ConversationSummary` and require the CSRF token.

- **Pinning is not activity.** The flag is written with a Core `UPDATE` that sets `updated_at` to itself, so the ORM's `onupdate=now()` never fires: an unpinned conversation goes back to its place by recency instead of jumping to the top.
- **Idempotent.** Pinning a pinned conversation changes nothing, so a repeated pin keeps its place.
- **Only sidebar conversations can be pinned.** A private or archived conversation gets `409`.
- **Capped per user** at `MAX_PINNED_CONVERSATIONS` (default 30, at most 100) — `409` with "You can pin up to N conversations". The check takes a row lock on the user's `users` row, so two concurrent pins cannot both slip under the cap. The cap is what lets the UI load every pin in one request.
- **Archiving clears the pin**, and unarchiving does not restore it. A fork starts unpinned.

### Groups

A user's own sections of the sidebar, between Pinned and Recent, for conversations and workflows. `engine/conversations/groups.py` owns the rules; the routes are `/v1/conversation-groups/{user_id}` (every write needs the CSRF token; anything of somebody else is a `404`).

| Route | What |
| --- | --- |
| `GET /{user_id}` | The groups in order, each with the ids of its workflows (`workflowIds`) |
| `GET /{user_id}/conversations` | A page of the conversations in any group, newest first, each with its `groupId` |
| `POST /{user_id}` `{name}` | A new group, above the others. `409` past `MAX_CONVERSATION_GROUPS` (50) |
| `PATCH /{user_id}/{group_id}` `{name}`, `DELETE …` `?withConversations=true` | Rename; delete, or delete with its conversations |
| `PUT /{user_id}/order` `{groupIds}` | The order. An unknown id is passed over, a group not named goes on top |
| `PUT /{user_id}/conversations/{conversation_id}` `{groupId}` | Into a group, or out of it (`null`); answers with the row |
| `PUT /{user_id}/workflows/{workflow_id}` `{groupId}` | The same for a workflow; the agents service says whose it is |

- **One group at most.** A conversation's group is a column of its own row (`conversations.group_id`), a workflow's a row keyed by the workflow (`conversation_group_workflows`, no foreign key: its definition is in the agents service's database).
- **A pin wins.** A pinned conversation shows under Pinned and keeps its group, where it goes back when unpinned.
- **Nested ones follow their parent** and have no group of their own (`409`); neither have private ones. An archived one keeps its group but cannot be moved.
- **Deleting a group deletes nothing in it:** its conversations and workflows go back to Recent. With `withConversations` the conversations the sidebar shows in it are deleted for good, in the same transaction, and those nested under them; pinned and archived ones and workflows stay. `409`, with nothing deleted, while one of them is writing an answer. What the agents service holds of them goes after the answer (`drain_all_runtime_reaps`).
- **Moving is not activity:** `updated_at` and `last_message_at` keep their values.
- **Other screens.** A moved conversation is told as its row, and every other change as the whole list of groups (`{"type": "conversation_groups", "groups": […]}`), on the stream [their list already follows](inference-streaming.md#the-list-is-live-too).
- **Older clients** (a mobile app from before groups) see no difference: `GET /v1/conversations/{user_id}` still has every unpinned conversation. A client that shows groups asks for `?ungrouped=true` and reads the grouped ones apart, so an old one is in its group before Recent gets that far. The ones a schedule made are left out of Recent the same way, with `?unscheduled=true` ([scheduled-tasks](scheduled-tasks.md#its-conversations-in-the-lists)).

### Unread

A conversation with an answer its person has not seen wears a dot at the end of its row and a bolder title, the same on every device: the mark is `conversations.is_unread`, in every summary as `isUnread`.

| What | The mark |
| --- | --- |
| An answer ends, well or badly (`_finish_run`), also one of a schedule | On |
| An answer the person stopped | Stays as it was: they were there |
| A screen has the conversation in front | Off: `POST /v1/notifications/{user}/seen`, the same word that keeps the phone quiet ([notifications § Phase 3](notifications.md#phase-3-told-at-once-or-only-when-nobody-is-reading)) |
| **Mark as unread / Mark as read** in the row's menu | `PATCH /{user_id}/{conversation_id}/unread` and `/read` (CSRF, the refreshed summary back) |

- **Not activity.** As with a pin, `updated_at` keeps its value, so the row keeps its place.
- **On the screen that is open** the row changes at once: the end of an answer brings its summary, and `useSeenOnScreen` takes the mark off its own row without waiting. Every other screen of theirs hears it live ([the list is live too](inference-streaming.md#the-list-is-live-too)).
- **While an answer is being written** the row has its spinner and no mark.
- **A folded parent** wears the mark of a nested conversation it hides.

### Save a private chat

`PATCH /{user_id}/{conversation_id}/visibility { "isPrivate": false }` turns a private conversation into a normal one ("Save chat" in the header). Same auth, ownership (`404` for another user's conversation) and CSRF as the other lifecycle PATCHes; returns the refreshed `ConversationSummary`.

- **One-way.** `isPrivate: true` is rejected (`422`); saving a conversation that is not private is `409` (the UI treats a `409` as already saved).
- **It joins the lists.** `is_private` becomes false and `updated_at` moves to now, so it lands at the top of Recent with its title, and from then on is in search, suggestions and the Usage list (all filter `is_private`).
- **Its messages are queued for memory.** While private, the embedding sweeper marked them checked without a vector. Saving clears `embedding_checked_at` on all of them (their own `updated_at` untouched), so the sweeper's next passes embed them like any other conversation's ([`save_private_conversation`](../../magenticx/dialogue_bridge/engine/conversations/conversations.py)).

### Rename

`PATCH /{user_id}/{conversation_id}/title { title }` — updates the `title` column. The frontend mirrors the rename into the open conversation detail view without a full refetch and re-sorts the sidebar.

### Retitle from the branch

`POST /{user_id}/{conversation_id}/title/generate { leafMessageId }` (CSRF, `title_generate_rate_limit` — 10/min per user, owner only: someone else's conversation, a share or a trial is a 404) — `/rename` with no text. `engine/conversations/titles.py::retitle_conversation`:

1. **The branch.** From `leafMessageId` (the tip of the branch the user is viewing) up the `parent_message_id` links to the root, then reversed (`branch_messages`). Sibling branches are never read. An unknown leaf is a 404; a broken or cyclic chain is a 422.
2. **A bounded excerpt** (`branch_excerpt`): the first user message (what the conversation set out to do) plus the last `GENERATION_TITLE_BRANCH_TAIL_MESSAGES` (6) messages, each as `User: …` / `Assistant: …`, whitespace collapsed and capped at `GENERATION_TITLE_BRANCH_MESSAGE_MAX_CHARS` (1500); the oldest of the tail are dropped until the whole fits `GENERATION_TITLE_BRANCH_MAX_CHARS` (8000), and `[…]` marks a gap. Task notifications are left out; a files-only message names its files. Nothing to read → `422 nothing_to_title`.
3. **The model.** The conversation agent's effective main model for this user (`model_availability.main_model_spec`: their `main` override, else the default). Its provider must be active — otherwise the plan 47 `409 provider_inactive` / `provider_key_invalid` (or `428 provider_key_missing`), the shape the composer's provider banner reads; no other provider is ever tried. No main model → `422 model_unavailable`.
4. **The call.** The same `POST /titles/generate` as the first title (same prompt, same candidate cleaning, one candidate picked at random), with the excerpt as the user input, `model` in the body and only that provider's key. A key the provider rejects marks it `broken` and answers `409 provider_key_invalid`; any other failure is `502`.
5. **Saved like a rename.** The `title` column (`updated_at` moves with it) and the `conversation_renamed` log event (`source="generated"`); the response is the `ConversationSummary`, as for `PATCH …/title`.

### Where we left off

Opening a conversation whose last message is a day old or more shows one or two sentences of where it was left, said by the agent's companion on the tray over the composer (`RecapCard` in a `ComposerNote`, state in `useRecap`).

- **When.** One already kept comes with the conversation (`MessageOut.recap`: `null` none written, `""` closed) and shows at once, without a request. Only when there is none the UI asks for it, once per opening, after a second and a half in the conversation (passing by costs nothing), for the branch the conversation opens on: `POST /{user_id}/{conversation_id}/recap { leafMessageId }` (CSRF, owner only, `side_question_rate_limit`). It does not ask for a private chat, while an answer is being written, or when the last message is younger than 24 hours. The bridge decides again (`engine/conversations/recap.py`) and also skips a conversation under 1,500 characters, which is as quick to read as a recap.
- **What it costs.** One side call on the user's own key: a fixed question about the last 24,000 characters of the branch, answered by the conversation agent's main model at its lowest effort (`POST /side-questions/answer`). It runs outside the agent: no graph, no LangGraph thread, no checkpoint. The text is kept in `messages.recap` of the message it follows, so opening the conversation again, however long after, shows it without a call; a new one is written only after new messages and another day.
- **Left before it is written.** Opening another conversation or going on with this one drops the request, and the model call stops with it: `while_connected` (`core/http/disconnect.py`, in the bridge and in agents) cancels the work of a request whose caller hung up. What the model had already read is still billed by the provider. Nothing is kept, so the next opening asks again.
- **When it goes.** With a new last message on screen (a message, a retry, an edit, another branch), or when an answer starts. Its ✕ or Escape closes it for good on every device: `DELETE …/recap/{message_id}` writes an empty `messages.recap`.
- **Nobody asked for it, so it never fails:** a provider that is off or a failed call answers `{"recap": null}` and nothing is shown.

### Delete

`DELETE /{user_id}/{conversation_id}` — the foreign-key cascade removes the messages and their attachments, and the `trg_attachments_delete_blob` trigger (migration `0030`) removes each attachment's blob. The cascade alone never reached the blobs — the key points from the attachment to the blob — so until `0030` every deleted conversation left its files behind (see [database-schema](../architecture/database-schema.md), `blobs`). The bridge does not implement soft-delete for conversations: deletion is permanent and immediate.

**Runtime reap (plan 36).** Conversation delete is the *only* time the agents service's state for a conversation goes — its durable checkpoint threads, its files (`agent_runtime.conversation_files`, see [attachments.md](attachments.md)) and its citation sources (`agent_runtime.conversation_sources`, plan 42); there is no time-based sweep. In the delete's own transaction the bridge writes a `pending_runtime_reaps` row (`engine/conversations/runtime_reaps.py`) with the distinct `checkpoint_thread_id`s of the conversation's messages; after the commit it sends `POST /users/{user_id}/conversations/{conversation_id}/reap {thread_ids}` — **by conversation id, no agent lookup**, so a deactivated or deleted agent can no longer leave orphans — then `DELETE /users/{user_id}/conversations/{conversation_id}/sources` (a 404 — an agents service without the sources route — counts as done), and deletes the row once the agents service confirms both. A failure (agents down → 503 or a connection error) keeps the row (`attempts`, `last_error`); the outbox is drained again after the next delete and when the bridge starts. The delete itself never waits on it.

### Report

`POST /{user_id}/{conversation_id}/report { messageId?, reason, details? }` — at most one report per conversation is allowed (enforced by `uq_conversation_reports_conversation_id`). A second report attempt returns `409 CONFLICT`. The bridge sets `is_reported=True` and `reported_at=now()` on the conversation row.

| Field | Constraint |
| --- | --- |
| `reason` | Required, max 120 characters (truncated by Pydantic) |
| `details` | Optional, max 2000 characters (truncated by Pydantic) |
| `messageId` | Optional; if provided, validated to belong to this conversation |

---

## Phase 4 — Forking

Forking clones the branch ending at a selected AI message into a new standalone conversation.

```mermaid
flowchart TD
    A["User selects 'Fork' on AI message"] --> B["POST /api/v1/conversations/{userId}/{convId}/fork<br/>{messageId}"]
    B --> C["Bridge: build_message_lineage(messageId)<br/>— validate AI message, no cycles, not empty"]
    C --> D["clone_branch_to_conversation()<br/>— deep copy: conv + messages + attachments + blobs"]
    D --> E["New ConversationTable row<br/>forked_parent_id, forked_message_id set"]
    E --> F["All messages get new IDs<br/>parent chain preserved"]
    F --> G["Return ConversationSummary of fork"]
    G --> H["Frontend: fetch full detail<br/>Open forked conversation"]
```

`build_message_lineage()` walks the `parent_message_id` chain from the target message back to the root, collecting the branch. It validates that the target is an AI message with content (an answer stopped before it wrote anything is refused with 400, and the UI greys out its **Fork** item) and that the chain contains no cycles.

The messages the user sent while an answer ran (`kind='interjection'`, steering) hang off that answer outside the tree the lineage walks, so `clone_branch_to_conversation()` fetches them separately (`interjections_by_answer`) and copies each onto its copied answer; without that the fork would lose them and its history would no longer match the answers.

`clone_branch_to_conversation()` deep-copies every message in the lineage with fresh UUIDs. Attachment and blob rows are also deep-copied (`workspace_name` included, so the fork's history still names its uploads). After the commit the bridge asks the agents service to copy the source's **agent files** (`POST /users/{uid}/conversations/{src}/files/copy`): only path rows are copied — they name the same encrypted blobs — so a fork costs no bytes, and deleting either conversation leaves the other's files intact. A failed copy is logged; the fork still works, without the files. Alongside it (concurrently) the bridge copies the source's **citation sources** (plan 42, `POST /users/{uid}/conversations/{src}/sources/copy`, `copy_conversation_sources`), so the `[src:ID]` markers in the copied answers keep resolving in the fork; best-effort the same way — without them the fork's citations just don't render.

The fork's `forked_parent_id` and `forked_message_id` columns record the origin for audit purposes but are not used for data access (SET NULL on parent deletion).

---

## Nested conversations

A conversation can have others nested under it. `/btw <question>` ([slash-commands](slash-commands.md#the-composer)) opens one; `engine/conversations/nested.py` owns the rules.

- **Start.** `POST /v1/inference/runs/{user_id}/start` with `mode: "new"` and `nestedIn: {conversationId, messageId}`: the conversation it is nested under and the message it is opened at (also one still being written). `404` when it is not the user's or does not hold the message, `409` when it is itself nested (one level only), `422` with any other mode. The columns are `conversations.nested_parent_id` and `nested_message_id` (migration `0095`).
- **What it knows.** The parent's branch up to that message. Nothing is copied into its own messages, and the UI shows only those: `parent_history` puts the parent's branch, and a line saying where it ends, in front of the first run's full history (`full_seed`); from then on the agent's checkpoint holds it. An answer still being written is given as far as it is: its text and its own tool calls, never its thoughts. What is said in the parent later is not seen, and the parent never sees the nested one.
- **Files.** The parent's workspace files and citation sources are copied, as for a fork; its uploads are read from its own rows (`inputs.py`), and a new upload never takes one of their names.
- **Taken from the parent.** Privacy (whatever the request says) and approval mode.
- **It follows its parent.** Deleting the parent deletes the nested ones (each with its own runtime reap). Archiving it hides them, also from search; saving a private one saves them; unarchiving a nested one brings its parent back too. A message in a nested one moves the parent up the list and counts as use for auto-archive, which looks only at parents. A nested one can be renamed, archived, shared, reported and deleted by itself, but not pinned or saved apart (`409`). A fork of it stays under the same parent.
- **Lists.** `GET /{user_id}` and `/pinned` return only top-level conversations, each with `nested` (oldest first, archived ones left out, outside the page's size). Summary and detail carry `nestedParentId`.
- **UI.** `transformSidebarRows` flattens a page: the store holds one flat list, so every update reaches a nested row like any other, and only the sidebar groups them (`nestedParentId`): under the parent, indented, on a curved line (`NestedLine` in `ConversationRow`). The chevron after the parent's title folds them (remembered per browser, `sidebarStorage.ts`); opening one unfolds its parent. In a nested conversation the header has a button with the parent's title that goes back to it.

### Asking about a part of an answer

Text selected inside one answer brings a small bar over it (`AnswerSelectionBar`, our popover with the selection as its anchor; `useAnswerSelection` says when): **Quote** and **Ask in a side chat**. Both put the passage over the composer's text (`quote` in `workspaceStore`: `{text, aside}`), and nothing is sent until the user asks.

- **How it travels.** As a Markdown quote in front of the question, in the message's own `content` (`withQuote` in `shared/lib/quote.ts`). No field, no column: the agent, a shared page, the PDF and the phone read it as it is. Without citation pills and buttons; over 2,000 characters only its start and its end go (`quoteEnds`), as the agent has the answer.
- **How it is shown.** A user message that opens with a quote draws it over the question, an arrow and a quieter text (`splitQuote`, `QuotedPassage`), as the composer does. A long one shows its start and its end, two or three lines, and does not open. Editing the message keeps it over the text, with an × to take it away. The rail and the queue show the question only.
- **In a side chat** the send becomes `handleAskAside`, the start of `/btw`, with the files and the command of the composer. Not offered in a conversation that is nested itself, or in a shared one not yet the user's. A quote also goes with a typed `/btw`.
- It is dropped when another conversation opens, and comes back when the send fails or the queued message is cancelled.

### A conversation the agent starts

An agent with `start_conversation(title, message)` opens a conversation nested under the one it is in, by the same rules as `/btw`: it knows what was said up to there, and it is the user's own to open, stop and write in. `engine/inference/started_conversations.py` owns it.

```mermaid
sequenceDiagram
    participant A as agent
    participant BR as bridge
    participant UI as agentic_ui
    A->>UI: approval card (by the approval mode)
    UI-->>A: Allow
    A->>BR: POST /v1/internal/conversations/{id}/start
    BR->>BR: nested conversation + its first run
    BR-->>UI: conversations frame {row, run}
    BR-->>A: started, and its answer goes on
    Note over BR: the new conversation comes to rest
    BR->>BR: notice row on the branch that started it, once
    BR->>A: wake-up with the result
```

- **Where.** Under the conversation it was started from. From a nested one it goes beside it, under the same parent, since there is one level.
- **Limits.** 3 for each message of the user, the answer's wake-ups included, in every approval mode. A conversation an agent opened cannot open more until the user writes in it.
- **The result.** When it is at rest (no answer running, nothing queued, no background task) its newest answer goes back once, as a `task_notification` row whose `task_notice` carries `conversation_id`, and wakes the first agent ([async-subagents](async-subagents.md)). `start_result_at` marks it sent. While the first conversation is busy it waits; the reconcile loop also looks for one left behind. The text says it comes from the system and is never the user's approval.
- **In the answer.** One row that always stays in view, with the title and where it stands (working, waiting for you, finished), read from the sidebar's own row; it opens the conversation. The notice row opens it too. In a shared view neither can be clicked.

### The agent tidies the conversations

`list_conversations` finds them by words, by agent (any that answered there), by days of last use or of creation in the user's time zone, by where they stand (`working`, `waiting` for the user, `unread`), pinned or nested, or archived. It gives titles, dates and the agent, never what was said. Which answers are paused on the user is known only to the run manager (`paused_run_ids`). `rename_conversations`, `pin_conversations` and `archive_conversations` (and their undoing) change up to 50 at a time, through `engine/conversations/manage.py`, which uses the same functions as the row's menu. Each conversation is named by id and present title; one that does not match, or that the change does not suit (a nested one cannot be pinned, the open one cannot be archived), is skipped with a reason the agent reads. Nothing deletes a conversation.

The screens with that conversation open follow at once through the `conversations` frame of its channel (`mergeChangedConversations` in `useScreenSync.ts`); any other hears each changed row on the person's own stream ([the list is live too](inference-streaming.md#the-list-is-live-too)).

## Phase 5 — Sharing and Export

### Creating a Share Link

`POST /{user_id}/{conversation_id}/share { messageId, mode, branchPath?, expiresAt? }` — builds a frozen JSON snapshot and stores it in `ConversationShareTable.snapshot_json`. The snapshot is independent of the live conversation; future edits do not affect it.

**Share modes:**

| Mode | Messages included |
| --- | --- |
| `"full"` | All messages on the visible branch (uses `branchPath` if provided, else the lineage to `messageId`) |
| `"branch"` | Full lineage from root to `messageId` |
| `"message"` | Only `messageId` plus its preceding user message (single exchange) |

```mermaid
flowchart TD
    A["POST /share {messageId, mode, branchPath?}"] --> B["build_message_lineage(messageId)"]
    B --> C["select_scoped_messages(mode, branchPath)"]
    C --> D["build_share_snapshot(conv, messages)"]
    D --> E["INSERT ConversationShareTable<br/>token=token_urlsafe(32), snapshot_json=..."]
    E --> F["Return ConversationShareResponse<br/>{token, shareUrl=/share/{token}, ...}"]
```

**Snapshot contents** — `build_share_snapshot()` produces a JSON object with:

- `title`, `shareMode`, agent metadata (`id`, `name`, `description`, `icon`, `version`, `isActive`)
- `messages[]` — each message with `id`, `parentMessageId`, `content`, `sender`, `type`, `liked`, timestamps, `thinking`, `plan`, `subagents`, `rawEvents`, `error`
- `attachments[]` per message — `id`, `name`, `mime`, `size`, `timestamp`, `data` (base64-encoded binary)

The share URL is `/share/{token}`. Accessing it calls `GET /v1/shared-conversations/{token}` which reads `snapshot_json` directly — no join to `conversations` or `messages`.

### Continuing a Shared Conversation

`POST /v1/inference/runs/{user_id}/start` with `mode: "shared_continue"` — imports the snapshot into the authenticated user's workspace as a new conversation, appends the first continuation user message, creates the AI placeholder/run, and starts inference. Returns `InferenceStartResponse`. After this point the conversation is owned by the authenticated user and editable; the original share snapshot is unaffected.

### Revoking a Share

`DELETE /{user_id}/{conversation_id}/share/{share_id}` — sets `is_active=False` and `revoked_at=now()`. The row is not deleted. The share URL returns a `404` or `410` for revoked shares; the snapshot data remains in the DB for audit purposes.

### PDF Export

`POST /{user_id}/{conversation_id}/share/export-pdf { messageId, mode, branchPath? }` — uses the same `select_scoped_messages()` logic as sharing, then calls `render_conversation_pdf()`. The PDF includes:

- Title, agent name, exported timestamp
- Each message with role, timestamp, content
- Markdown rendering (headings, code blocks with language tag, tables, task checkboxes, blockquotes, bullets, horizontal rules, footnotes)
- Image attachments embedded inline
- Page numbers in the footer

The response carries `Content-Disposition: attachment; filename="<title>_<mode>.pdf"` and `Cache-Control: no-store`.

---

## Phase 6 — Sidebar and Pagination

The sidebar lists the active conversations: a first page of 40, then 10 more at a time on scroll.

**Search** is an icon beside the open sidebar's toggle; the collapsed rail has none (Alt+K opens it always).

The list is one scroll with three kinds of section, each with a heading that folds it (remembered per browser in `shared/lib/sidebarStorage.ts`):

1. **Pinned**, newest pin first. Not rendered while nothing is pinned.
2. **The user's own [groups](#groups)**, in their order, the newest on top until they are moved.
3. **Recent**: every other conversation, and the workflows among them. Last, because it is the longest.

The bridge serves disjoint lists — `/v1/conversations/{user_id}/pinned`, `/v1/conversation-groups/{user_id}/conversations` (read whole, 100 a page) and `/v1/conversations/{user_id}?ungrouped=true` — which the first load fetches in parallel (`getSidebarConversations`). The frontend keeps one `conversations` array and derives the sections from it (`sidebarSections`: pinned, then `groupId`, then Recent), so rename, delete, streaming and new-message updates reach a row in whichever section shows it. [Nested conversations](#nested-conversations) are rows of the same array, shown under their parent.

**A workflow** is a row like a conversation's, with its icon where a conversation has its `⋯`, and no menu. It stands by when it was last used: its newest run, or its newest change when that is later (`workflowUsedAt`).

**How far back Recent is loaded.** `convLoadedTo` in the store is the moment the loaded pages reach back to (0: all of it). A workflow, or a conversation just taken out of a group, that is older waits for its page; shown at once it would stand right after today's chats and drop down as they load. The moment only moves back, so what showed never goes away.

**Groups in the sidebar.**

- The plus at the right of Recent's heading, or **New group…** in a chat's menu, opens a field for the name in place (`GroupNameField`): Enter saves; Escape, an empty name or a press elsewhere gives up.
- **Move to group** in a chat's menu lists the groups with its own one marked, the way out, and New group…. On a phone the choices open inside the menu, where a submenu has no room.
- With a mouse, chats and workflows are dragged onto a group or Recent, and a group's heading to another place (`useSidebarDrag`: pointer events, since not every browser drags a button). A dragged group swaps places with the one it reaches as it goes, sliding (`groupMotion`); letting go keeps the order that shows, Escape puts it back. From the keyboard, Alt+↑ / Alt+↓ on a heading move the group. A finger only scrolls. A workflow moves by dragging alone.
- A heading's `⋯` renames the group in place or deletes it, after a question whose second answer (when the group shows any chats) deletes them too.
- Changes show at once and are put back when the bridge refuses them (`handlers/groups.ts`); only making and deleting a group wait for the answer.

Above 60 rows a section's list is virtualized (`SidebarRows`), measured inside the common scroll. Loading more starts near the end of the scroll, which is the end of Recent, and pauses while Recent is folded.

### Archived chats and Shared links

Both can hold hundreds of rows, so each is a page of its own behind Settings → Data controls, grouped by month: `archived_at` for chats, `created_at` for links, in UTC. The page first asks only for the counts (`GET /{user_id}/archived/months`, `GET /{user_id}/shares/months`); a month loads its rows, 20 at a time, when it is unfolded (`GET /{user_id}/archived?month=2026-12`, `GET /{user_id}/shares?month=…&state=active|ended`). The newest month starts open. The search field narrows both the counts and the rows by title (`q`) and opens the first five months that match. The lists live in TanStack Query only (`archived-chats`, `shared-links` keys), never in the workspace store.

Each conversation's actions — **Rename, Pin/Unpin, Move to group, Mark as unread/read, Archive, Report** (hidden once reported) **and Delete** — open from its `⋯` button and, on desktop, from a **right-click** (or Shift+F10 / the Menu key) at the pointer. Both menus render one item list (`ConversationActionItems`), so they cannot drift apart. The right-click menu (`shared/ui/context-menu.tsx`) follows the `⋯` menu's rules: it is off while the chat is streaming or has background sub-agents running (the row shows a spinner instead of `⋯`) and while the row is being renamed (the field keeps the browser's own menu). **A finger's long-press opens nothing**: Radix would open the menu mid-press and the lift's click would land through it (the tap-through `useTouchMenuTrigger` prevents for the dropdowns), so touch users use `⋯`. An open right-click menu counts as the sidebar's floating UI, and the shell's dismissal closes it.

```mermaid
flowchart TD
    A["Sidebar mounts"] --> B["getSidebarConversations(userId, size=40)<br/>pinned + everything in a group + the first page of Recent"]
    B --> C["Filter: is_archived=false, is_private=false<br/>Pinned: is_pinned=true, pinned_at DESC<br/>Groups: group_id set, updated_at DESC<br/>Recent: neither, updated_at DESC"]
    C --> D["Render list"]
    D --> E{Scroll threshold reached?}
    E -->|Yes| F["getConversations(next page, from the rows loaded: nextRecentPage)"]
    F --> G["Dedup by id, sort by updated_at DESC<br/>convLoadedTo moves back"]
    E -->|No| H{height <= clientHeight + 4px<br/>and hasMore?}
    H -->|Yes| F
```

**Scroll trigger** — fires when `scrollTop + clientHeight >= scrollHeight - 16px`.

**Auto-load** — on mount, if the container is not tall enough to require scrolling and `hasMore=true`, the next page is loaded automatically.

**Deduplication** — when merging pages, items are deduplicated by `id` before updating the state list. This prevents duplicates if a conversation's `updated_at` changed between page loads (causing it to shift pages).

**Sort discipline** — after every mutating operation (rename, archive, new message, fork), the conversation list is re-sorted by `updated_at DESC`. This keeps the most recently active conversation at the top without a full refetch.

---

## The chat header

The conversation's **title** stands at the left and is a button: it opens the conversation's menu: **Rename** (the title becomes a field, with the sidebar's keys), **Pin / Unpin** (not on a nested or archived one), **Archive / Unarchive, Report, Delete**. At the right are Share and the panel button. A nested conversation has the way back to its parent before its own title (the arrow alone on a phone). A new chat has no title.

There is no line under the header: the messages run up behind its lower edge (`HEADER_UNDERLAP`, 20 px) and fade into the page's colour there, under a plain gradient. What the chat brings to its top (the question while an answer streams, a `?message=` link, a click on the rail) is kept that much lower, clear of the fade.

## The conversation panel

Everything of one conversation in one place, opened with the last button of the chat header, after Share. Beside the chat it takes the side slot of `CanvasDock`, so it and a document take turns; where nothing docks (a narrow window, a phone) it is a bottom sheet with the same content. Escape inside it closes it.

It opens on a menu, a row per tab with how much each holds. The tabs one opens stay in the strip until closed or until another conversation is opened; **+** brings the menu back.

| Tab | Shows | From |
| --- | --- | --- |
| Agents | The sub-agents that wait for an approval first (**Waiting for you**, tinted), the ones at work, and the finished ones folded. A click opens one's work in the tab, live, read-only, with Stop; **Agent flow** opens the agent map in the centre | `agentMap` (`lib/agentMap.ts`), the background-task tree |
| Background tasks | Empty for now: commands that run in the background do not exist yet | none |
| Browser | Empty for now: no agent opens a browser yet | none |
| Plan | The latest plan's steps and times; **Full plan** opens the plan panel, with the plans of every question, in the centre | `lib/conversationPlans.ts` |
| Files | **Outputs**, the files the agent made for the user (presented, or under `/conversation/output/`), each path once in its latest state, and **Your files**, the uploads. A document opens in the canvas, an image large, the rest in the preview | the open branch's attachments |
| Used here | The sites its answers and sub-agents read (the 8 most used first, **Show all** for the rest), the connectors they called and how many times, and the memories they saved and did not forget | the citation sources, the tool steps, `mcpToolDirectory` |

All of it is read in the browser from what the chat already holds (`lib/conversationPanel.ts`): the panel adds no endpoint. Only Used here reads more: the work of every background agent, over the task streams an agent's own view uses (`viewTasks`), while its tab is open. It follows the **open branch**, except for the sites, which are the conversation's. The agent map and the plan have no buttons in the composer or under an answer. Both open in one window (`ConversationWindow.tsx`), in the middle of the whole page and as large as Settings; on a phone it is a bottom sheet.

### Approvals of sub-agents

However many sub-agents wait, the composer shows **one line** (`ComposerTaskNotices`: "3 agents are waiting for your approval", or the agent's name when it is one). **Review** opens this panel on the Agents tab: on the list, or on the agent itself when it is the only one. The agent's conversation holds the same `ApprovalCard` as everywhere, fixed at its foot. Once it is answered the tab moves on to the next agent that waits, and after the last one back to the list. An agent of another branch is not in the list, and Review still opens it in the tab.

### Sub-agents open in the panel

There is no other place for one sub-agent's work: a click on it in the chat (its card, its name in a "Received report" or "Message" row) opens the panel on the Agents tab, on that agent, at any depth. The chat asks through the task context (`openTask`), and `ChatView` turns that into a request to the panel (`AgentReview`, by task id). An agent the open branch does not hold is read off the task tree alone (`taskAgent` in `lib/conversationPanel.ts`).

### The plan under the working answer

While the latest answer works, its plan stands at the foot of the chat (`plan/LivePlan.tsx`, drawn by `ChatBody`): the same steps as the Plan tab, live, foldable to one line with the step in progress. It stays between two runs of the same answer, while its background agents work, and goes when the answer ends, is stopped, or a new message starts another one (`workingPlan` in `lib/conversationPlans.ts`, over `useWorkingAnswer`). After that the plan is in the panel only.

---

## Phase 7 — Suggestions

Suggestions are **starter prompts for a new chat**, not follow-ups to an answer. While the view is the empty new-chat state (no conversation, empty draft), the UI asks `GET /v1/catalog/{user_id}/suggestions?agentId=…` (`getSuggestions`, `suggestions_rate_limit`) for the agent the next message goes to. The bridge builds the context from the user's recent non-private conversations (title, last message preview, agent name) plus the agent's name and description, and calls the agents service `POST /suggestions/generate {user_input, model}`, which returns `ConversationSuggestions {suggestions: [str]}`. Picking one fills the composer's draft (`composer.applyDraft`).

| Key fact | Value / detail |
| --- | --- |
| Model | The selected agent's effective main model for this user (`model_availability.side_call_model`), only that provider's key, lowest listed effort (plan 47 §3.6) |
| Skipped (empty list, never an error) | No agent, no main model, its provider not active, or the agents service's `204` |
| Off switch | `user_preferences.suggestions_enabled` (`suggestionsEnabled`, default on) |
| Agent check | `get_usable_agent`: someone else's private agent never reaches the prompt |

---

## Sharp Edges and Behavioral Notes

- **Conversation deletion is immediate and irreversible.** There is no trash or grace period. Deleting a conversation cascades through all messages, attachments, and blobs in a single transaction. If the user navigates away mid-delete, the cascade is complete — nothing is left. The DB cascade does not reach the agents-service checkpoints or files; the reap outbox does (see Delete above).

- **Edit/retry never mutate the parent branch's checkpoint.** A fresh `checkpoint_thread_id` is minted and seeded copy-on-fork from the parent's committed checkpoint, so sibling branches have fully independent durable state — consistent with the append-only message tree.

- **Branch orphaning on message delete.** If a message is deleted (e.g., via cascade from conversation delete), children with `parent_message_id` pointing at it are SET NULL. This orphans their branch chain — the children still exist in the DB but their lineage is severed. The UI may render orphaned messages incorrectly. In practice this only occurs during cascade deletion of the whole conversation.

- **`last_message_preview` is only updated when a preview exists.** The bridge checks `if preview` before updating `last_message_preview` on the conversation. An AI placeholder message with `content=NULL` does not update the preview; it remains the last user message's text until inference completes.

- **`isPrivate` conversations are excluded from all listing endpoints.** `GET /{userId}` and `GET /{userId}/archived` both filter `is_private=False`. There is no endpoint to list private conversations in the current implementation — they can only be accessed by direct ID if the client already knows the ID (e.g., navigating straight to its `/c/:conversationId` URL).

- **The UI hides Share, Archive and Delete on a private conversation.** `ChatHeader` suppresses all three when private mode is on, and shows the title as plain text, without its menu, when that would leave the menu empty. This follows from the filter above: Archive manages a listing the conversation is not in, and offering Share on a private chat contradicts the mode. Private chats are stored (never auto-deleted); the in-app way out is **Save chat** (above), which makes the conversation normal and brings the three actions back. Until then it has no in-app delete path.

- **A private chat looks private: the incognito card.** While the open chat is private (or a new private chat is being written), the chat card carries `.private-scope` + `.dark` ([`styles/private.css`](../../magenticx/agentic_ui/src/styles/private.css), applied by `useIncognitoCard` in `WorkspaceShell`). The scope re-declares every theme token on the card with one fixed always-dark violet palette, so everything inside — messages, composer (its travelling outline turns violet), voice mode, the approval takeover — re-themes on its own and looks the same in every theme; the sidebar keeps the theme. A soft violet glow breathes along the card's edge, and the header shows a "Private" pill (tooltip: hidden from your chat list, search and memory). In a new chat the pill is also the off switch; in a stored private chat **Save chat** takes the toggle's place. Entering or leaving crossfades the colours (`.private-shift`, 700 ms) of everything but the shapes inside an SVG (`:not(svg *)`: the pet alone is ~520 shapes, and tweening them started ~3,000 transitions and a second of 60–120 ms frames); reduced motion drops the crossfade and the breathing.

- **Share snapshots grow without bound.** `snapshot_json` is stored as a Postgres JSON column with no size cap. A conversation with 200 messages and large image attachments (base64-encoded inline) can produce a snapshot of tens of megabytes. There is no compression or external blob storage for snapshots.

- **Title generation is best-effort.** If the agents service is down or returns no usable title, the conversation is created with a fallback title (a provider that is off never gets this far: the start itself is refused). There is no retry or deferred title generation — the title stays as the fallback until the user renames it, or types `/rename` with no text to have the main model write one from the branch on screen.

- **Fork deep-copies attachment blobs.** Each forked message's attachments and their binary blob data are fully duplicated in `chat_db`: two forks of a conversation with a 25 MB image attachment consume 3× the blob storage. (The agent's own files are not duplicated — see Fork above.)

- **`branchSelections` lives in the tab, not the server.** The selected sibling per fork is kept in sessionStorage per conversation, so a reload of the tab lands on the branch the user was reading and a new tab starts on the default (index 0 at every fork) or on an active run's branch, which `deriveBranchSelectionsForActiveRun` pins to the run's `messagePath` (see Branch Selection vs Active Runs).

- **Shared continuation always creates a new conversation through inference start.** Even if the authenticated user already has the original conversation, `mode: "shared_continue"` clones the shared snapshot into a separate owned copy, appends the continuation user message, creates the AI placeholder/run, and starts inference. The source share and copied conversation are not linked.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Conversation CRUD endpoints | [magenticx/dialogue_bridge/router/conversations/conversations.py](../../magenticx/dialogue_bridge/router/conversations/conversations.py) | All route handlers |
| "Where we left off" | [recap.py](../../magenticx/dialogue_bridge/engine/conversations/recap.py), [useRecap.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useRecap.ts), [RecapCard.tsx](../../magenticx/agentic_ui/src/features/chat/components/RecapCard.tsx) | when it is written, kept and closed |
| Nested conversations | [engine/conversations/nested.py](../../magenticx/dialogue_bridge/engine/conversations/nested.py), [ConversationRow.tsx](../../magenticx/agentic_ui/src/features/chat/components/ConversationRow.tsx), [ChatHeader.tsx](../../magenticx/agentic_ui/src/features/chat/components/ChatHeader.tsx) | the place, what the agent is told, the rows and the way back |
| Auto-archive | [engine/conversations/auto_archive.py](../../magenticx/dialogue_bridge/engine/conversations/auto_archive.py), [engine/account/preferences.py](../../magenticx/dialogue_bridge/engine/account/preferences.py) | `archive_unused_chats()`, `run_auto_archive()`; `load_auto_archive()`, `set_auto_archive()` |
| Conversation panel | [features/chat/components/conversation_panel/](../../magenticx/agentic_ui/src/features/chat/components/conversation_panel/), [lib/conversationPanel.ts](../../magenticx/agentic_ui/src/features/chat/lib/conversationPanel.ts) |
| Archived chats and Shared links by month | [engine/conversations/month_lists.py](../../magenticx/dialogue_bridge/engine/conversations/month_lists.py), [DataControlsTab.tsx](../../magenticx/agentic_ui/src/features/settings/components/profile_parts/DataControlsTab.tsx), [profile_parts/data_controls/](../../magenticx/agentic_ui/src/features/settings/components/profile_parts/data_controls/) | the counts and filters; the three rows; `ArchivedChatsPage`, `SharedLinksPage`, `MonthGroups` |
| Conversation logic | [magenticx/dialogue_bridge/engine/conversations/conversations.py](../../magenticx/dialogue_bridge/engine/conversations/conversations.py), [utils/validators.py](../../magenticx/dialogue_bridge/utils/validators.py) | `init_conv()`, `init_message()`, `copy_uploads()`, `save_private_conversation()`; `validate_convId_full()` |
| Message CRUD endpoints | [magenticx/dialogue_bridge/router/conversations/messages.py](../../magenticx/dialogue_bridge/router/conversations/messages.py) | `addMessageToConversation`, `updateMessageInConversation`, `likeMessage`, `dislikeMessage` |
| Share snapshot, scope and PDF | [magenticx/dialogue_bridge/engine/conversations/conversations.py](../../magenticx/dialogue_bridge/engine/conversations/conversations.py), [engine/conversations/sharing.py](../../magenticx/dialogue_bridge/engine/conversations/sharing.py), [engine/conversations/share_pdf/scope.py](../../magenticx/dialogue_bridge/engine/conversations/share_pdf/scope.py), [document.py](../../magenticx/dialogue_bridge/engine/conversations/share_pdf/document.py) | `build_share_snapshot()`; the share row and token; `select_scoped_messages()`, `render_conversation_pdf()` |
| Message lineage builder | [magenticx/dialogue_bridge/engine/conversations/conversations.py](../../magenticx/dialogue_bridge/engine/conversations/conversations.py) | `build_message_lineage()`, `clone_branch_to_conversation()` |
| Titles + retitle from the branch | [magenticx/dialogue_bridge/engine/conversations/titles.py](../../magenticx/dialogue_bridge/engine/conversations/titles.py) | `resolve_conversation_title`, `generate_conversation_title` (first title on the main model); `branch_messages`, `branch_excerpt`, `retitle_conversation` (`POST …/title/generate`) |
| Starter suggestions | [magenticx/dialogue_bridge/router/agents/catalog.py](../../magenticx/dialogue_bridge/router/agents/catalog.py), [engine/conversations/suggestions.py](../../magenticx/dialogue_bridge/engine/conversations/suggestions.py) | `GET /v1/catalog/{user_id}/suggestions`, `generate_conversation_suggestions` |
| Side calls (agents) | [magenticx/agents/router/generation.py](../../magenticx/agents/router/generation.py), [harness/models/side_calls.py](../../magenticx/agents/harness/models/side_calls.py) | `POST /titles/generate`, `POST /suggestions/generate`; lowest listed effort, `204` without a key |
| Pydantic schemas | [magenticx/dialogue_bridge/schema/](../../magenticx/dialogue_bridge/schema/) | `ConversationIn`, `ConversationDetail`, `ConversationSummary`, `MessageIn`, `MessageOut`, `ConversationShareResponse` |
| Conversation ORM models | [magenticx/dialogue_bridge/core/database/models.py](../../magenticx/dialogue_bridge/core/database/models.py) | `ConversationTable`, `MessageTable` (incl. `checkpoint_thread_id` / `checkpoint_id`), `ConversationShareTable`, `ConversationReportTable` |
| Checkpoint-thread allocation per mode | [magenticx/dialogue_bridge/engine/inference/runs/records.py](../../magenticx/dialogue_bridge/engine/inference/runs/records.py), [engine/inference/history.py](../../magenticx/dialogue_bridge/engine/inference/history.py) | `create_inference_run_record(mode=...)`; `nearest_committed_ai()` |
| Runtime reap outbox (bridge) | [magenticx/dialogue_bridge/engine/conversations/runtime_reaps.py](../../magenticx/dialogue_bridge/engine/conversations/runtime_reaps.py) | `enqueue_runtime_reap()`, `drain_runtime_reaps()` |
| Conversation reap / fork copy (agents) | [magenticx/agents/router/conversation_files.py](../../magenticx/agents/router/conversation_files.py) | `POST /users/{uid}/conversations/{cid}/reap`, `POST …/files/copy` |
| Citation sources: read, fork copy, delete (bridge → agents, plan 42) | [magenticx/dialogue_bridge/engine/conversations/sources.py](../../magenticx/dialogue_bridge/engine/conversations/sources.py), [engine/conversations/runtime_reaps.py](../../magenticx/dialogue_bridge/engine/conversations/runtime_reaps.py) | `fetch_conversation_sources`, `copy_conversation_sources`; the reap's `DELETE …/sources` |
| Conversation API calls (frontend) | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `startInference` (new / send / edit / retry / shared continue), `getSidebarConversations`, `getConversations`, `getConversationDetail`, `deleteConversation`, `renameConversation`, `generateConversationTitle`, `forkConversation`, `shareConversation`, `getSuggestions` |
| Conversation action handlers | [magenticx/agentic_ui/src/features/chat/handlers/conversations.ts](../../magenticx/agentic_ui/src/features/chat/handlers/conversations.ts) | `handleConversationSelect`, `handleForkConversation`, `handleDeleteConversation`, `clearChatAndStopThinking` |
| Send message flow | [magenticx/agentic_ui/src/features/inference/inference.ts](../../magenticx/agentic_ui/src/features/inference/inference.ts) | `handleSendMessage()` — new, existing, edit, retry, shared continuation start modes |
| Sidebar rendering | [magenticx/agentic_ui/src/features/chat/components/ChatSidebar.tsx](../../magenticx/agentic_ui/src/features/chat/components/ChatSidebar.tsx) | The rail: top menu, profile menu; the lists are [SidebarHistory.tsx](../../magenticx/agentic_ui/src/features/chat/components/SidebarHistory.tsx) (the sections, scroll trigger, auto-load, rename inline edit, dragging), the groups' logic [handlers/groups.ts](../../magenticx/agentic_ui/src/features/chat/handlers/groups.ts); row actions (`⋯` menu + right-click menu, one shared item list) |
| Conversation state | [magenticx/agentic_ui/src/app/useChatWorkspace.tsx](../../magenticx/agentic_ui/src/app/useChatWorkspace.tsx) + [shared/stores/workspaceStore.ts](../../magenticx/agentic_ui/src/shared/stores/workspaceStore.ts) | `currentConversation`, `conversations`, `branchSelections`, pagination state |
