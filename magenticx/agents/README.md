# Agents Service

The `agents` service is the inference and orchestration layer for the project. It exposes an internal FastAPI API that:

- discovers the agent templates at startup (Python classes) and loads user-authored agents from `agent_runtime` on demand
- streams agent execution as AG-UI compatible Server-Sent Events (SSE), with HITL pauses resumed through `/resume`
- keeps every run's state in a durable LangGraph checkpointer (`AsyncPostgresSaver` on the `agent_runtime` database)
- runs every sub-agent as a background task on its own thread (async sub-agents, plan 41)
- opens one MCP session per server the run may use (its MCP access bundle from the bridge — the servers the user added to their registry, catalogue picks or custom ones; there are no built-in servers), every one through the `mcp_gateway` egress proxy (`MCP_GATEWAY_URL`; empty in the code = MCP off, set by both composes)
- serves the agent's own data: conversation files, sources, documents, memory, skills, agent definitions and workflows
- provides utility endpoints for speech-to-text, read-aloud, realtime voice, embeddings, titles and starter suggestions
- holds no model key: every model call runs on the caller's own provider key, sent per request in `X-Provider-Credentials` (plan 47)

This README is the entry point for `magenticx/agents`. The full, authoritative reference is [docs/development/agents-service-reference.md](../../docs/development/agents-service-reference.md).

## 1. What This Service Owns

1. Agent registry and runtime selection (Python-class agents and user-authored YAML deep agents).
2. Per-request orchestration, SSE streaming, HITL resume and manual compaction.
3. The durable LangGraph checkpointer and per-branch threads (`agent_runtime`).
4. Background tasks: every sub-agent run, its rows in `agent_runtime` and its event streams in Redis.
5. Per-run MCP sessions and tool attachment.
6. The agent's data in `agent_runtime`: conversation files (plan 36, encrypted rows), citable sources (plan 42), memory, skills (plan 30) and agent definitions (agent builder).
7. Utility inference endpoints adjacent to chat: dictation, read-aloud, realtime voice, embeddings, titles and suggestions.
8. The workflow engine (plan 38): workflow definitions and versions in `agent_runtime`, and running them as AG-UI streams.

It does not own authentication, chat persistence, run history or the user-facing API. Those live in `dialogue_bridge` and the UI. Every route is internal: callers present `INTERNAL_SERVICE_SECRET` in the `X-Internal-Proxy-Secret` header.

## 2. System Position

```mermaid
flowchart LR
    UI[agentic_ui] --> BFF[dialogue_bridge]
    BFF --> AGENTS[agents service]
    AGENTS -.->|memory search, MCP credentials, steering| BFF
    AGENTS --> LLM[model providers on the user's key: OpenAI, Anthropic, Google, xAI, admin endpoints]
    GW --> CS[the user's own OpenAI-compatible servers]
    AGENTS --> PG[(agent_runtime: Postgres pgvector pg16)]
    AGENTS --> REDIS[(Redis: task streams, steering, approval mode)]
    AGENTS -.->|optional, per run| GW[mcp_gateway egress proxy]
    GW --> MCP[remote MCP servers: the user's own]
    AGENTS -.->|optional: execute| SBX[../sandbox runner, gVisor]
    AGENTS -.->|optional, fail-open| LF[../langfuse traces]
```

The sandbox runner and Langfuse are sibling projects in the workspace; mAgenticX boots and runs without them.

## 3. Service Responsibilities

### Inference and streaming

- `POST /agents/{agent_slug}/stream` is the main entrypoint; `POST /agents/{agent_slug}/resume` continues a run paused on a HITL interrupt.
- The service resolves the agent, opens the run's MCP sessions (when MCP is on; one per server of the `mcp_access` bundle the bridge sends beside the run config, in parallel), attaches the allowed tool subset, and streams normalized AG-UI events over SSE. With MCP off, or a server that can't be reached within `MCP_CONNECT_TIMEOUT_SECONDS`, the run goes ahead without those tools — it never fails for lack of MCP.
- `POST /agents/{agent_slug}/compact` (and `/compact/undo`) compacts or restores a branch thread between turns — see [context-compaction](../../docs/flows/context-compaction.md).

### Agent discovery

- Python-class agents are discovered from `langgraph_agents` and `deep_agents` at import. Only classes that inherit from `LangGraphAgent` or `DeepAgent` and declare a non-empty `name` are registered.
- User-authored agents (the agent builder) are YAML specs stored in `agent_runtime` (`harness/agent_registry/`), served by one generic `YamlDeepAgent` and loaded per user on demand. See [agent-builder](../../docs/flows/agent-builder.md).
- `DISABLED_AGENT_SLUGS` removes matching agents from the registry at startup.

### Async sub-agents

