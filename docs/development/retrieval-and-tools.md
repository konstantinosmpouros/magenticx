# Retrieval and Tools

The platform exposes two kinds of external capability to agents: **retrieval** (semantic search over a vector store and SQL queries over uploaded spreadsheets) and **tools** (arbitrary actions provided by MCP servers). Both are accessed through the same request path — the agent is loaded, MCP tools are attached, and the agent decides at runtime which tools to call. MCP is part of the core stack, but never required: each run opens one MCP session per server it may use — the built-in Tavily, and the servers the user added (plan 46) — every one through the `mcp_gateway` egress proxy; with `MCP_GATEWAY_URL` empty no MCP connection is made at all, and a server that can't be reached costs only its own tools. The per-user side (registry, OAuth, the run's MCP access bundle) is in [mcp-servers.md](../flows/mcp-servers.md). The RAG service is a separate FastAPI process that agents reach through a dedicated endpoint; it never talks to the dialogue bridge directly.

---

## Services Involved

```mermaid
flowchart LR
    Bridge["dialogue_bridge<br/>(:8002)"]
    Agents["agents<br/>(:8003)"]
    GW["mcp_gateway<br/>egress proxy (:4750)"]
    MCP["remote MCP servers<br/>Tavily, vendor, user's own"]
    RAG["rag_service<br/>(:8001)"]
    Chroma["ChromaDB<br/>(:8000)"]
    Duck["DuckDB<br/>(in-memory)"]

    Bridge -->|"POST /agents/{slug}/stream<br/>{messages, config, mcp_access}"| Agents
    Agents -.->|"one MCP session per server<br/>(HTTP CONNECT, TLS end to end)"| GW
    GW -.->|"public internet, port 443"| MCP
    Agents -->|"LangGraph retrieval nodes<br/>POST /retrieve/{collection}<br/>POST /excel/{table}/query/sql"| RAG
    RAG --> Chroma
    RAG --> Duck
```

All calls between the stack's services carry an `X-Internal-Proxy-Secret` header validated by a `require_internal_caller()` dependency. Agents and the RAG service are never reachable from the public internet. MCP servers are always remote (public HTTPS on port 443): `mcp_gateway` refuses every non-public destination, so no MCP server can reach `rag_service` or anything else inside the stack.

---

## Full Sequence

```mermaid
sequenceDiagram
    participant Browser
    participant Bridge as dialogue_bridge
    participant Agents as agents service
    participant MCP as MCP servers (via mcp_gateway)
    participant RAG as rag_service
    participant Chroma as ChromaDB
    participant Duck as DuckDB

    Browser->>Bridge: POST /v1/inference/runs/{user_id}/start {mode}
    Bridge-->>Browser: detail + summary + run + assistant placeholder
    Browser->>Bridge: GET /v1/inference/runs/{user_id}/{run_id}/events (SSE)
    Bridge->>Bridge: serialize message history with images
    Bridge->>Agents: POST /agents/{slug}/stream {messages, config, mcp_access}

    opt MCP on (else no MCP tools)
        Agents->>MCP: per server, in parallel: initialize + tools/list
        MCP-->>Agents: [Tool definitions] (a failed server costs only its tools)
    end
    Agents->>Agents: filter live tools to the agent's resolved set<br/>((agent.yaml declared ∪ user-enabled) − user-disabled), attach

    Agents->>Agents: agent.astream() — LangGraph execution
    Agents-->>Bridge: ToolCallStartEvent (SSE)
    Agents-->>Bridge: ToolCallArgsEvent (SSE)

    alt an MCP tool
        Agents->>MCP: tools/call {name, args} on that server's session
        MCP-->>Agents: tool result
    else a LangGraph retrieval node
        Agents->>RAG: POST /retrieve/{collection} or /excel/{table}/query/sql
        RAG->>Chroma: vector similarity search (or DuckDB query)
        Chroma-->>RAG: matching documents
        RAG-->>Agents: {documents:[...]} or {data:[...]}
    end

    Agents-->>Bridge: ToolCallResultEvent (SSE)
    Agents-->>Bridge: ToolCallEndEvent (SSE)
    Bridge-->>Browser: SSE frames (XADD → XREAD → event: event)
```

---

## Phase 1 — Tool Discovery and the Manifest Cache

