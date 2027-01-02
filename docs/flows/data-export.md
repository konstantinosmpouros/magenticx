# Export My Data

A user can download everything mAgenticX holds about them — profile, settings, model providers and MCP servers (never their keys), conversations, messages, attachments, the web pages their answers cite, scheduled tasks, workflow runs, custom agents, skills and workflows — as one `.zip`, from Settings → Data controls. The **dialogue_bridge** builds the archive; the **agents** service streams its part (custom agents, skills, workflow definitions and the list of live pages, which live in `agent_runtime`). The mental model is a **pipe, not a pile**: the archive is never assembled anywhere. A page of rows or a slice of a file is read, written into the zip, sent to the browser and dropped, so neither memory nor disk ever holds more than about a megabyte of it — which matters on Dennis, where 24 GB is shared by every stack on the box. Exports are on by default; `DATA_EXPORT_ENABLED=false` is the kill switch.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>Data controls"] -->|"POST token (CSRF)<br/>then GET download"| B["dialogue_bridge<br/>builds the zip"]
    B -->|"pages + 1 MB slices"| PG[("chat_db")]
    B -->|"GET /users/{uid}/export<br/>framed NDJSON"| A["agents"]
    B -->|"GET …/conversations/{cid}/sources<br/>per conversation"| A
    A -->|"pages + 1 MB slices"| AR[("agent_runtime")]
    B -->|"streamed zip<br/>X-Accel-Buffering: no"| UI
```

---

## The Download — Full Sequence

```mermaid
sequenceDiagram
    participant UI as Browser
    participant B as dialogue_bridge
    participant DB as chat_db
    participant A as agents

    UI->>B: POST /v1/export/{uid}/token {includeAttachments} (CSRF)
    B->>DB: cooldown still running?
    B-->>UI: {token} (60 s, one user, one kind)
    UI->>B: GET /v1/export/{uid}/download?token=… (browser download)
    B->>DB: claim cooldown (atomic UPDATE on users.last_export_at)
    B->>B: take an export slot (max 2, one per user)
    B-->>UI: 200 application/zip — headers sent, body streams
    loop each part, page by page
        B->>DB: next page / next 1 MB slice
        B-->>UI: zip bytes
    end
    loop each conversation (citation sources)
        B->>A: GET /users/{uid}/conversations/{cid}/sources
        A-->>B: {"sources": [...]}
        B-->>UI: zip bytes
    end
    B->>A: GET /users/{uid}/export
    A-->>B: open / data… / close … end
    B-->>UI: zip bytes, then manifest.json, then the zip directory
```

---

## Phase 1 — Token, cooldown, slot

The download is a plain `GET` so the browser can save the stream straight to disk; fetching it through JavaScript would hold the whole zip in browser memory. A bare `GET` could be triggered by any other site on the user's cookies, so it needs a **one-time token** that only the CSRF-protected `POST` can mint: HMAC-signed with the general-purpose session secret, purpose-tagged `export` (so it can never stand in for a DOCX-preview token signed by the same key), bound to the user and the export kind, valid for 60 seconds.

The **cooldown** (one export per user per week, `EXPORT_COOLDOWN_MINUTES`) lives on `users.last_export_at`, not in Redis, because rate limiting fails open and this must not. It is claimed with an optimistic `UPDATE … WHERE last_export_at = <value just read>`, so two racing downloads cannot both win. If the export does not finish, the claim is **handed back** (in a shielded scope, so a client disconnect cannot cancel it), so a dropped connection does not lock the user out for a week. A week because a full export can be tens of GB of egress and disk reads on a VM every other stack shares (measured locally: 53.7 GB in 5 min 36 s).

**Slots** cap concurrency at `EXPORT_MAX_CONCURRENT` (2), one per user. They are leases, not a semaphore, renewed every time a chunk goes out: a lease whose stream never started (client gone before the first byte, so no `finally` ran) or stopped moving expires a stall timeout (+ 60 s) later instead of leaking a slot. Process-local, matching the bridge's single worker and replica.

---

## Phase 2 — Streaming the archive

```mermaid
flowchart TD
    R["rows: keyset pages of 50<br/>one short session per page"] --> Z
    F["attachments: 1 MB substring slices"] --> Z
    U["agents service: framed lines<br/>≤ 1 MB each"] --> Z
    Z["ZipStream: zipfile over a non-seekable pipe<br/>text deflated, files stored, in a worker thread"] --> O["sent at once, then dropped"]
