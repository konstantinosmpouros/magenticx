# Dialogue Bridge — Complete Reference (Replication Guide, Inference-Focused)

This is an exhaustive, replicate-from-scratch reference for the **`dialogue_bridge`** service (`magenticx/dialogue_bridge/`) — the backend-for-frontend (BFF) of mAgenticX and the only service the browser talks to. It reflects the **current shipped code**. The bridge's headline responsibility, and the deepest section here (§10–§12), is **how it handles inference**: detached server-owned runs, a per-run Redis-Streams event log, and Server-Sent-Events observers with cursor replay.

**Stack:** Python 3.12 · FastAPI · uvicorn (port **8002**) · SQLAlchemy async + asyncpg · Pydantic v2 · Redis (event log + skills cache) · Alembic · pgvector · runs as non-root `1000:1000`.

> **README drift:** the checked-in `README.md` predates two refactors. Ignore it where it (a) references old `core/` paths (`core/database.py`, `core/auth_session.py`, `core/proxy.py`, `core/rate_limit.py`) — the real layout is `core/database/{engine,models}.py`, `core/auth/{session,tokens,signing,providers,oidc,parked}.py`, `core/security/{internal_trust,rate_limit,user_rate_limit,tls}.py`; (b) describes a `sessions` table and `SESSION_MAX_PER_USER` — that table was **dropped** (migration `0008`), auth is now stateless JWTs signed by an OCI KMS HSM key, with Microsoft Entra as the only sign-in (plan 29; Vault userpass + Transit before).

---

## Table of contents

