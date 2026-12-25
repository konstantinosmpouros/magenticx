# Dialogue Bridge Service

The `dialogue_bridge` service is the backend-for-frontend layer for the Agentic UI. The browser talks only to the bridge; the bridge talks to the `agents` service, Postgres, Redis, the identity providers and OCI KMS. It owns:

- user sign-in through an OpenID Connect identity provider — the only way in
- stateless, KMS-signed session cookies, parked sessions (other signed-in accounts) and CSRF protection
- Postgres persistence for users, conversations, messages, attachments, blobs, preferences, usage and the per-user MCP registry
- the agent catalog cache, custom agents and the agents-service proxies (tools, skills, memories, commands)
- detached inference runs — server-owned asyncio tasks whose events go to per-run Redis Streams and reach the browser over resumable Server-Sent Events

This README is an overview of the current implementation under `magenticx/dialogue_bridge`. The exhaustive reference is [docs/development/dialogue-bridge-reference.md](../../docs/development/dialogue-bridge-reference.md); each flow has its own doc under [docs/flows/](../../docs/flows/).

## 1. What This Service Owns

| Area | What the bridge does | Doc |
| --- | --- | --- |
| Authentication and sessions | OIDC sign-in, KMS-signed JWTs, parked accounts, logout denylist, CSRF | [authentication-and-session.md](../../docs/flows/authentication-and-session.md) |
| Authorization | User-scoped validation of every path `user_id` and owned resource | — |
| Chat persistence | Conversations, the message tree, attachments and blobs in `chat_db` | [conversation-management.md](../../docs/flows/conversation-management.md), [attachments.md](../../docs/flows/attachments.md) |
| Inference runs | Detached runs, Redis Streams event log, SSE observers, cancel, HITL resume, composer queue and steering | [inference-streaming.md](../../docs/flows/inference-streaming.md) |
| Background sub-agent tasks | Task tree per conversation, the conversation channel, task SSE, wake-ups | [async-subagents.md](../../docs/flows/async-subagents.md) |
| Catalog and custom agents | Agent cache and sync, agent builder, import / export, tool approvals | [catalog.md](../../docs/flows/catalog.md), [agent-builder.md](../../docs/flows/agent-builder.md) |
| Model providers (plan 47) | Each user's provider keys (OpenAI, Anthropic, Google, xAI, admin endpoints, their own custom servers): set up, test, on / off, broken; the picker rule; per-agent model choices per slot; run blocking without fallback; the keys each call needs, sent per request; the search model | [keys-and-providers.md](../../docs/flows/keys-and-providers.md) |
| MCP servers (plan 46) | Per-user server registry, catalogue, OAuth, per-user secrets store, per-run MCP access bundle | [mcp-servers.md](../../docs/flows/mcp-servers.md) |
| Automation | Scheduled tasks and workflow runs | [scheduled-tasks.md](../../docs/flows/scheduled-tasks.md), [workflows.md](../../docs/flows/workflows.md) |
| Canvas documents | Documents, comments and suggestions on a conversation | [canvas.md](../../docs/flows/canvas.md) |
| Account | Profile, preferences, data export, account deletion, usage analytics | [data-export.md](../../docs/flows/data-export.md), [account-deletion.md](../../docs/flows/account-deletion.md), [usage-analytics.md](../../docs/flows/usage-analytics.md) |
| Conversation features | Sharing, search, embeddings (pgvector), compaction, slash commands | [conversation-sharing.md](../../docs/flows/conversation-sharing.md), [conversation-embeddings.md](../../docs/flows/conversation-embeddings.md), [context-compaction.md](../../docs/flows/context-compaction.md), [slash-commands.md](../../docs/flows/slash-commands.md) |
| Speech and voice | Dictation, read-aloud and voice mode's audio calls | [voice-mode.md](../../docs/flows/voice-mode.md) |
| Browser-facing safety | CSRF, CORS, rate limiting, proxy-aware client IP | — |

It does not:

- run agent logic itself
- execute retrieval or SQL directly
- render UI

## 2. System Position

```mermaid
flowchart LR
    UI[agentic_ui] --> BRIDGE[dialogue_bridge]
    BRIDGE --> ENTRA[Identity providers]
    BRIDGE --> KMS[OCI KMS]
    BRIDGE --> PG[(Postgres chat_db)]
    BRIDGE --> REDIS[(Redis)]
    BRIDGE --> AGENTS[agents service]
    BRIDGE -->|MCP test + OAuth| EGRESS[mcp_gateway egress proxy]
    AGENTS --> RAG[rag_service]
    AGENTS -->|per-run MCP sessions| EGRESS
    EGRESS --> REMOTE[Users' remote MCP servers]
```

`mcp_gateway` is the stack's own Smokescreen egress proxy (`MCP_GATEWAY_URL`, `http://mcp_gateway:4750` locally). The old dind Docker MCP Gateway sibling is retired; there are no built-in MCP servers.

## 3. Service Responsibilities

### 3.1 Authentication

- runs the sign-in of every listed identity provider: Microsoft Entra ID (MSAL) or any OIDC IdP, auth-code + PKCE — there is no username/password login
- resolves the user row by the identity's `(issuer, subject)`, never by email
- mints stateless access + refresh JWTs (RS256): on Dennis signed by the OCI KMS HSM key `DenisSessionSigningKey`, locally by `SESSION_SIGNING_PRIVATE_KEY` from `.env`
- issues HTTP-only cookies plus a CSRF cookie
- keeps parked sessions so one browser can switch between several signed-in accounts

### 3.2 Conversation persistence

- stores conversations, messages, reactions, plans, subagent state, attachments, and blobs
- keeps per-conversation `last_message_preview` and timestamps for fast sidebar rendering
- supports message branching through `parent_message_id` (edits and retries create sibling rows)

### 3.3 Capability proxying

- caches active platform agent manifests from the `agents` service
- proxies built-in tools, skills, memories and slash commands from the `agents` service
- proxies dictation uploads to the `agents` speech-to-text endpoint
- owns detached inference runs and exposes SSE observer streams to the browser

### 3.4 User preferences

