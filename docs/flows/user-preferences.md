# User Preferences

User preferences capture per-user settings that persist across sessions: whether suggestions are shown, how agents are personalized (personality preset + custom instructions), whether agent memory and cross-conversation recall are active, and which voice voice mode and read-aloud speak in. The source of truth is a single row in the `user_preferences` PostgreSQL table, one per user. The frontend caches preferences in IndexedDB for instant rehydration on page load, applies them optimistically in React state, and writes changes back to the database via a single `PUT` endpoint. The backend reads preferences directly from the database for any server-side decisions (voice session config, voice language, per-run personalization, the memory gates).

**Tool enablement is NOT a user preference.** There is no global "enabled tools" set here anymore. Tools are declared **per agent** (in the agent's `agent.yaml`), and a user switches MCP tools **per (user, agent)** on the agent's page; those choices live in `chat_db.user_agent_tool_prefs`, not in `user_preferences`. See [§ Tool control moved to the Agents tab](#tool-control-moved-to-the-agents-tab) below and [catalog.md](catalog.md).

**Where preferences surface in the UI.** The settings modal (`ProfilePanel`, opened from the sidebar profile menu) mirrors ChatGPT's section taxonomy: theme, follow-up suggestions, and per-message token usage live under **General**; the style controls — **Custom instructions** (opened in its own dialog) and the **Personality** preset select — plus the agent-memory (`useMemory`) and reference-chat-history (`searchPastConvs`) toggles and the **Search model** (the embedding model conversation search runs on, [conversation-embeddings](conversation-embeddings.md)) under **Personalization**; the realtime voice + spoken language under **Voice**; per-(user, agent) tool disabling on each agent's page (Agents → an agent → Tools). The old Workspace group (Skills, MCP Servers) and the Plugins stub left Settings for the **Plugins page** (`/plugins`, plans 39 and 51): one catalogue of skills and MCP servers (Browse) and what you added (Installed). Sections mirrored from ChatGPT that aren't built yet render a "Not implemented yet" placeholder. Legacy persisted tab ids (`profile`/`appearance`/`archived`) are remapped to `account`/`personalization`/`data-controls` on load; `skills`, `mcp` and `plugins` open `/plugins?tab=installed` (`skills`, `mcp`) or `/plugins` (`plugins`) instead of the panel.

---

## Services Involved

```mermaid
flowchart LR
    Browser["Browser<br/>(React SPA)"] -->|"GET/PUT /api/v1/preferences/:userId"| nginx["nginx :8050"]
    nginx -->|"GET/PUT /v1/preferences/:userId"| bridge["dialogue_bridge :8002"]
    bridge -->|"SELECT / UPSERT"| pg[("chat_postgres :5432<br/>user_preferences")]
    bridge -->|"normalize voice"| voice_cfg["voice session config<br/>(voice.py)"]
```

---

## Full Sequence — Load and Apply Preferences

The sequence below shows the full lifecycle from app start through a preference change.

```mermaid
sequenceDiagram
    participant B as Browser
    participant IDB as IndexedDB (mx_ui_state)
    participant DB_API as dialogue_bridge /v1/preferences
    participant PG as chat_postgres

    B->>IDB: loadUISnapshot(userId)
    alt snapshot exists
        IDB-->>B: UISnapshotSerializable (includes preferences)
        B->>B: hydrate React state from snapshot
    else no snapshot
        B->>DB_API: GET /v1/preferences/{userId}
        DB_API->>PG: SELECT user_preferences WHERE user_id = ?
        alt row exists
            PG-->>DB_API: preference row
        else no row
            DB_API-->>B: default UserPreferences{}
        end
        DB_API-->>B: normalized UserPreferences
        B->>IDB: saveUISnapshot(userId, state)
    end

    Note over B: User changes a preference
    B->>B: optimistic update (React state)
    B->>DB_API: PUT /v1/preferences/{userId} (CSRF token)
    DB_API->>PG: UPSERT user_preferences SET ... WHERE user_id = ?
    PG-->>DB_API: updated row
    DB_API-->>B: normalized UserPreferences
    B->>IDB: saveUISnapshot(userId, state)
    alt error
        DB_API-->>B: error response
        B->>B: rollback optimistic update
    end
```

---

## Phase 1 — Database Schema

The `user_preferences` table has a one-to-one relationship with `users`. A row is only created on the first `PUT` — before that, `GET` returns default values from the application layer, never from a real row.

| Column | DB Type | Default | Description |
| --- | --- | --- | --- |
| `id` | String (UUID) | `gen_uuid()` | Row PK |
| `user_id` | String (FK) | — | FK to `users.id`; UNIQUE; cascade delete |
| `suggestions_enabled` | Boolean | `true` | Show/hide starter suggestion chips in the chat UI |
| `search_past_convs` | Boolean | `false` | Opt-in: attach the deep-agent `search_past_conversations` memory tool. Migration `0011`. |
| `use_memory` | Boolean | `true` | On by default: gates a deep agent's persistent memory (AGENT.md `/memories/` mount + future memory folder). Threaded into the run config; turn off to run agents without their stored memory. Migration `0012`. |
| `improve_model` | Boolean | `false` | Opt-in: whether the user allows their conversations to be used to improve future models (Settings → Data controls). Stored only — nothing reads it yet. Migration `0027`. |
| `personality` | String | `"default"` | Personality preset id for agent responses (`default` = no injected directive). Fail-closed against the preset registry. Migration `0015`. |
| `custom_instructions` | JSON | `{}` | `{enabled, nickname, occupation, traits, about}` — user-authored instructions injected into deep-agent prompts while `enabled`. Migration `0015`. |
| `voice_mode_voice` | String | `"alloy"` | OpenAI Realtime voice identity |
| `onboarding` | JSONB | `{}` | The "Get started" checklist: `{"lessons": {id: "done" \| "skipped"}, "hidden": bool}`. Kept **out** of the `PUT` payload; written only by the onboarding routes. Migration `0072`. See [Get started checklist](#get-started-checklist-onboarding). |
| `updated_at` | DateTime | `func.now()` | Auto-updated on every write |

All boolean columns use explicit `bool()` coercion on insert/update to guard against string values arriving from JSON.

> The old `tools` JSON column (the global `{disabled: [{serverId, toolName}]}` blob) was **dropped** in migration `0016_retire_enabled_tools`. Global tool enablement no longer exists; tool control is per (user, agent) and lives on the agents service (see below).

---

## Phase 2 — API Endpoints

Both endpoints live under `/v1/preferences/{user_id}` in `dialogue_bridge`.

### GET — Fetch Preferences

Returns the current preferences for the user. If no row exists, returns a default `UserPreferences` object with all fields at their application defaults. No row is created by a `GET`.

**Response shape:**

```python
class UserPreferences(BaseModel):
    suggestionsEnabled: bool           # default: True
    searchPastConvs: bool              # default: False
    useMemory: bool                    # default: True
    improveModel: bool                 # default: False (opt-in)
    personality: str                   # default: "default" (fail-closed to preset registry)
    customInstructions: CustomInstructions  # {enabled, nickname, occupation, traits, about}
    voiceModeVoice: str                # default: "alloy"
```

Voice and language values are normalized before return — invalid DB values are silently corrected to defaults (see Phase 4).

### PUT — Upsert Preferences

Writes the complete preferences object for the user. If a row exists, all fields are updated. If no row exists, a new row is inserted.

- **Auth required:** valid `user_id` (session-validated) + CSRF token
- **Returns:** the normalized, persisted `UserPreferences` object

The `PUT` is always a full replacement — there is no partial `PATCH`. The frontend always sends the full current state of preferences. Two columns sit outside this document and are never touched by the `PUT`: `last_approval_mode` (the `…/approval-mode` routes) and `onboarding` (the `…/onboarding` routes below).

### Get started checklist (onboarding)

A new user sees a "Get started" card of short lessons, in this order: `provider`, `chat`, `agent`, `automation`, `plugin`, `files`, `personalize` (`ONBOARDING_LESSON_IDS` in `schema/account/preferences.py`). Its state is `user_preferences.onboarding` (JSONB, NOT NULL, default `{}`), handled by `engine/account/onboarding.py`.

| Route | Guards | Body | Returns |
| --- | --- | --- | --- |
| `GET /v1/preferences/{user_id}/onboarding` | owner (`validate_userId`), `onboarding_read_rate_limit` (120 / 60 s) | — | `OnboardingState` |
| `PATCH /v1/preferences/{user_id}/onboarding` | owner, CSRF, `onboarding_write_rate_limit` (60 / 60 s) | `OnboardingPatch` | `OnboardingState` |

```json
{"lessons": {"provider": "done", "chat": "skipped"}, "hidden": false}
```

- **Read.** No row, or `{}`, reads `{"lessons": {}, "hidden": false}`: card shown, no lesson met. A `GET` writes nothing. The stored document is read leniently: an unknown lesson id or state is dropped, a non-object reads as the defaults, a non-bool `hidden` reads `false`.
- **Patch.** `{"lessons"?: {id: "done" | "skipped"}, "hidden"?: bool}`, `extra="forbid"`, `hidden` strict. At least one of the two must carry a value (an empty patch is a 422). Lessons are merged key by key over what is stored; a lesson that is `done` stays `done` (a later `skipped` is ignored), `skipped` → `done` is allowed. `hidden` is set when sent; the UI no longer sends it (there is no Hide button and no way back): the card is simply gone once every lesson is done or skipped. `hidden` stays for the newcomers-only rule (existing accounts were set to `hidden: true` by migration `0072`). The row is created when missing (`INSERT … ON CONFLICT DO NOTHING`) and locked (`SELECT … FOR UPDATE`) for the read-modify-write, so two quick PATCHes never lose a lesson. One `onboarding_updated` log event per write, carrying only the lesson ids/states and the `hidden` flag.
- **Newcomers only.** The welcome story and the tour already run only for brand-new accounts, and the checklist follows them. Migration `0072_user_onboarding` marks every user that exists when it runs `{"lessons": {}, "hidden": true}` (an existing row is updated only when its document is empty; a user without a row gets one, every other column at its default). Accounts created after the release read `{}` and see the card.
- **Export and deletion.** `onboarding` is a column of `account/preferences.json` in the data export; the row goes with the user on account deletion.

---

## Phase 3 — Preference Categories

### Suggestions

`suggestionsEnabled` is a boolean flag. When `false`, the frontend hides the starter suggestion chips that appear in empty conversations. The backend catalog suggestions endpoint (`GET /v1/catalog/suggestions`) is still called — the frontend simply does not render the result.

### Search Past Conversations

`searchPastConvs` is an opt-in (default `false`) that gates the deep-agent `search_past_conversations` memory tool. Unlike most preferences, it **is** applied server-side: when a run starts, the bridge reads it and threads it into the agents `/stream` request config under `context.search_past_convs`, and the deep agent attaches the tool only when it is true (see [conversation-embeddings](conversation-embeddings.md)). Off by default, so a user gets cross-conversation recall only after enabling it here. **It needs a search model:** while the user has none (`GET /v1/providers/{uid}/embedding-model` → `state: unset`), the switch cannot be turned on — it stays focusable with `aria-disabled`, and the reason ("Needs a search model: …", linking to Settings → Providers or pointing at the Search model row) is its tooltip and hint. A user who already had it on is never switched off for them: when the model goes away or its provider is off, the switch stays on and the hint says "Paused. …" with the reason (the tool then answers `409 embedding_model_missing` / `provider_inactive`).

### Agent Memory

`useMemory` is on by default (`true`) and gates a deep agent's **per-(user, agent) persistent memory**: the `/memories/` mount holding `AGENTS.md` (a compact index injected as always-on context) plus `entries/<name>.yml` detail files the agent reads on demand, and the built-in **`remember`** tool that writes them. Like `searchPastConvs`, it is applied server-side and **per run**: the bridge threads it into the agents `/stream` request config under `context.use_memory`, `BaseAgent.__init__` parses it into `self.use_memory`, and the deep-agent build dynamically includes or omits the memory wiring — when false, `load_agent_md()` returns `[]`, `_build_composite_backend()` drops the `/memories/` mount, and `remember` isn't attached. Turning it off lets a user run an agent with no stored memory, no agent code change. Distinct from `searchPastConvs`: this gates the agent's own memory (read + write), that one gates cross-conversation message search.

### Personality & Custom Instructions

The two style preferences (Settings → Personalization) mirror ChatGPT's taxonomy:

- **`personality`** — one preset id from the registry (`default`, `professional`, `friendly`, `candid`, `quirky`, `efficient`, `cynical`, `nerdy`). Each non-default preset maps to a style directive the agents service injects into the system prompt; `default` injects nothing, so the agent keeps its own voice. The id is validated **fail-closed** at every layer (frontend normalizer, bridge schema validator, agents runtime parse) — an unknown id silently collapses to `default`, same stance as voice normalization.
- **`customInstructions`** — the user-authored document `{enabled, nickname, occupation, traits, about}` edited in the dedicated dialog (opened from the Personalization tab; the dialog saves the whole document in one `PUT` and closes only on success). Field lengths are capped identically on both sides (nickname 100, occupation 150, traits/about 1500 — `CUSTOM_INSTRUCTIONS_LIMITS` on the client, `max_length` in the bridge schema, re-capped in the agents runtime); control characters are stripped at the bridge boundary. The `enabled` flag lets the user keep the text saved without applying it.

Both are applied **server-side per run** — see Phase 6. Instruction content is treated as user PII: the bridge logs only the preset id and the enabled flag, never the text.

### Voice Mode Voice

The voice used for OpenAI Realtime API sessions. The set of valid voices is controlled by the `REALTIME_SUPPORTED_VOICES` environment variable (comma-separated), which defaults to:

`alloy`, `ash`, `ballad`, `cedar`, `coral`, `echo`, `marin`, `sage`, `shimmer`, `verse`

The frontend renders each voice with a label, gender, and description sourced from the `REALTIME_VOICES` constant in `shared/lib/consts/voice.ts`. The stored value is always a lowercase string matching the OpenAI voice name.

### Voice Mode Language

There is none. Voice mode infers the one or two languages the user likely
speaks from the conversation's script and the browser's languages, per session,
and keeps the model to them — see [voice-mode § Voice Instructions](voice-mode.md#voice-instructions).

The language controls the text injected by the voice instruction builder, not any transcription model. The Realtime session pins no transcription locale, and Whisper-based dictation uses its own language detection independently.

### Interface language

The language of the interface itself (plan 54; menus, buttons, toasts), picked
in the account menu's **Language** dialog or on the login page. It is **not**
the reply language or voice mode's language: those stay inferred per
conversation (above). Stored as `user_preferences.ui_language` (`String(16)`,
nullable; `NULL` = "Auto (browser)", migration `0083_user_ui_language`).

| Route | What |
| --- | --- |
| `GET /v1/preferences/{uid}/ui-language` | `{"uiLanguage": "el" \| "en" \| null}`; owner only; `ui_language_read_rate_limit` |
| `PUT /v1/preferences/{uid}/ui-language` | Body `{"uiLanguage": "el" \| "en" \| null}` (required key, extra keys refused, unknown code 422); CSRF; owner only; `ui_language_write_rate_limit`; logs `ui_language=<code\|auto>` |

The allowed codes are `UI_LANGUAGES` in `schema/account/preferences.py`, kept
equal to the UI's registry by `tests/agentic_ui/i18n-registry.test.ts`. A
stored code that is no longer shipped reads back as `null` (Auto), never an
error. The full `GET /v1/preferences/{uid}` also returns `uiLanguage`, but the
full `PUT` ignores it and echoes the stored value, so a settings save can never
reset the language. The field is in the data export.

The browser keeps its own copy (`localStorage` `mx_ui_language`) so the first
frame is already in the right language, before sign-in too. After sign-in the
UI reconciles the two: the account wins; an account with no value takes a pick
made on the login page. Frontend side: [i18n](../development/i18n.md).

### Research preferences

Deep Research's source rules and defaults (plan 06, **Settings → Research**),
stored as `user_preferences.research` (JSONB, `{}` = never set, migration
`0087_research_preferences`). Like the interface language they have their own
route, so a settings save from an older cached UI can never wipe a deny list.

| Route | What |
| --- | --- |
| `GET /v1/preferences/{uid}/research` | `{denyDomains, allowDomains, preferPrimary, defaultDepth, defaultTemplate}`; the defaults (`[]`, `[]`, `false`, `standard`, `executive_summary`) when never set; owner only; `research_prefs_read_rate_limit` |
| `PUT /v1/preferences/{uid}/research` | The same document as a full replace (`ResearchPreferences`, extra keys refused); CSRF; owner only; `research_prefs_write_rate_limit`; returns it normalised; logs counts only, never a domain |

Each list holds at most 200 **hostnames** (≤ 253 characters): a value is
trimmed, lowercased, its trailing dot and a leading `www.` dropped and
IDNA-encoded, then de-duplicated in order; a URL, a path, a port, credentials,
an IP address or a single label is a 422. `denyDomains` and `allowDomains` are
**enforced** by the agents service (a denied page is never read or cited; a
non-empty allow list keeps the research to those domains and their
subdomains); `preferPrimary` is a **hint** to the agent. The defaults are what
a research uses when the user skips its "How deep?" / "Report format"
questions. A stored document from an older rule still loads (bad entries
dropped, valid deny entries kept).

A hidden (command) agent's run carries the document as `research_policy`
(`engine/agents/command_agents.command_agent_context`) once it differs from the
defaults; the agents service re-validates it, fail-closed on the deny list. See
[deep-research § The source policy](deep-research.md#phase-4--the-source-policy-settings--research).
The document is in the data export.

### Time Zone and Locale (not a preference)

Not set in Settings and not on `user_preferences`: the browser sends its IANA
time zone and language tag with every run start, and the bridge keeps the last
valid pair on the user's row (`users.time_zone`, `users.locale`). Each new
user message then carries the local date, time, zone and locale in a
`<context>` line stored in the checkpoint, never in the system prompt, so the
prompt cache holds. Details:
[inference-streaming § Local time](inference-streaming.md).

---

## Tool control moved to the Agents tab

Per-**agent** tool overrides live in `chat_db.user_agent_tool_prefs` (bridge-owned)
and ride the run config beside `use_memory` and `personalization` — see
[tool-harness](../development/tool-harness.md). What follows concerns the retired
*global* tool preference, which was a different thing.

Tool enablement used to be a global user preference: the frontend subtracted a global `tools.disabled` set from the full catalog, computed an `enabledTools` list, and sent it on every inference request. **That model is fully retired.** `user_preferences.tools` no longer exists, the request no longer carries `enabledTools`, and the bridge no longer forwards a `config["tools"]` list to the agents service.

Tools are now owned by the agents service:

- **Declared per agent.** A deep agent declares its tool set (native + MCP) in its `agent.yaml` `tools:` list. A `YamlDeepAgent` resolves those tools from its spec at build time, independently of any request — the client no longer tells the agent which tools to attach.
- **Switched per (user, agent).** On the agent's page (**Tools**), a user can disable a declared MCP tool or enable another MCP tool for that agent. The bridge stores the choice in `chat_db.user_agent_tool_prefs`, not in `user_preferences`, and sends it on the run config. The agent's effective MCP set is `(declared ∪ enabled) − disabled` (`BaseAgent._filter_live_tools`).
- **Only enabled servers' tools (plan 39 B3, plan 46).** The user adds MCP servers to their library on the Plugins page (`chat_db.user_mcp_servers`) and can switch each on or off. For the built-in server (Tavily) plan 39's rule still holds: the bridge hides an undeclared tool of a server that is not added (or is switched off) from the agent's Tools rows and drops its key from the run's `tool_config.enabled` (`filter_tool_config`); a tool the agent declares always loads (Q6). Removing the built-in server keeps its per-tool choices for when it is added back. See [tool-harness § The user's servers](../development/tool-harness.md#the-users-servers--the-plugins-library-plan-39-b3-plan-46).
- **MCP servers are added in Plugins, switched per agent.** **Plugins** lists the catalogue on Browse and the user's own servers on Installed, each with its own page (add, sign in, test, edit, switch single tools off, remove) and the `mcp.json` view ([mcp-servers.md](mcp-servers.md)). An added server's tools appear on each agent's Tools tab, where they are switched on or off. A built-in server an agent's own definition lists loads even when not added, and its Tools tab says so on the server's card ("not in your Plugins, this agent lists it").
- **MCP can be switched off.** With `MCP_GATEWAY_URL` empty no MCP connection is made at all: the built-in catalogue is empty, the Agents tab offers no Tavily tools to add, and an agent's declared MCP tools still list, but as unavailable ("MCP is not enabled on this deployment"). The bridge sends no MCP access bundle, so runs use the agent's own tools only. See [catalog.md § Phase 2](catalog.md#phase-2--tool-catalog).
- **LangGraph agents are unaffected.** A LangGraph agent (none ships today) reaches RAG through a graph **node** that calls `rag_service` over HTTP — retrieval is never a bound tool — so it has no tool set to disable and an empty request tool list changes nothing for it.

Because none of this is a `user_preferences` field, none of the mutation/normalization/IndexedDB flow below applies to tool control.

### User-server tools (plan 46)

The tools of a server the user added themselves — a vendor catalogue server (GitHub, Notion, …) or their own `r-…` server — are not known to the agents service's catalogue (it is process-wide and lists built-in tools only). The bridge adds their rows to an agent's Tools tab from each server's approved tool snapshot (`engine/agents/tools.py` `user_server_tool_rows`, appended after the agents service's rows):

| Row field | Value for a user-server tool |
| --- | --- |
| `key` | `<server_id>/<tool name>` (e.g. `r-my-tools/search`, `notion/search`) |
| `declared` | always `false`: an agent definition may never name a user's own server (a declared `r-…` key is rejected at save), so these tools are **off on every agent** until the user switches them on |
| `enabled` | `false` in the row; the user's choice in `user_agent_tool_prefs` applies over it like any MCP tool |
| `approval` | `true`: **Ask first** is on by default |
| `category` | from the server's `readOnlyHint` / `destructiveHint` (no hint: `destructive`), for display only — no approval mode relaxes on it |
| `approvalLocked` | `false`: an ordinary switch the user can turn off, whether or not the server is marked Trusted (trust plays no part in approvals). The only locked gates left are `execute` (on) and the UX tools (off) |
| `available`, `unavailableReason` | `false` with a reason when the server's health is `changed` ("This server's tools changed: review them in Plugins."), `blocked` ("This server's address isn't allowed.") or `auth_required` ("This server needs you to sign in again in Plugins.") |
| `serverId`, `serverKind`, `trusted` | new fields (plan 46): the server id, `catalogue` or `remote`, and the stored `trusted` flag (mirrored, unused for approvals; the UI ignores it). `null` on every other row |
| `serverInstalled` | `true` |

Only enabled servers contribute rows; a switched-off server's tools disappear from every agent until it is switched on again.

**Ask first by default, at run time.** The agents gate only the keys `tool_config.approvals` names, so the bridge writes the default into the run: `default_ask_first` (`engine/agents/mcp_access.py`) sets `approvals[key] = true` for every approved tool key of the user's non-built-in servers that has no explicit choice. An explicit choice either way wins. These switches count only in "Ask for selected tools": in "Ask before changes" every MCP tool asks whatever its switch says, in Autopilot none does (`ApprovalPolicy.decide`).

**Removing a server** deletes its `<server_id>/…` rows from `user_agent_tool_prefs` (not the built-in server's, which are kept for when it is added back), its stored keys and OAuth tokens. Migration `0058` deleted every `arxiv/…` pref when arXiv was dropped.

---

## Phase 4 — Normalization and Fallback

Both the GET and PUT handlers normalize voice and language values before storing or returning them. This guarantees the API always returns a valid, usable preference regardless of what is in the database.

```mermaid
flowchart TD
    A[incoming voice value] --> B{provided and non-empty?}
    B -->|no| C[use REALTIME_DEFAULT_VOICE env var]
    B -->|yes| D{in REALTIME_SUPPORTED_VOICES?}
    D -->|yes| E[use as-is]
    D -->|no| C
    C --> E
```

The same pattern applies to language: if the value is missing or not in `{"english", "greek"}`, it falls back to `"english"`.

**Fallback chain (voice session):**

```text
1. Value from request payload (per-request override)
2. Value from user_preferences row in DB
3. REALTIME_DEFAULT_VOICE env var
```

The voice.py utility `preferred_realtime_voice` implements this chain (voice mode has no language preference); voice mode's speak route and the read-aloud routes call it.

---

## Phase 5 — Frontend State and Sync

The frontend manages preferences across three layers: React state (live updates), IndexedDB (fast rehydration), and the database API (durable persistence).

### Hydration Order on Page Load

1. `loadUISnapshot(userId)` reads IndexedDB — if preferences are in the snapshot, they are applied immediately to React state with no API call
2. If no snapshot, `getUserPreferences(userId)` fetches from the backend and then saves to IndexedDB

### Mutation Flow (usePreferencesHandlers)

Every preference mutation follows the same pattern:

```text
1. Apply change to React state immediately (optimistic)
2. PUT to /api/v1/preferences/{userId}
3. On success: call persistUIState() to sync IndexedDB
4. On error: rollback React state to previous value + show toast
```

The handlers are:

| Handler | What it changes |
| --- | --- |
| `handleToggleSuggestionsEnabled()` | Flips `suggestionsEnabled` |
| `handleToggleSearchPastConvs()` | Flips `searchPastConvs` (memory-tool gate) |
| `handleToggleUseMemory()` | Flips `useMemory` (agent persistent-memory gate) |
| `handleToggleImproveModel()` | Flips `improveModel` (Data controls → "Improve the model for everyone") |
| `handleSelectPersonality(id)` | Sets `personality` (no-op when unchanged) |
| `handleSaveCustomInstructions(doc)` | Replaces the whole `customInstructions` document; returns success so the dialog closes only when persisted |
| `handleSelectVoiceModeVoice(voice)` | Sets `voiceModeVoice` |

All handlers build their payload through a shared `snapshotPrefs(overrides)` + `persistPrefs(next, errorTitle)` pair: the snapshot always carries **every** field (the `PUT` is a full replacement, so a handler that omitted a field would silently wipe it), and the persist helper owns the optimistic-update/rollback/toast flow once.

### Cross-Tab Consistency

There is no real-time cross-tab sync. If preferences are changed in a second tab, the first tab will not update until it reloads. The IndexedDB snapshot reflects the state at the time of the last successful write in the current tab.

---

## Phase 6 — Backend Application of Preferences

Preferences are read server-side for voice mode's spoken answers and read-aloud, for the memory-tool gate (`search_past_convs`), and for the agent-memory gate (`use_memory`). Suggestions gating is managed entirely by the frontend. Tool enablement is not a preference at all — it is resolved by the agents service from the agent's declared set minus the per-(user, agent) disabled set (see [§ Tool control moved to the Agents tab](#tool-control-moved-to-the-agents-tab)).

### Voice

`POST /v1/voice/agent/{user_id}/speak` (a piece of voice mode's answer) and the read-aloud routes call `preferred_realtime_voice(db, user_id, payload.voice)`: the requested voice if the request names one, else the stored `voice_mode_voice`, else the default. Voice mode has no language preference: each turn's transcription is hinted with `likely_languages(recent_texts(conversation), browserLanguages)` (see [voice-mode](voice-mode.md#languages)).

### Search-Past-Conversations Gate

`search_past_convs` is the one boolean the bridge applies itself. In `engine.inference.runs.manager.InferenceRunManager._run`, the bridge loads the user's preference row and includes `context.search_past_convs` in the agents `/stream` request config. The deep agent's `_builtin_tools()` attaches the `search_past_conversations` tool only when that flag is true. It is read **per run** (not cached), so toggling it takes effect on the user's next message.

### Agent-Memory Gate

`use_memory` is loaded from the same preference row in `engine.inference.runs.manager.InferenceRunManager._run` and included as `context.use_memory` (default `true` when no row exists). `BaseAgent.__init__` parses it into `self.use_memory`; the deep agent's build reads that flag to include or omit its per-(user, agent) memory wiring — the `/memories/` mount (`AGENTS.md` index + `entries/*.yml`) and the `remember` write tool. Also read **per run**, so turning memory off applies on the next message. No `_WORKSPACE_WRITE_DENY` rule targets `/memories/`, so dropping that mount needs no permission change.

### Personalization (Personality + Custom Instructions)

Loaded from the same preference row in `engine.inference.runs.manager.InferenceRunManager._run` and reduced by `_effective_personalization()` to only *effective* data: the preset id when non-`default`, and the non-empty custom-instruction text fields only while `enabled` is true. When nothing applies, the `context.personalization` key is **omitted entirely**, so a default run's agent prompt is byte-identical to the pre-feature one.

On the agents side the main logic lives in [`harness/personalization/personalization.py`](../../magenticx/agents/harness/personalization/personalization.py): `BaseAgent.__init__` re-parses the payload **fail-closed** (unknown preset → `default`; text stripped of control characters and re-capped — defense in depth across the service boundary), and `DeepAgent.build_deep_agent()` appends the composed `## User Personalization` block to the system prompt — after the agent's static instructions, before the memory block. The block frames the user text as *data* wrapped in `<user_custom_instructions>` fences (the closing fence is filtered out of user text) and states explicitly that it adjusts tone/style only, never tool policy, filesystem permissions, or safety rules. Personalization applies to the **main agent only**, never sub-agents, and only deep agents consume it today (LangGraph agents parse but ignore it). Read **per run**, so changes apply on the next message.

---

## Sharp Edges and Behavioral Notes

- **No row until first PUT.** A new user has no `user_preferences` row. The `GET` endpoint returns a default object, not a DB row. Nothing is persisted until the user (or the UI) explicitly writes a preference. This means a user who never opens the preferences panel has no row.

- **Full replacement on PUT.** The `PUT` endpoint replaces all fields. If the frontend sends an incomplete object, fields not present in the payload are coerced to their Pydantic defaults (e.g., a missing `personality` becomes `"default"`, a missing `customInstructions` becomes `{}`). Always send the full current state.

- **Tool control is not in this row.** `user_preferences` no longer has a `tools` column, and no inference request carries an `enabledTools` list. Tool enablement is resolved entirely by the agents service (declared per agent, disabled per (user, agent)); a preferences `PUT` can neither enable nor disable a tool. See [§ Tool control moved to the Agents tab](#tool-control-moved-to-the-agents-tab).

- **Voice normalization is silent.** If an unsupported voice name is stored in the DB (e.g., from a previous deployment with different supported voices), the GET response returns the fallback default without any error. The user's preference is effectively reset without notification.

- **Personality normalization is silent too — and triple-layered.** The frontend normalizer, the bridge schema validator, and the agents runtime parse all collapse an unknown preset id to `default` independently. Renaming or removing a preset therefore never errors, but silently resets affected users; the three registries (`consts.PERSONALITY_PRESETS`, bridge `PERSONALITY_IDS`, agents `_PERSONALITY_DIRECTIVES`) must be kept in lockstep manually.

- **Custom-instruction content is PII by policy.** No layer logs the text: the bridge logs only `personality` + `custom_instructions_enabled`, the agents service logs only the preset id and a has-instructions boolean.

- **No partial PATCH.** There is no `PATCH` endpoint. Every update is a full write. The frontend always sends all fields, so this is safe in practice — but any external client that sends partial payloads will lose fields not included.

- **`prefersAgenticChat` is gone.** It was always a no-op — stored and returned, but never consumed by inference routing or UI rendering — so it was removed from the API schema, the router, the frontend type, the settings screens and the database (migration `0018_retire_prefers_agentic_chat`).

- **CSRF required on PUT.** The update endpoint requires a valid CSRF token in addition to session authentication. Requests without it receive a 403 even with a valid session cookie.

- **No cross-tab sync.** Preference changes in one browser tab are not propagated to other open tabs. The IndexedDB snapshot is written by whichever tab last saved, and each tab reads its own in-memory copy. A user with multiple tabs open may see stale preferences in inactive tabs until they reload.

- **The interface language has its own route.** `ui_language` is written only by `PUT /v1/preferences/{uid}/ui-language`; the full-replacement `PUT` keeps whatever is stored. A client that wants to change it must call the dedicated route. See [§ Interface language](#interface-language).

- **The research preferences have their own route** too (`PUT /v1/preferences/{uid}/research`), for the same reason. See [§ Research preferences](#research-preferences).

- **IndexedDB is a cache, not a source of truth.** On logout, IndexedDB is cleared (`clearUISnapshot()`). If IndexedDB is corrupted or unavailable, the app falls back to the API — preferences are never lost.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| DB table definition | [magenticx/dialogue_bridge/core/database/models.py](../../magenticx/dialogue_bridge/core/database/models.py) | `UserPreferencesTable` class, column defaults |
| Pydantic schemas | [magenticx/dialogue_bridge/schema/account/preferences.py](../../magenticx/dialogue_bridge/schema/account/preferences.py) | `UserPreferences`, `CustomInstructions` (the `ToolsPreferences`/`ToolPreference` schemas were deleted) |
| Preferences router | [magenticx/dialogue_bridge/router/account/preferences.py](../../magenticx/dialogue_bridge/router/account/preferences.py) | GET and PUT handlers, upsert logic; the onboarding GET/PATCH |
| Interface language | [magenticx/dialogue_bridge/engine/account/preferences.py](../../magenticx/dialogue_bridge/engine/account/preferences.py), [router](../../magenticx/dialogue_bridge/router/account/preferences.py) | `load_ui_language()`, `set_ui_language()`; `UiLanguageIn`/`UiLanguageOut`, `UI_LANGUAGES`, `normalize_ui_language()` in the schema; UI: `shared/lib/i18n/`, `shared/hooks/useUiLanguage*.ts`, `features/settings/components/LanguageDialog.tsx` |
| Research preferences | [magenticx/dialogue_bridge/schema/account/research.py](../../magenticx/dialogue_bridge/schema/account/research.py), [engine](../../magenticx/dialogue_bridge/engine/account/preferences.py) | `ResearchPreferences`, `normalize_research_domain()`, `stored_research_preferences()` (lenient read); `load_research_preferences()`, `set_research_preferences()`, `research_policy()` |
| Get started checklist | [magenticx/dialogue_bridge/engine/account/onboarding.py](../../magenticx/dialogue_bridge/engine/account/onboarding.py) | `load_onboarding()`, `apply_onboarding_patch()`, `read_stored()` (lenient read), `merge_patch()` (done never downgraded) |
| Voice normalization | [magenticx/dialogue_bridge/engine/inference/voice.py](../../magenticx/dialogue_bridge/engine/inference/voice.py) | `preferred_realtime_voice()`, `normalize_realtime_voice()` |
| Voice router (preference lookup) | [magenticx/dialogue_bridge/router/inference/voice.py](../../magenticx/dialogue_bridge/router/inference/voice.py) | Session config construction, preference resolution |
| Backend settings (voice) | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `VoiceSettings`, `REALTIME_SUPPORTED_VOICES`, `REALTIME_DEFAULT_VOICE` |
| TypeScript types | [magenticx/agentic_ui/src/shared/lib/types/](../../magenticx/agentic_ui/src/shared/lib/types/) | `UserPreferences`, `RealtimeVoice`, `VoiceModeLanguage` (the `ToolPreference` type was deleted) |
| Per-(user, agent) tool disabling | [magenticx/dialogue_bridge/engine/agents/tool_prefs.py](../../magenticx/dialogue_bridge/engine/agents/tool_prefs.py) | `read_config`, `set_enabled`, `set_approval` — the replacement for the old global tool preference |
| User-server tool rows | [magenticx/dialogue_bridge/engine/agents/tools.py](../../magenticx/dialogue_bridge/engine/agents/tools.py) | `user_server_tool_rows()`, `_tool_category()` |
| Ask-first default, plan 39 filter | [magenticx/dialogue_bridge/engine/agents/mcp_access.py](../../magenticx/dialogue_bridge/engine/agents/mcp_access.py), [mcp_servers.py](../../magenticx/dialogue_bridge/engine/agents/mcp_servers.py) | `default_ask_first()`, `user_server_tool_keys()`; `filter_tool_rows()`, `filter_tool_config()`, `delete_server()` |
| API calls | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `getUserPreferences()`, `updateUserPreferences()` |
| Frontend constants | [magenticx/agentic_ui/src/shared/lib/consts/](../../magenticx/agentic_ui/src/shared/lib/consts/) | `REALTIME_VOICES`, `DEFAULT_REALTIME_VOICE` |
| Preference handlers | [magenticx/agentic_ui/src/features/settings/handlers/preferences.ts](../../magenticx/agentic_ui/src/features/settings/handlers/preferences.ts) | `usePreferencesHandlers()`, `snapshotPrefs`/`persistPrefs`, optimistic update pattern, rollback |
| Personalization UI | [magenticx/agentic_ui/src/features/settings/components/profile_parts/PersonalizationTab.tsx](../../magenticx/agentic_ui/src/features/settings/components/profile_parts/PersonalizationTab.tsx) | Custom-instructions row + personality select; dialog in `CustomInstructionsDialog.tsx` (owned by `ProfilePanel`, rendered as a shell sibling) |
| Personalization runtime (agents) | [magenticx/agents/harness/personalization/personalization.py](../../magenticx/agents/harness/personalization/personalization.py) | Preset registry + directives, `parse_personalization()` (fail-closed), `build_personalization_prompt()` |
| Personalization threading (bridge) | [magenticx/dialogue_bridge/engine/inference/runs/run_request.py](../../magenticx/dialogue_bridge/engine/inference/runs/run_request.py) | `_effective_personalization()`, `context.personalization` in the run config |
| IndexedDB persistence | [magenticx/agentic_ui/src/shared/lib/uiStateStorage.ts](../../magenticx/agentic_ui/src/shared/lib/uiStateStorage.ts) | `loadUISnapshot()`, `saveUISnapshot()`, `clearUISnapshot()`. Handlers ask for a save with `requestPersist` (`features/auth/hooks/useSessionEffects.ts`): a 300 ms debounced write of the newest snapshot, flushed on `pagehide` and unmount — no React state, so a request never re-renders the workspace (plan 45) |
