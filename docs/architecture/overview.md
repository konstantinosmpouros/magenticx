# Architecture Overview

This document describes the full mAgenticX platform: every service, its port, its responsibilities, how services talk to each other, and how the whole system is deployed.

---

## Services at a Glance

| Service | Container | Port | Technology |
| --- | --- | --- | --- |
| agentic_ui | `agentic_ui` | **8050** | React 18 + Vite, served by nginx |
| dialogue_bridge | `dialogue_bridge` | **8002** | FastAPI — BFF (backend-for-frontend) |
| agents | `agents` | **8003** | FastAPI — LangGraph + DeepAgents runtime |
| rag_service | `rag_service` | **8001** | FastAPI — Chroma vector retrieval + DuckDB SQL |
| vectordb | `vectordb` | **8000** | ChromaDB 0.6.3 — vector store |
| chat_postgres | `chat_postgres` | **5432** | PostgreSQL 16 + **pgvector** (`pgvector/pgvector:pg16`) — relational store (`chat_db` + `agent_runtime` DBs); pgvector backs per-message conversation embeddings |
| setup | `setup` | — | One-shot job (psql, Alpine + the psql client): as `admin`, creates the per-service roles `bridge_app` (owns `chat_db`) and `agents_app` (owns `agent_runtime`) and the `agent_runtime` DB, then exits |
| redis | `redis` | **6379** | Redis 7.4 — the run and background-task event streams, plus the logout list, sign-in state, rate-limit counters and small caches |
| mcp_gateway | `mcp_gateway` | **4750** | Egress proxy for MCP traffic — Stripe Smokescreen (plan 46): the one door out for the agents' MCP sessions and the bridge's MCP test / OAuth calls; public internet only. Not an MCP server |
| sandbox_runner | `sandbox_runner` | **8090** | Runs `execute` in gVisor boxes — optional sibling project [sandbox](https://github.com/konstantinosmpouros/sandbox), not in this repo's composes |

---

## Full System Map

```mermaid
flowchart TB
    Browser["Browser<br/>(React SPA)"]

    subgraph frontend_net["frontend network"]
        nginx["nginx<br/>agentic_ui :8050"]
    end

    subgraph backend_net["backend network"]
        bridge["dialogue_bridge<br/>:8002"]
        agents["agents<br/>:8003"]
        rag["rag_service<br/>:8001"]
        chroma["vectordb (Chroma)<br/>:8000"]
        pg["chat_postgres (PG)<br/>:5432"]
        redis["redis<br/>:6379"]
    end

    subgraph mcp_net_box["mcp_net (internal)"]
        mcp["mcp_gateway<br/>:4750 (egress proxy)"]
    end
    sandbox["sandbox_runner<br/>:8090 (optional sibling)"]
    remote["remote MCP servers<br/>(GitHub, Notion, a user's URL…)"]

    Browser -->|"HTTPS (REST + SSE)"| nginx
    nginx -->|"rewrite /api/ → /v1/"| bridge
    bridge -->|"SSE stream"| agents
    bridge -->|"chat_db"| pg
    bridge -->|"XADD / XREAD inference event log"| redis

    agents -->|"agent_runtime (AsyncPostgresSaver)"| pg
    agents -.->|"REST (no caller today)"| rag
    agents -.->|"MCP sessions (CONNECT)"| mcp
    bridge -.->|"test connection, OAuth (CONNECT)"| mcp
    mcp -->|"TLS tunnel, port 443<br/>(mcp_egress_net)"| remote
    agents -.->|"POST /v1/exec (mTLS on Dennis)"| sandbox
    agents -->|"task event streams"| redis
    agents -->|"internal routes: memory search,<br/>uploads, credentials"| bridge
    agents -->|"REST, the user's own key"| Providers["Model providers<br/>(OpenAI, Anthropic, Google, xAI, admin endpoints)"]

    rag -->|"REST"| chroma
    rag -->|"REST, the caller's key"| Providers
```

---

## Phase 1 — agentic_ui (Frontend)

The browser application is a React 18 SPA built with Vite and served in production by nginx. nginx is also the reverse proxy that routes browser API calls to `dialogue_bridge`.

### Responsibilities

- Renders the chat interface, sidebar, voice controls, and settings panels
- Manages client-side session state (localStorage `mx_auth_session` + IndexedDB `mx_ui_state`)
- Opens a Server-Sent-Events stream per active inference run to observe streaming events, with automatic reconnect + cursor-based replay on transient failures
- Opens voice mode: the microphone, the turn detector, the spoken answer

### State architecture & routing

The chat workspace is a **layout-route shell + route views**, with shared state in a **Zustand store** (`magenticx/agentic_ui/src/shared/stores/workspaceStore.ts`):

- **`WorkspaceShell`** ([app/WorkspaceShell.tsx](../../magenticx/agentic_ui/src/app/WorkspaceShell.tsx)) is the persistent shell — sidebar, search, profile/dialog modals, and the chrome. It renders `<Outlet/>` and **never unmounts** across the chat routes. All workspace logic (state, hooks, handlers, effects) lives in the `useChatWorkspace` hook it calls.
- **Route views** render in the Outlet: [`pages/ChatView.tsx`](../../magenticx/agentic_ui/src/pages/ChatView.tsx) for `/` and `/c/:conversationId` (header + message body + composer), [`pages/AutomationsView.tsx`](../../magenticx/agentic_ui/src/pages/AutomationsView.tsx) for `/automations` (the old `/tasks` redirects there, query kept). `SharedConvPage` renders the shell directly with `<ChatShell><ChatView/></ChatShell>` (the `children ?? <Outlet/>` slot) for full shared conversations.
- **`workspaceStore` (Zustand)** holds the shared reactive data (auth/user, agents, conversations + pagination, the open conversation, selected agent, preferences, tools/skills, sidebar/profile UI) with **setState-compatible setters**, so the existing hooks and `create*Handlers` factories consume them unchanged. Consumers subscribe with selectors. The store also carries the per-render **workspace bundle** (`workspace` slice) that `ChatShell` writes each render and the views read via `useChatWorkspaceContext()` — one state mechanism, no parallel React context.
- The **URL is the single source of truth** for the open conversation (see [conversation-management.md](../flows/conversation-management.md)). Voice mode is in-component state with no route.

### nginx Reverse Proxy

nginx is the only publicly exposed port (8050). It does three things:

1. **Serves the SPA** — all non-`/api/` routes return `index.html`
2. **Proxies API traffic** — `/api/` prefix is stripped; requests are forwarded to `dialogue_bridge:8002`
3. **Marks the request** — sets `X-Internal-Proxy-Secret` to `TRUSTED_PROXY_SECRET` on every forwarded request, so the bridge trusts the forwarded client IP (and nothing more)

Key nginx settings:

- `client_max_body_size 50M` — supports attachment uploads
- `proxy_buffering off` — required for SSE and large file streaming
- Live streams — a dedicated `^~ /api/v1/inference/runs/` location and a regex location for `^/api/v1/(conversations|tasks)/[^/]+/[^/]+/events$` set `Connection ""`, `proxy_buffering off`, `gzip off`, pass the bridge's `X-Accel-Buffering` on, and bump `proxy_read_timeout`/`proxy_send_timeout` to 3600s for long-lived SSE observers
- `resolver 127.0.0.11` — deferred DNS resolution for Docker service names
- `proxy_set_header` chain — overwrites client IP headers with nginx `$remote_addr` before forwarding to the bridge

### Key Paths

| URL Pattern | Handler |
| --- | --- |
| `GET /` | nginx → SPA (`index.html`) |
| `GET /api/v1/*` | nginx → `dialogue_bridge:8002/v1/*` |

---

## Phase 2 — dialogue_bridge (BFF)

`dialogue_bridge` is the backend-for-frontend. Every browser request goes through it. It manages authentication, sessions and conversation persistence, and owns every inference run.

### Responsibilities

- Authenticates users (OpenID Connect sign-in — Microsoft Entra and Oracle on Dennis, or any OIDC IdP — → HSM-signed JWT access + refresh cookies)
- Manages conversations, messages, and attachments in PostgreSQL
- Persists the per-run AG-UI event log in Redis Streams (`inference:run:{id}:events`) and serves its observers (SSE at `GET /v1/inference/runs/{user}/{run}/events`) with cursor-based replay
- Consumes the agents-service SSE stream from inside the detached `InferenceRunManager` task, accumulates the runtime state in memory, and appends each parsed event to Redis
- Handles voice mode's audio calls (a spoken turn transcribed, the answer spoken) on the user's OpenAI key
- Serves TTS audio and dictation transcription
- Runs the **Scheduled Tasks** loop: a single `asyncio` task started in the FastAPI lifespan that claims due jobs (`SELECT ... FOR UPDATE SKIP LOCKED`) and fires them headlessly through the same inference pipeline. The bridge stays single-replica (the in-process `InferenceRunManager` already assumes it); the SKIP-LOCKED claim guards against the deploy-overlap double-fire.
- Owns **workflow runs** (plan 38): proxies workflow definitions to the agents service, runs each run's stream in a background `WorkflowRunManager` leg, persists every event to `workflow_runs` / `workflow_run_events` before publishing it to Redis (`workflow:run:{id}:events`), and serves history + live tail over SSE; a watchdog fails stalled legs and expired approvals — see [workflows](../flows/workflows.md)
- Owns **per-user MCP servers** (plan 46): the registry (`user_mcp_servers`, `mcp_catalogue_entries`), test connection, the OAuth client, the `mcp.json` view, and the **MCP access bundle** it builds for every run leg from the run owner's rows and secrets — see [mcp-servers](../flows/mcp-servers.md)
- Decides what is a **connector**: a catalogue service the user signs in to with their own account (Notion, Linear, Gmail, Slack …). It is the same registry row, but its tools are on for every agent, with one on/off switch and a Read only / Read & write choice — see [connectors](../flows/connectors.md)
- Owns the **per-user secrets store** (`user_secrets`): MCP credentials, OAuth tokens and model-provider keys, envelope-encrypted under the OCI KMS HSM key `DenisUserSecretsKey`; writes need a fresh Microsoft sign-in — see [secrets](secrets.md)
- Owns **model providers per user** (plan 47): the provider states (`user_providers`), the per-agent model choice (`user_agent_model_overrides`), the picker rule, the run-start checks (`409 provider_inactive` / `provider_key_invalid`, `428 provider_key_missing`, never a fallback) and the delivery of the run owner's keys to `agents` in `X-Provider-Credentials` on every model-backed call — see [keys-and-providers](../flows/keys-and-providers.md)

### Router Structure

All routes are mounted under the `/v1/` prefix by FastAPI's app router.

| Router | Prefix | Key Endpoints |
| --- | --- | --- |
| `auth_router` | `/v1/auth` | `GET /config`, `GET /oidc/login`, `GET /oidc/callback`, `GET /session`, `POST /session/refresh`, `POST /logout`, the signed-in accounts (`/accounts…`) |
| `sign_in_methods_router` | `/v1/auth` | linked sign-in methods |
| `devices_router` | `/v1/auth` | the devices an account is signed in on |
| `app_sign_in_router` | `/v1/auth/app` | the mobile app's sign-in |
| `inference_router` | `/v1/inference` | start, observe (SSE), resume and cancel a run; open MCP sessions ahead of one |
| `tasks_router` | `/v1/tasks` | background sub-agent tasks: event stream, stop, answer |
| `speech_router` | `/v1/speech` | TTS streaming, dictation transcription |
| `voice_agent_router` | `/v1/voice` | Voice mode: a spoken turn transcribed, the answer spoken |
| `catalog_router` | `/v1/catalog` | `GET /agents`, `GET /models` (the offered models, flattened, plan 47's rule), `GET /builtin-tools`, suggestions |
| `providers_router` | `/v1/providers` | Settings → Providers: list, save key, test, on/off, remove; `GET /{uid}/models` (the picker) |
| `model_choice_router` | `/v1/agents` | `GET` / `PUT /{uid}/{agent}/model` — model slots and the per-user choice (+ the composer's effort fields) |
| `user_agents_router`, `agent_tools_router` | `/v1/agents` | custom agents (builder, versions, import, Try it); an agent's tools and approvals |
| `mcp_servers_router`, `mcp_oauth_router` | `/v1/plugins` | the user's MCP servers and connectors: list, add, change, test, `mcp.json`; the OAuth callback and client metadata |
| `skills_router`, `memories_router`, `commands_router` | `/v1/skills`, `/v1/memories`, `/v1/commands` | skills, agent memories, the slash-command menu |
| `preferences_router` | `/v1/preferences` | user voice/model/language preferences |
| `conversations_router` | `/v1/conversations` | create, list, get, update, delete, fork |
| `documents_router`, `document_comments_router`, `document_suggestions_router`, `conversation_tasks_router` | `/v1/conversations` | a conversation's canvas documents, comments and suggestions; its background tasks and channel |
| `messages_router` | `/v1/messages` | message CRUD within conversations |
| `attachments_router` | `/v1/attachments` | upload, download, preview |
| `shared_conv_router` | `/v1/shared-conversations` | share snapshots (full / branch / message scope) |
| `search_router` | `/v1/search` | search across conversations |
| `account_router`, `export_router`, `usage_router` | `/v1/account`, `/v1/export`, `/v1/usage` | profile and account deletion, data export, usage analytics |
| `favicons_router`, `remote_images_router` | `/v1/favicons`, `/v1/remote-images` | site icons and images from other sites, fetched for the browser |
| `scheduled_tasks_router` | `/v1/scheduled-tasks` | list, create, update (pause/resume), delete scheduled tasks |
| `workflows_router` | `/v1/workflows` | node catalog, validate, workflow CRUD (proxied), start a run, list a workflow's runs |
| `workflow_runs_router` | `/v1/workflow-runs` | run detail, live event stream (SSE), resume an approval, cancel |
| `internal_*_router` | `/v1/internal` | service-to-service only (agents → bridge); nginx answers 404 |

### Internal Trust Model

The `X-Internal-Proxy-Secret` header carries one of two secrets:

| Secret | Sent by | Checked by | Grants |
| --- | --- | --- | --- |
| `TRUSTED_PROXY_SECRET` | nginx (`agentic_ui`), on every browser request | `dialogue_bridge` (`is_trusted_proxy_request`) | Trust in the forwarded client IP (`resolve_client_ip`). Nothing else. |
| `INTERNAL_SERVICE_SECRET` | `internal_service_headers()` in the bridge and agents | `require_internal_caller` in the bridge (`is_internal_service_request`), agents, rag_service and the sandbox runner | Service-to-service access. The UI never holds it. |

So a compromised UI container cannot call agents, rag_service, the sandbox runner or the bridge's `/v1/internal/*`.

There is also a **reverse hop**: the agents service calls the bridge's `/v1/internal/*` routes — semantic search over past conversations (`memory/search`, see [conversation-embeddings](../flows/conversation-embeddings.md)), a conversation's uploads and the steering claim (`conversations`), the owner's credentials for a background task or workflow run (`credentials`), and the count of a started research (`agent-commands/start`). They are guarded by `require_internal_caller` (the service secret, which nginx never sends) **and** explicitly denied at the nginx edge (`location ^~ /api/v1/internal/ → 404`), so they are reachable only service-to-service on the `backend` network — never from a browser. The agents service authenticates with its existing internal client cert + `INTERNAL_SERVICE_SECRET` (no new credentials).

In production this application-layer credential is backed by **transport-layer mutual TLS** on the three HTTP service hops — `agentic_ui → dialogue_bridge`, `dialogue_bridge → agents`, and `agents → rag_service`. Each server requires a client certificate signed by the internal CA (`entrypoint-tls.sh` adds `--ssl-cert-reqs 2 --ssl-ca-certs ca.crt` to uvicorn when `REQUIRE_MTLS` is true, default `true`); each caller presents its own service cert (nginx `proxy_ssl_certificate`, Python services via an `ssl.SSLContext` that carries the internal CA and their own cert, passed as httpx `verify=`; httpx 0.28 silently drops a `cert=` tuple). So a peer is authenticated cryptographically by its cert, not only by the shared header. `chat_postgres` and `redis` stay password-over-verified-TLS (not mTLS). MCP traffic is TLS end to end: the agents and the bridge open an HTTP `CONNECT` tunnel through `mcp_gateway` to each remote server on port 443, so the proxy sees only the destination, never a request or a credential. `REQUIRE_MTLS=false` is the escape hatch and the zero-downtime rollout lever (deploy cert-presenting clients first, then flip enforcement on).

**The internal hops stay HTTP/JSON + SSE, not gRPC** (plan 52): the model takes seconds per turn and the hops tens of milliseconds, with one replica per service. What gRPC would add comes from HTTP instead: one pooled client per peer (`core/http/peers.py` in the bridge and agents), and a typed contract — the agents service's Pydantic models exported to `contracts/` and checked in CI ([agents-service reference § 19](../development/agents-service-reference.md#19-integration-points)). Revisit if a service runs several replicas or a hop starts to matter next to the model.

### Sign-in and session signing

**OpenID Connect sign-in is the only way in**: `dialogue_bridge` is an OIDC relying party (auth-code + PKCE) and resolves each user by `(issuer, subject)`. The IdPs are configuration (`IDENTITY_PROVIDERS`, one or several, one login button each): Microsoft Entra ID (`entra`) and/or any standard OIDC IdP (`oidc`, or a named one such as `oracle`); Dennis lists `entra,oracle`. A signed-in person may link another configured IdP to their account (`user_identities`); accounts are never merged by email. **Session JWTs are signed by an HSM-protected RSA key** — OCI KMS on Dennis (`SESSION_SIGNING_BACKEND=oci`), or Azure Key Vault (`azure`): the private key never leaves the HSM and the bridge sends only a SHA-256 digest. Sessions are stateless: the bridge issues HttpOnly access + refresh cookies and verifies them per-request by signature against public keys loaded from files at boot (no DB or KMS call on the hot path). The IdP is needed to start a session and the HSM to mint a token; neither is needed to verify one. HashiCorp Vault — which used to do both jobs and sealed on every reboot — was removed in plan 29.

### Vendors behind one interface per capability

Every cloud and identity vendor sits in `core/vendors/` of the Python services (plan 55), and configuration picks it:

| Capability | Package | Chosen by | Backends |
| --- | --- | --- | --- |
| Encryption keys (boot unwrap of `*_WRAPPED`, data keys) | `core/vendors/keys/` — identical in `dialogue_bridge`, `agents`, `rag_service` | `KMS_BACKEND` | `oci`, `azure`, `file` (dev) |
| Session-JWT signing | `dialogue_bridge/core/vendors/signing/` | `SESSION_SIGNING_BACKEND` | `oci`, `azure`, `file` (dev) |
| Sign-in | `dialogue_bridge/core/vendors/identity/` | `IDENTITY_PROVIDERS` (one or several) | `entra` (MSAL), `oidc` / any named id (any OIDC IdP) |

A vendor SDK (`oci`, `azure`, `msal`) is imported only in `core/vendors/<capability>/<vendor>.py`; the rest of the service calls the capability's `base` interface through its `factory`, so moving to another cloud or IdP is a new backend module plus configuration. Two tests pin it: `tests/dialogue_bridge/core/test_vendor_imports.py` (no SDK import elsewhere) and `test_vendor_keys_copies.py` (the three `keys` copies are byte-identical).

---

## Phase 3 — agents Service (Runtime)

`agents` is the LangGraph + DeepAgents execution engine. It streams AG-UI events back to `dialogue_bridge`, which re-streams them to the browser.

### Responsibilities

- Discovers and registers all agent classes at startup
- Runs inference for a given agent slug and conversation history
- Persists durable LangGraph checkpoints in its own `agent_runtime` Postgres database (a single process-wide `AsyncPostgresSaver` over a long-lived connection pool, opened in the FastAPI lifespan) so a branch's run state survives across turns and process restarts
- Opens one MCP session per server of the run's MCP access bundle (only the user's own, connectors included: there are no built-in servers), every one through the `mcp_gateway` egress proxy
- Runs the `execute` tool through `sandbox_runner` (optional sibling) — see [sandboxed-execution.md](../flows/sandboxed-execution.md)
- Owns **workflow definitions** (`agent_runtime.workflow_*`) and the workflow engine: validates a `WorkflowSpec`, compiles it onto the durable checkpointer and streams a run as AG-UI frames stamped with a run envelope; its `fetch` node is SSRF-guarded — see [workflows.md](../flows/workflows.md)
- Builds every model and embedding client per request on the user's own provider key (`X-Provider-Credentials`, plan 47); it holds no key of its own — see [keys-and-providers.md](../flows/keys-and-providers.md)
- Serves `POST /embed` (internal) for the bridge's conversation embeddings, on the message owner's embedding model (chosen by the bridge) — see [conversation-embeddings.md](../flows/conversation-embeddings.md)
- Streams AG-UI protocol events over SSE

### Agent Registry

On startup, `_discover_python_agents()` scans two Python modules:

```text
magenticx/agents/langgraph_agents/   ← LangGraphAgent subclasses
magenticx/agents/deep_agents/        ← DeepAgent subclasses
```

Each discovered agent class is registered by its `name` slug (`langgraph_agents/` holds none today; `deep_agents/` holds `omni-agent-v1` and two hidden agents that run only through their commands, `deep-research-v1` and `workflow-builder-v1`). The `DISABLED_AGENT_SLUGS` env var (comma-separated list) prevents specific agents from loading. A duplicate slug silently replaces the earlier class.

### Inference Endpoint

`POST /agents/{agent_slug}/stream` accepts the conversation context and streams AG-UI events as Server-Sent Events. `dialogue_bridge` opens this SSE connection from a background asyncio task, decodes the events, accumulates them into an `InferenceRunRuntime`, and re-encodes them to the browser's SSE connection.

### MCP Tool Loading

`MCP_GATEWAY_URL` is the address of the `mcp_gateway` egress proxy (`http://mcp_gateway:4750`), set on both the agents and the bridge in both composes. Empty (the code default) turns MCP off: no MCP connection is attempted at all, because there is no direct route to fall back to.

Every stream and resume leg carries a top-level `mcp_access` field (never inside `config`, which is checkpointed): the MCP access bundle the bridge built for that leg from the run owner's registry and secrets. `open_mcp_sessions(bundle)` (`utils/mcp_sessions.py`) opens one MCP session per server in parallel — streamable HTTP via the pinned `mcp` SDK, or SSE when the server uses it — each through the proxy with only that server's headers and its own `MCP_CONNECT_TIMEOUT_SECONDS` deadline (default 10). A server that fails, times out or serves a tool list that changed since the user approved it costs only its own tools; the run never fails for lack of MCP. Async tasks and the workflow Tool node fetch their bundle from the bridge (`POST /v1/internal/credentials`). There is no process-wide MCP catalogue or manifest cache: a server's tools exist only inside the run whose bundle names it. Full flow: [mcp-servers](../flows/mcp-servers.md).

---

## Phase 4 — rag_service (Retrieval)

`rag_service` provides two retrieval backends: semantic vector search via ChromaDB, and structured SQL queries via DuckDB over Excel workbooks.

### Responsibilities

- Accepts retrieval requests from internal callers (none today)
- Performs cosine-similarity vector search against named Chroma collections
- Loads Excel workbooks at startup into DuckDB in-memory tables
- Validates and executes read-only SQL queries against those tables

### Endpoints

| Endpoint | Purpose |
| --- | --- |
| `POST /retrieve/{collection_name}` | Vector similarity search; returns top-k chunks with metadata |
| `GET /excel/{table_name}/schema` | Returns column names and types for a loaded workbook table |
| `POST /excel/{table_name}/query/sql` | Executes a validated read-only SELECT against the table |

### Embedding Model

`/retrieve` embeds the query with OpenAI `text-embedding-3-large`, built **per request** from the caller's `openai` key in `X-Provider-Credentials` (`428 provider_key_missing` without it); rag_service holds no key and boots without one. Nothing calls `/retrieve` today: the three LangGraph agents that did are deleted (plan 47), and the RAG is rebuilt in a future plan. The `/excel/*` routes need no model. Conversation embeddings are a separate system: each user's embedding model (chosen by the bridge from their providers), served by the agents' `/embed` and stored in `chat_db` — see [conversation-embeddings.md](../flows/conversation-embeddings.md).

### SQL Validation

Every SQL query submitted to `/excel/.../query/sql` is validated before execution:

- Must be a single statement
- Must start with `SELECT` or `WITH` (after stripping whitespace)
- Must not contain SQL comments, write or admin keywords, or file-reading functions (the full list is in [retrieval-and-tools](../development/retrieval-and-tools.md#phase-4--structured-data-queries-duckdb))
- Must reference the requested table name

The load-bearing control is the DuckDB connection itself: no external access, no filesystem, configuration locked.

---

## Phase 5 — Infrastructure Services

### vectordb (ChromaDB)

ChromaDB runs as a standalone HTTP server on port 8000. `rag_service` connects to it via `chromadb.HttpClient`. Collections are pre-loaded from a persistent Docker volume mounted at `./vectorstores/chroma_db_openai/`. ChromaDB's own REST API is not exposed outside the `backend` Docker network.

### chat_postgres (PostgreSQL)

The image is **`pgvector/pgvector:pg16`** (official Postgres 16 + the `vector` extension; same PG16 base, so the data volume is unaffected by the swap from a stock `postgres:16` image). PostgreSQL runs **two databases on the same instance**:

- **`chat_db`** — all of `dialogue_bridge`'s relational data: users, sessions, conversations, messages (including `streaming_*` columns that carry the inference-run lifecycle, plus the `checkpoint_thread_id` / `checkpoint_id` lineage columns that map a branch onto its durable checkpoint), attachments, blobs, sharing metadata, reports, the per-user plugin, provider and secret rows, and the **`message_embeddings`** pgvector table (one embedding per message, powering semantic "most relevant conversations" search — see [conversation-embeddings](../flows/conversation-embeddings.md)). The bridge connects via SQLAlchemy (async) with `asyncpg`. The full schema is documented in `docs/architecture/database-schema.md`.
- **`agent_runtime`** — owned by the **agents** service, holding the LangGraph `AsyncPostgresSaver` checkpoint tables (managed entirely by `langgraph-checkpoint-postgres` via `.setup()`, advisory-locked, at agents-service startup). The agents service connects with `psycopg` over a `psycopg_pool.AsyncConnectionPool`. It also holds every conversation's files (`conversation_files` + encrypted `conversation_file_blobs`, plan 36). Threads and files persist — no TTL — and are reaped only when a conversation (or the account) is deleted.

Each database has its own login: the one-shot **`setup`** service ([magenticx/setup/](../../magenticx/setup/)) runs as the `admin` superuser on every deploy, creates `agent_runtime` if it is missing, makes `bridge_app` the owner of `chat_db` and `agents_app` the owner of `agent_runtime` (with everything in their `public` schemas), revokes `PUBLIC`'s access so neither role can connect to the other's database, installs `vector` in `chat_db`, and exits. Neither role is a superuser or may create databases or roles. The bridge and agents connect as these roles; `admin` is held only by `chat_postgres` and `setup`. Locally they wait for `setup` to complete; Swarm has no ordering ([deployment.md](deployment.md#per-service-db-roles--setup-r1--r2)). `setup` also rebuilds text indexes when the image's OS collation changed.

### redis (Event Streams)

Redis 7.4 (alpine) backs the per-run AG-UI event log used by the SSE observers, and the background-task streams the agents service writes and the bridge reads. `dialogue_bridge` writes each parsed AG-UI event into a per-run stream (`inference:run:{message_id}:events`) via `XADD … MAXLEN ~ 20000`, bounded to 8 MiB per stream (`REDIS_STREAM_MAX_BYTES`); the SSE handler reads from that stream with `XREAD BLOCK`, replaying from the client's `since=<seq>` cursor on reconnect. On terminal status the stream key gets an `EXPIRE` (default 3600 s), so late reconnects can still replay missed events. The Redis service is reachable only via the `backend` Docker network; AUTH is enforced via the `magenticx_redis_password` Swarm secret (or `REDIS_PASSWORD` env var in local dev). Persistence is disabled — the authoritative final state lives in Postgres. Workflow runs use the same mechanism under `workflow:run:{run_id}:events`, but their events are persisted to `workflow_run_events` **before** they are published, so Redis is only the live fan-out.

### mcp_gateway (Egress Proxy)

`mcp_gateway` is a service of this stack (plan 46), built from [magenticx/mcp_gateway/](../../magenticx/mcp_gateway/): [Stripe Smokescreen](https://github.com/stripe/smokescreen) v1.0.1, an HTTP `CONNECT` proxy, pinned to a release commit. It is **not** an MCP server: every connection to an address a user gave (the agents' MCP sessions, the bridge's test connection, OAuth discovery, token, refresh and revocation calls) go through it, and those clients have no other route out. It resolves each destination and connects to the very address it checked, refusing loopback, RFC 1918, link-local and the metadata address (`169.254.169.254`, `fd00:ec2::254`), CGNAT `100.64.0.0/10` (the tailnet), ULA, multicast and reserved ranges (`smokescreen.yaml`), so DNS rebinding cannot reach an internal address. It has no hostname ACL (users add arbitrary public servers) and no port rule: "https on 443 only" for MCP is enforced by the clients (`core/security/mcp_egress.py` in the bridge and the agents checks every request before it is sent); users' custom model servers may use http and any port (`check_endpoint_url`). The local compose runs it with `smokescreen.local.yaml`, which also allows the RFC 1918 ranges so a laptop or LAN model server works locally; Dennis runs the strict file baked in the image. Refusals are JSON log lines (`CANONICAL-PROXY-DECISION allow=false`).

| Fact | Value |
| --- | --- |
| Image | `ghcr.io/konstantinosmpouros/magenticx_mcp_gateway` (locally built from `./mcp_gateway`) |
| Base | `gcr.io/distroless/static:nonroot` (UID 65532), no shell |
| Port | 4750, never published |
| Hardening | `read_only`, `cap_drop: ALL`, `no-new-privileges`; on Dennis `memory: 128M`, `pids: 128` |
| Holds | Nothing: no volumes, no secrets; it sees only TLS tunnels |
| Health | A static `/usr/local/bin/healthcheck` binary: a TCP connect to the listener, never an egress attempt |
| Networks | `mcp_net` (internal, shared with agents and dialogue_bridge) and `mcp_egress_net` (its route out, nobody else's) |

There are no built-in MCP servers: a user picks a catalogue server or connector, or adds any remote server by its URL. See [mcp-servers](../flows/mcp-servers.md) and [connectors](../flows/connectors.md).

### sandbox_runner (Optional)

The sandbox runner executes the deep agents' `execute` tool: each call runs in a fresh gVisor box inside the runner's own dind daemon, and the user approves every call first. It is a sibling project, [sandbox](https://github.com/konstantinosmpouros/sandbox): locally it joins this stack's internal `sandbox_net`; on Dennis it is a plain-Compose project on the internal `sandbox` overlay, reached at `https://sandbox_runner:8090` with mTLS and the service secret. `execute` exists only when `SANDBOX_EXECUTION_ENABLED` is true and `SANDBOX_RUNNER_URL` is set — both are set on Dennis. Full flow: [sandboxed-execution.md](../flows/sandboxed-execution.md).

---

## Phase 6 — Inter-Service Data Flows

### Request: User sends a chat message

```mermaid
sequenceDiagram
    participant B as Browser
    participant N as nginx :8050
    participant D as dialogue_bridge :8002
    participant A as agents :8003
    participant M as mcp_gateway :4750
    participant Rd as redis :6379
    participant O as Model provider

    B->>N: POST /api/v1/inference/runs/{user}/start
    N->>D: POST /v1/inference/runs/{user}/start
    D->>D: INSERT AI placeholder (streaming_status='queued')
    D-->>B: {detail, summary, run, message}
    B->>N: GET /api/v1/inference/runs/{user}/{run}/events (SSE)
    N->>D: GET /v1/inference/runs/{user}/{run}/events (unbuffered)
    D-->>B: event: snapshot
    D->>D: build the leg's MCP access bundle (owner's servers + secrets)
    D->>A: POST /agents/{slug}/stream {…, mcp_access} (SSE, background task)
    opt MCP on (MCP_GATEWAY_URL set)
        A->>M: CONNECT per server of the bundle → MCP session, tools/list
    end
    A->>O: LLM call on the user's key (streaming)
    O-->>A: token stream
    A-->>D: AG-UI events (SSE)
    D->>Rd: XADD inference:run:{id}:events <payload>
    Rd-->>D: XREAD BLOCK → (seq, payload)
    D-->>B: event: event (id = seq)
    A-->>D: TOOL_CALL_* events → Redis → SSE
    A-->>D: RUN_FINISHED
    D->>D: terminal UPDATE on AI message + conversation (one tx)
    D->>Rd: XADD terminal + EXPIRE 3600s
    D-->>B: event: terminal (final state), end of response
```

### Request: a voice mode turn

```mermaid
sequenceDiagram
    participant B as Browser
    participant D as dialogue_bridge :8002
    participant A as agents :8003
    participant O as OpenAI

    B->>D: POST /v1/voice/agent/{uid}/transcribe (a spoken turn as WAV)
    D->>A: POST /dictate/transcribe (+ likely-languages hint)
    A->>O: speech-to-text
    O-->>B: the turn's text
    B->>D: the turn as an ordinary message → a normal run (tools, memory, approvals)
    D-->>B: the answer streams (SSE)
    B->>D: POST /v1/voice/agent/{uid}/speak (a few sentences at a time)
    D->>A: POST /speech/read-aloud
    A->>O: Realtime model (reads word for word)
    O-->>B: audio/wav
```

---

## Phase 7 — Deployment

### Docker Compose Layers

Locally one compose file runs the whole platform, `mcp_gateway` included; the sandbox runner and Langfuse are optional sibling projects that share a network with it:

```text
magenticx/docker-compose.yaml              ← ui, bridge, agents, rag, chroma, postgres, setup (one-shot), redis, mcp_gateway; owns mcp_net, mcp_egress_net, sandbox_net
sandbox repo: docker-compose.yaml         ← sandbox_runner (optional), joins sandbox_net
langfuse repo: docker-compose.yaml        ← Langfuse (optional), shares the langfuse network
```

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --build
```

The local compose hardcodes `MCP_GATEWAY_URL=http://mcp_gateway:4750` on the agents and the bridge; there is no MCP key in `magenticx/.env` (every server is a user's own), only our own Google and Slack OAuth apps for the connectors, which it turns into the bridge's `MCP_OAUTH_CLIENTS`. `SANDBOX_RUNNER_URL` defaults to empty locally (no `execute`); set it in `magenticx/.env` when the sibling runs. On Dennis the core platform, `mcp_gateway` included, is the Swarm stack `magenticx` (Portainer, from `docker-compose-denis.yaml` — see [deployment.md](deployment.md)). The sandbox sibling is a plain-Compose project outside it, because Swarm ignores `privileged` and dind needs it; it is deployed by its own repository's pipeline. The monitoring stack is a separate Swarm stack, `monitoring`, and joins no app network.

### Docker Networks

Local (`docker-compose.yaml`):

| Network | Members |
| --- | --- |
| `backend` | internal — every service except `mcp_gateway` |
| `frontend` | agentic_ui, dialogue_bridge, agents, rag_service, chat_postgres |
| `mcp_net` | agents, dialogue_bridge, mcp_gateway — internal, project-scoped |
| `mcp_egress_net` | mcp_gateway only — its route to the internet |
| `sandbox_net` | agents, sandbox_runner — internal (no route out), created by `docker-compose.yaml`; the optional runner joins it |
| `langfuse` | agents and Langfuse's web service — declared by both projects, whichever starts first creates it |

Dennis (`docker-compose-denis.yaml`):

| Network | Members |
| --- | --- |
| `backend` | internal — every service except `mcp_gateway` |
| `frontend` | agentic_ui, agents, rag_service |
| `bridge_egress` | dialogue_bridge — its only route out, to the identity provider (Microsoft Entra on Dennis) and the cloud KMS (OCI KMS on Dennis) |
| `proxy` | external — agentic_ui, reached by Nginx Proxy Manager |
| `mcp_net` | overlay, internal — agents, dialogue_bridge, mcp_gateway: the proxy is their only way to an MCP server |
| `mcp_egress_net` | overlay — mcp_gateway only, its route out |
| `sandbox` | external overlay, internal, made by hand — agents and the sandbox runner's compose project |
| `langfuse` | external overlay, made by hand — agents and Langfuse's web service |

On Dennis no service publishes a host port: Nginx Proxy Manager reaches `agentic_ui` over `proxy`. Locally `agentic_ui` is `:8050`, and the bridge (8002), agents (8003) and Postgres (5432) are published for debugging only.

### Key Environment Variables

The ones that shape the deployment; every variable is in [configuration.md](configuration.md).

| Variable | Used By | Purpose |
| --- | --- | --- |
| `LLM_ENDPOINTS` | agents, dialogue_bridge | Admin-defined OpenAI-compatible endpoints (agents: base URL and models; bridge: id, name, needs a key) |
| `MODEL_OVERRIDES` | agents | Admin overrides on the collected model catalogue (any fact, incl. `kind` and `dimensions`, or hidden). Titles and suggestions run on the conversation agent's own main model (no utility model). There is no platform model key (no `OPENAI_API_KEY`): every model, embedding and voice call runs on the user's own key (`X-Provider-Credentials`), and the bridge chooses each user's embedding model from their active providers |
| `EMBEDDINGS_ENABLED` | dialogue_bridge | Master switch for the embedding sweeper + semantic search (default `true`). Other `EMBEDDINGS_*` knobs tune batch size, sweep cadence, and result limits. |
| `DATA_EXPORT_ENABLED` | dialogue_bridge | Kill switch for "Export my data" (default `true`). `EXPORT_*` bound the stream and the weekly cooldown — see [configuration](configuration.md). |
| `ACCOUNT_DELETION_ENABLED` | dialogue_bridge | Kill switch for "Delete account" and the purger (default `true`). `ACCOUNT_DELETION_*` / `ACCOUNT_PURGE_*` set the grace period, re-auth window, batches and the purge's write-rate cap — see [configuration](configuration.md). |
| `DATABASE_URL` | dialogue_bridge | async PostgreSQL connection string |
| `DATABASE_POOL_SIZE` | dialogue_bridge | SQLAlchemy pool size |
| `SESSION_TOKEN_SECRET` | dialogue_bridge | General-purpose HMAC key (e.g. DOCX-preview tokens); not used for auth sessions. On Dennis it comes from `SESSION_TOKEN_SECRET_WRAPPED` (plan 48) |
| `JWT_ACCESS_TTL_SECONDS` | dialogue_bridge | Access JWT lifetime (default 28800 / 8 h) |
| `JWT_REFRESH_IDLE_TTL_SECONDS` / `JWT_REFRESH_ABSOLUTE_TTL_SECONDS` | dialogue_bridge | Refresh JWT idle and absolute lifetimes (defaults 1036800 / 12 d and 1728000 / 20 d) |
| `TRUSTED_PROXY_SECRET` | agentic_ui (nginx), dialogue_bridge | Edge-proxy marker: the bridge trusts the forwarded client IP; authorizes nothing |
| `INTERNAL_SERVICE_SECRET` | dialogue_bridge, agents, rag_service (+ sandbox runner) | Service-to-service authentication; must differ from `TRUSTED_PROXY_SECRET` |
| `LOG_REDACTION_SECRET_WRAPPED` / `LOG_REDACTION_SECRET_FILE` / `LOG_REDACTION_SECRET` | dialogue_bridge, agents, rag_service | Shared HMAC key for hashing `client_ip` in logs. On Dennis only `LOG_REDACTION_SECRET_WRAPPED` (KMS ciphertext, unwrapped at boot, plan 48); the file and plain forms are for local dev. Same key across services so hashes correlate; falls back to a random per-process key if nothing is set (correlation disabled). See [observability](../development/observability.md). |
| `LOG_LEVEL` / `LOG_FORMAT` | all Python services | Log verbosity (default `INFO`) and output mode (`json` in prod, `console` in dev) |
| `REQUIRE_TLS` | agents, rag_service, dialogue_bridge, chat_postgres, agentic_ui | TLS-entrypoint gate; defaults to `true` (fail closed — refuse to start in plaintext if certs are missing/unreadable). Set `false` only as an emergency escape hatch. Not used in local dev (the TLS entrypoints are a prod-only override). |
| `REQUIRE_MTLS` | agents, rag_service, dialogue_bridge | Mutual-TLS gate on the HTTP service hops; defaults to `true` (uvicorn requires a CA-signed client cert). Set `false` as the emergency escape hatch / zero-downtime rollout lever. Prod-only (TLS entrypoints don't run in local dev). |
| `INTERNAL_CLIENT_CERT_PATH` / `INTERNAL_CLIENT_KEY_PATH` | agents, dialogue_bridge | Client cert + key the service presents on outbound internal calls (mTLS). Unset in local dev → no client cert. |
| `IDENTITY_PROVIDERS` | dialogue_bridge | Comma list of IdPs in login-button order: `entra` (default), `oidc`, or a named generic OIDC id (`oracle` → `OIDC_ORACLE_*`); Dennis `entra,oracle` — who signs people in |
| `ENTRA_TENANT_ID` / `ENTRA_CLIENT_ID` / `ENTRA_CLIENT_SECRET(_FILE)` | dialogue_bridge | Microsoft Entra app registration — **mandatory** when `IDENTITY_PROVIDERS` lists `entra` |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET(_FILE)` (+ `OIDC_LABEL`) | dialogue_bridge | A generic OIDC IdP's client — **mandatory** when `IDENTITY_PROVIDERS` lists `oidc`; a named IdP reads the same names as `OIDC_<ID>_*` |
| `SESSION_SIGNING_BACKEND` | dialogue_bridge | `oci` (prod, the default), `azure` or `file` (local dev only) — who signs session JWTs |
| `SESSION_SIGNING_KEYS` / `SESSION_SIGNING_ACTIVE_KID` / `SESSION_SIGNING_LEGACY_KIDS` | dialogue_bridge | HSM key versions by `kid`, the active one, and verify-only kids |
| `OCI_KMS_CRYPTO_ENDPOINT` / `OCI_KMS_KEY_ID` / `OCI_*` | dialogue_bridge | The KMS signing key and the dedicated principal allowed to use it |
| `OCI_API_PRIVATE_KEY_FILE` | dialogue_bridge, agents, rag_service | Each service's own OCI principal's API key (Swarm secrets `magenticx_oci_signer_key`, `magenticx_agents_oci_key`, `magenticx_rag_oci_key`) |
| `KMS_BACKEND` | dialogue_bridge, agents, rag_service | `oci` (Dennis), `azure` or `file` (local dev) — the key service that unwraps `*_WRAPPED` keys |
| `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET(_FILE)` | dialogue_bridge, agents, rag_service | The Azure principal for the `azure` key and signing backends (no secret ⇒ managed identity) |
| `REDIS_URL` | dialogue_bridge, agents | Redis connection URL (default `redis://redis:6379/0`) |
| `REDIS_PASSWORD_FILE` / `REDIS_PASSWORD` | dialogue_bridge, agents, redis | Redis AUTH password (file-mounted secret in prod, env var in local dev) |
| `REDIS_STREAM_MAXLEN` | dialogue_bridge | Approximate cap on the per-run event stream (default 20000) |
| `REDIS_STREAM_MAX_BYTES` | dialogue_bridge | Bytes one per-run event stream may hold (default 8 MiB) |
| `REDIS_STREAM_TERMINAL_TTL_SECONDS` | dialogue_bridge | Replay window after a run ends (default 3600) |
| `REDIS_STREAM_READ_BLOCK_MS` | dialogue_bridge | `XREAD BLOCK` timeout in ms (default 30000) |
| `INFERENCE_SSE_HEARTBEAT_SECONDS` | dialogue_bridge | `: ping` interval on a quiet run SSE stream (default 15) |
| `ATTACHMENT_MAX_SIZE_BYTES` / `ATTACHMENT_MAX_TOTAL_BYTES` / `ATTACHMENT_MAX_PER_MESSAGE` | dialogue_bridge | Per-file, per-message-total, and count limits for attachments (defaults 25 MB / 25 MB / 10) |
| `ATTACHMENT_DOCX_PREVIEW_TOKEN_TTL_SECONDS` | dialogue_bridge | Lifetime of the Office-viewer preview token (default 60) |
| `ATTACHMENT_INLINE_CACHE_MAX_AGE_SECONDS` | dialogue_bridge | `Cache-Control: max-age` for inline blob previews (default 300) |
| `ATTACHMENT_STREAM_CHUNK_BYTES` | dialogue_bridge | Blob streaming chunk size (default 524288) |
| `SPEECH_DICTATION_READ_CHUNK_BYTES` | dialogue_bridge | Dictation upload read-chunk size (default 1 MB) |
| `SHARE_DEFAULT_TTL_DAYS` / `SHARE_MAX_TTL_DAYS` | dialogue_bridge | Default and maximum share-link lifetime (defaults 30 / 365) |
| `GENERATION_TITLE_MAX_LEN` / `GENERATION_TITLE_MIN_CANDIDATES` | dialogue_bridge | Title-generation length cap and minimum usable candidates (defaults 120 / 3) |
| `GENERATION_SUGGESTION_MAX_LEN` / `GENERATION_SUGGESTION_MIN_CANDIDATES` / `GENERATION_SUGGESTION_COUNT` | dialogue_bridge | Suggestion length cap, minimum candidates, and returned count (defaults 160 / 6 / 10) |
| `GENERATION_SUGGESTION_RECENT_CONTEXT_COUNT` | dialogue_bridge | Recent conversations sampled for suggestion context (default 8) |
| `HTTP_<PROFILE>_{CONNECT,READ,WRITE,POOL}_SECONDS` | dialogue_bridge | Upstream httpx timeouts per profile (`AGENTS`, `GENERATION`, `SKILLS`, `INFERENCE`, `EMBEDDINGS`) |
| `MCP_GATEWAY_URL` | agents, dialogue_bridge | The `mcp_gateway` egress proxy, `http://mcp_gateway:4750` in both composes; empty = MCP off (no MCP connection at all) |
| `MCP_CONNECT_TIMEOUT_SECONDS` / `MCP_READ_TIMEOUT_SECONDS` | agents | Per-server session deadline for connect + handshake + tool listing (default 10) and one MCP response (default 300); a server past it costs only its tools |
| `USER_SECRETS_KMS_KEY_ID` / `USER_SECRETS_KMS_KEY_VERSION` | dialogue_bridge | The KMS key of the per-user secrets store (`DenisUserSecretsKey`) and its version label; unset = secrets fail closed — see [secrets](secrets.md) |
| `MCP_OAUTH_CLIENTS(_FILE)` | dialogue_bridge | Our own Google and Slack OAuth apps for the connectors (locally built from `GOOGLE_CLIENT_*` / `SLACK_CLIENT_*` in `.env`; on Dennis the Swarm secret `magenticx_mcp_oauth_clients`, Google only) — see [connectors](../flows/connectors.md) |
| `MCP_*` (registry, OAuth, sweep, rate limits) | dialogue_bridge | Per-user MCP servers — see [configuration](configuration.md) |
| `SANDBOX_EXECUTION_ENABLED` / `SANDBOX_RUNNER_URL` | agents | `execute` exists only when the flag is true **and** the URL is set. Dennis: `true` + `https://sandbox_runner:8090`; locally the compose sets the flag `true` and the URL is empty unless `.env` sets it |
| `SANDBOX_RUNNER_TIMEOUT_SECONDS` | agents | Read timeout for one `execute` call (default 330, above the runner's 300 s wall clock) |
| `AGENT_RUNTIME_DATABASE_URL` | agents | psycopg conninfo for the `agent_runtime` checkpoint DB (password-less in prod — TLS + password auto-injected by settings) |
| `AGENT_RUNTIME_DATABASE_PASSWORD_FILE` | agents | File-mounted password of `agents_app` (Swarm secret `agents_db_password`) injected into `AGENT_RUNTIME_DATABASE_URL` at settings load; unset in local dev |
| `BRIDGE_DB_PASSWORD` / `AGENTS_DB_PASSWORD` | setup (+ the local URLs of dialogue_bridge, agents) | Passwords of `bridge_app` / `agents_app`; `setup` sets them on every run. Dennis: `*_FILE` from the `bridge_db_password` / `agents_db_password` secrets; locally optional in `magenticx/.env` (dev defaults) |
| `AGENT_RUNTIME_SETUP_ON_STARTUP` | agents | Run the checkpointer `.setup()` (table create/migrate) at startup; defaults `true` |
| `LANGGRAPH_STRICT_MSGPACK` | agents | Strict msgpack (de)serialization for checkpoint payloads; defaults `true` |
| `LANGGRAPH_AES_KEY_WRAPPED` / `LANGGRAPH_AES_KEY_FILE` | agents | The AES key enabling at-rest `EncryptedSerializer` for checkpoints (and conversation files, sources, scratch rows): on Dennis only the KMS-wrapped value (plan 48, unwrapped at boot; the same key the retired `agent_runtime_aes_key` secret held); `LANGGRAPH_AES_KEY_FILE` / `LANGGRAPH_AES_KEY` are for local dev. Passed to the serializer directly, never put in the environment; empty/unset disables encryption (local dev) |
| `AGENTS_SERVICE_URL` | dialogue_bridge | Agents runtime base URL |
| `DISABLED_AGENT_SLUGS` | agents | Comma-separated slugs to skip at startup |
| `REALTIME_SUPPORTED_VOICES` | agents | Comma-separated allowed voices for read-aloud and voice mode (defaults to the OpenAI set) |
| `TITLE_CANDIDATE_COUNT` / `TITLE_MIN_CANDIDATES` / `TITLE_MAX_LEN` | agents | Title generation: requested count (also templated into the prompt), minimum usable, char cap (defaults 4 / 3 / 120) |
| `TITLE_TEMPERATURE` / `TITLE_MAX_TOKENS` | agents | Title model sampling params (defaults 1.0 / 1024) |
| `SUGGESTION_COUNT` / `SUGGESTION_MAX_LEN` | agents | Suggestion count (also templated into the prompt) and char cap (defaults 10 / 160) |
| `SUGGESTION_TEMPERATURE` / `SUGGESTION_MAX_TOKENS` | agents | Suggestion model sampling params (defaults 0.8 / 2048) |
| `CORS_ALLOWED_ORIGINS` | dialogue_bridge | Allowed browser origins |

---

## Sharp Edges and Behavioral Notes

- **nginx is the only way in.** Every browser request enters through `agentic_ui`. Exposing `dialogue_bridge:8002` or `agents:8003` in production would bypass the edge and break the trust model.

- **`INTERNAL_SERVICE_SECRET` must match across the bridge, agents, rag_service and the sandbox runner.** A mismatch causes 403 errors on all agent inference calls. `TRUSTED_PROXY_SECRET` is shared only by nginx and the bridge, and the two values must differ.

- **Agent inference is always a detached background task.** `dialogue_bridge` spawns an asyncio task to stream from `agents`. If the browser disconnects, the task runs to completion (the inference run is still persisted). Cancellation is an explicit API call.

- **MCP sessions are per run leg, per server — and optional.** When MCP is on, the agents service opens one session per server of the leg's bundle through `mcp_gateway` (kept warm for the same user's next run, closed after 10 idle minutes); a server that is down costs only its tools, and with `mcp_gateway` down the run carries on with the agent's own tools. Nothing about MCP is process-wide: there are no built-in servers and no manifest cache, so a user's servers never leak into another user's view.

- **The bundle carries live credentials, so it rides one request body only.** The bridge rebuilds it for every stream and resume leg (an OAuth token is refreshed when under 5 minutes are left) and sends it as the top-level `mcp_access`; it is never in the run config, Redis, the event log, a task row or a log.

- **ChromaDB collections must already exist.** The rag_service does not create collections — it reads them from the persistent volume. A missing collection fails the retrieval call, not the startup.

- **DuckDB tables are loaded at rag_service startup.** Excel files in the `data/` directory are loaded once into in-memory DuckDB tables. Adding or removing workbooks requires restarting the rag_service container.

- **Voice mode is the agent, spoken.** The browser hears a turn and sends it (as WAV) to the bridge, which has it transcribed; the turn then runs as an ordinary message, and the streaming answer is spoken piece by piece through the bridge. The voice itself may come over WebRTC from OpenAI's Realtime model, which only reads the answer aloud.

- **OIDC sign-in is the only way in; an HSM is the JWT signer.** On Dennis that is Entra and Oracle for sign-in, and OCI KMS for signing. Every session JWT is signed inside the HSM (private key never leaves it, only a digest is sent). Per-request verification is signature-only against public keys loaded at boot, so a KMS outage does not affect already-issued tokens — only new logins/refreshes fail, closed. There is no fallback signer and no fallback login. Nothing in the stack needs unsealing after a reboot.

- **Three volumes hold the state.** `chat_convs` (both Postgres databases), `vectorstore` (Chroma, `./vectorstores/chroma_db_openai/` locally) and `magenticx_data` (the agents' global plane). Back up all three; Redis is ephemeral on purpose.

- **The agents service holds no in-process conversation state, but it is not stateless across turns.** No per-conversation Python state lives in the agents process between requests; graph state is persisted durably in the `agent_runtime` Postgres checkpoint DB keyed by a per-branch `thread_id`. So the bridge does not re-send the full message history for a branch with a committed checkpoint — on a continue it sends only the new user message plus the branch's `checkpoint_thread_id` and the agent resumes from its durable checkpoint (full history is sent only as the cold-seed path when a branch has no committed checkpoint yet). See [inference-streaming.md](../flows/inference-streaming.md).

- **The agents service depends on Postgres at startup.** Its lifespan opens the `AsyncPostgresSaver` connection pool and runs `.setup()` before serving; the dev compose makes the agents service wait for `chat_postgres` and for `setup` to complete. The agents service never creates `agent_runtime` itself (its role may not): if `setup` has not run, the pool cannot connect and the agents service fails to start.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Core compose (services, networks, volumes) | [magenticx/docker-compose.yaml](../../magenticx/docker-compose.yaml) | port bindings, environment variable names, volume mounts |
| MCP egress proxy | [magenticx/mcp_gateway/](../../magenticx/mcp_gateway/) | `Dockerfile` (pinned Smokescreen, distroless), `smokescreen.yaml` (deny ranges, timeouts, caps), `healthcheck/main.go` |
| Sandbox runner | [sandbox](https://github.com/konstantinosmpouros/sandbox) | sibling project: runner service, box image, Dennis runbook |
| nginx config template | [magenticx/agentic_ui/nginx.conf.template](../../magenticx/agentic_ui/nginx.conf.template) | proxy_pass rules, header injection, buffer settings |
| Vite dev config | [magenticx/agentic_ui/vite.config.ts](../../magenticx/agentic_ui/vite.config.ts) | dev server port, API proxy target |
| dialogue_bridge FastAPI app | [magenticx/dialogue_bridge/main.py](../../magenticx/dialogue_bridge/main.py) | router registrations, middleware, startup events |
| dialogue_bridge settings | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | all env vars consumed by the bridge |
| Vendor backends | [magenticx/dialogue_bridge/core/vendors/](../../magenticx/dialogue_bridge/core/vendors/) (`keys/` also in agents and rag_service) | `keys/`, `signing/`, `identity/`: each a `base.py` interface, one module per vendor, a `factory.py` |
| Agents FastAPI app | [magenticx/agents/main.py](../../magenticx/agents/main.py) | router registrations, startup agent discovery |
| Agents settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | checkpointer, model catalogue, bridge and egress-proxy URLs, sandbox, disabled slugs |
| Agent discovery | [magenticx/agents/utils/agents.py](../../magenticx/agents/utils/agents.py) | `_discover_python_agents()`, `DISABLED_AGENT_SLUGS` |
| RAG service app | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | endpoint definitions, SQL validation (table loading: `core/database/duck_db.py`) |
| RAG settings | [magenticx/rag_service/core/settings.py](../../magenticx/rag_service/core/settings.py) | Chroma host/port, proxy secret |
| Internal proxy trust | [magenticx/dialogue_bridge/core/security/internal_trust.py](../../magenticx/dialogue_bridge/core/security/internal_trust.py) | `require_internal_caller` dependency |
| MCP catalogue | [0058_user_mcp_registry.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0058_user_mcp_registry.py), [0059_mcp_vendor_catalogue.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0059_mcp_vendor_catalogue.py) | `mcp_catalogue_entries` seeds: the vendor remote servers (no built-in entry) |
| Connectors | [connectors.py](../../magenticx/dialogue_bridge/engine/agents/connectors.py), [0088_google_slack_connectors.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0088_google_slack_connectors.py) | what every agent gets; the reviewed Google and Slack profiles |
| Frontend API client | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | all REST call definitions, base URL construction |
| Frontend constants | [magenticx/agentic_ui/src/shared/lib/consts/](../../magenticx/agentic_ui/src/shared/lib/consts/) | `API_BASE`, feature flags |
