# Agents Service — Complete Reference (Replication Guide)

This is an exhaustive, replicate-from-scratch reference for the **`agents`** service (`magenticx/agents/`) — the inference and orchestration layer of mAgenticX. It is written so you can lift the whole service into another project and modify it with full understanding of every moving part. Everything here reflects the current code; the service's `README.md` is the shorter entry point.

**Stack:** Python 3.12 · FastAPI `0.135.3` · uvicorn `0.32.1` · LangGraph `1.2.20` · LangChain `1.4.9` · deepagents `0.7.34` · port **8003** · runs as non-root `1000:1000`.

---

## Table of contents

1. [What the service is & owns](#1-what-the-service-is--owns)
2. [Directory structure (actual)](#2-directory-structure-actual)
3. [Bootstrap & lifecycle (`main.py`)](#3-bootstrap--lifecycle-mainpy)
4. [Configuration (`core/settings.py`)](#4-configuration-coresettingspy)
5. [HTTP API](#5-http-api)
6. [The streaming inference endpoint in depth](#6-the-streaming-inference-endpoint-in-depth)
7. [Runtime engine — base classes](#7-runtime-engine--base-classes)
8. [AG-UI streaming protocol](#8-ag-ui-streaming-protocol)
9. [Agent registry & discovery](#9-agent-registry--discovery)
10. [The built-in agents](#10-the-built-in-agents)
11. [MCP integration & tool attachment](#11-mcp-integration--tool-attachment)
12. [Checkpointer & threading model](#12-checkpointer--threading-model)
13. [Filesystem / workspace model](#13-filesystem--workspace-model)
14. [Skills & memory systems](#14-skills--memory-systems)
15. [Middlewares](#15-middlewares)
16. [Observability (`core/logging/`)](#16-observability-corelogging)
17. [Error handling (`core/error_handling.py`)](#17-error-handling-coreerror_handlingpy)
18. [Security posture](#18-security-posture)
19. [Integration points](#19-integration-points)
20. [Deployment (Docker, TLS, compose)](#20-deployment-docker-tls-compose)
21. [Schemas reference (`schema/`)](#21-schemas-reference-schema)
22. [Replication checklist & sharp edges](#22-replication-checklist--sharp-edges)

---

## 1. What the service is & owns

The agents service is an **internal** microservice. The browser never talks to it — only `dialogue_bridge` (the BFF) does, over an mTLS + shared-secret channel. It owns four concerns:

1. **Agent registry & runtime selection** — discovers agent templates at import, instantiates one per request.
2. **Per-request orchestration & SSE streaming** — runs the agent graph and streams AG-UI events.
3. **Tool discovery & MCP session management** — opens one MCP session per server of the run's MCP access bundle (plan 46), every one through the `mcp_gateway` egress proxy, when MCP is on (both composes set `MCP_GATEWAY_URL=http://mcp_gateway:4750`; empty = off).
4. **Adjacent utility inference** — title/suggestion generation, dictation (STT, with voice mode's language hint), read-aloud (TTS), embeddings (`/embed`, on the caller's key, for the bridge), and the skills/memory management surface.

It does **not** own auth, chat persistence, rate limiting, or CSRF — those live in `dialogue_bridge`.

```mermaid
flowchart LR
    UI[agentic_ui] --> BFF[dialogue_bridge]
    BFF -->|mTLS + proxy secret| AGENTS[agents service :8003]
    AGENTS --> LLM[LLM providers, on the user's own key]
    AGENTS -.->|HTTP CONNECT, TLS end to end, optional| GW[mcp_gateway egress proxy :4750]
    GW -.->|public internet, 443| MCP[remote MCP servers]
    AGENTS -->|durable checkpoints| PG[(agent_runtime DB)]
    AGENTS -->|reverse: memory search| BFF
```

---

## 2. Directory structure (actual)

```text
magenticx/agents/
├── main.py                     app factory, lifespan, /health, router registration
├── Dockerfile · requirements.txt · .dockerignore
├── core/
│   ├── settings.py             Pydantic settings: every env var, two boot validators
│   ├── error_handling.py       HTTP / provider / stream error handlers (the RUN_ERROR frame)
│   ├── http/peers.py           one pooled mTLS httpx client per internal peer (bridge, sandbox runner)
│   ├── http/disconnect.py      while_connected: a recap's model call stops when its caller hangs up
│   ├── logging/                structured logging package
│   ├── security/               internal_trust.py (caller secret, client IP, internal headers), tls.py (outbound mTLS
│   │                           SSLContext), mcp_egress.py (the client through the mcp_gateway proxy: https/443, no redirects)
│   └── vendors/keys/           boot unwrap of the KMS-wrapped keys (oci | azure | file); identical in the bridge
├── harness/                    re-exports nothing: import from the owning subpackage
│   ├── abstractions/           ★ what an agent IS
│   │   ├── base_agent.py       BaseAgent: identity, config validation, tool selection, manifest, streaming, error encoding
│   │   ├── langgraph_agent.py  LangGraphAgent: StateGraph build / compile / astream (stream_mode="custom")
│   │   ├── deep_agent/         DeepAgent (agent.py) assembled from one mixin per part: build, mounts, middleware, tools, prompt, tasks
│   │   ├── subagent_tree.py    sub-agent specs with sub-agents of their own: validation, slots, model overrides
│   │   ├── agent_spec.py       AgentSpec / ModelSpec / SubAgentSpec / ToolRef — the parsed agent.yaml contract
│   │   ├── yaml_agent.py       YamlDeepAgent: one generic deep agent built from an AgentSpec
│   │   └── user_agents.py      user-authored agents: validate, write, read, delete, import, export, versions
│   ├── agent_registry/         definitions and their version history in agent_runtime (store, versions); lookup.py: the import seam
│   ├── agui/                   ★ AG-UI: emitter, events (custom payloads), normalizer, cards (live build / research cards),
│   │                           previews (image thumbnails), keepalive, usage_callback (LangGraph agents' usage)
│   ├── async_tasks/            ★ every sub-agent as a background task (plan 41): runner + launch, execution, settlement, control;
│   │                           store, token, specs, client (the middleware), notification, events, stream_budget, payloads, metrics
│   ├── canvas/                 the canvas agent loop (plan 44): edit, notes, turn, fence
│   ├── checkpointer/           bootstrap (pool + DDL), store (the process-wide saver), fork (copy-on-fork), compaction (plan 34)
│   ├── commands/               slash commands (plan 35): spec, registry, render, policy; builtin/<name>/COMMAND.md
│   ├── conversation_files/     a conversation's files in agent_runtime (plan 36): store, backend, inputs, files, paths, cipher;
│   │                           canvas documents: versions, seen, comments, suggestions, anchors
│   ├── conversions/            fixed pandoc / LibreOffice jobs in the sandbox box: commands, client, reference.docx
│   ├── filesystem/             layout (paths), workspace (mount table + write-deny), middleware, scratch_store + scratch_backend
│   │                           (the default route), sandbox_backend (`execute` through the runner)
│   ├── memory/                 per-(user, agent) memory rows: store (the /memories/ mount), index, template, pool
│   ├── middlewares/            one file per middleware (§15)
│   ├── models/                 ★ every model, on the caller's own key (plan 47): factory, credentials, catalog, facts, slots, spec,
│   │                           effort, errors, side_calls; providers/ (openai, anthropic, google, xai, endpoint over base)
│   ├── observability/          Langfuse traces (opt-in, fail-open)
│   ├── personalization/        personality presets + custom instructions, parsed fail-closed
│   ├── prompt_engineering/     composer (section order), context (PromptContext), local_time (the <context> line), prompts/<section>_prompt.py
│   ├── skill_registry/         store (the BaseStore the skill mounts read), tables/ (one module per group of tables), user_registry
│   │                           (pool, assignments, Add), sections, platform + platform_listing, platform_skills/ (docx, xlsx, pptx, pdf),
│   │                           remote/ (sources allowlist, client, daily sync, fetch — plan 30)
│   ├── sources/                citable sources (plan 42): model, ids, extractors, file_links, store
│   ├── tools/                  one folder per native tool: ask_user, canvas_comments, canvas_suggestions, charts, conversations,
│   │                           create_skill, deep_research, forget, look_back, memory_search, native_web_search, present_artifact, remember, view_image,
│   │                           workflow_builder; registry (builders, attach order), builtins (the roster: group, category, gate
│   │                           defaults), gates, approval_policy (the approval modes), text_args
│   └── workflows/              ★ workflow engine (plans 38, 50): spec, validator, strict, compiler, runner, state, store, events,
│                               templating, rules, context, layout, ssrf, header_secrets, snapshots, testrun, catalog, nodes/<kind>.py
├── router/                     one thin file per resource (§5)
├── schema/                     one module per concept, re-exported by __init__.py (§21)
├── utils/                      endpoint logic and shared helpers
│   ├── agents.py               discovery, AGENT_REGISTRY, per-user agent cache, trial definitions
│   ├── mcp_sessions.py         open_mcp_sessions: one session per server of a run's bundle; the warm pool; _LiveSession
│   ├── mcp_items.py            what a connector's call is about, read for the approval card (§11)
│   ├── mcp_approvals.py        a server's own approval question (Google's) put to the user (§11)
│   ├── mcp_access.py · mcp_hygiene.py · mcp_images.py · mcp_tools.py   the bundle · tool-list rules · image results · tool keys
│   ├── canvas_turn.py · documents.py · document_*.py · file_branch.py · conversation_files.py · conversation_sources.py
│   ├── async_tasks.py          what /ap and /tasks do
│   ├── workflows.py            what the workflow routes do; the agent-draft sweep
│   ├── agent_tools.py · providers.py · embeddings.py · declarative.py   the Tools tab · key test · /embed · manifest + prompt from a spec
│   ├── title.py · suggestions.py · prompts.py   side calls and prompt normalisation
│   ├── speech.py · realtime_speaker.py          read-aloud · voice mode's realtime reader
│   ├── checkpointer.py · compaction.py · hitl_resume.py   commit marker, release · manual compaction · /resume's Command
│   └── account_purge.py · data_export.py        account deletion · data export
├── langgraph_agents/           discovery namespace for LangGraph agents — holds none today
└── deep_agents/                omni_agent/ · deep_research/ (hidden, plan 06) · workflow_builder/ (hidden, plan 50 R10)
```

---

## 3. Bootstrap & lifecycle (`main.py`)

`main.py`: an import-time `sys.path.append(PACKAGE_ROOT)` makes absolute imports (`from core.settings import settings`) resolve under `uvicorn main:app`. Logging is configured **at import** (`configure_logging()`).

**Event-loop exception handler** — `_make_loop_exception_handler` installs a loop handler that swallows client-disconnect noise (`CancelledError`, `BrokenPipeError`, `ConnectionResetError`) and a specific uvloop+langgraph `TypeError`, logging everything else and chaining to the previous handler.

**Lifespan** — `_lifespan`, in strict order:
1. Install the loop exception handler.
2. `init_langfuse()` — agent traces, a no-op without `LANGFUSE_BASE_URL` + keys; a client that cannot start leaves tracing off, never the service. Then `open_peer_pools()` (`core/http/peers.py`) — the pooled clients to the internal peers (§18).
3. `await init_durable_checkpointer(app)` (`harness/checkpointer/bootstrap.py`) — **fail fast/loud** if `agent_runtime` is unreachable.
4. **Background tasks** (plan 41): `AsyncTaskStore(pool).setup()` (gated on `AGENT_RUNTIME_SETUP_ON_STARTUP`), a `TaskRunner` set as the process runner, then `task_runner.recover()` — runs a restart cut settle as errors and their parents are told.
5. **Model catalogue** (plan 47): `CatalogStore(pool).setup()` (DDL of `model_catalog`, gated the same way), `load_catalog()` reads every row into memory, then the **refresh task** (`run_model_catalog_refresh_loop`, `harness/models/catalog.py`) fetches models.dev at once on an empty table (else after `MODEL_CATALOG_INITIAL_DELAY_SECONDS`), then daily ± 10 %. Off with `MODEL_CATALOG_REFRESH_ENABLED=false`.
6. Spawn the **remote-skill sync task** (`run_remote_skill_sync_loop`, `harness/skill_registry/remote/sync.py`) — indexes the allowlisted skill sources into `agent_runtime` ~2 min after boot, then daily, under an advisory lock. Returns at once when `REMOTE_SKILLS_ENABLED=false`. See [remote-skills](../flows/remote-skills.md).
7. Spawn the **agent-draft sweep** (`run_agent_draft_sweep_loop`, `utils/workflows.py`, plan 50 R10) — deletes the Workflow builder's unsaved drafts older than 30 days, 10 min after boot and then daily.
8. `yield`.
9. Shutdown: `task_runner.shutdown()` → cancel the catalogue, remote-skill sync and draft-sweep tasks → `close_mcp_pool()` → `close_peer_pools()` → `pool.close()` → `shutdown_langfuse()` (off the loop, flushes queued spans) → restore loop handler → `shutdown_logging()`.

**Durable checkpointer init** — `init_durable_checkpointer` (`harness/checkpointer/bootstrap.py`):
- Does **not** create the database: `agent_runtime` must already exist, made by the one-shot `setup` job ([magenticx/setup/](../../magenticx/setup/)), which also makes the agents' role `agents_app` its owner. That role may not create databases or reach the `postgres` maintenance DB.
- Mirrors `LANGGRAPH_STRICT_MSGPACK` into `os.environ` (the lib reads it from env).
- Opens `AsyncConnectionPool(conninfo=…, min/max/idle/timeout from settings, open=False, check=AsyncConnectionPool.check_connection)` with `conn_kwargs={autocommit:True, row_factory:dict_row, prepare_threshold:None, keepalives:1, keepalives_idle:300, keepalives_interval:30, keepalives_count:3}` (pgbouncer-safe), then `pool.open()` + `pool.wait()`. Stored at `app.state.checkpointer_pool`. The `check=` checkout health-check plus TCP keepalives exist because the Swarm overlay on Dennis drops TCP flows idle ~15 min — without them the `min_size` baseline connections go half-dead overnight and the first morning checkpoint op fails once with `SSL SYSCALL error: EOF detected`.
- **AES at-rest encryption**: `build_checkpoint_serde(settings.checkpointer.aes_key)` — if the key is set → `EncryptedSerializer.from_pycryptodome_aes(key=<its UTF-8 bytes>)`; else `serde=None`. The key is passed directly and is **never** put in `os.environ` (plan 48). It resolves from `LANGGRAPH_AES_KEY_WRAPPED` (KMS ciphertext, unwrapped at boot) → `LANGGRAPH_AES_KEY_FILE` → `LANGGRAPH_AES_KEY`.
- **DDL** (gated on `setup_on_startup`): `AsyncPostgresSaver(conn).setup()` under `pg_advisory_lock(hashtext('langgraph_setup'))` (serializes multi-replica `CREATE INDEX CONCURRENTLY`).
- Wires the process-wide saver: `set_checkpointer(AsyncPostgresSaver(pool[, serde]))`.
- **Workflow tables**: `WorkflowStore(pool).setup()` runs the idempotent DDL of `workflow_definitions`, `workflow_versions`, `workflow_persisted_state` (no alembic chain in `agent_runtime`; every column the code reads is asserted with `ADD COLUMN IF NOT EXISTS`).

**App** — `app = FastAPI(lifespan=_lifespan, title="Agents Service")` (`main.py`), `register_exception_handlers(app)`, `app.add_middleware(RequestLoggingMiddleware)`.

**Health** — `GET /health`, `include_in_schema=False`, **no auth**, `{"status":"ok"}`.

**Routers** — 23 routers included **with no prefix and no tags**, so paths in each router file are final: `account`, `agent_protocol`, `agent_tools`, `catalog`, `commands`, `conversation_files`, `conversation_sources`, `documents`, `document_comments`, `document_export`, `document_suggestions`, `embeddings`, `export`, `generation`, `inference`, `mcp`, `memories`, `providers`, `skills`, `tasks`, `user_agents`, `voice`, `workflows`.

**Checkpointer accessor** — `harness/checkpointer/store.py` holds the module-global saver; `get_checkpointer()` raises if unset, `has_checkpointer_initialized()` is a cheap probe. Kept separate from `main` so agent classes never import `main` (avoids a cycle); typed `Any` so importing it doesn't pull the heavy libs.

---

## 4. Configuration (`core/settings.py`)

Shared config: `SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)`. Singleton `settings = Settings()`.

**Helpers:** `_resolve_file_backed_secret(*names)` reads `<NAME>_FILE` (raises on unreadable) else `<NAME>` env; `_parse_csv`; `_normalize_slug`; `_resolve_optional_key` (a Langfuse key, `""` when unreadable).

Settings groups (env alias → default; the full per-variable reference is [configuration](../architecture/configuration.md)):

- **AppSettings** — `LOG_SERVICE_NAME`→`agents`, `APP_ENV`/`ENV`→`development`, `APP_VERSION`/`IMAGE_TAG`→`unknown`.
- **No model key.** There is no platform provider key: every model call (chat, side, voice, `/embed`) runs on the caller's key from `X-Provider-Credentials`.
- **McpSettings** — `MCP_GATEWAY_URL`→`""` (the `mcp_gateway` egress proxy, `http://mcp_gateway:4750` in both composes; **empty = MCP off**, no MCP connection at all), `MCP_CONNECT_TIMEOUT_SECONDS`→10 (0 < x ≤ 120; per server session: connect + MCP handshake + tool listing), `MCP_READ_TIMEOUT_SECONDS`→300 (0 < x ≤ 1800; one MCP response or SSE event). Property `enabled` (`bool(mcp_gateway_url.strip())`, the one "is MCP on" check). There are no MCP server URLs or platform MCP keys here: every server and its credentials come from the run's access bundle (§11).
- **TlsSettings** — `INTERNAL_CA_CERT_PATH` (str), `INTERNAL_CLIENT_CERT_PATH`/`INTERNAL_CLIENT_KEY_PATH` (**SecretStr** — paths hidden from repr).
- **CheckpointerSettings** — `AGENT_RUNTIME_DATABASE_URL`→`postgresql://admin:admin@chat_postgres:5432/agent_runtime` (**raw psycopg conninfo**, NOT `+asyncpg`), pool min/max/idle/timeout (2/20/300/30.0), `AGENT_RUNTIME_SETUP_ON_STARTUP`→True, `LANGGRAPH_STRICT_MSGPACK`→True (CVE-2025-64439 mitigation — leave on), `aes_key` (SecretStr, empty=off; validator `_load_aes_key`: `LANGGRAPH_AES_KEY_WRAPPED` via `unwrap.unwrap_secret` → `LANGGRAPH_AES_KEY_FILE` → `LANGGRAPH_AES_KEY`). Validator `_inject_password_and_tls` splices a file-backed password into a password-less URL and appends `sslmode=verify-full&sslrootcert=<ca>` when `INTERNAL_CA_CERT_PATH` set.
- **ProxySettings** — `TRUSTED_PROXY_HEADER_NAME`→`X-Internal-Proxy-Secret`, `INTERNAL_SERVICE_SECRET` → `internal_service_secret` (SecretStr, file-backed via `INTERNAL_SERVICE_SECRET_FILE`). `TRUSTED_PROXY_SECRET` is not read.
- **LoggingSettings** — `LOG_LEVEL`→INFO, `LOG_FORMAT`→console, `LOG_TIMEZONE`/`TZ`→Europe/Athens, `LOG_REDACTION_SECRET`/`SESSION_TOKEN_SECRET` (SecretStr).
- **AgentRegistrySettings** — `DISABLED_AGENT_SLUGS`→() (CSV, normalized, deduped); `DEFAULT_AGENT_MODEL`→`openai:gpt-6-luna` (only what the builder and a workflow LLM node preselect). Which models exist and what they can do is the model catalogue.
- **ModelCatalogSettings** (plan 47 §3.10) — `MODEL_CATALOG_REFRESH_ENABLED`→true, `MODEL_CATALOG_SOURCE_URL`→`https://models.dev/api.json`, `MODEL_CATALOG_REFRESH_HOURS`→24, `MODEL_CATALOG_INITIAL_DELAY_SECONDS`→60, `MODEL_CATALOG_TIMEOUT_SECONDS`→30, `MODEL_CATALOG_MAX_BYTES`→32 MiB; `MODEL_OVERRIDES` (JSON `{spec: {name?, kind?, dimensions?, context_window?, max_output?, reasoning?, effort_levels?, default_effort?, tool_calling?, inputs?, release_date?, temperature?, hidden?}}`, the only hand-written facts); `LLM_ENDPOINTS` (JSON list of `{id, name, base_url, needs_key, models: {id: facts}}`, admin-defined OpenAI-compatible endpoints, provider id `endpoint:<id>`; a model may declare `kind: "embedding"` + `dimensions`); `MODEL_REQUEST_TIMEOUT_SECONDS`→600 and `MODEL_MAX_RETRIES`→2 on every built model; `PROVIDER_VALIDATE_TIMEOUT_SECONDS`→10; `EMBED_TIMEOUT_SECONDS`→60.
- **RuntimeModelsSettings** — `OPENAI_STT_MODEL`→`gpt-transcribe` (takes `languages`), `REALTIME_SUPPORTED_VOICES`→frozenset of 10 voices (read-aloud and the realtime reader), `REALTIME_SPEAKER_MODEL`→`gpt-realtime-2.1-mini` with `_WS_URL` (read aloud), `_URL` (voice mode's WebRTC offer), `_TIMEOUT_SECONDS` (20), `_MAX_OUTPUT_TOKENS` (4096) and `_INSTRUCTIONS`.
- **GenerationSettings** — title candidate count/min/max-len/temp/tokens (4/3/120/1.0/1024), suggestion count/max-len/temp/tokens (10/160/0.8/2048), `SIDE_CALL_TIMEOUT_SECONDS`→30.
- **DeepAgentsSettings** — `OmniDeepAgentSettings`: `OMNI_MAIN_MODEL`, `OMNI_RESEARCHER_MODEL`, `OMNI_WRITER_MODEL`→`openai:gpt-6-luna`.
- **ModelProfileSettings** — `REASONING_SUMMARY`→`auto` (`concise` / `detailed` / `off`): the length of the reasoning summary OpenAI reasoning models are asked for (`providers/openai.py::reasoning_summary_kwargs`).
- **FilesystemSettings** — `MAGENTICX_GLOBAL_ROOT`→`/var/magenticx/global`, `PLATFORM_SKILLS_ROOT` (in the image) and `PLATFORM_SKILLS_ENABLED`→true, `VIEW_IMAGE_MAX_BYTES`→10 MiB, `TOOL_RESULT_INLINE_IMAGES`→4, `OUTPUT_MAX_FILE_BYTES`→25 MiB, `OUTPUT_MAX_FILES`→20, `MEMORY_MAX_ENTRIES`→60; the sandbox: `SANDBOX_EXECUTION_ENABLED`→false, `SANDBOX_RUNNER_URL`→`""` (both needed: `sandbox_execution_active`), `SANDBOX_RUNNER_TIMEOUT_SECONDS`→330, `SANDBOX_RUNNER_CONNECT_TIMEOUT_SECONDS`→10, `SANDBOX_CONVERSION_TIMEOUT_SECONDS`→60.
- **ConversationFilesSettings** — `CONVERSATION_FILE_MAX_BYTES`→100 MiB, `CONVERSATION_INPUT_CACHE_BYTES`→128 MiB.
- **RemoteSkillsSettings** — `REMOTE_SKILLS_ENABLED`→true (the kill switch), `REMOTE_SKILLS_SYNC_INTERVAL_HOURS`→24, `REMOTE_SKILLS_SYNC_INITIAL_DELAY_SECONDS`→120, `REMOTE_SKILLS_FETCH_CONCURRENCY`→8, connect / read / add timeouts 10 / 30 / 60 s. The sources themselves are in code.
- **AguiSettings** — `AGUI_IMAGE_PREVIEW_MAX_EDGE`→512, `_MAX_BYTES`→49152, `_MAX_COUNT`→24: the thumbnails a tool result's event carries.
- **RedisSettings** — `REDIS_URL`→`redis://redis:6379/0`, `REDIS_PASSWORD(_FILE)`: the background-task streams, the steering doorbell and the live approval mode.
- **AsyncTasksSettings** (plan 41) — `ASYNC_TASKS_*`: `MAX_ACTIVE_PER_USER`→16, `MAX_CHILDREN_PER_TASK`→8, `RUN_TIMEOUT_SECONDS`→1800, `MAX_RUNS_PER_TASK`→50, `LAUNCH_TOKEN_TTL_SECONDS`→7200, `LAUNCH_SECRET(_WRAPPED / _FILE)`, the stream limits (see [async-subagents](../flows/async-subagents.md)).
- **SteeringSettings** — `STEERING_ENABLED`→true, `STEERING_CLAIM_TIMEOUT_SECONDS`→3.
- **ResearchSettings** (plan 06) — `RESEARCH_MAX_SOURCES`→50, `RESEARCH_MAX_TOOL_CALLS`→120, `RESEARCH_MAX_SECONDS`→900, `RESEARCH_MAX_OUTPUT_TOKENS`→120000: ceilings over both research modes.
- **LangfuseSettings** — `LANGFUSE_BASE_URL`→`""` + both keys (file-backed), `LANGFUSE_SAMPLE_RATE`→1.0, `LANGFUSE_TIMEOUT_SECONDS`→5; an unreadable key file turns tracing off instead of failing the boot.
- **SummarizationSettings** — `SUMMARIZATION_TRIGGER_FRACTION`→0.95, `SUMMARIZATION_KEEP_FRACTION`→0.30, `SUMMARIZATION_TRIGGER_TOKENS`→200000, `SUMMARIZATION_KEEP_MESSAGES`→20, `SUMMARIZATION_MANUAL_MIN_FRACTION`→0.05 (plan 34; every compaction cuts at the latest question and the summary reads all it folds).
- **RateLimitRetrySettings** — `MODEL_RATE_LIMIT_RETRY_ATTEMPTS`→4 (1–10, attempts in all), `MODEL_RATE_LIMIT_RETRY_DELAY_SECONDS`→15.0, `MODEL_RATE_LIMIT_RETRY_MAX_DELAY_SECONDS`→120.0 — `RetryOnRateLimitMiddleware`'s wait between retries of a 429'd model call (a larger `Retry-After` wins, capped).
- **BridgeSettings** — `DIALOGUE_BRIDGE_URL`→`https://dialogue_bridge:8002`, `BRIDGE_MEMORY_SEARCH_PATH`→`/v1/internal/memory/search`, `BRIDGE_CREDENTIALS_PATH`→`/v1/internal/credentials` (a background run's MCP access bundle, plan 46), `BRIDGE_CONVERSATIONS_PATH`→`/v1/internal/conversations` (the uploads), `BRIDGE_AGENT_COMMAND_START_PATH`→`/v1/internal/agent-commands/start` (a research's start counted), timeouts; one `*_url` property each.

**Two boot validators** on the top-level `Settings`:
- `_require_proxy_secret` — **raises and refuses to start** if `INTERNAL_SERVICE_SECRET` is empty.
- `_harden_redaction_secret` — if the redaction secret is still the default sentinel, replaces it with a random per-process key (`secrets.token_hex(32)`).

---

## 5. HTTP API

Every endpoint below carries `dependencies=[Depends(require_internal_caller)]` (validates the `X-Internal-Proxy-Secret` header via `secrets.compare_digest`; 403 otherwise). No rate limiting, auth, or CSRF anywhere — those are the bridge's job. `/health` is the only unauthenticated route.

**Provider keys (plan 47).** Every model-backed route — `/agents/{slug}/stream`, `/resume`, `/compact`, `/compact/undo` (it builds the graph), `/titles/generate`, `/suggestions/generate`, `/side-questions/answer`, `/dictate/transcribe`, `/speech/read-aloud`, `/providers/{id}/validate` — reads `X-Provider-Credentials` (`{"<provider id>": "<key>"}`, only the call's active providers; `{"endpoint:<id>": ""}` for a keyless admin endpoint) with `require_provider_credentials`: absent or `{}` → `428 {"detail": {"code": "provider_key_missing"}}`, malformed → `422 provider_credentials_invalid` (never echoing it). The keys are bound to a contextvar for the request, captured by the agent at construction (`BaseAgent.credentials`) and never put in the config, context, checkpoint, task rows or logs. A stream / resume whose tree needs a provider the header lacks (an override included) → `428` with `providers` before anything runs. A provider 401/403 → `401 {"detail": {"code": "provider_key_invalid", "provider"}}` on a route, or a `RUN_ERROR` frame with `code` + `provider` mid-stream. `/workflows/runs/stream` binds the header without requiring it (only its LLM steps need a key). `/embed` takes only the embedding model's provider.

| # | Method | Path | Router | Request | Response | Code |
|---|--------|------|--------|---------|----------|------|
| 1 | GET | `/agents` | catalog | — | `List[AgentManifest]` | 200 |
| 2 | GET | `/catalog/models` | catalog | — | `List[CatalogModel{spec, provider, model, name, kind, dimensions, context_window, max_output, reasoning, effort_levels, default_effort, tool_calling, inputs, release_date, price, offered, sources, fetched_at}]` — every catalogue row (plan 47 §5) | 200 |
| 2′ | POST | `/catalog/models/refresh` | catalog | — | `{updated, skipped, failed}` — the models.dev refresh, now; a failure keeps every row | 200 |
| 2″ | POST | `/providers/{provider_id}/validate` | providers | key in `X-Provider-Credentials` | `{valid, reason: ok \| auth \| refused \| unreachable, models[], facts, message}` — the provider's own list (`PROVIDER_VALIDATE_TIMEOUT_SECONDS`, 10 s), ids unfiltered; `message` is the provider's own text on `auth` / `refused` (≤ 300 chars, the key scrubbed); the facts it gives are stored as the catalogue's `provider` layer, except a custom server's, returned as `facts` instead (`utils/providers.py::check_provider_key`) | 200 (404 unknown provider, 428 no key) |
| 2a | GET | `/agents/{uid}/{slug}/model` | agent_tools | — | `AgentModelResponse{agentSlug, model, efforts[], defaultEffort}` — the agent's main model and the reasoning efforts the composer may offer, from the catalogue (`efforts` empty for a LangGraph agent or a model with none) | 200 (404 unknown agent) |
| 2b | GET | `/agents/{uid}/{slug}/model-slots` | agent_tools | — | `[{slot, label, default_spec}]` — `main` and every sub-agent path (`researcher/checker`, names joined by `/`), before any override | 200 (404 unknown agent) |
| 3 | POST | `/embed` | embeddings | `EmbedRequest{texts, model}`, key in `X-Provider-Credentials` | `EmbedResponse{embeddings, model, dimensions}` | 200 (428 `provider_key_missing`, 422 `embedding_model_unsupported`, 401 `provider_key_invalid`) |
| 4 | POST | `/titles/generate` | generation | `TitleRequest` | `ConversationTitle` | 200 (204 no key for `model`'s provider, 422 unknown model, 428, 401) |
| 5 | POST | `/suggestions/generate` | generation | `SuggestionsRequest` | `ConversationSuggestions` | 200 (204 no key for `model`'s provider, 422 unknown model, 428, 401) |
| 5b | POST | `/side-questions/answer` | generation | `SideQuestionRequest` | `SideAnswer` | 200 (204 no key for `model`'s provider, 422 unknown model, 428, 401) |
| 6 | POST | `/agents/{agent_slug}/stream` | inference | `Request` | SSE `text/event-stream` | 200 |
| 7 | POST | `/agents/{agent_slug}/resume` | inference | `AgentResumeRequest` | SSE `text/event-stream` | 200 |
| 7a | POST | `/agents/{agent_slug}/compact` | inference | `CompactRequest{config, thread_id, expected_checkpoint_id}` | `CompactResponse{status: compacted \| nothing_to_compact \| unsupported, checkpoint_id, tokens_before, tokens_after, freed, window, summarized_messages, kept_messages, summary, model, usage}` (see [context-compaction](../flows/context-compaction.md)) | 200 (404, 409, 428, 503) |
| 7b | POST | `/agents/{agent_slug}/compact/undo` | inference | `UndoCompactionRequest` | `UndoCompactionResponse` — the state from before a manual compaction that is still the head | 200 (404, 409, 428, 503) |
| 8 | GET | `/users/{uid}/conversations/{cid}/files?paths=` | conversation_files | — | `ReadOutputFilesResponse` — presented `/conversation/output/` files, base64 (≤ `OUTPUT_MAX_FILES`, each ≤ `OUTPUT_MAX_FILE_BYTES`, else `missing`) | 200 (422 too many) |
| 9 | POST | `/users/{uid}/conversations/{cid}/reap` | conversation_files | `ReapConversationRequest` | — the conversation's checkpoint threads, every file, document version and source (by conversation id) | 204 (503 → the bridge's outbox retries) |
| 9a | POST | `/users/{uid}/conversations/{cid}/files/copy` | conversation_files | `CopyConversationFilesRequest` | `CopyConversationFilesResponse` — a fork's file rows and canvas document versions (no bytes copied) | 200 |
| 9a′ | GET | `/users/{uid}/conversations/{cid}/documents?limit=` | documents | — | `DocumentListResponse{documents: [{path, name, version, author, updated_at, size_bytes}]}` — each canvas document at its latest version, newest first (≤ `limit`, 1–200, default 100; plan 44) | 200 |
| 9a″ | GET | `/users/{uid}/conversations/{cid}/documents/latest?path=` | documents | — | `DocumentVersionContent{path, name, version, author, base_version, created_at, size_bytes, content}`. A `.md` file with no versions yet is recorded as v1 (author `agent`) first | 200 (404 neither versions nor file; 422 not a `.md` under `/conversation/output/`) |
| 9a‴ | GET | `/users/{uid}/conversations/{cid}/documents/versions?path=&limit=` | documents | — | `DocumentVersionsResponse{path, versions: [{version, author, base_version, created_at, size_bytes}]}` — newest first, no text | 200 (422) |
| 9a⁗ | GET | `/users/{uid}/conversations/{cid}/documents/versions/{n}?path=` | documents | — | `DocumentVersionContent` for version `n` | 200 (404, 422) |
| 9a⁵ | POST | `/users/{uid}/conversations/{cid}/documents/versions` | documents | `SaveDocumentVersionRequest{path, base_version ≥ 1, content}` | `SaveDocumentVersionResponse{path, version, created_at}` — author `user`; the text also replaces the `conversation_files` row, so the agent reads the latest version. Serialised per (conversation, path) by an advisory lock | 201 (409 `{"detail": {code: "stale_base", message, current_version, current_content}}`; 422 path, or content over 1 MiB UTF-8; 404) |
| 9a⁶ | POST | `/users/{uid}/conversations/{cid}/documents/capture` | documents | `CaptureDocumentsRequest{paths (≤ 50), source_run_id?}` | `CaptureDocumentsResponse{captured: [{path, version, created}]}` — the run-end call: each eligible path's current file becomes an `agent` version if its bytes differ from the latest (same bytes → `created: false`); ineligible or missing paths, and files over 1 MiB, are skipped. Since 4.3 it also checks every document the conversation already has (`document_paths`, ≤ 50) — an Ask agent edit is an `edit_file`, not a new presentation — and lists one of those only when it `created` a version; then `DocumentSeenStore.advance_after_run` moves the seen markers over the agent's own versions (fail-open). The bridge calls it after any run of a conversation that has a document | 200 |
| 9a⁷ | GET | `/users/{uid}/conversations/{cid}/documents/comments?path=` | document_comments | — | `DocumentCommentsResponse{comments: [DocumentCommentOut{id, path, version, parent_id, anchor{quote, prefix, suffix} \| null, body, author, status, resolved_by, resolution_note, created_at, updated_at}]}` — threads and replies, resolved too, oldest first (≤ 200 × 51); decrypted (plan 44 4.4) | 200 (422 path) |
| 9a⁸ | POST | `/users/{uid}/conversations/{cid}/documents/comments` | document_comments | `CreateCommentRequest{path, version ≥ 1, anchor?{quote 1–2000, prefix ≤ 200, suffix ≤ 200}, body 1–4000, parent_id?}` | `DocumentCommentOut`, author `user`; a thread (`anchor`, no `parent_id`) is `open`. Serialised per (conversation, path) by an advisory lock, so the limits hold | 201 (404 the version or the reply's thread is not in the conversation; 422 shape, or `{"detail": {code: "invalid_comment" \| "thread_limit" \| "reply_limit", message}}` — 200 threads per document, 50 replies per thread, one level) |
| 9a⁸ᵇ | GET | `/users/{uid}/conversations/{cid}/documents/comments/{comment_id}` | document_comments | — | `DocumentCommentOut` — one comment of the conversation (plan 44 v2: the bridge's check that a comment-started canvas edit names an open thread on its document) | 200 (404 not in this conversation; 422 not a UUID) |
| 9a⁹ | PATCH | `/users/{uid}/conversations/{cid}/documents/comments/{comment_id}` | document_comments | `UpdateCommentRequest{status?: open \| resolved, body?}` (one at least) | `DocumentCommentOut`; resolving sets `resolved_by: user`, reopening clears it and the note; `status` only on a thread, `body` only on a `user` comment | 200 (404; 422 `invalid_comment`) |
| 9a¹⁰ | DELETE | `/users/{uid}/conversations/{cid}/documents/comments/{comment_id}` | document_comments | — | — the comment and, for a thread, its replies; `user` comments only | 204 (404; 422 `invalid_comment`) |
| 9a¹¹ | GET | `/users/{uid}/conversations/{cid}/documents/suggestion?path=` | document_suggestions | — | `DocumentSuggestionOut{path, base_version, content, updated_at}` — the document's pending suggestion set (Suggesting mode, plan 44 4.6): the proposed full text on the version it was made on, decrypted | 200 (404 `{"detail": {code: "no_suggestion", message}}` when none; 422 path) |
| 9a¹² | PUT | `/users/{uid}/conversations/{cid}/documents/suggestion` | document_suggestions | `PutDocumentSuggestionRequest{path, base_version ≥ 1, content ≤ 1 MiB}` (unknown fields 422) | `DocumentSuggestionOut` — an upsert of the one set per document; a `content` equal to the base version's text deletes the set instead. Never writes a version | 200 (204 cleared; 404 the base version is not the conversation's document's; 422 path / over 1 MiB) |
| 9a¹³ | DELETE | `/users/{uid}/conversations/{cid}/documents/suggestion?path=` | document_suggestions | — | — drops the set (reject all, or after an accept was saved as a version) | 204 idempotent (422 path) |
| 9a¹¹ | POST | `/users/{uid}/conversations/{cid}/documents/export` | document_export | `ExportDocumentRequest{path, version? ≥ 1, format: docx \| pdf \| md}` | the file (not JSON): `md` the stored text (`text/markdown; charset=utf-8`), `docx` / `pdf` made in the sandbox box by the fixed pandoc (→ LibreOffice) job of `harness/conversions` (`platform-export`, no approval, `SANDBOX_CONVERSION_TIMEOUT_SECONDS` 60); headers `X-Export-Filename` (percent-encoded UTF-8 `<first H1 or file name>.<ext>`) and `X-Document-Version`. Only when `sandbox_execution_active` (plan 44 4.5) | 200 (404 no document / version; 422 path, format; 503 `sandbox_unavailable` — off, no runner, runner down / busy; 504 `conversion_timeout`; 502 `conversion_failed`) |
| 9a¹² | POST | `/users/{uid}/conversations/{cid}/office-preview?extension=` | document_export | the raw file (≤ 20 MiB); `extension` ∈ docx, xlsx, pptx, odt, ods, odp | `application/pdf` — LibreOffice headless in the box (`platform-preview`). Stateless: the bridge caches the PDF beside the attachment (plan 44 4.5) | 200 (413; 422 empty body or other extension; 503 / 504 / 502 as above) |
| 9b | GET | `/users/{uid}/conversations/{cid}/sources` | conversation_sources | — | `ConversationSourcesResponse{sources: [{id, url, title, snippet, tool}]}` — newest first, ≤ 500 (plan 42) | 200 |
| 9b′ | POST | `/users/{uid}/conversations/{cid}/sources` | conversation_sources | `InsertConversationSourcesRequest{sources: [Source]}` — each a full `Source` (http(s) only, capped, unknown keys refused), ≤ 500 or 422 | — upserts them for the conversation; a source whose id is not its URL's (`id_matches_url`) is dropped alone. The bridge gives a conversation continued from a share link the snapshot's frozen sources (plan 42) | 204 |
| 9c | POST | `/users/{uid}/conversations/{cid}/sources/copy` | conversation_sources | `CopyConversationSourcesRequest{target_conversation_id}` | — a fork gets the source conversation's sources (ids it already has are kept) | 204 |
| 9d | DELETE | `/users/{uid}/conversations/{cid}/sources` | conversation_sources | — | — every source of the conversation (idempotent) | 204 |
| 10 | GET | `/agents/{slug}/users/{uid}/memories` | memories | — | `List[MemoryEntry]` | 200 |
| 11 | GET | `/agents/{slug}/users/{uid}/memories/{name}` | memories | — | `MemoryDetail` | 200 |
| 12 | DELETE | `/agents/{slug}/users/{uid}/memories/{name}` | memories | — | — | 204 |
| 13 | GET | `/skills/catalogue/search` | skills | `q`, `source`, `limit` ≤ 50, `offset` (query) | `CatalogueSearchPage` | 200 |
| 13a | GET | `/skills/catalogue/{source_id}/{skill_id}` | skills | — | `CatalogueSkillDetail` — the search row plus `content` (the whole `SKILL.md`) and `files` (capped like the platform detail: text ≤ 256 KB inline, ≤ 500 files, ≤ 2 MB of text, binaries by path + size). Read-only, adds nothing: served from the shared copy at the catalogue's content ref, downloaded and verified exactly as an Add would on the first open and then kept (see [remote-skills § Inspect before Add](../flows/remote-skills.md#phase-35--inspect-before-add)) | 200 (404 unknown / refused / withdrawn / source off the allowlist; 422 bad id or failed verification; 502 source unreachable; 503 remote skills off) |
| 14 | GET | `/skills/remote/sources` | skills | — | `List[RemoteSourceStatus]` | 200 |
| 14a | GET | `/skills/platform` | skills | — | `List[PlatformSkill]` — the platform skills (plan 44): `name`, `description`, `licence`, `source_label`, `source_repo`, `source_commit`, `upstream_url`, `file_count`; `[]` when the tier is off (see [remote-skills § Platform skills](../flows/remote-skills.md#platform-skills)) | 200 |
| 14b | GET | `/skills/platform/{skill_name}` | skills | — | `PlatformSkillDetail` — the row plus `content`, the whole `SKILL.md`, and `files` (the shipped tree, capped; see remote-skills) | 200 (404 unknown / tier off; 422 name outside `[a-z0-9-]`) |
| 15 | GET | `/users/{uid}/skills` | skills | — | `List[SkillManifestEntry]` | 200 |
| 16 | GET | `/users/{uid}/skills/{skill_name}` | skills | — | `UserSkillDetail` | 200 |
| 17a | GET | `/users/{uid}/export` | export | — | framed NDJSON stream (see [data-export](../flows/data-export.md)) | 200 |
| 17b | POST | `/users/{uid}/purge/threads` | account | `PurgeThreadsRequest` (≤ 500 ids) | `PurgeThreadsResponse` — deletes those checkpoint threads (see [account-deletion](../flows/account-deletion.md)) | 200 (503 → the bridge retries) |
| 17c | DELETE | `/users/{uid}` | account | — | `PurgeUserResponse` — the user's `agent_runtime` rows (conversation files and blobs included, with the canvas versions, seen markers, comments and pending suggestions: `conversation_file_versions`, `conversation_file_seen`, `conversation_file_comments`, `conversation_file_suggestions`) and the per-user agent cache | 200 (400 bad id / 503 → retry) |
| 17 | POST | `/users/{uid}/skills/remote/{source_id}/{skill_id}` | skills | — | `SkillManifestEntry` | 201 (404 / 409 / 422 / 502 / 503) |
| 18 | POST | `/users/{uid}/skills/custom` | skills | `CustomSkillCreate` | `SkillManifestEntry` | 201 |
| 19 | DELETE | `/users/{uid}/skills/{skill_name}` | skills | — | — | 204 |
| 20 | GET | `/agents/{slug}/users/{uid}/skills` | skills | — | `List[str]` | 200 |
| 21 | PUT | `/agents/{slug}/users/{uid}/skills/{skill_name}` | skills | — | — | 204 |
| 22 | DELETE | `/agents/{slug}/users/{uid}/skills/{skill_name}` | skills | — | — | 204 |
| 23 | POST | `/dictate/transcribe` | voice | multipart file | `TranscriptionResponse` | 200 |
| 24 | POST | `/speech/read-aloud` | voice | `ReadAloudRequest` | `audio/pcm` stream (16-bit mono, 24 kHz) | 200 |
| 25 | POST | `/voice/speaker-session` | voice | `SpeakerSessionRequest{sdp, voice?}`, the OpenAI key in the header | `SpeakerSessionResponse{sdp, model, voice}` — OpenAI's WebRTC answer for voice mode's realtime reader (`utils/realtime_speaker.py`): a Realtime model told to read each piece word for word; the key never reaches the browser | 200 (428, 401 `provider_key_invalid`, 502) |
| 26 | GET | `/commands/{uid}/{slug}` | commands | query `agent_owner_id`, `use_memory`, `search_past_convs` | `CommandListResponse` — every slash command, each with `available` / `unavailableReason` (see [slash-commands](../flows/slash-commands.md)) | 200 (404 unknown agent) |
| 26a | GET / POST | `/users/{uid}/custom-agents` | user_agents | POST `CustomAgentWrite{spec, files}` | `List[UserAgentSummary]` / `UserAgentSummary` | 200 / 201 (409 slug taken; 422 `{message, errors, issues}`) |
| 26b | GET / PUT / DELETE | `/users/{uid}/custom-agents/{slug}` | user_agents | PUT `CustomAgentWrite` | `UserAgentDetail` (spec + files) / `UserAgentSummary` / — the definition and its history only (memory, skills and files stay) | 200 / 200 / 204 (404; 422) |
| 26c | POST | `/users/{uid}/custom-agents/validate` | user_agents | `CustomAgentWrite` | `CustomAgentValidation{valid, errors, issues}` — a dry run | 200 |
| 26d | POST | `/users/{uid}/custom-agents/import` | user_agents | `CustomAgentImport{yaml, files, slug?}` | `CustomAgentImportResult` — parsed and checked, never saved | 200 |
| 26e | POST | `/users/{uid}/custom-agents/render` | user_agents | `CustomAgentWrite` | `RenderedAgentYaml` — a draft as `agent.yaml`, valid or not | 200 |
| 26f | GET | `/users/{uid}/custom-agents/{slug}/export` | user_agents | — | a `.zip` (`agent.yaml` + files) that imports back | 200 (404) |
| 27 | GET | `/users/{uid}/custom-agents/{slug}/versions` | user_agents | — | `List[AgentVersionSummary]` — kept versions, newest first, no content; each with `based_on` and a `current` flag | 200 (404 unknown agent) |
| 28 | GET | `/users/{uid}/custom-agents/{slug}/versions/{n}` | user_agents | — | `AgentVersionDetail` — one version with its `spec` and `files` | 200 (404 / 422 `n` < 1) |
| 29 | POST | `/users/{uid}/custom-agents/{slug}/versions/{n}/restore` | user_agents | — | `UserAgentSummary` — the agent with the version written back; adds no version, makes that one current | 200 (404 / 422 with `{message, errors, issues}` when it no longer validates) |
| 30 | GET | `/workflows/catalog` | workflows | — | `WorkflowCatalog{kinds}` — every node kind with label, group, branches and config JSON Schema | 200 |
| 30a | GET | `/workflows/tools` | workflows | — | `WorkflowTools{mcpAvailable: false, tools[{source: native, name, description, inputSchema, category}], servers: []}` — the native allowlist | 200 |
| 30b | POST | `/workflows/tools` | workflows | `WorkflowToolsRequest{owner_user_id, mcp_access}` | `WorkflowTools` — native + the owner's MCP tools (`{source: mcp, name, server, description ≤ 1000 untrusted, inputSchema ≤ 32 KiB, category}`), `servers[{id, status}]`, `mcpAvailable` when one answered (plan 50 R9) | 200 |
| 31 | POST | `/workflows/validate?strict=` | workflows | `WorkflowWrite{spec}` | `WorkflowValidation{ok, errors[{nodeId, path, message, severity}]}` — dry run; `strict=true` adds the publish rules (`ok` false only on errors) | 200 |
| 32 | POST | `/workflows/runs/stream` | workflows | `WorkflowRunRequest` (test runs add `mode: test`, `snapshot_id`, `start_at`, `stop_at`, `fork_from_thread_id` + `fork_from_version_no` \| `fork_from_snapshot_id`, `upstream_thread_ids` ≤ 20 — plan 50 R7) | SSE `text/event-stream` — the run's AG-UI frames (see [workflows](../flows/workflows.md)) | 200 (404 / 409 thread used or not waiting, or `{detail: {message, errors, code, nodeIds}}` with `code` `missing_upstream` \| `upstream_changed` \| `step_not_reached` \| `unknown_step` \| `start_in_parallel_path` / 413 / 422 / 503 checkpointer not ready) |
| 32a | POST | `/workflows/runs/check` | workflows | `WorkflowRunRequest` | — every check of #32, nothing run (the bridge asks before it creates a test-run row) | 204 (the same refusals as #32) |
| 33 | GET | `/workflows/{owner_user_id}?limit=&offset=` | workflows | — | `List[WorkflowSummary]` — newest change first, `limit` ≤ 100; every row of the owner, unsaved agent drafts (`origin` agent, `status` draft) included, each with `unpublished_changes` (draft ≠ live; true before the first publish — jsonb equality first, the normalized compare only for a row whose stored draft differs) | 200 |
| 34 | POST | `/workflows/{owner_user_id}` | workflows | `WorkflowCreate{spec, origin: user\|template}` | `WorkflowDetail` — the draft only, no version (`live_version_no` null) | 201 (422 draft too large / not JSON) |
| 35 | GET | `/workflows/{owner_user_id}/{workflow_id}` | workflows | — | `WorkflowDetail` — `draft`, `draft_rev`, `live_version_no`, the live `spec` (null before the first publish), `unpublished_changes`, `origin`, `status`, `source_conversation_id`, `notify` | 200 (404) |
| 36 | PUT | `/workflows/{owner_user_id}/{workflow_id}/draft` | workflows | `WorkflowDraftWrite{spec, draft_rev}` | `WorkflowDraftSaved{draft_rev, updated_at, issues}` — compare-and-set; never a version | 200 (404 / 409 `{code: stale_draft, message, draftRev}` / 422) |
| 36a | POST | `/workflows/{owner_user_id}/{workflow_id}/publish` | workflows | `WorkflowPublish{draft_rev}` | `WorkflowDetail` — strict-validates the draft, adds a version when it differs from live, makes it live | 200 (404 / 409 `stale_draft` / 422 `{code: publish_invalid, message, errors}`) |
| 36a2 | POST | `/workflows/{owner_user_id}/{workflow_id}/draft/reset` | workflows | `WorkflowPublish{draft_rev}` | `WorkflowDetail` — "Discard changes": the live version copied back into the draft under compare-and-set (`WorkflowStore.reset_draft`); no version, nothing live changes | 200 (404 / 409 `stale_draft` / 409 `nothing_live`) |
| 36b | PUT | `/workflows/{owner_user_id}/{workflow_id}/notify` | workflows | `WorkflowNotify{mode, email}` | `WorkflowNotify` | 200 (404 / 422) |
| 36c | POST | `/workflows/{owner_user_id}/{workflow_id}/save` | workflows | — | `WorkflowDetail` — keeps an agent draft: `status` draft → active (nothing published; idempotent) | 200 (404) |
| 36d | POST | `/workflows/{owner_user_id}/{workflow_id}/discard` | workflows | — | — deletes an unsaved agent/template draft (`origin` agent\|template, `status` draft, never published) in one statement | 204 (404 / 409 `{code: not_discardable}`) |
| 37 | DELETE | `/workflows/{owner_user_id}/{workflow_id}` | workflows | — | — versions, persisted state, test snapshots and pins cascade; compiled graphs forgotten | 204 (404) |
| 37′ | GET | `/workflows/{owner_user_id}/{workflow_id}/versions?limit=&before=` | workflows | — | `WorkflowVersionPage` — kept versions, newest first, `limit` ≤ 100 | 200 (404) |
| 37″ | GET | `/workflows/{owner_user_id}/{workflow_id}/versions/{version_no}` | workflows | — | `WorkflowVersionDetail` — one version with its whole spec | 200 (404) |
| 37‴ | POST | `/workflows/{owner_user_id}/{workflow_id}/versions/{version_no}/restore` | workflows | — | `WorkflowDetail` — the version copied into the draft; live only on Publish | 200 (404) |
| 37a | POST | `/workflows/{owner_user_id}/{workflow_id}/test-snapshots` | workflows | `WorkflowTestSnapshotCreate{keep_ids ≤ 2000}` | `WorkflowTestSnapshotOut{id, workflow_id, spec, spec_hash, created_at, draft_rev}` — an immutable copy of the draft; prunes the workflow's snapshots > 14 days old not in `keep_ids` | 201 (404 / 422 `{code: draft_invalid, message, errors}`) |
| 37b | GET | `/workflows/{owner_user_id}/{workflow_id}/test-snapshots/{snapshot_id}` | workflows | — | `WorkflowTestSnapshotOut` | 200 (404) |
| 37c | GET | `/workflows/{owner_user_id}/{workflow_id}/pins` | workflows | — | `WorkflowPinList{items[{node_id, output, source_run_id, updated_at}]}` | 200 (404) |
| 37d | GET / PUT / DELETE | `/workflows/{owner_user_id}/{workflow_id}/pins/{node_id}` | workflows | PUT `WorkflowPinWrite{output, source_run_id?}` | `WorkflowPinOut` (GET, PUT) | 200 / 200 / 204 (404 workflow or no pin; PUT 422 `{code, message}`: `pin_too_large` > 64 KiB, `unknown_step`, `pin_unsupported` a branching kind) |
| 38 | GET | `/tasks?user_id=&conversation_id=&limit=` | tasks | — | `List[TaskOut]` — a conversation's background tasks, oldest first (plan 41) | 200 |
| 38a | GET | `/tasks/{task_id}?user_id=` | tasks | — | `TaskOut` | 200 (404, also another user's) |
| 38b | GET | `/tasks/unnotified?limit=&user_id=&conversation_id=` | tasks | — | `List[OutboxItem]` — settled depth-1 tasks the orchestrator has not been told about | 200 |
| 38c | POST | `/tasks/{task_id}/notified` | tasks | `TaskUserIn` | — | 204 |
| 38d | POST | `/tasks/{task_id}/cancel` | tasks | `TaskCancelIn` | `TaskOut` — the task and its whole subtree stopped | 200 (404) |
| 38e | POST | `/tasks/{task_id}/resume` | tasks | `TaskResumeIn` | `TaskOut` — the decision for a task waiting on an approval | 200 (404, 409) |
| 38f | POST | `/tasks/cancel-scope` | tasks | `TaskCancelScopeIn` | `TaskCancelScopeOut` — a conversation's, a root run's or a whole account's tasks | 200 |
| 39 | GET / POST | `/ap/threads`, `/ap/threads/{thread_id}`, `/ap/threads/{thread_id}/runs`, `/ap/threads/{thread_id}/runs/{run_id}`, `/ap/threads/{thread_id}/runs/{run_id}/cancel` | agent_protocol | the Agent Protocol subset `langgraph_sdk` sends | `ThreadOut` / `RunOut` — six operations (create / get a thread; create / list / get / cancel a run), served in process to deepagents' async sub-agents; besides the internal secret every call needs a task-launch token (see [async-subagents](../flows/async-subagents.md)) | 200 |

**Selected behaviors:**
- **`GET /agents`** — reads `definition.manifest` for each `AGENT_REGISTRY` entry (built once at import), sorted by name.
- **No MCP catalogue route.** This service lists no MCP tools or servers: every MCP server is one a user added to their own registry in the bridge, so the bridge lists them (see [catalog](../flows/catalog.md)). An agent's Tools tab (`GET /agents/{uid}/{slug}/tools`) shows only the MCP tools the agent declares (§11).
- **`POST /embed`** — body `{"texts": [...], "model": "<spec>"}`, the key of that model's provider (only that one) in `X-Provider-Credentials` → `{"embeddings": [[...]], "model": "<spec>", "dimensions": n}`, order preserved. The bridge calls it for the conversation-embedding sweeper (the owner's model on the owner's key) and for the memory search's query. The logic is `utils/embeddings.py::embed_texts`; the client is built per request by `build_embeddings(spec, credentials)` (`ProviderAdapter.build_embeddings`: OpenAI, Google and admin endpoints embed; Anthropic and xAI offer none) — no shared key, no env fallback, no cache. No key → `428 provider_key_missing`; a spec that is not an embedding model of a provider that embeds → `422 {"code": "embedding_model_unsupported"}`; the provider rejects the key → `401 provider_key_invalid`; another provider failure → 502.
- **`/side-questions/answer`** (the recap of an old conversation) — `utils/side_question.py`: the question and the conversation as text in, one structured side call like the two below, the answer out; the conversation is fenced as material and nothing is stored ([conversation-management](../flows/conversation-management.md#where-we-left-off)).
- **`/titles/generate`, `/suggestions/generate`** — the body's `model` is the conversation agent's effective main model, resolved by the bridge (plan 47 §3.6); there is no utility model. Per request, `harness/models/side_calls.py::side_call_model_or_none(model, credentials, …)` (→ `build_side_call_model`) builds it with `build_chat_model` (`max_tokens` = `TITLE_MAX_TOKENS` / `SUGGESTION_MAX_TOKENS`; a temperature only to a model the catalogue does not say refuses one) and picks the **lowest effort the catalogue lists** for it among `none`, `minimal`, `low` (none of them → no effort), returned as per-call settings in the provider's own spelling (`effort_model_settings`). The prompt is merged first (`make_merge_with_template`), then `invoke_side_call` runs `model.with_structured_output(...)` with those settings under `asyncio.timeout(SIDE_CALL_TIMEOUT_SECONDS)`, traced, a refused key → `401 provider_key_invalid`. No key for the model's provider (`ProviderKeyMissing`) → `204`; a malformed spec or unknown provider → `422`. Normalize/trim/dedupe/cap; 502 on no parsable answer or too few usable candidates.
- **`/agents/{slug}/stream` and slash commands** — `context.command = {name, args}` is checked by `harness.commands.resolve_invocation` (422 with the reason when refused) and the last user message is rewritten by `apply_command`; `BaseAgent.command_spec` feeds `command_permissions` (read-only) into the deep-agent build.
- **`/agents/{slug}/stream` and the canvas (plan 44 Phase 4.3)** — right after the command, `utils/canvas_turn.prepare_canvas_turn` (before the agent is built): `context.canvas_edit = {path, version, selection, heading_path, instruction, preset, comment_id?}` is re-validated fail-closed by `harness/canvas/edit.parse_canvas_edit` (the bridge's bounds, `document_path`, extra keys refused) — invalid, or sent to a non-deep agent, or with no user message to go with → **422**. For a deep agent with `user_id` + `conversation_id`, `DocumentSeenStore.turn_state` (`harness/conversation_files/seen.py`, ≤ 50 documents, texts read for ≤ 10) names the documents with a `user` version after the agent's seen marker, and `harness/canvas/notes.render_edit_notes` turns them into one note (unified diff, 2 lines of context, ≤ 4000 chars per document and ≤ 12000 in total, each cut marked; a document met for the first time gets no diff). `harness/canvas/turn.apply_canvas_turn` puts the note before the turn's user message ("The user's message follows.") or, with a `canvas_edit`, before the scoped instruction that replaces the text (`render_canvas_edit`; images kept); a task-notification turn is never rewritten. Then every document is marked seen at its latest version (`mark_seen`, only raised), unless the turn was a notification. Reading or marking failures are logged and the run goes on without a note. **Phase 4.4:** alongside, `DocumentCommentStore.open_threads` (≤ 10 documents with the most recent open thread, the newest 20 open threads of each, the newest 10 replies of each) feeds `render_edit_notes(edits, comments)`, which adds each document's open threads after the edits — `[thread <id>] «quote» — user: comment`, the newest replies indented with `↳ user:` / `↳ you:` (newest last, earlier ones counted), each on one line and cut (300 / 1200 / 600 chars), fenced in `<canvas_comments>`; ≤ 4000 chars per document, the same 12000 in total with the diffs; fail-open, nothing when no thread is open. All user text (selection, headings, instruction, diff lines) sits between `<canvas_…>` markers with `<canvas_` escaped (`harness/canvas/fence.py`). See [canvas](../flows/canvas.md#phase-5--the-agent-loop-43).
- **Custom-agent YAML import** — `POST /users/{uid}/custom-agents/import` parses with `parse_agent_yaml` (inline prompts → files, a missing `slug` from the name) and runs `validate_definition`; it never saves. With `slug` in the body ("Replace from YAML…" on an existing agent) a YAML without `slug:` takes that slug and is checked with `existing_slug`, so another slug is an issue, as on a `PUT`.
- **Custom-agent version history** — every save through `AgentDefinitionStore.save` (create, update) records the new state in `agent_definition_versions` in the same transaction as `max + 1`, unless nothing changed against the state it replaces; it stores `based_on` (the previous current version) and sets `agent_definitions.current_version` to the new number; every version is kept until the agent is deleted; an agent from before history gets a `baseline` first. A restore (`save(..., restored_from=n)`) writes version `n` back as the agent and sets `current_version = n` without recording a version, so restoring the previously current version undoes it. `list_versions` returns `based_on` and a `current` flag per row (the pointer if still kept, else the newest). A restore re-runs `validate_definition` on the stored version exactly like a `PUT`, so it can never store what a save would refuse. `DELETE /users/{uid}/custom-agents/{slug}` and `DELETE /users/{uid}` take the history too. See [agent-version-history](../flows/agent-version-history.md).
- **Workflows** (plan 38) — `router/workflows.py` → `utils/workflows.py` → `harness/workflows/`. The fixed paths (`catalog`, `validate`, `runs/stream`) are declared before the `{owner_user_id}` family. Every store query is scoped by `owner_user_id`, so another user's workflow is a 404. Validate runs `validate_spec(raw)` (with `strict`, also `harness/workflows/strict.py`); create and draft saves only bound size and JSON; publish runs the strict rules on the draft (errors refuse, warnings pass) and a run resolves the **live** version only (none → 409 "not published yet"); restore copies a version into the draft; an MCP tool step is not checked against any catalogue — it is resolved when it runs. `GET /workflows/tools` lists native tools only; `POST /workflows/tools` opens the owner's MCP servers from the bridge's bundle (`owner_tool_catalog`) and adds their tools. Plan 50 R9: the run request also takes `agent_steps` (the bridge's resolution of the spec's `agent` steps: slug, kind, name, tool_config, model_overrides) and, with `trigger_kind: workflow`, `trigger_source` (`{workflow_id, run_id, status, output}`, output dropped past 64 KiB; refused with any other kind). The `agent` node (`nodes/agent_step.py`) builds the agent headless (custom agents only under the run's owner), forwards its events nested, and parks on `workflow.agent_approval`; `DeepAgent._has_task_identity` (`deep_agent/tasks.py`) is false inside a workflow step (no background tasks). `runs/stream` refuses up front (real status codes, not frames): inputs > 64 KiB → 413; unknown workflow/version → 404; a stored version that no longer validates → 422; a fresh run on a used thread or a resume with no pending `workflow.approval` interrupt → 409; bad inputs → 422 `{message, errors}` (a `trigger.schedule` workflow's static inputs are laid under the request's first). `trigger_kind` / `fired_at` go on the run config for the trigger node's output. It then compiles the pinned version (LRU cache per `(workflow_id, version_no)`) over the durable saver and streams; a client disconnect cancels the graph. See [workflows](../flows/workflows.md).
- **Voice** — OpenAI-only (plan 47 §3.6), on the caller's OpenAI key from the header (`428 {code: provider_key_missing, providers: ["openai"]}` without one), nothing shared or cached between callers: dictation (STT, an SDK client per request from `harness/models/providers/openai.sdk_client`, via `asyncio.to_thread`), read-aloud (`utils/speech.py`: one Realtime WebSocket session per reading, its sound streamed as it is made and only a little ahead of the listener). Dictation takes an optional `prompt` form field, voice mode's likely-languages hint. A 401/403 → `401 provider_key_invalid`.
- **Model catalogue** (plan 47 §3.10, `harness/models/catalog.py`) — per spec, four layers merged strongest first: **override** (`MODEL_OVERRIDES`, and an admin endpoint's declared facts) → **provider** (what a validated key's list said: Anthropic and Google describe their models, a vLLM its `max_model_len`) → **models.dev** (daily) → **langchain** (the installed package's bundled profile). A dated snapshot (`gpt-5-2025-08-07`, `claude-…-20251101`) takes its base model's facts after its own. The window is models.dev's input limit when stated (gpt-6-luna: 922 000 of 1 050 000), else the context. Effort levels come only from a `type: effort` option (`none`…`max`); the default is `medium` when listed, else none. Each row has a `kind` — `chat` \| `embedding` \| `other`, from models.dev's `type`, Google's `supportedGenerationMethods` (`embedContent` without `generateContent` → embedding), or an override / endpoint declaration — and, for embedding models, `dimensions` (models.dev's `limit.output` when > 1, an override, else unknown and learned from the first vector). `offered` is per kind: chat = known window + tool calling + not hidden; embedding = not hidden. The refresh sends no key, cookie or user data; the body is capped at `MODEL_CATALOG_MAX_BYTES` and each entry validated (`FactLayer`; a bad one is skipped and keeps its last good layer); a failed fetch writes nothing and logs `model_catalog_refresh_failed`. Rows live in `agent_runtime.model_catalog` (`spec` PK, `provider`, `model`, `kind`, `dimensions`, `dev_facts`, `provider_facts`, `facts`, `sources`, `fetched_at`, `updated_at`) and in memory (`CATALOG`), read synchronously by builds, efforts and validation.

---

## 6. The streaming inference endpoint in depth

`POST /agents/{agent_slug}/stream` (`router/inference.py`). Body `Request` = `{messages: List[Dict], config: Dict, definition?, mcp_access?}`. `mcp_access` (plan 46) is the run's MCP access bundle — which MCP servers it may open, with their credentials — a **top-level** field, never part of `config` (`Field(repr=False, exclude=True)`); the router's first act is `_run_mcp_access` → `take_mcp_access` (§11), which also strips a copy nested in `config.context`. Invalid → 422 whose detail names only the count of problems.

**`config` shape:**
- `config["context"]` = `{user_id, conversation_id, run_id?, interactive?, use_memory?, search_past_convs?, personalization?, tool_config?, approval_mode?, chat_allowed_tools?, effort?, model_overrides?, command?, canvas_edit?, time_zone?, locale?, client?}` (`user_id`+`conversation_id` mandatory; `personalization` = `{personality?, custom_instructions?}` and is present only when effective).
- `config["run_config"]["configurable"]["thread_id"]` = the **branch-scoped checkpoint thread id**.
- **No `config["tools"]`.** An agent resolves its own tools (a deep agent's declared `agent.yaml` `tools:` set plus `context.tool_config.enabled`, minus `context.tool_config.disabled`), so the request carries no tool list.
- `config["fork_from"]` = `{thread_id, checkpoint_id}` for edit/retry forks.

**Trial runs (plan 40, "Try it").** `Request` and `AgentResumeRequest` carry an optional `definition: {spec, files}` (the `CustomAgentWrite` shape) — the builder's uncommitted draft, sent by the bridge on the stream and on every resume leg. When present, `router/inference.py:_run_definition` validates it with the same `validate_agent_payload` every write runs (reserved slugs, the owner's skill pool, whether MCP is on; invalid → the write routes' 422 `{message, errors, issues}`), requires `context.agent_owner_id` (400 without) and the URL slug to equal the draft's (400 otherwise), then builds it with `utils.agents.build_trial_definition` — **never** stored in `_USER_AGENT_CACHE`, so a draft cannot be served to a normal run of the same slug. Its `/reference/` is the draft's files from memory (below); memory, skills and conversation files stay keyed `(user_id, slug)` (the bridge decides `use_memory`).

**Pre-flight:** `set_context(...)` for logging → `AGENT_REGISTRY.get(slug)` (404 if unknown) → `agent = definition.cls(config=req.config)` (400 on config-validation error).

**Streaming generator `event_stream()`:**
1. `async with open_mcp_sessions(mcp_access, owner=<user_id>, can_ask=<interactive>) as mcp_tools:` opens one MCP session per server of the run's bundle (none without one), in parallel, through the `mcp_gateway` egress proxy, kept open for the whole run — and warm after it for the owner's next one (§11). MCP off → no tools and no connection (`mcp_disabled`); a server that is unreachable or misses its connect deadline costs only its own tools (`mcp_session_unavailable`). **A run never fails for lack of MCP.**
2. `mcp_tools.tools` → callable LangChain tools, renamed and tagged in `tool.metadata`; `mcp_tools_loaded` carries `live_tool_count` and `mcp_available`.
3. `agent.attach_tools(mcp_tools.tools)` → filter the live tools down to the agent's resolved set (a deep agent's `agent.yaml`-declared MCP tools plus the user's enabled ones, minus the disabled ones — both from the run config's `tool_config`, which the bridge reads from `chat_db.user_agent_tool_prefs`); DeepAgent additionally strips reserved deepagents tool names.
4. **Fork** (if `fork_from`): `await agent.ensure_built()` then `seed_thread_from_checkpoint(...)` copies the parent branch's state at the fork point into the new thread.
5. `async for chunk in agent.astream(payload={"messages": req.messages}): yield chunk` — each chunk is an AG-UI SSE byte frame (LangGraph agents emit via a `custom` StreamWriter; deep agents' raw chunks pass through `AGUIStreamNormalizer`).
6. **Terminal frame**: `emit_checkpoint_committed(...)` yields a `CHECKPOINT_COMMITTED` custom event carrying `(thread_id, checkpoint_id)` so the bridge can persist the durable head on the assistant message.

**Cancellation & errors:**
- Client disconnect (`CancelledError`) → silent `return`.
- Any other `Exception` → `agent._encode_run_error(exc)` yields **one** frame: `data: {"type":"RUN_ERROR","message":"..."}\n\n`. **HTTP stays 200** — errors ride inside the SSE body.
- `finally`: `release_checkpoint_unless_paused(agent, run_id)` drops the in-RAM sub-agent namespace cache **unless** parked on a HITL interrupt. The durable Postgres checkpoint is **never** deleted here.

**`POST /agents/{agent_slug}/resume`** (`router/inference.py`) — HITL approval/rejection. Body `AgentResumeRequest` (`thread_id`, `decision`, `reason?`, `value?`, `interrupt_id?`, `decisions?`, `resumes?` — one entry per interrupt when several wait at once). Forces `thread_id` onto `run_config` → `ensure_built()` → reads `snapshot.interrupts`. Guards: 503 if saver not ready, 404 unknown agent, 409 no pending interrupt, 409 stale `interrupt_id`, 422 `decisions` count mismatch. Builds the resume in `utils/hitl_resume.py` (`build_resume_command`): `Command(resume={"decisions":[...]})` (`approve`→`{"type":"approve"}`, `reject`→`{"type":"reject","message":reason}`), then `agent.astream(payload={"messages": []}, command=resume_command)`. When the pending interrupt's value has `type == "ask_user"` it builds `Command(resume={"answers": [...], "skipped": bool})` instead: `approve` + `value: {"answers": [{id, selected: [str], text}]}` (ids must be among the asked `q1..qN` — unknown or duplicate id, non-string `selected`/`text` → 422; an omitted question is unanswered), `reject` = skipped (value ignored). Works across a service restart because the checkpoint is durable. Resume takes its own `mcp_access` (the bridge rebuilds the bundle for every leg, so an OAuth token is fresh after a long pause) and opens its MCP sessions the same optional way as `/stream`; a run paused on an MCP tool's approval and resumed without that server gets an error `ToolMessage` for that call, which the model reads and carries on from.

---

## 7. Runtime engine — base classes

Every `/stream` and `/resume` builds a **fresh** agent instance; the only shared state is the process-wide durable saver and two module-level caches.

### `BaseAgent` (`harness/abstractions/base_agent.py`)
Not abstract; shared plumbing. `AgentType = Literal["deep agent","langgraph agent"]`.

Class identity attributes (overridden by subclasses as plain class attrs): `name` (slug — registry key + URL), `agent_id`, `label`, `version`, `type`, `description`, `icon`.

`__init__(config=...)` computes: `credentials` (the request's `ProviderCredentials`, captured from the contextvar — or, for a background task, the owner's keys its runner fetched — never in the config), `model_overrides` (the run context's `{slot: spec}`, malformed entries dropped), `run_config` (random `thread_id` UUID if omitted), **empty `config_tools`/`config_tool_names`** (a deep agent fills them from its `agent.yaml`), empty `tools`/`tools_names` (filled per-request by `attach_tools`), `context`, `use_memory` (default True), `personalization` (parsed fail-closed from `context.personalization` by `harness/personalization/personalization.py` — unknown preset → `default`, text re-sanitized + re-capped).

- `manifest()` (classmethod) → the registry dict; reads class attrs only (no instantiation).
- `chat_model(spec)` → `build_chat_model(spec, self.credentials)`: **the only way an agent gets a model** (no bare `init_chat_model` strings — they read the environment). `model_slots()` (`[]` by default), `slot_spec(slot, default)`, `required_providers()` (checked by `/stream` and `/resume` before a run starts).
- `attach_tools(live_tools)` → `_apply_live_tools(_filter_live_tools(...))`. `_filter_live_tools` keeps only live tools whose cache-key is in the agent's resolved set ((declared ∪ enabled) − disabled, from `context.tool_config`); logs `agent_tools_missing`/`agent_tools_resolved`.
- Config validation (`_validate_*`) — **`context` must have non-empty `user_id` AND `conversation_id`** (the invariant deep-agent filesystem provisioning relies on).
- `_encode_run_error(exc)` → the `RUN_ERROR` SSE frame (a raw frame, **not** an AG-UI event).

### `LangGraphAgent(BaseAgent, ABC)` (`harness/abstractions/langgraph_agent.py`)
`stream_mode = "custom"` — nodes push AG-UI bytes directly through the LangGraph StreamWriter. Abstract hooks: `register_agents()` (LLM chains → `self.agents`, each model built with `self.chat_model(spec)`; a user-choosable chain overrides `model_slots()` and builds from `self.slot_spec(...)`), `register_nodes()` (callables → `self.nodes`), `register_graph_nodes(graph)`, `register_graph_edges(graph)`.

- `build()` — if no preset saver, `InMemorySaver()`; register agents+nodes; `StateGraph(self.state)` → add nodes → add edges → `compile(checkpointer=self.memory_saver)`. Degenerate case (no state, no nodes) → `self.graph = self.agents` (bare runnable).
- `ensure_built()` — binds the **shared durable saver** (`get_checkpointer()`) when a `thread_id` exists, else the ephemeral `InMemorySaver`.
- `astream(payload, *, command=None)` — `graph.astream(command or payload, config=self.run_config, stream_mode="custom")`; str/bytes chunks pass through, structured chunks → `agui_normalizer.handle_chunk`; disconnect → silent, other exception → `RUN_ERROR` frame.

### `DeepAgent(BaseAgent, ABC)` (`harness/abstractions/deep_agent/agent.py`)
One class assembled from mixins, one module each: `deep_agent/build` (`build_deep_agent`, `_build_task_node`), `deep_agent/mounts` (backend, asset hooks), `deep_agent/middleware` (stack guarantees), `deep_agent/tools` (built-in tools, approvals), `deep_agent/prompt` (`prompt_context`, `astream`'s clock line), `deep_agent/tasks` (task identity, launch token). `agent.py` keeps the identity, the run facts, the model slots and `ensure_built`.

`stream_mode = ["messages","updates","custom"]` (`custom`: an `execute` call's live output), `type = "deep agent"`. Wraps deepagents' `create_deep_agent`. Concrete agents implement only `register_agent()`.

- A live MCP tool whose name a prebuilt tool owns (`BUILTIN_BY_NAME`, `harness/tools/builtins.py`) is dropped on attach: `_apply_live_tools` → `strip_reserved_names` (`harness/tools/gates.py`).
- `ensure_built()`, in order: bind the durable saver → `_probe_canvas_documents()` (are there canvas documents, so the comment tools attach) → `load_skills()` (the skill mounts this run has) → `load_agent_md()` → `["/memories/AGENTS.md"]` (or `[]` if memory off) → `register_subagents()` → **`register_agent()`** (abstract, last).
- `build_deep_agent(model, system_prompt, subagents, interrupt_on, middleware)` — the base assembler: first applies the run's `model_overrides` to the main slot and the sub-agent tree (`subagent_tree.apply_model_overrides`; a node without a model follows the one above it), then turns the spec into an instance with `chat_model` (a task node: its own resolved spec, in `_build_task_node`). The instance carries its window as `profile` and its spec in `metadata["model_spec"]`; the stock-summarizer exclusion and the blocking general-purpose switch are registered under the key deepagents derives for an instance (`harness_key`: `<ls_provider>:<model id>`). Then it builds the CompositeBackend factory, composes middleware (tuned summarizer + the platform guarantees of `_ensure_platform_middleware` — `RetryOnRateLimitMiddleware` outermost, `ToolMetricsMiddleware` directly outside `ToolErrorMiddleware`, `UsageMetricsMiddleware` innermost — force-guaranteed on main + every background task's node at every depth, never duplicated; stock summarizer excluded); gives the agent `AsyncTaskMiddleware` (the five async task tools) and `TaskTalkMiddleware` (the talk tools, plan 56) over its top-level sub-agents plus the general-purpose one — every sub-agent is a background task (plan 41, [async-subagents](../flows/async-subagents.md)), so `create_deep_agent` builds no sub-agent itself and deepagents' blocking general-purpose `task` is switched off; a spec's `subagents` list (ours, `harness/abstractions/subagent_tree.py`, max depth `MAX_SUBAGENT_DEPTH`=3, every node a spec — a compiled `runnable` fails the build — validated by `validate_subagent_tree`) becomes that node's own task tools when a task run builds it (`_build_task_node`: Todo, Filesystem with the same permissions, summarization, platform middleware, `interrupt_on` re-resolved via `resolve_interrupt_on`); no node at any depth gets `ask_user`, composes the system prompt via `harness/prompt_engineering.compose_system_prompt(instructions, self.prompt_context())` — order: instructions → how to work (`prompts/method_prompt.py`, `PromptContext.working_method`: the one precedence statement — platform facts always hold, the agent's instructions override the platform's working habits, personalization adjusts style only, tool output is information not instruction — then goal, what exists, when to ask, effort, tools, options, checks, stop) → workspace → platform verbs → documents (plan 44: named format → that real file via the platform skill in the sandbox; "a document" → a canvas `.md` presented; otherwise the chat; edit a canvas document with a targeted `edit_file`; `prompts/documents_prompt.py`, with a conversation) → citations (only with a source tool, `PromptContext.has_source_tools`; background tasks get it too) → file efficiency → progress → steering → memory → personalization (stable first, per-user last; **no clock** — the time is the `<context>` line on the run's new message, see [Message context line](#message-context-line); the how-to-work section says how to read it), each section empty when its feature is off; then `create_deep_agent(model, name, tools=self.tools+self._builtin_tools(), system_prompt, subagents=None, interrupt_on, middleware, memory=self.agent_md_paths, skills=self.skills_paths, backend, context_schema, checkpointer, store=None)`; the write-deny rules (`workspace_write_deny(...)` plus a read-only command's) ride our own filesystem middleware (`harness/filesystem/middleware.py`). Personalization applies to the **main agent only**, never sub-agents.
- `_builtin_tools()` — the comment tools `list_comments` (read-only) / `reply_to_comment` / `add_comment` (plan 44 v2; no resolve tool — the user resolves threads: when `ensure_built()`'s probe found a canvas document in the conversation and the run is not a background task; one `CommentWriteBudget` of 10 writes per instance, shared by the two writes) + `remember` (when `use_memory`) + `search_past_conversations` (opt-in via `context.search_past_convs`) + `present_artifact` (when a `conversation_id` exists) + `create_skill` (ungated, but approval-gated by default, `builtin_hitl_defaults()`) + `ask_user` (conversation + `context.interactive`, default true; never gated, refuses inside a sub-agent) + the five conversation tools (`context.manage_conversations`, main agent only, plan 57) + `notify_user` (`context.notify_user`: a chat or a schedule's run, main agent only); `[]` if no `user_id`.
- `astream(...)` — `stream_mode=["messages","updates","custom"]`, no subgraphs: nothing runs nested in the graph (a background task streams on its own thread, through its own normalizer, into `task:{id}:events`). `_stream_config()` adds `FirstTokenCallback` to the run config (via `BaseAgent._config_with_callback`) — the only thing that sees streamed chunks, so `UsageMetricsMiddleware` can report `ttft_ms`. A LangGraph agent adds its `UsageMetricsCallback` the same way and drains it between chunks in `_pending_frames()` (`drain()` → `TOKEN_USAGE`, `drain_tools()` → `TOOL_USAGE`).

<a id="message-context-line"></a>**Message context line (the clock, kept out of the system prompt).** Every provider caches the request's prefix — tools, system prompt, then the conversation — so a clock in the system prompt (the former "## Right Now" section) changed that prefix every minute and invalidated the cache for the whole history behind it (measured in `chat_db.message_usage`: same minute 99–100% `cached_input_tokens`, a new minute 55%). The system prompt now holds **no time value**; the how-to-work section (`prompts/method_prompt.py`) says, in stable words, that each user message starts with a `<context>` line, to use it for anything relative, that it is metadata and never to be quoted, that the place is a hint and the locale a format hint. The line also names the app the message was sent from (`context.client`), which the platform section (`prompts/platform_prompt.py`) needs. `DeepAgent.astream` stamps the run's input with `local_time.stamp_run_input` before handing it to the graph: the **last** message gets `<context>…</context>` + a blank line in front of its text (a multimodal message gets it as its first text part), only when it is a plain user message (no `lc_source`, no `kind`). The line is rendered by `local_time.render_context_block` from the service's clock at minute resolution and the run context's `time_zone` / `locale` (re-validated: `zoneinfo.available_timezones()` / BCP-47 shape, fail-closed), e.g. `<context>Sent Saturday, 5 December 2026, 18:42 (Europe/Athens, UTC+02:00) — 16:42 UTC · locale el-GR · user likely in or near Athens</context>` — the UTC part names its own day across midnight, the place comes only from the zone's city name, and without a zone it is `<context>Sent Saturday, 5 December 2026, 16:42 UTC</context>`. Paths: a chat turn (`delta_resume`: the new turn; `full_seed`: only the last message of the rebuilt history), an edit/retry fork (the new message after `seed_thread_from_checkpoint`), a "Try it" trial, a background task's brief and follow-ups (`TaskRunner._execute` → `agent.astream`, in the inherited zone). No line: a HITL `/resume` (a `Command`, no message), a task-notification wake-up, a steering interjection, a compaction summary. The checkpoint keeps the message as stamped, so later turns replay it byte for byte and the cached prefix grows with the history; Anthropic's `cache_control` (deepagents' `AnthropicPromptCachingMiddleware`: the system block, the last tool, and top-level automatic caching up to the last message) needs no change. The chat never shows the line: the UI reads messages from `chat_db` (bridge), which stores what the user typed. Readers of the checkpoint that want the user's words remove it with `local_time.strip_context_prefix` / `without_context_block`: the summarizer (`ConfigurableSummarizationMiddleware._create_summary` / `_acreate_summary` via `summary_input`, used by automatic and manual compaction). The offloaded history file (`/conversation_history/`, the agent's own record, never presented) keeps it. Tests: `tests/agents/test_local_time.py`.

**`use_memory` gates four things together** (desync any one and the agent lies about its mounts): the `/memories/` mount, the `remember`/`forget` tools, `load_agent_md()`, and the memory section of the composed prompt (`PromptContext.use_memory` → `prompts/memory_prompt.py`).

**End-to-end lifecycle:** instantiate (validate config, build emitter/normalizer keyed on `run_id`) → `attach_tools` (filter, deep-agent reserved-name strip) → *(fork seed)* → `ensure_built` (bind saver; a deep agent runs its hooks) → `astream` → AG-UI frames → terminal `CHECKPOINT_COMMITTED` → cleanup (release RAM cache unless paused).

---

## 8. AG-UI streaming protocol

Two halves: the **emitter** (method call → event dict) and the **normalizer** (raw LangGraph chunk → 0..N event dicts, encoded once). Built on the `ag_ui` library's `ag_ui.core` event models plus custom events.

**Wire format** — every `AGUIEmitter` method returns the event as a dict: `AGUIEmitter.event()` stamps a ms timestamp, dumps the `ag_ui` model (camelCase, no nulls) and adds a top-level `"namespace"` field (`None` for every event a deep agent's normalizer emits; stored runs from before plan 41 may name a sub-agent there). `encode(event)` makes the SSE frame (`data: {json}\n\n`) at the edge: `handle_chunk` encodes its events, so the `astream` loop yields bytes; a LangGraph node writes with `send(writer, events)`, and `BaseAgent.astream` also encodes an event dict (or list) a node wrote as is (`is_agui_events`).

**Standard events** (type = `ag_ui` `EventType`):

| Method | Event type | Payload |
|--------|-----------|---------|
| `run_start` | `RUN_STARTED` | `thread_id`, `run_id` — workflow runs only (`RUN_FINISHED` too, from `harness/workflows/events.py`); a chat run ends on `CHECKPOINT_COMMITTED` |
| `thinking_start` / `thinking_end` | `THINKING_START` / `THINKING_END` | — |
| `thought(content)`, or `thought_start` / `thought_delta` / `thought_end` | `THINKING_TEXT_MESSAGE_START` / `_CONTENT` / `_END` (a list of three, or streamed) | `delta` |
| `response_start` / `_chunk` / `_content` / `_end` | `TEXT_MESSAGE_START/CHUNK/CONTENT/END` | `message_id`(+`delta`) |
| `tool_call_start` | `TOOL_CALL_START` | `tool_call_id`, `tool_call_name` |
| `tool_call_args` / `tool_call_args_delta` | `TOOL_CALL_ARGS` | `tool_call_id`, `delta` (= the whole args JSON, or one streamed fragment of it) |
| `tool_call_result` | `TOOL_CALL_RESULT` | `tool_call_id`, `message_id`, `content`, `error?` |
| `tool_call_end` | `TOOL_CALL_END` | `tool_call_id` (arguments complete; before the result) |

**Custom events** (`EventType.CUSTOM`, `name` + `value`): `PLAN_SNAPSHOT` (from `write_todos`), `TASK_LAUNCHED` (a background task started, or a finished one going on), `TASK_SETTLED_INLINE` (a task's result pulled into the run), `TASK_MESSAGE` (a message between a task and its parent, where the run read it, plan 56), `USER_INTERJECTION` (a message the user sent while the run worked, read at its next step — `{text, queued_at}`), `TOKEN_USAGE` (from `usage_metadata` + the `mx_usage_metrics` stamp: model, latency, context, `finish_reason`, `truncated`, `ttft_ms`), `TOOL_USAGE` (after `TOOL_CALL_RESULT`, from the `mx_tool_metrics` stamp: `tool_name`, `duration_ms`, `status`, `output_chars`; none for `write_todos`/`start_async_task`/`present_artifact`/`render_chart`/`ask_user`), `SOURCES` (after `TOOL_USAGE`, from the `mx_sources` stamp: `{tool_call_id, sources: [{id, url, title, snippet, tool}]}`, plan 42), `HITL_INTERRUPT` (from `__interrupt__`; for `ask_user` its `interrupt.value` is the question panel — the tool call itself emits no `TOOL_CALL_*`), `CHECKPOINT_COMMITTED` (terminal, namespace forced `None`, emitted by the router not the normalizer).

**`AGUIStreamNormalizer`** (`harness/agui/normalizer.py`) — contract: `messages` mode → assistant text + tool-result messages only; `updates` mode → tool intent, plans, pulled task notifications, interrupts. Policies: `__interrupt__`→HITL only; special tools through the `_special_tools` handler table (`write_todos`→plan snapshot, `present_artifact`/`render_chart`→their card, `ask_user`→nothing, `start_async_task`→`TASK_LAUNCHED` on the result); `message_agent` keeps its tool lifecycle, plus `TASK_LAUNCHED` when it made a finished task go on; other tools→full `start/args/result/end` (result matched later from the `ToolMessage`), then `TOOL_USAGE`. Protocol: one `TEXT_MESSAGE_START…END` per model call; each thought is a `THINKING_TEXT_MESSAGE_START/CONTENT/END` inside one `THINKING_START…THINKING_END` phase, ended right before the reply. Messages are read through LangChain's `content_blocks` (any provider) plus `additional_kwargs["reasoning_content"]`. Module-global `_RUNS` holds one `_RunMemory` per `run_id` — the background-task launches already reported — so a replayed result on a HITL resume is not reported twice; released at run end unless paused (`release_run_memory`). A `/resume` seeds the fresh normalizer with the task calls still awaiting a result (`seed_pending_tasks`). Drops summarization-internal LLM text so compaction never renders as a reply, but reports it: `CONTEXT_COMPACTION` started/done and the summary call's `TOKEN_USAGE {purpose: compaction}` (plan 34).

---

## 9. Agent registry & discovery

`utils/agents.py`: `_discover_python_agents()` iterates `dir(langgraph_agents)` (for `LangGraphAgent` subclasses) and `dir(deep_agents)` (for `DeepAgent` subclasses), skipping the base classes themselves, skipping any class without a non-empty `name`, skipping `DISABLED_AGENT_SLUGS`, and storing `AgentDefinition(slug, cls, manifest)` in `AGENT_REGISTRY` — **built exactly once at import** (no TTL, no refresh; adding an agent needs a process restart).

Discovery relies on the package `__init__.py` **re-exporting** the class (so `dir()` sees it); `__all__` is not read. The registry stores the **class**; a fresh instance is built per request. `manifest()` reads class attrs only, so discovery never instantiates (config/context aren't present at import).

> The "lazy `_AGENT_CACHE`" rule in CLAUDE.md is a **dialogue_bridge** concept (DB-row cache), not this service.

**Hidden agents** (plan 50 R10). `BaseAgent.hidden = True` puts `hidden: true` in the manifest: the bridge stores it on `agents.hidden`, never lists the agent and runs it only through its agent command (`/workflow` → `workflow-builder-v1`; `/research`, `/deep-research` → `deep-research-v1`) or a reply to one of its answers.

**Import seam.** `harness/agent_registry/lookup.py` holds `resolve_agent_definition` / `definition_candidates` for the harness (workflow `agent` steps, the async-task runner); `utils/agents.py` installs them at import. The harness never imports `utils.agents`, so `deep_agents` may import harness modules that need agent lookups without a cycle.

**To add an agent:** create the package, implement it, subclass `LangGraphAgent`/`DeepAgent`, set the identity class attrs, re-export from `langgraph_agents/__init__.py` or `deep_agents/__init__.py`, restart.

---

## 10. The built-in agents

**No LangGraph agent ships today.** The three platform LangGraph agents (HR policies, Orthodox, Retail) were deleted by plan 47; the bridge's agent sync marks their `agents` rows `is_active = false` (rows and conversations kept). The abstraction stays (`harness/abstractions/langgraph_agent.py`, discovery in `utils/agents.py`), and a test pins that a `LangGraphAgent` subclass is discovered and builds its model through `build_chat_model`.

**LangGraph layout** (a new agent goes in `langgraph_agents/<agent_name>/`): `__init__.py` (imports only), `agent.py` (class + identity attrs + the 4 `register_*` overrides + `self.state`), `agents.py` (`build_*_agents(*, tools)` → frozen dataclass of chains: `template | self.chat_model(spec).with_structured_output(Model)` or `create_react_agent` — every model through `self.chat_model(spec)`, never `init_chat_model`), `nodes.py` (Pydantic state model with `__getitem__` + node callables closing over agents & the `AGUIEmitter`), `prompt_templates.py`, `structured_outputs.py`. The analysis node uses `RunnableLambda(make_merge_with_template(...))` to prepend the system template and strip client system messages.

### `workflow-builder-v1` (DeepAgent subclass, hidden) — the Workflow builder (plan 50 R10)
`deep_agents/workflow_builder/`. Builds its graph with langchain's `create_agent` directly — **not** `build_deep_agent`: no sub-agents, filesystem, `execute`, web tools, skills or memory. Tools: the thirteen `harness/tools/workflow_builder` tools (native, `auto_attach=False`, bound to a per-run `WorkflowBuildSession`; `workflow_list` / `workflow_read` see the owner's workflows read-only, `workflow_open` changes a saved one only after the user approves it, once per workflow in a conversation, kept in memory) and `ask_user`; the run's MCP listing is only read (for `workflow_tools`), never bound. Middleware: `ToolErrorMiddleware`, the summarizer, `HumanInTheLoopMiddleware` (the fixed `workflow_open` gate, `open_gate`), `BuildBudgetMiddleware` (`harness/middlewares/build_budget.py`). One slot `main` with no default: the bridge sends the user's default chat model as its override (D4); none → `ProviderKeyMissing`. Flow: [workflows § The Workflow builder agent](../flows/workflows.md#the-workflow-builder-agent-plan-50-r10).

### `deep-research-v1` (DeepAgent subclass, hidden) — Deep Research (plan 06)
`deep_agents/deep_research/`. `/research` and `/deep-research` turn a question into a cited report: a canvas document plus a live card, inside a budget set by the mode. Everything about it is in [deep-research](../flows/deep-research.md).

### `omni-agent-v1` (DeepAgent) — autonomous research/writing
`register_agent()` calls `build_deep_agent(model=omni.main_model, system_prompt=OMNI_INSTRUCTIONS, subagents=self.sub_agents, interrupt_on=HITL_GATED_TOOLS)`. `HITL_GATED_TOOLS = {write_file, edit_file, execute, start_async_task}`. `register_subagents()` → `researcher` + `writer` `SubAgent`s. **No `AGENT.md`/`skills/` on disk** — memory is the per-user `/memories/AGENTS.md` virtual mount (template-seeded), skills are the per-user `/skills/` mount (user-enabled copies).

---

## 11. MCP integration & tool attachment

A run opens **its own sessions to the remote MCP servers its owner added** (plan 46). The per-user side (registry, OAuth, secrets, the bundle the bridge builds) is in [mcp-servers.md](../flows/mcp-servers.md); this section is the agents half.

**The egress client (`core/security/mcp_egress.py`, the agents' copy of the bridge's module).** Every MCP connection is made by `mcp_http_client(headers=…)`: an `httpx.AsyncClient` with `proxy=MCP_GATEWAY_URL` (the `mcp_gateway` Smokescreen proxy, `http://mcp_gateway:4750`), `trust_env=False`, `follow_redirects=False`, default timeout `Timeout(MCP_READ_TIMEOUT_SECONDS, connect=MCP_CONNECT_TIMEOUT_SECONDS)`, and a request hook (`_refuse_disallowed` → `check_mcp_url`) that refuses anything but `https` on port 443 without userinfo, on every request (Smokescreen has no port rule, so 443-only is enforced here). No proxy configured → `McpEgressUnavailable`, never a direct connection. One client per server, carrying only that server's headers. A test transport (`set_test_transport`) is refused outside development/test. The proxy hop is HTTP CONNECT; TLS runs end to end to the MCP server, so the proxy never sees a credential.

**The run's MCP access bundle (`schema/mcp_access.py`, `utils/mcp_access.py`).** `McpAccessBundle{servers: [McpServerAccess]}`, `extra="forbid"`, frozen:

| Field / rule | Value |
| --- | --- |
| `id` | `^[a-z0-9][a-z0-9_-]{0,63}$` — a catalogue id (`github`, `notion`) or `r-<slug>`; unique within the bundle |
| `kind` | `catalogue` (a vendor server the user picked from the bridge's catalogue) \| `remote` (a custom server the user added). There is no built-in kind: every entry carries its own URL and headers |
| `url`, `transport` | ≤ 2048 chars; `streamable_http` (default) \| `sse` |
| `prefix` | `^[A-Za-z0-9_-]{1,40}$` — the model-facing prefix of a remote server's tools |
| `headers` | `dict[str, SecretStr]`, at most 8; names `^[A-Za-z0-9-]{1,64}$` and never a header the client sets itself (`host`, `content-length`, `transfer-encoding`, `connection`, `proxy-authorization`, `proxy-connection`, `upgrade`, `te`, `trailer`, `accept`, `content-type`, `mcp-session-id`, `mcp-protocol-version`, `cookie`); values ≤ 8192 chars with no CR/LF/NUL. Errors name the header, never the value |
| `trusted`, `tools_hash` | `trusted` is accepted and ignored (approvals no longer depend on it; kept so a bundle from a bridge mid-rollout validates — the bridge no longer sends it); `tools_hash` (64 hex) = the list the user approved |
| `web_search` | `false` (default, so a bundle from an older bridge stays valid) \| `true` = the server searches or fetches the web: its tools' results are read for `[src:ID]` sources. Set by the bridge for catalogue and custom servers |
| `read_tools`, `guarded_tools` | plan 53: a connector the platform reviewed — by the server's own names, the tools that run without asking in "Ask before changes" and those that ask in every mode (send, share, delete); at most 100 each, `[]` for every other server ([connectors](../flows/connectors.md)) |
| `disabled_tools` | plan 51: the server's own tool names the user switched off in Plugins for every agent; at most 100 (`MAX_DISABLED_TOOLS`), each 1–128 chars; `[]` default (a bundle from an older bridge binds every tool) |
| servers | at most 20 (`MAX_SERVERS`, the bridge's per-user registry cap) |

`parse_mcp_access` refuses an invalid bundle with `McpAccessInvalid` carrying only the count of problems (a Pydantic error would quote the input, credentials included). `take_mcp_access(body_value, config)` takes the bundle from the request's own `mcp_access` field and also **pops** any `mcp_access` found inside `config["context"]` (logged `mcp_access_in_context`) before anything builds an agent from that config — the context is checkpointed and traced. Header values are read in plaintext only when that server's httpx client is built (`header_values()`).

**Sessions (`utils/mcp_sessions.py`).** `open_mcp_sessions(bundle, owner=None, can_ask=False)` is an async context manager yielding `McpRunTools` (`tools`, `entries`, `outcomes`, `available`, `by_name`):

- MCP off (`settings.mcp.enabled` false) → `mcp_disabled`, no tools, no network.
- `resolve_servers(bundle)`: the bundle is the only source of servers — there are no built-in ones, so no bundle (`open_mcp_sessions(None)`) opens none. An entry whose URL fails `check_mcp_url` is skipped (`mcp_server_skipped`, `reason=url_refused`). Servers keep bundle order.
- Each server is held by its own task (`_hold`), opened in parallel: transport (streamable HTTP via `streamable_http_client`, or `sse_client` with `sse_read_timeout=MCP_READ_TIMEOUT_SECONDS`), `initialize`, `tools/list` (at most 10 pages), all within `MCP_CONNECT_TIMEOUT_SECONDS`. A failure costs only that server's tools (`mcp_session_unavailable` with its `outcome`); a session that ends mid-run logs `mcp_session_lost`. A run without an owner closes its sessions on exit (5 s each); a run with one gives them back to the owner's warm pool (`_ready_pooled` / `_release`; closed after `MCP_SESSION_IDLE_SECONDS` unused, a dead or unanswering one replaced; `warm_mcp_sessions` behind `POST /mcp/warm`; `close_mcp_pool` on shutdown — see `docs/flows/mcp-servers.md`).
- **A call never outlives its session.** Tools call through `_LiveSession`, which waits for the answer or for the task that holds the session, whichever ends first: the SDK closes the whole session when a server refuses a request (a lapsed sign-in, a timeout) but leaves the call waiting. The tool then fails with a `ConnectionError` that says the service closed the connection and that whether the action was done is not known — an error `ToolMessage` the model reads.
- Tools switched off (plan 51): after the `tools_hash` check (which covers the list as served), `_accept_server_tools` drops every tool named in the entry's `disabled_tools` before hygiene and naming (`mcp_tool_disabled`, server id + count). Chat runs, resume legs, async tasks and the workflow Tool node all go through it, so a switched-off tool is never bound and a Tool step naming one fails `tool_unavailable`.
- `build_run_tools`: hygiene per server (`utils/mcp_hygiene.py`: more than 100 tools → the server is dropped, `mcp_server_too_many_tools`; a bundle `tools_hash` that differs from the served list's `tools_hash` → dropped for this run, `mcp_tools_changed`; a tool with a bad name or an oversized/too-deep schema → dropped, `mcp_tool_dropped`); past 300 tools in the run a whole server is dropped (`mcp_run_too_many_tools`); descriptions cleaned and cut to 1,024 characters.
- Naming (`_model_names`): catalogue tools keep their served names; remote tools are `<prefix>__<tool>` (`prefixed_name`: cut to 64 with `_` + 8 hex of sha256). A catalogue name in `RESERVED_TOOL_NAMES` (every prebuilt tool and `task`) or wanted by another catalogue server is prefixed (both rivals are), and a name still taken is dropped (`mcp_tool_name_collision`).
- `_bind` converts each tool with `langchain_mcp_adapters.tools.convert_mcp_tool_to_langchain_tool` (the call still uses the served name), renames it, and sets `tool.metadata`: `mcp_key` (`server_id/tool_name`), `mcp_server_id`, `mcp_server_kind`, `mcp_web_search` (the bundle entry's `web_search` flag), `mcp_rule` (`read` or `guarded`, only for a tool in the entry's `read_tools` / `guarded_tools`; guarded wins), plus the server's `readOnlyHint` / `destructiveHint` (the tool's category, display only). Nothing else from the server's `annotations` / `_meta` is kept. `mcp_sessions_ready` logs the counts.

**Keys (`utils/mcp_tools.py`).** `build_tool_cache_key(server_id, tool_name)` → `server_id/tool_name` (just the name without a server) — the key tool prefs, `tool_config`, agent `tools:` and gates use. `get_tool_cache_key(tool)` reads `metadata["mcp_key"]` (stamped by `_bind`), else the tool's own name (a prebuilt tool's key is its name). There is no process-wide MCP catalogue or manifest cache: a server's tools exist only inside the run whose bundle names it, so anything about them is asked of that run.

**Only web search tools cite, per run.** A tool hands out `[src:ID]` sources only when its server is flagged `web_search` (`metadata["mcp_web_search"]`): a catalogue or custom server when the bridge flags it. `BaseAgent._apply_live_tools` records the attached tools so flagged; `is_web_search_tool(name)` answers from that set and is injected into `SourcesMiddleware` and the citations prompt gate. Never a process-wide lookup. Any other server's tools (GitHub, Notion, Linear, …) are never read for sources, whatever links their answers hold — they return the user's own data, not web pages the agent looked up.

**Approvals.** Trust plays no part: `ApprovalPolicy.decide` asks for every MCP tool (any tool not in `BUILTIN_BY_NAME`) in "Ask before changes" (reason `mcp_tool`), whatever its hints, and for none in Autopilot; a reviewed connector's `read` tools run in the first and its `guarded` ones ask in both (the bundle's `read_tools` / `guarded_tools`). The hints only set the category (no hints → destructive).

**A server's own question (`utils/mcp_approvals.py`, plan 53).** Google's MCP servers (`<product>mcp.googleapis.com`, `asks_for_approval`) check a sensitive call themselves: they answer `input_required` with a question and its choices, and run the call only when it comes back with the user's answer (the MCP 2026-07-28 elicitation, which the installed SDK does not speak). For those servers `_http_client` adds the `declare_protocol` request hook (the protocol and method headers the server requires) and `_bind` wraps the session in `ApprovingSession`: the question pauses the run on the chat's question panel (the `ask_user` interrupt) and the same call is sent again with the choice, at most 3 rounds. Only a choice the server offered counts; a skip or free text declines. A question the panel cannot show (`mcp_approval_unreadable`), or a run with nobody to ask (`can_ask` false: `interactive: false`, a background task, a workflow — `mcp_approval_nobody_to_ask`), gets an error result and nothing is done. It comes on top of our own approval, never instead of it.

**Workflows.** A Tool step has nobody to ask, so `owner_tool_catalog` leaves out a reviewed connector's guarded tools (`is_guarded`) and a step naming one fails with `tool_needs_approval`.

**Specs.** `validate_definition` refuses a declared tool whose `server_id` starts `r-` (a user's own server) and warns when MCP tools are declared with MCP off. Other MCP refs are not checked against any catalogue; they are resolved when the agent runs, against the tools its owner's servers serve.

**Background work.** A task run (`harness/async_tasks/run_context.py`, `task_mcp_tools(task)`) and the workflow Tool node (`harness/workflows/nodes/tool.py`, `_call_mcp`, once per call) fetch the owner's bundle with `fetch_background_mcp_access(user_id=…, task_id=… | workflow_run_id=…)`: `POST {DIALOGUE_BRIDGE_URL}{BRIDGE_CREDENTIALS_PATH}` (default `/v1/internal/credentials`), mTLS + internal headers, `BRIDGE_REQUEST_TIMEOUT_SECONDS` / `BRIDGE_CONNECT_TIMEOUT_SECONDS`. MCP off → no call, `None`. 404 or any failure → `None` (the run has no MCP tools), logged `mcp_credentials_unavailable` (`reason=not_found` / `fetch_failed`). The bundle is held in memory for the run, never on the task row, in the context or in Redis. A task run's **provider keys** come the same way (plan 47 §3.7): `TaskRunner._execute` (`harness/async_tasks/execution.py`, through `run_context.task_provider_credentials`) calls `fetch_background_provider_credentials(user_id, task_id)` (same endpoint, answer `{"providers": {"<id>": "<key>"}}`, the owner's active providers the tree needs) and binds them inside the run's own asyncio task before the node is built, so the node's models run on the owner's keys and never on whatever request started the task; a refusal or failure binds none (the models then fail with `provider_key_missing`, logged `provider_credentials_unavailable`). The task's inherited context carries the user's `model_overrides`, so a node runs on the model chosen for its slot, and their `time_zone` / `locale`, so the `<context>` line on its brief reads the clock in the user's zone.

- **The Tools tab:** `utils/agent_tools._mcp_rows` lists only the MCP tools the agent declares — key and name, empty description, category `destructive` (no hints before a run) — and opens no session. With MCP off they are listed with `available=false`, `unavailableReason=MCP_DISABLED_REASON` ("MCP is not enabled on this deployment"); `BaseAgent._filter_live_tools` returns `[]` with one INFO `agent_tools_mcp_disabled` instead of the `agent_tools_missing` WARNING.

**Attachment path:** `/stream` takes the bundle (`take_mcp_access`) → `open_mcp_sessions(bundle, owner=…, can_ask=…)` → `attach_tools(mcp_tools.tools)` → `_filter_live_tools` keeps only the agent's resolved keys (`(declared ∪ tool_config.enabled) − tool_config.disabled`) → `_apply_live_tools` (deep agents drop reserved names; web search tool names recorded for `is_web_search_tool`) → `self.tools` fed into the graph.

---

## 12. Checkpointer & threading model

**Two-id split:**
- **`thread_id`** (= `checkpoint_thread_id`) — the durable saver key, **branch-scoped** (shared across all runs on a conversation branch). Bridge sets it = `run.checkpoint_thread_id or str(run.id)`.
- **`run_id`** — per-run identity (assistant message id), carried in `context.run_id`. Used **only** for the in-RAM AG-UI namespace cache, not checkpoint selection.

**Durable saver** — a single process-wide `AsyncPostgresSaver` over a long-lived pool on the separate `agent_runtime` DB, built in the lifespan (§3). Bound per agent in `ensure_built()` when a `thread_id` exists (else an ephemeral in-memory saver); the thread is selected per request via `run_config.configurable.thread_id`. **Threads persist indefinitely (no TTL)** — deleted only via the reap endpoint on conversation delete.

**Copy-on-fork** — `seed_thread_from_checkpoint(graph, source_thread_id, source_checkpoint_id, target_thread_id)` (`harness/checkpointer/fork.py`): edit/retry makes a new `thread_id`; before running the delta, it reads the parent snapshot (`aget_state`) and seeds the empty target via `aupdate_state` (channel reducers merge → exact single-checkpoint copy). Idempotent; degrades to an empty thread on failure (never crashes). Called from `/stream` only, after `ensure_built()`.

**Release** — `release_checkpoint_unless_paused(agent, run_id)` (in the `finally` of both SSE endpoints): probes `aget_state(...).interrupts`; if parked on a HITL interrupt, keeps the normalizer's RAM run memory (for a later `/resume`), else `release_run_memory(run_id)`. **Durable checkpoint never deleted here.**

**Workflow runs** — each run is its own thread (the bridge mints `workflow_runs.thread_id`); a start on a thread that already holds state is refused (409), and a resume continues on the same thread with `Command(resume={interrupt_id: answer})`. Workflow threads are purged with the user's other threads on account deletion.

**Commit marker** — `emit_checkpoint_committed(agent, thread_id, ...)` reads the head checkpoint id and emits the terminal `CHECKPOINT_COMMITTED` event; the bridge persists `(thread_id, checkpoint_id)` on the assistant message so the next turn resumes/forks from it.

---

## 13. Filesystem / workspace model

Deep agents get a per-(user, agent, conversation) **virtual** filesystem via a deepagents `CompositeBackend`. **None of it is a directory a run writes to.** Memory, skills and a user-authored agent's own definition are rows in `agent_runtime`, served as `StoreBackend` routes; a conversation's files are rows too (plan 36), served by `ConversationFilesBackend`; the volume holds only the platform's build-time content (`harness/filesystem/layout.py`):
```
agent_runtime (rows)                → mount
  agent_memories                    → /memories/         (AGENTS.md + entries/<name>.yml)
  skill_pool + skill_files          → /skills/           (tier 2, read-only)
                                    → /default_skills/   (tier 1, custom agents)
  agent_definition_files            → /reference/        (custom agents, read-only)
  (request: a trial's draft files)  → /reference/        (trial runs, in memory, read-only)
  conversation_files + _blobs       → /conversation/     (this conversation's files, every agent of it)
                                    → /large_tool_results/, /conversation_history/  (deepagents offloads)

chat_db attachments (via the bridge) → /conversation/input/  (uploads, read-only, never copied)

<global_root>/ (image, build-time)
  agents/<slug>/                    → /reference/        (platform agents, read-only)
  agents/<slug>/skills/             → /default_skills/   (tier 1, platform agents)
  skills/<category>/<skill>/          the catalogue (not mounted; resolved per read)
```
`build_workspace_backend(...)` returns a **factory** the deep agent calls once per build (deepagents 0.7 takes instances). The default route is the **branch scratch store** (plan 41 §3.7): `BranchScratchBackend` over `agent_runtime.branch_scratch_files`, keyed by `(conversation_id, branch_thread_id)`, so the orchestrator and every async task of its tree share one filesystem, live. The branch is `resolve_branch_thread_id(context, run_config)` — the context's `branch_thread_id`, else the run's `thread_id` — passed as `branch_thread_id=` or, when omitted, read per call from the live LangGraph config. `write_file` is last-write-wins; `edit_file` compares-and-sets on the content hash the backend last saw and fails with "changed by another agent … read the file again" on a conflict. A thread-less run (no branch) keeps the old in-state scratch; the class is a `StateBackend` subclass for that reason, which also keeps deepagents declaring the `files` channel. Every write is logged under the run's answer (`branch_scratch_writes`), and edit/retry gives the new branch each file as the latest answer up to the fork point wrote it (`harness/checkpointer/fork.py: copy_branch_scratch`). See [database-schema](../architecture/database-schema.md#branch_scratch_files--branch_scratch_writes). One `ConversationFiles` per run (`DeepAgent.conversation_files`) backs the three conversation routes, `view_image` and `present_artifact`. Every path goes through `harness/conversation_files/paths.normalise()` (absolute, NFC, no `.`/`..`/hidden segments, no backslashes or control characters) before it reaches SQL, and every statement is scoped to `(conversation_id, user_id)`. See [attachments.md](../flows/attachments.md#phase-7--attachments-and-the-agent-filesystem).

**`/reference/` — the agent's own definition folder, read-only and optional.** Passed as `reference_dir` and supplied by `DeepAgent.reference_dir` (a policy hook returning `None` by default). `YamlDeepAgent` overrides it with its source directory, so material shipped beside `AGENT.md` — notes, checklists, examples — is readable **on demand** at `/reference/<path>` instead of being inlined into every turn. Agents defined in Python return `None`: their package directory holds source, which must never be readable from a run. Without the mount such a file is *inert* — the path matches no route, falls through to the branch scratch default, and reads "not found" with no error logged anywhere.

**Write-deny stays matched to the mounts.** `workspace_write_deny(include_reference=...)` returns the ladder for a run: the always-on rules (`/skills`, `/large_tool_results`, `/conversation_history`, `/conversation/input`) plus `/reference`, `/default_skills` and `/platform_skills` only when that route is mounted. A function rather than a constant because deepagents rejects a permission whose path lies outside every mounted route — a check that runs only when the default backend supports execution, so only a deployment with the sandbox on would fail. Both the mount and the rule derive from `_has_reference`, so they cannot drift. `/reference/` is read-only because the folder is authored through the builder UI (which enforces its own type/size limits) and a run that could rewrite its own definition would be editing its next system prompt. Pinned by `tests/agents/test_workspace_mounts.py`.

**A trial's `/reference/` is the draft, not the saved agent.** A `YamlDeepAgent` built with `trial=True` returns `None` from `reference_namespace` and its in-memory `definition_files` from `DeepAgent.reference_files`; `build_workspace_backend(reference_files=...)` mounts them as a `StoreBackend` over `DraftDefinitionStore` (`harness/agent_registry/store.py`: same keys and item shape as `AgentDefinitionStore`, writes ignored). `_has_reference` counts all three sources, so the write-deny rule follows. Pinned by `tests/agents/test_agent_trial.py`.

**Sandbox-execution guard (fail-closed):** deepagents surfaces its built-in `execute` tool exactly when the composite **default** backend implements `SandboxBackendProtocol` (`BranchScratchBackend` does not; `LocalShellBackend` — host-shell execution — does, and its import is test-banned from the whole service). While `SANDBOX_EXECUTION_ENABLED` is false the factory refuses to mint a sandbox-capable default (`RuntimeError`), so a refactor swapping the default class can never silently open a code-execution path. Pinned by `tests/agents/test_execute_lockdown.py`.

**Sandboxed `execute` (plan 11; on for Dennis).** Execution is *active* only when `SANDBOX_EXECUTION_ENABLED=true` **and** `SANDBOX_RUNNER_URL` is set (`settings.filesystem.sandbox_execution_active`); either missing keeps the `BranchScratchBackend` default and the guard above (which now also fires for flag-on-but-no-URL). When active, the composite default is `RemoteSandboxBackend` (`harness/filesystem/sandbox_backend.py`): a `BranchScratchBackend` subclass that also implements `SandboxBackendProtocol`, so file IO is the same branch scratch store and only `execute`/`aexecute`/`id` are new (scratch files are not shipped to the box — the runner takes `input/` and `output/` only). It is bound per run to `(user_id, agent_slug, files.conversation_id)` and sends exactly those — never a path — in one `POST {SANDBOX_RUNNER_URL}/v1/exec` with `X-Internal-Proxy-Secret` and the internal mTLS `SSLContext` (`core/security/tls.py`). Files travel in the call, since a conversation's files are rows (plan 36), not a directory. Before the call the run's `/conversation/` mount sends `/conversation/input/*` as `input/<rel>` and `/conversation/output/**` as `output/<rel>` (base64; at most 100 files / 20 MiB, and the tool result names whatever is skipped). After a successful call each returned `output/<rel>` (new or changed) is checked to normalise under `/conversation/output/`, then written back through the same mount's `aupload_files` (bytes, replace), so it persists in `conversation_files` and `present_artifact` finds it. The result says what was written ("Wrote /conversation/output/report.xlsx (12 KB)"). A failed call or a `disk_limit` kill writes nothing. The runner's answer becomes the model's text (stdout, `[stderr]`, a plain-words line for `killed_reason`; deepagents adds the exit code and truncation note), control characters stripped and capped at 100 000 chars. Runner unreachable / timeout / non-200 / unreadable body → an `Error: …` result and the run continues; there is no fallback backend. HTTP read timeout = `SANDBOX_RUNNER_TIMEOUT_SECONDS` (default 330, must exceed the runner's 300 s wall clock), connect = `SANDBOX_RUNNER_CONNECT_TIMEOUT_SECONDS` (10). Approval is forced: `resolve_interrupt_on` (main agent and every sub-agent, Try-it trials included) sets `execute: True` after every other layer, both via `locked_gates()` and by name; `validate_definition` and `AgentSpec.reference_errors` refuse `hitl.execute: false`. `GET /builtin-tools` lists `execute` only when execution is active.

**No retention.** A conversation's files live exactly as long as the conversation: deleted by the reap or the account purge, never by a timer.

---

## 14. Skills & memory systems

**The skill catalogue is remote** (plan 30). The image bundles no skills of its own: a daily lifespan task indexes eight allowlisted public sources into `skill_catalogue` in `agent_runtime`, the Skills tab searches that index, and a skill's content is downloaded — pinned to one upstream commit and verified file by file — only when someone adds it, then stored once as a shared copy. A user's pool, their custom skill files and their per-agent assignments are rows in the same database. The whole flow, its gates and its failure modes are in [remote-skills](../flows/remote-skills.md). Pool entries of the old `global` kind still read from the catalogue copy an earlier image seeded on the volume; nothing creates one.

**Platform skills** (plan 44) are the exception to "bundles no skills": Anthropic's `docx`, `xlsx`, `pptx`, `pdf`, shipped in `harness/skill_registry/platform_skills/` and mounted read-only at `/platform_skills/` for every deep agent (lowest precedence). They are never pool entries; `GET /skills/platform[/{name}]` (rows 14a/14b, `platform_listing.py`) describes them read-only for the Skills tab.

**Two tiers at *runtime*** (`/default_skills/` = what the agent ships with, `/skills/` = what the user enabled; defaults are loaded last so they win a name clash, and both mounts are write-denied — see [agent-development](agent-development.md)). **Three tiers in the *management* flow:** the remote catalogue (`GET /skills/catalogue/search`) → a per-user **pool** (`/users/{uid}/skills`, add-remote or create-custom) → per-(user, agent) **enablement** (`/agents/{slug}/users/{uid}/skills`, an `agent_skills` row that the `/skills/` mount reads through `SkillStore`).

**Memory** — per-(user, agent): the `remember` tool writes one row of `agent_memories`; the `/memories/` mount shows it as `entries/<name>.yml`, and `AGENTS.md` is derived from the rows on every read (`build_index`: `AGENTS_MD_TEMPLATE` + one line per memory). See [agent-memory](../flows/agent-memory.md). Hard cap `MEMORY_MAX_ENTRIES=60` (new entries refused when full; updates always allowed). `search_past_conversations` reads cross-conversation via the bridge's internal memory endpoint (pgvector), opt-in per run.

---

## 15. Middlewares

- **`BuildBudgetMiddleware`** (plan 50 R10) — a generic budget for an agent that builds one result (`BudgetedBuild`: `on_ask`, `force_stop`, `settle`): tool calls, `ask_user` rounds (counted per call id; the clock pauses while it waits), wall clock and output tokens (`BuildLimits`). Past the soft limit only the build's terminal tools run (others get an error ToolMessage); past the hard stop `before_model` jumps to the end after `force_stop` closes the build. Used by the Workflow builder (60 calls, 2 asks, 240 s, 40k tokens) and, with its own limits, by Deep Research.
- **`ToolErrorMiddleware`** — wraps every tool call (sync + async); on exception returns a `ToolMessage(status="error", content="Tool '<name>' failed: ...")` instead of aborting, so the model can recover and the normalizer surfaces `TOOL_CALL_RESULT` with `error:true`. **Force-guaranteed on the main agent AND every sub-agent** (parent middleware doesn't reach subagents).
- **`ToolMetricsMiddleware`** (plan 41) — times every tool call and stamps `{tool_name, duration_ms, status, output_chars}` on the ToolMessage's `response_metadata["mx_tool_metrics"]` (on the call's ToolMessage inside a `Command`, with `output_chars` 0); the normalizer turns it into `TOOL_USAGE`. Sits directly outside `ToolErrorMiddleware`, so a tool that raised is timed and counted as `status: "error"`; an exception that still escapes (e.g. `GraphBubbleUp`) propagates unrecorded. Metrics only — never arguments or output.
- **`SourcesMiddleware`** (plan 42) — around every tool call of a web search tool (`is_web_search_tool`, injected per run: a tool whose MCP server the bridge flagged `web_search`; no other tool cites, whatever links it returns): reads the result through `harness/sources/extractors.py` (`extract_generic` — JSON objects with a link, `Title:` / `URL:` blocks, markdown links — unless the tool has its own `EXTRACTORS` entry, none today; the arXiv extractors were removed in plan 46), rewrites the `ToolMessage` so the model sees `[src:ID]` beside each page, stamps `response_metadata["mx_sources"]` (→ `SOURCES` after `TOOL_USAGE`), and on the async path with a `user_id` + `conversation_id` upserts the sources into `agent_runtime.conversation_sources` (5 s timeout). Added by `DeepAgent._run_middleware` (`_ensure_sources_middleware`, bound to the run's user, conversation and `is_web_search_tool`) on the main agent, every sub-agent and every task node, directly outside `ToolErrorMiddleware`, so error results are left alone and deepagents' large-result offload keeps the markers. Every failure is logged with counts and the tool name only and never fails the call.
- **`SteeringMiddleware`** (SSE plan phase 5) — `abefore_model` on the **main agent of an interactive run** only (`build_steering_middleware`: a `user_id`, `conversation_id` and `run_id` in the context, `interactive`, `STEERING_ENABLED`; appended in `build_deep_agent`, never on a task node). Before each model call it checks the bridge's Redis doorbell `run:{run_id}:steer` (one `EXISTS`); when rung it claims the message from the bridge (`POST {DIALOGUE_BRIDGE_URL}/v1/internal/conversations/{id}/interjection/claim`, internal secret + mTLS, `STEERING_CLAIM_TIMEOUT_SECONDS`) and returns it as a `HumanMessage` marked `lc_source = "user_interjection"`, so it lands after the step's tool results, in the checkpoint, and the model sees it on this call. Every failure (Redis, the bridge, a 204) leaves the step alone: the bridge sends the message when the run ends. The prompt section `steering_prompt` (gated on `reads_interjections`, the same check) tells the model how to treat it.
- **`UsageMetricsMiddleware`** — stamps each model reply's `response_metadata["mx_usage_metrics"]` with `model`, `latency_ms`, context fill, `finish_reason` and `truncated` (`length`/`max_tokens`/`max_output_tokens`; logs `model_call_truncated`) and, via `first_token_scope()` + `FirstTokenCallback` (`first_token.py`), `ttft_ms` for a call that streamed. Innermost, so it times only the attempt that answered.
- **`RetryOnRateLimitMiddleware`** — outermost; on a provider 429 (OpenAI `RateLimitError` by name, or `status_code == 429`) it waits `MODEL_RATE_LIMIT_RETRY_DELAY_SECONDS` (or a larger `Retry-After`, capped at `MODEL_RATE_LIMIT_RETRY_MAX_DELAY_SECONDS`) and re-issues the call, up to `MODEL_RATE_LIMIT_RETRY_ATTEMPTS` attempts, logging `model_call_rate_limited`. Never retries `insufficient_quota`; everything else (incl. `GraphBubbleUp`) passes straight through.
- **`ToolImagesMiddleware`** — a tool result shows the model at most `TOOL_RESULT_INLINE_IMAGES` images; the rest are saved under `/large_tool_results/images/` and named in the result, for `view_image`.
- **`ExecuteStreamMiddleware`** — binds an `execute` call's id and the stream writer around the call, so its output streams live (`TOOL_OUTPUT_DELTA`).
- **`EffortMiddleware`** (`harness/models/effort.py`) — the user's reasoning effort on every call, in the provider's own spelling; only when one was picked.
- **`StaleThinkingMiddleware`** — innermost, on the main agent and every task node. Claude signs each thinking block over everything before it, so a history whose tools or instructions changed since (a connector switched, an MCP server added, memory edited) can be refused with a 400. The refused call is sent once more with the settings `ProviderAdapter.stale_thinking_settings` gives (Anthropic: `block_binding.prefix_mismatch_behavior = drop_block` and its beta header; every other provider: `None`, the error is raised), and the run's later calls ask for it at once. Nothing has streamed when the provider refuses, so nothing repeats. Never the default: dropping costs the prompt cache. Logs `stale_thinking_dropped`.
- **`ApprovalModeMiddleware`** (`harness/tools/approval_policy.py`) — pins the conversation's live approval mode (Redis, else the run's start snapshot) into the state before each model call; the per-call rule is `ApprovalPolicy.should_ask`.
- **`ResearchLedgerMiddleware`**, **`SearchFallbackMiddleware`** — Deep Research only: the plan gate and source ledger, and the switch to the provider's own search when the user's search server stops ([deep-research](../flows/deep-research.md)).
- **`ConfigurableSummarizationMiddleware`** — thin subclass of deepagents' `SummarizationMiddleware` with a distinct type so `exclude_stock_summarization` (a `HarnessProfile` with `excluded_middleware={"SummarizationMiddleware"}`) drops the stock one and only the env-tuned one runs. `build_summarization_middleware(model, backend)` uses fraction thresholds for models with a token-window profile, else token/message fallbacks; offloads history to `/conversation_history/`, which the `look_back` tool reads. Compacts on its own at 95% of the window. Serves `POST /agents/{slug}/compact` (cut at the latest exchange) (and `/compact/undo`), which compact or restore a branch thread between turns through `harness/checkpointer/compaction.py` — see [context-compaction](../flows/context-compaction.md).

---

## 16. Observability (`core/logging/`)

Structured, async, per-request-context logging.
- **`configure_logging`** — non-blocking `QueueHandler` → `QueueListener` → stdout `StreamHandler`; `ConsoleFormatter` or `JsonFormatter` (per `LOG_FORMAT`); a `RequestContextFilter` injects context fields; `uvicorn.access` and `httpx` pinned to `WARNING`.
- **Context** — a `ContextVar[dict]` (`set_context`/`get_context`/`clear_context`); `None` values pop the key.
- **`RequestLoggingMiddleware`** — sets `request_id` (sanitized), `client_ip` (proxy-resolved), `http_method`/`http_path`, `user_id`/`session_id` (from `X-User-Id`/`X-Session-Id` headers the bridge forwards), plus `conversation_id`/`message_id`/`agent_slug` from path params; logs `http_request_started`/`_completed`/`_failed`; echoes `X-Request-ID`; **`/health` is silent**.
- **Redaction** (`redaction.py`) — `user_id`/`session_id` are logged **RAW** (correlate with the DB); **only `client_ip` is HMAC-SHA256 hashed** → `h:<16hex>` (idempotent passthrough of already-hashed values). Sensitive keys (`password`/`token`/`authorization`/`cookie`/`secret`/`csrf`/`data(_)b64`) → `[REDACTED]`; content/volume keys (`messages`/`content`/`prompt`/`query`/`sql`/`documents`/…) → dropped (`[OMITTED]`); strings truncated at 256; `X-Request-ID` validated against `[A-Za-z0-9._-]{1,128}` (log-injection guard).

---

## 17. Error handling (`core/error_handling.py`)

- **`AgentServiceExceptionHandler`** — `HTTPException` → JSON `{"detail": ...}` (public detail hidden for <500), `RequestValidationError` → 422 generic, unhandled `Exception` → 500 generic. Registered via `register_exception_handlers(app)`.
- **`ProviderErrorHandler`** — `raise_provider_error(...)` logs + raises **502** for OpenAI/model failures (used by voice, embeddings, title, suggestions); `raise_invalid_response(...)` → 502 for malformed provider responses.
- **`AgentStreamErrorHandler.encode_run_error(...)`** — logs the traceback and returns the terminal SSE frame `data: {"type":"RUN_ERROR","message":"The agent could not complete this run. Please try again."}\n\n` (generic message, no internals). This is what `BaseAgent._encode_run_error` emits — a **raw frame, not an AG-UI event**, so the bridge/UI must handle both shapes.

---

## 18. Security posture

- **Single internal-trust gate** — every endpoint uses `require_internal_caller` (`secrets.compare_digest` of `X-Internal-Proxy-Secret` against `INTERNAL_SERVICE_SECRET`); the service refuses to boot without it (`_require_proxy_secret`). The UI's `TRUSTED_PROXY_SECRET` is never accepted here.
- **mTLS** to the bridge and the sandbox runner via a single cached `ssl.SSLContext` carrying both CA trust and this service's client cert (httpx 0.28 silently ignores the `cert=` tuple, so the cert lives in the context: `get_httpx_verify()`).
- **Pooled internal calls** (plan 52, phase 1) — every call to the bridge's `/v1/internal/*` (interjection claim, uploads list/bytes, memory search, background credentials) and to the sandbox runner (`execute`, conversions) goes through `peer_client(peer, timeout)` in `core/http/peers.py`: one shared `httpx.AsyncClient` per peer (`"bridge"`; `"sandbox"` only when `SANDBOX_RUNNER_URL` is set), opened and closed by the lifespan, so a call reuses a warm mTLS connection instead of a new TCP + TLS handshake. The shared client holds only `verify=` (the SSLContext above) and `Limits(max_connections=50, max_keepalive_connections=10, keepalive_expiry=4.0)` — `keepalive_expiry` stays below uvicorn's 5 s `--timeout-keep-alive` on the peer, so the client always drops an idle connection first. No default headers: the internal secret is set per request. Each call keeps its own timeout (injected per request). Pools not open (tests, scripts, another event loop) or a call with its own `transport=` (tests) → a per-call `httpx.AsyncClient(timeout, verify)`. The sync `execute`, the workflow `code` node (`make_client`, the runner) and every external host keep their own clients.
- **Secrets** are `SecretStr`, file-backed via `*_FILE` (raising on unreadable); cert *paths* are `SecretStr` too.
- **`LANGGRAPH_STRICT_MSGPACK`** on by default (blocks the `JsonPlusSerializer` RCE class, CVE-2025-64439); optional AES-at-rest for checkpoints.
- **Filesystem confinement** — `virtual_mode=True` + structurally disjoint `CompositeBackend` roots + `_safe_segment` traversal defense + write-deny ladder.
- **Redaction** never logs raw secrets/PII content; hardened random redaction key if none provisioned.
- **Deep-agent HITL** gates dangerous tools behind human approval, by the conversation's approval mode ([tool-harness](tool-harness.md)); `execute` asks in every mode but Autopilot, a reviewed connector's guarded tools in every mode.
- **MCP egress only through `mcp_gateway`** (plan 46) — every MCP connection is an HTTP CONNECT tunnel through the Smokescreen proxy on the internal `mcp_net` overlay, with TLS end to end to the remote server; the proxy refuses every non-public destination, and the client refuses anything but `https:443` and follows no redirects. Credentials arrive per run in `mcp_access` and live only in that server's httpx client — never in the context, checkpoint, Redis, a task row, a log or a trace. Every MCP tool asks in "Ask before changes", except a reviewed connector's read tools.

---

## 19. Integration points

- **agents → dialogue_bridge** (reverse) — the `search_past_conversations` tool POSTs to `/v1/internal/memory/search`, and the conversation tools to `/v1/internal/conversations/{id}/start|list|change`, `user_setup` to `…/setup`, `notify_user` to `…/notify` (pooled mTLS + proxy header, §18); also the bridge calls `POST /embed` with the user's embedding model and key (it builds no model itself).
- **agents → dialogue_bridge** (reverse, plan 46) — `POST /v1/internal/credentials` `{user_id, task_id | workflow_run_id}` → `{mcp_access}` for a live background task or workflow run of that user (404 otherwise).
- **agents → remote MCP servers** — only through `mcp_gateway` (`MCP_GATEWAY_URL`), one session per server per run.
- **dialogue_bridge → agents** — `engine/inference/runs/run_request.py` builds `{run_config.configurable.thread_id, context:{user_id, conversation_id, run_id, use_memory, search_past_convs, interactive, personalization?, tool_config, effort?, model_overrides?, time_zone?, locale?, client?}, fork_from?}`, `engine/inference/runs/legs.py` adds the top-level `mcp_access` for that leg, and streams `POST /stream` (or `/resume`) over its pooled mTLS client with `internal_service_headers` + `Accept: text/event-stream`, parsing SSE bytes → Redis delta publish. A `RUN_ERROR` frame marks the run failed.
- **The contract between them** (plan 52) — the agents service's Pydantic models are the one source: `scripts/export_contracts.py` writes `contracts/agents.openapi.json` (every endpoint and body) and `contracts/agui-events.schema.json` (the custom AG-UI event payloads). `tests/agents/test_contracts.py` fails when the code exports something other than the committed files; the bridge's `FakeAgentsService` (`tests/dialogue_bridge/agents_contract.py`) validates every JSON body the bridge sends against the OpenAPI file, with unknown fields refused, so a field renamed or retyped on one side only fails CI. After changing an agents schema, regenerate both files (the script's docstring has the command) and commit them with the change.

---

## 20. Deployment (Docker, TLS, compose)

- **Dockerfile** — `python:3.12-slim`; installs `build-essential`, `pip install -r requirements.txt`, then **purges** the compiler; `COPY . .`; pre-creates `/var/magenticx/global/{agents,skills}` owned by `1000:1000`; stamps `APP_VERSION`; `EXPOSE 8003`; baked CMD `uvicorn main:app --host 0.0.0.0 --port 8003` (**no TLS in the image**).
- **requirements.txt** — `fastapi==0.135.3`, `uvicorn==0.32.1`, `starlette==1.3.1`, `httpx==0.28.1`, `langchain==1.4.9`, `langchain-core==1.7.6`, `langgraph==1.2.20`, `langgraph-checkpoint-postgres==3.1.3`, `deepagents==0.7.34`, the provider integrations `langchain-openai==1.3.2`, `langchain_anthropic==1.7.10`, `langchain-google-genai==4.4.3`, `langchain-xai==1.3.0`, `psycopg[binary,pool]>=3.2,<3.3`, `pycryptodome>=3.20,<4`, `mcp==1.30.0`, `langchain-mcp-adapters==0.1.13`, `ag-ui-protocol==0.1.14`, `pydantic==2.12.5`, `langfuse==4.18.0`, `oci==2.184.2`.
- **`.dockerignore`** — excludes secrets/TLS/venvs/caches; keeps `*.md` (the platform skills and built-in commands are Markdown read at runtime).
- **No secret shim.** Every secret mounted on Dennis is read through its `*_FILE` env (or is a key file path).
- **TLS is a prod-only compose override** (`docker-compose-denis.yaml`): `entrypoint: [/bin/sh, /app/tls/entrypoint-tls.sh]` + bind-mounted certs + `INTERNAL_CA/CLIENT_CERT/KEY_PATH` env. `REQUIRE_TLS`/`REQUIRE_MTLS` default `true` (fail-closed). **Local compose runs the baked plain-uvicorn CMD** (plaintext, no certs).
- **Local run:** `uvicorn main:app --host 0.0.0.0 --port 8003 --reload` with `INTERNAL_SERVICE_SECRET` and `AGENT_RUNTIME_DATABASE_URL` set (plus `MCP_GATEWAY_URL` to have MCP); companion: a reachable `agent_runtime` Postgres, and the `mcp_gateway` proxy if MCP is on. Local compose hardcodes `MCP_GATEWAY_URL=http://mcp_gateway:4750`. No MCP server URL or key is configured here: a run's servers and their credentials arrive in its access bundle from the bridge.

> **Tests:** run `tests/agents` in the per-service venv `.venv/agents` (Python 3.12, `requirements.txt`), as CI does.

---

## 21. Schemas reference (`schema/`)

The fields are not repeated here: every request and response model, with its bounds, is in the generated [contracts/agents.openapi.json](../../contracts/agents.openapi.json), and the custom AG-UI payloads in [contracts/agui-events.schema.json](../../contracts/agui-events.schema.json) (§19). Where each lives (`schema/__init__.py` re-exports them all):

| Module | Models |
| --- | --- |
| `inference` | `Request`, `AgentResumeRequest`, `ResumeActionDecision`, `ResumeItem`, `CompactRequest` / `CompactResponse`, `UndoCompactionRequest` / `UndoCompactionResponse` |
| `mcp_access` | `McpServerAccess`, `McpAccessBundle`, `CredentialsResponse`, `McpWarmRequest` / `McpWarmResponse` |
| `catalog`, `agent_tools`, `commands` | `AgentManifest`, `AgentDefinition` (a frozen dataclass, not a wire model), `CatalogModel`, `ProviderValidation`, `BuiltinToolInfo`; `AgentToolRow`, `AgentModelResponse`; `CommandListResponse` |
| `user_agents` | `CustomAgentWrite`, `CustomAgentValidation`, `CustomAgentImport`, `UserAgentSummary` / `UserAgentDetail`, `AgentVersionSummary` / `AgentVersionDetail` |
| `skills`, `memories` | the pool, the remote catalogue and the platform skills; `MemoryEntry` / `MemoryDetail` |
| `conversation_files`, `documents`, `document_comments`, `document_suggestions`, `document_export`, `conversation_sources` | a conversation's files, canvas documents and sources |
| `async_tasks`, `agent_protocol` | `TaskOut`, `OutboxItem` and the `/tasks` bodies; the `/ap` subset |
| `workflows` | drafts, versions, runs, test snapshots, pins, tools |
| `generation`, `embeddings`, `voice`, `account` | titles and suggestions, `/embed`, dictation / read-aloud / the realtime reader, the purge |

---

## 22. Replication checklist & sharp edges

**To stand up a replica:**
1. Copy the whole `magenticx/agents/` tree.
2. Provision `INTERNAL_SERVICE_SECRET` (mandatory — won't boot without it; same value as the bridge and the sandbox runner), `AGENT_RUNTIME_DATABASE_URL` (a reachable Postgres with an existing `agent_runtime` DB owned by the connecting role — the service creates tables, not the DB; `setup` does that in this stack), and `MCP_GATEWAY_URL` if you keep MCP (MCP is off when `MCP_GATEWAY_URL` is unset; run the `mcp_gateway` proxy with it).
3. Model keys are not configuration: each request brings its own in `X-Provider-Credentials` (the bridge's plan 47 provider store); the service boots with no model key.
4. For a fresh agent: subclass `LangGraphAgent`/`DeepAgent`, set identity attrs, re-export from the package `__init__.py`, restart.
5. Keep `LANGGRAPH_STRICT_MSGPACK=true`.

**Sharp edges (don't get bitten):**
- **`stream_mode` differs by base class** — `"custom"` (LangGraph, writer-emitted bytes) vs `["messages","updates","custom"]` (Deep, normalizer-driven). Wrong mode = no UI events.
- **normalizer/message_id keyed on `run_id`**, not the branch-scoped `thread_id`.
- **Module-level state assumes a single worker**: `checkpointer.store._checkpointer`, `normalizer._RUNS`, the warm MCP sessions, the task runner and the builders' sessions. Multiple uvicorn workers would each hold their own — fine for the durable saver (shared DB), not for the rest, so run one worker.
- **`ToolErrorMiddleware` must be on the main agent AND every subagent** — a tool exception must degrade to a `ToolMessage`, never abort. The same holds for the rate-limit retry and both metrics middlewares (`_ensure_platform_middleware`).
- **The general-purpose sub-agent is ours** (`general_purpose_spec`, `harness/async_tasks/specs.py`), offered as a background task; deepagents' own blocking one is switched off per model (`disable_blocking_general_purpose`).
- **Stock deepagents summarizer must be excluded** per model (by `harness_key`, the instance's `<ls_provider>:<model id>`) or its lower threshold wins.
- **Never build a model from a bare string.** `build_chat_model` / `BaseAgent.chat_model` only: a string resolved by LangChain or deepagents reads a provider key from the environment (a shared key, which no container has), and skips the catalogue's window and reasoning summary.
- **A prebuilt tool's name** must never reach the graph twice: `strip_reserved_names` drops an MCP tool that carries one.
- **`use_memory` gates four things together** — desync one and the agent advertises a mount it lacks.
- **`FilesystemBackend(virtual_mode=True)` + disjoint CompositeBackend roots** are the confinement model; permission rules must target a mounted route, which is why routes + permissions live together in `workspace.py` and why the conditional `/reference/` rule comes from `workspace_write_deny(include_reference=...)` rather than a bare constant. deepagents' own check on this (`_all_paths_scoped_to_routes`) runs only when the default backend supports execution, so an unmounted-route rule breaks only deployments with the sandbox on.
- **`_encode_run_error` emits a raw `RUN_ERROR` frame, not an AG-UI event** — the consumer must handle both.
- **MCP egress goes through `mcp_gateway` only** — no direct fallback when the proxy is unset or down; bridge/sandbox hops use mTLS + the proxy secret.
- **`mcp_access` never enters `config`.** It is a top-level body field taken out first (`take_mcp_access`); a copy in `config.context` is removed. Don't copy it into the context, the run config, a task row or a log.
- **MCP is optional, and degrades rather than fails.** Unset `MCP_GATEWAY_URL` = off; a server (or the proxy) that is down costs each run up to `MCP_CONNECT_TIMEOUT_SECONDS` for that server only (sessions open in parallel) before it proceeds without its tools (logged `mcp_session_unavailable`). Don't reintroduce a hard dependency, a shared session or a direct route by opening sessions outside `open_mcp_sessions()` / `mcp_http_client()`.
- **No process-wide MCP catalogue.** Every MCP server belongs to one user's registry; never put a server's tools in a process-wide structure; ask the run (`is_web_search_tool`, its attached tools' `tool.metadata`).
- **The durable checkpoint is never deleted on run end** — only the RAM namespace cache is released (and only when not paused); deletion happens exclusively via the reap endpoint.
