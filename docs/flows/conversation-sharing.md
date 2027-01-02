# Conversation Sharing

Conversation sharing lets an owner publish a frozen, read-only snapshot of a conversation (or a subset of it) via a token-bearing URL. The snapshot is self-contained — it embeds all message content and the data of every upload and every file the agent *presented* (a file the agent only wrote, never presented, stays out: `is_shareable`) — so the share remains stable even if the original conversation is later edited; deleting the conversation deletes its shares. Recipients can view the share without authentication; authenticated users can fork the snapshot into their own workspace and continue the conversation. Owners can revoke shares at any time and set an expiration date up to one year in the future. A separate, lighter-weight report mechanism lets users flag conversations for moderation without creating a public link.

---

## Services Involved

```mermaid
flowchart LR
    Browser["Browser"] -->|"POST /share, GET /share/token"| nginx["nginx :8050"]
    nginx --> bridge["dialogue_bridge :8002"]
    bridge -->|"SELECT/INSERT/UPDATE"| pg[("chat_postgres<br/>conversation_shares<br/>conversation_reports")]
    bridge -->|"build snapshot"| snap["snapshot builder<br/>(engine/conversations/conversations.py)"]
    bridge -->|"render PDF"| pdf["PDF renderer<br/>(engine/conversations/share_pdf/)"]
```

---

## Full Sequence — Create and View a Share

```mermaid
sequenceDiagram
    participant Owner as Owner Browser
    participant D as dialogue_bridge
    participant PG as chat_postgres

    Owner->>D: POST /v1/conversations/{userId}/{convId}/share
    D->>PG: SELECT messages (lineage up to messageId)
    PG-->>D: message rows + attachment blobs
    D->>D: select_scoped_messages(mode)
    D->>D: build_share_snapshot() → snapshot_json
    D->>PG: INSERT conversation_shares (token, snapshot_json, expires_at)
    PG-->>D: share row
    D-->>Owner: { token, shareUrl, shareMode, expiresAt, ... }

    Note over Owner: Owner copies /share/{token} link

    participant Viewer as Anyone (no auth)
    Viewer->>D: GET /v1/shared-conversations/{token}
    D->>PG: SELECT WHERE token=? AND is_active=true AND (expires_at IS NULL OR expires_at > now)
    PG-->>D: share row with snapshot_json
    D-->>Viewer: SharedConversationDetail (messages from snapshot)
```

---

## Phase 1 — Database Tables

### conversation_shares

| Column | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | String (UUID) | `gen_uuid()` | Row PK |
| `token` | String | `token_urlsafe(32)` | URL-safe random token; UNIQUE, INDEXED |
| `conversation_id` | String (FK) | — | Source conversation; CASCADE delete; INDEXED |
| `owner_user_id` | String (FK) | — | Share creator; CASCADE delete |
| `snapshot_until_message_id` | String (FK) | — | Last message included; SET NULL on message delete; INDEXED |
| `title` | String | `null` | Conversation title at share creation |
| `snapshot_json` | JSON | — | Frozen snapshot (messages + attachments); NOT NULL |
| `is_active` | Boolean | `true` | `false` after revocation |
| `revoked_at` | DateTime | `null` | Revocation timestamp |
| `expires_at` | DateTime | `null` | Expiry timestamp; `null` = never expires; INDEXED |
| `created_at` | DateTime | `now()` | Creation timestamp |
| `updated_at` | DateTime | `now()` | Last update timestamp |

Multiple shares per conversation are allowed — there is no unique constraint on `conversation_id`. A conversation can have several active links with different scopes or expiration dates simultaneously.

### conversation_reports

| Column | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | String (UUID) | `gen_uuid()` | Row PK |
| `conversation_id` | String (FK) | — | Reported conversation; CASCADE delete; **UNIQUE** |
| `user_id` | String (FK) | — | Reporter; CASCADE delete |
| `message_id` | String (FK) | `null` | Specific message reported (optional); SET NULL |
| `reason` | String | — | Required; max 120 chars |
| `details` | Text | `null` | Extended description; max 2000 chars |
| `status` | String | `"open"` | Moderation status |
| `created_at` | DateTime | `now()` | — |
| `updated_at` | DateTime | `now()` | — |

