# Observability — Logging, Redaction, and the Traceability Roadmap

Every mAgenticX service emits **structured, event-oriented logs** through an in-house `core/logging/` package that is intentionally near-identical across `dialogue_bridge`, `agents`, and `rag_service`. Each log line is a single JSON object (or a human-readable console line in dev) carrying a stable `event` name, the request context (`request_id`, **raw** `user_id`/`session_id` that match the database, `conversation_id`, …), and an arbitrary `fields` payload that is **sanitized before it is written** — secrets redacted, content omitted, and the **client IP** HMAC-hashed. Logs go to stdout only; on the production VM Docker's `json-file` driver rotates them on disk. This document is the authoritative reference for what each service logs today, how PII is kept out of the logs, and the phased plan to layer full OpenTelemetry traces + metrics on top of the existing Grafana/Prometheus stack so that one user action can be followed end-to-end. **Phases 0 and 1 of that plan are implemented; Phases 2–7 are the roadmap.**

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui (nginx + React)<br/>console + error_boundary"]
    Bridge["dialogue_bridge<br/>core/logging/ (queue logger)"]
    Agents["agents<br/>core/logging/ (queue logger)"]
    Rag["rag_service<br/>core/logging/ (stream logger)"]
    Docker["Docker json-file driver<br/>(20–50MB × 3–5, in production)"]

    UI -->|"X-Request-ID (partial today)"| Bridge
    Bridge -->|"X-Request-ID via internal_service_headers()"| Agents
    Agents -->|"X-Request-ID via internal_service_headers()"| Rag
    Bridge -->|"stdout JSON"| Docker
    Agents -->|"stdout JSON"| Docker
    Rag -->|"stdout JSON"| Docker
```

The three Python services share the same package layout: `config.py` (handler/formatter wiring), `context.py` (a request-scoped `ContextVar`), `middleware.py` (`RequestLoggingMiddleware`), `events.py` (the `EventLogger` API), `filters.py` (`RequestContextFilter`, which binds context onto every record), `formatters.py` (JSON vs console), `redaction.py` (sanitization), and `exception_handlers.py`. `dialogue_bridge` and `agents` additionally use a queue-based async handler (`QueueHandler` → `SimpleQueue` → listener) so logging never blocks the event loop; `rag_service` uses a simpler direct `StreamHandler`. `dialogue_bridge` also has `stream_metrics.py` for streaming responses.

---

## Phase A — The shared logging pipeline

A log call (`logger.info("event_name", **fields)`) flows through the same stages in every service. Understanding this pipeline is the prerequisite for everything below: redaction happens **inside** it, and the future trace correlation will hook **into** it.

```mermaid
flowchart TD
    Call["EventLogger.info('event', **fields)"] --> Record["LogRecord<br/>extra={event, event_data}"]
    Record --> Filter["RequestContextFilter<br/>binds ContextVar fields<br/>+ hashes client_ip only"]
    Filter --> Fmt["Formatter<br/>JSON or console"]
    Fmt --> San["sanitize_for_logging(event_data)<br/>drop / redact / hash / truncate"]
    San --> Out["stdout → Docker json-file"]
```

| Key fact | Value / detail |
| --- | --- |
| Log API | `get_logger(__name__)` → `EventLogger`; `.info/.warning/.error/.exception(event, message=None, **fields)` |
| Record shape | `extra={"event": <name>, "event_data": <fields dict>}` |
| Context binding | `RequestContextFilter.filter()` attaches `service`, `env`, `version`, `request_id`, `user_id`, `session_id`, … to every record |
| Format switch | `LOG_FORMAT=json` (prod) or `console` (dev default) |
| Level | `LOG_LEVEL` (default `INFO`); `uvicorn.access` and `httpx` pinned to `WARNING` |
| Destination | stdout only — no file sink in app code; Docker captures it |
| Bridge/agents | non-blocking `QueueHandler` + listener, flushed on shutdown via `shutdown_logging()` / `atexit` |
| rag_service | direct `StreamHandler(sys.stdout)` (no queue) |

---

## Phase B — Request context & cross-service correlation

Each service stores a per-request dict in a `ContextVar` (`context.py`), populated by `RequestLoggingMiddleware` from the inbound request and path params, and cleared in a `finally`. `RequestContextFilter` stamps that context onto every log record, so any log emitted while handling a request is automatically attributed.

```mermaid
sequenceDiagram
    participant Client
    participant MW as RequestLoggingMiddleware
    participant Ctx as ContextVar
    participant Log as Any logger.info(...)

    Client->>MW: HTTP request (maybe X-Request-ID)
    MW->>Ctx: set_context(request_id, client_ip, user_id, session_id, …)
    MW->>Log: http_request_started
    Log->>Ctx: RequestContextFilter reads context → binds to record
    MW-->>Client: response (+ X-Request-ID header)
    MW->>Ctx: clear_context()
