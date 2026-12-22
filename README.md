<p align="center">
    <picture>
        <source media="(prefers-color-scheme: dark)" srcset="magenticx/agentic_ui/public/brand/logos/magnet/logo-on-dark.svg" />
        <img src="magenticx/agentic_ui/public/brand/logos/magnet/logo-on-light.svg" alt="magenticX logo" width="120" />
    </picture>
</p>

<h1 align="center">magenticX</h1>

<p align="center">
    A production-shaped agentic platform — multi-agent orchestration, retrieval, tool use, and a full chat workspace with observable reasoning.
</p>

<p align="center">
    <a href="#quick-start">Quick Start</a> •
    <a href="#architecture-at-a-glance">Architecture</a> •
    <a href="#services">Services</a> •
    <a href="#documentation-hub">Docs</a> •
    <a href="https://agents.magenticx.com">Live site</a>
</p>

```mermaid
flowchart TB
    subgraph Users["Users"]
        Admin["Admin"]
        Browser["End user browser"]
    end

    subgraph Platform["magenticX Platform"]
        UI["agentic_ui<br/>(served by nginx)"]
        Bridge["dialogue_bridge<br/>(FastAPI BFF)"]
        Agents["agents<br/>(LangGraph + deep agents)"]
        RAG["rag_service<br/>(retrieval and analytics)"]
        Egress["mcp_gateway<br/>(MCP egress proxy)"]
    end

    subgraph Stores["Data stores"]
        PG["chat_postgres<br/>(chat_db + agent_runtime, pgvector)"]
        Redis["redis<br/>(per-run event log Streams)"]
        Chroma["vectordb Chroma<br/>(vector collections)"]
    end

    subgraph Siblings["Optional sibling projects"]
        Sandbox["sandbox_runner<br/>(gVisor boxes for execute)"]
        Langfuse["langfuse<br/>(agent traces)"]
    end

    subgraph External["External services"]
        Entra["Microsoft Entra ID<br/>(sign-in)"]
        KMS["OCI KMS HSM<br/>(token signing, key unwrap)"]
        Providers["Model providers<br/>(OpenAI, Anthropic, Google, xAI,<br/>each user's own key)"]
        CustomLLM["Users' own<br/>OpenAI-compatible servers"]
        Remote["Remote MCP servers<br/>(added by each user)"]
    end

    Browser -->|"HTTPS + SSE"| UI
    Browser -.->|"Microsoft sign-in"| Entra
    UI -->|"REST + SSE via /api"| Bridge
    Bridge -->|"OIDC code exchange"| Entra
    Bridge -->|"Sign session JWTs"| KMS
    Bridge -->|"Detached run tasks"| Agents
    Bridge -->|"XADD / XREAD per-run event log"| Redis
    Bridge -->|"Persist conversations"| PG
    Agents -->|"Checkpoints, files, tasks"| PG
    Agents -.->|"retrieval (no caller today)"| RAG
    Agents -->|"model calls, user's key"| Providers
    Agents -->|"MCP sessions per run"| Egress
    Egress --> Remote
    Egress --> CustomLLM
    Agents -.->|"execute, approved per call"| Sandbox
    Agents -.->|"traces"| Langfuse
    RAG -->|"Vector REST"| Chroma
    RAG -.->|"query embeddings, caller's key"| Providers
    Admin -->|"DB tooling"| PG
```

## What magenticX Is

magenticX is a full-stack agentic system built around a browser chat experience, an authenticated backend-for-frontend, a streaming agent runtime, and a dedicated retrieval layer. It is designed for environments where you need more than plain chat: tool execution, retrieval grounding, attachments, voice, observability, and visible reasoning artifacts such as plans, sub-agent activity, and tool traces.