The agents service keeps an in-memory manifest cache (`_MCP_TOOL_MANIFEST_CACHE`) of the **built-in** servers' tools only (Tavily): the catalogue the Agents page, agent-spec validation and the workflow catalogue need before any run. It is filled through the same per-run code a chat uses (`open_mcp_sessions(None)`, a short-lived set of sessions) and never touched when MCP is off. A user's own servers never enter it — a process-wide cache would show one user's tool names to another; their tools are listed by the bridge from each server's stored snapshot (see [tool-harness.md](tool-harness.md)). The cache key is `"{server_id}/{tool_name}"`.

**Tool names stay stable.** Citation extractors, `user_agent_tool_prefs` rows, agent definitions and workflow specs are keyed on the names the retired Docker MCP Gateway served. Tavily's remote server spells them with underscores, so `utils/mcp_builtins.py` maps each served name to the platform's:

| Served by `mcp.tavily.com` | Platform name (and key) |
| --- | --- |
| `tavily_search` | `tavily-search` (`tavily/tavily-search`) |
| `tavily_extract` | `tavily-extract` |
| `tavily_crawl` | `tavily-crawl` |
| `tavily_map` | `tavily-map` |
| `tavily_research` | `tavily-research` |
| anything else (e.g. `tavily_feedback`) | unchanged |

The session still calls the server by the name it serves. A bare name falls back to `BUILTIN_TOOL_SERVER` for its key; a run's tools carry their key in `tool.metadata["mcp_key"]` (`get_tool_cache_key`). arXiv was removed in plan 46 (no official remote server).

`list_mcp_tools()` is called from discovery only, never a run (a run opens its own sessions, Phase 2):