```

**Context fields by service** (defaults shown where the field is missing):

| Field | dialogue_bridge | agents | rag_service |
| --- | --- | --- | --- |
| `request_id` | ✅ (header or UUID) | ✅ | ✅ |
| `client_ip` | ✅ (hashed) | ✅ (hashed) | ❌ |
| `http_method` / `http_path` | ✅ | ✅ | ✅ |
| `user_id` | ✅ (raw, else `anonymous`) | ✅ (raw, from `X-User-Id`) | ✅ (raw, from `X-User-Id`) |
| `session_id` | ✅ (raw, else `no-session`) | ✅ (raw, from `X-Session-Id`) | ✅ (raw, from `X-Session-Id`) |
| `conversation_id` / `message_id` | ✅ | ✅ | ❌ |
| `agent_slug` / `thread_id` | ❌ | ✅ | ❌ |
| `status_code` | ✅ (post-response) | ✅ | ✅ |

> **Both identities are logged raw — by design, so logs join to the database.** `user_id` and `session_id` are the two correlation identities and are written **verbatim** (the exact value stored in Postgres), so any log line pivots straight to its DB row. **`client_ip` is the only context identifier still HMAC-hashed** to `h:<16hex>`. `anonymous`/`no-session` are the blank sentinels (logged as-is). Filter "everything for a user" with `user_id="<uuid>"`, "everything for a session" with `session_id="<uuid>"`. (Earlier revisions hashed both ids; that was reversed so the *User flow* and *Users & Sessions* dashboards can be keyed by the real DB id. The human-readable `username` is still **dropped** entirely — only the opaque id is logged.)

**Cross-service `X-Request-ID` propagation** is the correlation seam, and as of the correlation fix it is **end-to-end**: one id, originated at the browser, flows through every hop so a single `X-Request-ID` traces a whole request `agentic_ui → dialogue_bridge → agents → rag_service`. The id is **untrusted input** — every service validates it via `sanitize_request_id()` (charset `[A-Za-z0-9._-]`, ≤128 chars) and regenerates a server-side UUID if it's missing or malformed, so a forged/oversized value cannot inject into the logs. It is correlation-only, never an auth input.

| Hop | Propagated? | How |
| --- | --- | --- |
| `agentic_ui` → `dialogue_bridge` | ✅ | `withSessionRequest` mints `X-Request-ID` (`crypto.randomUUID()`) on every API call; nginx forwards it (or generates `$request_id` at the edge if absent) |
| `dialogue_bridge` main inference stream → `agents` | ✅ | the detached run inherits the request context (via `asyncio.create_task` copy); `_do_stream`/`_do_resume` pass `internal_service_headers(get_context().get("request_id"))` |
| `dialogue_bridge` agent-sync / runtime reap / fork copy / presented-file read → `agents` | ✅ | passes `get_context().get("request_id")` |
| `dialogue_bridge` → `agents` `/embed` (sweeper, memory search) | ✅ | `internal_service_headers` carries the request id when there is one |

**Cross-service `session_id` AND `user_id` propagation** mirrors it, so a single `session_id="<uuid>"` (or `user_id="<uuid>"`) traces the whole flow too. The bridge resolves the session/user from the auth cookie and forwards them **raw** as `X-Session-Id` / `X-User-Id` headers (`bridge → agents → rag`); agents/rag set them in context at request start, so every line (access + business) carries both. The forwarding is automatic: `internal_service_headers()` auto-derives session + user from the current request context, so **every** internal hop carries them (inference, title generation, catalog/agent sync, tools/skills fetch, voice, suggestions, and any rag retrieval) — not just inference. **One exception:** the unauthenticated global skills catalog endpoint `GET /api/v1/skills` (`get_skills`) has no auth dependency, so it has no session/user in context and its `skills_listed`/`skills_list_cache_hit` lines log `no-session`/`anonymous`. These headers are honored **only** from callers that clear the internal-proxy-secret gate (`require_internal_caller`), and the ids are server-issued (JWT `sub`/`sid`, DB UUIDs) — so logging them verbatim is safe and joins straight to the database; they are correlation/audit context, never an authorization input. The bridge's own `http_request_started` line is the one exception (logged pre-auth → `no-session`); its paired `completed` line carries the session via `request.state`.

> A single inference now carries the same `request_id`, `session_id`, **and** `user_id` across both `dialogue_bridge` (`/start` + access line) and `agents` (`/stream` lifecycle) — all three written raw, so the chain joins directly to the DB conversation/session rows. The remaining step — upgrading these `X-Request-ID` / `X-Session-Id` headers to a W3C `traceparent` so the flow also draws a span tree in Tempo — is **Phase 3**.

---

## Phase C — What each service logs (event catalog)

Every event name below is a stable string emitted via `EventLogger`. The `http_request_*` triplet is common to all three (from `RequestLoggingMiddleware`); the rest are service-specific.

### Common (all services) — `RequestLoggingMiddleware`

| Event | Level | Key fields |
| --- | --- | --- |
| `http_request_started` | INFO | `query` (sanitized params, bridge/agents) |
| `http_request_completed` | INFO | `duration_ms`, `response_class`, `content_type` |
| `http_request_failed` | ERROR | `duration_ms`, exc traceback |
| `http_exception` | WARN/ERROR | `status_code`, `detail` (5xx only) |
| `request_validation_failed` | WARN | validation `errors` (no input) |
| `unhandled_exception` | ERROR | `exception_type`, traceback |
| `/health` | — | **silenced** (never logged) |

### dialogue_bridge

| Event | Level | Notes |
| --- | --- | --- |
| `service_startup` / `service_shutdown` | INFO | lifespan |
| `database_migrations_started` / `database_migrations_completed` | INFO | alembic subprocess around app start |
| `redis_sdk_settings_primed` | INFO | fastapi-redis-sdk initialized (`prefix`, `tls`, `tls_verified`, `fail_closed`) — never the credentials. `tls=true` with `tls_verified=false` means the internal CA never reached the connection: the handshake is being checked against the system trust store and every Redis call is failing. Rate limiting is fail-open, so nothing else surfaces it. |
| SDK `ratelimit_backend` warnings | WARN | Redis unreachable → decision degraded + **failed open**; watch for sustained bursts (limits silently unenforced) |
| `upstream_request_retrying` | WARN | `UpstreamErrorHandler`, `upstream_service`, `operation`, `attempt`, `failure_reason` |
| `blob_download_completed` / `_aborted` / `_error` | INFO/WARN | from `StreamMetrics`: `chunk_count`, `bytes_forwarded`, `first_byte_latency_ms`, `total_stream_duration_ms`, `served_bytes`, `partial` |
| `logged_db_operation` success/failure events | INFO/ERROR | per-call `success_event`/`failure_event`, `duration_ms`, auto-rollback on failure |
| `inference_run_persisted` | INFO | the end-of-run save (`engine/inference/runs/finish.py`: answer, usage breakdown, presented files and canvas captures, one transaction) committed: **`persist_ms`** (int, load → commit), `run_id`, `conversation_id`, `outcome` (`completed` / `cancelled` / `failed`) — no content. Not logged when the run was already terminal |
| `favicon_lookup` | INFO | one per served site-icon lookup: `source` (`memory` / `redis` = cached icon or remembered miss, `fetch` = fetched and found, `miss` = fetched, none), `found`, **`fetch_ms`** (fetches only). **Never the hostname** — it would tell what the user's agent read |
| `presented_files_captured` / `output_capture_batch_failed` | INFO / WARN | run-end snapshot of the files the agent presented: `captured`, `skipped`; a failed fetch: `files`, `error_type` (fail-open) |
| `input_files_listed` | INFO | the agents service listed a conversation's uploads for `/conversation/input/`: `files` |
| `conversation_reap_outbox_drained` / `conversation_reap_outbox_retry` | INFO / WARN | deleted conversations' agents-side state reaped (`count`); a reap still pending (`conversation_id`, `attempts`, `error_type`) — retried after the next delete and at startup. Rising `attempts` means the agents service keeps refusing |
| `conversation_reap_outbox_failed` | WARN | the outbox itself could not be read or updated (`error_type`); rows stay for the next drain |
| `conversation_files_copy_failed` | WARN | a fork could not be given its source's agent files (`error_type`); the fork works without them |

### dialogue_bridge — secrets, fresh sign-in and MCP servers (plan 46)

Audit-grade events: ids are keyed hashes (`user_ref`, `secret_ref`, `server_ref` = hash of `user_id:server_id`, `host_ref`, `run_ref`, `session_ref`); never a value, a hint, a token, a code, a full URL or a header. A secret's purpose is logged as its `scope` only (`mcp_server` / `llm_provider`).

| Event | Level | Notes |
| --- | --- | --- |
| `user_secret_created` / `user_secret_replaced` / `user_secret_deleted` | INFO | a secret saved, replaced or deleted (`remove_prefix` adds `count`) |
| `user_secret_validated` | INFO | a secret opened to validate it (`run_ref`) |
| `user_secret_open_refused` | WARN | an open refused: `reason=rate_limited` (`limit` = `per_purpose` \| `per_user` \| `global`) or `integrity` (the value did not authenticate) |
| `secrets_open_anomaly` | WARN | at most once per kind per minute: a tripped open limit, or more than `USER_SECRETS_ANOMALY_DISTINCT_USERS` users opening secrets in one minute (`kind`, `distinct_users`) — alert on any |
| `user_secrets_kms_refused` / `user_secrets_kms_failed` | WARN | KMS refused / failed a key operation (`operation`, `error_type`) → 503 `secrets_unavailable` |
| `user_secrets_limits_unavailable` | WARN | Redis could not count an open; the open is refused (fail closed) |
| `user_secrets_file_backend_refused` | ERROR | the dev `file` KMS backend used outside development/test |
| `user_secrets_purged` | INFO | the account purge deleted every secret of a user (`count`) |
| `user_secret_usage_pruned` / `user_secret_usage_not_recorded` / `user_secret_usage_drain_timeout` | INFO / WARN / WARN | daily use counts past retention deleted (`rows`); one count lost to a DB error; counts still in flight at shutdown |
| `user_secrets_rewrap_started` / `user_secrets_rewrap_progress` | INFO | a re-wrap after a key rotation (`key_version_label`); per batch and at the end (`rewrapped`, `skipped`, `failed`, `remaining`, `done`) — wait for `remaining=0` before disabling the old key version |
| `user_secret_rewrap_refused` | ERROR | KMS refused to re-wrap one row's data key (`secret_ref`); the row is left as it was |
| `user_secrets_maintenance_kms_unavailable` / `_db_failed` / `_unexpected_error` | WARN / WARN / ERROR | a maintenance pass failed; retried after 5 minutes |
| `step_up_granted` / `step_up_required` | INFO | a fresh sign-in opened the 10-minute secrets window (`session_ref`); a secret action was refused with `403 step_up_required` (`user_ref`) |
| `step_up_grant_failed` / `step_up_window_unavailable` / `step_up_start_limit_unavailable` | WARN | Redis down: the window could not be recorded (the sign-in lands on `reason=unavailable`), could not be read (treated as closed), or the start cap could not be counted (allowed) |
| `oidc_reauth_purpose_unavailable` | WARN | the re-authentication's purpose could not be read back; no window is granted |
| `mcp_ssrf_refused` | INFO | a URL the URL rules refused (`reason`, `host_ref`) — a user typing an internal or private address |
| `mcp_user_server_test` / `mcp_probe_failed` | INFO | a connection test (`ok`, `error_code`, `transport`, `tool_count`, `host_ref`); a failure's `exception_type` |
| `mcp_user_server_added` / `_updated` / `_removed` / `_enabled` / `_disabled` / `_trusted` | INFO | registry changes (`kind`, `auth_type`, `health`, the PATCH's `fields`, `trusted`) |
| `mcp_config_applied` | INFO | an edited `mcp.json` applied (`added`, `changed`, `removed`) |
| `mcp_oauth_started` / `mcp_oauth_connected` / `mcp_oauth_refreshed` / `mcp_oauth_revoked` | INFO | OAuth connection lifecycle (`registration`, `tools_ok`) |
| `mcp_oauth_failed` | WARN | a callback refused (`reason`: `state_mismatch`, `issuer_mismatch`, `access_denied`, `token_exchange_failed`, …) |
| `mcp_oauth_refresh_unavailable` / `mcp_oauth_revoke_failed` / `mcp_oauth_state_unavailable` | WARN | a refresh that could not run; a best-effort revocation that failed (`exception_type`); Redis down for the OAuth state (the callback is refused) |
| `mcp_tools_changed` | WARN | a test, re-list or OAuth connect found a tool list different from the approved one: health `changed`, held as pending (`added`, `removed`, `changed` counts) |
| `mcp_server_skipped` | INFO / WARN | a server left out of a run's bundle: `reason=credentials_missing`, or its secret could not be opened (`reason` = the store's error code) |
| `mcp_access_unavailable` | WARN | the run's bundle could not be built (DB error): built-in servers only |
| `mcp_credentials_issued` / `mcp_credentials_refused` | INFO | `POST /v1/internal/credentials` answered (`kind`, `servers`) or refused (not live, not that user's) |
| `mcp_sweep_pass` | INFO | the background sweep did work (`refreshed`, `rechecked`) |
| `mcp_sweep_refresh_skipped` / `mcp_sweep_recheck_skipped` / `mcp_sweep_db_failed` / `mcp_sweep_unexpected_error` | WARN / WARN / WARN / ERROR | one server skipped (its secret could not be used); a failed pass |

### mcp_gateway (Smokescreen)

The egress proxy writes Smokescreen's own JSON log lines, one per decision. A refusal is a `CANONICAL-PROXY-DECISION` line with `allow=false` and `requested_host` — the **plain host** (Smokescreen does not hash), never a path, header or credential (the tunnel is TLS end to end). Sustained refusals for internal names or private addresses are SSRF attempts through a user's server URL or a hostile server's redirect target; a monitoring panel for them is built from these lines in `../monitoring` (that repository's own change, not part of plan 46's release).

### Scheduler alert events

The scheduler (scheduled tasks + workflow schedules, [scheduled-tasks § Alert log events](../flows/scheduled-tasks.md#alert-log-events)) emits these for the Loki alert rules in `../monitoring`. **The event and field names are a contract** — the rules match them literally. All fields are integers or ids; no content, prompt or title is ever logged.

| Event | Level | Fields | Alert on |
| --- | --- | --- | --- |
| `scheduler_heartbeat` | INFO | `overdue_count`, `oldest_overdue_seconds`, `claimed`, `fired`, `failed`, `recovered` | Its absence (loop dead, or `SCHEDULER_ENABLED=false`), and a high `oldest_overdue_seconds` (loop alive but not firing) |
| `schedule_fire_recovered` | WARNING | `kind` (`task` \| `workflow`), `schedule_id`, `attempt` | Any outside a deploy window — a claim was not fired by the process that claimed it |
| `schedule_fire_abandoned` | ERROR | `kind`, `schedule_id`, `attempts` | Any — a slot was given up and never ran |
| `scheduled_fire_failed` | ERROR | `task_id` | Any — a task fire raised (unchanged event) |

Heartbeat semantics, once per tick (`SCHEDULER_POLL_INTERVAL_SECONDS`, default 30 s), at the tick's end:

| Field | Meaning |
| --- | --- |
| `overdue_count` | Active schedules (tasks + workflows; a frozen account's left out) whose `next_run_at` is more than 2 poll intervals in the past, after this tick's claims |
| `oldest_overdue_seconds` | Seconds since the oldest of those `next_run_at`s; `0` if none |
| `claimed` | New slots claimed this tick |
| `fired` | Fires this tick that ended `done` (a run started, or a policy skip) |
| `failed` | Fires this tick that ended `failed`, including watchdog timeouts and the sweeper's closures |
| `recovered` | Stale claims the sweeper re-fired this tick |

In JSON logs (`LOG_FORMAT=json`) the fields sit under `fields`, e.g. `{"event": "scheduler_heartbeat", "level": "INFO", "fields": {"overdue_count": 0, "oldest_overdue_seconds": 0, "claimed": 1, "fired": 1, "failed": 0, "recovered": 0}}`; zeros are kept by the redaction pass. Related, not alert inputs: `schedule_fire_duplicate_slot` (WARN, `kind`, `schedule_id`), `schedule_fire_interrupted` (WARN, `count`), `scheduler_drain_timeout` (WARN, `drain_timeout_seconds`), `schedule_fires_pruned` (INFO, `count`), `scheduler_sweep_failed` / `schedule_fires_prune_failed` / `scheduler_heartbeat_failed` (ERROR).

### agents

| Event | Level | Notes |
| --- | --- | --- |
| `service_startup` / `service_shutdown` | INFO | lifespan (durable checkpointer pool) |
| `agent_stream_request_received` | INFO | `agent_slug`, `input_messages` |
| `agent_initialization_started` / `_completed` / `_failed` | INFO/WARN | per-run agent build |
| `agent_stream_started` / `agent_stream_completed` | INFO | run lifecycle |
| `agent_stream_failed` | ERROR | traceback |
| `mcp_tools_loaded`, `agent_tools_attached` | INFO | tool wiring: `live_tool_count`, `mcp_available` (false = run went ahead without MCP tools), `attached_tool_count` |
| `mcp_disabled` | INFO | MCP is off (`MCP_GATEWAY_URL` empty) — no MCP connection is made; the run uses the agent's own tools |
| `mcp_sessions_ready` | INFO | the run's MCP sessions (plan 46): `server_count`, `open_count`, `tool_count` |
| `mcp_session_unavailable` | WARN | one server of the run could not be opened (refused by the proxy, unreachable, timed out, not MCP): `server_id`, `server_kind`, `outcome`. The run continues **without that server's** tools — a burst across every server means `mcp_gateway` is down |
| `mcp_session_lost` | WARN | a session ended during the run: `server_id`, `server_kind`, `exception_type` |
| `mcp_server_skipped` | INFO / WARN | a bundle entry not opened: `reason=not_configured` (a built-in server without its URL or key here) or `url_refused` (not https:443, userinfo) |
| `mcp_tools_changed` | WARN | the served tool list's `tools_hash` differs from the one the user approved: that server's tools are dropped for this run (`server_id`, `server_kind`) |
| `mcp_server_too_many_tools` / `mcp_run_too_many_tools` | WARN | more than 100 tools on one server (the server is dropped) / past 300 tools in the run (this server's are dropped): `limit` |
| `mcp_tool_dropped` | WARN | one tool refused by the hygiene rules (name, schema size or depth): `reason` |
| `mcp_tool_name_collision` | WARN | a tool's name was still taken after prefixing; the tool is dropped |
| `mcp_access_in_context` | WARN | an `mcp_access` bundle arrived inside `config.context`; it was moved out before the agent was built |
| `mcp_credentials_unavailable` | INFO / WARN | a background task or workflow run got no MCP access from the bridge (`reason=not_found` / `fetch_failed`): built-in servers only |
| `agent_tools_mcp_disabled` | INFO | MCP off, so the agent's declared/enabled MCP tools are skipped (`skipped_tools`) — replaces the `agent_tools_missing` WARN in that case |
| `agent_tools_missing` | WARN | MCP on, but declared tools are absent from the run's live MCP tools: `missing_tools` |
| `tools_mcp_disabled` | INFO | `GET /tools` served an empty catalog because MCP is off (200, no MCP call) |
| `tools_refresh_failed`, `agent_tools_catalog_warm_failed` | WARN | MCP on, the built-in servers could not be read for the catalog (`GET /tools` → 502; the Agents tab lists no built-in MCP tools) |
| `mcp_tools_fetch_failed` / `mcp_tools_fetch_skipped` | WARN / INFO | a built-in catalogue fetch failed (`failure_reason=servers_unavailable`, `retry_after_seconds`=30); fetches within the next 30 s are skipped and fail fast |
| `checkpoint_committed` | INFO | durable LangGraph head (`thread_id`, `checkpoint_id`) |
| `checkpoint_commit_emit_failed`, `checkpoint_interrupt_probe_failed`, `checkpoint_release_failed` | WARN | checkpointer edge cases |
| `tool_call_error` | WARN | tool raised → encoded as `ToolMessage(status=error)`, `exception_type` |
| `model_call_rate_limited` | WARN | `RetryOnRateLimitMiddleware` hit a provider 429 and will wait, then retry: `attempt`, `max_attempts`, `delay_seconds`, `exception_type`. Bursts mean a per-minute token quota is too small for the load; never logged for `insufficient_quota` (raised at once) |
| `model_call_truncated` | WARN | a model call stopped at its output-token ceiling (`finish_reason` `length` / `max_tokens` / `max_output_tokens`) — an HTTP 200 whose reply is cut off: `model`, `finish_reason`, `output_tokens`. Deep agents (`UsageMetricsMiddleware`) and LangGraph agents (`UsageMetricsCallback`) |
| `usage_metrics_skipped` / `tool_metrics_skipped` | WARN | a model reply / tool result had an unexpected shape, so no `mx_usage_metrics` / `mx_tool_metrics` stamp was attached (the call itself is unaffected): `error_type` |
| `tool_usage_skipped` | WARN | the normalizer dropped a malformed `mx_tool_metrics` stamp instead of emitting `TOOL_USAGE`: `tool_call_id` |
| `first_token_skipped` | WARN | `FirstTokenCallback` could not read a streamed chunk; that call reports no `ttft_ms`: `error_type` |
| `usage_callback_not_attached` | WARN | the run config carries a callback *manager*, so the usage / first-token callback was not added and that telemetry is not reported: `agent_slug`, `callback` |
| `usage_callback_no_usage` | DEBUG | a LangGraph chat-model call reported no token usage (no `TOKEN_USAGE` for it) |
| `conversation_file_written` / `conversation_file_edited` | DEBUG | `kind` (`output`/`work`/`tool_result`/`history`), `bytes` — never a path or content |
| `conversation_file_write_refused` | INFO | `kind`, `reason` (`exists`, `is_directory`, `parent_is_file`, `read_only`, `path`, `file_cap`) |
| `conversation_input_manifest_fetched` / `conversation_input_fetched` | INFO / DEBUG | uploads listed from the bridge (`files`, `duration_ms`); one read (`bytes`, `cache_hit`, `duration_ms`) |
| `conversation_input_fetch_failed` / `conversation_input_manifest_unavailable` | WARN | the bridge could not list or serve an upload (`status`, `error_type`; `sha256_mismatch` = bytes did not match their hash); 404 = no endpoint or no such conversation. The run continues, the read says "temporarily unavailable" |
| `conversation_grep_truncated` | INFO | a grep hit its budget (200 files / 64 MB): `files_scanned`, `files_matching_filters` |
| `conversation_files_copied` / `conversation_files_reaped` / `conversation_files_purged` | INFO | a fork's rows (`files`); a deleted conversation (`files`, `bytes`); an account (`conversation_files`, `conversation_file_blobs`) |
| `conversation_reap_failed` | WARN | a reap could not finish (`error_type`) → 503, the bridge's outbox retries |
| `conversation_blob_gc_deferred` | WARN | blobs kept because concurrent writes kept re-referencing them (`blobs`); collected by a later delete |
| `agent_run_error` | ERROR | encoded as SSE `RUN_ERROR` frame |
| `event_loop_exception` | ERROR | non-cancellation loop errors (uvloop noise suppressed) |

### rag_service

| Event | Level | Key fields |
| --- | --- | --- |
| `service_startup` / `service_shutdown` | INFO | `loaded_tables` |
| `retrieval_started` | INFO | `collection_name`, `k`, `query_length` |
| `retrieval_completed` | INFO | `collection_name`, `k`, `document_count`, **`duration_ms`** (added in Phase 1) |
| `retrieval_no_results` | WARN | `collection_name`, `k`, **`duration_ms`** |
| `retrieval_failed` | WARN | `failure_reason=dependency_failed`, **`duration_ms`**, → 503 |
| `schema_served` / `schema_table_not_found` | INFO/WARN | `table`, `column_count` |
| `sql_query_started` | INFO | `table`, `sql_length` (never the SQL text) |
| `sql_query_completed` | INFO | `table`, `row_count`, `column_count`, **`duration_ms`** (added in Phase 1) |
| `sql_query_failed` / `sql_table_not_found` | WARN | `failure_reason=operation_failed`, **`duration_ms`**, → 400/404 |

### chat_postgres — slow queries

Both composes start Postgres with `-c log_min_duration_statement=200 -c log_parameter_max_length=0`: a statement slower than 200 ms is logged (`duration: … ms  execute …: <SQL>`, stderr → Loki, `service="magenticx_chat_postgres"`), with the SQL text and its `$1, $2` placeholders but **never the bind values**, which are user data. `tests/dialogue_bridge/core/test_postgres_logging_compose.py` keeps the two settings together. Find them in Grafana with `{service="magenticx_chat_postgres"} |= "duration:"`. Changing the command recreates the Postgres task on Dennis (stop-first, a few seconds without a database; the bridge and agents reconnect).

---

## Phase D — Redaction & PII (the privacy contract)

`sanitize_for_logging()` runs over every `event_data` payload (and `sanitize_context_value()` over context fields) **before** it reaches stdout. It applies four tiers, plus recursion into dicts/lists and a 256-char string cap. This is enforced in **all three** services. The one hashed identifier, `client_ip`, uses the **same secret** everywhere, so a given IP hashes to the same `h:<16hex>` token across services — correlatable without ever storing the raw IP. (`user_id`/`session_id` are deliberately **not** hashed — they are logged raw to match the database; see the privacy note below.)

```mermaid
flowchart TD
    F["field key/value"] --> D{key in DROP set?}
    D -->|yes| O["'[OMITTED]'"]
    D -->|no| H{key is client_ip?}
    H -->|yes| HH["HMAC-SHA256 → 'h:<16hex>'"]
    H -->|no| S{key matches secret token?}
    S -->|yes| R["'[REDACTED]'"]
    S -->|no| T["recurse / truncate to 256 chars"]