1. [What the bridge is & owns](#1-what-the-bridge-is--owns)
2. [Directory structure (actual)](#2-directory-structure-actual)
3. [Bootstrap & lifecycle (`main.py`)](#3-bootstrap--lifecycle-mainpy)
4. [Configuration (`core/settings.py`)](#4-configuration-coresettingspy)
5. [Database schema (every table)](#5-database-schema-every-table)
6. [Migration chain](#6-migration-chain)
7. [Auth & session (stateless JWT)](#7-auth--session-stateless-jwt)
8. [Security (CSRF, rate limits, internal trust, TLS)](#8-security-csrf-rate-limits-internal-trust-tls)
9. [HTTP API — all routers](#9-http-api--all-routers)
10. [**Inference — architecture & lifecycle**](#10-inference--architecture--lifecycle)
11. [**Inference — event transport (Redis Streams + SSE)**](#11-inference--event-transport-redis-streams--sse)
12. [**Inference — cancel, HITL resume, persistence, reaping**](#12-inference--cancel-hitl-resume-persistence-reaping)
13. [Conversation & message tree](#13-conversation--message-tree)
14. [Attachments & blobs](#14-attachments--blobs)
15. [Conversation embeddings & memory search (pgvector)](#15-conversation-embeddings--memory-search-pgvector)
16. [Sharing & export](#16-sharing--export)
17. [Scheduled tasks](#17-scheduled-tasks)
18. [Skills, memories, catalog (agents-service proxies)](#18-skills-memories-catalog-agents-service-proxies)
19. [Observability](#19-observability)
20. [Deployment](#20-deployment)
21. [Replication checklist & sharp edges](#21-replication-checklist--sharp-edges)

---

## 1. What the bridge is & owns

The BFF. The browser talks **only** to the bridge (via nginx). It owns:

1. **Auth & session** — Microsoft Entra (OIDC) sign-in — the only one — stateless KMS-signed JWT cookies, CSRF.
2. **Persistence** — conversations, the append-only message tree, attachments/blobs (in Postgres), preferences, shares, scheduled tasks, message embeddings.
3. **Inference run lifecycle** — detached server-owned asyncio tasks that call the agents service, fan events through per-run Redis Streams, and persist the terminal result. **This is the core.**
4. **Capability proxying** — agent catalog cache, tool catalog, skills, memories, dictation/TTS/realtime voice, title/suggestion generation.
5. **Browser-facing safety** — CSRF, CORS, rate limiting, proxy-aware client IP.

It does **not** run agent logic, retrieval, or SQL — those are the agents/rag services.

```mermaid
flowchart LR
    UI[agentic_ui] -->|cookies + CSRF, mTLS via nginx| BRIDGE[dialogue_bridge :8002]
    BRIDGE -->|OIDC auth-code + PKCE| ENTRA[(Microsoft Entra)]
    BRIDGE -->|Sign digest| KMS[(OCI KMS)]
    BRIDGE -->|async SQLAlchemy, verify-full| PG[(Postgres chat_db)]
    BRIDGE -->|per-run event log| REDIS[(Redis Streams)]
    BRIDGE -->|SSE /stream + /resume, mTLS| AGENTS[agents :8003]
    AGENTS -->|reverse: /v1/internal/memory/search| BRIDGE
```

---

## 2. Directory structure (actual)

```text
magenticx/dialogue_bridge/
├── main.py                     App factory, lifespan (alembic → orphan-reap → scheduler → embed sweeper), router wiring, /health
├── alembic.ini                 sqlalchemy.url blank (env.py sources it from settings at runtime)
├── core/
│   ├── settings.py             Pydantic-settings; every group + boot validators + *_FILE secret resolution
│   ├── error_handling.py       Shared exception handler + upstream-retry helper
│   ├── cache/
│   │   ├── client.py           Shared async Redis client factory (rediss:// TLS conditional)
│   │   ├── integration.py      fastapi-redis-sdk install (pool lifespan, global budget, caching); env prime→warm→scrub
│   │   └── policies.py         Cache key families, TTL/eviction-group registry, shared imperative CacheBackend
│   ├── auth/
│   │   ├── session.py          login/refresh/logout, cookies, CSRF, auth dependencies, Redis sid denylist, refresh_guard
│   │   ├── tokens.py           mint/verify stateless JWTs (RS256)
│   │   ├── signing.py          session signing keys: OCI KMS (prod) / file (dev), public keys by kid
│   │   ├── providers.py        AuthIdentity — the normalized identity a sign-in produces
│   │   └── oidc.py             Microsoft Entra relying party (MSAL auth-code + PKCE), group gate
│   ├── security/
│   │   ├── internal_trust.py   require_internal_caller, internal_service_headers, client-IP resolution
│   │   ├── rate_limit.py       fastapi-redis-sdk policies: verified-identity budget + auth/inference/speech/MCP deps
│   │   ├── mcp_egress.py       the one httpx client for MCP + MCP-OAuth calls: the mcp_gateway proxy, https/443, no redirects (plan 46)
│   │   └── tls.py              httpx verify=/cert= mTLS helpers
│   ├── logging/                config, context, events, filters, formatters, middleware, redaction, stream_metrics, exception_handlers
│   └── database/
│       ├── engine.py           async engine, SessionLocal, get_db, Postgres verify-full SSL, Base, gen_uuid
│       ├── models.py           EVERY ORM table
│       └── migrations/         env.py (sync-driver migrations) + versions/ 0001_baseline …
├── router/                     thin HTTP layer (auth deps, CSRF, rate limits, request/response) → calls engine/
│   ├── account/                auth · account · preferences · usage · export
│   ├── agents/                 catalog · user_agents · tools (per-agent tools/model) · mcp_servers + mcp_oauth (Plugins, `/v1/plugins`) · skills · memories · commands
│   ├── conversations/          conversations · messages · attachments · search · sharing (share links) · favicons
│   ├── documents/              documents · comments · suggestions (canvas, plan 44)
│   ├── inference/              runs (start, SSE observe, cancel, active runs) · tasks · voice · speech
│   ├── automation/             scheduled_tasks · workflows (/v1/workflows + /v1/workflow-runs)
│   └── internal/               conversations · memory · credentials (service-to-service, require_internal_caller)
├── schema/                     Pydantic DTOs in the same domain folders as router/ + re-exporting __init__.py
│   ├── base.py                 shared building blocks (Senders, EffortLevel, UTC datetime)
│   ├── account/ · agents/ · documents/ (… export, canvas_edit) · automation/ · internal/
│   ├── conversations/          … + sharing · sources · compaction
│   └── inference/              runs · tasks · voice
├── engine/                     the logic: DB queries, flows, agents-service calls, background loops
│   ├── account/                auth · profile · preferences · status · deletion (plan 32) · data_export (plan 27) · usage ·
│   │                           usage_rollups (daily usage + tool rollups) · user_secrets (plan 46: the KMS-envelope
│   │                           secrets store, the only module that touches user_secrets) · step_up (the fresh-sign-in window)
│   ├── agents/
│   │   ├── catalog.py          agent cache (_AGENT_CACHE), sync with the agents service, get_usable_agent
│   │   ├── tools.py            one agent's tools + model for one user (fetch_agent_tools, fetch_agent_model, approvals)
│   │   ├── service_urls.py     URLs of the agents-service endpoints the bridge calls
│   │   ├── mcp_servers.py      Plugins → MCP servers: list, add, edit, test, remove; plan 39's row + run filters (plan 46)
│   │   ├── mcp_registry.py     shared ground: ids (`r-<slug>`), variables, secret purposes, row reads, record_probe (rug pull), runnable
│   │   ├── mcp_url_guard.py    the URL rules (https:443, public FQDN, IDNA, every A/AAAA public); `mcp_ssrf_refused`
│   │   ├── mcp_probe.py        test connection: a raw initialize POST to classify, then an SDK session (streamable HTTP → SSE), 10 s
│   │   ├── mcp_snapshot.py     tool-list hygiene, tools_hash, the diff of a changed list
│   │   ├── mcp_oauth.py        the MCP OAuth client: discovery, registration, PKCE, Redis state, callback, refresh, revoke
│   │   ├── mcp_config_json.py  the mcp.json view: render / preview / apply
│   │   ├── mcp_access.py       the per-run MCP access bundle + default Ask first
│   │   ├── mcp_sweep.py        background loop: OAuth refreshes + the daily tool re-list
│   │   └── user_agents · agent_import · trials + trial_drafts (plan 40) · tool_prefs · skills · memories · commands
│   ├── conversations/          conversations · messages · attachments · inputs · user_files · workspace_names ·
│   │                           sources (files + citation sources in the agents service) · sharing · share_pdf
│   │                           (PDF renderer, assets/logo.png) · search · embeddings · titles · suggestions ·
│   │                           favicons · compaction + compaction_lock · runtime_reaps
│   ├── documents/              documents · comments · suggestions · export · canvas_edit (canvas, plan 44)
│   ├── inference/
│   │   ├── runs/               ★ the run engine, one module per concern:
│   │   │                       state (statuses, clock) · runtime (InferenceRunRuntime: a live run's state,
│   │   │                       delta coalescing) · decisions (HITL) · payloads (InferenceRunOut, frames) ·
│   │   │                       finish (persist + usage + run-finished hooks) · manager (InferenceRunManager,
│   │   │                       _do_stream/_do_resume) · stream (replay + live tail) · records (create, limits,
│   │   │                       cancel/resume, restart cleanup)
│   │   ├── start.py            the 5 start modes → placeholder creation
│   │   ├── history.py          history assembly, path resolution, nearest_committed_ai, multimodal serialization
│   │   ├── event_log.py        ★ RedisEventLog (XADD/XREAD/EXPIRE) per-run stream
│   │   ├── channel · composer_queue · hitl · effort · activity · output_capture · speech · voice ·
│   │   │                       credentials (plan 46: a live background run's MCP access bundle)
│   │   └── tasks/              background sub-agent tasks (plan 41): tasks · consumers · streams · wakeups
│   └── automation/             scheduled_tasks (Scheduler loop) · workflows (definitions proxy) ·
│                               workflow_runs (★ run manager, event stream, watchdog) · workflow_schedules
├── utils/                      generic helpers only — no knowledge of any feature
│   └── validators · citations · zip_stream · pricing (price table, call_cost_micros) ·
│       sse (parse_sse_bytes) · http (Content-Disposition builders) · json_lines (JSON parse with key line numbers)
├── requirements.txt · Dockerfile
```

**Layering:** `router → engine → utils → core`. Routers stay thin and call `engine/`; `engine/` holds the logic (DB queries, flows, agents-service calls, background loops); `utils/` holds only generic helpers with no knowledge of a feature. `utils/` never imports `engine/`, and `engine/` never imports `router/`. `router/`, `schema/` and `engine/` share the same domain folders (account, agents, conversations, documents, inference, automation); `router/` and `schema/` add `internal/` for the service-to-service routes.

---

## 3. Bootstrap & lifecycle (`main.py`)

Import-time `sys.path.append(PACKAGE_ROOT)` (`main.py:1-7`) → absolute imports. `configure_logging()` at import (`:47`); importing `core.settings` constructs `Settings()`, so **any settings-validation failure aborts import**.

**Migrations run in a subprocess** — `_run_alembic_upgrade()` (`main.py:51-76`) runs `alembic -c <root>/alembic.ini upgrade head` via `subprocess` (not in-process: alembic's `env.py` spins its own `asyncio.run` in a worker thread and would deadlock nested event loops). Non-zero exit → `RuntimeError` → **startup crashes**.

**Lifespan** (`main.py:79-116`), in order:

1. If `RUN_MIGRATIONS_ON_STARTUP` (default `True`) → `await asyncio.to_thread(_run_alembic_upgrade)` (keeps the loop responsive). `false` → warn and skip (emergency knob).
2. `await cleanup_orphaned_inference_runs()` — flip every `messages` row in an active streaming state to `failed` and clear every `active_assistant_message_id` (a process restart killed those asyncio tasks; runs *before* the scheduler so a restart-interrupted scheduled fire reads as failed). Then `await cleanup_orphaned_workflow_runs()` — every `queued` / `running` workflow run → `failed` ("interrupted by a service restart"); `waiting` runs are left alone (their state is in the engine's checkpoint).
3. `scheduler.start()` — in-process scheduled-tasks loop (no-op if `SCHEDULER_ENABLED=false`).
4. Launch `run_embedding_sweeper(stop_event)` as a background task (no-op if `EMBEDDINGS_ENABLED=false`).
5. Launch `run_account_purger(stop_event)` — purges accounts whose deletion grace period is over, one at a time, and resumes any purge a restart interrupted (no-op if `ACCOUNT_DELETION_ENABLED=false`; see [account-deletion](../flows/account-deletion.md)).
6. Launch `drain_runtime_reaps()` once — sends the reaps of conversations deleted while the agents service could not be reached (`pending_runtime_reaps`, plan 36; see [conversation-management](../flows/conversation-management.md)).
7. Launch `run_trial_sweeper(stop_event)` (`engine/agents/trials.py`, plan 40) — every `AGENT_TRIAL_SWEEP_INTERVAL_SECONDS` deletes "Try it" conversations older than `AGENT_TRIAL_CONVERSATION_TTL_HOURS` (skipping one with an active run), reaping their runtime like any delete.
8. Launch `run_workflow_watchdog(stop_event)` (`engine/automation/workflow_runs.py`, plan 38) — every `WORKFLOW_RUN_WATCHDOG_INTERVAL_SECONDS` fails workflow legs idle past `WORKFLOW_RUN_STREAM_IDLE_TIMEOUT_SECONDS` and approvals left `waiting` past `WORKFLOW_APPROVAL_TTL_HOURS`. See [workflows](../flows/workflows.md).
9. Launch `run_user_secrets_maintenance(stop_event)` (`engine/account/user_secrets.py`, plan 46) — at boot and daily: prunes `user_secret_usage` older than `USER_SECRETS_USAGE_RETENTION_DAYS` (90) and, only when one indexed `EXISTS` finds a row with an old `kms_key_version` label (and the store is configured), re-wraps data keys onto the current version in batches of `USER_SECRETS_REWRAP_BATCH` (500). A failed pass retries after 5 minutes. See [secrets](../architecture/secrets.md).
10. Launch `run_mcp_sweep(stop_event)` (`engine/agents/mcp_sweep.py`, plan 46) — every `MCP_SWEEP_INTERVAL_SECONDS` (300), when MCP is on: refreshes OAuth tokens expiring within twice `MCP_OAUTH_REFRESH_LEEWAY_SECONDS`, and re-lists the tools of enabled servers last checked more than `MCP_TOOLS_RECHECK_HOURS` (24) ago, `MCP_SWEEP_BATCH_SIZE` (50) at a time (a changed list → health `changed`, held as pending).
11. `yield`. Shutdown: set the stop events → `scheduler.stop()` (a drain: no new claim, the claimed fires finish, up to `SCHEDULER_DRAIN_TIMEOUT_SECONDS`) → `await asyncio.wait_for(task, 10)` for the sweeper, the purger, the reap drain, the trial sweeper, the workflow watchdog, the secrets maintenance and the MCP sweep (cancel on timeout) → `drain_usage_writes()` (secret use counts still being written; 5 s, else `user_secret_usage_drain_timeout`).

**App** — `FastAPI(title="Bridge Service", lifespan=lifespan)`, `register_exception_handlers(app)` (handles `HTTPException`, `RequestValidationError`, catch-all `Exception`; 429s are produced by fastapi-redis-sdk's own `RateLimitExceeded` handler, registered by `install_redis_sdk`).

**Middleware** (request-path order is reverse of add order): `RequestLoggingMiddleware → RateLimitMiddleware (SDK global budget) → CacheResponseCaptureMiddleware (SDK) → CORSMiddleware → routes`. `install_redis_sdk(app)` (`core/cache/integration.py`) adds the SDK middlewares + wraps the lifespan with the Redis pool context. Then `add_pagination(app)`. `GET /health` → `{"status":"ok"}`, `include_in_schema=False`, exempt from logging + the budget.

**16 routers, all `/v1/*`**: `auth`, `inference`, `speech`, `voice`, `catalog`, `preferences`, `usage`, `conversations`, `messages`, `attachments`, `shared-conversations`, `search`, `skills`, `memories`, `scheduled-tasks`, `workflows` (`/v1/workflows`) + `workflow-runs` (`/v1/workflow-runs`) — two routers in `router/automation/workflows.py` — and `internal` (service-to-service, `require_internal_caller` + nginx-denied).

**Scheduler loop** (`engine/automation/scheduled_tasks.py`): every `poll_interval_seconds` (30) → `_tick()`: reap timed-out headless fires → sweep the firing ledger (`engine/automation/schedule_fires.py`: re-fire claims that never started, abandon them after `SCHEDULER_FIRE_MAX_ATTEMPTS`) → `claim_due_tasks` under `SELECT … FOR UPDATE SKIP LOCKED` (advances `next_run_at` and inserts the slot's `schedule_fires` row — unique per slot — and commits *before* firing → deploy-overlap double-fire safety) → `fire_task_claim` (`claimed → started` compare-and-set, then `fire_scheduled_task`, which reuses `start_inference_flow` + `inference_run_manager.launch`) → workflow schedules, the same way → ledger retention → the `scheduler_heartbeat` event. See [scheduled-tasks](../flows/scheduled-tasks.md#the-firing-ledger).

**Embedding sweeper** (`engine/conversations/embeddings.py`): claims batches of finalized, non-error, non-empty, **non-private** messages with no embedding, embeds via the agents `/embed` proxy, upserts `ON CONFLICT (message_id) DO NOTHING`; sleeps 0.75s after a productive pass / 8s idle; wakes early on stop.

---

## 4. Configuration (`core/settings.py`)

`SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)`; root `Settings()` singleton. `_resolve_file_backed_secret(*names)` reads `<NAME>_FILE` (raises on unreadable path) else `<NAME>`. `DATABASE_PASSWORD_FILE` is spliced into a password-less `DATABASE_URL` (inline password wins → local dev untouched).

Groups (env alias → default):

- **App** — `APP_ENV`/`ENV`→`development` (gates the boot validators), `APP_VERSION`/`IMAGE_TAG`, `LOG_SERVICE_NAME`→`dialogue_bridge`.
- **Database** — `DATABASE_URL` (**required**, SecretStr), echo/pool knobs, `RUN_MIGRATIONS_ON_STARTUP`→True.
- **Session** — `SESSION_COOKIE_SECURE`→True, `SESSION_COOKIE_SAMESITE`→lax, `SESSION_COOKIE_DOMAIN`→None, cookie names (auto `__Host-mx_session`/`_refresh`/`_csrf` when secure+no-domain), `SESSION_CSRF_HEADER_NAME`→`X-CSRF-Token`, `SESSION_TOKEN_SECRET` (general-purpose HMAC — DOCX-preview tokens + redaction fallback).
- **Entra** — `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` (file-backed) — **mandatory**; plus `ENTRA_REDIRECT_URI`, `ENTRA_ALLOWED_GROUP_IDS`, `ENTRA_POST_LOGIN_REDIRECT`→`/`, `ENTRA_WELCOME_REDIRECT`→`/login?welcome=1`, `ENTRA_LOGIN_ERROR_REDIRECT`→`/login`, `ENTRA_AUTHORITY_HOST`.
- **JWT** — `JWT_ISSUER`→`magenticx-bridge`, `JWT_AUDIENCE`→`magenticx`, `JWT_ACCESS_TTL_SECONDS`→28800 (8h, bound 60–86400), `JWT_REFRESH_IDLE_TTL_SECONDS`→604800 (7d), `JWT_REFRESH_ABSOLUTE_TTL_SECONDS`→2592000 (30d), `JWT_REFRESH_REUSE_GRACE_SECONDS`→30, `JWT_LEEWAY_SECONDS`→30. Out-of-range → startup fail.
- **Signing** — `SESSION_SIGNING_BACKEND`→`kms` (or `file`, dev only), `SESSION_SIGNING_ACTIVE_KID`→100, `SESSION_SIGNING_KEYS` (`kid:key_version_ocid`), `SESSION_SIGNING_LEGACY_KIDS` (verify-only), `SESSION_SIGNING_PUBLIC_KEYS_DIR`→`/app/signing_keys`, plus `OCI_KMS_*` / `OCI_*` for the KMS key and its signing principal. Incomplete → startup fail, in every environment.
- **TLS** — `INTERNAL_CA_CERT_PATH` (str; drives Postgres verify-full + Redis TLS), `INTERNAL_CLIENT_CERT_PATH`/`_KEY_PATH` (SecretStr).
- **Upstream** — `AGENTS_SERVICE_URL`→`https://agents:8003`.
- **Inference** — `INFERENCE_TOOL_RESULT_MAX_CHARS`→16000, `INFERENCE_SSE_HEARTBEAT_SECONDS`→15.0.
- **Pricing** (`PricingSettings`) — `MODEL_PRICES_JSON` / `MODEL_PRICES_JSON_FILE`→empty: a JSON override merged over `utils/pricing.py`'s default prices (USD per 1M tokens). Parsed when that module is imported; **invalid → startup fail**. See [configuration](../architecture/configuration.md#model-pricing-pricingsettings).
- **Speech / Attachments / Share / Generation / Embeddings** — dictation 25MiB; attachments 25MiB each + 10/msg + DOCX-preview-token TTL 60s; share default 30d / max 365d; embeddings `EMBEDDINGS_ENABLED`→True, `dimensions`→1536 (must match agents + migration 0010), sweeper batch 64 / 0.75s active / 8s idle.
- **HTTP timeouts** — per-upstream `httpx.Timeout` (inference read/write 180s; generation 120s; voice 75s).
- **Voice** — `realtime_model`→`gpt-realtime`, `default_realtime_voice`→alloy, 11-voice frozenset.
- **Proxy** — `TRUSTED_PROXY_HEADER_NAME`→`X-Internal-Proxy-Secret`, `TRUSTED_PROXY_SECRET` → `proxy.secret` (file-backed; edge-proxy marker, trusts the forwarded client IP only), `INTERNAL_SERVICE_SECRET` → `proxy.internal_secret` (file-backed; the service credential).
- **Redis** — `REDIS_URL`→`redis://redis:6379/0`, `REDIS_PASSWORD[_FILE]`, `REDIS_STREAM_MAXLEN`→20000, `REDIS_STREAM_TERMINAL_TTL_SECONDS`→3600, `REDIS_STREAM_READ_BLOCK_MS`→30000, skills-cache TTLs 86400/7200/7200.
- **Rate limit** — auth 4/60, inference 10/60, **per-user 300/60** (app-wide), `INFERENCE_MAX_ACTIVE_RUNS_PER_USER`→5; workflows (per user, 60 s windows) `WORKFLOW_READ_RATE_LIMIT_*`→60, `WORKFLOW_MUTATE_RATE_LIMIT_*`→20, `WORKFLOW_BUILDER_RATE_LIMIT_*`→120 (catalog + tools + validate, keyed on the session), `WORKFLOW_RUN_RATE_LIMIT_*`→6 (start + resume); MCP servers (plan 46; the table in §9): `MCP_READ_`→60/60s, `MCP_ADD_`→20/3600s, `MCP_UPDATE_`→60/3600s, `MCP_REMOVE_`→20/3600s, `MCP_TEST_`→10/60s + `MCP_TEST_HOURLY_RATE_LIMIT_MAX_ATTEMPTS`→60/hour, `MCP_PREVIEW_`→30/60s, `MCP_APPLY_`→20/3600s, `MCP_OAUTH_START_`→10/60s, and per client IP `MCP_OAUTH_CALLBACK_`→20/60s, `MCP_CLIENT_METADATA_`→60/60s (each `…_RATE_LIMIT_MAX_ATTEMPTS` / `…_RATE_LIMIT_WINDOW_SECONDS`).
- **Workflows** (`WorkflowSettings`, plan 38) — `WORKFLOW_APPROVAL_TTL_HOURS`→24, `WORKFLOW_RUN_STREAM_IDLE_TIMEOUT_SECONDS`→900 (also the leg's read timeout), `WORKFLOW_RUN_STREAM_MAX_SECONDS`→3600 (wall clock per leg), `WORKFLOW_RUN_WATCHDOG_INTERVAL_SECONDS`→60, `WORKFLOW_MAX_RUNS_PER_WORKFLOW`→200, `WORKFLOW_MAX_ACTIVE_RUNS_PER_USER`→5, `WORKFLOW_RUN_MAX_EVENTS`→20000, `WORKFLOW_RUN_MAX_EVENT_BYTES`→65536, `WORKFLOW_RUN_MAX_INPUT_BYTES`→65536, `WORKFLOW_MAX_SPEC_BYTES`→524288, `WORKFLOW_RUN_PERSIST_BATCH`→50, `WORKFLOW_RUN_PERSIST_INTERVAL_MS`→250, `WORKFLOW_RUNS_PAGE_SIZE`→20, `WORKFLOW_RUN_STREAM_HEARTBEAT_SECONDS`→15.
- **User secrets** (`UserSecretsSettings`, `settings.user_secrets`, plan 46 Part A; read only by `engine/account/user_secrets.py` and `step_up.py`) — `USER_SECRETS_KMS_KEY_ID`→`""` (the OCI KMS key `DenisUserSecretsKey`; `dev` locally = the file backend on `KMS_DEV_KEY`; **empty: the bridge still boots, every secret write and open fails closed with 503 `secrets_unavailable`**), `USER_SECRETS_KMS_KEY_VERSION`→`1` (the label stored with each wrapped data key; on Dennis the key's current version OCID — after a rotation set the new one and release, the re-wrap loop follows), `USER_SECRETS_OPEN_LIMIT_PER_PURPOSE`→60, `_PER_USER`→300, `_GLOBAL`→1000 (opens per minute), `USER_SECRETS_ANOMALY_DISTINCT_USERS`→20, `USER_SECRETS_STEP_UP_WINDOW_SECONDS`→600 (60–3600), `USER_SECRETS_STEP_UP_STARTS_PER_HOUR`→10, `USER_SECRETS_REWRAP_BATCH`→500, `USER_SECRETS_USAGE_RETENTION_DAYS`→90. The file KMS backend is refused at use (not at boot) unless `APP_ENV` is development/test.
- **MCP** (`McpSettings`, `settings.mcp`, plan 46 Part D) — `MCP_GATEWAY_URL`→`""` (the `mcp_gateway` egress proxy, `http://mcp_gateway:4750` in both composes; empty = MCP off here: no remote MCP call, no `mcp_access` sent to the agents, the routes that need one answer 503 `mcp_unavailable`), `MCP_PROBE_TIMEOUT_SECONDS`→10, `MCP_OAUTH_HTTP_TIMEOUT_SECONDS`→10, `MCP_MAX_SERVERS_PER_USER`→20, `MCP_MAX_TOOLS_PER_SERVER`→100, `MCP_OAUTH_REDIRECT_URI`→`""` (derived from `ENTRA_REDIRECT_URI`: `…/api/v1/plugins/oauth/callback`), `MCP_OAUTH_CLIENT_NAME`→`mAgenticX`, `MCP_OAUTH_CLIENTS` / `MCP_OAUTH_CLIENTS_FILE` (JSON `{catalogue_id: {client_id, client_secret}}`, pre-registered OAuth apps; empty today; invalid JSON → startup fail), `MCP_OAUTH_STATE_TTL_SECONDS`→600, `MCP_OAUTH_REFRESH_LEEWAY_SECONDS`→300, `MCP_SWEEP_INTERVAL_SECONDS`→300, `MCP_SWEEP_BATCH_SIZE`→50, `MCP_TOOLS_RECHECK_HOURS`→24, `MCP_CREDENTIALS_TASK_WAIT_SECONDS`→3. Property `enabled` = a proxy is configured.
- **Scheduler** — `SCHEDULER_ENABLED`→True, poll 30s, claim batch 10, `run_timeout_seconds`→600 (headless HITL watchdog), max 50 tasks/user, `min_interval_seconds`→300.
- **Logging** — `LOG_LEVEL`→INFO, `LOG_FORMAT`→console, `LOG_TIMEZONE`/`TZ`→Europe/Athens, `LOG_REDACTION_SECRET`.
- **CORS** — `CORS_ALLOWED_ORIGINS`→localhost:8080/8050 + 127.0.0.1:8080/8050, credentials True (**wildcard + credentials = startup error**; outside development/test only `https` public-host origins, else startup error), methods `GET,POST,PUT,PATCH,DELETE`, computed default headers, exposed download/range headers, max-age 600.

**Boot validators (`_finalize_secrets`, refuse to start):** (1) empty `TRUSTED_PROXY_SECRET` or `INTERNAL_SERVICE_SECRET`, or the two equal → raise (all envs); (2) Entra not fully configured → raise (all envs — it is the only way in); (2b) `SESSION_SIGNING_BACKEND=file` outside dev/test → raise, and an incomplete signing config → raise (all envs); (3) outside dev/test, empty `SESSION_TOKEN_SECRET` → raise (dev generates a random one); (4) redaction-secret fallback to token_secret (never fails). Plus: missing `DATABASE_URL`, out-of-range JWT durations, credentialed CORS wildcard, a failed `alembic upgrade head`, or an unreadable `*_FILE` path all abort startup.

---

## 5. Database schema (every table)

Async engine (`core/database/engine.py`): `create_async_engine(url, connect_args={"ssl": ctx})` where `ctx` is a `verify-full` context (`check_hostname=True`, `CERT_REQUIRED`, CA from `INTERNAL_CA_CERT_PATH`) or `None` (dev). SQLite (tests) uses `NullPool` (no pool sizing). `SessionLocal = async_sessionmaker(expire_on_commit=False)`; `get_db()` yields a session. `Base = declarative_base()`; `gen_uuid()` = `str(uuid4())` is every PK default. `EMBEDDING_DIMENSIONS = 1536`.

| Table | Key columns / notes |
| --- | --- |
| **agents** | `id`, `slug`(unique), name/description/icon, `version`, `type`(server_default `"langgraph agent"`), `is_active`, timestamps. Cached manifests from the agents service. |
| **users** | `id`, `username`(unique,idx), `vault_user_id`(unique,idx), `email`(unique,idx), display_name/avatar/full_name/department/role_title, `last_login_at`, `is_active`. `oidc_subject`(unique,idx) is the only key a sign-in resolves by (`upsert_user_from_identity`); `vault_user_id` is historical and unread. |
| **user_preferences** | 1:1 with users (unique `user_id`). `suggestions_enabled`, `show_message_token_usage`(0006), `search_past_convs`(0011, gates cross-conv memory tool), `use_memory`(0012, gates persistent memory), `improve_model`(0027, opt-in, stored only), `personality`+`custom_instructions`(0015, threaded to runs as `context.personalization`), `voice_mode_voice`/`_language`. (The `tools` JSON column was dropped in 0016 — tool enablement is per (user, agent) on the agents service, not a preference.) |
| **conversations** | `user_id`, `agent_id`(last-used pointer; NULL only on a trial of a never-created draft — CHECK `ck_conversations_agent_or_trial`, 0043), `is_trial`(0043, builder "Try it" chat — always private, hidden from every conversation route), `forked_parent_id`/`forked_message_id`(self-ref fork lineage, SET NULL), `agent_name`, `title`, `is_private`, `is_archived`/`archived_at`, `is_reported`/`reported_at`, **`active_assistant_message_id`**(FK→messages SET NULL — the AI msg currently streaming; `post_update=True` to break the write cycle), `last_message_preview`/`last_message_at`. |
| **messages** ★ | The append-only tree AND the run. `conversation_id`(CASCADE), **`parent_message_id`**(self-FK SET NULL — the tree edge; edits/retries are *sibling* rows, never overwrites), `sender`(`message_sender_enum` user/ai), `content`, `liked`, `reasoning_steps`/`reasoning_time_seconds`, `input_tokens`/`output_tokens`(0004), `is_error`/`error_message`, **`checkpoint_thread_id`**(0007, per-branch LangGraph thread), **`checkpoint_id`**(0007, durable head from `CHECKPOINT_COMMITTED`), `raw_events`(JSON, ordered AG-UI events), `agent_id`(SET NULL)/`agent_name`, **`streaming_status`**(queued/running/cancelling/completed/cancelled/failed), `streaming_message_path`(JSON), `streaming_started_at`/`_completed_at`/`_cancel_requested_at`, `scheduled_task_id`(0009, SET NULL). (`streaming_enabled_tools` dropped in 0016.) **Two partial indexes**: unique `WHERE streaming_status IN ('queued','running','cancelling')` (≤1 active stream per conversation) + `WHERE streaming_status IS NOT NULL`. |
| **conversation_reports** | unique `conversation_id`; reason/details/status, optional `message_id`. |
| **conversation_shares** | `token`(unique), `conversation_id`, `owner_user_id`, `snapshot_until_message_id`, `snapshot_json`(frozen payload), `is_active`, `revoked_at`, `expires_at`(idx). |
| **attachments** / **blobs** | attachment metadata (file_name/mime_type/size_bytes) → `blob_id`(1:1). **blobs.data is `LargeBinary` — bytes live in Postgres, no filesystem/object store.** |
| **scheduled_tasks** | `user_id`, `agent_id`(SET NULL)/agent_name/agent_slug, `conversation_id`(bound mode), `prompt`, `target_mode`(fresh/bound), `schedule_kind`(one_off/interval/cron), `schedule_spec`(JSON), `timezone`, `status`, `next_run_at`, `last_run_*`, `run_count`/`max_runs`, `expires_at`. Partial index `WHERE status='active'`. `last_run_message_id` is a plain String (NOT an FK — avoids a cycle). |
| **message_embeddings** | `message_id` PK+FK(CASCADE) 1:1, `embedding Vector(1536)` (pgvector), `model`, `created_at`. **HNSW cosine index** (`vector_cosine_ops`) in migration 0010. Separate table so the hot `messages` table stays lean. |
| **message_usage** / **tool_usage** | Per-answer splits written once by `_finish_run`: tokens, cost, truncation and speed per (scope, agent, model) (0033, metrics 0041); tool calls, errors, duration and output size per (scope, agent, tool) (0041). |
| **workflow_runs** | Plan 38 (0044). One run of a user's workflow — not a conversation. `user_id`(CASCADE), `workflow_id` (plain string — the definition lives in `agent_runtime`), `workflow_name` (denormalised), `version_no`, `trigger_kind`(`manual` \| `schedule`), `status` (queued/running/waiting/succeeded/failed/cancelled), `inputs` JSON, `error`, `thread_id` (the engine's LangGraph thread), `event_count`, `started_at`/`finished_at`, timestamps. Unique partial `uq_workflow_runs_one_live (user_id, workflow_id) WHERE status IN live`; partial `ix_workflow_runs_live_status`; list index `(user_id, workflow_id, created_at DESC)`. |
| **workflow_schedules** | Plan 38 §3.9 (0045). One per workflow whose start node is an enabled `trigger.schedule` — the scheduler's materialisation of the spec. PK `workflow_id`, `user_id`(CASCADE), `node_id`, `schedule_kind`/`schedule_spec`/`timezone` (the `scheduled_tasks` shapes), `inputs` JSON, `status` (active/paused/finished), `next_run_at` (partial `ix_workflow_schedules_due` WHERE active), `last_run_at`, `last_run_id` (plain string), `last_run_status` (`started`/`skipped`/`failed`), `run_count`. |
| **workflow_run_events** | Plan 38 (0044). PK `(run_id, seq)`, `run_id`(CASCADE), `type`, `node_id` / `execution_id` / `parent_execution_id` (lifted from the envelope), `payload` JSONB (the AG-UI event, or a truncation marker), `created_at`. Index `(run_id, execution_id)`. |
| **user_mcp_servers** | Plan 39 B3 (0055), the per-user MCP registry since plan 46 (0058). PK `(user_id, server_id)` (`pk_user_mcp_servers`), `user_id`(CASCADE), `server_id` `String(64)` (a catalogue id, or `r-<slug>` for the user's own server — fixed at creation; the part of a tool key before `/`), `installed_at`; `kind` (`catalogue` \| `remote`, CHECK), `catalogue_id` (FK `mcp_catalogue_entries.id`), `display_name` `String(80)`, `url` `String(2048)` (remote only), `auth_type` (`none` \| `token` \| `header` \| `oauth`, CHECK), `auth_header` `String(64)`, `enabled` (true), `trusted` (false), `web_search` (false; remote only, the user's "Searches the web" — a catalogue row's flag is its entry's, 0060), `health` (`unknown` \| `ok` \| `auth_required` \| `unreachable` \| `blocked` \| `changed`), `last_checked_at`, `last_error_code`, `tools_snapshot` JSONB `{transport, tools, pending}`, `tools_hash` `String(64)`, `oauth` JSONB (issuer, endpoints, registration and auth method, resource — never a secret), `created_at` / `updated_at`. Index `(user_id, enabled)`. Credentials live in `user_secrets`. 0058 deleted the `arxiv` rows. Purged explicitly with the account; exported as `account/mcp_servers.ndjson` (no secret). |
| **mcp_catalogue_entries** | Plan 46 (0058, vendors 0059). The MCP servers the platform offers; changed only by migrations. `id` `String(64)` PK, `kind` (`vendor_remote` only, CHECK — no built-in servers), `display_name`, `description`, `logo`, `url` (vendor only), `auth_type` (`none` \| `token` \| `oauth`, CHECK), `oauth` JSONB (`registration` order, `scopes`), `tools_hint` JSONB, `enabled`, `web_search` (false; 0060's `tavily` update matches no row), `created_at`. Seeded: `github`, `notion`, `linear`, `atlassian`, `sentry`, `stripe`. |
| **user_secrets** | Plan 46 (0057). One envelope-encrypted value per (user, purpose): `id` PK (part of the AAD), `user_id`(CASCADE, idx), `purpose` `String(160)` (`<mcp_server\|llm_provider>:<owner>:<name>`, CHECK on the scope), `kms_key_version` (idx, for the re-wrap), `wrapped_dek`, `value_ciphertext` (nonce ‖ AES-256-GCM), `hint` `String(4)` (keys ≥ 12 chars only), `issuer` (OAuth), `expires_at`, `created_at` / `updated_at` / `last_used_at`. `UNIQUE (user_id, purpose)`. Selected **only** by `engine/account/user_secrets.py` (a boundary test). See [secrets](../architecture/secrets.md). |
| **user_secret_usage** | Plan 46 (0057). PK `(secret_id, day)`, `secret_id`(CASCADE), `uses`. Index on `day`. Daily open counts ("14 uses today"), pruned after 90 days. |
| **usage_daily** / **usage_daily_groups** / **tool_usage_daily** | Per-user, per-day, per-agent rollups the Usage tab reads (0034; cost / truncation / first-token / speed columns and `tool_usage_daily` in 0041). Purged explicitly with the account. See [database-schema](../architecture/database-schema.md) and [usage-analytics](../flows/usage-analytics.md). |

The `conversations ↔ messages` cross-FK cycle is resolved via `use_alter` in the baseline.

---

## 6. Migration chain

`alembic.ini` leaves `sqlalchemy.url` blank; `env.py` sources it from `settings` and rewrites `postgresql+asyncpg://` → `postgresql+psycopg2://`, translating the asyncpg `ssl=` to libpq `sslmode=verify-full`+`sslrootcert`. `compare_type`/`compare_server_default` on; revision ids ≤32 chars.

| Rev | Summary |
| --- | --- |
| `0001_baseline` | Full snapshot (incl. the now-dropped `sessions` table). Cross-FKs resolved post-hoc (`use_alter`); enums created implicitly by `create_table`; the two `messages` partial indexes. `alembic stamp`-able on the pre-existing prod DB. |
| `0002` | `agents.type` (server_default `langgraph agent`). |
| `0003` | `messages.agent_id`+`agent_name` (+ backfill AI messages from their conversation's agent). |
| `0004` | `messages.input_tokens`/`output_tokens`. |
| `0005` | **destructive** — drop `messages.plan`/`subagents`/`type` + orphaned `message_type_enum`. |
| `0006` | `user_preferences.show_message_token_usage`. |
| `0007` | `messages.checkpoint_thread_id`(+idx)+`checkpoint_id` (checkpoint lineage). |
| `0008` | **drop `sessions` table** (+4 indexes) — stateless JWT auth. |
| `0009` | `scheduled_tasks` (+partial `WHERE status='active'`) + `messages.scheduled_task_id`. |
| `0010` | `CREATE EXTENSION vector` + `message_embeddings` + hand-written **HNSW** cosine index (needs `pgvector/pgvector:pg16`). |
| `0011` | `user_preferences.search_past_convs`. |
| `0012` | `user_preferences.use_memory`. |
| `0013` | `attachments.origin` (user-uploaded vs agent-generated). |
| `0014` | link auth identities — `users.vault_user_id` nullable + `oidc_subject` + `auth_providers` (Entra OIDC SSO). |
| `0015` | `user_preferences.personality` + `custom_instructions` (personalization). |
| `0016` | **destructive** — retire global tool enablement: drop `user_preferences.tools`, `messages.streaming_enabled_tools`, `scheduled_tasks.enabled_tools`. Tools are now per-agent (`agent.yaml`) + per-(user, agent) disables on the agents service. |
| `0017`–`0040` | See [database-schema](../architecture/database-schema.md) (usage tables `0032`–`0034`, compaction `0035`, generated-file capture `0039`, `messages.command` `0040`, …). |
| `0041_inference_metrics` | Plan 41: cost (`BIGINT` micro-USD), unpriced / truncated calls, time to first token and generation speed on `messages`, `message_usage`, `conversations`, `usage_daily`, `usage_daily_groups`; new `tool_usage` + `tool_usage_daily`. Additive, no backfill. |
| `0042_conversation_files` | Plan 36: `attachments.workspace_name` (an upload's stable name in the agent's `/conversation/input/`, backfilled per conversation in upload order with a frozen copy of the naming rule) + `content_sha256` for uploads (computed in Postgres); new `pending_runtime_reaps` outbox. Additive. |
| `0043_trial_conversations` | Plan 40: `conversations.is_trial` (default false), `agent_id` nullable with CHECK `agent_id IS NOT NULL OR is_trial`, partial index `ix_conversations_trial_created` (`created_at`) `WHERE is_trial` for the sweeper. Additive; downgrade notes the trials' reaps in the outbox, deletes them and restores NOT NULL. |
| `0044_workflow_runs` | Plan 38: `workflow_runs` + `workflow_run_events` (hand-written: partial indexes and the `created_at DESC` list index). Additive; downgrade drops both (run history lost). |
| `0045_workflow_schedules` | Plan 38 §3.9: `workflow_schedules` (PK `workflow_id`, `user_id` CASCADE, the `trigger.schedule` node's cadence + inputs, `status` active/paused/finished, `next_run_at` with partial index `ix_workflow_schedules_due` WHERE active). Additive; downgrade drops it (the specs still hold every schedule — a re-save restores it). |
| `0046`–`0047` | See [database-schema](../architecture/database-schema.md) (async tasks + the composer queue `0046`, `scheduled_tasks.is_private` dropped `0047`). |
| `0048_message_effort` | `messages.effort` (`VARCHAR(16)`, nullable): the reasoning effort a user message asked for, forwarded as the run context's `effort`. Additive, no backfill. |
| `0049_attachment_source_path` | Plan 44: `attachments.source_path` (`VARCHAR(1024)`, nullable) — the virtual path a generated file was presented from, the key of its canvas document's versions. Set by the run-end capture, copied on fork. Additive, no backfill (the UI falls back to `/conversation/output/<file_name>`). |
| `0050_message_canvas_edit` | Plan 44 Phase 4.3: `messages.canvas_edit` (`JSON`, nullable) — Ask agent on a canvas selection: `{path, version, selection, headingPath, instruction, preset}` (v2 adds `commentId` in the same JSON, no migration) on a user message, forwarded as the run context's `canvas_edit`. Additive, no backfill. |
| `0051`–`0054` | See [database-schema](../architecture/database-schema.md) (PDF previews `0051`, interjections `0052`, queued-message list `0053`, approval modes `0054`). |
| `0055_user_mcp_servers` | Plan 39 B3: `user_mcp_servers (user_id, server_id, installed_at)`, PK `(user_id, server_id)`, FK `users.id` CASCADE; installed `tavily` + `arxiv` for every existing user so no tool disappeared (both servers' rows were deleted again by `0058`). Downgrade drops the table (installs only). |
| `0056_schedule_fires` | See [database-schema](../architecture/database-schema.md) (the scheduler's firing ledger). |
| `0057_user_secrets` | Plan 46 Part A: `user_secrets` (UNIQUE `(user_id, purpose)`, CHECK `ck_user_secrets_purpose_scope`, indexes on `user_id` and `kms_key_version`) and `user_secret_usage` (PK `(secret_id, day)`, index on `day`). Additive; downgrade drops both (every stored secret with them). |
| `0058_user_mcp_registry` | Plan 46 Part D: `mcp_catalogue_entries` (empty; `kind` CHECK `vendor_remote` only); deletes the `tavily` and `arxiv` rows of `user_mcp_servers` and every `tavily/…` / `arxiv/…` key of `user_agent_tool_prefs` (the platform runs no MCP server); the registry columns on `user_mcp_servers`, FK to the catalogue, CHECKs on `kind` / `auth_type`, index `(user_id, enabled)`. Downgrade drops the columns, the users' remote rows and the catalogue (the Tavily and arXiv rows are not restored). |
| `0059_mcp_vendor_catalogue` | Plan 46 D5: the vendor remote entries `github` (token), `notion`, `linear`, `atlassian`, `sentry`, `stripe` (OAuth). Additive. |
| `0060_mcp_web_search_flag` | `web_search` Boolean `NOT NULL DEFAULT false` on `mcp_catalogue_entries` and `user_mcp_servers`; sets it on `tavily`, which matches no row since Tavily left the catalogue. Additive; downgrade drops both columns. **Current head.** |

Partial/`postgresql_where` and pgvector-opclass indexes are always hand-written (autogenerate blind spots). **No inference-run table exists** — the run is the `messages.streaming_*` columns, present since the baseline.

---

## 7. Auth & session (stateless JWT)

**Model:** once Microsoft Entra has proven identity, the bridge issues two **RS256 JWTs signed by an HSM-protected key in OCI KMS** (`core/auth/signing.py`; the private key never leaves the HSM and only a SHA-256 digest is sent; local dev uses a file key). Every signature is verified against the pinned public key before it is issued. There is **no session table** — sessions are stateless. Per-request verification is signature-only against public keys loaded from files at boot (no DB or KMS call on the hot path). The only shared state is a **fail-open Redis logout denylist keyed by `sid`**.

**Sign-in** (`GET /v1/auth/oidc/login` → Microsoft → `GET /v1/auth/oidc/callback`, `router/account/auth.py`): `/oidc/login` is rate-limited per-IP and 302s to Entra after storing `{state, nonce, PKCE}` single-use in Redis; the callback takes + deletes that flow, redeems the code via MSAL (`core/auth/oidc.py`, sync → `asyncio.to_thread`), applies the group gate (fail closed) → `upsert_user_from_identity` resolves the row **by `oid` only** (a first sign-in whose username/email is taken → `IdentityConflictError` → `?sso=conflict`, never a merge) → `?sso=disabled` if inactive → `finalize_login` mints the access (8h) + refresh pair through the signing keyring (KMS on Dennis, both signed concurrently) sharing one login-session `sid`, registers the refresh `jti`, parks the outgoing session when `consume_park_intent` says this was "add another account", and sets access + refresh + CSRF cookies on a 302 to `/`. Refusals redirect to `/login?sso=<failed|denied|conflict|disabled>` with no cookies — plus `&add=1` when the refused sign-in was "add another account" (the intent is read before validation for exactly this), so the SPA stays on the add-account screen and the reason stays visible. There is no password route (`POST /v1/auth/login` was removed in plan 29).

**Edit profile** (`PATCH /v1/account/{user_id}/profile`, `router/account/account.py` → `engine/account/profile.py`): auth → CSRF → `profile_update_rate_limit`; saves `{displayName}` (normalized, ≤ 64 chars, invisible/bidi characters refused by `schema.ProfileUpdate`) into `users.preferred_name`, which sign-in never overwrites; `null` clears it. Returns the `UserProfile`, whose `displayName` is `UserTable.shown_name` (chosen name, else Entra's). **Photo:** `PUT`/`DELETE`/`GET /v1/account/{user_id}/avatar` — upload capped while read, re-encoded by Pillow (PNG/JPEG/WebP only, pixel cap, 256 px WebP, metadata dropped) into `user_avatars`; served only to the owner and accounts parked on the same browser (404 otherwise), with `nosniff` and a sandboxing CSP. `UserProfile.avatarUpdatedAt` versions the URL the UI builds.

**Fresh sign-in for secrets** (plan 46, `engine/account/step_up.py`): `GET /v1/auth/oidc/login?reauth=true&purpose=secrets[&popup=1]` is plan 32's re-authentication (`prompt=login`, same account only) with a purpose; `purpose` without `reauth=true` → 400, an unknown purpose → 422; at most `USER_SECRETS_STEP_UP_STARTS_PER_HOUR` (10) starts per user (429; the counter fails open). The purpose and popup flag ride server-side with the flow state (`consume_reauth_purpose`, single use). On success the callback grants the **newly minted session** a window: Redis `stepup:secrets:<sha256(sid)>`, TTL `USER_SECRETS_STEP_UP_WINDOW_SECONDS` (600; `step_up_granted`); Redis down → no window (fail closed). It lands on fixed paths only: popup `/step-up-done.html?ok=1&popup=1` or `?ok=0&reason=<failed|denied|mismatch|conflict|disabled|unavailable>&popup=1`, else `/plugins?tab=mcp&reauth=done|failed`. Secret routes without the window answer `403 {"code":"step_up_required"}`. See [authentication-and-session](../flows/authentication-and-session.md).

**Per-request auth dependencies** (`core/auth/session.py`):

- `require_session` → verifies the access JWT (from `Authorization: Bearer` OR the `__Host-`/access cookie), checks the Redis denylist (fail-open), requires `act=true`; 401 on failure.
- `require_current_user` → lightweight `AuthUser(id, is_active)` (no DB load).
- `require_bound_user_id` → 403 if path `{user_id}` ≠ JWT `sub`.
- `validate_userId` (`utils/validators.py`) → the standard per-user gate.
- `validate_convId`/`_full` → load `ConversationTable` scoped by `(id, user_id)`, 404 if not owned.
- `require_csrf_protection` → for non-GET/HEAD/OPTIONS, constant-time compare `X-CSRF-Token` header vs CSRF cookie (double-submit); pure-bearer clients (no access cookie) are exempt.
- The live streams (run stream, conversation channel, task drill-down) are ordinary `GET` routes, so they use `validate_userId` like any other read (401 / 404, no special socket auth).

**Refresh** (`POST /v1/auth/session/refresh`, CSRF-gated): `require_refresh_session` verifies the refresh cookie; `refresh_guard.status(sid,jti)=="reuse"` → revoke the whole session + 401 (replay defense); else `rotate_session` mints a new pair reusing the original `sid`, `refresh_guard.rotate` advances the `jti` and graces the old one for `JWT_REFRESH_REUSE_GRACE_SECONDS`; re-issue cookies. Stateless — no DB write.

**Logout** (`POST /v1/auth/logout`, CSRF-gated): reads access-then-refresh token, denylists its `sid` in Redis for the full refresh TTL (so a token stolen before logout is rejected on the next request), clears cookies. No per-user session cap (stateless tokens carry no server-side roster).

**Cookies:** access + refresh (HTTP-only) + CSRF (readable). `__Host-` prefix when `SESSION_COOKIE_SECURE=true` and no domain (drops the domain attribute).

---

## 8. Security (CSRF, rate limits, internal trust, TLS)

- **CSRF** — double-submit cookie on every state-mutating endpoint (`require_csrf_protection`).
- **Rate limiting, one engine (fastapi-redis-sdk), two layers** — policies in `core/security/rate_limit.py`, installed by `core/cache/integration.py`. (1) Global budget middleware: ~300/min per verified-JWT-user (`verified_identity`; IP fallback), Redis-counted (atomic Lua window; survives deploys, holds across replicas), header-silent, exempts `/health` + `/v1/internal/*`. (2) Strict `rate_limit` dependencies (emit `X-RateLimit-*` + `Retry-After` on 429) — policy: *paid APIs, outward artifacts, and unbounded-storage writes get their own per-user window*: auth `/login` + `/oidc/login` 4/60 per resolved IP, `/session/refresh` 10/60 per IP (OCI KMS mint), inference `/start` 10/60 per user, speech router 20/60 per user, voice `/realtime/{uid}/session` 15/60 (paid Realtime), share create 10/60 (public tokens), PDF export 10/60 (heavy render), custom-skill upload 10/60 (disk writes), message POST 30/60 (blob growth), suggestions 10/60 (LLM-backed), Artifacts file listing 120/60 (`FILES_LIST_RATE_LIMIT_*`, a join over all the user's files per search keystroke), canvas document reads 120/60 (`DOCUMENT_READ_RATE_LIMIT_*`), saves 30/60 (`DOCUMENT_SAVE_RATE_LIMIT_*`, plan 44) and comment writes 60/60 (`DOCUMENT_COMMENT_RATE_LIMIT_*`, plan 44 4.4). The three live streams (run stream, conversation channel, task drill-down) share `stream_connect_rate_limit`, 20 connects / 60 s per user (`STREAM_CONNECT_RATE_LIMIT_*`). Everything **fails open** on a Redis outage (logged + counted as degraded), same stance as the logout denylist.
- **Internal trust** (`core/security/internal_trust.py`) — `require_internal_caller` validates `X-Internal-Proxy-Secret` against `INTERNAL_SERVICE_SECRET` (`is_internal_service_request`, `secrets.compare_digest`; 403 else); `internal_service_headers(request_id[,session_id,user_id])` builds outbound headers for the agents hop (always the service secret; auto-derives raw `X-User-Id`/`X-Session-Id` from the request context so ids correlate with the DB); `resolve_client_ip` only trusts forwarded headers when `is_trusted_proxy_request` matches `TRUSTED_PROXY_SECRET` (the nginx edge marker, which authorizes nothing).
- **mTLS** (`core/security/tls.py`) — `get_httpx_verify()` returns one cached `ssl.SSLContext` with the internal CA and the bridge's client cert for the bridge→agents hop, the same approach as the agents service (httpx 0.28 silently drops a `cert=` tuple next to a `verify` path, which left the bridge without a client cert; `tests/dialogue_bridge/core/test_tls_client_cert.py` pins it with a real mTLS handshake).
- **Three unauthenticated endpoints**: `GET /health`, `GET /v1/shared-conversations/{token}` (public share), `GET /v1/attachments/public/{token}` (HMAC-token-gated Office blob for the Online Viewer, served with `CSP: default-src 'none'; sandbox;` + `nosniff` + `no-store`).
- **`/v1/internal/*`** — defense-in-depth: internal secret **and** nginx `location ^~ /api/v1/internal/ { return 404; }` at the edge.

---

## 9. HTTP API — all routers

nginx strips `/api/`, so the browser calls `/api/v1/...` and FastAPI sees `/v1/...`. Legend: **user** = `validate_userId` (auth + path-user binding); **conv** = `validate_convId(_full)`; **CSRF** = state-mutating (needs `X-CSRF-Token`).

**Auth** `/v1/auth`: `POST /login` (public, rate-limited), `GET /session` (session), `POST /session/refresh` (refresh+CSRF), `POST /logout` (CSRF).

**Inference** `/v1/inference` — see §10–§12: `POST /runs/{user_id}/start`, `GET /runs/{user_id}` (`?status=active`), `GET /runs/{user_id}/{run_id}/events` (SSE), `POST …/cancel`, `POST …/resume`.

**Conversations** `/v1/conversations`: `POST /{uid}` (create), `POST /{uid}/{cid}/fork`, `POST …/share`, `POST …/share/export-pdf`, `DELETE …/share/{share_id}`, `GET /{uid}` + `/pinned` + `/archived` + `/shares`, `GET /{uid}/{cid}` (detail), `GET /{uid}/{cid}/sources` (citation sources, plan 42 — see §13), canvas documents `GET /{uid}/{cid}/documents` · `…/documents/latest?path=` · `…/documents/versions?path=` · `…/documents/versions/{n}?path=` and `POST …/documents/versions` (plan 44, `router/documents/documents.py` — see §13), canvas comments `GET …/documents/comments?path=` · `POST …/documents/comments` · `PATCH …/documents/comments/{id}` · `DELETE …/documents/comments/{id}` (plan 44 4.4, `router/documents/comments.py`), canvas suggestions `GET …/documents/suggestion?path=` · `PUT …/documents/suggestion` · `DELETE …/documents/suggestion?path=` (plan 44 4.6, `router/documents/suggestions.py`), canvas export `POST …/documents/export` (plan 44 4.5, `router/documents/documents.py`), `DELETE /{uid}/{cid}`, `PATCH …/title` · `…/archive` · `…/unarchive` · `…/pin` · `…/unpin`, `POST …/report`.

**Messages** `/v1/messages`: `POST /{uid}/{cid}` (append), `PATCH …/{mid}` (finalize AI placeholder), `POST …/{mid}/like` · `…/dislike`.

**Attachments** `/v1/attachments`: `GET /download/…/{blob_id}` (byte-range 206), `GET /preview/…` (inline), `GET /preview-token/…` (`DocxPreviewTokenOut`), `GET /public/{token}` (**public**, token-gated Office blob), `GET /images/{uid}` (paginated base64), `GET /files/{uid}?kind=&type=&q=&cursor=&limit=` (the Artifacts page, plan 44: `UserFilesPage{items: UserFileOut[], nextCursor}`, keyset newest-first, metadata only — `engine/conversations/user_files.py`; owner-scoped, private chats / trials / blob-less rows left out; `files_list_rate_limit` 120/60 per user after auth), `GET /thumbnail/{uid}/{attachment_id}?kind=image|text&w=` (the Artifacts page's card previews — `engine/conversations/thumbnails.py`; owner-checked by the download's join, else 404; `thumbnail_rate_limit` 600/60 per user after auth. `kind=image`: PNG / JPEG / WebP / GIF first frame only — Pillow restricted to those parsers, SVG always 415 — read capped at 25 MiB (413, one byte past the cap read so an understated size is caught), pixels checked from the header (40 MP, 413; also Pillow's `MAX_IMAGE_PIXELS`), JPEG `draft`, EXIF orientation applied, longest edge `w` clamped 64–960 and snapped to 32, re-encoded WebP q78 with no metadata, in `asyncio.to_thread` under a 2-slot semaphore. `kind=text`: the listing's text types + CSV / TSV, first 2,048 bytes by `substring`, cut at a UTF-8 boundary, `text/plain; charset=utf-8`. Strong ETag over algorithm version / blob id / SHA-256 / kind / width, `If-None-Match` → 304, `Cache-Control: private, max-age=86400`, `nosniff`, `inline`, sandbox CSP; no Redis cache — `allkeys-lru` would evict run event logs and the denylist), `GET /{uid}/{attachment_id}/preview.pdf` (plan 44 4.5: an Office attachment — docx / xlsx / pptx / odt / ods / odp — as a PDF rendered in the sandbox box by the agents service; owner-checked by the download's join, `office_preview_rate_limit` 30/60, cached in `attachment_pdf_previews` by the source SHA-256 within the user's attachments; 415 / 413; 503 `sandbox_unavailable`, 504, 502 as structured bodies — `engine/documents/export.py`).

**Catalog** `/v1/catalog`: `GET /agents` (cache→sync), `GET /models` + `GET /builtin-tools` (the builder's lists, proxied uncached), `GET /{uid}/suggestions`. There is no MCP tool catalog route.

**Per-agent** `/v1/agents` (`router/agents/tools.py`, user-scoped by `validate_userId`, the agent resolved by `get_usable_agent` — someone else's agent is a 404 before any upstream call): `GET /{uid}/{agent_id}/tools` + `POST …/tools/enabled` · `PUT …/tools/enabled` · `…/tools/approval` · `PUT …/tools/approvals` (writes CSRF; the two `PUT`s are all-or-nothing batches — `PUT …/tools/enabled` takes `{toolKeys: [1–500 keys, ≤256 chars, duplicates collapsed], enabled}` for the Tools tab's per-server switch, fetches the manifest once, refuses an unknown key 404 / a builtin 400 before writing anything, and returns `AgentToolsResponse` like the single route); `GET /{uid}/{agent_id}/model` → `AgentModelResponse` `{agentSlug, model, efforts, defaultEffort}` — the agent's model and the reasoning efforts it accepts, for the composer's effort picker, proxied from the agents service's internal `GET /agents/{uid}/{slug}/model` (`engine/agents/tools.fetch_agent_model`; an unknown level or any upstream error → 502/503 via `upstream_error_handler`). No per-route limit: the global per-identity budget applies. Every tool row carries `serverInstalled` (`true`/`false` for an MCP tool, `null` for a builtin); an **undeclared** MCP tool of a server not in the user's Plugins library is left out of the rows, so every write to it is a 404 like an unknown key, while a **declared** one is kept with `serverInstalled: false` (plan 39 Q6).

**Plugins** `/v1/plugins` (plan 39 B3, rewritten by plan 46 Part D — the per-user MCP registry; the flow end to end is [mcp-servers.md](../flows/mcp-servers.md)). `router/agents/mcp_servers.py` → `engine/agents/mcp_servers.py` + `mcp_config_json.py`; every route user-scoped by `validate_userId` (another user's server id is a 404, never a 403), writes CSRF, `server_id` must match `^[a-z0-9][a-z0-9_-]{0,63}$` (≤ 64) else 422 before any lookup; `/test` and `/config` are declared before `/{server_id}` and those words (and `oauth`) can never be server ids. Errors are `{"detail": {"code", "message"}}` with a fixed message. "Window" = the fresh-sign-in window (`engine/account/step_up.require_secrets_window` / `mcp_servers.require_window` → `403 {"code":"step_up_required"}`); the rate limits are per user except the two public OAuth routes (per client IP):

| Method | Path | What | Window | Limit (env prefix) |
| --- | --- | --- | --- | --- |
| `GET` | `/{uid}/mcp-servers` | `McpServersResponse{servers: [McpServerOut], catalogue: [McpCatalogueEntryOut], secrets_window}` — the user's servers joined with `mcp_catalogue_entries`; every server's tools from its stored snapshot (the agents service is not asked); a secret's `hint` / dates / `uses_today` only inside the window | — | 60/min (`MCP_READ_`) |
| `POST` | `/{uid}/mcp-servers` | 201 `McpServerOut`. `McpAddBody`: a `catalogue_id`, or the Claude API connector's fields `name` (1–80), `url`, optional `authorization_token` (SecretStr), an optional `custom_header {name, value}` and `web_search` (StrictBool, default false; a catalogue add may not set it → 422). URL rules (`mcp_url_guard.check_url`), then a test through the proxy (`mcp_probe`), then the tool snapshot; arrives enabled, untrusted, every tool off. `oauth_required` with no key → saved as `auth_type=oauth` ("Connect needed"). At most `MCP_MAX_SERVERS_PER_USER` (20) → 422 `too_many_servers`; duplicate name → 409 `name_taken` | when it carries a key | 20/hour (`MCP_ADD_`) |
| `POST` | `/{uid}/mcp-servers/test` | Test an unsaved form (`McpAddBody`) → `McpTestResult{ok, error_code?, transport?, tools}`; stores nothing. Codes: `unreachable`, `address_not_allowed`, `sign_in_failed`, `oauth_required`, `not_mcp`, `too_many_tools`, `bad_tool_names`, `timeout` | — | 10/min + 60/hour (`MCP_TEST_`, `MCP_TEST_HOURLY_`) |
| `GET` | `/{uid}/mcp-servers/config` | `McpConfigView{json, variables}` — the servers as the universal `mcp.json` (`{"mcpServers": {name: {type, url, headers}}}`, keys as `${VARIABLE}`, every server the user added); a variable's hint and last use only inside the window | — | 60/min (`MCP_READ_`) |
| `POST` | `/{uid}/mcp-servers/config/preview` | `{json}` → `McpConfigPreview{changes: [{server, action: add\|change\|remove, notes}], errors: [{line, message}], needs_variables, needs_step_up}`; stores nothing, never echoes a key | — | 30/min (`MCP_PREVIEW_`) |
| `PUT` | `/{uid}/mcp-servers/config` | `{json, variables}` (≤ 64 SecretStr values) → apply in one transaction (an error applies nothing: 422 `invalid_config` with the per-line errors); new servers and moved URLs are tested first, in parallel; returns the re-rendered `McpConfigView`; logs `mcp_config_applied` | when it adds, replaces or removes a key | 20/hour (`MCP_APPLY_`) |
| `PATCH` | `/{uid}/mcp-servers/{server_id}` | `McpPatchBody`: `name`, `url` (remote only; a new URL is tested again and, for OAuth, revokes the tokens → "Connect needed"), `authorization_token` / `custom_header` (set, or `null` to clear), `enabled`, `trusted`, `web_search` (StrictBool; remote only, a catalogue server → 422 `invalid_request`), `accept_tool_change: true`. Returns `McpServerOut` | when it changes a key | 60/hour (`MCP_UPDATE_`) |
| `PUT` | `/{uid}/mcp-servers/{server_id}` | Plan 39's shortcut: add a key-free catalogue entry (idempotent); now returns the new `McpServersResponse` shape | — | 20/hour (`MCP_ADD_`) |
| `DELETE` | `/{uid}/mcp-servers/{server_id}` | 204, idempotent (already gone → 204). Revokes OAuth tokens (RFC 7009, best effort), deletes the server's secrets (`mcp_server:<id>:…`) and its `<id>/…` tool prefs, then the row | when it holds a secret | 20/hour (`MCP_REMOVE_`) |
| `POST` | `/{uid}/mcp-servers/{server_id}/test` | Test a saved server with its saved keys; the outcome is recorded on the row (health, snapshot, the rug-pull rule) | — | 10/min + 60/hour |
| `POST` | `/{uid}/mcp-servers/{server_id}/oauth/start?popup=0\|1` | → `McpOAuthStartOut{authorize_url}`: discovery (RFC 9728 → RFC 8414 / OpenID) through the proxy, client registration (pre-registered → CIMD → DCR, else 422 `oauth_unsupported`), PKCE S256, `resource`, a single-use `state` in Redis | always | 10/min (`MCP_OAUTH_START_`) |
| `GET` | `/oauth/callback` | Public (no CSRF — the `state`, bound to user, server and session, is the check; PKCE + `iss`). Exchanges the code, stores the tokens by issuer, lists the tools, 303 to `/mcp-oauth-done.html?…` (popup) or `/plugins?tab=mcp&oauth=done\|failed`. `Cache-Control: no-store`; not in the schema | — | 20/min per IP (`MCP_OAUTH_CALLBACK_`) |
| `GET` | `/oauth/client-metadata.json` | Our public Client ID Metadata Document (under CIMD its URL is our client id); no session; `Cache-Control: public, max-age=3600` | — | 60/min per IP (`MCP_CLIENT_METADATA_`) |

Switching a server on or off, Trusted, web search and accepting a tool change never need the window. `McpServerOut` and `McpCatalogueEntryOut` both carry `web_search` (a catalogue server's from its entry). Logs: `mcp_user_server_added` / `_updated` / `_removed` / `_enabled` / `_disabled` / `_trusted` / `_web_search`, `mcp_user_server_test`, `mcp_config_applied`, `mcp_oauth_*` (ids hashed, never a URL or a value).

**Internal credentials** (`router/internal/credentials.py` → `engine/inference/credentials.py`, plan 46 §4.6, `require_internal_caller` + mTLS, denied at the nginx edge): `POST /v1/internal/credentials` `CredentialsRequest{user_id, task_id? | workflow_run_id?}` → `{"mcp_access": {servers: [...]}}` (`null` when MCP is off here) for a **live** background task (its `conversation_tasks` mirror row not settled — an unknown task id is re-read for up to `MCP_CREDENTIALS_TASK_WAIT_SECONDS`, 3 s, because the mirror lags the task's first request) or workflow run (`queued` / `running` / `waiting`) **owned by that user**; anything else is the same 404. Built by hand (`JSONResponse`, not a response model, which would mask the header values), `Cache-Control: no-store`, never logged (`mcp_credentials_issued` / `mcp_credentials_refused` carry hashed ids only).

**Custom agents** `/v1/agents` (the agent builder — proxies the agents service's `/users/{uid}/custom-agents/*`, addressed here by the catalog `agent_id`, ownership checked against `agents.owner_user_id`): `GET /{uid}/custom`, `POST /{uid}/custom` (CSRF), `GET|PUT|DELETE /{uid}/custom/{agent_id}` (writes CSRF), `GET …/export`, `POST /{uid}/custom/validate` · `…/render` · `…/import` (an optional `replacing=<agent_id>` form field checks the YAML as an update of that owned agent — "Replace from YAML…": its slug goes upstream, 404 if not the caller's); **version history** `GET /{uid}/custom/{agent_id}/versions`, `GET …/versions/{versionNo}` (adds `spec`, `files`), `POST …/versions/{versionNo}/restore` (CSRF; refreshes the catalog row, as an update does; adds no version — the restored one becomes `current`); **Try it** (plan 40, §10) `POST /{uid}/custom/try` (CSRF, `agent_trial_rate_limit`) and `DELETE /{uid}/custom/try/{conversation_id}` (CSRF, 204). Versions are camelCase on the wire: `versionNo`, `kind`, `changes`, `restoredFrom` (legacy `restored` rows only), `basedOn`, `current`, `createdAt`. See [agent-version-history](../flows/agent-version-history.md).

**Workflows** `/v1/workflows` (plan 38; definitions proxied to the agents service as the session's user, runs the bridge's own): `GET /catalog` + `POST /validate` (CSRF; builder bucket), `GET|POST /{uid}` (list / create, CSRF), `GET|PUT|DELETE /{uid}/{workflow_id}` (writes CSRF; delete removes upstream first, then the run history), `POST /{uid}/{workflow_id}/runs` (CSRF, run bucket → 202 `{runId}`; 409 live run, 429 active cap), `GET /{uid}/{workflow_id}/runs?cursor=` (keyset page, `nextCursor`), `POST /{uid}/{workflow_id}/schedule/pause` and `/schedule/resume` (CSRF, mutate bucket → `WorkflowScheduleOut`; 404 without a schedule). Every `WorkflowOut` (list, get, create, update) carries `schedule: {status, kind, spec, timezone, nextRunAt, lastRunAt, lastRunStatus} | null` from one batched query; the list and get also carry `lastRun: {id, status, startedAt, finishedAt, trigger} | null` — the newest run of any trigger, raw status — from one more batched query (`attach_last_runs`, a `row_number()` window over the listed ids, served by `ix_workflow_runs_user_workflow_created`), so a list is two queries whatever its length; create/update re-sync the `workflow_schedules` row from the saved start node after the upstream call (a failed sync is logged, never a failed save), delete drops it. **Workflow runs** `/v1/workflow-runs`: `GET /{uid}/{run_id}?after_seq=` (run + inputs + ≤ 5000 events, `hasMoreEvents`), `GET /{uid}/{run_id}/events/stream?after_seq=` (SSE: status, DB replay, live Redis tail; `Last-Event-ID` honoured), `POST …/resume` (CSRF, run bucket; `{decision, comment?}`, 409 not waiting), `POST …/cancel` (CSRF). Upstream 400/404/409/413/422/429 are forwarded with their `detail`; anything else → 502/503. Ids are restricted to `^[A-Za-z0-9_-]{1,128}$`. See [workflows](../flows/workflows.md).

**Preferences** `/v1/preferences`: `GET /{uid}`, `PUT /{uid}` (CSRF).

**Usage** `/v1/usage`: `GET /{uid}/summary` (read-only rollup for Settings → Usage — all-time totals + today/7d/30d windows via one FILTER-clause aggregate, capped per-agent ranking by denormalized `agent_name`, sparse 30-day daily series; `engine/account/usage.py`).

**Speech** `/v1/speech`: `POST /dictation/{uid}` (multipart), `POST /read-aloud/{uid}/{cid}/{mid}`, `POST /read-aloud-preview/{uid}`.

**Voice** `/v1/voice`: `POST /realtime/{uid}/session`, `…/conversation-event`, `…/end` (all CSRF).

**Shared** `/v1/shared-conversations/{token}` (**public**). **Search** `/v1/search/{uid}` (`?q&limit`). **Skills** `/v1/skills` (+ `/catalogue` search and read-only `/catalogue/{source_id}/{skill_id}` preview, read-only `/platform[/{name}]` platform skills + user pool + per-(user,agent) enablement — proxies to agents, Redis-cached). **Memories** `/v1/memories/users/{uid}/agents/{aid}[/{name}]` (read + delete; agent owns writes). **Scheduled tasks** `/v1/scheduled-tasks/{uid}` (list/create/patch/delete). **Internal** (`require_internal_caller`): `POST /v1/internal/memory/search` (pgvector search backing the agent's `search_past_conversations` tool); `GET /v1/internal/conversations/{cid}/input-files[/{attachment_id}]?user_id=&message_id=` (the agent's `/conversation/input/`: only the uploads on `message_id`'s branch). **Canvas documents** `/v1/conversations/{uid}/{cid}/documents…` take `messageId` (a message of the branch on screen); `engine/conversations/file_branches.py` (`document_branch`) resolves it to the branch's checkpoint thread, which every call to the agents service's file routes carries as `branch_thread_id` (a run's own captures use `run_file_branch`).

Schemas live in the `schema/` package — one module per concept, all re-exported from `__init__.py`; wire shape: camelCase response aliases + snake_case `validation_alias` for ORM ingestion, UTC ISO-8601 `Z` timestamps. Key models: `AuthRequest`/`AuthResponse`/`UserProfile`, `ConversationSummary`/`ConversationDetail`/`MessageOut`/`AttachmentOut`, `MessageIn`/`AttachmentIn` (base64 `validate=True` + size caps), `ConversationIn`/`ConversationShareIn`/`ConversationPdfExportIn`, `UserPreferences` (the `ToolsPreferences`/`ToolPreference` schemas were deleted in the tool-enablement retirement), `ScheduledTaskCreate`/`Update`/`Out`, `MemorySearchRequest`/`MemoryMessageMatch`, and the inference DTOs below.

---

## 10. Inference — architecture & lifecycle

**The run *is* the assistant `messages` row.** There is no `inference_runs` table. A message becomes a run when its `streaming_status` is non-NULL; its `id` is simultaneously the `run_id`, the `assistantMessageId`, and the AG-UI `message_id` root, **and** the Redis stream key. The run executes as a **detached asyncio task** owned by a process-global `InferenceRunManager`. The HTTP `start` returns immediately; the browser watches over Server-Sent Events.

**Two thread ids:** `checkpoint_thread_id` is **branch-scoped** (the LangGraph durable-saver thread, shared across a branch's runs); `run_id` is **per-run** (AG-UI bindings + Redis key). Keep them distinct.

### The 5 start modes — `POST /v1/inference/runs/{user_id}/start` → `start_inference_flow` (`engine/inference/start.py`)

Body `InferenceStartPayload{mode, agentId?, isPrivate, title?, sharedConversationToken?, conversationId?, parentMessageId?, targetMessageId?, messagePath?, message?, keepAttachmentIds?, effort?}` (the `enabledTools` field was removed — the agent resolves its own tools). Deps: `validate_userId` + `require_csrf_protection` + rate limit. Dispatch by `mode`:

- **`new`** — needs `agentId`+`message`; resolves a title (via agents), `init_conv` creates the conversation + first user message; parent = that message.
- **`send`** — needs `conversationId`/`parentMessageId`/`agentId`/`message`; validates parent + `messagePath` lineage; `init_message` appends a user message under the parent.
- **`edit`** — needs `targetMessageId` (a **user** msg); runs on `agentId` (the header picker's; resolved strictly, 400 if unknown) or, without one, reuses the agent that originally answered; its kept command is checked against that agent (422); creates a **sibling** user message under `target.parent_message_id` (append-only).
- **`retry`** — needs `targetMessageId` (an **AI** msg); parent = `target.parent_message_id`; runs on `agentId` (strict) or, without one, reuses `target.agent_id`. On another agent than `target.agent_id` it re-checks the prompt's stored command (422) and stores the payload's `effort` (retry only) on the new answer row, which `effort_context` prefers over the prompt's; on the same agent it copies `target.effort`. **Only mode that passes the client `messagePath` through** (others force `None`).
- **`shared_continue`** — needs `sharedConversationToken`; clones the shared conversation into the user's account; parent = the copied leaf. After the commit, before the launch, the snapshot's frozen citation sources (`snapshot_sources`, revalidated) are posted to the agents service's `POST /users/{uid}/conversations/{new cid}/sources` (`insert_conversation_sources`, best-effort, logged on failure), so the copied answers' citations resolve in the new conversation (plan 42).

Then `create_inference_run_record` (`engine/inference/runs/records.py`): reaps stale queued runs (>2 min, no live task); enforces **per-user active cap** (`INFERENCE_MAX_ACTIVE_RUNS_PER_USER`=5 → 429) and **per-conversation** single-active guard (→ 409 via the partial unique index); allocates the branch thread (`send` on a committed branch reuses the ancestor's `checkpoint_thread_id`; new/edit/retry/shared_continue → fresh UUID); inserts the AI placeholder `messages` row (`sender="ai"`, `content=""`, `streaming_status="queued"`, `streaming_started_at`, `checkpoint_thread_id`); sets `conversation.active_assistant_message_id`. Then `inference_run_manager.launch(run.id)` fires the detached task; the endpoint returns `InferenceStartResponse{detail, summary, run, message}` (201).

### "Try it" — `POST /v1/agents/{user_id}/custom/try` → `start_agent_trial` (`engine/agents/trials.py`, plan 40)

The agent builder chats with a draft **as it is now**, uncommitted, through this same pipeline. Body `AgentTrialStart{agentId?, conversationId?, message, draft: {spec, files}, approvals: {toolKey: bool|null}}`; answers the same `InferenceStartResponse` (201), so the builder observes the run over the same SSE stream / resume / cancel routes.

- **Checks, cheapest first:** `agentId` must be the caller's own active agent and `conversationId` the caller's **trial** (404 otherwise, before anything goes upstream); then the agents service validates the draft (`/custom-agents/validate`) → **422 `{message, errors, issues}`**, the shape Commit shows. A trial of a saved agent cannot change its slug (422 on `slug`).
- **Conversation:** `new` (no `conversationId`) creates `is_private=True, is_trial=True`, no title; `send` appends to the trial's one branch (parent = its newest message — no edit/retry/fork/branch/share). An existing agent → `agent_id` is its row (real memory, real tool rows). A new draft → `agent_id` NULL and a `TrialAgent` stand-in (`engine/agents/trial_drafts.py`: slug/name/icon from the spec, `owner_user_id` = caller, `id=None`, type `deep agent`).
- **Run:** the shared tail `create_run_and_respond` (`engine/inference/start.py`; per-user active cap 429, one active run per conversation 409). Before it commits, the draft + approvals are stashed in Redis **`trial:draft:{run_id}`** (TTL `AGENT_TRIAL_DRAFT_TTL_SECONDS`; a Redis failure → 503 and nothing is created). The route then `launch`es as the chat start does.
- **`_run` for a trial:** reads (then drops) the stash — missing → the run fails "draft expired"; sends **`definition: {spec, files}`** top-level on `/stream` **and every `/resume` leg**; `agent_owner_id` = the user; `use_memory=false` for a new draft (the user's setting for a saved agent); `tool_config` = the saved rows (none for a new draft) with the draft's approvals overlaid (`null` drops a choice) — for this run only, nothing written.
- **Hidden:** every conversation route (`validate_convId`/`_full` filter `is_trial`), lists, search/suggestions/embeddings (via `is_private`), `GET /v1/inference/runs/{uid}` (both the active hydration and the full list), the data export, the Usage conversation list/count/private aggregate, scheduled-task targets. Tokens still go into `usage_daily*` (a new draft under `name:<draft name>`). An agentless conversation serialises through a stand-in agent (`id=""`, the draft's name) in `ConversationSummary`/`Detail`.
- **Reset** `DELETE …/custom/try/{conversation_id}` → cancel its live run, then `delete_conversation` (`engine/conversations/runtime_reaps.py` — the one delete the conversation route uses too: reap outbox + delete + drain). Trials nobody Reset are swept after a day (§3).

### The run task — `InferenceRunManager._run` (`engine/inference/runs/manager.py`)

Process-global manager with per-run dicts (`_tasks`, `_cancel_events`, `_runtimes`, `_run_metas`, `_resume_events`, `_resume_payloads`); `launch` is idempotent and registers a done-callback that pops all per-run state.

1. **Mark running**; load conversation (eager messages+attachments+blobs).
2. Build `run_meta` once (static wire fields → no per-chunk DB hit).
3. Resolve the **per-message agent** (`run.agent_id or conversation.agent_id` — a conversation may mix agents); `thread_id = run.checkpoint_thread_id or run.id`.
4. **Payload-mode decision** (re-derived from the tree via `nearest_committed_ai` — nearest AI ancestor carrying *both* `checkpoint_thread_id` and `checkpoint_id`):
   - **`delta_resume`** — committed ancestor on the *same* thread → send only the new user turn (the run's user message and any user messages stacked right above it, `history.stacked_user_turn`).
   - **`delta_fork`** — committed ancestor on a *different* thread (edit/retry) → send new message + `fork_from={thread_id, checkpoint_id}`.
   - **`full_seed`** — no committed checkpoint → send the full reconstructed branch history (`prepare_inference_history`, strips a trailing empty AI placeholder), cold-seed a thread.
5. Serialize history (`serialise_message_with_images_for_agent`): images inlined as base64 `data:` URLs; non-image attachments as text bullets (deep agents get `/conversation/input/<name>` references). Seed deep-agent input files (PUT to the agent's input dir).
6. Build the **config block** sent to both `/stream` and `/resume`:

   ```json
   {"run_config": {"configurable": {"thread_id": "<branch thread>"}},
    "context": {"user_id","conversation_id","run_id","search_past_convs","use_memory","interactive","personalization?","command?","effort?","canvas_edit?"},
    "fork_from": {"thread_id","checkpoint_id"}   // /stream only, delta_fork}
   ```

   `interactive` is `run.scheduled_task_id is None` (`run_is_interactive`): a scheduled task's run has nobody to answer, so its agent never gets `ask_user`. `command` (plan 35, `engine/agents/commands.command_context`) and `effort` (`engine/inference/effort.effort_context`) come from the run's **user message** (`effort` from the run's own answer row first, set only by a retry handed to another agent): `effort` is the reasoning level the user picked in the composer (`minimal`/`low`/`medium`/`high`/`xhigh`, stored in `messages.effort`) and the key is **absent** when the message has none, so such a run's config is unchanged. `canvas_edit` (plan 44 4.3, `engine/documents/canvas_edit.canvas_edit_context`) is the stored `messages.canvas_edit` in snake_case — `{path, version, selection, heading_path, instruction, preset}`, plus `comment_id` only for a comment-started edit (v2) — and likewise absent unless the message carries one (an unreadable stored value is dropped, fail-closed). Retry reuses the same user message and the resume legs share this block, so both keep it. No `tools` key is sent — the agent resolves its own tool set from `agent.yaml` plus `context.tool_config` `{enabled, disabled, approvals}`, the per-(user, agent) choices from `user_agent_tool_prefs` (`engine/agents/tool_prefs.read_config`). `enabled` is filtered first by `engine/agents/mcp_servers.filter_tool_config`: a key whose server is not in the user's `user_mcp_servers` never reaches the agent (plan 39 B3); declared tools come from the spec, not `enabled`, so an agent-declared server still loads (Q6).
   The run's `tool_config` is plan 39-filtered (`filter_tool_config`) and then `default_ask_first` (`engine/agents/mcp_access.py`, plan 46) writes `approvals[key] = true` for every tool of a user-added server the user has not chosen for.
7. **Leg loop:** race `_do_stream` against the cancel event. On completion with no pending interrupts → `_finish_run` completed. On pending interrupts → pause and race resume vs cancel (§12).

**The MCP access bundle (plan 46).** Every leg — `_do_stream` and `_do_resume` — adds the top-level `mcp_access` field to its request body through `_mcp_access_field(run_id, run_meta)` → `engine/agents/mcp_access.build_bundle(db, run owner)`, built again for each leg so an OAuth token is fresh after a long pause (a token with less than `MCP_OAUTH_REFRESH_LEEWAY_SECONDS` left is refreshed first). It holds live credentials, so it lives only in that one request body: never in `request_payload`, the run config (`context` / `configurable` are checkpointed), Redis, the event log, a trial draft, a task row or a log. There is no built-in server: a server the user added joins only if `mcp_registry.runnable` (enabled, health `ok` / `unreachable`, an approved `tools_hash`, no pending tool change) and its credentials open — a secret that cannot be opened drops **that server** (`mcp_server_skipped`), never the run. Each catalogue / remote entry is `{id, kind, url, transport, prefix, headers, trusted, tools_hash, web_search}`; `web_search` is the catalogue entry's flag for a catalogue server and the row's (the user's "Searches the web") for a remote one (`mcp_access.web_search_of`), and the agents read only those servers' tool results for citable sources. MCP off here → no field (the run opens no MCP server); the registry unreadable → no field (`mcp_access_unavailable`). See [mcp-servers](../flows/mcp-servers.md).

`_do_stream` (`engine/inference/runs/manager.py`) opens `httpx.AsyncClient(verify=get_httpx_verify(), timeout=inference_timeout)`, POSTs to `{AGENTS_SERVICE_URL}/agents/{slug}/stream` with `internal_service_headers(...)` + `Accept: text/event-stream`, and iterates `response.aiter_bytes()`. `parse_sse_bytes` (`utils/sse.py`) accumulates and splits on `\n\n`, keeps `data:` JSON dicts with a `type`. Each event → `runtime.apply_event(event)`; a `RUN_ERROR` marks failed + terminal snapshot + returns `"failed"`; otherwise the seq-stamped applied event is batched and `_publish_delta`'d.

### `InferenceRunRuntime.apply_event` — the accumulator

Assigns a monotonic `seq`, then:

- **`TOOL_CALL_RESULT`** — content truncated to `INFERENCE_TOOL_RESULT_MAX_CHARS` (16000, flags `truncated:true`), also unwrapped inside `SUBAGENT_EVENT`.
- **`CUSTOM`** — `SUBAGENT_EVENT` unwraps its inner event (only streams from before the plan 41 cut-over carried it: every sub-agent is now a background task with its own run and event log, so a new run never sends it — the handling stays for those older runs); nested `HITL_INTERRUPT` → `register_interrupt`, nested `TOKEN_USAGE` → `_accumulate_usage(main_agent=False)`, nested `TOOL_USAGE` → `_accumulate_tool_usage(main_agent=False)`; top-level `HITL_INTERRUPT`/`TOKEN_USAGE`/`TOOL_USAGE` likewise (`main_agent=True`; a `purpose: compaction` usage is grouped as `("compaction", "Compaction", model)`, plan 34) — every call adds to the token, cached, reasoning and latency sums, but only a main-agent call replaces the context snapshot (`context_tokens`/`context_window`/`compaction_percent`/`model_name`). Every call is also grouped by (scope, agent, model) — a sub-agent named by the `task_id → subagent_type` map built from top-level `TASK_SUBAGENT`, a call first seen bare then wrapped moved to its sub-agent — and `_finish_run` books those groups as `message_usage` rows, the conversation's `usage_*` totals and the user's daily rollups (see [usage-analytics](../flows/usage-analytics.md)). Plan 41: each call is also priced (`_call_metrics` → `utils/pricing.call_cost_micros`; unknown model → `unpriced_calls`), counted as truncated when `truncated` is true, and — when it reported `ttft_ms` — adds to `ttft_ms`/`ttft_calls`/`gen_ms`/`gen_output_tokens`; `TOOL_USAGE` is deduped by `tool_call_id` into `(scope, agent, tool)` groups booked as `tool_usage` rows and `tool_usage_daily`; **`CHECKPOINT_COMMITTED`** captures `produced_checkpoint_id` and **returns `None`** — deliberately not streamed and not persisted to `raw_events` (it carries internal thread/checkpoint UUIDs that must not leak into share snapshots/clones).
- **THINKING_*** — tracks thinking duration + collects thought previews.
- **TEXT_MESSAGE_CHUNK/CONTENT** — concatenated into `content`; first content chunk closes the thinking timer and, if it is non-empty, settles the answer's `first_token_ms` (from the runtime's creation; left `None` if a HITL interrupt registered first).
- Every non-suppressed event → `_append_raw` (with **coalescing**: consecutive text deltas by `(messageId, namespace)` and `TOOL_CALL_ARGS` by `toolCallId` merge into one entry — even one level down inside `SUBAGENT_EVENT` by `task_id`; and consecutive `THINKING_TEXT_MESSAGE_CONTENT` pieces by namespace — one streamed thought, since every emitter brackets each thought with `THINKING_TEXT_MESSAGE_START`/`_END`; `thoughts` (→ `reasoning_steps`) likewise grows one entry per thought). Every other CUSTOM event — e.g. plan 42's `SOURCES` (`{tool_call_id, sources}`) — has no coalesce key and is stored as-is, one entry per event, top-level or wrapped.
- **Interrupts tracked as an identity set** (`pending_interrupt_ids`, keyed by `interrupt.id`) — a sub-agent interrupt is delivered twice (top-level + wrapped), and each `/resume` resolves exactly one id, so a bare counter would drift and the run would hang forever.
- **Token usage** summed across all AI messages + resume legs, deduped by `message_id`.

---

## 11. Inference — event transport (Redis Streams + SSE)

Both hops are SSE: agents → bridge (the upstream AG-UI stream) and bridge → browser (the run's frames from Redis). The full path:

```text
agents /stream (SSE) → bridge _do_stream: parse_sse_bytes → runtime.apply_event (accumulate/coalesce/truncate)
   → _publish_delta → RedisEventLog.append (XADD)  [inference:run:{run_id}:events]
   ◀ SSE subscriber: stream_run_events → RedisEventLog.read_since (XREAD BLOCK)
   → stream_run_sse writes event: snapshot | event | terminal → browser
```

The detached task produces into Redis whether or not any browser is attached — that's what makes reconnect/resume/replay work.

**`core/cache/client.py`** — one `create_redis_client()` shared by every raw-Redis consumer (event log, sid denylist, OIDC state, the skills CacheBackend). `decode_responses=True`. TLS is conditional on `rediss://` (verify the server cert against `INTERNAL_CA_CERT_PATH`, `ssl_cert_reqs="required"`, hostname check on — Redis is password-over-verified-TLS, **not** mTLS). Password from `REDIS_PASSWORD[_FILE]` (empty → no AUTH, local dev).

**`core/cache/integration.py`** — fastapi-redis-sdk installation. The SDK's settings singleton is env-driven, so the installer *primes* the env from `core.settings` (credentialed `REDIS_URL` — the SDK's URL mode ignores its separate password field — plus `mx:sdk` key prefix, CA path for `rediss://`, header/fail-open flags), warms `get_settings()` once, then restores the password-less URL so nothing credentialed lingers in the process env or reaches subprocesses (alembic). **`core/cache/policies.py`** — cache key families + eviction groups + the shared imperative `CacheBackend` (used by `utils/skills_cache.py`; per-(user, agent) entries join group `skills:agents:{user_id}`, so pool-deletion cascade is one `delete_group`).

**`engine/inference/event_log.py` — `RedisEventLog`:**

- Stream key `inference:run:{run_id}:events`.
- `append(run_id, event)` → `XADD key {"payload": json} MAXLEN ~ 20000` (approximate trim); returns the entry_id (the `seq` cursor).
- Two frame shapes: **`events` delta** `{"type":"events","run":{...,"pendingInterrupts":N},"events":[<seq-stamped>...]}` (O(chunk), never cumulative), and **terminal snapshot** `{"type":"terminal","run":<InferenceRunOut>,"message":<MessageOut>,"summary":<ConversationSummary>}`.
- `read_since(since, ...)` → `XREAD BLOCK 30000` from `since` (or `"0"` for full backlog); returns when a terminal-status frame is seen, `cancel_event` set, or `on_idle()` true (escape hatch for a terminal-in-DB run whose terminal frame never reached this consumer).
- `mark_terminal(run_id)` → `EXPIRE key 3600` (replay window after the run ends; after expiry the durable record is the `messages` row).

**SSE endpoint** `GET /v1/inference/runs/{user_id}/{run_id}/events` (`router/inference/runs.py` `stream_inference_run_events`) — the only browser transport (it replaced the WebSocket route, SSE plan phase 3): `validate_userId` (session cookie, `401`) + `stream_connect_rate_limit` (`429`) → `get_active_run_for_user` (owner-scoped, `404`) → cursor from `?since=` or `Last-Event-ID`, validated as a Redis entry id (`400`) → `db.close()` → `StreamingResponse(stream_run_sse(run_id, since))` with `SSE_RESPONSE_HEADERS` (`Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`). `stream_run_sse` frames the same `stream_run_events` output as `event: snapshot` (no id), `id: <seq>` + `event: event`, then a **DB-authoritative** `event: terminal` with `build_terminal_payload` (flips the run to its real status even if the terminal stream entry was lost), wrapped in `utils/sse.with_heartbeat` (`: ping` every `INFERENCE_SSE_HEARTBEAT_SECONDS`, awaiting the same pending read — no buffer, so a slow client reads behind and never drops frames).

**`stream_run_events`** — three cases: terminal-in-DB → one DB `snapshot`, return; fresh subscribe (`since` None) on an in-process live run → capture `last_entry_id` first, yield a **synthesized live snapshot** (`build_live_snapshot` from the in-process runtime — full coalesced `raw_events`, so MAXLEN trimming never strands a late subscriber), then tail from the captured cursor (client dedupes by `seq`); reconnect (`since` given) or no in-process runtime → plain Redis replay from cursor with `_run_went_terminal` as the `on_idle` escape.

**nginx** (`agentic_ui/nginx.conf.template`) — a dedicated `location ^~ /api/v1/inference/runs/` block clears `Connection` (`proxy_set_header Connection ""`, keep-alive to the upstream), injects the proxy secret + request id, disables buffering and gzip, passes the bridge's `X-Accel-Buffering: no` on to Nginx Proxy Manager (`proxy_pass_header`; nginx hides `X-Accel-*` by default), and sets `proxy_read_timeout/send_timeout 3600s` so live tails aren't dropped. A regex location `^/api/v1/(conversations|tasks)/[^/]+/[^/]+/events$` does the same for the background-task streams (the conversation channel and a task's drill-down, `router/inference/tasks.py` `conversation_events` / `task_events`), which the client follows through `reconnecting-stream.ts`. The shared pieces: `utils/validators.validate_stream_cursor` (`?since=` / `Last-Event-ID`, `400` unless a Redis entry id) and `utils/sse.frames_to_sse` (one event per JSON frame — `event:` its `type`, `id:` its `seq` — plus the heartbeat). Being plain HTTP, all three streams are covered by CORS: a foreign origin is never allowed to read the response, so no separate Origin check is needed. **Browser client** (`agentic_ui/src/shared/lib/api/inference-stream.ts` `connectInferenceStream`) reads the stream with `fetch` + `readSseStream` through `requestRaw` (a 401 first gets the silent session refresh), persists `lastSeenInferenceSeq`, resumes with it on reconnect (backoff `[250…30000]`ms, held at 30 s; an offline tab waits for `online`), and treats `400`/`401`/`403`/`404` as final.

**Steering** (`engine/inference/steering.py`, SSE plan phase 5). A plain-text message queued behind run `R` for the agent that runs (`steerable()`) also sets the Redis key `run:{R}:steer` (`SteerDoorbell`, TTL `INFERENCE_STEER_DOORBELL_TTL_SECONDS`), after the queue's commit. The agents service claims it with `POST /v1/internal/conversations/{conversation_id}/interjection/claim` `{user_id, run_id}` (`router/internal/conversations.py`, `require_internal_caller`): `claim_interjection()` locks the conversation row, checks the owner (`404`), and hands over the **leading** messages of `queued_messages` that wait behind this run, are plain text and are for this agent, while the run is active (`200 {"messages": [{content, queued_at}, ...]}`, schema `InterjectionsOut`); the first message that does not qualify ends the claim, so the rest keep their order. It writes one `kind = 'interjection'` row per claimed message, takes them off the queue, clears the doorbell and publishes the `queue` frame with what is left. With nothing to hand over it answers `204` and clears the doorbell while it still holds the lock, so a message queued meanwhile rings it again. The run-end send (`composer_queue._claim_all`) and a cancel clear the doorbell too.

**Stream instrumentation** (`core/logging/stream_metrics.py`) — `StreamMetrics` tracks chunk_count, bytes_forwarded, first-byte latency, total duration, and (with a separator) event_count, for both the upstream inference SSE and blob downloads.

---

## 12. Inference — cancel, HITL resume, persistence, reaping

**Cancel** (`POST …/cancel` → `request_run_cancel`): 404 if not the user's active run; set `streaming_status="cancelling"` + `streaming_cancel_requested_at`; `inference_run_manager.request_cancel` sets the per-run cancel event (checked at each `_do_stream` await). If no live task (other replica / restart), flip straight to `cancelled` (preserving content). Publish a status-only frame. `_finish_run` normalizes a `completed` verdict to `cancelled` when a cancel was requested mid-flight.

**HITL resume** (`POST …/resume` → `request_run_resume`): body `InferenceRunResumeIn{decision: approve|reject, reason?, value?, interruptId?, decisions?}` (`decisions` = per-action list for a **batched** interrupt — approve some / reject others). `request_resume` returns True **only if a live `_run` task is waiting** on the resume event; else 409 ("not paused"). The `_run` loop: when `_do_stream` ends with `pending_interrupts > 0`, it holds the task alive and races the resume event vs cancel. On resume it removes the resolved `interrupt_id` from the set, emits a `BRIDGE_HITL_RESOLVED` `CUSTOM` marker (`hitl_resolved_value`: `{interrupt_id, decision, reason, decisions}` plus `answers` when the resume `value` carries an `ask_user` reply — so a reloaded client doesn't re-show an answered approval or question panel), then starts `_do_resume` — a parallel leg POSTing to `{AGENTS_SERVICE_URL}/agents/{slug}/resume` (same config block + `thread_id` + decision/decisions). Same SSE parse/fold/publish loop into the same Redis stream. A **409 from the agents service** (no cached checkpoint — process restart between interrupt and resume) → failed terminal with a "start a new message" hint.

**Persistence — `_finish_run`** (idempotent; the single terminal write): onto the same `messages` row it writes `streaming_status` (completed/cancelled/failed) + `streaming_completed_at`, `content`, `reasoning_steps`, `reasoning_time_seconds`, **`raw_events`** (deep-copied coalesced log), `input_tokens`/`output_tokens`, `is_error`/`error_message`, and **`checkpoint_id = runtime.produced_checkpoint_id`** (only if the agent reported a head — advances the branch head so the next `send` resumes / edit-retry forks from it). It also clears `active_assistant_message_id` and updates the conversation preview/`last_message_at`. **Zero DB writes per stream chunk** — only at creation and finalization (plus small cancel/cleanup writes off the happy path).

**Orphan reaping** — `cleanup_orphaned_inference_runs()` (lifespan startup) bulk-flips every active-status message to `failed` and clears all `active_assistant_message_id`, because a process restart killed the in-memory tasks; a reconnecting client gets a `terminal(failed)` frame rather than a hung stream.

**Run state machine:**

```text
create → queued → (launch) running
   running ──cancel──► cancelled
   running ──RUN_ERROR/exception/seed-fail──► failed
   running ──stream ends, no pending interrupts──► completed
   running ──stream ends, pending interrupts──► PAUSED ──resume──► (new _do_resume leg) → running
                                                        └─cancel──► cancelled
terminal → _finish_run writes content+raw_events+checkpoint_id; event_log.mark_terminal (TTL); SSE observers get the terminal frame
```

---

## 13. Conversation & message tree

- **Append-only tree** — `messages.parent_message_id` (self-FK) is the only tree edge. Edits and retries create **sibling** rows under the same parent; content is **never** overwritten. Branch identity flows through `checkpoint_thread_id`; the durable head is `checkpoint_id`.
- **History materialization** — a run's branch is ordered by `streaming_message_path` (the message-id list the agent saw as context), or reconstructed via `prepare_inference_history` for a `full_seed`. A trailing empty AI placeholder is stripped so the agent never sees unfinished assistant output as context.
- **Create** — `POST /v1/conversations/{uid}` validates the agent, resolves a title (multiple candidates via the agents `/titles` endpoint, random pick; falls back to preview/agent-name/"New conversation"), `init_conv` creates the conversation + first message atomically.
- **Fork** — `POST …/fork` uses `build_message_lineage` + `clone_branch_to_conversation` to copy a branch into a new conversation (`forked_parent_id`/`forked_message_id` record lineage), then asks the agents service to copy the agent's files and the citation sources to it, concurrently (`copy_conversation_files` + `copy_conversation_sources`, rows only — best-effort).
- **Delete** — `DELETE /v1/conversations/{uid}/{cid}` writes a `pending_runtime_reaps` row in the delete's transaction (`enqueue_runtime_reap`), commits, then `drain_runtime_reaps()` posts `POST /users/{uid}/conversations/{cid}/reap` to the agents service (checkpoint threads + files, by conversation id), then `DELETE /users/{uid}/conversations/{cid}/sources` (citation sources, plan 42; a 404 from an agents service without the route counts as done). A failed send keeps the row; it is retried after the next delete and at startup.
- **Canvas documents (plan 44, Phase 4.1)** — `router/documents/documents.py` (mounted on `/v1/conversations`) passes the agents service's document routes through to the owner: `GET /{uid}/{cid}/documents?limit=` → `{"documents": [{path, name, version, author, updated_at, size_bytes}]}`; `GET …/documents/latest?path=` and `GET …/documents/versions/{n}?path=` → `{path, name, version, author, base_version, created_at, size_bytes, content}`; `GET …/documents/versions?path=&limit=` → `{path, versions: [{version, author, base_version, created_at, size_bytes}]}`; `POST …/documents/versions` `{path, base_version, content}` (CSRF) → 201 `{path, version, created_at}` or 409 `{"detail": {code: "stale_base", message, current_version, current_content}}`. snake_case, as upstream. Order on each route: `validate_userId` (401/403), the per-user limit (`document_read_rate_limit` 120/60, `document_save_rate_limit` 30/60), `validate_convId` (someone else's conversation or a trial → 404, no upstream call). `engine/documents/documents.py` calls the agents service with the internal headers, mTLS cert and `agents_timeout`, no retry (a retried save that landed would 409 against itself); upstream 404 / 422 stay 404 / 422, the save's 409 is re-validated (`DocumentStaleBaseDetail`) and passed through, a malformed body or any other status is a 502, unreachable a 503. Every body is validated against `schema/documents/documents.py` (unknown fields dropped). At finalize, after the snapshot, `capture_canvas_documents` (`engine/inference/output_capture.py`) posts the presented `.md` paths under `/conversation/output/` to `POST …/documents/capture` with the run id — fail-open (a warning, never a failed finalize). Each generated attachment records its presented path in `source_path`, exposed on `AttachmentOut`. **Phase 4.3:** the capture is also made after a run that presented no document when the conversation already has one (`_has_canvas_documents`: any presented attachment whose `source_path` — or, before `0049`, file name — is a `.md`), because the agents service then records the existing documents the run changed with `edit_file` and marks them seen. **Ask agent** (`MessageIn.canvasEdit`, `schema/documents/canvas_edit.py`): user messages only, never with a `command`; bounds `selection` 1–8000, `headingPath` 0–6 × 1–200, `instruction` 1–2000, `version` ≥ 1, `preset` ∈ `shorter`/`longer`/`formal`/`simpler`/`polish`, `path` a `.md` under `/conversation/output/` with no `.`/`..` segment, no NUL anywhere (422 otherwise). On a `send` / `edit` start, after the owner check and before the commit, `engine/documents/canvas_edit.check_canvas_edit` asks the agents service `GET …/documents/versions?path=&limit=1`: no versions → **404** `That document is not in this conversation.`; a path the agents service canonicalises differently, or `version` above the latest → **422**; upstream down → 503 / 502. **Plan 44 v2:** `commentId` (optional, a canonical lowercase UUID — anything else 422) names the comment **thread** an `@agent` comment started the edit from; the check then reads it (`GET …/documents/comments/{commentId}`, `engine/documents/comments.get_document_comment`) and refuses a missing comment, a reply, a resolved thread or one on another path with **422** `{"detail": {"code": "invalid_canvas_edit", "message": "That comment thread is not open on this document."}}` (upstream down → 503 / 502). `new` and `shared_continue` starts, `POST /v1/messages/…` and conversation create refuse it (422); a busy conversation with `queue_if_busy` refuses it (**409**, never queued). Stored as `messages.canvas_edit`, returned as `MessageOut.canvasEdit` (an unreadable stored value → `null`), copied by forks and the data export, not shares. See [canvas](../flows/canvas.md).
- **Canvas export and Office PDF previews (plan 44, Phase 4.5)** — `POST /{uid}/{cid}/documents/export` (in `router/documents/documents.py`) `{path, version?, format: docx | pdf | md}` (`schema/documents/export.py`, unknown fields refused) → the file with `Content-Disposition: attachment; filename="<ascii or document.<ext>>"; filename*=UTF-8''<title>.<ext>`, `nosniff`, `no-store`. Order: `validate_userId`, CSRF, `document_export_rate_limit` (10/60), `validate_convId` (404, no upstream call). `engine/documents/export.py` posts to the agents service's `…/documents/export` with `conversion_timeout` (`HTTP_CONVERSION_READ_SECONDS` 90), no retry; upstream 404 / 422 stay; 503 / 504 / 502 become `JSONResponse` bodies `{"detail": {"code": "sandbox_unavailable" | "conversion_timeout" | "conversion_failed", "message"}}` (a `JSONResponse` because the exception handler keeps a structured detail for 4xx only); the content type must match the format and the size ≤ `ATTACHMENT_PDF_PREVIEW_MAX_BYTES`, else 502; the upstream `X-Export-Filename` is used only if it is a plain `<title>.<ext>` (letters, digits, ` -_.,()&+`, ≤ 120 chars), else `document.<ext>`. The Office preview (`GET /v1/attachments/{uid}/{attachment_id}/preview.pdf`, see Attachments above) shares the module: a cache hit never calls upstream; a miss sends the bytes to `…/office-preview?extension=`, checks `%PDF-` and the size, and stores `attachment_pdf_previews` (migration `0051`, `ON DELETE CASCADE` from the attachment; a concurrent duplicate insert is dropped). See [canvas](../flows/canvas.md#phase-7--export-45-backend) and [attachments](../flows/attachments.md#office-pdf-previews-plan-44-45).
- **Canvas comments (plan 44, Phase 4.4)** — `router/documents/comments.py` (mounted on `/v1/conversations`, beside the document routes) passes the agents service's comment routes through to the owner, **camelCase** to the browser (`schema/documents/comments.py`: `DocumentCommentOut` takes the upstream snake_case keys as validation aliases): `GET /{uid}/{cid}/documents/comments?path=` → `{"comments": [{id, path, version, parentId, anchor{quote, prefix, suffix} | null, body, author, status, resolvedBy, resolutionNote, createdAt, updatedAt}]}`; `POST …/documents/comments` `{path, version, anchor?, body, parentId?}` → 201 `Comment` (a thread needs `anchor` and no `parentId`, a reply the reverse — 422 before any upstream call, like unknown fields or bounds: body 1–4000, quote 1–2000, prefix / suffix ≤ 200); `PATCH …/documents/comments/{commentId}` `{status?, body?}` (one at least) → 200 `Comment`; `DELETE …/documents/comments/{commentId}` → 204. Order: `validate_userId`, CSRF on the writes, the per-user limit (reads `document_read_rate_limit`, writes `document_comment_rate_limit` 60/60), `validate_convId` (someone else's conversation or a trial → 404, no upstream call). `engine/documents/comments.py` maps the body to snake_case (`parent_id`), calls with the internal headers, mTLS and `agents_timeout`, no retry (a retried add would add twice); upstream 404 stays a 404, a 422 passes its `{code: invalid_comment | thread_limit | reply_limit, message}` detail through (`DocumentCommentRefusal`) or becomes a generic one, a malformed body or any other status is a 502, unreachable a 503. The account purge's `_AGENT_COUNT_KEYS` include `conversation_file_comments`.
- **Canvas suggestions (plan 44, Phase 4.6 — Suggesting mode)** — `router/documents/suggestions.py` (mounted on `/v1/conversations`, beside the document routes) passes the agents service's one pending suggestion set per document through to the owner, **camelCase** to the browser (`schema/documents/suggestions.py`: `DocumentSuggestionOut` takes the upstream snake_case keys as validation aliases): `GET /{uid}/{cid}/documents/suggestion?path=` → `{path, baseVersion, content, updatedAt}` or 404 `{"detail": {code: "no_suggestion", message}}` (passed through; any other upstream 404 is a generic `Document not found.`); `PUT …/documents/suggestion` `{path, baseVersion ≥ 1, content ≤ 1 MiB}` (CSRF) → 200 the saved set, or **204** when the proposed text equals the base (the set was cleared); `DELETE …/documents/suggestion?path=` (CSRF) → 204, idempotent. Unknown fields, snake_case keys or bounds → 422 before any upstream call. Order: `validate_userId`, CSRF on the writes, the per-user limit (the read `document_read_rate_limit`, the writes `document_suggestion_rate_limit` 60/60 — `DOCUMENT_SUGGESTION_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS`), `validate_convId` (someone else's conversation or a trial → 404, no upstream call). `engine/documents/suggestions.py` maps `baseVersion` to `base_version`, calls with the internal headers, mTLS and `agents_timeout`, no retry; an upstream 422 is a generic 422, a malformed body or any other status a 502, unreachable a 503. Logs carry the operation, the conversation id and the base version — never the path or the text. Accepting is not a route: the UI saves the accepted text with `POST …/documents/versions` (its 409 applies), then DELETEs or PUTs the rest. The account purge's `_AGENT_COUNT_KEYS` include `conversation_file_suggestions`.
- **Citation sources (plan 42)** — `GET /v1/conversations/{uid}/{cid}/sources` → `ConversationSourcesOut` `{"sources": [{id, url, title, snippet, tool}]}` (`schema/conversations/sources.py`). Session auth (`validate_userId`, 401/403), then `sources_read_rate_limit` (`SOURCES_READ_RATE_LIMIT_*`, 120/60 s per user), then `validate_convId` (someone else's conversation or a trial → 404, no upstream call). `fetch_conversation_sources` (`engine/conversations/sources.py`) calls the agents service's `GET /users/{uid}/conversations/{cid}/sources` with the internal headers, mTLS client cert and `agents_timeout`, and **fails open**: unreachable, non-2xx, non-JSON or a malformed body → `[]` with a warning (citations just don't render). Nothing upstream is trusted: each source is re-validated — `id` `^[0-9a-f]{6,8}$`, `url` an absolute `http(s)` URL with a host, no whitespace/control chars, ≤ 2048; `title`/`snippet` ≤ 300 and `tool` ≤ 100 (whitespace collapsed, control chars stripped) — and a bad one is dropped alone (`keep_valid_sources`); at most 500, first id wins. Logs carry counts and error types, never URLs or snippets. The account purge sums the agents service's `conversation_sources` count. The data export writes them per conversation as `conversations/sources.ndjson` (fail-open; [data-export](../flows/data-export.md#citation-sources-plan-42)).
- **Site icons (plan 42)** — `GET /v1/favicons/{uid}?host=…` (`router/conversations/favicons.py`, `engine/conversations/favicons.py`) serves the icon the source chips and citation pills show. Session auth (`validate_userId`) then `favicon_rate_limit` (`FAVICON_RATE_LIMIT_*`, 600/60 s per user). The host must be a plain public hostname (letters TLD, so no IP literal, `localhost`, port, credentials or path; IDN → punycode). The bridge **never contacts the site**: it asks fixed icon services (`FAVICON_SERVICE_URLS`: DuckDuckGo, then Google) for the host and then its `www.` twin — no SSRF surface, and the user's browser talks to no third party. Only small raster types pass (`.ico`, PNG, JPEG, GIF, WebP — never SVG), ≤ `FAVICON_MAX_BYTES`; the response carries `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cache-Control: private, max-age=86400`. Redis `favicon:{host}` keeps an icon a week and a miss a day (fail-open: Redis down → fetched again). No icon → 404, and the chip shows the site's initial.
- **Reactions** — `like`/`dislike` toggle the nullable `liked` (True/False/None).
- **Report / archive / title** — flag columns on the conversation.

---

## 14. Attachments & blobs

- **Ingestion** — attachments arrive as base64 in `MessageIn.attachments`; `AttachmentIn` validates with `base64.b64decode(..., validate=True)`, enforces per-file/total/count caps (25MiB / 25MiB / 10). A `BlobTable` row stores the raw bytes; an `AttachmentTable` row stores metadata + the FK, the SHA-256 and the upload's stable `workspace_name` (`engine/conversations/workspace_names.py`, under a `FOR UPDATE` on the conversation row). **Blobs live in Postgres — no filesystem/object storage.**
- **For deep agents** — the agent reads the uploads through `GET /v1/internal/conversations/{cid}/input-files[/{attachment_id}]?user_id=` (`router/internal/conversations.py`, every upload of the conversation, owner-checked); nothing is pushed before a run. At finalize only the files the agent presented are snapshotted as generated attachments (`engine/inference/output_capture.py`), each with its presented path in `source_path` (migration `0049`); presented `.md` files are then captured as canvas document versions (§13). See [attachments](../flows/attachments.md#phase-7--attachments-and-the-agent-filesystem).
- **Download** — `GET /download/...` streams non-image blobs with `Range`/`206 Partial Content` support (chunked, `stream_chunk_bytes`=512KiB); images are served only via the paginated base64 `images` endpoint. `preview` is the inline variant.
- **Office preview** — `preview-token` mints a short-lived HMAC token (signed with `SESSION_TOKEN_SECRET`, TTL 60s); `public/{token}` serves the raw Office blob **without a session** (for the Microsoft Office Online Viewer), under a locked-down CSP/`nosniff`/`no-store`.

---

## 15. Conversation embeddings & memory search (pgvector)

- **Store** — `message_embeddings` (1:1 with `messages`, `Vector(1536)` + `model`, HNSW cosine index). Separate table so `messages` stays lean and embeddings version independently.
- **Sweeper** (`engine/conversations/embeddings.py`, lifespan background task) — claims batches of finalized, non-error, non-empty, **non-private** messages with no embedding, embeds them via the agents **`/embed`** proxy (the bridge has no OpenAI key), and upserts `ON CONFLICT (message_id) DO NOTHING`. Active/idle sleep 0.75s/8s; disabled by `EMBEDDINGS_ENABLED=false`.
- **Search** — `search_user_messages(db, user_id, query, limit, exclude_conversation_id)` runs pgvector cosine search over the user's message embeddings. Exposed **only** at `POST /v1/internal/memory/search` (`require_internal_caller` + nginx-denied), which backs the agents service's `search_past_conversations` tool — gated per-run by the `search_past_convs` context flag (from the user preference).

---

## 16. Sharing & export

- **Share** — `POST …/share` selects a scoped message set (`full`/`branch`/`message` mode + optional `branchPath`), builds a frozen `snapshot_json`, resolves `expires_at` against `share.default_ttl_days`/`max_ttl_days` (422 if too far), inserts `ConversationShareTable` with `token = token_urlsafe(32)`. Before the insert, `attach_cited_sources` (`engine/conversations/sharing.py`) freezes into `snapshot_json["sources"]` the citation sources the snapshot's `[src:…]` markers cite (message content + text deltas of `rawEvents`), fetched once with the owner's ids; no marker → no call, agents down → none. `GET /v1/shared-conversations/{token}` is **public**, checks active/not-revoked/not-expired, and renders `SharedConversationDetail` from the snapshot (its `sources` re-validated on every read). `DELETE …/share/{id}` sets `is_active=false`+`revoked_at`.
- **PDF export** — `POST …/share/export-pdf` renders the scoped messages to a PDF and returns raw `application/pdf` (not persisted). The render is CPU-heavy and synchronous, so it runs in a worker thread (`asyncio.to_thread`): on the event loop it would stall every user's streams.
- **API docs** — `/docs`, `/redoc` and `/openapi.json` exist only when `APP_ENV` is `development` or `test` (`API_DOCS_ENABLED` in `main.py`); the UI's nginx also answers `404` for `/api/docs`, `/api/redoc` and `/api/openapi.json`, so they never reach the edge.
- **Shared-continue** — the `shared_continue` inference mode clones a shared conversation into the viewer's account.

---

## 17. Scheduled tasks

- **Model** — `scheduled_tasks` with `schedule_kind` (`one_off`/`interval`/`cron`), `target_mode` (`fresh` = new conversation per fire / `bound` = append to one), `next_run_at`, `run_count`/`max_runs`, `expires_at`, `status` (active/paused/completed/failed). Validators enforce per-kind fields (one_off → future `runAt`; interval → ≥ `min_interval_seconds` 300; cron → valid cron + IANA tz).
- **Loop** — the in-process `Scheduler` (`engine/automation/scheduled_tasks.py`) polls every 30s: reap timed-out headless fires (`run_timeout_seconds` 600 — the HITL watchdog), `claim_due_tasks` under `FOR UPDATE SKIP LOCKED` (advances `next_run_at` and commits *before* firing → no double-fire across a deploy overlap), then `fire_scheduled_task` reuses `start_inference_flow` + `inference_run_manager.launch` (a headless run that completes while the user is offline). The resulting message carries `scheduled_task_id`; the task's `last_run_*` fields are updated from the fire.
- **API** — `GET/POST/PATCH/DELETE /v1/scheduled-tasks/{uid}` (list hydrates a derived `liveStatus` from the latest fire; PATCH pauses/resumes via `status`).
- **Workflow schedules** (plan 38 §3.9) — the scheduled-tasks loop's `_tick` also calls `engine/automation/workflow_schedules.run_due_workflow_schedules()` (same cadence, same `SCHEDULER_ENABLED` / `SCHEDULER_CLAIM_BATCH_SIZE` / `SCHEDULER_MIN_INTERVAL_SECONDS`): claim due `workflow_schedules` rows `FOR UPDATE SKIP LOCKED` (frozen accounts skipped), advance `next_run_at` (one-off → `finished`) and commit, then per row re-read the workflow upstream (404 → row dropped; schedule changed → re-synced instead of fired) and start a run with `trigger_kind = "schedule"` and the node's static inputs through `start_workflow_run` + `launch_or_fail`; a 409/429 records `skipped`. The two modules import each other as module objects (`import engine.automation.x as x`) to break the cycle.
- **Workflow runs** (plan 38) — a sibling of the scheduler that does **not** reuse the inference machinery: `engine/automation/workflow_runs.py` runs each leg (start, or one resume) as a background task that reads the agents `POST /workflows/runs/stream` SSE, assigns `seq`, persists batches to `workflow_run_events` only while the row is still `running` (compare-and-set), then publishes to the Redis stream `workflow:run:{runId}:events` (same `RedisEventLog` class, own key prefix). Statuses `queued → running → waiting ⇄ running → succeeded | failed | cancelled`. Full lifecycle: [workflows](../flows/workflows.md).

---

## 18. Skills, memories, catalog (agents-service proxies)

- **Catalog** — `GET /v1/catalog/agents` returns the in-memory agent cache; on miss, `sync_agents_with_service` calls the agents `/agents`, upserts manifests into `AgentTable` by id, deactivates any missing, and primes the cache. `engine/agents/catalog.py` holds the **lazy `_AGENT_CACHE`** (refresh-when-empty; adding/removing an agent needs a bridge restart to propagate — an architecture constraint). There is no MCP tool catalog: the agents service keeps none, and `GET /v1/catalog/tools` was removed.
- **Skills** — `/v1/skills/*` proxies the agents skills endpoints, Redis-cached (global 24h, user pool/agent-assignment 2h) with explicit invalidation on mutation. The on-disk per-user filesystem in the agents service is the source of truth, not Postgres.
- **Catalogue preview** (plan 30) — `GET /v1/skills/catalogue/{source_id}/{skill_id}` → `CatalogueSkillDetail` (the search row plus the whole `SKILL.md` as `content` and the file tree as `files`, at most 500) forwards to the agents `GET /skills/catalogue/{source_id}/{skill_id}`, uncached, one attempt with the Add's read timeout (`HTTP_SKILLS_REMOTE_ADD_READ_SECONDS`, since a first open may be a download). Read-only: `require_current_user`, no CSRF, its own per-session limit `skill_catalogue_detail_rate_limit` (30/min, keyed like search on the verified session). Both ids must match `^[a-z0-9][a-z0-9-]{0,63}$` or are refused before forwarding. Upstream 404 / 422 / 502 / 503 reach the user with reviewed wording (422 carries the verification reason); anything else is a reviewed 502/503. See [remote-skills § Inspect before Add](../flows/remote-skills.md#phase-35--inspect-before-add).
- **Platform skills** (plan 44) — `GET /v1/skills/platform` → `List[PlatformSkill]` and `GET /v1/skills/platform/{skill_name}` → `PlatformSkillDetail` (the row plus the whole `SKILL.md` as `content` and the shipped file tree as `files`, at most 500) forward to the agents `GET /skills/platform[/{name}]`, uncached. Read-only and the same for every user: `require_current_user` only, no CSRF (nothing is written), the global per-identity budget only; `skill_name` must match `^[a-z0-9][a-z0-9-]{0,63}$` or it is refused before forwarding. An upstream 404 stays 404; other failures map to a reviewed 502/503. See [remote-skills § Platform skills](../flows/remote-skills.md#platform-skills).
- **Memories** — `/v1/memories/*` proxies the agents memory endpoints (read + delete only; the agent owns writes via its `remember` tool).

---

## 19. Observability

Queue-based structured logging (mirrors the agents service): a non-blocking `QueueHandler`→`QueueListener`, console or JSON formatter (`LOG_FORMAT`), a `RequestContextFilter` injecting per-request context, `uvicorn.access`/`httpx` pinned to WARNING. `RequestLoggingMiddleware` sets `request_id`/`client_ip`/`user_id`/`session_id`/etc. per request; `/health` silent. **Redaction:** `user_id`/`session_id` logged **raw** (correlate with the DB), only `client_ip` HMAC-hashed (`h:<16hex>`); secrets `[REDACTED]`, content fields dropped. `StreamMetrics` instruments inference SSE + blob streaming (chunk count, bytes, first-byte latency, duration, event count).

---

## 20. Deployment

- **Dockerfile** — `python:3.12-slim`, installs deps, copies app, uvicorn on **8002**. Runs as `1000:1000`; TLS + secret-loading are prod-only compose overrides (the same `load-secrets-and-exec.sh` + `entrypoint-tls.sh` pattern as the other services; `REQUIRE_TLS`/`REQUIRE_MTLS` fail-closed). Local compose runs plain uvicorn (HTTP).
- **Dependencies (plan 46)** — `mcp==1.30.0` (the connection test's MCP client SDK, same pin as the agents), `httpx==0.28.1` (from 0.27.0; mcp 1.30 needs it), `idna==3.20` (IDNA host normalisation in the URL rules).
- **Compose** — depends on `agents`, `chat_postgres`, `redis`; on the `backend`/`frontend` networks (+ `bridge_egress` on Dennis for Entra and KMS, + `mcp_net` for the `mcp_gateway` proxy, plan 46); env adds `USER_SECRETS_KMS_KEY_ID` / `USER_SECRETS_KMS_KEY_VERSION` and `MCP_GATEWAY_URL=http://mcp_gateway:4750`; env includes `DATABASE_URL`, `SESSION_TOKEN_SECRET`, `TRUSTED_PROXY_SECRET`, `INTERNAL_SERVICE_SECRET`, `REDIS_URL`(+password), the `ENTRA_*` sign-in config, and the session-signing config (`SESSION_SIGNING_*`: `file` backend locally with a mounted dev key).
- **Postgres image must be `pgvector/pgvector:pg16`** (migration 0010 needs the `vector` extension). Migrations run automatically on startup (`alembic upgrade head` in the lifespan).

---

## 21. Replication checklist & sharp edges

**To stand up a replica:** provide `DATABASE_URL` (pgvector-capable Postgres), `TRUSTED_PROXY_SECRET` and a different `INTERNAL_SERVICE_SECRET` (won't boot without both), `SESSION_TOKEN_SECRET`, a session signer — `SESSION_SIGNING_*` + `OCI_*` for an HSM key in OCI KMS (or `SESSION_SIGNING_BACKEND=file` for local dev) plus its `<kid>.pem` public keys — the `ENTRA_*` app registration (mandatory; its redirect URIs must include the replica's callback URL), `AGENTS_SERVICE_URL`, and `REDIS_URL`. Keep the `pgvector/pgvector:pg16` image.

**Sharp edges (don't get bitten):**

- **The run *is* the assistant message** — `run_id == assistantMessageId == messages.id`, and that same value is the Redis stream key and the AG-UI `message_id` root. Branch `checkpoint_thread_id` stays distinct from `run_id`.
- **The browser transport is SSE with delta frames** (one event per Redis entry, never the whole run per token — that was what made the first SSE route stutter). The terminal frame is **DB-authoritative** to survive lost stream entries.
- **`CHECKPOINT_COMMITTED` is captured but never persisted** to `raw_events` (thread/checkpoint UUIDs must not leak into share snapshots); only `checkpoint_id` lands on the message column.
- **Interrupts are tracked by id, never a counter** — before the plan 41 cut-over a sub-agent interrupt was double-delivered (top-level + `SUBAGENT_EVENT`), so a counter would drift and the run would hang; ids stay the rule (a background task's approval now lives on the task).
- **Payload mode (`delta_resume`/`delta_fork`/`full_seed`) is re-derived at run time from the message tree** via `nearest_committed_ai`, independent of the create-time thread allocation.
- **`publish` is fail-open** — a lost wire frame never crashes the run; the DB row is the durable record after the Redis TTL (3600s) expires.
- **The stream reader must see decoded strings** — `read_since` looks the `"payload"` field up by str key, so the client's `decode_responses=True` is load-bearing: a bytes-returning client (or fakeredis, which ignores `decode_responses` for XREAD) would silently skip *every* entry, never see the terminal frame, and block forever on the live tail. `read_since` now coerces bytes entry-ids/field-names defensively, but production still relies on `create_redis_client()` setting `decode_responses=True`.
- **One active stream per conversation** is enforced by a partial unique index; per-user active runs capped at 5.
- **Startup reaps orphaned runs** — a restart mid-stream can't resume (the in-memory task/runtime is gone), so those flip to `failed`.
- **Blobs are in Postgres** (`blobs.data`), no object storage. Embeddings are bridge-stored but **agents-computed** (bridge has no OpenAI key).
- **Auth is stateless** — no session table (dropped in 0008); logout relies on a fail-open Redis `sid` denylist; refresh rotates with replay detection.
- **`/v1/internal/*` is defense-in-depth** — internal secret + nginx edge deny; exempt from the per-user rate limiter.
- **Cost is priced at finish and stored** (`utils/pricing.py`, micro-USD `BIGINT`); a price change never re-prices old answers, and an invalid `MODEL_PRICES_JSON` aborts startup. The answer's `first_token_ms` is the bridge's own measurement, not an agents field.
- **Alembic runs in a subprocess** (in-process deadlocks); a failed migration crashes startup unless `RUN_MIGRATIONS_ON_STARTUP=false`.
- **`mcp_access` carries plaintext credentials for one request body only.** Built per leg by `_mcp_access_field`; never put it in `request_payload`, the run config, Redis, the event log, a task row or a log. Background runs get it from `POST /v1/internal/credentials`, only while live and owned.
- **Only `engine/account/user_secrets.py` touches the secrets.** It alone selects `wrapped_dek` / `value_ciphertext` and reads `USER_SECRETS_KMS_KEY_ID` (a boundary test fails otherwise); every open is rate-limited in Redis and fails closed (503) when Redis or KMS is unavailable. The secret write routes need the 10-minute fresh-sign-in window.
- **Every MCP or MCP-OAuth call goes through `core/security/mcp_egress.py`** (the `mcp_gateway` proxy, `trust_env=False`, no redirects, https:443 only); with `MCP_GATEWAY_URL` empty there is no client at all — never a direct connection.
- **The account purge's `user_secrets` step** (second, right after `sessions`) revokes the user's MCP OAuth tokens (best effort, `mcp_oauth_revoked` in the counts) and then deletes every secret; the `user` step purges again as a safety net.
- **README is stale** on `core/` paths, the `sessions` table, and SSE-as-primary — trust this document + the code.

---

*Generated from a full parallel read of the current `magenticx/dialogue_bridge/` source (bootstrap/DB, both inference paths, routers/schemas) plus the README and observability layer. `file:line` references in the source are accurate as of this writing; verify before relying on exact line numbers.*