- Every sub-agent is a background task on its own thread; there is no blocking `task` tool. A deep agent launches one with `start_async_task`, and the result comes back to the parent as a task notification.
- `harness/async_tasks/` runs them (`TaskRunner`, started in the lifespan); task rows live in `agent_runtime`, and Redis carries only the event streams the bridge reads. (The service's other uses of Redis are two small reads before a model call: the steering doorbell and the conversation's live approval mode.)
- `/ap` serves the Agent Protocol endpoints deepagents' async sub-agents call (in process, launch token + task-row authorisation); `/tasks` is the bridge's internal task API.
- Full flow: [async-subagents](../../docs/flows/async-subagents.md).

### No MCP catalogue

- This service keeps no MCP catalogue and serves none: every MCP server is one a user added to their own registry in the bridge, so its tools exist only inside the run whose access bundle names it.
- Before a run, MCP tools are known only as the references an agent or workflow declares: the Agents tab lists an agent's declared MCP tools, spec validation refuses only a user's own `r-…` server, and a workflow's MCP step is resolved when it runs.

### Sandboxed `execute`

- `execute` runs code in the sibling `../sandbox` runner (one gVisor box per call). It exists only when `SANDBOX_EXECUTION_ENABLED` is true **and** `SANDBOX_RUNNER_URL` is set, and every call needs the user's approval, in every approval mode but Autopilot. See [sandboxed-execution](../../docs/flows/sandboxed-execution.md).

### Skills and memory

- The image bundles no catalogue skills: a lifespan task syncs a remote catalogue daily into `agent_runtime`, and a skill's files are fetched and verified only when someone adds it ([remote-skills](../../docs/flows/remote-skills.md)). The exception is the four platform document skills (`docx`, `xlsx`, `pptx`, `pdf`, plan 44), shipped in `harness/skill_registry/platform_skills/` and mounted read-only.
- Memory is per (user, agent), stored in `agent_runtime` and mounted at `/memories/` ([agent-memory](../../docs/flows/agent-memory.md)).

### Workflow engine

A workflow is a LangGraph graph described as data (`WorkflowSpec`: inputs, declared state with reducers, nodes from a closed catalogue, edges). It is not an agent, and a run is not a conversation. `harness/workflows/` validates a spec (node-addressed issues), compiles it onto the durable checkpointer and streams a run; every frame carries a `workflow` envelope (`runId`, `nodeId`, `executionId`, `parentExecutionId`, `iteration`). `GET /workflows/catalog` lists the node kinds with their config schemas. Definitions live in `agent_runtime` (`workflow_definitions`, `workflow_versions`, `workflow_persisted_state`, DDL on boot); run history is the bridge's. Full reference: [docs/flows/workflows.md](../../docs/flows/workflows.md).

## 4. Runtime Architecture

### 4.1 Core components

```mermaid
classDiagram
    class BaseAgent {
        +name
        +agent_id
        +label
        +version
        +type
        +manifest()
        +attach_tools()
        +astream(payload)
        +_validate_config()
        +_encode_run_error()
    }

    class LangGraphAgent {
        +state
        +build()
        +register_agents()
        +register_nodes()
        +register_graph_nodes(graph)
        +register_graph_edges(graph)
    }

    class DeepAgent {
        +instructions
        +hitl_gates
        +skills_paths
        +sub_agents
        +default_middleware()
        +build_deep_agent()
        +register_subagents()
        +register_agent()
    }

    class YamlDeepAgent {
        +spec
    }

    BaseAgent <|-- LangGraphAgent
    BaseAgent <|-- DeepAgent
    DeepAgent <|-- YamlDeepAgent
```

All four live in `harness/abstractions/`.

### 4.2 Request lifecycle

```mermaid
sequenceDiagram
    participant Client as dialogue_bridge
    participant FastAPI as router/inference.py
    participant Registry as AGENT_REGISTRY
    participant MCP as MCP servers (via mcp_gateway)
    participant Agent as Agent Runtime
    participant AGUI as Stream Normalizer

    Client->>FastAPI: POST /agents/{slug}/stream
    FastAPI->>Registry: resolve slug (Python class or user agent)
    FastAPI->>Agent: instantiate agent with config
    opt MCP on (a server that fails costs only its tools)
        FastAPI->>MCP: one session per server of the bundle, in parallel
        FastAPI->>MCP: list tools, sanitise, name, check the approved hash
    end
    FastAPI->>Agent: attach configured tool subset
    FastAPI->>Agent: astream({messages}) on the durable thread
    Agent-->>AGUI: LangGraph / DeepAgent chunks
    AGUI-->>Client: normalized SSE frames
```

### 4.3 Runtime selection model