```

| Tier | Trigger (exact-match unless noted) | Result |
| --- | --- | --- |
| **Drop** | `username, title, file_name, filename, message_content, content, history, messages, prompt, completion, query, answer, text, input, output, delta, chunk, sql, page_content, documents` | `[OMITTED]` |
| **Hash** | `client_ip` only | `h:<HMAC-SHA256 prefix>` (one-way, correlatable) |
| **Redact** | key *contains* `password, token, authorization, cookie, secret, csrf, datab64, data_b64, api_key, api-key, apikey` (so `authorization_token`, `tavilyApiKey`, `x-api-key` too), or is exactly `x-provider-credentials`, `custom_header_value`, `variables` (plan 46) | `[REDACTED]` |
| **Scrub** (plan 46) | any string value, before truncation: `sk-ant-…`, `sk-…`, `AIza…`, `gh[pousr]_…`, `github_pat_…`, `xox[abprs]-…`, `tvly-…` (each with a long tail, so ordinary words never match) → `[REDACTED]`; `Bearer <token>` → `Bearer [REDACTED]` (`scrub_secret_values`) | masked in place |
| **Truncate** | any string | first 256 chars + `...<truncated>` |

> **Known gap.** Redaction and the scrub run over the logged **fields** only; the event's message text and exception text are not scrubbed. Never interpolate a value into a message or raise an exception whose text carries a credential — MCP and secrets code log types and hashed ids only.

> **Why `user_id`/`session_id` are not in the Hash tier.** They were originally hashed alongside `client_ip`, but that made the logs impossible to reconcile with the database (where those ids are stored raw) and broke the per-user / per-session Grafana dashboards (*User flow*, *Users & Sessions*). Hashing was removed for those two fields in `_should_hash_field` (now `return k == "client_ip"`); `client_ip` stays hashed — it is genuinely sensitive and never needs a DB join. The `username` field is still **dropped** entirely (`[OMITTED]`), so a human-readable handle never leaks; only the opaque DB id is logged.

| Key fact | Value / detail |
| --- | --- |
| Shared key | Since plan 48 R1: one fresh key, wrapped by the OCI KMS HSM key `DenisLogRedactionKey` (purpose `log_redaction_key`), as `LOG_REDACTION_SECRET_WRAPPED` in the compose env of all 3 services. Each unwraps it once at boot with its own OCI principal (Decrypt only, only from Dennis), so all three hash with the same key. Before R1: the `magenticx_log_redaction_secret` Swarm secret (`LOG_REDACTION_SECRET_FILE`), no longer mounted since R2 |
| Resolution | each `core/settings.py` `LoggingSettings.redaction_secret`: `LOG_REDACTION_SECRET_WRAPPED` (KMS unwrap; a failed unwrap **stops the boot**) → `LOG_REDACTION_SECRET_FILE` → env `LOG_REDACTION_SECRET` → a **random per-process key** (one-way; correlation disabled). Dennis sets only the wrapped form; the file and env forms are for local dev |
| Hashes reset at R1 | the KMS key is a new value, so `client_ip` hashes logged after R1 do not match those before it (accepted). The sandbox runner still hashes with its copy of the old secret, so its hashes no longer match mAgenticX's |
| Local dev | set `LOG_REDACTION_SECRET` in `magenticx/.env` to make the `client_ip` hash correlate across the three local containers (optional) |
| Content stance | LLM prompts/completions and retrieved documents are **never** logged — the drop set blocks the field names and the upstream services don't pass raw content as log fields |

---

## Phase 0 — Deploy safety (implemented)

**Goal:** make every subsequent observability rollout downtime-free on the single-replica Swarm services before changing anything else.

`rag_service`, `agents`, and `dialogue_bridge` had **no `deploy:` block**, so Swarm used the default `stop-first` update order — the old task is killed before the new one is healthy, a real gap on `replicas: 1`. Phase 0 adds a start-first update policy that **pauses** (not rolls back) on failure. These services publish no host ports, so start-first cannot cause a port collision, and Swarm ignores the (now redundant) `container_name`/`restart` keys.

**Why `failure_action: pause`, not `rollback`.** Swarm's automatic rollback acts on a *single service in isolation*. For a lockstep multi-service deploy (e.g. a bridge↔agents protocol change), if one service's new task fails its health window while the others go healthy, auto-rollback would revert just that one — leaving the stack in a split state (`agents=new`, `bridge=old`) that is *more* broken than a clean halt. `pause` stops the rollout with the previous version still serving and surfaces it to the operator, who then makes a coordinated fix-forward or whole-stack rollback decision deliberately. Rollback stays a human, all-or-nothing action.

| Key fact | Value / detail |
| --- | --- |
| File | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) |
| Added per service | `deploy.update_config.order: start-first`, `monitor: 30s`, `failure_action: pause` |
| Services | `rag_service`, `agents`, `dialogue_bridge` |
| On a bad rollout | the update **pauses**, old version keeps serving; operator decides fix-forward vs a coordinated manual rollback |
| Risk | none — additive, no port conflict, no automatic version skew, reversible by removing the block |

---

## Phase 1 — Redaction parity & shared-secret correlation (implemented)

**Goal — the hard gate before any log is centralized:** every service must redact identically and hash identifiers with the *same* key, or centralized logs would either leak PII (rag) or be impossible to correlate per user/session (random per-process keys).

Three defects were closed:

1. **`rag_service` had no redaction at all** — it logged `event_data` verbatim. Phase 1 ports `redaction.py` into it and routes both the JSON and console formatters through `sanitize_for_logging()`.
2. **The HMAC key diverged across services** — `agents` used a random per-process key, `dialogue_bridge` fell back to the session-token secret, `rag_service` had none — so the same user hashed to three different tokens (or none). Phase 1 introduces a shared `magenticx_log_redaction_secret`, mounted as `LOG_REDACTION_SECRET_FILE` on all three, read by each `LoggingSettings`. With it provisioned, the hashed identifier(s) hash identically everywhere (verified: same secret → identical `h:…`, divergent random keys → different). (At the time Phase 1 hashed `user_id`/`session_id`/`client_ip`; those first two were later **unmasked** — only `client_ip` is hashed today, so the shared secret now governs `client_ip` correlation alone. See Phase D.)
3. **`rag_service` retrieval had no timing** — Chroma and DuckDB latency were invisible. Phase 1 adds `duration_ms` to `retrieval_completed`/`sql_query_completed` (and the failure paths) via a backported `elapsed_ms`/`logged_operation` helper.

The content drop-set was also expanded in all three services to cover LLM/RAG content keys (`prompt, completion, query, answer, text, input, output, delta, chunk, sql, page_content, documents`).

| Concept | File | Change |
| --- | --- | --- |
| rag redaction (new) | [magenticx/rag_service/core/logging/redaction.py](../../magenticx/rag_service/core/logging/redaction.py) | ported `sanitize_for_logging` / `sanitize_context_value` |
| rag operations (new) | [magenticx/rag_service/core/logging/operations.py](../../magenticx/rag_service/core/logging/operations.py) | `elapsed_ms`, `logged_operation` |
| rag formatters | [magenticx/rag_service/core/logging/formatters.py](../../magenticx/rag_service/core/logging/formatters.py) | sanitize `event_data` in JSON + console |
| rag settings | [magenticx/rag_service/core/settings.py](../../magenticx/rag_service/core/settings.py) | `LoggingSettings.redaction_secret` + random-fallback hardening |
| rag retrieval/SQL timing | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | `duration_ms` on retrieval + DuckDB events |
| bridge secret resolution | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `_load_redaction_secret` reads `LOG_REDACTION_SECRET_FILE` |
| drop-set expansion | [magenticx/dialogue_bridge/core/logging/redaction.py](../../magenticx/dialogue_bridge/core/logging/redaction.py), [magenticx/agents/core/logging/redaction.py](../../magenticx/agents/core/logging/redaction.py) | content keys added |
| compose wiring | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) | `LOG_REDACTION_SECRET_FILE` env + `log_redaction_secret` secret on all 3 (since plan 48 only `LOG_REDACTION_SECRET_WRAPPED`; the file and secret were dropped in R2) |

> **Operator step (historical):** create the Swarm secret `magenticx_log_redaction_secret` (32-byte hex) in Portainer **before** deploying this stack revision, exactly like the other `magenticx_*` secrets. Superseded by plan 48: the key is now KMS-wrapped in the compose, and the secret was retired in R2.

---

## Roadmap — Phases 2–7 (target: full traceability)

The end state pushes OpenTelemetry traces + metrics + logs from each service to an OTel Collector that fans out to **Tempo** (traces), **Loki** (logs), and the **existing Prometheus** (metrics), all visualized in the **existing Grafana**. From any alert, error, or metric spike you click straight to the distributed trace (UI → bridge → agents → LangGraph nodes → OpenAI/MCP/rag → Chroma/DuckDB → Postgres) and its correlated logs, filtered by `user_id`/`session_id`/`run_id`/`trace_id`.

```mermaid
flowchart TD
    subgraph App["app stack (backend internal + observability overlay)"]
      B["dialogue_bridge<br/>OTel SDK"]
      A["agents<br/>OTel SDK"]
      R["rag_service<br/>OTel SDK"]
    end
    subgraph Mon["monitoring stack (net + observability overlay + proxy)"]
      C["otel-collector<br/>redact · tail-sample · batch"]
      T["Tempo (traces 30d)"]
      L["Loki (logs 30d)"]
      P["Prometheus (metrics 90d)"]
      Alloy["Alloy (log shipper)"]
      G["Grafana (NPM-only)<br/>trace ⇄ log ⇄ metric"]
    end
    B & A & R -->|"OTLP push (one-way TLS + bearer token)"| C
    B & A & R -.->|stdout JSON| Alloy
    C --> T
    C --> P
    Alloy --> L
    T & L & P --> G