```

**Rows** come in keyset pages (`EXPORT_PAGE_ROWS`), each one short indexed query on its own session — no transaction or connection is held between pages. Messages page on `(conversation_id, id)` through `ix_messages_conversation_id_id`, so each page is an ordered range scan with no sort and nothing spilled to a Postgres temp file. Keyed on `id` rather than `created_at` on purpose: a timestamp can come back at a different precision than it is bound at, which skips rows at a page boundary.

**Attachment bytes** come in `EXPORT_CHUNK_BYTES` (1 MB) `substring` slices, the way attachment downloads already work. Most attachments are stored uncompressed in TOAST (PDFs and images do not compress), so Postgres reads only the slice asked for.

**The zip** is built by `utils/zip_stream.py`: the standard library's `zipfile` writing into a pipe that holds only the bytes not yet sent. The pipe cannot seek, so each entry gets a trailing data descriptor; ZIP64 is on for every entry. Text entries are deflated (messages compress 5-10×), attachment files stored as-is, and every `zipfile` call runs in a worker thread so the bridge's single event loop keeps serving everyone else.

**Backpressure** is free: uvicorn pauses the generator when its write buffer passes 64 KB, so a slow download slows the export rather than filling memory. `X-Accel-Buffering: no` turns off response buffering in every nginx in front (ours already has `proxy_buffering off`; the shared NPM on Dennis honours the header), so the archive is never spooled to a temp file on the way out.

Measured locally: a 40 MB attachment streamed in 0.59 s with a 4.2 MB memory peak; a text-only export of a 296-message account took 0.25 s.

---

## Phase 3 — The agents service's part

`GET /users/{user_id}/export` (internal only) streams framed NDJSON: `{"op":"open","path":…,"encoding":"utf-8"|"base64"}`, `{"op":"data","text":…}` (≤ 1 MiB of text, a multiple of 4 so base64 slices decode on their own), `{"op":"close"}`, and a final `{"op":"end","counts":…}`. Custom agents' version history goes out as `agents/versions.ndjson`, one record per kept version — `slug`, `version`, `kind`, `changes`, `restored_from` (legacy `restored` rows), `based_on`, `created_at`, `spec`, and `files` as `{path: {content, encoding}}` — paged by `(agent_slug, version_no)`; whole rows are fine because one version is bounded by the definition limits (1 MiB of files), and paging keeps many versions from piling up in memory ([agent-version-history](agent-version-history.md)). Workflow definitions (plan 38) follow as `workflows/definitions/workflows.ndjson` (each workflow with its `draft`: `id`, `name`, `description`, `latest_version_no`, timestamps) and `workflows/definitions/versions.ndjson` (every saved version's `spec`, keyed `workflow_id` + `version`), paged by `id` and `(workflow_id, version_no)`; persisted state is not exported. Last comes `pages/pages.ndjson`: every version of every [live page](live-pages.md), with its title and the files and uploads it is made of (names, hashes, sizes, not the files), paged by `(conversation_id, id)`. The bridge copies each frame into the zip. It accepts paths only under `agents/`, `skills/`, `workflows/definitions/` and `pages/`, and every archive path is checked for `..`, absolute paths and control characters before an entry is created.

If the agents service cannot be reached **before** anything was written, the export continues without this part and `manifest.json` says so (`complete: false`, `missing: [...]`). After a frame has been written the zip cannot be rolled back, so a later failure aborts the whole export.

### Citation sources (plan 42)

A conversation's citation sources — the web pages its search tools returned, which its answers cite as `[src:ID]` — live in the agents service (`agent_runtime.conversation_sources`), per conversation. They are exported by the **bridge** as `conversations/sources.ndjson`, one source per line with its `conversation_id` (`{conversation_id, id, url, title, snippet, tool}`), like every other per-conversation part: for each of the user's conversations (trial chats excluded, by the same keyset walk as messages) the bridge calls the existing internal read, `GET /users/{uid}/conversations/{cid}/sources` (at most 500, newest first), over one HTTP client for the whole part, and validates each source again (`keep_valid_sources`: `http(s)` only, capped) before writing it.

Why the bridge and not the agents stream: conversation data is exported per conversation as `conversations/*.ndjson` rows, the bridge owns which conversations are the user's (and which are trial chats), and the agents stream's archive paths are limited to `agents/`, `skills/`, `workflows/definitions/` and `pages/` — the sources are conversation data, not agent definitions.

**Fail-open.** The first sources call that fails (unreachable, non-2xx, or an unexpected body) ends this part: the rows already written stay, `manifest.json` lists `citation sources (the agents service was unavailable)` in `missing` (so `complete: false`), and the export carries on — one failed call, not one timeout per conversation.

---

## The Archive

```text
README.md                            what each file is
account/profile.json                 profile (allowlisted columns, incl. time_zone, last_client and locale — the browser's
                                     last IANA zone and language tag the agent reads the clock in)
account/avatar.webp                  the profile photo, if set
account/problem_reports.ndjson       the bugs you reported: words, source, version, device, created_at;
                                     archive_path = where the picture is (null in text-only)
account/problem_reports/<id>.webp    those pictures, full export only
account/preferences.json             settings, incl. onboarding (the "Get started" checklist: lesson states + hidden)
account/tool_preferences.ndjson
account/mcp_servers.ndjson           the MCP servers added on the Plugins page (plan 46): server_id, kind, catalogue_id,
                                     display_name, url, auth_type, auth_header (the name only), enabled, trusted, web_search,
                                     installed_at, tools (the approved tool names) — never a key or OAuth setting
account/providers.ndjson             the model providers you set up (plan 47): provider_id, state, dates,
                                     model_count — never the key
account/model_servers.ndjson         your custom model servers (plan 47 §3.12): id, name, base_url,
                                     needs_key, models and their context windows — never the key
account/model_choices.ndjson         your model per agent slot (plan 47): agent_slug, slot, model_spec, updated_at
account/sign_in_methods.ndjson       the other sign-in methods you linked: id, provider, email, created_at, last_used_at
account/devices.ndjson               the devices you are signed in on: id, kind, device, system, browser, created_at, last_seen_at
account/secrets.ndjson               the stored keys and tokens (plan 46): id, purpose, hint (last 4, keys only),
                                     issuer, expires_at, created_at, updated_at, last_used_at, daily_uses [{day, uses}]
                                     — never the value, its wrapped key or its ciphertext
conversations/conversations.ndjson
conversations/groups.ndjson          the groups made in the sidebar: id, name, position (a conversation names its own in group_id)
conversations/messages.ndjson        one message per line, with conversation_id (and any manual compaction)
conversations/message_usage.ndjson   where each answer's tokens went: main agent and each sub-agent, by model
conversations/tool_usage.ndjson      what each answer's tools took (plan 41): calls, errors, time, output size — never input or output
conversations/connector_activity.ndjson  what the agents did with each connector: tool, calls, errors, conversation — never what was sent or read
conversations/tasks.ndjson           background sub-agent tasks (plan 41): what each was asked, by which answer,
                                     how it ended and what it spent — without its event log
conversations/sources.ndjson         citation sources (plan 42): one web page per line, with conversation_id
conversations/attachments.ndjson     archive_path = where its file is (null in text-only); source_url = where an answer's saved remote image came from
conversations/reports.ndjson
conversations/shares.ndjson          which conversations were shared — never the link token
scheduled_tasks.ndjson
scheduled_task_runs.ndjson           one per run of a task, by the clock or by hand: message_id (the answer), outcome, short error
schedule_fires.ndjson               one per schedule fire (tasks and workflows): slot, status, attempts, run id, short error
workflows/schedules.ndjson           one per scheduled workflow: cadence, static inputs, status, next/last run
workflows/groups.ndjson              workflow_id and group_id, one per workflow that is in a group
workflows/runs.ndjson                one workflow run per line (status, inputs, error, version; never the engine's thread id)
workflows/run_events.ndjson          every AG-UI event of every run, with run_id + seq + execution ids
attachments/<id>/<safe name>         full export only
agents/agents.ndjson + agents/<slug>/<files>
agents/versions.ndjson               every kept version of each custom agent, whole: spec + files inline
skills/skills.ndjson + skills/<name>/<files> + skills/assignments.ndjson
workflows/definitions/workflows.ndjson + versions.ndjson   from the agents service
pages/pages.ndjson                       from the agents service
manifest.json                        counts, sizes, missing parts — written last
```

---

## Model providers in the archive (plan 47)

`account/providers.ndjson` lists the user's configured model providers — `provider_id`, the derived `state` (`configured`, `validated`, `active`, `inactive`, `broken`), `enabled`, `validation`, `validated_at`, `last_checked_at`, `broken_at`, `disabled_at`, `broken_reason`, `models_fetched_at`, `model_count`, `embedding_model`, `options` (Anthropic's workspace id), `created_at`, `updated_at` — and `account/model_choices.ndjson` the per-agent model choices (`agent_slug`, `slot`, `model_spec`, `updated_at`). Both are read with explicit column lists (`EXPORT_COLUMNS` in `engine/account/providers/export.py`, `_MODEL_OVERRIDES` in `engine/account/data_export/columns.py`); never the key, the secret id or the model list itself. `account/model_servers.ndjson` lists the custom model servers the user added (`EXPORT_SERVER_COLUMNS`: `id`, `name`, `base_url`, `needs_key`, `models` with their facts and typed context windows, `created_at`, `updated_at`); a server's key is not on that row. The key's hint and dates are in `account/secrets.ndjson` with the other stored secrets. See [keys-and-providers](keys-and-providers.md).

## Sharp Edges and Behavioral Notes

- **Open during an account's deletion grace period.** The three export routes use `validate_userId_even_if_pending`, so a user whose account awaits deletion can still download their data — the pending screen offers it ([account-deletion](account-deletion.md)).

- **Allowlists, not `SELECT *`.** Every exported column is named in `engine/account/data_export/columns.py`. A column added to any of these tables later is not exported until someone adds it there — so a future secret can never ship by accident.
- **The agent's working files are not exported as such.** Since plan 36 they live in `agent_runtime.conversation_files`; the export carries the attachments — uploads and the files the agent *presented* (snapshotted on the answer), plus generated files captured before plan 36, and the pictures from other sites an answer showed and the chat saved on it (`origin = "remote_image"`, with `source_url`) — i.e. what the user was shown. Offloaded tool results, summarised history and unpresented scratch files are agent internals, like checkpoints.
- **Workflow runs are exported run by run** (plan 38): the bridge's own `workflow_runs` rows by keyset on `id`, then each run's `workflow_run_events` by `seq`. An event stored truncated is exported as its truncation marker. The run's `thread_id` is the engine's internal handle, not user data, and is left out.
- **Stored secrets are listed by the secrets store itself** (plan 46). `account/secrets.ndjson` comes from `engine/account/user_secrets.py` `export_rows` (keyset pages by id, one short session per page from the exporter's own session factory), so the exporter never names the `user_secrets` table and the ciphertext columns are not even selected. `account/mcp_servers.ndjson` replaces the row's tool snapshot with the list of its tool names and leaves out the OAuth settings. See [secrets](../architecture/secrets.md) and [mcp-servers](mcp-servers.md).
- **Never exported:** the value of any stored secret (or its wrapped data key and ciphertext), session or refresh tokens, CSRF secrets, share-link tokens and snapshots, raw agent event logs (`messages.raw_events`), message embeddings, agent memories (the user's choice), and the shared copies of remote skills (exported as references with source, commit and licence).
- **A cut download is not a valid zip.** `manifest.json` and the zip directory are written last, so a stream that stops early fails to open rather than passing for a partial archive.
- **A client that stops reading is cut off.** Under backpressure a write simply waits — forever, if the client neither reads nor disconnects — and the generator, suspended at its `yield`, cannot notice. `StallGuardedStreamingResponse` bounds every write by `EXPORT_STALL_SECONDS` (5 min); past it the download is abandoned and the generator closed, which frees the slot and hands the cooldown back.
- **One export is capped at `EXPORT_MAX_BYTES_PER_SECOND`** (25 MiB/s, ~200 Mbit/s), so a fast client cannot take most of the uplink and disk reads of a VM every other stack shares. A slow client is already slower and is not delayed further.
- **`EXPORT_MAX_SECONDS` (6 h) is only a backstop.** It used to be the 30-minute limit that cut off large exports on ordinary connections; at the rate cap 6 h covers ~500 GiB.
- **The bridge has a 512 MB memory cap on Dennis** (`deploy.resources.limits.memory`). An export uses a few MB; the cap only matters if something runs away, and then only the bridge restarts.
- **The cooldown applies to both kinds of export.** A text-only export starts the week too.

---

## File Map

| Concern | File | What to look for |
| --- | --- | --- |
| Token, cooldown, slots, paging, the archive | [magenticx/dialogue_bridge/engine/account/data_export/](../../magenticx/dialogue_bridge/engine/account/data_export/) | allowlists, `claim_export`, `_ExportSlots`, `stream_export` |
| Secrets and MCP servers rows | [magenticx/dialogue_bridge/engine/account/user_secrets.py](../../magenticx/dialogue_bridge/engine/account/user_secrets.py), [data_export/](../../magenticx/dialogue_bridge/engine/account/data_export/) | `export_rows()`; `_MCP_SERVERS`, `_mcp_server_rows()` |
| Providers, model servers, model choices | [magenticx/dialogue_bridge/engine/account/providers/export.py](../../magenticx/dialogue_bridge/engine/account/providers/export.py), [data_export/](../../magenticx/dialogue_bridge/engine/account/data_export/) | `EXPORT_COLUMNS`, `EXPORT_SERVER_COLUMNS`, `export_row()`; `_provider_rows()`, `_model_server_rows()`, `_MODEL_OVERRIDES`, `_model_override_rows()` |
| Streaming zip | [magenticx/dialogue_bridge/utils/zip_stream.py](../../magenticx/dialogue_bridge/utils/zip_stream.py) | `_Pipe`, `ZipStream`, `check_archive_path` |
| Routes | [magenticx/dialogue_bridge/router/account/export.py](../../magenticx/dialogue_bridge/router/account/export.py) | status, token, download |
| Settings | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `ExportSettings` |
| Cooldown column + index | [magenticx/dialogue_bridge/core/database/migrations/versions/0028_export_cooldown_index.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0028_export_cooldown_index.py) | `users.last_export_at`, `ix_messages_conversation_id_id` |
| Agents-service stream | [magenticx/agents/utils/data_export.py](../../magenticx/agents/utils/data_export.py), [router/export.py](../../magenticx/agents/router/export.py) | frames, paging, slicing; workflows via `WorkflowStore.page_workflows` / `page_versions` |
| Workflow runs + schedules | [magenticx/dialogue_bridge/engine/account/data_export/](../../magenticx/dialogue_bridge/engine/account/data_export/) | `_WORKFLOW_RUNS`, `_WORKFLOW_RUN_EVENTS`, `_WORKFLOW_SCHEDULES`, `_workflow_run_rows`, `_workflow_schedule_rows`, `_UPSTREAM_PREFIXES` |
| UI | [magenticx/agentic_ui/src/features/settings/hooks/useDataExport.ts](../../magenticx/agentic_ui/src/features/settings/hooks/useDataExport.ts), [DataControlsTab.tsx](../../magenticx/agentic_ui/src/features/settings/components/profile_parts/DataControlsTab.tsx) | token → browser download |