- `BaseAgent` is the shared contract for config validation, metadata, tool attachment, and error formatting.
- `LangGraphAgent` is used for graph-based domain workflows.
- `DeepAgent` is used for autonomous agents built with `deepagents`; its system prompt is composed by `harness/prompt_engineering/` (the agent's instructions first, then the platform sections).
- `YamlDeepAgent` is the one generic deep agent behind every user-authored agent.

### 4.4 Important runtime behavior

- Checkpoints are durable: one process-wide `AsyncPostgresSaver` over the `agent_runtime` database, keyed by a branch-scoped `thread_id` from `config.run_config.configurable.thread_id`. Edit/retry forks a new thread from the parent checkpoint (copy-on-fork). Threads have no TTL; they are deleted with the conversation or the account.
- MCP tools are attached only when MCP is on, their server is in the run's MCP access bundle, and the agent declares them in its spec (or the user enabled them in Settings → Agents) and they match live tool identities; a reviewed connector's tools are on by default ([connectors](../../docs/flows/connectors.md)). The request carries no tool list; the bundle is held in memory and never copied into the run config.
- Deep agents drop any MCP tool whose name collides with a built-in tool (`write_todos`, `read_file`, `execute`, `start_async_task`, …; the roster is `harness/tools/builtins.py`), so an approval gate keyed on that name can't point at the wrong tool.
- Which tool calls pause for the user is decided at every call by the conversation's approval mode (`harness/tools/approval_policy.py`); a reviewed connector's guarded tools (send, share, delete) ask in every mode.
- Stream failures are converted into a `RUN_ERROR` SSE payload instead of a partially broken HTTP response.

## 5. Request and Response Contracts

### 5.1 Streaming request body

`POST /agents/{agent_slug}/stream`

```json
{
  "messages": [
    {
      "role": "user",
      "content": "Show me the top 5 countries by average discount."
    }
  ],
  "config": {
    "context": {
      "user_id": "user-123",
      "conversation_id": "conv-456",
      "run_id": "run-001"
    },
    "run_config": {
      "configurable": {
        "thread_id": "thread-789"
      }
    }
  },
  "mcp_access": { "servers": [] }
}
```

- `context` also carries the run's flags (memory, past-conversation search, interactive, personalization, tool config); the bridge builds it.
- `mcp_access` is the run's MCP access bundle (plan 46): each server's URL, transport, headers (credentials), approved `tools_hash`, switched-off tools and, for a reviewed connector, which tools only read and which are guarded. It is never part of `config`, never logged and never checkpointed. Omitted = no MCP tools.
- `definition` (optional) is a Try-it draft of a user agent, built without saving it.

The schemas are in `schema/inference.py` and `schema/mcp_access.py`.

### 5.2 Message normalization

The service accepts chat payloads as `messages`, where each message can contain:

- plain string content
- multimodal content parts such as:
  - `{ "type": "text", "text": "..." }`
  - `{ "type": "image_url", "image_url": "..." }`
  - `{ "type": "image_url", "image_url": { "url": "...", "detail": "high" } }`

System messages supplied by clients are stripped during normalization because each agent injects its own system prompts.

### 5.3 Endpoint surface

One router file per resource under `router/`; the full per-endpoint table is in [agents-service-reference § 5](../../docs/development/agents-service-reference.md#5-http-api).

| Router | Main paths | Purpose |
| --- | --- | --- |
| `inference.py` | `/agents/{slug}/stream`, `/resume`, `/compact`, `/compact/undo` | Runs, HITL resume, manual compaction |
| `catalog.py` | `/agents`, `/catalog/models`, `/catalog/models/refresh`, `/builtin-tools` | Agent manifests, the model catalogue (and its on-demand refresh), built-in tool roster |
| `agent_tools.py`, `commands.py` | `/agents/{user_id}/{slug}/tools`, `/model`, `/model-slots`, `/commands/{user_id}/{slug}` | Per-user tool / model / model-slot / slash-command views |
| `providers.py` | `/providers/{provider_id}/validate` | Test a user's key with the provider's own model list (`utils/providers.py::check_provider_key`) |
| `user_agents.py` | `/users/{user_id}/custom-agents/...` | Agent builder CRUD, validate, import/export, render, versions |
| `skills.py` | `/skills/catalogue/...`, `/skills/platform`, `/users/{user_id}/skills/...`, `/agents/{slug}/users/{user_id}/skills/...` | Remote catalogue search, user pool, per-agent assignment |
| `memories.py` | `/agents/{slug}/users/{user_id}/memories/...` | List / read / delete memory entries |
| `conversation_files.py`, `conversation_sources.py` | `/users/{user_id}/conversations/{id}/files`, `/sources`, `/reap` | Conversation files and sources; reap on delete |
| `documents.py`, `document_*.py` | `/users/{user_id}/conversations/{id}/documents/...` | Canvas documents: versions, comments, suggestions, export, office preview |
| `agent_protocol.py` | `/ap/threads/...` | Agent Protocol for async sub-agents (in process) |
| `tasks.py` | `/tasks/...` | The bridge's background-task API (get, list, cancel, resume, notified) |
| `workflows.py` | `/workflows/...` | Workflow catalogue, validate, CRUD, versions, run stream |
| `mcp.py` | `/mcp/warm` | Open a user's MCP sessions ahead of a run (voice mode starting) |
| `voice.py` | `/dictate/transcribe`, `/speech/read-aloud`, `/voice/speaker-session` | STT (with voice mode's language hint), read aloud (streamed), voice mode's realtime reader |
| `generation.py`, `embeddings.py` | `/titles/generate`, `/suggestions/generate`, `/side-questions/answer`, `/embed` | Titles, starter suggestions and recaps on the conversation's main model (`harness/models/side_calls.py`), embeddings for the bridge (`utils/embeddings.py::embed_texts`: `{texts, model}` on the caller's key → `{embeddings, model, dimensions}`) |
| `account.py`, `export.py` | `/users/{user_id}`, `/users/{user_id}/purge/threads`, `/users/{user_id}/export` | Account deletion and data export |

`/health` (in `main.py`) is unauthenticated and exists only for the container healthcheck.

### 5.4 Returned stream format

The stream is `text/event-stream` and carries AG-UI compatible frames such as:

- run lifecycle events
- thinking start/end and thought content
- assistant text start/chunk/content/end
- tool start/args/result/end, with tool usage metrics and cited sources
- custom events for plan snapshots, background tasks started (`TASK_LAUNCHED`) or reported (`TASK_SETTLED_INLINE`), and HITL interrupts
- a terminal `CHECKPOINT_COMMITTED` naming the head checkpoint, which the bridge stores so the next turn resumes or forks from it

Protocol reference: [agui-protocol](../../docs/development/agui-protocol.md).

## 6. AG-UI Streaming Normalization

Raw LangGraph and DeepAgent chunks are not sent directly to clients. They are normalized by `harness/agui/normalizer.py`.

```mermaid
flowchart TD
    A[Raw runtime chunk] --> B{Mode}
    B -->|messages| C[Assistant text chunks]
    B -->|updates| D[Tool calls / plans / HITL / task notifications]

    D --> E{Special case}
    E -->|__interrupt__| F[HITL_INTERRUPT custom event]
    E -->|write_todos| G[PLAN_SNAPSHOT custom event]
    E -->|start_async_task| H[TASK_LAUNCHED custom event]
    E -->|other tool| I[TOOL_CALL_START / ARGS]

    C --> J[TEXT_MESSAGE events]
    I --> K[Tool result matched from ToolMessage]
    K --> L[TOOL_CALL_RESULT / END]
```

### Normalization rules that matter

- `messages` mode is used for assistant text and tool result messages.
- `updates` mode is used for tool intent, plans, pulled task notifications, and interrupts.
- `__interrupt__` is translated into a dedicated `HITL_INTERRUPT` custom event.
- `write_todos` is collapsed into a single plan snapshot event instead of a normal tool lifecycle.
- `start_async_task` becomes `TASK_LAUNCHED` once its result names the task; so does a `message_agent` that put a finished sub-agent back to work.
- A message between a task and the agent that started it becomes `TASK_MESSAGE`.
- Nothing runs nested in a run's graph: every sub-agent is a background task streaming on its own thread (see [async-subagents](../../docs/flows/async-subagents.md)).

## 7. Agent Registry

The registry (`utils/agents.py`) is built from:

- the imports in `langgraph_agents/__init__.py` and `deep_agents/__init__.py` (Python-class agents, at import)
- user-authored agent definitions in `agent_runtime` (`harness/agent_registry/`), resolved per user on demand

Platform agents (no LangGraph agent ships today; `langgraph_agents/` is the discovery namespace for one). The two hidden ones are never listed: they answer only their slash command and replies to their answers.

| Slug | Runtime | Purpose | Main downstream dependency |
| --- | --- | --- | --- |
| `omni-agent-v1` | DeepAgent | General-purpose autonomous research, writing and file agent | Deep-agent harness, the user's MCP tools, sandbox |
| `deep-research-v1` (hidden) | DeepAgent | `/research`, `/deep-research`: a cited report ([deep-research](../../docs/flows/deep-research.md)) | The user's web search server, or the model provider's own search |
| `workflow-builder-v1` (hidden) | DeepAgent | `/workflow`: builds a workflow draft ([workflows](../../docs/flows/workflows.md)) | The workflow store |

## 8. Concrete Agent Workflows

### 8.1 Omni Agent

Purpose:

- provides a more autonomous, general-purpose agent using the `deepagents` framework
- its instructions are the class attribute `instructions` (`deep_agents/omni_agent/system_prompts.py`); the platform prompt sections, the user's skills, memory and personalization are added by the harness

```mermaid
flowchart TD
    A[DeepAgent build] --> B[compose system prompt]
    B --> C[mount workspace: conversation files, skills, memory]
    C --> D[register sub-agents]
    D --> E[build_deep_agent]
    E --> F[astream payload]
    F --> G[start_async_task: researcher / writer / general-purpose]
    F --> I[built-in tools + the user's MCP tools]
```

Sub-agents (each a background task; each can hand work to a `helper`, which can hand work to a `sub-helper`):

- `general-purpose`: deepagents' general-purpose sub-agent
- `researcher`: finds and checks facts across sources and returns them with their sources
- `writer`: turns a brief and findings into a document in `/conversation/output/`

Implementation notes:

- The main runtime is built via `build_deep_agent(...)` (`harness/abstractions/deep_agent/build.py`) on top of `create_deep_agent`.
- `hitl_gates` asks before `write_file`, `edit_file`, `execute` and `start_async_task` by default.
- Every sub-agent runs as a background task on its own thread (plan 41); its events reach the UI through the task drill-down, not the orchestrator's stream.

## 9. Tool Loading and MCP Integration

Tools come from three places: the built-in harness tools (`harness/tools/`, one folder per tool, registered in `registry.py`; deepagents' own tools in `builtins.py`), agent-specific tools attached in the agent class, and the user's MCP servers. The tool harness is documented in [tool-harness](../../docs/development/tool-harness.md) and [retrieval-and-tools](../../docs/development/retrieval-and-tools.md); MCP end to end in [mcp-servers](../../docs/flows/mcp-servers.md).

### 9.1 MCP tool flow

```mermaid
flowchart LR
    A[a run] --> Z{MCP_GATEWAY_URL set?}
    Z -->|no| X[no MCP tools: run uses own tools]
    Z -->|yes| B[open_mcp_sessions: the run's bundle, none without one]
    B --> C[one session per server, through mcp_gateway, its own headers]
    C --> D[list tools: caps, hygiene, tools_hash check]
    D --> E[model-facing names + server/tool keys in tool.metadata]
    E --> G[attach allowed tools to the agent instance]
```

### 9.2 Important implementation details

- Tool identity is `server_id/tool_name`, stamped on each run's tool in `tool.metadata` (`utils/mcp_sessions.py`).
- There are no built-in servers and no platform MCP keys: every server, URL and header comes from the run's bundle (a user who wants a search server adds it with their own key).
- A user's remote server's tools are named `<prefix>__<tool>` (64 characters at most); a catalogue tool keeps its name unless it collides.
- Tool names must match `^[A-Za-z0-9_-]{1,64}$`; descriptions are cleaned and capped at 1,024 characters; schemas over 32 KB or depth 8 (16 on one of our own servers) are dropped; at most 100 tools per server and 300 per run (`utils/mcp_hygiene.py`).
- A server's hints never decide an approval: in "Ask before changes" every MCP tool asks, except the read tools of a connector the platform reviewed, whose guarded tools ask in every mode (`mcp_rule` in `tool.metadata`). A live tool list whose hash differs from the approved one drops that server for the run (`mcp_tools_changed`).
- A run borrows its owner's open sessions and leaves them warm for `MCP_SESSION_IDLE_SECONDS` (one owner, one exact configuration, so never another user's). A call never outlives its session: when a server drops it, the call fails at once (`_LiveSession`).
- A server that asks the user itself before a sensitive call (Google's) has its question shown on the chat's question panel; where nobody can be asked the call is refused (`utils/mcp_approvals.py`).
- Connecting, the MCP handshake and the tool listing share one deadline per server, `MCP_CONNECT_TIMEOUT_SECONDS`. A server that misses it or refuses logs `mcp_session_unavailable` and the run continues without its tools.
- Background tasks and workflow runs fetch their owner's bundle from the bridge (`POST /v1/internal/credentials`, mTLS + the internal header); a refusal means no MCP tools.
- A server the bridge flags `web_search` has its results read for citable sources (`[src:ID]`, plan 42); no other tool cites.
- With MCP off, the Agents tab lists an agent's declared MCP tools as unavailable ("MCP is not enabled on this deployment").

## 10. Observability and Request Context

Logging lives in `core/logging/`; agent traces in `harness/observability/` (Langfuse). See [observability](../../docs/development/observability.md).

### What it does

- structured event logging with per-request context
- console or JSON formatting (`LOG_FORMAT=json` for the `../monitoring` log panels)
- request/response logging middleware
- exception handler registration
- value sanitization and redaction
- proxy-aware client IP resolution (`core/security/internal_trust.py`)
- Langfuse traces of runs (prompts, tool calls, tokens, cost): opt-in, off without `LANGFUSE_BASE_URL` and keys, and fail-open — Langfuse down never slows or fails a run

### Request context fields

The middleware sets contextual values such as:

- `request_id`
- `client_ip`
- `http_method`
- `http_path`
- `status_code`
- `user_id`
- `session_id`
- `conversation_id`
- `message_id`
- `agent_slug`

### Redaction behavior

- sensitive keys like `token`, `authorization`, `cookie` and `secret` are redacted
- high-volume or private content fields like `messages` and `content` are omitted
- `client_ip` is HMAC-hashed (`LOG_REDACTION_SECRET`); `user_id` and `session_id` are logged raw so they correlate with the database

### Proxy trust model

The client IP can be taken from forwarded headers only when the request comes from:

- the internal service secret header (`INTERNAL_SERVICE_SECRET`), or
- a trusted proxy CIDR range

Otherwise, the direct socket IP is used.

## 11. Configuration

Configuration is loaded from environment variables in `core/settings.py` (pydantic-settings; secrets use `SecretStr`). It is the authoritative list; [configuration](../../docs/architecture/configuration.md) covers the whole stack.

### 11.1 Core service settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `MODEL_OVERRIDES` | empty | JSON per model spec: correct a fact (`kind` and `dimensions` too) or hide a model |
| `LLM_ENDPOINTS` | empty | JSON list of admin-defined OpenAI-compatible endpoints `{id, name, base_url, needs_key, models}`; a model may declare `kind: "embedding"` + `dimensions`. The bridge reads it too |
| `DIALOGUE_BRIDGE_URL` | `https://dialogue_bridge:8002` | Reverse hop to the bridge: memory search, MCP credentials, steering |
| `AGENT_RUNTIME_DATABASE_URL` | required | The `agent_runtime` Postgres database (checkpointer, files, memory, skills, agents, tasks, workflows) |
| `REDIS_URL` / `REDIS_PASSWORD` | `redis://redis:6379/0` | Background-task event streams, the steering doorbell, the live approval mode |
| `MCP_GATEWAY_URL` | empty (MCP off) | The `mcp_gateway` egress proxy every MCP session goes through, `http://mcp_gateway:4750`. Empty = MCP off: no MCP connection at all, runs use the agent's own tools |
| `MCP_CONNECT_TIMEOUT_SECONDS` | `10` | Deadline (0 < x ≤ 120) per server for connect + handshake + tool listing; past it the run continues without that server's tools |
| `MCP_READ_TIMEOUT_SECONDS` | `300` | How long one MCP response (a tool call, an SSE event) may take |
| `SANDBOX_EXECUTION_ENABLED` | `false` | Kill switch for `execute` (the local compose defaults it to `true`) |
| `SANDBOX_RUNNER_URL` | empty | The `../sandbox` runner; empty = no `execute` |
| `REMOTE_SKILLS_ENABLED` | `true` | Daily sync of the remote skill catalogue |
| `LANGFUSE_BASE_URL` + keys | empty | Agent traces; off without them |
| `DISABLED_AGENT_SLUGS` | empty | Comma-separated slugs to exclude from registry |

### 11.2 Keys and secrets

There is no model key here: each user saves their own provider keys in Settings → Providers, and the bridge sends the run's keys in `X-Provider-Credentials`.

| Variable | Purpose |
| --- | --- |
| `INTERNAL_SERVICE_SECRET` / `INTERNAL_SERVICE_SECRET_FILE` | Shared secret for trusted internal callers, sent in `X-Internal-Proxy-Secret` (`TRUSTED_PROXY_HEADER_NAME`) — the service refuses to start if unset. `TRUSTED_PROXY_SECRET` is not read |
| `LANGGRAPH_AES_KEY` | AES key for data at rest in `agent_runtime` (checkpoints, conversation files, sources, scratch rows, task context/results); empty = no encryption |
| `ASYNC_TASKS_LAUNCH_SECRET` | HMAC key of the async-task launch token (empty = derived from `INTERNAL_SERVICE_SECRET`) |
| `LOG_REDACTION_SECRET` | HMAC key for log hashes (empty = a random per-process key) |

Locally every key comes from `magenticx/.env`. On Dennis the three keys above are KMS-wrapped (`LANGGRAPH_AES_KEY_WRAPPED`, `ASYNC_TASKS_LAUNCH_SECRET_WRAPPED`, `LOG_REDACTION_SECRET_WRAPPED`) and unwrapped at boot with OCI KMS (`core/vendors/keys/`, plans 48 and 55; `KMS_BACKEND=azure` unwraps with Azure Key Vault instead). There is no `secrets/` folder and no Vault. See [secrets](../../docs/architecture/secrets.md).

### 11.3 Default and speech model settings

| Variable | Default |
| --- | --- |
| `DEFAULT_AGENT_MODEL` | `openai:gpt-6-luna` |
| `OPENAI_STT_MODEL` | `gpt-transcribe` |
| `REALTIME_SPEAKER_MODEL` | `gpt-realtime-2.1-mini` |

Titles and suggestions run on the conversation agent's own main model (sent by the bridge as `model`, at the lowest effort it lists, bounded by `SIDE_CALL_TIMEOUT_SECONDS`); the embedding model is each user's own (the bridge chooses it from their active providers), sent with each `/embed` call.

### 11.4 Logging settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `LOG_LEVEL` | `INFO` | Logging level |
| `LOG_FORMAT` | `console` | `console` or `json` |
| `LOG_TIMEZONE` | `Europe/Athens` | Formatter timezone |

### 11.5 Tuning namespaces

The service also supports many tuning variables. The naming is consistent:

- `OMNI_*` for deep-agent model choices
- `MODEL_CATALOG_*`, `MODEL_REQUEST_TIMEOUT_SECONDS`, `MODEL_MAX_RETRIES` for the model catalogue and built models
- `ASYNC_TASKS_*`, `SUMMARIZATION_*`, `AGENT_RUNTIME_POOL_*`, `SANDBOX_RUNNER_*`, `REMOTE_SKILLS_*`, `RESEARCH_MAX_*`, `STEERING_*`, `MODEL_RATE_LIMIT_RETRY_*` for the harness

## 12. Directory Map

The full layout and placement rules are in `magenticx/CLAUDE.md` § agents and [agents-service-reference § 2](../../docs/development/agents-service-reference.md#2-directory-structure-actual).

```text
magenticx/agents/
├── main.py                 App factory, lifespan (checkpointer pool, task runner, skill sync, Langfuse), /health
├── router/                 FastAPI route handlers only, one file per resource (see § 5.3)
├── schema/                 Request/response DTOs, one module per concept
├── harness/                Everything the runtime is made of, one concern per package
│   ├── abstractions/       BaseAgent, LangGraphAgent, DeepAgent, AgentSpec, YamlDeepAgent, user agents
│   ├── prompt_engineering/ System-prompt composer and one module per section
│   ├── tools/              One folder per built-in tool; registry, builtins, HITL gates
│   ├── middlewares/        Agent middleware, one file each
│   ├── commands/           Slash commands
│   ├── filesystem/         The agent's virtual filesystem: mount table, branch scratch, sandbox backend
│   ├── conversation_files/ A conversation's files as encrypted rows (plan 36)
│   ├── sources/            Citable sources (plan 42)
│   ├── memory/             Per-(user, agent) memory over agent_runtime
│   ├── skill_registry/     Skill store, remote catalogue sync, platform skills
│   ├── agent_registry/     User-authored agent definitions
│   ├── async_tasks/        Background sub-agents: runner, store, launch token, Redis streams (plan 41)
│   ├── workflows/          Workflow engine (plan 38)
│   ├── checkpointer/       Durable saver bootstrap, fork, compaction
│   ├── agui/               AG-UI emitter, events, normalizer
│   ├── observability/      Langfuse traces
│   ├── models/             Every model on the user's key (plan 47): factory, credentials, catalog, facts, spec, slots,
│   │                       side_calls, effort, errors, providers/ (openai, anthropic, google, xai, endpoint + base)
│   └── canvas/ conversions/ personalization/
├── core/
│   ├── settings.py         Every env var this service reads
│   ├── http/               One pooled mTLS client per internal peer
│   ├── logging/            Structured logging, request middleware, redaction
│   ├── security/           Internal trust gate, outbound mTLS, MCP egress
│   ├── vendors/keys/       KMS unwrap at boot: KMS_BACKEND oci|azure|file (identical to the bridge's copy)
│   └── error_handling.py   Provider and stream error handling
├── utils/                  Registry discovery, MCP sessions/hygiene/access/approvals, endpoint helpers
│                           (embeddings.py: /embed, providers.py: key validation, title.py, suggestions.py)
├── langgraph_agents/       Discovery namespace for LangGraph agents (none today)
├── deep_agents/            omni_agent, deep_research, workflow_builder
├── requirements.txt
└── Dockerfile
```

## 13. Local Development

The stack runs only in Docker; the UI is at `http://localhost:8050`, and the agents service is also published on host port `8003` for debugging. After any change, rebuild just this service from the repo root:

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --build --no-deps agents
```

`--no-deps` is mandatory: it keeps Compose from recreating the dependency chain.

Host tests run in a per-service venv `.venv/agents` (Python 3.12), as CI does:

```bash
python -m pytest tests/agents -q
```

Without the optional pieces:

- with `MCP_GATEWAY_URL` unset, MCP is simply off: runs use the agent's own tools
- with `MCP_GATEWAY_URL` set but the proxy down, each run waits up to `MCP_CONNECT_TIMEOUT_SECONDS`, then continues without MCP tools
- without the `../sandbox` runner (`SANDBOX_RUNNER_URL` empty) there is no `execute` tool
- without `../langfuse` there are no traces

## 14. Docker and Compose

### Dockerfile

The service image:

- starts from `python:3.12-slim`
- installs dependencies from `requirements.txt` (`build-essential` only for the install, then purged)
- copies the service directory into `/app` (no secret shim: every secret is read through its `*_FILE` env)
- pre-creates `/var/magenticx` owned by UID 1000 (the container runs non-root)
- stamps the release tag (`APP_VERSION` build arg) into every log line
- starts Uvicorn on port `8003`

### Compose wiring

From `magenticx/docker-compose.yaml`:

- the service is exposed on `8003:8003`, runs as `1000:1000` with all capabilities dropped
- it depends on `chat_postgres` (`pgvector/pgvector:pg16`, which hosts the `agent_runtime` database)
- it joins `backend`, `frontend`, `mcp_net` (internal: agents, dialogue_bridge and the `mcp_gateway` proxy only), `sandbox_net` and `langfuse`
- it is configured with, among others:
  - `INTERNAL_SERVICE_SECRET`, `DIALOGUE_BRIDGE_URL=http://dialogue_bridge:8002`
  - no model key (each request brings the user's own); `MODEL_OVERRIDES` / `LLM_ENDPOINTS` are not passed by the compose
  - `AGENT_RUNTIME_DATABASE_URL`, `REDIS_URL`, `REDIS_PASSWORD`
  - `MCP_GATEWAY_URL=http://mcp_gateway:4750` — the egress proxy, a service in the same compose
  - `SANDBOX_EXECUTION_ENABLED` (default `true`) and `SANDBOX_RUNNER_URL` — empty (no `execute`) by default; set `http://sandbox_runner:8090` in `.env` when the runner runs
  - `LANGFUSE_BASE_URL` and the Langfuse key secrets
  - the plan 48 key variables (`KMS_BACKEND=file` locally)

`mcp_gateway` (Stripe Smokescreen, `magenticx/mcp_gateway/egress/`) is the only route out for MCP traffic: it alone is on `mcp_egress_net`, and it refuses every non-public destination. The sandbox runner is a sibling project in the workspace; it joins `sandbox_net` (owned here) as an external network:

- Sandbox runner: `POST /v1/exec` on `8090`, no host port — see [`../../../sandbox/README.md`](../../../sandbox/README.md)

### Dennis

Releases go GitHub CI/CD → GHCR (private) → Portainer webhook; the image tag in `magenticx/docker-compose-denis.yaml` is the release (patch bumps only). On Dennis every service-to-service hop is mTLS (internal CA, TLS entrypoint from the Dennis compose). See [deployment](../../docs/architecture/deployment.md).

## 15. Known Operational Characteristics

These are implementation facts worth knowing before extending the service:

- `/health` is unauthenticated (returns `{"status": "ok"}`), excluded from the request access log, and exists only for the container healthcheck.
- Startup fails fast if the `agent_runtime` database is unreachable: cross-turn resume depends on the checkpointer.
- Python-class registry discovery happens at import time; user agents are loaded per user on demand.
- MCP tools reach a run only from its own bundle's servers; their open sessions are pooled per owner, never shared.
- MCP is optional: a missing proxy or an unreachable server costs a run that server's tools, never the run.
- Checkpoints are durable and kept until the conversation or account is deleted.
- Redis is the doorbell, never the record: task rows in `agent_runtime` are authoritative.
- The service does not persist chat messages or user sessions; the bridge does.

## 16. Extension Guide

Step-by-step guide: [agent-development](../../docs/development/agent-development.md).

### To add a new LangGraph agent

1. Create a new package under `langgraph_agents/<your_agent>/` (`__init__.py` imports only, `agent.py` the class, `agents.py` chains, `nodes.py` nodes, `prompt_templates.py`, `structured_outputs.py`). Build every model with `self.chat_model(spec)`, never `init_chat_model`.
2. Create a class that subclasses `LangGraphAgent` and builds the graph only in `register_graph_nodes()` / `register_graph_edges()`.
3. Export that class from `langgraph_agents/__init__.py`.
4. Ensure the class declares:
   - `name`
   - `agent_id`
   - `label`
   - `version`
   - `description`
   - `icon`

### To add a new DeepAgent agent

Most new agents are user-authored in the agent builder and need no code. For a platform deep agent:

1. Create a package under `deep_agents/<your_agent>/` (`__init__.py` imports only, `agent.py` the class, `system_prompts.py` prompt strings).
2. Subclass `DeepAgent`, set `instructions` and, if needed, `hitl_gates`.
3. Implement `register_agent()` (call `self.build_deep_agent(...)`) and optionally `register_subagents()`.
4. Export the class from `deep_agents/__init__.py`.

### To add a built-in tool

1. Give it its own folder `harness/tools/<name>/` (a `tool.py` plus a barrel) and register it in `harness/tools/registry.py`.
2. Add its row to the roster in `harness/tools/builtins.py` (group, category, whether it asks by default).

### To expose a new MCP tool to the UI

1. There are no platform-run servers: a server is one a user adds in Plugins (a catalogue pick or a custom server), which reaches a run through its MCP access bundle.
2. Confirm its tools pass the rules in `utils/mcp_hygiene.py` (names, descriptions, schema size).

## 17. Quick File References

- `main.py`: app factory, lifespan, `/health`, router registration
- `router/inference.py`: `/stream`, `/resume`, compaction, MCP session wiring
- `utils/agents.py`: registry discovery, user agents, disabled-slug filtering
- `harness/abstractions/base_agent.py`: config validation, tool filtering, manifest metadata
- `harness/abstractions/langgraph_agent.py`: graph build and LangGraph streaming
- `harness/abstractions/deep_agent/`: deep-agent build lifecycle, mounts, middleware, tools, prompt
- `harness/agui/normalizer.py`: the key translation layer from runtime chunks to UI events
- `harness/async_tasks/runner.py`: background sub-agent runs
- `harness/checkpointer/`: durable saver, fork, compaction
- `utils/mcp_sessions.py`: per-run MCP sessions and the owner's warm pool
- `core/settings.py`: authoritative environment variable map