```

**Locked decisions:** OTel-native SDK (keep the bespoke logger as transport); **push** OTLP (never scrape `/metrics` — it would sit behind mTLS); one neutral attachable `observability` overlay bridges the `internal: true` backend to the monitoring `net`; OTLP secured with one-way TLS + bearer token; **head-sample 15% + 100% of errors/slow**; LLM/retrieval **content capture OFF**; high-cardinality ids live on traces/logs **only, never as metric labels** (jump via exemplars); retention **metrics 90d / logs 30d / traces 30d**; Grafana host port removed, NPM-only.

| Phase | Goal | Gated behind |
| --- | --- | --- |
| **2** | Stand up OTel Collector + Tempo + Loki + Alloy in the monitoring stack (inert) | new `observability` overlay + configs in Portainer |
| **3** | Ship the OTel SDK + W3C `traceparent` propagation + RED/LLM/retrieval metrics in all 3 images, `OTEL_ENABLED=false` | start-first (Phase 0) |
| **4** | Flip `OTEL_ENABLED=true` | collector reachable & accepting |
| **5** | Centralize logs via Alloy → Loki, correlated by `trace_id` | Phase 1 redaction (done) |
| **6** | Frontend RUM: originate `traceparent`, beacon errors + Web Vitals, gate `console.*` | NPM forwards `traceparent` |
| **7** | Grafana dashboards (RED, run explorer, per-user/session, LLM/cost, retrieval, streaming) + alerts + SLOs | all signals flowing |

> None of Phases 2–7 touch the mTLS entrypoints or `REQUIRE_MTLS`; they are standard Portainer stack updates. SSH stays inspection-only.

---

## The monitoring stack — a sibling project

The monitoring stack (Grafana, Prometheus, Loki, Alloy, cAdvisor, Alertmanager) is its own workspace project, [monitoring](https://github.com/konstantinosmpouros/monitoring): configs, dashboards, composes, CI and every runbook (local run, Dennis release, Grafana TLS) live there. mAgenticX does not depend on it and boots without it.

It watches **both** app stacks that share Denis: mAgenticX (Swarm stack `magenticx`) and **OrthodoxAI** (Swarm stack `orthodoxai`), the Greek parish kiosk forked from mAgenticX and kept in its own repo (`orthodox-ai`). Each project gets its own Grafana folder, **magenticX** and **OrthodoxAI**, and every query selects one project by its `stack` label (Loki) or its `<stack>_` service-name prefix (cAdvisor). The two sets never mix.

```mermaid
flowchart LR
  subgraph Host["Denis (one Docker host)"]
    M["magenticx_*<br/>bridge · agents · rag · ui"]
    O["orthodoxai_*<br/>bridge · agents · ui"]
    Sock[("Docker socket<br/>+ cgroups")]
  end
  M & O -. stdout JSON / cgroups .-> Sock
  Sock --> Alloy --> Loki
  Sock --> cAdvisor --> Prom[Prometheus]
  Loki & Prom --> G["Grafana<br/>folders: magenticX · OrthodoxAI"]
  Loki & Prom --> AM[Alertmanager] --> Mail[e-mail]