- The `GET /tools` endpoint in the agents service (serves the UI tool catalog) and `GET /mcp/servers` (the Plugins page's built-in server)
- The agent-tools endpoint (`router/agent_tools.py`), which warms the cache before listing an agent's tools — only when MCP is on
- Spec validation and the workflow catalogue (`known_mcp_tool_keys`, `mcp_tool_definitions`)

When `MCP_MANIFEST_CACHE_ENABLED=true` and the cache is already populated, a `GET /tools` request returns the cached list without opening a session (`mcp_tools_cache_hit`). A `force_refresh=True` call always fetches fresh data.

With MCP off, `list_mcp_tools()` returns `[]` and `GET /tools` answers `[]` with 200 (`tools_mcp_disabled`) without calling anything. With MCP on, a fetch opens the built-in servers within `MCP_CONNECT_TIMEOUT_SECONDS`; when none answers, the failure is remembered for 30 s, during which fetches fail fast (`mcp_tools_fetch_skipped`), and `GET /tools` returns 502.

`ToolManifest` fields exposed to the UI:

| Field | Source |
| --- | --- |
| `server_id` | the built-in server's id (`tavily`) |
| `tool_name` | the platform name (Tavily's mapped, see above) |
| `description` | the served description after hygiene (control, zero-width, bidi characters and markup stripped, ≤ 1,024 characters) |
| `parameter_count` | `len(inputSchema.properties)` |
| `read_only_hint` / `destructive_hint` | the server's annotations (built-in servers are trusted) |

---

## Phase 2 — Per-Run MCP Sessions and Tool Attachment

Every inference stream (and resume) request opens the run's MCP sessions with `open_mcp_sessions(bundle)` (`utils/mcp_sessions.py`). The bundle is the request's top-level `mcp_access` field — the servers this run may open, built by the bridge for every leg from the run owner's registry and secrets (see [mcp-servers.md](../flows/mcp-servers.md)); without one, only the built-in servers open. Each server gets **its own session** over its own httpx client carrying only its own headers, opened in parallel with its own deadline (`MCP_CONNECT_TIMEOUT_SECONDS`, connect + handshake + `tools/list`; `MCP_READ_TIMEOUT_SECONDS` for each response afterwards), over streamable HTTP or SSE as the bundle says. Every connection goes through the `mcp_gateway` egress proxy (`core/security/mcp_egress.py`: `proxy=MCP_GATEWAY_URL`, `trust_env=False`, no redirects, and a request hook that refuses anything but `https` on port 443 without userinfo, on every request). MCP off (`MCP_GATEWAY_URL` empty) yields no tools without touching the network — there is no direct route to fall back to. A server that fails, times out or serves a bad list costs only its own tools (`mcp_session_unavailable`).

**Which** tools attach is decided by the agent itself, not by the request. The old model — where the client computed an `enabledTools` list and the bridge forwarded it as `config["tools"]` — is retired. `BaseAgent.__init__` no longer seeds its tool filter from the request config; `config_tools` / `config_tool_names` default empty. Instead:

- A **deep agent declares its tools per agent** in its `agent.yaml` `tools:` list (native + MCP of a built-in or catalogue server). A `YamlDeepAgent` resolves that declared set from its spec at build time.
- A user **disables a declared MCP tool, or enables another tool of their servers, per (user, agent)** on the agent's page. The bridge stores those choices in `chat_db.user_agent_tool_prefs` and sends them on the run config as `tool_config`. The agent's **effective MCP set = (declared ∪ enabled) − disabled** (`BaseAgent._filter_live_tools`). See [tool-harness.md § Phase 4](tool-harness.md).

```mermaid
flowchart TD
    A["event_stream() starts"] --> T["take_mcp_access(req.mcp_access, req.config)<br/>(a copy in config.context is removed)"]
    T --> B["open_mcp_sessions(bundle)"]
    B -->|"MCP off"| N["no tools"]
    B -->|"per server, in parallel, via mcp_gateway"| C["initialize + tools/list<br/>(a failed server → its tools dropped)"]
    C --> HY["hygiene + tools_hash check<br/>naming: built-in/catalogue raw, remote prefix__tool"]
    HY --> E["McpRunTools: LangChain tools tagged in tool.metadata"]
    N --> F
    E --> F["agent.attach_tools(mcp_tools.tools)"]
    F --> G["Filter to the agent's resolved set:<br/>(agent.yaml declared ∪ enabled) − disabled"]
    G --> H["Missing tools logged at WARNING<br/>(MCP off: one INFO agent_tools_mcp_disabled)"]
    H --> I["agent.tools populated, agent.tools_names populated"]
    I --> J["agent.astream() starts"]
    J --> K["every session closes on exit"]
```

| Rule | Value / detail |
| --- | --- |
| Tool names | `^[A-Za-z0-9_-]{1,64}$`, else the tool is dropped (`mcp_tool_dropped`) |
| Descriptions | control, zero-width and bidi characters and HTML/XML-style markup stripped; cut to 1,024 characters |
| Input schemas | over 32 KB or nested deeper than 8 → the tool is dropped |
| Counts | more than 100 tools on one server drops that server (`mcp_server_too_many_tools`); past 300 tools in the run a server's tools are dropped (`mcp_run_too_many_tools`) |
| Rug pull | a bundle entry's `tools_hash` is the list the user approved; a live list with another hash (`tools_hash` over name, description, inputSchema as served — the same function as the bridge) drops that server's tools for the run (`mcp_tools_changed`) |
| Naming | built-in and catalogue tools keep their names; a user's remote server's tools are `<prefix>__<tool>`, cut to 64 characters with an 8-hex sha256 suffix. A name reserved by a prebuilt tool or `task`, or wanted by two servers, is prefixed (a built-in server's tool keeps its name against a catalogue one); a name still taken is dropped (`mcp_tool_name_collision`) |
| Metadata | `mcp_key` (`server_id/tool_name`), `mcp_server_id`, `mcp_server_kind`, `mcp_trusted`; `readOnlyHint` / `destructiveHint` only for a trusted server |
| Which tools are MCP | `BaseAgent.is_mcp_tool` — per run, from the metadata; it feeds `SourcesMiddleware`'s generic source reader |

`agent.attach_tools()` filters the run's MCP tools down to the agent's resolved tool set. Tools outside that set are silently dropped: a server may serve 50 tools but the agent sees only the ones its `agent.yaml` declares or its owner enabled, minus the ones its owner disabled. Because the client sends no tool list, an empty request config never widens or narrows what the agent can call.

The config structure the bridge sends carries no `tools` key (the MCP access bundle rides beside it as the top-level `mcp_access` field, never inside `config`, which is checkpointed):

```json
{
  "config": {
    "context": {
      "user_id": "...",
      "conversation_id": "..."
    },
    "run_config": {
      "configurable": { "thread_id": "..." }
    }
  }
}
```

**LangGraph agents (`hr_policies` / `orthodox` / `retail`) are unaffected.** Their RAG retrieval is a graph **node** that calls `rag_service` over HTTP (Phase 3), never a bound tool, so they have no attachable tool set and the empty request tool list changes nothing for them.

---

## Phase 3 — Vector Retrieval (Chroma + OpenAI Embeddings)

The RAG service exposes `POST /retrieve/{collection_name}`. The LangGraph agents' retrieval nodes call it over the internal hop (MCP servers are remote and cannot reach it). The collection name maps to a Chroma collection pre-populated with embedded documents.

```mermaid
flowchart TD
    A["POST /retrieve/{collection_name}"] --> B["require_internal_caller()"]
    B --> C["chromadb.HttpClient() + langchain_chroma.Chroma"]
    C --> D["OpenAIEmbeddings(model='text-embedding-3-large')"]
    D --> E["retriever.ainvoke(query, k=request.k)"]
    E --> F{Results?}
    F -->|None| G["404 Not Found"]
    F -->|Some| H["Return documents list"]
```

**Request shape:**

```json
{ "query": "search text", "k": 10 }
```

**Response shape:**

```json
{
  "query": "search text",
  "k": 10,
  "documents": [
    { "content": "matched chunk text", "metadata": { "source": "...", ... } }
  ]
}
```

Errors from the Chroma HTTP client are caught and returned as `503 SERVICE_UNAVAILABLE` — the upstream is treated as a dependency that may be temporarily unavailable.

---

## Phase 4 — Structured Data Queries (DuckDB)

On startup the RAG service scans the `data/` directory for Excel files (`.xlsx`, `.xls`, `.xlsm`). Each file is loaded into an in-memory DuckDB instance via pandas `read_excel`. The table name is derived by lowercasing the filename and replacing non-word characters with underscores (e.g., `"Sales Report Q1.xlsx"` → `"sales_report_q1"`).

Two endpoints serve structured data:

**`GET /excel/{table}/schema`** — returns column names and DuckDB type strings. Used by agents to discover the shape of available data before writing queries.

**`POST /excel/{table}/query/sql`** — executes an agent-supplied SQL query:

```mermaid
flowchart TD
    A["POST /excel/{table}/query/sql"] --> B["require_internal_caller()"]
    B --> C["_validate_read_only_sql(sql, table)"]
    C --> D{Validation}
    D -->|Multiple statements| E["400 — contains semicolons"]
    D -->|Not SELECT/WITH| E
    D -->|Forbidden token| E
    D -->|Table not referenced| E
    D -->|OK| F["db.execute(sql).fetch_df()"]
    F --> G{Execution}
    G -->|Exception| H["400 — sql_query_failed"]
    G -->|Success| I["Return {row_count, data:[...]}"]
```

**SQL validation rules** (enforced in `_validate_read_only_sql`):

| Check | Rejection reason |
| --- | --- |
| Contains a SQL comment (`--`, `/*`, `*/`) | Comment-based evasion of the forbidden-token denylist |
| Contains `;` after stripping trailing | Multiple statements |
| First token not `SELECT` or `WITH` | Non-read operation |
| Contains `INSERT`, `UPDATE`, `DELETE`, `DROP`, `CREATE`, `ALTER`, `TRUNCATE`, `COPY`, `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, `CALL`, or `EXECUTE` | Write/admin operation |
| `{table}` not referenced in query | Scope enforcement |

The DuckDB instance is entirely in-memory — it persists only for the process lifetime. If the `data/` directory is missing or contains no loadable files, the service fails at startup. `TABLES` (a global dict) tracks which table names are available; the lifespan handler logs each loaded workbook.

---

## Phase 5 — Tool Call Lifecycle Events

When an agent calls a tool, the `AGUIStreamNormalizer` translates LangGraph's raw chunk stream into a sequence of AG-UI events the UI and the dialogue bridge accumulate:

```mermaid
sequenceDiagram
    participant Graph as LangGraph
    participant Norm as AGUIStreamNormalizer
    participant Stream as SSE stream

    Graph->>Norm: updates chunk {ai_message: {tool_calls: [{id, name, args}]}}
    Norm->>Stream: ToolCallStartEvent {tool_call_id, tool_call_name}
    Norm->>Stream: ToolCallArgsEvent {tool_call_id, delta: {name, args}}
    Graph->>Norm: messages chunk {tool_message: {tool_call_id, content}}
    Norm->>Stream: ToolCallResultEvent {tool_call_id, content}
    Norm->>Stream: ToolCallEndEvent {tool_call_id}
```

The normalizer tracks tool call correlation across the two stream modes (`updates` for starts/args, `messages` for results) using three sets:

| Set | Contents |
| --- | --- |
| `_pending_tool_call_ids` | IDs for which start/args have been emitted; awaiting result |
| `_started_tool_call_ids` | IDs where start was emitted (deduplication guard) |
| `_finished_tool_call_ids` | IDs where result/end were emitted (deduplication guard) |
| `_ignored_tool_call_ids` | IDs for `write_todos` and `task` — no ToolMessage expected |

Deduplication is necessary because LangGraph may re-emit the same `AIMessage` across multiple chunks when subgraph checkpointing is involved.

---

## Phase 6 — Special Tool Handling

Three tool names receive special handling in the normalizer — they do not produce standard tool call events and their `ToolMessage` result is intentionally ignored.

### `write_todos` → Plan Snapshot

When the agent calls `write_todos`, the normalizer extracts the `todos` argument and emits a `PLAN_SNAPSHOT` custom event instead of tool call events. A JSON fingerprint of the todos list prevents re-emitting the same snapshot twice (common when subgraph checkpointing replays an AIMessage):

```mermaid
flowchart TD
    A["tool_name == 'write_todos'"] --> B["Extract todos from args"]
    B --> C["fingerprint = JSON hash of todos"]
    C --> D{Same as last_plan_fingerprint?}
    D -->|Yes| E["Skip — already emitted"]
    D -->|No| F["Emit PLAN_SNAPSHOT CustomEvent"]
    F --> G["Mark tool_call_id as ignored"]
    G --> H["Update last_plan_fingerprint"]
```

**`PlanItem` status values:** `"pending"`, `"in_progress"`, `"completed"`.

### `start_async_task` → Background Sub-Agent

Every sub-agent is a background task (plan 41): the orchestrator calls `start_async_task(subagent_type=..., description=...)`, which returns a task id at once. The normalizer opens no tool card for the call; when its result names the task it emits one `TASK_LAUNCHED {task_id, name, description}`, and the task's own events stream on its own thread into its drill-down, never inside this run (see [async-subagents](../flows/async-subagents.md) and [agui-protocol § Phase 4](agui-protocol.md)). A failed launch shows as an ordinary errored `start_async_task` tool call.

### `__interrupt__` → HITL

LangGraph's human-in-the-loop mechanism emits an `__interrupt__` key in the updates payload when the graph is paused waiting for human input. The normalizer treats this with highest priority — when `__interrupt__` is present, all other events from the same chunk are discarded:

```mermaid
flowchart TD
    A["updates chunk received"] --> B{__interrupt__ key present?}
    B -->|Yes| C["Emit HITL_INTERRUPT CustomEvent<br/>{thread_id, interrupt, metadata}"]
    C --> D["Return — no other events from this chunk"]
    B -->|No| E["Normal tool/message processing"]
```

The `thread_id` in `HITLInterruptEvent` is the graph's checkpointer thread. The client uses this to resume the graph via a subsequent call that passes the human decision back through the conversation.

---

## Phase 7 — Message History Preparation

Before the dialogue bridge posts to the agents service, it serializes the conversation's message history. This includes multimodal content — images are fetched from storage, base64-encoded, and embedded as data URLs so the agent receives a self-contained payload with no external references:

```mermaid
flowchart TD
    A["prepare_inference_history()"] --> B{messagePath provided?}
    B -->|Yes| C["Validate and order specific message IDs"]
    B -->|No| D["Use entire conversation message list"]
    C & D --> E["Strip trailing empty AI placeholder"]
    E --> F["serialise_message_with_images_for_agent() per message"]
    F --> G{Attachments?}
    G -->|Images| H["Fetch bytes → data:image/...;base64,..."]
    G -->|Other files| I["Add as text block listing filenames"]
    G -->|Text only| J["Return {role, content: string}"]
    H & I --> K["Return {role, content: [{type: text|image_url, ...}]}"]
```

This is the only point in the pipeline where blob storage is accessed for inference — the agents service never reads attachments directly.

---

## Sharp Edges and Behavioral Notes

- **MCP sessions live for exactly one inference request (one leg).** Every `event_stream()` opens one session per server of its bundle and closes them all on exit. There is no connection pool or shared session, and no session is ever shared between servers or users. If MCP is off, the run does **not** fail and makes no MCP connection; a server that is down costs the run at most `MCP_CONNECT_TIMEOUT_SECONDS` (default 10) for that server only (the others open in parallel), logs `mcp_session_unavailable`, and the run goes on without its tools. A session that drops mid-run is logged `mcp_session_lost`. Each run retries every server itself, so one that comes back is picked up by the next chat.
- **`mcp_gateway` down means no MCP tools, never a failed run** — every session fails to connect, each costing only its own tools.

- **Tool attachment is a filter, not a lookup — and the filter source is the agent, not the request.** `attach_tools()` receives the run's MCP tools (every server of its bundle) and keeps only those in the agent's resolved set (`(agent.yaml declared ∪ enabled) − disabled`). If a declared tool matches no live tool, the mismatch is logged at WARNING (`agent_tools_missing`) and the agent runs without it — it does not error. With MCP off, the filter returns nothing and logs one INFO `agent_tools_mcp_disabled` instead. The client no longer supplies a tool list, so `config_tools` / `config_tool_names` are empty.

- **The DuckDB instance is per-process and in-memory.** Restarting the RAG service reloads all Excel files from disk into a fresh DuckDB instance. Any query sent between the process restart and the first workbook load will 404. The `TABLES` global is only populated after `_lifespan()` completes.

- **`write_todos` and `start_async_task` tool results are never forwarded to the client.** Their `ToolMessage` responses from LangGraph are consumed silently (`_silent_tools`, `_async_calls`). The agent graph still receives the result internally; the client only sees the `PLAN_SNAPSHOT` or `TASK_LAUNCHED` custom event.

- **HITL stops all other events in that chunk.** If a graph emits both a tool call and an `__interrupt__` in the same update chunk (possible in edge cases), only the `HITLInterruptEvent` is emitted. The client must resume the session before the tool call that triggered the interrupt can complete.

- **Plan snapshot deduplication uses JSON fingerprinting.** Because LangGraph may replay the same `AIMessage` across checkpointing boundaries, the normalizer compares a JSON hash of the todos list against `_last_plan_fingerprint`. The same plan items from two different chunks produces one `PLAN_SNAPSHOT` event. A plan with a single item changed produces a new event.

- **SQL validation rejects comments outright; the DuckDB engine lock is the load-bearing control.** Comments (`--`, `/*`, `*/`) are rejected before any matching, closing the comment-splitting evasion (e.g. `read/**/_csv`) of the forbidden-token denylist. A sufficiently obfuscated query (e.g., hex-encoded string literals containing SQL keywords) could still in principle slip past the string-pattern denylist — but the DuckDB instance is configured `enable_external_access=false` + `disabled_filesystems` + `lock_configuration`, so even a bypassed query cannot reach the filesystem or escape the in-memory read-only Excel copies. No persistent writes are possible.

- **OpenAI embeddings are called by the RAG service, not the agents service.** If `OPENAI_API_KEY` is missing from the RAG service's environment, the Chroma retriever will fail on the first call. The RAG service does not validate the key at startup.

- **The bridge parses agent SSE into detached run state.** `InferenceRunManager` consumes upstream AG-UI frames, updates an in-memory accumulator, and appends each parsed event to the per-run Redis stream (`inference:run:{message_id}:events`). Browser observers connect over Server-Sent Events and replay from that stream. Encoding or framing errors now fail the run instead of being forwarded as opaque bytes.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| RAG service entry & endpoints | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | `retrieve`, `schema`, `sql_query` route handlers |
| Vector retrieval | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | `POST /retrieve/{collection_name}` handler |
| Chroma configuration | [magenticx/rag_service/core/clients/chroma.py](../../magenticx/rag_service/core/clients/chroma.py) | `chroma_settings` |
| OpenAI embeddings client | [magenticx/rag_service/core/clients/openai.py](../../magenticx/rag_service/core/clients/openai.py) | `embeddings_model` |
| DuckDB ingestion | [magenticx/rag_service/core/database/duck_db.py](../../magenticx/rag_service/core/database/duck_db.py) | `db`, `TABLES`, Excel loading loop |
| SQL validation | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | `_validate_read_only_sql()` |
| RAG service settings | [magenticx/rag_service/core/settings.py](../../magenticx/rag_service/core/settings.py) | `RagSettings`, `ApiKeysSettings`, `ProxySettings` |
| RAG error handling | [magenticx/rag_service/core/error_handling.py](../../magenticx/rag_service/core/error_handling.py) | `RagOperationErrorHandler`, `register_exception_handlers` |
| Built-in MCP catalogue cache & tool keys | [magenticx/agents/utils/mcp_tools.py](../../magenticx/agents/utils/mcp_tools.py) | `_MCP_TOOL_MANIFEST_CACHE`, `list_mcp_tools()`, `get_tool_cache_key()`, `known_mcp_tool_keys()` |
| MCP sessions per run | [magenticx/agents/utils/mcp_sessions.py](../../magenticx/agents/utils/mcp_sessions.py) | `open_mcp_sessions()`, `resolve_servers()`, `build_run_tools()` |
| MCP egress client (proxy, 443, no redirects) | [magenticx/agents/core/security/mcp_egress.py](../../magenticx/agents/core/security/mcp_egress.py) | `mcp_http_client()`, `check_mcp_url()` |
| MCP tool hygiene + `tools_hash` | [magenticx/agents/utils/mcp_hygiene.py](../../magenticx/agents/utils/mcp_hygiene.py) | `sanitized()`, `drop_reason()`, `prefixed_name()`, `tools_hash()` |
| Built-in servers + Tavily name mapping | [magenticx/agents/utils/mcp_builtins.py](../../magenticx/agents/utils/mcp_builtins.py) | `TAVILY`, `BUILTIN_SERVERS`, `BUILTIN_TOOL_SERVER` |
| The run's MCP access bundle | [magenticx/agents/utils/mcp_access.py](../../magenticx/agents/utils/mcp_access.py) · [schema/mcp_access.py](../../magenticx/agents/schema/mcp_access.py) | `take_mcp_access()`, `fetch_background_mcp_access()`, `McpAccessBundle` |
| Agent base (tool filtering) | [magenticx/agents/harness/abstractions/base_agent.py](../../magenticx/agents/harness/abstractions/base_agent.py) | `attach_tools()`; `config_tools`/`config_tool_names` now default empty (no longer seeded from the request config) |
| Per-(user, agent) tool choices | [magenticx/dialogue_bridge/engine/agents/tool_prefs.py](../../magenticx/dialogue_bridge/engine/agents/tool_prefs.py) | `read_config` (the run's `tool_config`), `set_enabled`, `set_approval` |
| LangGraph agent build & stream | [magenticx/agents/harness/abstractions/langgraph_agent.py](../../magenticx/agents/harness/abstractions/langgraph_agent.py) | `build()`, `astream()` |
| Deep agent build lifecycle | [magenticx/agents/harness/abstractions/deep_agent.py](../../magenticx/agents/harness/abstractions/deep_agent.py) | `build()`, `register_agent()`, asset discovery |
| Tool call lifecycle events | [magenticx/agents/harness/agui/emitter.py](../../magenticx/agents/harness/agui/emitter.py) | `tool_call_start()`, `tool_call_args()`, `tool_call_result()`, `tool_call_end()` |
| Stream normalization & routing | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `handle_chunk()`, `_on_updates()`, `_on_message()` |
| Special tool handling | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `write_todos` branch, `task` branch, `__interrupt__` priority check |
| HITL, plan, sub-agent event models | [magenticx/agents/harness/agui/events.py](../../magenticx/agents/harness/agui/events.py) | `HITLInterruptEvent`, `PlanSnapshot`, `TaskSubAgentEvent`, `SubAgentEvent` |
| Agent stream endpoint | [magenticx/agents/main.py](../../magenticx/agents/main.py) | `POST /agents/{agent_slug}/stream` |
| Agent catalog endpoints | [magenticx/agents/main.py](../../magenticx/agents/main.py) | `GET /agents`, `GET /tools` |
| Inference runs (bridge) | [magenticx/dialogue_bridge/router/inference/runs.py](../../magenticx/dialogue_bridge/router/inference/runs.py) | `startInferenceFlow()`, `stream_inference_run_events()`, `cancelInferenceRun()` |
| Message history serialization | [magenticx/dialogue_bridge/engine/inference/history.py](../../magenticx/dialogue_bridge/engine/inference/history.py) | `prepare_inference_history()`, `serialise_message_with_images_for_agent()` |
| Internal caller auth | [magenticx/agents/core/security/internal_trust.py](../../magenticx/agents/core/security/internal_trust.py) | `require_internal_caller()` |