- persists the preferences listed in [§13](#13-preferences-model) and the per-(user, agent) tool choices in `user_agent_tool_prefs`

## 4. High-Level Architecture

```mermaid
flowchart TD
    A[Browser request] --> B{Bridge router}
    B -->|auth| C[OIDC sign-in + KMS-signed JWTs]
    B -->|catalog| D[Agent cache + agents service]
    B -->|conversations/messages| E[Postgres via SQLAlchemy]
    B -->|inference| F[Start run + AI placeholder]
    F --> G[Detached task posts to agents stream]
    G --> H[Redis Stream per run]
    H --> I[SSE observers, resumable by cursor]
    B -->|plugins| J[MCP registry + secrets + OAuth]
    B -->|attachments| K[Blob streaming / image pagination]
```

## 5. Runtime and App Setup

`main.py` wires the service as a FastAPI app. The lifespan hook, in order:

1. builds the session-signing keyring (`get_keyring()`) — a missing or malformed key stops the container before anything else
2. runs `alembic upgrade head` as an isolated subprocess (unless `RUN_MIGRATIONS_ON_STARTUP=false`, see [§7.3](#73-schema-migrations-alembic))
3. calls `cleanup_orphaned_inference_runs()` and `cleanup_orphaned_workflow_runs()` to fail runs a restart interrupted
4. starts the background loops: scheduled-tasks scheduler, sub-agent task consumers, embedding sweeper, account purger, runtime reaps, agent-trial sweeper, workflow watchdog, user-secrets maintenance, the MCP sweep (OAuth refresh + daily tool re-check) the provider daily check (`run_provider_daily_check`: re-tests every active provider key once a day) and the logout sync (recent logouts from Postgres back into Redis every 60 s)

Middleware: CORS, the fastapi-redis-sdk integration (global per-identity rate-limit budget, pool, DI cache), request logging, pagination. `GET /health` returns `{"status": "ok", "version": <APP_VERSION>}`; CD polls it to confirm a release. The OpenAPI docs exist only when `APP_ENV` is `development` or `test`.

### Included routers

| Router | Prefix |
| --- | --- |
| auth | `/v1/auth` |
| account | `/v1/account` |
| preferences | `/v1/preferences` |
| usage | `/v1/usage` |
| export | `/v1/export` |
| model providers, custom servers, search model | `/v1/providers` |
| inference | `/v1/inference` |
| tasks (background sub-agents) | `/v1/tasks`, plus conversation routes under `/v1/conversations` |
| speech | `/v1/speech` |
| voice | `/v1/voice` |
| catalog | `/v1/catalog` |
| custom agents, agent tools, per-agent model choice | `/v1/agents` |
| plugins (MCP servers, MCP OAuth) | `/v1/plugins` |
| conversations, documents, comments, suggestions | `/v1/conversations` |
| messages | `/v1/messages` |
| attachments | `/v1/attachments` |
| shared conversations | `/v1/shared-conversations` |
| search | `/v1/search` |
| commands | `/v1/commands` |
| skills | `/v1/skills` |
| memories | `/v1/memories` |
| scheduled tasks | `/v1/scheduled-tasks` |
| workflows | `/v1/workflows` |
| workflow runs | `/v1/workflow-runs` |
| favicons | `/v1/favicons` |
| remote images | `/v1/remote-images` |
| internal (agents service only) | `/v1/internal` |

## 6. Authentication and Session Model

An OpenID Connect identity provider proves who the user is — Microsoft Entra ID, or any OIDC IdP; `IDENTITY_PROVIDERS` lists one or several (`entra`, `oidc`, or a named id reading `OIDC_<ID>_*`), one login button each (`entra,oracle` on Dennis), and a signed-in person may link another of them to their account (Settings → Security → Sign-in methods; never a merge by email). The bridge then mints its own session JWTs. The full flow is in [docs/flows/authentication-and-session.md](../../docs/flows/authentication-and-session.md).

### 6.1 Login flow

```mermaid
sequenceDiagram
    participant Browser
    participant Bridge
    participant Entra as Microsoft Entra
    participant Postgres
    participant KMS as OCI KMS

    Browser->>Bridge: GET /v1/auth/oidc/login
    Bridge-->>Browser: 302 to Microsoft
    Browser->>Entra: sign in (password, MFA)
    Entra-->>Browser: 302 to /v1/auth/oidc/callback
    Browser->>Bridge: callback (code + state)
    Bridge->>Entra: redeem code → id_token
    Bridge->>Postgres: resolve user by (issuer, subject)
    Bridge->>KMS: sign access + refresh digests (HSM key)
    Bridge-->>Browser: access cookie + refresh cookie + csrf cookie, 302 to /
```

The diagram shows an Entra sign-in on Dennis (`SESSION_SIGNING_BACKEND=oci`); `azure` signs in Azure Key Vault instead. Locally the KMS step is replaced by the file key from `.env` (`SESSION_SIGNING_BACKEND=file`, refused outside `development` / `test`).

### 6.2 Session model

Sessions are **stateless** — there is no session table. The bridge issues two RS256 JWTs. On Dennis they are signed by an HSM-protected key in OCI KMS (the private key never leaves the HSM; only a SHA-256 digest is sent). See `core/auth/signing.py` (the keyring) and `core/vendors/signing/` (the signers).

| Token | Lifetime (defaults) |
| --- | --- |
| access | 8 h (`JWT_ACCESS_TTL_SECONDS`); verified by signature on every request, no DB or KMS call on the hot path |
| refresh | rolling: 12 days idle (`JWT_REFRESH_IDLE_TTL_SECONDS`), 20 days absolute from login (`JWT_REFRESH_ABSOLUTE_TTL_SECONDS`); rotates the pair and keeps the login session id (`sid`) |

Verification uses public keys only: on Dennis PEM files loaded at boot (`SESSION_SIGNING_PUBLIC_KEYS_DIR`), locally derived from the private key. The shared state is a fail-open Redis logout denylist keyed by `sid` and the refresh-token reuse guard.

### 6.3 Cookie and CSRF behavior

Cookies issued by the bridge:

- access cookie
- refresh cookie
- CSRF cookie
- device cookie (`mx_device`) indexing this browser's parked sessions, when multi-account is on

State-changing requests require CSRF validation unless the client is using bearer authentication without an access cookie. The bridge compares:

- header: `SESSION_CSRF_HEADER_NAME` default `X-CSRF-Token`
- cookie: `SESSION_CSRF_COOKIE_NAME`

### 6.4 Session lifecycle endpoints

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/v1/auth/config` | `GET` | public sign-in configuration for the login page, incl. `providers` (one per button) |
| `/v1/auth/oidc/login` | `GET` | start a sign-in (302 to the IdP; `?provider=<id>` picks one, `?park=true` adds an account, `?reauth=true` re-authenticates) |
| `/v1/auth/oidc/callback` | `GET` | finish a sign-in and set the session cookies — or finish a link (`/?link=…`, session untouched) |
| `/v1/auth/oidc/choice`, `/v1/auth/oidc/choice/continue`, `/v1/auth/oidc/signed-out` | `GET` | "Which account?" when one is already open at the IdP (Oracle): the question, its answer, and the way back from the IdP's sign-out |
| `/v1/auth/identities` | `GET` | the account's sign-in methods (primary + linked) and what it can still link |
| `/v1/auth/identities/link` | `POST` | start linking another configured IdP → `{url}` (CSRF, rate-limited) |
| `/v1/auth/identities/{id}` | `DELETE` | remove a linked sign-in method (CSRF, rate-limited; the primary is not removable) |
| `/v1/auth/session` | `GET` | inspect current authenticated session |
| `/v1/auth/session/refresh` | `POST` | rotate session tokens |
| `/v1/auth/logout` | `POST` | revoke session and clear cookies |
| `/v1/auth/sessions/revoke-all` | `POST` | revoke every session of the user |
| `/v1/auth/accounts` | `GET` | list the parked accounts of this browser |
| `/v1/auth/accounts/switch` | `POST` | switch to a parked account |
| `/v1/auth/accounts/{target_user_id}/logout` | `POST` | sign one parked account out |
| `/v1/auth/accounts/logout-all` | `POST` | sign every account on this browser out |
| `/v1/auth/app/token`, `/v1/auth/app/refresh` | `POST` | the mobile app: exchange its sign-in code, renew its session |

### 6.5 Revocation and parked sessions

Logout clears the device's cookies and denylists its session id in Redis, so a copy of the token stolen before logout is rejected on the next request. The logout is also recorded in Postgres (`revoked_sessions`), which refresh and account switch read; a loop copies recent rows back into Redis every 60 s, so a Redis restart or eviction cannot bring the session back. There is no per-user session cap — stateless tokens carry no server-side session roster.

Parked sessions live server-side in Redis (`auth:parked:<device_id>`). Each parked refresh token is sealed with its own KMS data key (`PARKED_TOKEN_KMS_KEY_ID`); locally the `file` KMS backend on `KMS_DEV_KEY` stands in for OCI KMS.

### 6.6 Authorization model

User-scoped routes are protected in two layers:

1. `require_current_user` validates the session.
2. `require_bound_user_id` (via `validate_userId` in `utils/validators.py`) ensures the path `user_id` matches the authenticated user.

Owned resources (conversations, agents, runs) are then loaded scoped by `user_id` and return 404 when not owned.

## 7. Database Model

The bridge persists its own application state in Postgres (`chat_db`, image `pgvector/pgvector:pg16`) through the SQLAlchemy async ORM. The agents service uses the separate `agent_runtime` database on the same server. Every table, column and index: [docs/architecture/database-schema.md](../../docs/architecture/database-schema.md).

```mermaid
erDiagram
    UserTable ||--o| UserPreferencesTable : has
    UserTable ||--o{ ConversationTable : owns
    AgentTable ||--o{ ConversationTable : used_by
    ConversationTable ||--o{ MessageTable : contains
    ConversationTable }o--o| MessageTable : active_assistant_message_id
    MessageTable ||--o{ AttachmentTable : contains
    AttachmentTable ||--o| BlobTable : stores
    MessageTable }o--|| MessageTable : parent_message_id
```

### 7.1 Main tables

| Table | Purpose |
| --- | --- |
| `users` | user records, resolved on sign-in by `(oidc_issuer, oidc_subject)` |
| `user_identities` | linked sign-in methods (other IdPs of the same account) |
| `user_sessions` | the devices an account is signed in on (a list only: tokens decide who gets in) |
| `user_preferences` | the user's preferences ([§13](#13-preferences-model)) |
| `user_avatars` | the uploaded profile photo |
| `agents` | platform agent manifests synced from the agents service, plus user-authored agents (`owner_user_id`) |
| `user_agent_tool_prefs` | per-(user, agent) tool on/off and approval choices |
| `conversations` | conversation shell and sidebar metadata; `active_assistant_message_id` points to the AI message currently being streamed; `queued_messages` holds the composer queue |
| `messages` | user and AI messages, reactions, reasoning, plan, subagent state, plus `streaming_*` columns that drive the inference-run lifecycle. A partial unique index on `conversation_id WHERE streaming_status IN ('queued','running','cancelling')` ensures at most one active run per conversation. |
| `attachments`, `blobs`, `attachment_pdf_previews`, `attachment_thumbnails` | file metadata, raw bytes, rendered previews and thumbnails |
| `conversation_shares`, `conversation_reports` | public share snapshots, reported conversations |
| `conversation_tasks` | background sub-agent tasks of a conversation (plan 41) |
| `message_embeddings` | pgvector embeddings for semantic conversation search |
| `message_usage`, `tool_usage`, `usage_daily`, `usage_daily_groups`, `tool_usage_daily` | usage analytics and daily rollups |
| `scheduled_tasks`, `schedule_fires` | scheduled tasks and their fires |
| `workflow_runs`, `workflow_run_events`, `workflow_schedules`, `workflow_triggers` | workflow runs, their AG-UI events `(run_id, seq)`, schedules, workflow-to-workflow triggers |
| `user_mcp_servers`, `mcp_catalogue_entries` | the per-user MCP server registry and the catalogue (plan 46) |
| `user_secrets`, `user_secret_usage` | KMS-envelope-encrypted per-user secrets (MCP tokens, model-provider keys) and their use counts |
| `user_providers`, `user_agent_model_overrides`, `user_model_servers` | each user's provider states and search model, their model per agent slot, their own custom model servers (plan 47) |
| `account_deletions` | pending account deletions and purge progress |
| `revoked_sessions` | logged-out session ids, until their tokens have expired |
| `pending_runtime_reaps` | conversations whose agents-service data still has to be deleted |

### 7.2 Important message fields

`MessageTable` stores more than plain text:

- `reasoning_steps`
- `reasoning_time_seconds`
- `raw_events`
- `plan`
- `subagents`
- `is_error`
- `error_message`

That means the bridge is also the persistence layer for agent telemetry needed by the UI.

### 7.3 Schema migrations (Alembic)

Schema is versioned with Alembic. Source of truth:

- ORM models in [`core/database/models.py`](core/database/models.py) — the canonical declaration.
- Migration files in [`core/database/migrations/versions/`](core/database/migrations/versions/) — the ordered set of changes applied over time.
- [`alembic.ini`](alembic.ini) — `script_location = core/database/migrations`; the DB URL is **not** stored here, it is read from settings at runtime by [`core/database/migrations/env.py`](core/database/migrations/env.py).

The baseline migration ([`0001_baseline.py`](core/database/migrations/versions/0001_baseline.py)) reproduces the schema previously created by `Base.metadata.create_all`. **It is the floor of the migration history — never edit it, or any merged migration.** All schema changes go in new migrations on top.

**Startup wiring:** the lifespan handler in [`main.py`](main.py) runs `alembic upgrade head` before the app accepts traffic. It runs as a **subprocess** (via `asyncio.to_thread(subprocess.run, ...)`), because running alembic in-process deadlocked; its output is logged, and a failure stops the startup with the tail of alembic's stderr.

**Emergency opt-out:** `RUN_MIGRATIONS_ON_STARTUP=false` skips the upgrade entirely. Use this if a buggy migration is taking the API down and you need to boot the container to apply a fix manually. Default is `True`; never set it to `False` in normal operation.

**Authoring a new migration** after changing a model in `core/database/models.py` (full workflow: `magenticx/CLAUDE.md` § Schema Changes):

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml exec dialogue_bridge \
    alembic revision --autogenerate -m "add_foo_column_to_conversations"
```

Review the generated file under `magenticx/dialogue_bridge/core/database/migrations/versions/`. Autogenerate is good but not perfect — hand-tune for server-side defaults, partial indexes, enum changes, and any data backfill (`op.execute("UPDATE ...")`). Then apply:

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml exec dialogue_bridge alembic upgrade head
```

**Useful commands**:

| Command | Effect |
| --- | --- |
| `alembic current` | Print the revision currently applied to the DB. |
| `alembic history` | Show the chain of migrations. |
| `alembic upgrade head` | Apply all pending migrations. |
| `alembic upgrade head --sql` | Print the SQL without executing (offline mode, for review). |
| `alembic downgrade -1` | Roll back one revision (only for migrations that implement `downgrade()`). |
| `alembic stamp <revision>` | Mark the DB at a specific revision without running any migration. |
| `alembic check` | Fail if `core/database/models.py` has model changes that are not yet captured by a migration. Suitable for CI. |

**Adopting alembic on an existing DB (one-off per environment).** A DB created by the old `create_all` path has every table but no `alembic_version` row; the first `alembic upgrade head` would then try to `CREATE TABLE` on tables that exist and the startup fails. Mark it as already at baseline **once**, before the first image that runs migrations on startup:

- **Local:** `docker-compose -p magenticx -f magenticx/docker-compose.yaml run --rm dialogue_bridge alembic stamp 0001_baseline`
- **Dennis:** SSH to Dennis is inspection only, so this is done in Portainer: **Containers** → the running `magenticx_dialogue_bridge.1.<task-id>` container → **Console** → connect (`/bin/sh`) → `alembic stamp 0001_baseline`. If the container is crash-looping on the failed upgrade, first boot it with `RUN_MIGRATIONS_ON_STARTUP=false`, stamp, then remove the override.

This inserts the version row only — no data is touched. From then on every container start runs `alembic upgrade head`. Dennis was stamped when alembic was adopted; this is only needed for a fresh environment restored from a pre-alembic dump.

## 8. Agent Catalog and Tool Catalog

The bridge does not hardcode the agent list. It synchronizes from the `agents` service. Full flow: [docs/flows/catalog.md](../../docs/flows/catalog.md).

### 8.1 Agent sync flow

```mermaid
flowchart TD
    A[GET /v1/catalog/agents] --> B{In-memory cache primed?}
    B -->|Yes| C[Return cached active agents]
    B -->|No| D[Call agents service /agents]
    D --> E[Upsert manifests into AgentTable]
    E --> F[Deactivate missing agents]
    F --> G[Prime in-memory cache]
    G --> H[Return active agents]
```

### 8.2 Catalog behavior

- Active platform agent cache is in-memory and refreshes only when empty (restart or first call), so platform agent changes need a bridge restart.
- On cache miss, the bridge synchronizes against `agents`.
- Manifests are upserted by `id`.
- Any DB agent missing from the latest upstream list is marked inactive. User-authored agents are never touched by the sync.
- The response is the cached platform agents plus the caller's own agents, read per request. Each item carries `kind`: `"platform"` or `"custom"`, derived from `owner_user_id`.

### 8.3 Tool catalog behavior

- `GET /v1/catalog/models` is the offered-model list flattened to `{id, label, default, provider}` (the UI's pickers read `GET /v1/providers/{uid}/models`), built by the bridge from the caller's **active** providers and the model catalogue (`engine/agents/model_availability.py::builder_model_choices`, newest first per provider). `GET /v1/catalog/builtin-tools` (built-in tools with `group`, `hitlDefault`, `locked`, `gateable`, `mainOnly`) proxies the agents `/builtin-tools`; an upstream 404 is returned as a 404.
- One agent's tools for one user come from `GET /v1/agents/{user_id}/{agent_id}/tools`; there is no separate tool cache in the bridge.
- MCP tools come from the user's own MCP servers ([§8.5](#85-mcp-servers-plan-46)).

### 8.4 Custom agents (the agent builder)

Routes under `/v1/agents/{user_id}/custom` (`router/agents/user_agents.py`, logic in `engine/agents/user_agents.py`). The catalog row (`agents`, with `owner_user_id`) lives in `chat_db`; the definition (spec and files) is stored by the agents service.

- **List** reads the rows only. `?include=summary` adds `model`, `toolCount`, `skillCount` and `subagentCount` from one upstream list call, merged by slug; if that call fails the rows come back without counts.
- **Create / update** call the agents service first, then write the row. If the row cannot be committed after a create, the upstream definition is deleted again (compensation) and the error re-raised.
- **Errors** from the agents service keep their status for 400, 404, 409, 413, 422 and 429. A 422 for an invalid definition carries an object, `{"detail": {"message", "errors", "issues"}}`; 409 (duplicate slug) and 429 (cap) carry a string. Validate returns `issues[{path, message, severity}]` next to `errors`.
- **Import** (`POST …/custom/import`, multipart) accepts a `yaml` text field plus `files` (`.md`, `.txt`, `.yaml`, `.yml`), or one `.zip` in `files`. The zip is unpacked in memory (≤ 20 files plus the manifest, ≤ 256 KiB each, ≤ 1.25 MiB in total, sizes checked as declared and while reading, no absolute paths, `..` or symlinks, depth ≤ 4; one shared top folder is stripped; `__MACOSX/` and dotfiles are ignored). `{yaml, files}` is forwarded to the agents service, which parses and validates it. Nothing is saved. Rate-limited per user (`AGENT_IMPORT_RATE_LIMIT_*`).
- **Export** (`GET …/custom/{agent_id}/export`) checks ownership, then returns the agents service's `.zip` with its `Content-Type` and `Content-Disposition`.
- **Try it** (plan 40) runs a draft in a trial conversation; a background sweeper deletes trial chats nobody reset.
- **Approvals in one batch** (`PUT /v1/agents/{user_id}/{agent_id}/tools/approvals`, body `{"approvals": {"<toolKey>": true | false | null}}`) writes every choice to `user_agent_tool_prefs` in one transaction. `null` drops the choice. An unknown key is a 404 and a change to a locked gate a 409, as on the single-row route; any refusal writes nothing.

Every user-facing path that takes an agent id (conversations, scheduled tasks, suggestions, skills, memories, agent tools) resolves it through `engine.agents.catalog.get_usable_agent`: a platform agent or the caller's own, otherwise 404.

### 8.5 MCP servers (plan 46)

The bridge is the MCP client-side owner: users add their own remote MCP servers, and the bridge keeps them. Full flow: [docs/flows/mcp-servers.md](../../docs/flows/mcp-servers.md).

- **Registry** — `user_mcp_servers` (per user, capped by `MCP_MAX_SERVERS_PER_USER`) plus the `mcp_catalogue_entries` catalogue; routes under `/v1/plugins/{user_id}/mcp-servers` (list, add, edit, delete, test connection, `mcp.json` view / preview / replace).
- **OAuth** — `POST …/mcp-servers/{server_id}/oauth/start`, the public callback `/v1/plugins/oauth/callback` and the client metadata document `/v1/plugins/oauth/client-metadata.json`.
- **Secrets** — tokens and keys go to `user_secrets`, each sealed with a KMS data key (`USER_SECRETS_KMS_KEY_ID`); reading secret routes needs a fresh sign-in window (step-up, `?reauth=true&purpose=secrets`).
- **Per-run access bundle** — at run start the bridge sends the agents service the run's MCP servers and credentials; background tasks and workflow runs fetch theirs from `/v1/internal`.
- **Egress** — test connection and OAuth go out only through the `mcp_gateway` egress proxy (`MCP_GATEWAY_URL`) on the internal `mcp_net`.
- **Sweep** — a background loop refreshes OAuth tokens before they expire and re-lists each enabled server's tools daily (rug-pull check).

## 9. Conversation and Message Lifecycle

Full flow: [docs/flows/conversation-management.md](../../docs/flows/conversation-management.md).

### 9.1 Conversation creation

`POST /v1/conversations/{user_id}`

Behavior:

- validates the user scope
- validates the target agent: a platform agent or one of the caller's own (`get_usable_agent`); anything else is a 404
- when none is provided, generates title candidates through the `agents` title endpoint on the agent's effective main model (the user's own key, lowest effort; skipped when that provider is not active) and picks one at random
- falls back to message preview, agent name, or `"New conversation"` if title generation fails
- creates the conversation and first message atomically

Normal chat starts go through `POST /v1/inference/runs/{user_id}/start` with mode `new`, which creates the conversation and launches the run in one call ([§11](#11-detached-inference-runs)).

### 9.2 Message creation

`POST /v1/messages/{user_id}/{conversation_id}`

Behavior:

- appends a new message to an existing conversation
- optionally persists attachments and blobs
- updates conversation preview/timestamp when there is meaningful content

### 9.3 AI placeholder update

`PATCH /v1/messages/{user_id}/{conversation_id}/{message_id}`

Updates an existing AI message. Only AI messages can be updated through this route.

### 9.4 Reactions

Routes:

- `POST /v1/messages/{user_id}/{conversation_id}/{message_id}/like`
- `POST /v1/messages/{user_id}/{conversation_id}/{message_id}/dislike`

Behavior:

- toggles nullable `liked`
- `True` means like
- `False` means dislike
- `None` means cleared reaction

### 9.5 Other conversation operations

Fork, archive / unarchive, pin / unpin, visibility, approval mode, title, sources, report, share (+ PDF export) and compact / undo all live under `/v1/conversations/{user_id}/{conversation_id}/…` (`router/conversations/conversations.py`).

## 10. Inference Run Flow

The bridge builds the upstream agent request from stored conversation data instead of forwarding browser payloads. Full flow: [docs/flows/inference-streaming.md](../../docs/flows/inference-streaming.md).

```mermaid
sequenceDiagram
    participant UI
    participant Bridge
    participant DB as Postgres
    participant Task as Inference task
    participant Redis
    participant Agents

    UI->>Bridge: POST /v1/inference/runs/{user}/start
    Bridge->>DB: persist user action + AI placeholder (streaming_status='queued')
    Bridge->>Task: launch(message.id)
    Bridge->>UI: detail + summary + run + assistant message
    UI->>Bridge: GET /v1/inference/runs/{user}/{run}/events (SSE, no cursor)
    Bridge-->>UI: event: snapshot
    Task->>DB: load conversation + messages + attachments
    Task->>Agents: POST /agents/{slug}/stream (delta or full seed)
    Agents-->>Task: SSE AG-UI frames
    Task->>Redis: XADD inference:run:{id}:events
    Bridge-->>UI: event: event (id: stream entry id)
    Task->>DB: terminal AI message + conversation write
    Task->>Redis: terminal entry + EXPIRE 3600s
    Bridge-->>UI: event: terminal → stream ends
```

### 10.1 Upstream payload

The agents service keeps a durable LangGraph checkpoint per branch (`AsyncPostgresSaver` over `agent_runtime`), so the bridge usually sends only the new turn:

| Payload mode | When | What is sent |
| --- | --- | --- |
| `delta_resume` | `send` on a branch whose last AI answer committed a checkpoint | only the new user turn, on the branch's checkpoint thread |
| `delta_fork` | `edit` / `retry` where the parent branch has a committed checkpoint | the new message + `fork_from` the parent checkpoint |
| `full_seed` | nothing to resume or fork from (new conversation, `shared_continue`, …) | the full reconstructed history (`prepare_inference_history`) |

The run config also carries the user and conversation ids, the per-agent tool choices, the reasoning effort, the user's per-slot `model_overrides`, their time zone and locale (`engine/inference/local_time.py`; the agents service puts the date and time in a `<context>` line on the new message, not in the system prompt) and the run's MCP access bundle. The run owner's provider keys travel only in the `X-Provider-Credentials` header (plus `X-Provider-Endpoints` / `X-Provider-Options` when needed), opened again for every leg — never in the body. Before any row is written, `model_availability.require_run_models` refuses a run whose providers are not all active (`409` / `428`, no fallback). Details: [inference-streaming.md § Delta-Payload Inference](../../docs/flows/inference-streaming.md#delta-payload-inference--durable-checkpoint-resume).

### 10.2 Branch selection

The start payload accepts:

- `mode` — `new`, `send`, `edit`, `retry` or `shared_continue`
- `message`
- `conversationId`, `parentMessageId`, or `targetMessageId` depending on mode
- `messagePath`
- `queue_if_busy` — queue a `send` behind an active run instead of a 409 ([§11.8](#118-composer-queue-and-steering))

`messagePath` is validated to ensure:

- every id is a non-empty string
- there are no duplicates
- every referenced message belongs to the current conversation

### 10.3 Message serialization rules

When the full history is sent, the bridge serializes stored messages as:

- text content first
- image attachments as inline base64 data URLs
- non-image attachments as textual bullet summaries

Trailing empty AI placeholder messages are removed from the upstream history so the agent does not receive unfinished assistant output back as context.

### 10.4 Streaming behavior

- The bridge owns a detached run task; the browser observes it over `text/event-stream`.
- Observer responses set `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` (`utils/sse.py`).
- Upstream AG-UI frames are applied to an in-memory run accumulator and appended to the run's Redis Stream.
- Upstream failures transition the run to `failed` and publish a terminal event.

## 11. Detached Inference Runs

Detached runs are the only inference path. The run lifecycle is fully owned by the server; the browser is a passive observer and can drop and reconnect at any time.

### 11.1 Run creation

`start_inference_flow(...)` (in `engine/inference/start.py`) orchestrates persistence, then calls `create_inference_run_record(...)` (in `engine/inference/runs/records.py`) in the same transaction:

1. persists the user-side action for `new`, `send`, `edit`, `retry`, or `shared_continue`
2. creates an AI placeholder `MessageTable` row with `streaming_status='queued'`, `streaming_started_at=now()`, and snapshots of the message path and tool preferences in the `streaming_*` columns
3. sets `conversation.active_assistant_message_id` to the new message id

The endpoint returns the latest conversation detail/summary, the run shape (built from the message row), and the placeholder message after the transaction commits. There is no separate `inference_runs` table — the assistant message *is* the run.

### 11.2 Background task execution

`InferenceRunManager` (`engine/inference/runs/manager.py`) is a process-level singleton. `launch(run_id)` spawns an asyncio `Task` running `_run(...)`, which picks the payload mode and calls `_do_stream(...)`. That path:

- marks the run `running` in Postgres
- calls the `agents` service SSE endpoint
- applies each AG-UI chunk to an `InferenceRunRuntime` accumulator (in memory — no DB writes during streaming)
- appends the new events to the run's **Redis Stream** `inference:run:{run_id}:events` via `RedisEventLog.append(...)` (`engine/inference/event_log.py`, capped by `REDIS_STREAM_MAXLEN`)

### 11.3 Observer subscription (SSE)

Browsers read `GET /v1/inference/runs/{user_id}/{run_id}/events` as Server-Sent Events. The normal HTTP dependencies check the session (`401`), the per-user connect limit (`429`, shared by all live streams), the run's owner (`404`) and the cursor (`?since=` or `Last-Event-ID`, `400` unless a Redis entry id). `stream_run_sse(run_id, since=...)` (`engine/inference/runs/stream.py`) then drives the response:

1. on a fresh subscribe (no cursor), one `event: snapshot` — the Postgres state of a terminal run, or a synthesized live snapshot of an in-flight one
2. then `event: event` with `id: <stream-id>` per Redis stream entry, read with `XREAD BLOCK` from the cursor
3. `event: terminal` with the DB-built final state, after which the stream ends; `: ping` comments every `INFERENCE_SSE_HEARTBEAT_SECONDS` keep a quiet stream open
4. on a drop the client reconnects with `since=<last-seen-id>`; missed events are replayed from Redis up to the TTL window (1 h after terminal)

Multiple browsers can observe the same run simultaneously — each stream response is an independent `XREAD` reader. There are no WebSocket observers; run and task WebSockets were replaced by these resumable SSE streams.

### 11.4 Cancellation

`POST /v1/inference/runs/{user_id}/{run_id}/cancel` sets an asyncio `Event` that the run task checks at each await point. The run transitions to `cancelling`, then `cancelled`, and the final DB write reflects the cancellation.

### 11.5 HITL pause & resume

When the agent pauses on an interrupt (a gated tool call or `ask_user`), the run tracks pending interrupts as a set of **identities** (`pending_interrupt_ids`, keyed by interrupt id) — never a counter, because a subagent's interrupt is delivered twice (top level and wrapped as `SUBAGENT_EVENT`). When the upstream `/stream` body ends with interrupts pending, `_run` keeps the task alive and waits for a decision or a cancel.

`POST /v1/inference/runs/{user_id}/{run_id}/resume` carries the user's decision (`approve` / `reject`, plus optional `reason` / `value`) to `InferenceRunManager.request_resume(...)`. Decisions are queued and, with `INFERENCE_BATCH_HITL_RESUME`, sent together once every pending interrupt is answered. `_do_resume(...)` POSTs to the agents service's `/agents/{slug}/resume`, which resumes the same thread from its durable checkpoint; new events flow into the same Redis stream, so observers see the resumed activity transparently. A 409 from the agents service (the interrupt is no longer pending) becomes a failed terminal status with a user-readable message. Details: [inference-streaming.md § Phase 6.5](../../docs/flows/inference-streaming.md#phase-65---hitl-approval-resume-flow).

### 11.6 DB write policy

For the normal success path, DB writes happen at run start and terminal finalization:

- **at creation** (`create_inference_run_record`) — the user action, run row, and AI placeholder are written together
- **at completion** (`_finish_run`, `engine/inference/runs/finish.py`) — content, thinking, raw events, plan, subagents, status, and timestamps are written in a single update

There are zero DB writes per stream chunk. Cancellation, launch failure, and stale queued-run cleanup can add small terminal/cleanup writes outside the happy path.

### 11.7 Run lifecycle

```mermaid
stateDiagram-v2
    [*] --> queued : create_inference_run_record
    queued --> running : _run starts
    running --> cancelling : cancel signal received
    cancelling --> cancelled : _finish_run
    running --> completed : _finish_run (success)
    running --> failed : _finish_run (error)
    completed --> [*]
    cancelled --> [*]
    failed --> [*]
```

### 11.8 Composer queue and steering

- **Composer queue** (plan 41) — a `send` with `queue_if_busy: true` to a conversation that already has an active run answers **202** and appends the message to `conversations.queued_messages` (at most `INFERENCE_QUEUE_MAX_MESSAGES`, default 5). When the run ends, the bridge sends the queued batch as the next turn (`engine/inference/composer_queue.py`). Without the flag the 409 stays.
- **Steering** (`engine/inference/steering.py`) — queuing a message behind run `R` also sets the Redis doorbell `run:{R}:steer`. Before each model call the agent checks it and claims plain-text messages through an internal route, so the run reads them at its next step; each claimed message is saved once as its own `messages` row (`kind = 'interjection'`).

### 11.9 Background sub-agent tasks

Async sub-agents run as background tasks in the agents service (plan 41). The bridge consumes their status and outbox streams (`engine/inference/tasks/consumers.py`), wakes the parent conversation when a task settles, and serves:

- `GET /v1/conversations/{user_id}/{conversation_id}/tasks` — the conversation's task tree
- `GET /v1/conversations/{user_id}/{conversation_id}/events` — the conversation channel over SSE (queue state, `task`, `run_started` and `queue` frames)
- `GET /v1/tasks/{user_id}/{task_id}/events` — one task's events over SSE
- `POST /v1/tasks/{user_id}/{task_id}/cancel` and `…/resume`, `GET /v1/tasks/{user_id}/active-conversations`

Full flow: [docs/flows/async-subagents.md](../../docs/flows/async-subagents.md).

## 12. Attachments and Blob Delivery

Full flow: [docs/flows/attachments.md](../../docs/flows/attachments.md).

### 12.1 Attachment ingestion

Attachments are sent as base64 payloads in `MessageIn.attachments`.

Default limits (`ATTACHMENT_*` settings):

- max attachment size: `25 MB`
- max total attachment payload per message: `25 MB`
- max attachments per message: `10`

### 12.2 Stored representation

- raw bytes are decoded from base64 (`validate=True`)
- a `BlobTable` row stores the binary content
- an `AttachmentTable` row stores metadata and links to the blob

### 12.3 Download endpoints

| Endpoint | Purpose |
| --- | --- |
| `/v1/attachments/download/{user_id}/{conversation_id}/{message_id}/{blob_id}` | stream non-image blobs with byte-range support |
| `/v1/attachments/preview/{user_id}/{conversation_id}/{message_id}/{blob_id}` | inline preview |
| `/v1/attachments/{user_id}/{attachment_id}/preview.pdf` | rendered PDF preview |
| `/v1/attachments/thumbnail/{user_id}/{attachment_id}` | card preview: a picture, or the first lines of a text file |
| `/v1/attachments/preview-token/…` and `/v1/attachments/public/{token}` | short-lived HMAC token for the Office Online viewer |
| `/v1/attachments/images/{user_id}` | paginated base64 image retrieval |
| `/v1/attachments/files/{user_id}` | the user's files (Artifacts view) |

### 12.4 Blob download behavior

- only non-image blobs are served by the download endpoint
- images are intentionally blocked there and served via the image pagination route
- byte ranges are supported with `206 Partial Content`
- `Accept-Ranges` and `Content-Range` are set appropriately

## 13. Preferences Model

The preferences surface is:

- `GET /v1/preferences/{user_id}`
- `PUT /v1/preferences/{user_id}`
- `GET` / `PUT /v1/preferences/{user_id}/approval-mode`
- `GET` / `PUT /v1/preferences/{user_id}/ui-language`
- `GET` / `PATCH /v1/preferences/{user_id}/onboarding`

Current payload fields: `suggestionsEnabled`, `showMessageTokenUsage`, `searchPastConvs`, `useMemory`, `improveModel`, `personality`, `customInstructions`, `voiceModeVoice`; `uiLanguage` is returned here but written only by its own route.

Tool control is not a global preference. It is a per-(user, agent) choice in `user_agent_tool_prefs` (Settings → Agents). Full flow: [docs/flows/user-preferences.md](../../docs/flows/user-preferences.md).

## 14. Request Models and Limits

### 14.1 Inference payload

```json
{
  "mode": "send",
  "conversationId": "conv-id",
  "parentMessageId": "msg-2",
  "messagePath": ["msg-1", "msg-2"],
  "message": { "content": "…" },
  "queue_if_busy": false
}
```

The exact schema is `InferenceStartPayload` in `schema/inference/runs.py`.

### 14.2 Conversation creation payload

```json
{
  "agentId": "agent-id",
  "isPrivate": false,
  "title": null,
  "firstMessage": {
    "sender": "user",
    "type": "text",
    "content": "Help me compare discounts by country",
    "attachments": []
  }
}
```

### 14.3 Attachment validation rules

Each attachment requires:

- `name`
- `mime`
- valid base64 `dataB64`

Either `content` or at least one attachment must be present for non-placeholder messages.

## 15. API Surface

nginx strips `/api/`, so the browser calls `/api/v1/...` and FastAPI sees `/v1/...`. Below are the core routes; every router and endpoint is listed in [dialogue-bridge-reference.md § 9](../../docs/development/dialogue-bridge-reference.md#9-http-api--all-routers).

### 15.1 Auth

See [§6.4](#64-session-lifecycle-endpoints).

### 15.2 Catalog

| Endpoint | Method |
| --- | --- |
| `/v1/catalog/agents` | `GET` |
| `/v1/catalog/models` | `GET` |
| `/v1/catalog/builtin-tools` | `GET` |
| `/v1/catalog/{user_id}/suggestions` | `GET` |

### 15.3 Preferences

See [§13](#13-preferences-model).

### 15.4 Conversations

| Endpoint | Method |
| --- | --- |
| `/v1/conversations/{user_id}` | `POST` / `GET` |
| `/v1/conversations/{user_id}/archived`, `/pinned`, `/shares` | `GET` |
| `/v1/conversations/{user_id}/{conversation_id}` | `GET` / `DELETE` |
| `/v1/conversations/{user_id}/{conversation_id}/title` | `PATCH` |
| `/v1/conversations/{user_id}/{conversation_id}/fork` | `POST` |
| `/v1/conversations/{user_id}/{conversation_id}/share` | `POST` |
| `/v1/conversations/{user_id}/{conversation_id}/compact`, `/compact/undo` | `POST` |

Other per-conversation operations: [§9.5](#95-other-conversation-operations). Canvas documents, comments and suggestions also live under `/v1/conversations/{user_id}/{conversation_id}/…` ([canvas.md](../../docs/flows/canvas.md)).

### 15.5 Messages

| Endpoint | Method |
| --- | --- |
| `/v1/messages/{user_id}/{conversation_id}` | `POST` |
| `/v1/messages/{user_id}/{conversation_id}/{message_id}` | `PATCH` |
| `/v1/messages/{user_id}/{conversation_id}/{message_id}/like` | `POST` |
| `/v1/messages/{user_id}/{conversation_id}/{message_id}/dislike` | `POST` |

### 15.6 Inference

| Endpoint | Method | Notes |
| --- | --- | --- |
| `/v1/inference/runs/{user_id}/start` | `POST` | Backend-owned start for new, send, edit, retry, and shared continuation; 202 when queued |
| `/v1/inference/runs/{user_id}` | `GET` | List runs (`?status=active` for hydration) |
| `/v1/inference/runs/{user_id}/{run_id}/events` | `GET` | SSE observer; resume with `?since=<id>` / `Last-Event-ID`, replayed from the Redis Stream |
| `/v1/inference/runs/{user_id}/{run_id}/cancel` | `POST` | Signal asyncio cancel |
| `/v1/inference/runs/{user_id}/{run_id}/resume` | `POST` | Approve / reject a HITL interrupt and resume the run |

Background tasks: [§11.9](#119-background-sub-agent-tasks).

### 15.7 Speech

| Endpoint | Method |
| --- | --- |
| `/v1/speech/dictation/{user_id}` | `POST` |
| `/v1/speech/read-aloud/{user_id}/{conversation_id}/{message_id}` | `POST` |
| `/v1/speech/read-aloud-preview/{user_id}` | `POST` |

### 15.8 Voice

| Endpoint | Method |
| --- | --- |
| `/v1/voice/agent/{user_id}/transcribe` | `POST` |
| `/v1/voice/agent/{user_id}/speak` | `POST` |
| `/v1/voice/agent/{user_id}/speaker` | `POST` |

### 15.9 Shared Conversations

| Endpoint | Method |
| --- | --- |
| `/v1/shared-conversations/{token}` | `GET` (public) |

### 15.10 Search

| Endpoint | Method |
| --- | --- |
| `/v1/search/{user_id}` | `GET` |

### 15.11 Attachments

See [§12.3](#123-download-endpoints).

### 15.12 Custom Agents and Agent Tools

| Endpoint | Method | Notes |
| --- | --- | --- |
| `/v1/agents/{user_id}/custom` | `GET` | `?include=summary` adds model and counts |
| `/v1/agents/{user_id}/custom` | `POST` | Create |
| `/v1/agents/{user_id}/custom/validate` | `POST` | Dry run: `valid`, `errors`, `issues` |
| `/v1/agents/{user_id}/custom/import` | `POST` | Multipart `yaml` + `files`, or one `.zip`; saves nothing |
| `/v1/agents/{user_id}/custom/{agent_id}` | `GET` / `PUT` / `DELETE` | Owned agents only |
| `/v1/agents/{user_id}/custom/{agent_id}/export` | `GET` | `.zip` |
| `/v1/agents/{user_id}/custom/render` | `POST` | The draft as YAML |
| `/v1/agents/{user_id}/custom/try` | `POST` | Chat with a draft; `DELETE …/try/{conversation_id}` resets it |
| `/v1/agents/{user_id}/custom/{agent_id}/versions`, `/versions/{version_no}`, `…/restore` | `GET` / `GET` / `POST` | Version history |
| `/v1/agents/{user_id}/{agent_id}/model` | `GET` / `PUT` | The model per slot |
| `/v1/agents/{user_id}/{agent_id}/tools` | `GET` | |
| `/v1/agents/{user_id}/{agent_id}/tools/enabled` | `POST` / `PUT` | One MCP tool on/off / a batch |
| `/v1/agents/{user_id}/{agent_id}/tools/approval` | `POST` | One approval gate |
| `/v1/agents/{user_id}/{agent_id}/tools/approvals` | `PUT` | Every approval choice, one transaction |

### 15.13 Workflows

Definitions are proxied to the agents service as the session's user; runs are the bridge's own. Full reference: [docs/flows/workflows.md](../../docs/flows/workflows.md).

| Endpoint | Method | Notes |
| --- | --- | --- |
| `/v1/workflows/catalog`, `/v1/workflows/tools` | `GET` | Node kinds + config schemas; the tools a step can call |
| `/v1/workflows/validate` | `POST` | Dry run; CSRF |
| `/v1/workflows/{user_id}` | `GET` / `POST` | List / create; create is CSRF |
| `/v1/workflows/{user_id}/{workflow_id}` | `GET` / `DELETE` | Delete also removes the run history |
| `…/{workflow_id}/draft`, `/draft/reset`, `/publish`, `/save`, `/discard` | `PUT` / `POST` | The draft, and making it live |
| `…/{workflow_id}/versions`, `/versions/{version_no}`, `…/restore` | `GET` / `GET` / `POST` | Published versions |
| `…/{workflow_id}/notify`, `/header-secrets`, `/schedule/pause`, `/schedule/resume` | `PUT` / `POST` | Settings |
| `…/{workflow_id}/test-runs`, `/test-snapshots/{snapshot_id}`, `/pins` | `POST` / `GET` | Test runs and pinned step outputs |
| `/v1/workflows/{user_id}/{workflow_id}/runs` | `POST` / `GET` | Start (202 `{runId}`; 409 live run, 429 cap) / list runs (`?cursor=`) |
| `/v1/workflow-runs/{user_id}/{run_id}` | `GET` | Run + inputs + events (`?after_seq=`, ≤ 5000 per page) |
| `/v1/workflow-runs/{user_id}/{run_id}/events/stream` | `GET` | SSE: history, then live; `Last-Event-ID` resumes |
| `/v1/workflow-runs/{user_id}/{run_id}/resume` | `POST` | `{decision: approve\|reject, comment?}`; 409 unless `waiting` |
| `/v1/workflow-runs/{user_id}/{run_id}/cancel` | `POST` | Cancel a live run |

### 15.14 Account, usage and export

| Endpoint | Method | Notes |
| --- | --- | --- |
| `/v1/account/{user_id}/profile` | `PATCH` | Display name |
| `/v1/account/{user_id}/avatar` | `GET` / `PUT` / `DELETE` | Profile photo |
| `/v1/account/{user_id}/interests` | `PUT` | |
| `/v1/account/{user_id}/deletion` | `GET` / `POST` / `DELETE` | Status / request (re-auth) / cancel during the grace period |
| `/v1/export/{user_id}/status`, `/token`, `/download` | `GET` / `POST` / `GET` | Streamed zip of the user's data |
| `/v1/usage/{user_id}/summary`, `/conversations`, `/agents` | `GET` | Usage analytics and drill-downs |

Plugins (MCP): [§8.5](#85-mcp-servers-plan-46). Scheduled tasks (`/v1/scheduled-tasks`), skills, memories and commands are listed in the reference.

## 16. Observability, Security, and Edge Behavior

### 16.1 Observability

`core/logging/` is a queue-based structured logging package (config, events, context, filters, formatters, middleware, redaction, operations, stream metrics). `LOG_FORMAT=json` feeds the `../monitoring` log panels. Details: [docs/development/observability.md](../../docs/development/observability.md).

It logs:

- request lifecycle
- DB operations
- auth outcomes
- agent sync and tool fetch outcomes
- inference run outcomes
- blob download metrics

Secrets, tokens and user content are redacted; log fields named like content (`output`, `text`, `input`) are dropped.

### 16.2 Stream metrics

Blob downloads are instrumented with chunk count, forwarded bytes, first-byte latency and total duration.

### 16.3 Proxy awareness

Client IP resolution (`core/security/internal_trust.py`) trusts forwarded headers only when the request carries the edge-proxy marker `TRUSTED_PROXY_SECRET` (injected by nginx). That marker authorizes nothing. Service-to-service calls use the separate `INTERNAL_SERVICE_SECRET`, checked by `require_internal_caller`; `/v1/internal/*` is also denied at the nginx edge.

### 16.4 Rate limiting

One engine (fastapi-redis-sdk, policies in `core/security/rate_limit.py`) with two layers: a global per-identity budget middleware, and strict per-route limits — sign-in per client IP, run starts per user (`INFERENCE_RATE_LIMIT_*`), the live streams per user (`STREAM_CONNECT_RATE_LIMIT_*`), and the paid or storage-heavy routes. Limits fail open on a Redis outage.

### 16.5 CORS

CORS settings are configurable through `CORS_*` env vars, with defaults aimed at local development. Outside `development` / `test` the bridge refuses to start unless every allowed origin is `https` on a public host.

### 16.6 Internal TLS

On Dennis every internal hop is TLS, and `agentic_ui → dialogue_bridge` and `dialogue_bridge → agents` are mutual TLS (`core/security/tls.py`). Local runs are plain HTTP. See `magenticx/CLAUDE.md` § Internal mTLS.

## 17. Configuration

Configuration is loaded from `core/settings.py` (pydantic-settings; secrets use `SecretStr`, and every secret can also be read from a `<NAME>_FILE` path). Every variable with its default: [docs/architecture/configuration.md](../../docs/architecture/configuration.md#dialogue_bridge). Boot requirements: [docs/architecture/service-startup.md](../../docs/architecture/service-startup.md).

### 17.1 Required to start

The bridge refuses to start without:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | async SQLAlchemy database URL |
| every listed identity provider | `IDENTITY_PROVIDERS` (default `entra`): `entra` needs `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`; `oidc` needs `OIDC_ISSUER` (https), `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`; a named id the same as `OIDC_<ID>_*` — the only way in, no dev bypass |
| a session-signing key | `SESSION_SIGNING_BACKEND=oci` + the OCI KMS settings on Dennis (`azure` + `AZURE_*` for Azure Key Vault); `file` + `SESSION_SIGNING_PRIVATE_KEY` locally ([configuration.md](../../docs/architecture/configuration.md#session-signing-signingsettings)) |
| `TRUSTED_PROXY_SECRET` | edge-proxy marker; trusts the forwarded client IP only |
| `INTERNAL_SERVICE_SECRET` | the credential between services; must differ from `TRUSTED_PROXY_SECRET` |
| `SESSION_TOKEN_SECRET` | general-purpose HMAC key (e.g. preview tokens), not the session signer; required outside `development` / `test` |

### 17.2 Upstream and auth variables

| Variable | Default |
| --- | --- |
| `AGENTS_SERVICE_URL` | `https://agents:8003` (the local compose sets `http://agents:8003`) |
| `ENTRA_REDIRECT_URI` / `OIDC_REDIRECT_URI` | the registered callback URL (`http://localhost:8050/api/v1/auth/oidc/callback` locally) |
| `ENTRA_ALLOWED_GROUP_IDS` / `OIDC_ALLOWED_GROUPS` | empty = no group restriction |
| `LOGIN_POST_REDIRECT` / `LOGIN_WELCOME_REDIRECT` / `LOGIN_ERROR_REDIRECT` | `/`, `/login?welcome=1`, `/login` — the landings, the same for every IdP |
| `SESSION_SIGNING_BACKEND` | `oci` (or `azure`; `file` for local dev only) |
| `MCP_GATEWAY_URL` | empty; `http://mcp_gateway:4750` in the local compose |

### 17.3 Session variables

| Variable | Default |
| --- | --- |
| `SESSION_COOKIE_SECURE` | `true` |
| `SESSION_COOKIE_SAMESITE` | `lax` |
| `JWT_ACCESS_TTL_SECONDS` | `28800` (8 h) |
| `JWT_REFRESH_IDLE_TTL_SECONDS` | `1036800` (12 days) |
| `JWT_REFRESH_ABSOLUTE_TTL_SECONDS` | `1728000` (20 days) |
| `MULTI_ACCOUNT_ENABLED` | `true` |
| `MAX_PARKED_ACCOUNTS` | `2` |
| `MAX_DEVICES_PER_ACCOUNT` | `20` |

### 17.4 Rate limit variables

| Variable | Default |
| --- | --- |
| `AUTH_RATE_LIMIT_MAX_ATTEMPTS` | `15` |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS` | `60` |
| `INFERENCE_RATE_LIMIT_MAX_ATTEMPTS` | `10` |
| `INFERENCE_RATE_LIMIT_WINDOW_SECONDS` | `60` |
| `INFERENCE_MAX_ACTIVE_RUNS_PER_USER` | `5` |
| `WORKFLOW_*_RATE_LIMIT_*` | see configuration.md |
| `TRUSTED_PROXY_HEADER_NAME` | `X-Internal-Proxy-Secret` |

### 17.5 Redis (inference event log, denylist, rate limits) variables

| Variable | Default |
| --- | --- |
| `REDIS_URL` | `redis://redis:6379/0` |
| `REDIS_PASSWORD` / `REDIS_PASSWORD_FILE` | `.env` value locally; `/run/secrets/redis_password` on Dennis |
| `REDIS_STREAM_MAXLEN` | `20000` (approximate cap on a run's event stream) |
| `REDIS_STREAM_MAX_BYTES` | `8388608` (bytes one run's stream may hold) |
| `REDIS_STREAM_TERMINAL_TTL_SECONDS` | `3600` (replay window after a run ends) |
| `REDIS_STREAM_READ_BLOCK_MS` | `30000` (`XREAD BLOCK` timeout) |

### 17.5a Workflow run variables

`WORKFLOW_*` (`WorkflowSettings`): approval TTL (24 h), leg idle timeout (900 s) and wall clock (3600 s), watchdog interval, runs kept per workflow, active runs per user (5), event count / size caps, input and spec size caps, persist batching, run-list page size, stream heartbeat. Every variable with its default: [docs/architecture/configuration.md](../../docs/architecture/configuration.md#workflow-runs-workflowsettings).

### 17.6 Encryption keys (plan 48)

The bridge's encryption and MAC keys go through `core/vendors/keys/` (`KMS_BACKEND`: `oci`, `azure` or `file`; the same package as in `agents` and `rag_service`):

| Where | How |
| --- | --- |
| Dennis | `KMS_BACKEND=oci`. Keys such as `SESSION_TOKEN_SECRET` and `LOG_REDACTION_SECRET` exist only as KMS ciphertext (`<NAME>_WRAPPED` + `<NAME>_KMS_KEY_ID`) and are unwrapped once at boot. Parked refresh tokens and user secrets get a KMS data key each. |
| Local | `KMS_BACKEND=file` with `KMS_DEV_KEY` from `magenticx/.env`; plain values in `.env` work too. There is no `magenticx/secrets/` folder. |

Keys, principals, policies and rotation: [docs/architecture/secrets.md](../../docs/architecture/secrets.md).

### 17.7 CORS variables

Defaults allow local origins on ports `8080`, `8050` and `8081` (the mobile app in a browser). See `core/settings.py` (`CorsSettings`) for the authoritative list and override behavior.

## 18. Directory Map

```text
magenticx/dialogue_bridge/
├── main.py                        FastAPI app, lifespan (keyring, migrations, background loops), router wiring
├── alembic.ini                    script_location = core/database/migrations
├── core/
│   ├── settings.py                Environment-driven settings (pydantic-settings)
│   ├── error_handling.py          Exception handlers + upstream-retry helper
│   ├── auth/                      oidc.py (the provider-neutral sign-in flow), tokens.py (RS256 JWTs), signing.py (keyring),
│   │                              session.py (cookies, CSRF, denylist, auth deps), parked.py, app_sign_in.py
│   ├── security/                  internal_trust.py (internal caller, client IP), rate_limit.py, tls.py (mTLS), mcp_egress.py
│   ├── vendors/                   one interface per vendor capability; vendor SDKs imported only here (plan 55):
│   │                              keys/ (KMS_BACKEND oci|azure|file), signing/ (SESSION_SIGNING_BACKEND oci|azure|file),
│   │                              identity/ (IDENTITY_PROVIDERS: entra + any OIDC IdPs; AuthIdentity)
│   ├── database/                  engine.py, models.py (ORM), migrations/ (env.py + versions/)
│   ├── cache/                     client.py (Redis client, LazyRedis bases), integration.py (fastapi-redis-sdk), stream_budget.py
│   ├── http/                      peers.py (the one pooled client for agents-service calls)
│   └── logging/                   Structured logging, redaction, request middleware, stream metrics
├── router/                        Thin HTTP layer, router/<domain>/<resource>.py; calls engine/
│   ├── account/                   auth, app_sign_in, sign_in_methods, account, preferences, usage, export, providers
│   ├── agents/                    catalog, user_agents, tools, skills, memories, commands, mcp_servers, mcp_oauth,
│   │                              model_choice
│   ├── conversations/             conversations, messages, attachments, search, sharing, favicons, remote_images
│   ├── documents/                 documents, comments, suggestions (canvas)
│   ├── inference/                 runs, tasks, voice_agent, speech
│   ├── automation/                scheduled_tasks, workflows
│   └── internal/                  conversations, credentials, memory, agent_commands (agents service only)
├── schema/                        Pydantic request/response models, schema/<domain>/ + base.py
├── engine/                        The logic: DB queries, flows, agents-service calls, background loops
│   ├── account/                   auth, sign_in_methods, profile, status, step_up, deletion, data_export, usage, usage_rollups,
│   │                              preferences, onboarding, session_revocations, user_secrets, providers, model_servers,
│   │                              custom_servers, embedding_model
│   ├── agents/                    catalog (cache, sync, get_usable_agent), tools, tool_prefs, service_urls,
│   │                              user_agents, agent_import, trials, trial_drafts, approval_modes, skills,
│   │                              memories, commands, command_agents, model_availability, connectors,
│   │                              connector_profiles, mcp_* (registry, servers, oauth, access, probe, sweep, …)
│   ├── conversations/             conversations, messages, attachments, sharing, share_pdf, search, titles,
│   │                              suggestions, embeddings, compaction, sources, user_files, file_branches,
│   │                              thumbnails, remote_images, favicons, …
│   ├── documents/                 documents, comments, suggestions, export, canvas_edit
│   ├── inference/
│   │   ├── start.py               Backend-owned inference start orchestration
│   │   ├── history.py             Branch resolution and agent payload serialization
│   │   ├── event_log.py           RedisEventLog: append / read_since / mark_terminal
│   │   ├── runs/                  The run engine: state, runtime, decisions, payloads, finish,
│   │   │                          run_request, legs, manager (InferenceRunManager), stream (SSE), records
│   │   ├── tasks/                 Background sub-agent tasks: tasks, consumers, streams, wakeups
│   │   └── …                      composer_queue, steering, channel, hitl, effort, credentials,
│   │                              activity, output_capture, speech, voice, voice_agent, spoken_answer, local_time
│   └── automation/                scheduled_tasks, schedule_fires, workflows, workflow_runs, workflow_schedules,
│                                  workflow_triggers, workflow_agents, workflow_header_secrets
├── utils/                         Generic helpers only, no feature knowledge:
│                                  validators, citations, pricing, zip_stream, sse, json_lines, http, keyset, public_url
├── requirements.txt
└── Dockerfile
```

**Layering:** `router → engine → utils → core`. Routers stay thin and call `engine/`; `engine/` holds the logic; `utils/` holds only generic helpers. `utils/` never imports `engine/`, and `engine/` never imports `router/`. Packages under `engine/` and `utils/` re-export nothing. Full rules: `magenticx/CLAUDE.md` § Service Structure.

## 19. Local Development

The bridge runs only inside the Docker stack. From the repo root (`magenticx/`):

1. Copy `magenticx/.env.example` to `magenticx/.env` and fill it in. Every local key lives there: `ENTRA_*`, `SESSION_SIGNING_PRIVATE_KEY` (one-line PEM), `KMS_DEV_KEY`, `TRUSTED_PROXY_SECRET`, `INTERNAL_SERVICE_SECRET`, `SESSION_TOKEN_SECRET`, `REDIS_PASSWORD`.
2. Register `http://localhost:8050/api/v1/auth/oidc/callback` as a redirect URI on the Entra app; your account must be in the allowed group.
3. Start the stack: `docker-compose -p magenticx up --build`. The app is at `http://localhost:8050`; the bridge is also published on host port `8002` for debugging.
4. After a bridge change, rebuild just this service (`--no-deps` is mandatory):

   ```bash
   docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --build --no-deps dialogue_bridge
   ```

Host tests run in the per-service venv `.venv/dialogue_bridge`, as CI does; tests live in `tests/dialogue_bridge/<domain>/`, and `tests/integration/` imports bridge modules too. Full setup: `magenticx/CLAUDE.md` § Local Development Setup.

## 20. Docker and Compose

### Dockerfile

The image:

- uses `python:3.12-slim`
- installs `fonts-dejavu-core` (Unicode font for the conversation PDF export)
- installs dependencies from `requirements.txt`
- copies the app into `/app`
- bakes the release tag in as `APP_VERSION` (reported by `/health`)
- starts Uvicorn on port `8002`

### Local compose (`magenticx/docker-compose.yaml`)

- runs as `1000:1000` with `no-new-privileges`
- depends on `agents`, `setup` (the one-shot database roles job), `chat_postgres` (`pgvector/pgvector:pg16`) and `redis` (`redis:7.4-alpine`)
- publishes `8002:8002` (debugging only)
- networks: `backend`, `frontend`, `mcp_net`
- environment: `DATABASE_URL` (role `bridge_app`, password `BRIDGE_DB_PASSWORD`), `AGENTS_SERVICE_URL=http://agents:8003`, `IDENTITY_PROVIDERS` with the `ENTRA_*` and `OIDC_ORACLE_*` values, `SESSION_SIGNING_BACKEND=file` + `SESSION_SIGNING_PRIVATE_KEY`, `KMS_BACKEND=file` + `KMS_DEV_KEY`, the shared secrets from `.env`, `REDIS_URL` + `REDIS_PASSWORD`, `MCP_GATEWAY_URL=http://mcp_gateway:4750`

### Dennis

Releases go through GitHub CI/CD → GHCR (private images) → the Portainer webhook of the Git-based `magenticx` Swarm stack. The image tag in `magenticx/docker-compose-denis.yaml` **is** the release (patch bumps only); never build or push images by hand, and Docker Hub is retired. On Dennis the bridge uses internal TLS / mTLS, Swarm secrets under `/run/secrets/`, OCI KMS for signing and key unwrap, and the `bridge_egress` network for the identity providers and KMS. Details: [docs/architecture/deployment.md](../../docs/architecture/deployment.md) and `magenticx/CLAUDE.md` § Deployment.

## 21. Known Behavioral Notes

- Database schema migrations run automatically on startup via `alembic upgrade head` (see [§7.3](#73-schema-migrations-alembic)). There is no `Base.metadata.create_all` path.
- Platform agent manifests are synchronized on demand, not during startup.
- `get_agent_by_id` reads the in-memory cache (platform agents only) and falls back to the database, so user-authored agents and agents added since boot resolve too. It does not check ownership; user-facing paths use `get_usable_agent` instead.
- An identity provider is the only way to sign in; there is no password route.
- The bridge stores raw binary blobs in Postgres, not in external object storage.
- Image attachments are returned as base64 in the image pagination endpoint.
- Inference runs survive browser disconnects. The background task continues whether or not any observer is connected. A reconnecting SSE client sends its last event id (`?since=` or `Last-Event-ID`); the bridge replays missed events from the run's Redis Stream and then live-tails. A fresh subscribe to a run that already ended gets a Postgres-backed snapshot and the terminal event.
- `redis` has no persistence: recreating it drops every run's event log and the logout denylist (the bridge restores recent logouts from Postgres within 60 s).
- On startup, `cleanup_orphaned_inference_runs()` marks any rows still in `queued`, `running`, or `cancelling` status as `failed`, so a restart never leaves a stale active-run lock on a conversation. Workflow legs that were streaming are failed the same way; runs paused on an approval are left alone.

## 22. Quick File References

- `main.py`: app setup, lifespan and route prefixes
- `core/auth/session.py`: cookies, CSRF, and auth dependencies
- `core/auth/oidc.py`: the sign-in flow (the same for every identity provider)
- `core/auth/signing.py`: session signing keyring
- `core/auth/parked.py`: parked sessions
- `core/vendors/identity/`: identity providers (Entra, generic OIDC)
- `core/vendors/signing/`: session signers (OCI KMS, Azure Key Vault, dev file key)
- `core/vendors/keys/`: KMS-wrapped keys and data keys (OCI KMS, Azure Key Vault, dev file key)
- `core/database/models.py`: ORM schema
- `router/inference/runs.py`: run start, SSE observation (`stream_inference_run_events`), cancel, resume, run listing
- `router/inference/tasks.py`: background tasks, the conversation channel and task SSE
- `router/agents/mcp_servers.py`, `router/agents/mcp_oauth.py`: the MCP registry and OAuth
- `engine/inference/history.py`: branch resolution and multimodal serialization
- `engine/inference/runs/`: detached run lifecycle — InferenceRunManager, InferenceRunRuntime, records, SSE stream
- `engine/agents/catalog.py`: agent cache and catalog sync; `engine/agents/tools.py`: per-agent tools