The repository is split into focused services, each with its own implementation README. This root document is the landing page for the project: it explains how the platform fits together, where to start, and where to go next. It runs in production at [agents.magenticx.com](https://agents.magenticx.com).

## Table of Contents

- [What magenticX Is](#what-magenticx-is)
- [Why It Exists](#why-it-exists)
- [Features](#features)
- [Architecture at a Glance](#architecture-at-a-glance)
- [Core Flows](#core-flows)
- [Examples](#examples)
- [Services](#services)
- [Repository Map](#repository-map)
- [Quick Start](#quick-start)
- [Deployment](#deployment)
- [Screens and Diagrams](#screens-and-diagrams)
- [Documentation Hub](#documentation-hub)
- [Development Notes](#development-notes)
- [License](#license)

## Why It Exists

- To provide a production-shaped agentic chat stack instead of a single demo script.
- To separate concerns cleanly across UI, auth/persistence, agent execution, retrieval, and tool access.
- To expose agent runtime behavior in the UI through AG-UI events rather than hiding everything behind a plain text stream.
- To stay provider-agnostic: every model call runs on the user's own key for OpenAI, Anthropic, Google, xAI or a server of their own.
- To keep each major subsystem independently understandable and deployable.

## Features

| Area | What you get | Reference |
| --- | --- | --- |
| Chat | Branching conversations (edits and retries are siblings), queued messages the running agent reads at its next step, reasoning effort per message, context compaction, slash commands, search | [inference](docs/flows/inference-streaming.md), [conversations](docs/flows/conversation-management.md), [slash commands](docs/flows/slash-commands.md) |
| Models and providers | Your own keys for OpenAI, Anthropic, Google and xAI, admin-defined endpoints and your own OpenAI-compatible servers; a model catalogue refreshed daily; a model per agent and per sub-agent slot | [keys and providers](docs/flows/keys-and-providers.md) |
| Agents | Platform agents plus your own deep agents from the agent builder, with version history and YAML import | [agent builder](docs/flows/agent-builder.md), [version history](docs/flows/agent-version-history.md) |
| Async sub-agents | Every sub-agent runs as a background task on its own thread; the parent is woken when it settles | [async sub-agents](docs/flows/async-subagents.md) |
| Plugins | Skills (remote catalogue + your own) and MCP servers: each user adds their own remote servers; there are no built-in ones | [remote skills](docs/flows/remote-skills.md), [MCP servers](docs/flows/mcp-servers.md) |
| Files and canvas | Attachments, a conversation's files (kept encrypted in `agent_runtime`), canvas documents with versions, the Artifacts page | [attachments](docs/flows/attachments.md), [canvas](docs/flows/canvas.md) |
| Code execution | `execute` in a throwaway gVisor box, approved per call (needs the sandbox sibling) | [sandboxed execution](docs/flows/sandboxed-execution.md) |
| Automations | Scheduled tasks and workflows | [scheduled tasks](docs/flows/scheduled-tasks.md), [workflows](docs/flows/workflows.md) |
| Memory | Per-(user, agent) memory with an inspector | [agent memory](docs/flows/agent-memory.md) |
| Voice | Dictation, read aloud and realtime voice mode, with a pet or a 3D avatar in its own space | [voice mode](docs/flows/voice-mode.md) |
| Sharing | Shared conversation snapshots and PDF export | [sharing](docs/flows/conversation-sharing.md) |
| Account | Microsoft sign-in with account switching, a first-visit welcome and tour, preferences, usage analytics, data export, account deletion | [auth](docs/flows/authentication-and-session.md), [usage](docs/flows/usage-analytics.md), [export](docs/flows/data-export.md), [deletion](docs/flows/account-deletion.md) |

## Architecture at a Glance

```mermaid
flowchart LR
    User["User"]
    UI["Agentic UI<br/>React + Vite + nginx"]
    Bridge["Dialogue Bridge<br/>FastAPI BFF"]
    Entra["Microsoft Entra ID<br/>the only sign-in"]
    KMS["OCI KMS<br/>HSM-held keys"]
    Agents["Agents Service<br/>LangGraph + deep agents"]
    RAG["RAG Service<br/>Chroma + DuckDB access"]
    Egress["mcp_gateway<br/>egress proxy"]
    MCP["Remote MCP servers<br/>per user"]
    Sandbox["Sandbox runner (optional)<br/>gVisor execute"]
    PG["Postgres 16 + pgvector<br/>chat_db + agent_runtime"]
    Redis["Redis 7<br/>per-run AG-UI event Streams"]
    Chroma["Chroma<br/>vector store"]

    User --> UI
    UI --> Bridge
    Bridge --> Entra
    Bridge --> KMS
    Bridge --> PG
    Bridge --> Redis
    Bridge --> Agents
    Agents --> PG
    Agents --> RAG
    Agents --> Egress
    Bridge --> Egress
    Egress --> MCP
    Agents -.-> Sandbox
    RAG --> Chroma
```

`mcp_gateway` is part of this stack: an egress proxy ([Smokescreen](https://github.com/stripe/smokescreen)) that is the only way out for MCP traffic and refuses every non-public address. It runs no MCP server itself; every server is a remote URL a user adds.

The sandbox runner, the Langfuse tracing stack and the monitoring stack are separate projects ([sandbox](https://github.com/konstantinosmpouros/sandbox), [langfuse](https://github.com/konstantinosmpouros/langfuse), [monitoring](https://github.com/konstantinosmpouros/monitoring)). magenticX boots and runs without them: no `execute`, no traces, no dashboards.

## Core Flows

### Authenticated Chat Flow

The browser talks only to the dialogue bridge. Users sign in with Microsoft Entra ID; the bridge then issues its own stateless session tokens, persists conversation state, and owns the inference run as a persistent server-side asyncio task. The browser can disconnect and reconnect freely without interrupting the run.

```mermaid
sequenceDiagram
    participant U as User
    participant UI as Agentic UI
    participant B as Dialogue Bridge
    participant P as Postgres
    participant A as Agents

    U->>UI: Sign in with Microsoft and open chat
    UI->>B: /api/v1/auth/oidc/login → Entra → /api/v1/auth/oidc/callback
    B-->>UI: session + refresh + CSRF cookies
    UI->>B: POST /api/v1/inference/runs/{userId}/start
    B->>P: persist user action + AI placeholder (streaming_status='queued')
    B-->>UI: detail + summary + run + assistant message
    B->>B: launch background asyncio task (detached)
    UI->>B: GET /api/v1/inference/runs/{userId}/{run_id}/events (SSE)
    B-->>UI: snapshot frame
    B->>A: POST /agents/{slug}/stream (inside background task)
    A-->>B: AG-UI SSE frames
    B->>B: accumulate in InferenceRunRuntime (no per-chunk DB writes)
    B->>B: XADD inference:run:{id}:events <payload>
    B-->>UI: event frames with seq (XREAD BLOCK)
    B->>P: terminal DB write (terminal streaming_status, content, raw_events)
    B->>B: XADD terminal + EXPIRE 3600s on the Redis stream
    B-->>UI: terminal frame → stream ends
```

### Retrieval and Tooling Flow

The agents service can combine model reasoning with vector retrieval, spreadsheet analytics, the user's own MCP servers and sandboxed command execution, then emit the resulting activity back to the UI as structured events. For each run the bridge sends the agent the user's MCP servers and credentials, and the agent opens one session per server, through `mcp_gateway`, for that run only. Without a sandbox runner (`SANDBOX_RUNNER_URL` empty) deep agents simply have no `execute` tool.

```mermaid
flowchart TD
    Prompt["User prompt"]
    Agent["Selected agent"]
    Decide{"Needs retrieval or tools?"}
    RAG["RAG service"]
    MCP["User's remote MCP servers<br/>via mcp_gateway"]
    Approve{"User approves the command?"}
    Sandbox["Sandbox runner (optional)<br/>throwaway gVisor box"]
    Chroma["Chroma search"]
    DuckDB["DuckDB SQL over Excel"]
    Stream["AG-UI events"]

    Prompt --> Agent
    Agent --> Decide
    Decide -->|"Vector or tabular grounding"| RAG
    Decide -.->|"External tools, when the user added servers"| MCP
    Decide -.->|"execute, deep agents only"| Approve
    Approve -->|"Approved"| Sandbox
    RAG --> Chroma
    RAG --> DuckDB
    RAG --> Agent
    MCP --> Agent
    Sandbox --> Agent
    Agent --> Stream
```

### Browser Rendering Flow

The UI does not just append streamed text. It receives events over Server-Sent Events from the run's events endpoint and folds them into a run timeline: assistant text, thinking, tool calls and approvals, plan snapshots, sub-agent activity, charts and artifacts. A fresh subscribe first gets a snapshot (the full event log so far, or the final state of a finished run). The run continues on the server even if the browser disconnects; reconnecting with `since=<lastSeenSeq>` replays missed events from the per-run Redis stream (1 h post-terminal TTL) before resuming live events. The bridge, not the browser, writes the finished run to Postgres.

```mermaid
flowchart LR
    Observer["Run events stream (SSE)<br/>(/inference/runs/.../events)"]
    Snapshot["Snapshot frame<br/>(event log so far, or final state)"]
    Redis["Redis Stream<br/>inference:run:{id}:events"]
    Live["Live event frames<br/>(seq + payload)"]
    Apply["applyRunEvent(...)"]
    Reduce["reduceTimelineEvents(...)<br/>run timeline"]
    Text["Assistant text"]
    Thinking["Thinking"]
    Tools["Tool calls + approvals"]
    Plan["Plan snapshots"]
    Sub["Sub-agent activity"]
    Charts["Charts + artifacts"]

    Observer --> Snapshot
    Observer --> Redis
    Redis --> Live
    Snapshot --> Apply
    Live --> Apply
    Apply --> Reduce
    Reduce --> Text
    Reduce --> Thinking
    Reduce --> Tools
    Reduce --> Plan
    Reduce --> Sub
    Reduce --> Charts
```

## Examples

Representative use cases supported by the current codebase:

- Bring your own models: save a key for OpenAI, Anthropic, Google or xAI (or add your own vLLM / OpenRouter server), then run any agent, a platform one too, on any model you turned on.
- General agentic orchestration: use the Omni/deep-agent path for planning, background sub-agents, tool use, sandboxed code execution, and documents on the canvas.
- Custom agents: build your own deep agent in the agent builder, with version history and YAML import.
- Automations: run a prompt on a schedule, or chain steps into a workflow with approval points.

## Services

| Service | Role | Default Port | Main Stack | Docs |
| --- | --- | ---: | --- | --- |
| `agentic_ui` | Browser chat app and reverse proxy entrypoint | `8050` | React 18, Vite 6, nginx | [UI README](magenticx/agentic_ui/README.md) |
| `dialogue_bridge` | Authenticated BFF (Entra sign-in, KMS-signed sessions), persistence layer, detached run manager, per-user MCP registry | `8002` | FastAPI, SQLAlchemy, Alembic, Postgres | [Bridge README](magenticx/dialogue_bridge/README.md) |
| `agents` | Streaming agent runtime, async sub-agents and AG-UI normalization | `8003` | FastAPI, LangGraph, deepagents, LangChain provider integrations | [Agents README](magenticx/agents/README.md) |
| `rag_service` | Retrieval and SQL over spreadsheet-backed data, kept for a future RAG plan (no caller today) | `8001` (internal) | FastAPI, Chroma, DuckDB | [RAG README](magenticx/rag_service/README.md) |
| `mcp_gateway` | Egress proxy for all MCP traffic (public internet only) | `4750` (internal) | Smokescreen | [MCP servers](docs/flows/mcp-servers.md) |
| `vectordb` | Persistent vector storage for retrieval | `8000` (internal) | Chroma 0.6.3 | integrated |
| `chat_postgres` | `chat_db` (conversations, attachments, the `streaming_*` run lifecycle on `messages`, message embeddings) and the agents' `agent_runtime` database (checkpoints, files, tasks, skills, memory) | `5432` | PostgreSQL 16 + pgvector | [schema](docs/architecture/database-schema.md) |
| `redis` | Per-run AG-UI event log (Redis Streams) behind the SSE stream's cursor-based replay; session denylist; background-task streams | `6379` (internal) | Redis 7.4 alpine | integrated |
| `sandbox_runner` | Runs `execute` calls in throwaway gVisor boxes — optional sibling project | `8090` (internal) | FastAPI, dind, gVisor | [sandbox](https://github.com/konstantinosmpouros/sandbox) |

## Repository Map

```text
.
├── README.md
├── LICENSE
├── SECURITY.md
├── .github/workflows/       CI/CD pipeline, security scans, code review
├── docs/
│   ├── architecture/        services, ports, schema, secrets, deployment, configuration
│   ├── development/         service references, AG-UI protocol, tool harness, frontend, observability
│   └── flows/               one doc per feature flow (auth, inference, sharing, ...)
├── plans/                   design plans
├── notebooks/               exploratory and analysis notebooks
├── tests/                   per-service test suites + integration tests
└── magenticx/
    ├── agentic_ui/          React SPA, nginx proxy, AG-UI rendering
    ├── dialogue_bridge/     FastAPI BFF, auth, persistence, detached inference runs
    ├── agents/              Agent runtime, deep agents, AG-UI event output
    ├── rag_service/         Retrieval and DuckDB-backed analytics
    ├── mcp_gateway/         Smokescreen egress proxy for MCP traffic
    ├── tls/                 Internal-CA cert generation + TLS entrypoints (Dennis)
    ├── vectorstores/        Chroma persistence (gitignored)
    ├── .env.example         every local setting and key, with how to generate it
    ├── docker-compose.yaml        local stack, built from source
    └── docker-compose-denis.yaml  production Swarm stack (GHCR images, mTLS); its tags are the release
```

## Quick Start

### Prerequisites

- Docker and Docker Compose — every service runs in a container
- A Microsoft Entra ID app registration (sign-in is Entra-only; there is no username/password login)
- A key for at least one model provider (OpenAI, Anthropic, Google or xAI). There is no platform key: each user saves their own in **Settings → Providers** after signing in; voice needs OpenAI
- Node.js 22 and Python 3.12 only for running tests and checks on the host

### Core Stack

1. Copy `magenticx/.env.example` to `magenticx/.env` and fill it in. Each value has a one-line comment, including the commands that generate the random secrets, the local KMS key and the local session-signing key. Every local key lives in `.env` (gitignored); production keeps them in OCI KMS instead.

    Register `http://localhost:8050/api/v1/auth/oidc/callback` on the Entra app and put your account in the allowed group. The bridge refuses to start without the Entra tenant, client and secret, or without a session-signing key.

2. Start the stack, defined in `magenticx/docker-compose.yaml`:

    ```bash
    docker compose -p magenticx -f magenticx/docker-compose.yaml up --build
    ```

3. Open `http://localhost:8050`. This is the only way to run and view the app — there is no separate dev server to use. After a code change, rebuild just that service and hard-refresh:

    ```bash
    docker compose -p magenticx -f magenticx/docker-compose.yaml up -d --build --no-deps <service>
    ```

This core stack includes `agentic_ui`, `dialogue_bridge`, `agents`, `rag_service`, `mcp_gateway`, `vectordb`, `chat_postgres` and `redis`. Database migrations run automatically when the bridge starts.

### Optional Sibling Projects

Each is its own repository, started from its own folder after this stack:

| Project | Adds | Turn on |
| --- | --- | --- |
| [sandbox](https://github.com/konstantinosmpouros/sandbox) | The `execute` tool (joins `sandbox_net`) | `SANDBOX_RUNNER_URL=http://sandbox_runner:8090` in `magenticx/.env` |
| [langfuse](https://github.com/konstantinosmpouros/langfuse) | Agent traces: prompts, tool calls, tokens, cost (shares the `langfuse` network) | Start it; the compose reads its project keys. Down or not set up = no traces |
| [monitoring](https://github.com/konstantinosmpouros/monitoring) | Grafana, Prometheus, Loki on `http://localhost:3000` | `LOG_FORMAT=json` in `magenticx/.env` (for the log panels) |

Without them magenticX runs normally, with no `execute`, no traces and no dashboards.

### Main URLs

When the default Compose setup is running (local hops are plain HTTP):

- UI: `http://localhost:8050`
- Dialogue Bridge: `http://localhost:8002` (debugging only)
- Agents: `http://localhost:8003` (debugging only)
- Postgres: `localhost:5432`
- RAG Service: `http://rag_service:8001` (internal only — not host-bound)
- Chroma: `http://vectordb:8000` (internal only — not host-bound)
- Redis: `redis://redis:6379/0` (internal only — not host-bound)
- MCP egress proxy: `http://mcp_gateway:4750` (internal only — reached by agents and the bridge on `mcp_net`)
- Sandbox runner (when running): `http://sandbox_runner:8090` (internal only — reached by agents on `sandbox_net`)

### Tests and Checks

Tests live in `tests/<service>/` and run on the host in one virtual env per service (`.venv/<service>`), as CI does. The UI checks run from `magenticx/agentic_ui`:

```bash
npm run typecheck && npm run lint:ceiling && npm run test
```

For service-by-service detail, use the implementation READMEs:

- [Agentic UI](magenticx/agentic_ui/README.md)
- [Dialogue bridge](magenticx/dialogue_bridge/README.md)
- [Agents](magenticx/agents/README.md)
- [RAG service](magenticx/rag_service/README.md)

## Deployment

Production runs on an Oracle Cloud ARM64 VM as a Docker Swarm stack managed by Portainer, at [agents.magenticx.com](https://agents.magenticx.com). The images are private in the GitHub Container Registry. The image tags in `magenticx/docker-compose-denis.yaml` are the release: bump a service's tag (patch only) with its code change and merge to `main`. Images are never built or pushed by hand.

```mermaid
flowchart LR
    Push["Push to main<br/>(tag bump in docker-compose-denis.yaml)"]
    CI["GitHub Actions ci<br/>tests, ARM64 build, Trivy scan"]
    GHCR["GHCR<br/>private images, tags never overwritten"]
    CD["GitHub Actions cd<br/>environment: production"]
    Portainer["Portainer stack webhook<br/>pulls main, rolling update"]
    Live["agents.magenticx.com<br/>/api/health + /version.txt"]

    Push --> CI
    CI --> GHCR
    CI --> CD
    CD --> Portainer
    Portainer --> GHCR
    CD -.->|"polls until new versions answer"| Live
```

On the VM every service hop is HTTPS with mutual TLS against an internal CA, Postgres and Redis use verified TLS, and only `agentic_ui` sits behind Cloudflare and Nginx Proxy Manager. Session tokens are signed by an HSM-held key in OCI KMS, and every encryption key is stored KMS-wrapped and unwrapped at boot; only the VM may use those keys. Full runbook: [docs/architecture/deployment.md](docs/architecture/deployment.md); keys and secrets: [docs/architecture/secrets.md](docs/architecture/secrets.md).

## Screens and Diagrams

### Network and Request Flow

Ports and protocols of the local stack. On Dennis the same hops run over HTTPS with mTLS (MCP traffic is an HTTP `CONNECT` through `mcp_gateway`, TLS end to end to the remote server), and the browser arrives through Cloudflare and Nginx Proxy Manager.

```mermaid
flowchart TD
    Browser["Browser"] -->|"HTTP :8050"| Nginx["nginx — agentic_ui"]
    Nginx -->|"/ → static SPA assets"| SPA["React SPA"]
    Nginx -->|"/api/ → proxy_pass :8002"| Bridge["dialogue_bridge :8002"]
    Bridge -->|"HTTP :8003"| Agents["agents :8003"]
    Bridge -->|"asyncpg :5432"| PG["chat_postgres :5432"]
    Bridge -->|"Redis :6379"| Redis["redis :6379"]
    Bridge -->|"HTTPS"| Entra["Microsoft Entra ID"]
    Agents -->|"HTTP :8002 (internal routes)"| Bridge
    Agents -->|"Postgres :5432 (agent_runtime)"| PG
    Agents -->|"Redis :6379 (task streams)"| Redis
    Agents -.->|"HTTP :8001 (no caller today)"| RAG["rag_service :8001"]
    Agents & Bridge -->|"CONNECT :4750"| Egress["mcp_gateway :4750"]
    Egress -->|"HTTPS :443"| MCP["Remote MCP servers"]
    Agents -.->|"HTTP :8090 (optional)"| Sandbox["sandbox_runner :8090"]
    RAG -->|"HTTP :8000"| Chroma["vectordb :8000"]
    Agents & RAG -->|"HTTPS, the user's key"| Providers["Model providers"]
    Egress -->|"HTTPS :443"| Custom["Users' own model servers"]
```

### Chat Lifecycle

```mermaid
sequenceDiagram
    participant U as User
    participant UI as Agentic UI
    participant B as Dialogue Bridge
    participant P as Postgres
    participant A as Agents
    participant R as Redis Stream

    U->>UI: Send message
    UI->>B: POST /api/v1/inference/runs/{userId}/start
    B->>P: persist user action + AI placeholder (streaming_status='queued')
    B-->>UI: detail + summary + run + assistant message
    B->>B: launch detached asyncio task
    UI->>B: GET /api/v1/inference/runs/{userId}/{run_id}/events (SSE)
    B-->>UI: snapshot frame
    B->>A: POST /agents/{slug}/stream (inside background task)
    A-->>B: AG-UI SSE frames
    B->>R: XADD inference:run:{id}:events <payload>
    R-->>B: XREAD BLOCK → (seq, payload)
    B-->>UI: event frames with seq
    U->>UI: disconnect / refresh
    Note over B,A: run continues server-side uninterrupted — events keep landing in Redis
    UI->>B: reconnect → GET .../events?since=<lastSeq>
    R-->>B: replay missed events from <lastSeq>
    B-->>UI: replayed events + live tail
    B->>P: terminal DB write (terminal streaming_status + final content/events)
    B->>R: XADD terminal + EXPIRE 3600s
    B-->>UI: terminal frame → stream ends
```

### Authentication

Microsoft Entra ID is the only way in; there is no password login and no Vault. The bridge mints its own RS256 session JWTs and verifies them by signature alone, against public keys loaded at boot — no database or KMS call on the request path. In production the signature comes from an HSM key in OCI KMS; locally from a key in `.env`. A browser can stay signed in to several accounts and switch between them.

```mermaid
sequenceDiagram
    participant B as Browser
    participant Bridge as Dialogue Bridge
    participant E as Microsoft Entra ID
    participant PG as Postgres
    participant K as OCI KMS (HSM)
    participant R as Redis

    B->>Bridge: GET /api/v1/auth/oidc/login
    Bridge-->>B: 302 to Microsoft (auth code + PKCE)
    B->>E: Microsoft sign-in
    E-->>B: 302 to /api/v1/auth/oidc/callback
    B->>Bridge: GET /api/v1/auth/oidc/callback (code, state)
    Bridge->>E: redeem code, validate id_token + allowed groups
    Bridge->>PG: upsert user by Entra oid
    Bridge->>K: sign access + refresh token digests
    Bridge-->>B: 302 into the app + HttpOnly session and refresh cookies, CSRF cookie

    Note over B,Bridge: Every authenticated request
    B->>Bridge: request + X-CSRF-Token header + session cookie
    Bridge->>Bridge: verify JWT signature + CSRF double-submit
    Bridge->>R: session denylist check
    Bridge-->>B: response

    Note over B,Bridge: Token refresh
    B->>Bridge: POST /api/v1/auth/session/refresh (refresh cookie)
    Bridge->>R: refresh-token reuse check + rotation
    Bridge->>K: sign the rotated tokens
    Bridge-->>B: new session, refresh and CSRF cookies

    Note over B,Bridge: Sign out
    B->>Bridge: POST /api/v1/auth/logout
    Bridge->>R: denylist the session until it expires
    Bridge-->>B: clear all cookies
```

## Documentation Hub

Use the root README for orientation, then jump into the service manuals and the `docs/` reference (authoritative):

- [Agentic UI](magenticx/agentic_ui/README.md), [Dialogue Bridge](magenticx/dialogue_bridge/README.md), [Agents Service](magenticx/agents/README.md), [RAG Service](magenticx/rag_service/README.md)
- Architecture: [overview](docs/architecture/overview.md), [database schema](docs/architecture/database-schema.md), [configuration](docs/architecture/configuration.md), [secrets](docs/architecture/secrets.md), [deployment](docs/architecture/deployment.md), [service startup](docs/architecture/service-startup.md)
- Development: [frontend architecture](docs/development/frontend-architecture.md), [AG-UI protocol](docs/development/agui-protocol.md), [agent development](docs/development/agent-development.md), [tool harness](docs/development/tool-harness.md), [retrieval and tools](docs/development/retrieval-and-tools.md), [observability](docs/development/observability.md)
- Flows: one doc per feature in [docs/flows/](docs/flows/) — see the [Features](#features) table
- Sibling projects: [Sandbox runner](https://github.com/konstantinosmpouros/sandbox), [Langfuse](https://github.com/konstantinosmpouros/langfuse), [Monitoring](https://github.com/konstantinosmpouros/monitoring)

## Development Notes

- If you are working on the browser experience, start with `magenticx/agentic_ui` and [frontend-architecture.md](docs/development/frontend-architecture.md).
- If you are changing auth, sessions, chat persistence, the MCP server registry, or detached inference runs, start with `magenticx/dialogue_bridge`.
- If you are changing agent workflows, tools, sub-agents, or AG-UI stream behavior, start with `magenticx/agents`.
- If you are changing retrieval collections, Excel analytics, or DuckDB behavior, start with `magenticx/rag_service`.
- If you are changing where MCP traffic may go, start with `magenticx/mcp_gateway/smokescreen.yaml`.
- If you are changing the sandbox runner, work in the [sandbox](https://github.com/konstantinosmpouros/sandbox) repository.
- A change to a documented flow updates its doc in `docs/` in the same change.

## License

This repository is licensed under the [MIT License](LICENSE).