The `UNIQUE` constraint on `conversation_id` means a conversation can only be reported once.

---

## Phase 2 — Share Scope Modes

The three share modes determine which messages are included in the snapshot. All three use the same message object format; only the selection differs.

```mermaid
flowchart TD
    A[shareConversation request<br/>messageId + mode] --> B[build_message_lineage<br/>root → messageId]
    B --> C{mode?}
    C -->|full| D[all messages in lineage]
    C -->|branch| E[all messages in lineage<br/>validated against branchPath]
    C -->|message| F{has user<br/>predecessor?}
    F -->|yes| G[parent user msg<br/>+ target AI msg]
    F -->|no| H[target AI msg only]
    D --> Z[build_share_snapshot]
    E --> Z
    G --> Z
    H --> Z
    Z --> ZZ[INSERT conversation_shares]
```

### Mode: `full`

Every message from the conversation root down to the target message is included. This is the only mode from which a recipient can fork and continue the conversation. `branchPath` is validated if provided to confirm the message belongs to the expected branch.

### Mode: `branch`

Behaves identically to `full` for most conversations. The distinction matters only when `branchPath` is explicitly supplied: the lineage is filtered to match the provided path, ensuring the snapshot captures a specific branch of the message tree rather than an unexpected one.

### Mode: `message`

The minimal snapshot: just the target AI message and its immediate user predecessor (if one exists). Used for sharing a single response without exposing the full conversation context.

### Snapshot JSON Structure

All modes produce the same JSON envelope:

```json
{
  "shareMode": "full | branch | message",
  "title": "Conversation Title",
  "agent": {
    "id": "agent-uuid",
    "name": "Agent Name",
    "description": "...",
    "icon": "IconName",
    "version": "1.0.0",
    "isActive": true
  },
  "messages": [
    {
      "id": "msg-uuid",
      "parentMessageId": "parent-uuid",
      "content": "Message text",
      "sender": "user | ai",
      "type": "text | file | image | audio | tool",
      "liked": null,
      "created_at": "2026-05-10T14:00:00Z",
      "updated_at": "2026-05-10T14:00:00Z",
      "attachments": [
        {
          "id": "att-uuid",
          "name": "report.pdf",
          "mime": "application/pdf",
          "size": 102400,
          "timestamp": "2026-05-10T14:00:00Z",
          "data": "<base64-encoded blob>",
          "source_url": null
        }
      ],
      "thinking": ["reasoning step 1", "..."],
      "thinkingTime": 2500,
      "error": false,
      "errorMessage": null,
      "rawEvents": [],
      "startedAt": "2026-05-10T14:00:01",
      "completedAt": "2026-05-10T14:01:13",
      "plan": {},
      "subagents": {}
    }
  ],
  "sources": [
    {"id": "3fa2c1", "url": "https://example.com/a", "title": "…", "snippet": "…", "tool": "tavily-search"}
  ]
}
```

`startedAt` / `completedAt` are the answer's run window (`streaming_started_at` / `streaming_completed_at`, null on user messages and old rows): continuing a share copies them onto the imported rows (an unparsable value is null). A share made before they existed has neither key. The "Worked for …" rows take their times from the event log.

Attachment blobs are base64-encoded and embedded directly in the JSON. `sources` (plan 42) holds only the citation sources the shared messages cite, and is absent when they cite none. The snapshot is fully self-contained.

---

## Phase 3 — API Endpoints

### Owner Endpoints (authentication + CSRF required)

**`POST /v1/conversations/{userId}/{conversationId}/share`** — Create a share link

```json
{
  "messageId": "msg-uuid",
  "mode": "full | branch | message",
  "branchPath": ["id1", "id2"],
  "expiresAt": "2026-06-10T00:00:00Z"
}
```

- `messageId` must point to an AI message
- `expiresAt` defaults to 30 days from creation; max 365 days; `null` = never expires
- Returns `ConversationShareResponse` with `token`, `shareUrl`, `shareMode`, `isActive`, `expiresAt`