```

### How each signal reaches it

| Signal | Path | What selects the stack |
| --- | --- | --- |
| Logs | Alloy tails the Docker socket | keep rule on `com.docker.stack.namespace` = `magenticx\|orthodoxai`. The regex is anchored, so `monitoring` itself is dropped |
| Container metrics | cAdvisor reads host cgroups | panels filter `container_label_com_docker_swarm_service_name` on `magenticx_.*` / `orthodoxai_.*` |
| Host metrics | node-exporter | shared by both stacks |
| Alerts | one Alertmanager, one inbox | Loki rules group `by (stack)`; container rules add a `project` label. Prometheus's external label is `monitor: dennis` (was `stack: magenticx`, which would have stamped every OrthodoxAI alert as mAgenticX) |

**Isolation holds.** OrthodoxAI's rule is to share no network, volume, database or secret with mAgenticX, and the monitoring stack joins none of its networks. It sees OrthodoxAI only through the Docker socket and cgroups, the same read-only path it uses for every container on the host. OrthodoxAI hashes `client_ip` with its **own** redaction secret (`orthodoxai_log_redaction_secret`), so a hashed IP never correlates across the two stacks. OrthodoxAI has no sign-in, so its logs carry **no user identity**: `conversation_id` and `request_id`, both raw, are its correlation keys.

### The OrthodoxAI dashboards

Every panel counts an event the OrthodoxAI services actually emit (verified against the `orthodox-ai` source and live Denis logs on 2026-09-28).

| Dashboard (uid) | Answers | Built on |
| --- | --- | --- |
| **Overview** (`orthodoxai-overview`) | Is the kiosk up and used? What does it cost the host next to mAgenticX? | `inference_run_started`, `realtime_voice_session_created`, `kiosk_access_denied`, cAdvisor. *Host share* compares both stacks (OrthodoxAI has no CPU/memory limits yet) |
| **Service detail** (`orthodoxai-service-detail`) | One service's CPU, memory, restarts, network, logs | cAdvisor + `{stack="orthodoxai", service="$service"}` |
| **API & Streaming** (`orthodoxai-api`) | Bridge rate, status, p50/p95/p99, slowest routes, WebSocket runs | `http_request_completed` (`fields.duration_ms`, UUIDs in `http_path` collapsed to `:id`), `ws_*`, `upstream_request_retrying`, `event_log_*` |
| **Agent runs** (`orthodoxai-agent`) | Runs started / completed / cancelled / failed, approval pauses, tool errors, titles, charts | `agent_stream_*`, `agent_resume_*`, `tool_call_error` (`fields.tool`), `inference_run_*`, `title_generation_*`, `chart_rendered` |
| **Voice & speech** (`orthodoxai-voice`) | Live voice, push-to-talk and read-aloud volume and failures | `realtime_voice_*`, `dictation_*`, `read_aloud_*` / `message_read_aloud_generated` |
| **Kiosk access & security** (`orthodoxai-access`) | What the access gate refuses, 403/429/CSRF/422, distinct (hashed) clients, most-probed routes | `kiosk_access_denied`, `csrf_validation_failed`, `request_validation_failed`, `ws_connect_rate_limit_degraded`, `status_code` |
| **Conversations & usage** (`orthodoxai-conversations`) | Conversations, answers per conversation, usage by hour across the week, longest conversations | `conversation_created`, `inference_run_started` (`fields.conversation_id`, `fields.forked`), `message_created`. Each row of the longest-conversations table links to the flow dashboard |
| **Conversation flow** (`orthodoxai-conversation-flow`) | Every bridge + agents line for one conversation or one request | line filter on the pasted id |

### Alert rules that cover OrthodoxAI

| Rule | File | Fires on |
| --- | --- | --- |
| `ContainerCrashLooping`, `ContainerHighMemory` | `alert.rules.yml` | both stacks; `project` label names which |
| `HighErrorLogRate`, `ServiceErrorBurst`, `UnhandledException`, `AgentRunErrors` | `loki-rules.yml` | both stacks, grouped `by (stack)` |
| `OrthodoxAIVoiceFailures` | `loki-rules.yml` | >3 voice / dictation / read-aloud upstream failures in 10m. A kiosk that stops speaking produces no complaint anyone can file |
| `OrthodoxAIAccessDeniedSurge` | `loki-rules.yml` | >50 `kiosk_access_denied` in 10m. Costs nothing (refused before any provider call), but something is hammering the gate |

### Running it

| Where | How |
| --- | --- |
| Locally | `docker compose up -d` from the monitoring project's folder (project `monitoring`, Grafana on `http://localhost:3000`) — see [monitoring](https://github.com/konstantinosmpouros/monitoring). The log panels need `LOG_FORMAT=json` in `magenticx/.env` and the app services recreated (`docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --no-deps dialogue_bridge agents rag_service`) |
| Denis | Portainer Swarm stack `monitoring`, released by the monitoring repo's own CD (GHCR + Portainer webhook). Every config is baked into its private `monitoring_*` GHCR images; only Grafana's TLS pair stays on the host, in `/opt/monitoring/tls/` — see [monitoring](https://github.com/konstantinosmpouros/monitoring) |

---

## Agent traces — Langfuse (a sibling project, opt-in)

Logs answer *what happened to a request*; Langfuse answers *what the agent did*: every model call (prompt, reply, tokens, cost, latency), tool call, sub-agent and middleware step of a run, as one trace. The server is its own workspace project, [langfuse](https://github.com/konstantinosmpouros/langfuse) (self-hosted Langfuse v4); its `docs/app-integration.md` is the contract this side follows. Only the **agents** service sends traces.

```mermaid
flowchart LR
  subgraph agents["agents"]
    R["a run<br/>(chat · sub-agent · workflow · compaction · title)"]
    H["CallbackHandler<br/>(one per run)"]
    M["mask"]
    Q["background batch<br/>(OTel exporter)"]
  end
  R -->|LangChain callbacks| H --> M --> Q
  Q -->|"http://langfuse-web:3000<br/>langfuse network only"| W["langfuse-web<br/>project magenticx"]
```

| | |
| --- | --- |
| **Off / on** | Off unless `LANGFUSE_BASE_URL` **and** both project keys are set (`settings.langfuse.enabled`). Off, no client exists and every run config is handed back untouched. |
| **Fail-open** | Spans leave in a background batch, so a run never waits on Langfuse. Langfuse down costs only those traces; a client that cannot start leaves tracing off, never the service. The lifespan flushes the queue on shutdown, off the event loop. |
| **What is traced** | Every `BaseAgent.astream` (chat, resume, background sub-agents — deepagents' sub-agents and middleware ride the same callbacks), every workflow run (`prepare_run`), a manual compaction's summary call, title and suggestion generation. Not traced: embeddings and voice (they bypass LangChain). |
| **Trace attributes** | Name = agent slug (or `workflow` / `compaction` / `title` / `suggestions`). Session = the conversation (a sub-agent lands in its parent's), or the workflow run. User = `hash_identifier(user_id)`, the keyed `h:<16hex>` pseudonym — never the raw id. Tags: `magenticx`, the kind (`chat`, `subagent`, `workflow`, …), the agent slug or `workflow:<id>` / `trigger:<kind>`. |
| **Masking** | Content **is** captured (that is the point) — but every input, output and metadata value goes through `mask` before it leaves: the contract's patterns (Langfuse/OpenAI/Anthropic keys, AWS, GitHub tokens, JWTs, `Bearer`, e-mails), `user:pass@` in URLs, and string values under the credential-like field names the log redaction uses (`is_sensitive_key`). An unknown object is masked as its `str()`, never passed through. Langfuse keeps trace content 30 days. |
| **Plugged in** | Local: `docker-compose.yaml` joins agents to the `langfuse` network, which both projects declare by name (whichever starts first creates it), and mounts the keys from `../../langfuse/secrets`. Langfuse not running → no traces; not set up (no key files) → tracing off. Dennis: the hand-made `langfuse` overlay, external in `docker-compose-denis.yaml`, and the two `langfuse_*_key` secrets. Never the public hostname. |

Locally there is nothing to switch on: with `../langfuse` running, traces appear at <http://localhost:3300> → project **magenticx**. To turn it off locally, `LANGFUSE_BASE_URL=` (empty) in `magenticx/.env`. Turning it off on Dennis: `- LANGFUSE_BASE_URL=` in `docker-compose-denis.yaml` and release.

Later, with Phase 3's OTel SDK: create the app's `TracerProvider` **before** `init_langfuse()`, so Langfuse and Tempo share one W3C `trace_id` (contract § 5).

## Sharp Edges and Behavioral Notes

- **The redaction key must be provisioned in prod, or `client_ip` correlation silently degrades.** With neither `LOG_REDACTION_SECRET_WRAPPED` nor the file, each service hardens to a *random per-process* key — the `client_ip` hash no longer matches across services or survives a restart (`user_id`/`session_id` are unaffected — they are logged raw). This is fail-safe (never the reversible default), not fail-loud. With the wrapped value set (Dennis since plan 48 R1) it **is** fail-loud: a failed KMS unwrap stops the service at boot.
- **MCP and secrets logs carry no values or URLs.** The bridge hashes every server, host, user, secret and run id in those events; the agents log the bundle's `server_id` (a catalogue id or `r-<slug>`) and kind, never its URL or headers. Only `mcp_gateway`'s Smokescreen lines name a host in clear.
- **Change the redaction key in all three services in one release.** They must hash with the same key; a fresh wrapped key (see [secrets.md § Rotation](../architecture/secrets.md#rotation)) resets every `client_ip` hash, as R1 did.
- **The inference hop inherits the id from the request task, not an explicit hand-off.** `_run`/`_do_stream` run in `asyncio.create_task` children of the `/start` request, so they inherit a *copy* of its context (including `request_id`) — that's why `get_context().get("request_id")` returns the right id in the detached run even though it executes after `/start` has returned and the middleware cleared its own context. If a run were ever launched outside a request context, `get_context()` returns `{}` and `internal_service_headers(None)` falls back to agents minting its own id (graceful degradation, not a crash).
- **The correlation id is untrusted and validated everywhere.** `sanitize_request_id()` rejects anything outside `[A-Za-z0-9._-]{1,128}` (newlines, the `|` console delimiter, oversized values) and regenerates a server-side UUID — verified: a request with `X-Request-ID: evil|injected …` is dropped and replaced, never written to the log. The id is for correlation only and is never consulted for auth.
- **`query`, `sql`, and `text` are in the drop set.** rag only ever logs `query_length`/`sql_length`, so nothing useful is lost there; in the bridge, request query-params logged under `query` now show as `[OMITTED]`. This is deliberate — those fields can carry user content or preview tokens.
- **Exact-match drop keys.** The drop set matches the *whole* lowercased key, so `output_tokens` or `input_size` are **not** dropped — only a field literally named `output`/`input` is. Redact tokens (`password`, `secret`, …) use *substring* match instead.
- **rag_service uses a direct StreamHandler, not the queue.** Its log volume is low and it has no long-lived event loop pressure like the streaming services, so it skips the `QueueHandler` indirection that bridge/agents use.
- **`/health` is never logged** in any service — healthchecks would otherwise dominate the log at 30s intervals.
- **Locally, cAdvisor can't see individual containers when Docker Desktop stores images with containerd.** With `docker info` → *Storage Driver: overlayfs* (the containerd snapshotter), every cAdvisor release up to v0.52.1 fails with "failed to identify the read-write layer ID" and reports only the whole machine, so the per-service CPU/memory panels are empty; logs and all Loki panels still work. Unticking Docker Desktop → Settings → General → *Use containerd for pulling and storing images* switches to overlay2 and fixes it (images must then be rebuilt or re-pulled). Denis uses overlay2 and is unaffected.
- **Docker `json-file` is the only sink the services write to.** Logs rotate at 20–50MB × 3–5 files in production; Alloy in the monitoring stack tails them from the Docker socket into Loki. Without the monitoring stack (e.g. locally), they live only in that rotating file.
- **The scheduler's alert events are a cross-repo contract too.** `scheduler_heartbeat`, `schedule_fire_recovered`, `schedule_fire_abandoned` and `scheduled_fire_failed`, with their field names ([§ Scheduler alert events](#scheduler-alert-events)), are matched literally by the monitoring repo's Loki rules; renaming one silences an alert without failing anything.
- **OrthodoxAI's event names are a cross-repo contract.** Its dashboards and two alert rules match literal event strings emitted in the `orthodox-ai` repo (`kiosk_access_denied`, `inference_run_started`, `realtime_voice_*`, …). Renaming one there silently empties a panel here, and nothing fails. Grep the [monitoring](https://github.com/konstantinosmpouros/monitoring) repo before renaming an OrthodoxAI or mAgenticX log event.
- **OrthodoxAI panels that cannot exist yet.** It logs no run duration and no token counts, so there are no answer-latency or cost panels (its Phase 8 telemetry). Its knowledge pipeline (plan 04) emits nothing yet, so there is no scrape dashboard and no "scrape did not run" alert (R-43). Add both when those events exist; a dashboard for events nobody emits would only show an empty screen.
- **Dashboard provider paths must not overlap.** A Grafana file provider scans its path recursively, so a provider pointed at `/etc/grafana/dashboards` would load both projects' dashboards a second time.
- **Langfuse's propagated trace metadata is not masked.** The SDK masks inputs, outputs and per-observation metadata, but the trace-level attributes it propagates (session, user, tags, name, and a workflow run's `configurable` values such as `workflow_id` / `owner_user_id`, which LangGraph copies into run metadata) go as they are. Only ids belong there — never put content into run metadata.
- **Langfuse configured but down logs export warnings.** The run is unaffected; the background exporter logs each batch it could not deliver (locally: Langfuse stopped while the keys exist).
- **A reasoning model's reasoning shows as its summary.** OpenAI returns the reasoning only encrypted ("Thinking (redacted)" in Langfuse); deep agents ask for its summary (`REASONING_SUMMARY`), which the trace then shows beside it. `REASONING_SUMMARY=off` leaves just the encrypted item.
- **Images in a traced run are not uploaded.** The SDK tries to upload base64 media to Langfuse's media store, which the self-hosted stack does not configure; the trace keeps a reference and the SDK logs the failed upload in its background thread. The run is unaffected.
- **`agents` suppresses uvloop cancellation noise.** The event-loop exception handler swallows `CancelledError`/`BrokenPipeError`/`ConnectionResetError` (normal on client disconnect mid-stream) and only logs genuine `event_loop_exception`s.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Logging setup (bridge) | [magenticx/dialogue_bridge/core/logging/config.py](../../magenticx/dialogue_bridge/core/logging/config.py) | `configure_logging`, queue handler |
| Event API | [magenticx/dialogue_bridge/core/logging/events.py](../../magenticx/dialogue_bridge/core/logging/events.py) | `EventLogger`, `get_logger`, `log_event` |
| Request context | [magenticx/dialogue_bridge/core/logging/context.py](../../magenticx/dialogue_bridge/core/logging/context.py) | `set_context` / `get_context` / `clear_context` |
| Request middleware | [magenticx/dialogue_bridge/core/logging/middleware.py](../../magenticx/dialogue_bridge/core/logging/middleware.py) | `RequestLoggingMiddleware`, `duration_ms` |
| Context binding | [magenticx/dialogue_bridge/core/logging/filters.py](../../magenticx/dialogue_bridge/core/logging/filters.py) | `RequestContextFilter.filter` |
| Formatters | [magenticx/dialogue_bridge/core/logging/formatters.py](../../magenticx/dialogue_bridge/core/logging/formatters.py) | `JsonFormatter`, `ConsoleFormatter` |
| Redaction | [magenticx/dialogue_bridge/core/logging/redaction.py](../../magenticx/dialogue_bridge/core/logging/redaction.py) | `sanitize_for_logging`, `_stable_hash`, drop set, `_SENSITIVE_FIELD_NAMES`, `scrub_secret_values` |
| DB operation timing | [magenticx/dialogue_bridge/core/logging/operations.py](../../magenticx/dialogue_bridge/core/logging/operations.py) | `logged_db_operation`, `elapsed_ms` |
| Stream metrics | [magenticx/dialogue_bridge/core/logging/stream_metrics.py](../../magenticx/dialogue_bridge/core/logging/stream_metrics.py) | `StreamMetrics`, `first_byte_latency_ms` |
| Cross-service headers | [magenticx/dialogue_bridge/core/security/internal_trust.py](../../magenticx/dialogue_bridge/core/security/internal_trust.py) | `internal_service_headers` (X-Request-ID injection) |
| agents run-lifecycle logs | [magenticx/agents/router/inference.py](../../magenticx/agents/router/inference.py) | `agent_stream_*`, mcp + checkpoint events |
| agents redaction | [magenticx/agents/core/logging/redaction.py](../../magenticx/agents/core/logging/redaction.py) | drop set, `_harden_redaction_secret` (settings) |
| rag redaction (Phase 1) | [magenticx/rag_service/core/logging/redaction.py](../../magenticx/rag_service/core/logging/redaction.py) | ported sanitizer |
| rag retrieval/SQL logging | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | `retrieval_*`, `sql_query_*`, `duration_ms` |
| Redaction secret (all) | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `LoggingSettings.redaction_secret` |
| Redaction key unwrap (identical copy per service) | [magenticx/dialogue_bridge/core/vendors/keys/unwrap.py](../../magenticx/dialogue_bridge/core/vendors/keys/unwrap.py), [agents](../../magenticx/agents/core/vendors/keys/unwrap.py), [rag_service](../../magenticx/rag_service/core/vendors/keys/unwrap.py) | `unwrap_secret("LOG_REDACTION_SECRET", purpose="log_redaction_key", …)`; logs `kms_secret_unwrap_retry` / `kms_secret_unwrap_failed` / `kms_secret_unwrapped` |
| Deploy + secret wiring | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) | `deploy.update_config`, `LOG_REDACTION_SECRET_WRAPPED` / `_KMS_KEY_ID` |
| Monitoring project | [monitoring](https://github.com/konstantinosmpouros/monitoring) | layout, local run, Dennis release flow, adding an app |
| Monitoring stack (Denis) | [monitoring/docker-compose-denis.yml](https://github.com/konstantinosmpouros/monitoring/blob/main/docker-compose-denis.yml) | Grafana, Prometheus, Loki, Alloy, cAdvisor, node-exporter, Alertmanager |
| mAgenticX dashboards | [monitoring/grafana/dashboards/magenticx/](https://github.com/konstantinosmpouros/monitoring/tree/main/grafana/dashboards/magenticx) | the **magenticX** folder |
| OrthodoxAI dashboards | [monitoring/grafana/dashboards/orthodoxai/](https://github.com/konstantinosmpouros/monitoring/tree/main/grafana/dashboards/orthodoxai) | the **OrthodoxAI** folder; queries select `stack="orthodoxai"` / `orthodoxai_.*` |
| Langfuse client, mask, per-run config | [magenticx/agents/harness/observability/langfuse.py](../../magenticx/agents/harness/observability/langfuse.py) | `init_langfuse`, `trace_run_config`, `mask`, `shutdown_langfuse` |
| Langfuse settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `LangfuseSettings` |
| Langfuse local wiring | [magenticx/docker-compose.yaml](../../magenticx/docker-compose.yaml) | `langfuse` network, keys from `../../langfuse/secrets` |
| Langfuse project | [langfuse](https://github.com/konstantinosmpouros/langfuse) | the server, `docs/app-integration.md` (the contract) |
| Local discovery configs | [monitoring/local/](https://github.com/konstantinosmpouros/monitoring/tree/main/local) | Compose → Swarm label mapping, silent `alertmanager.yml` |