**`DELETE /v1/conversations/{userId}/{conversationId}/share/{shareId}`** — Revoke a share

Sets `is_active = false`, `revoked_at = now()`. Permanent — cannot be un-revoked. Returns 204.

**`GET /v1/conversations/{userId}/shares`** — List owner's shares

Paginated (`page`, `size` 1–50), newest first; `state=active|ended`, `month=YYYY-MM` (when the link was made, UTC) and `q` (title) narrow it. `GET …/shares/months?q=` counts the links of each month, active and ended apart: the groups of the Shared links page ([conversation-management](conversation-management.md#archived-chats-and-shared-links)). Each item includes a computed `status` field:
- `"active"` — `is_active = true` and not expired
- `"expired"` — `expires_at` is in the past
- `"revoked"` — `is_active = false`

**`POST /v1/conversations/{userId}/{conversationId}/share/export-pdf`** — Export to PDF

Builds the message selection from `messageId` + `mode` identically to a share, then renders a PDF. The PDF is returned directly in the response (not persisted, no token created). See Phase 6.

**`POST /v1/conversations/{userId}/{conversationId}/share/export-pdf/diagrams`** — The Mermaid diagrams in the same selection, for the client to draw and send with the export. See Phase 6.

### Public Endpoint (no authentication required)

**`GET /v1/shared-conversations/{token}`** — Fetch a share

Validates: `is_active = true`, `revoked_at IS NULL`, `expires_at IS NULL OR expires_at > now()`. Returns the full `SharedConversationDetail` from `snapshot_json`, including `sources` — the citation sources frozen at share time (below), re-validated on every read (`http(s)` URLs only, capped lengths; a bad entry is dropped). Anyone with the URL can call this.

**Citation sources in a share (plan 42).** The public view has no session, so it cannot read the conversation's sources later — and it must not see sources the shared part does not cite (other branches, later turns). So when the link is made, `attach_cited_sources` (`engine/conversations/sharing.py`) collects the source ids the snapshot's `[src:ID]` markers cite (each message's `content` and the text deltas of its `rawEvents`, sub-agent envelopes included), fetches the conversation's sources once with the owner's ids, and stores only the cited ones as `snapshot_json["sources"]`. No marker → no call; the agents service down → the link is still made, without sources, and its markers render nothing. A share made before plan 42 has no `sources` key and returns `[]`.

In the UI, `transformSharedConversationDetail` re-checks each frozen source (`toCitationSources`) and the share page (and a logged-in viewer's workspace view of a `full` share) hands them to `useConversationSources` as the conversation's durable list, merged with the `SOURCES` events of the snapshot's own `rawEvents`. Copy on a shared answer goes through the same `citationsToPlainText` as in the chat: markers become `[1]`, `[2]` and a `Sources:` list (title — URL) closes the text; an id with no source is removed.

### Fork Endpoint (authentication + CSRF required)

**Shared continuation through inference start** — Fork a share into a new conversation and start inference

Only valid for `shareMode = "full"` shares. The active chat path calls `POST /v1/inference/runs/{userId}/start` with `mode: "shared_continue"` and the share token. The bridge creates a new conversation owned by the current user, clones all snapshot messages into it, appends the first continuation user message, creates the AI placeholder/run, and returns `InferenceStartResponse` with the new conversation detail. See Phase 5.

---

## Phase 4 — Snapshot Freeze and Deletion Resilience

The decision to store `snapshot_json` instead of DB foreign-key references is deliberate:

| If this changes after share creation | Effect on share |
| --- | --- |
| Owner edits a message | Share shows original content |
| Owner deletes a message | Share still shows the message |
| Owner deletes the conversation | DB CASCADE deletes the share row, link 404s |
| Owner renames the conversation | Share title unchanged |
| Agent is updated or removed | Share shows agent data at creation time |
| Attachment blob is deleted | Share still embeds the base64 data |
| A cited source is dropped from the conversation | Share keeps the copy frozen in `snapshot_json["sources"]` |

The one case where deletion does cascade is conversation deletion — the `conversation_shares.conversation_id` FK has `CASCADE`, so all share rows for a conversation are deleted when the conversation is removed. A recipient accessing the link after that gets a 404.

---

## Phase 5 — Forking a Share and Starting Inference

Shared continuation uses the same backend-owned inference start endpoint as normal chat. `engine/inference/start.py` handles the `shared_continue` mode and delegates the clone work to `engine/conversations/sharing.py::create_conversation_from_share_record()`.

```mermaid
flowchart TD
    A[POST /inference/runs/userId/start<br/>mode=shared_continue] --> B[load active share]
    B --> C{shareMode == full?}
    C -->|no| ERR[400 — only full shares are continuable]
    C -->|yes| D[look up agent from snapshot]
    D --> E[create new ConversationTable for current_user]
    E --> F[iterate snapshot messages]
    F --> G[decode base64 attachments]
    G --> H[create MessageTable + AttachmentTable + BlobTable<br/>new UUIDs, relink parent_message_id via id_map]
    H --> I[create initial user reply message]
    I --> J[create AI placeholder (streaming_status='queued')]
    J --> K[commit atomically]
    K --> S[POST the snapshot's sources<br/>to the new conversation (best-effort)]
    S --> L[return InferenceStartResponse]
```

**Citations in the continued conversation (plan 42).** The copied answers' `[src:ID]` markers name the sharer's sources, and the new conversation — owned by the importer, under a new id — has none of its own. So after the commit (a start that failed leaves nothing behind) and before the run is launched, `start_inference_flow` gives it the sources the snapshot froze: `snapshot_sources(share)` revalidates `snapshot_json["sources"]` (`keep_valid_sources`, at most 500), and `engine.conversations.sources.insert_conversation_sources` posts them to the agents service's internal `POST /users/{importer}/conversations/{new id}/sources` (`{"sources": [...]}`; each a full `Source`, upserted; a source whose id is not its URL's hash is dropped). Best-effort like a fork's copy: the agents service down → `conversation_sources_insert_failed` is logged (counts and error type only) and the conversation still starts, its old citations just don't render. A snapshot without sources makes no call. Only the cited sources travel — the importer never gets the sharer's other sources.

**An answer's saved remote images** (`origin = "remote_image"`, the pictures from other sites its Markdown shows — see [attachments](attachments.md#images-an-answer-shows-origin--remote_image)) travel in the snapshot with their `source_url`, so the public view shows them with no new fetch. Continuing the share keeps each one a `remote_image` only when it is still a real PNG / JPEG / GIF / WebP whose URL the copied answer's text contains (and once per URL); anything else is dropped. It is never imported as an upload, which the agent would be handed as the user's file.

**What gets new UUIDs:** conversation, messages, attachments, blobs.

**What is preserved:** message content, sender, type, created/updated timestamps, reasoning steps, thinking time, raw events, plan, subagents, attachment filenames, MIME types, sizes, and binary blob data (deep copied — not shared references).

**Parent remapping:** a `message_id_map` tracks old → new IDs during the clone loop so `parent_message_id` links are correctly rewritten to the new UUIDs.

The original shared conversation is never mutated. After the response, the frontend navigates to the owned copy and observes the returned run through the normal SSE stream at `/v1/inference/runs/{userId}/{runId}/events`.

---

## Phase 6 — PDF Export

The PDF is drawn by our own builder (`engine/conversations/share_pdf/`): no PDF library, no browser, fontTools for the font subsets and Pillow for the pictures. A4, black, white and greys; colours only inside charts, diagrams and pictures. It looks the same whoever reads it, and its own words are in the person's interface language.

```mermaid
sequenceDiagram
    participant C as Client (UI or mobile app)
    participant B as Bridge
    C->>B: POST …/share/export-pdf/diagrams { messageId, mode, branchPath? }
    B-->>C: { diagrams: [{ id, source }] }
    Note over C: draws each with Mermaid, PNG at 2x
    C->>B: POST …/share/export-pdf { …, diagrams?: [{ id, data }] }
    Note over B: loads pictures, sources, language, time zone<br/>draws in a worker thread
    B-->>C: application/pdf
```

### The pages

The first page opens with the logo, the title, one line (agent, date, number of messages) and a strong rule; the later ones with a small logo, the title and the date. The foot has `magenticx.com` and "2 / 6". A user's message lies on a grey panel, an answer starts with the small logo, the agent's name (a custom agent's own) and the time. **Sources** close the document: number, title, site, each a link.

Nothing is cut badly: text wraps by measured width, a number stays with its unit ("700 €"), no single character is left alone on a last line, a heading or a message's name never ends a page, a table row is never divided and its header is repeated, a card, chart, picture or diagram is whole on one page. A short line that introduces a table, code, a formula or a diagram goes with it. A document ends after 600 pages with a line that says so.

### What each part of an answer becomes

`parts.answer_parts` reads the run's stored events. The cards stand where the chat showed them while the events hold the very text that is stored; an edited or imported answer keeps its stored text with the cards after it.

| In the chat | In the PDF |
| --- | --- |
| Text | Real Markdown: bold, italic, strikethrough, inline code, headings, nested and numbered lists, tasks, quotes, tables (numbers to the right), code with its language, footnotes, links (`http`, `https`, `mailto` only) |
| Formula (`$$…$$`) | Drawn (`formulas.py`: fractions, powers, roots, sums, Greek, matrices, cases); what it cannot set is shown as its LaTeX |
| Chart | Drawn as shapes from the stored data, all eight kinds, with axes, legend and labels (`charts.py`) |
| Mermaid diagram | The client's picture; without one, its text and a quiet line |
| Picture (uploaded, presented, or a saved picture from the web) | Shown, made page-sized; one we have no copy of is named, never fetched |
| File | A chip: type, name, size. A file the agent never presented is left out (`is_shareable`) |
| Workflow | A card: name, when it runs, its steps on one line, its state now |
| Schedule | A card: title, how often, next run and state now |
| Research, Deep research | A card: title, number of sources (found, as the chat's card counts them), state |
| Live page | A card: title, version |
| Started conversation | A card: its title |
| Questions asked | Each question with the answer chosen |
| Message sent while the agent worked | A smaller grey panel in its place |
| Sub-agent | One line when it starts (name, task), one centred line when it ends ("Researcher finished in 2 minutes") |
| Compacted conversation, stopped or failed answer | A centred line |
| Slash command, comment on a document, question about a page | On the user's panel: the command, the passage, the page's part |
| Thinking, tool steps, agents' messages to each other, usage | Left out: they are how the answer was made, not what it says. No tool name, id or path is ever printed |

**A state is never an old one.** The events say how a workflow or schedule stood when it was made; the PDF says "On", "Paused" or the next run only as `present.load_present` reads them at the export: the scope's `scheduled_tasks` and `workflow_schedules` rows, and one call for the person's workflows. What was deleted or cannot be reached gets no state word. What ended in the answer itself ("Not approved", "Stopped") stays.

**An answer reads as the chat shows it** (`conversation_turns`): an orchestrator with background tasks answers in several runs, each after a hidden `task_notification` row. The PDF joins them into one turn, each notice a quiet line, never the user's message. Exporting "this message" (`mode=message`, the id of the answer's last run) takes the whole answer back to the user's question (`_answer_with_question`).

### Diagrams are drawn by the client

Mermaid needs a browser and the image has none. So the client first asks which diagrams the chosen messages hold, draws them, and sends them along:

- `POST …/share/export-pdf/diagrams`, same body as the export → `{"diagrams": [{"id", "source"}]}`, in reading order, each once, at most 40. `id` is a hash of the source.
- The export takes an optional `diagrams: [{"id", "data"}]`, `data` a PNG in base64: at most 40, 3 MB each, 20 MB together (else `422`).
- A picture is used only when its `id` belongs to these messages and it really is a PNG of at most 16 million pixels. The plain white round it is cut off, so every client's pictures sit the same. Any other is left out and the PDF shows that diagram's text: one bad picture never fails an export.
- A client draws at twice the natural size, on white, with `htmlLabels: false`, a Gantt chart 720 px wide (`gantt.useWidth`, else its letters come out tiny) with its dates thinned out evenly so that none touch and today's line only inside the plan and stronger pie colours (`MERMAID_PRINT_CONFIG`, `shared/lib/mermaid.ts`; `drawPdfDiagrams`, `shared/lib/diagram-export.ts`).

### Language, time, fonts

The words are in `share_pdf/words/<language>.json`, one file for each interface language with the same keys; the language is the stored one, else the browser's, else English. Times are on the person's stored time zone, else UTC.

The text is **Noto Sans** (four faces), code **DejaVu Sans Mono**; a character they do not have comes from DejaVu Sans. Both are Debian packages in the bridge's image (`fonts-noto-core`, of which only the four faces stay, `fonts-dejavu-core`, `fonts-dejavu-mono`). Chinese, Japanese, Korean and Arabic letters are in none of them and show as empty boxes; emoji become a plain sign ("✅" as "✔") or are left out. Only the used glyphs are embedded, with a map back to text, so the file is small and can be searched and copied.

### Safe with any text

Text from people and web pages enters the file only as hex strings; links open `http`, `https` and `mailto` only; nothing is fetched while drawing. Parsing is linear in the text's length, with bounded nesting. The export loads the events of its own messages only, never a file's bytes except the pictures it shows, one at a time (80 pictures, 20 MB each, 160 MB read in all).

The PDF is returned in the response with `Content-Disposition: attachment`; nothing is persisted.

---

## Phase 7 — Conversation Reports

Reports are a lightweight moderation signal, separate from sharing.

**`POST /v1/conversations/{userId}/{conversationId}/report`** (auth + CSRF required):

```json
{
  "reason": "Contains harmful content",
  "details": "Optional extended explanation (max 2000 chars)",
  "messageId": "optional-specific-message-uuid"
}
```

Validation:
- `reason` is required; max 120 chars
- A conversation can only be reported once (409 Conflict if already reported)
- If `messageId` is provided, it must belong to the conversation

Side effects:
- Creates `ConversationReportTable` row with `status = "open"`
- Sets `conversations.is_reported = true` and `conversations.reported_at = now()`

There are no endpoints to list or resolve reports via the public API. Report management is expected to be handled by a backend admin process.

---

## Sharp Edges and Behavioral Notes

- **Conversation deletion removes all its shares.** The `conversation_id` FK has `CASCADE DELETE`, so deleting a conversation immediately invalidates all share links for it. Existing recipients get a 404. There is no grace period.

- **Only `full` shares can be forked.** Attempting inference start with `mode: "shared_continue"` for a `branch` or `message` share returns 400. The share mode is enforced strictly because forking requires a complete, coherent message tree.
- **A share made with a private custom agent cannot be continued.** `create_conversation_from_share_record` accepts the snapshot's agent only if it is a platform agent or the importer's own; otherwise 400 *"This conversation was made with a private agent, so it can't be continued."* Before plan 32 it accepted any active agent, which let the importer run someone else's private agent — and tied their conversation to it, so deleting the owner's account would have cascaded into it.
- **Hidden while the owner's account awaits deletion.** `load_active_share` skips shares whose owner has an open `account_deletions` row: the public link answers 404 during the grace period and comes back unchanged if the deletion is cancelled ([account-deletion](account-deletion.md)).

- **Revocation is permanent.** Setting `is_active = false` cannot be reversed via the API. If a user wants to re-share, they must create a new share with a new token.

- **Multiple active shares per conversation are allowed.** An owner can create a `full` share (for a team member who needs to fork it) and a `message` share (for a public post) from the same conversation simultaneously. Revoking one does not affect the other.

- **`expiresAt` defaults to 30 days.** Shares do not default to never-expiring. If the frontend does not send `expiresAt`, the backend applies a 30-day default. The maximum allowed expiry is 365 days from creation.

- **The snapshot embeds blob data as base64.** For conversations with large attachments, `snapshot_json` can be very large (the base64 overhead is ~33%). A conversation with many multi-MB attachments will produce a snapshot that is proportionally larger.

- **No cross-tab share revocation notification.** If an owner revokes a share while a recipient has the page open, the recipient's already-loaded snapshot continues to display normally. The revocation only affects new fetch requests against the token.

- **Reports have a one-per-conversation limit.** A second report attempt for the same conversation returns 409. There is no mechanism to amend or withdraw a report via the public API.

- **PDF export is transient.** The PDF is generated on every request and never cached. Repeated exports of the same conversation re-run the full render pipeline each time.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| DB tables (shares + reports) | [magenticx/dialogue_bridge/core/database/models.py](../../magenticx/dialogue_bridge/core/database/models.py) | `ConversationShareTable`, `ConversationReportTable` |
| Public share endpoint | [magenticx/dialogue_bridge/router/conversations/sharing.py](../../magenticx/dialogue_bridge/router/conversations/sharing.py) | `getSharedConversation()` |
| Shared inference continuation | [magenticx/dialogue_bridge/engine/inference/start.py](../../magenticx/dialogue_bridge/engine/inference/start.py) | `mode == "shared_continue"` |
| Owner share endpoints | [magenticx/dialogue_bridge/router/conversations/conversations.py](../../magenticx/dialogue_bridge/router/conversations/conversations.py) | `shareConversation()`, `revokeConversationShare()`, `getConversationShares()`, `listPdfDiagrams()`, `exportConversationPdf()` |
| Snapshot builder | [magenticx/dialogue_bridge/engine/conversations/conversations.py](../../magenticx/dialogue_bridge/engine/conversations/conversations.py) | `build_share_snapshot()`, `build_message_lineage()`, `clone_branch_to_conversation()` |
| Scoped message selection + PDF | [magenticx/dialogue_bridge/engine/conversations/share_pdf/](../../magenticx/dialogue_bridge/engine/conversations/share_pdf/) | `scope.py` (which messages, turns), `parts.py` (events → cards), `present.py` (how workflows and schedules stand now), `document.py` (`render_conversation_pdf()`), `export.py` (`load_scope()`, `export_pdf()`, `scope_diagrams()`), `markdown.py` + `inline.py`, `blocks.py`, `tables.py`, `charts.py`, `formulas.py`, `cards.py`, `typeset.py` (lines), `flow.py` (pages), `fonts.py`, `pictures.py`, `canvas.py`, `writer.py` (the file) |
| Pydantic schemas | [magenticx/dialogue_bridge/schema/conversations/sharing.py](../../magenticx/dialogue_bridge/schema/conversations/sharing.py) | `ConversationShareIn`, `ConversationShareResponse`, `SharedConversationDetail` |
| Frontend API calls | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `shareConversation()`, `revokeSharedConversationLink()`, `getSharedConversation()`, `startInference()`, `getPdfDiagrams()`, `downloadConversationPdfExport()`; the two together with the drawing: `features/sharing/lib/pdfExport.ts` |
| Frontend types | [magenticx/agentic_ui/src/shared/lib/types/](../../magenticx/agentic_ui/src/shared/lib/types/) | `ConversationShareMode`, `ConversationShareResponse`, `SharedConversationDetail` |
| Citation sources on a share (plan 42) | [magenticx/agentic_ui/src/pages/SharedConvPage.tsx](../../magenticx/agentic_ui/src/pages/SharedConvPage.tsx), [features/chat/hooks/useConversationSources.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useConversationSources.ts), [features/chat/lib/citationText.ts](../../magenticx/agentic_ui/src/features/chat/lib/citationText.ts) | `CitationSourcesContext` provider from `detail.sources`; Copy → numbered references |
| Share UI handlers | [magenticx/agentic_ui/src/features/sharing/handlers/share.ts](../../magenticx/agentic_ui/src/features/sharing/handlers/share.ts) | `handleCreateShareLink()`, `handleRevokeSharedConversation()` |
