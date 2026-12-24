# Retrieval and Tools

The platform exposes two kinds of external capability to agents: **retrieval** (semantic search over a vector store and SQL queries over uploaded spreadsheets) and **tools** (arbitrary actions provided by MCP servers). Both are accessed through the same request path — the agent is loaded, MCP tools are attached, and the agent decides at runtime which tools to call. MCP is part of the core stack, but never required: each run opens one MCP session per server it may use — the remote servers the user added to their own registry (plan 46): [connectors](../flows/connectors.md) they signed in to, other catalogue picks and custom servers; there are no built-in servers — every one through the `mcp_gateway` egress proxy; with `MCP_GATEWAY_URL` empty no MCP connection is made at all, and a server that can't be reached costs only its own tools. The per-user side (registry, OAuth, the run's MCP access bundle) is in [mcp-servers.md](../flows/mcp-servers.md). The RAG service is a separate FastAPI process behind an internal endpoint; it never talks to the dialogue bridge directly. **Nothing calls it today;** the RAG is rebuilt in a future plan. Its embeddings run on the caller's own OpenAI key (Phase 3).

---

## Services Involved

```mermaid
flowchart LR
    Bridge["dialogue_bridge<br/>(:8002)"]
    Agents["agents<br/>(:8003)"]
    GW["mcp_gateway<br/>egress proxy (:4750)"]
    MCP["remote MCP servers<br/>the user's: catalogue vendor or custom"]
    RAG["rag_service<br/>(:8001)"]
    Chroma["ChromaDB<br/>(:8000)"]
    Duck["DuckDB<br/>(in-memory)"]

    Bridge -->|"POST /agents/{slug}/stream<br/>{messages, config, mcp_access}"| Agents
    Agents -.->|"one MCP session per server<br/>(HTTP CONNECT, TLS end to end)"| GW
    GW -.->|"public internet, port 443"| MCP
    Agents -.->|"no caller today<br/>POST /retrieve/{collection}<br/>POST /excel/{table}/query/sql"| RAG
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
    Agents-->>Bridge: ToolCallEndEvent (SSE)

    alt an MCP tool
        Agents->>MCP: tools/call {name, args} on that server's session
        MCP-->>Agents: tool result
    else a retrieval node (no agent has one today)
        Agents->>RAG: POST /retrieve/{collection} or /excel/{table}/query/sql
        RAG->>Chroma: vector similarity search (or DuckDB query)
        Chroma-->>RAG: matching documents
        RAG-->>Agents: {documents:[...]} or {data:[...]}
    end

    Agents-->>Bridge: ToolCallResultEvent (SSE)
    Bridge-->>Browser: SSE frames (XADD → XREAD → event: event)
```

---

## Phase 1 — Tool Discovery and Tool Keys

There are no built-in or pre-installed MCP servers, and the agents service keeps no MCP catalogue. Every MCP server is a remote server (a URL) a user added to their own registry in the bridge — a catalogue vendor pick (GitHub, Notion, …) or a custom server — so its tools exist only inside a run whose access bundle names it. A process-wide list would show one user's tool names to another. Listing a user's MCP tools before a run is the bridge's job, from each server's stored snapshot (see [tool-harness.md](tool-harness.md) and [mcp-servers.md](../flows/mcp-servers.md)).

What the agents service shows or checks before a run, without opening any session:

| Where | MCP tools |
| --- | --- |
| An agent's Tools tab (`GET /agents/{user_id}/{agent_slug}/tools`, `utils/agent_tools.py`) | only the MCP tools the agent **declares**: key and name, empty description, category `destructive` (no hints before a run). MCP off → listed `available=false` |
| Agent-spec validation (`harness/abstractions/user_agents.py`) | not checked against any catalogue — resolved when the agent runs. A user's own server (`r-…`) named in a definition is an error; declared MCP tools with MCP off are a warning |
| Workflow validation and catalogue (`harness/workflows/`) | `validate_spec(raw)` does not check an MCP tool step; it is resolved when it runs. `GET /workflows/tools` lists native tools only (`mcpAvailable` is always false) |

**Tool keys.** Every MCP tool is known by `server_id/tool_name` (`build_tool_cache_key`) — the key tool prefs, `tool_config`, agent `tools:` and approval gates use, e.g. `github/search_issues`. A run's tools carry their key in `tool.metadata["mcp_key"]`, stamped by `utils/mcp_sessions.py` when the sessions open; `get_tool_cache_key(tool)` reads it, else the tool's own name (a prebuilt tool's key is its name). The session calls the server by the name it serves.

---

## Phase 2 — Per-Run MCP Sessions and Tool Attachment

Every inference stream (and resume) request opens the run's MCP sessions with `open_mcp_sessions(bundle)` (`utils/mcp_sessions.py`). The bundle is the request's top-level `mcp_access` field — the servers this run may open, built by the bridge for every leg from the run owner's registry and secrets (see [mcp-servers.md](../flows/mcp-servers.md)). The bundle is the only source of servers: without one, no server opens. Each server gets **its own session** over its own httpx client carrying only its own headers, opened in parallel with its own deadline (`MCP_CONNECT_TIMEOUT_SECONDS`, connect + handshake + `tools/list`; `MCP_READ_TIMEOUT_SECONDS` for each response afterwards), over streamable HTTP or SSE as the bundle says. Every connection goes through the `mcp_gateway` egress proxy (`core/security/mcp_egress.py`: `proxy=MCP_GATEWAY_URL`, `trust_env=False`, no redirects, and a request hook that refuses anything but `https` on port 443 without userinfo, on every request). MCP off (`MCP_GATEWAY_URL` empty) yields no tools without touching the network — there is no direct route to fall back to. A server that fails, times out or serves a bad list costs only its own tools (`mcp_session_unavailable`).

**Which** tools attach is decided on the server, never by a list the client sends:

- A **deep agent declares its tools per agent** in its `agent.yaml` `tools:` list (native + MCP of a catalogue server). A `YamlDeepAgent` resolves that declared set from its spec at build time.
- A user **disables a declared MCP tool, or enables another tool of their servers, per (user, agent)** on the agent's page. The bridge stores those choices in `chat_db.user_agent_tool_prefs` and sends them on the run config as `tool_config`. A **connector**'s tools are enabled for every agent without a choice: the bridge adds them to the same `enabled` set for each run ([connectors.md § Phase 2](../flows/connectors.md)). The agent's **effective MCP set = (declared ∪ enabled) − disabled** (`BaseAgent._filter_live_tools`). See [tool-harness.md § Phase 4](tool-harness.md).

```mermaid
flowchart TD
    A["event_stream() starts"] --> T["take_mcp_access(req.mcp_access, req.config)<br/>(a copy in config.context is removed)"]
    T --> B["open_mcp_sessions(bundle)"]
    B -->|"MCP off"| N["no tools"]
    B -->|"per server, in parallel, via mcp_gateway"| C["initialize + tools/list<br/>(a failed server → its tools dropped)"]
    C --> HY["hygiene + tools_hash check<br/>naming: catalogue raw, remote prefix__tool"]
    HY --> E["McpRunTools: LangChain tools tagged in tool.metadata"]
    N --> F
    E --> F["agent.attach_tools(mcp_tools.tools)"]
    F --> G["Filter to the agent's resolved set:<br/>(agent.yaml declared ∪ enabled) − disabled"]
    G --> H["Missing tools logged at WARNING<br/>(MCP off: one INFO agent_tools_mcp_disabled)"]
    H --> I["agent.tools populated, agent.tools_names populated"]
    I --> J["agent.astream() starts"]
    J --> K["sessions go back to the owner's warm pool"]
```

| Rule | Value / detail |
| --- | --- |
| Tool names | `^[A-Za-z0-9_-]{1,64}$`, else the tool is dropped (`mcp_tool_dropped`) |
| Descriptions | control, zero-width and bidi characters and HTML/XML-style markup stripped; cut to 1,024 characters |
| Input schemas | over 32 KB or nested deeper than 8 → the tool is dropped |
| Counts | more than 100 tools on one server drops that server (`mcp_server_too_many_tools`); past 300 tools in the run a server's tools are dropped (`mcp_run_too_many_tools`) |
| Rug pull | a bundle entry's `tools_hash` is the list the user approved; a live list with another hash (`tools_hash` over name, description, inputSchema as served — the same function as the bridge) drops that server's tools for the run (`mcp_tools_changed`) |
| Naming | catalogue tools keep their served names; a user's remote server's tools are `<prefix>__<tool>`, cut to 64 characters with an 8-hex sha256 suffix. A catalogue name reserved by a prebuilt tool or `task`, or wanted by two catalogue servers, is prefixed (both rivals are); a name still taken is dropped (`mcp_tool_name_collision`) |
| Metadata | `mcp_key` (`server_id/tool_name`), `mcp_server_id`, `mcp_server_kind`, `mcp_web_search`; the server's `readOnlyHint` / `destructiveHint` (category, display only — every MCP tool asks in "Ask before changes", except the reads of a connector we reviewed) |
| Results | a result's text resources (how a server returns a file: GitHub's `get_file_contents`) join the text the model reads, each under its URI; images become image content blocks the model sees (multimodal results: at most `TOOL_RESULT_INLINE_IMAGES` shown, the rest saved for `view_image`, see [agui-protocol.md § Image results](agui-protocol.md)), and the artifact keeps their card thumbnails and any other block as plain JSON (`_readable_result`). The SDK's own objects there broke the checkpoint: a resource `uri` is a pydantic `AnyUrl`, which msgpack refuses, so the run failed at its next approval |
| Which tools cite | Only web search tools: Deep Research's provider search (`harness/tools/native_web_search`, when the run has no web search server) and those of a server flagged `web_search` (a catalogue or custom server when the bridge sets `web_search` on its bundle entry). `BaseAgent.is_web_search_tool` answers per run, from the metadata, and feeds `SourcesMiddleware` and the citations prompt. No other tool's result is read for sources |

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

**LangGraph agents are unaffected.** A LangGraph agent's retrieval would be a graph **node** that calls `rag_service` over HTTP (Phase 3), never a bound tool, so it has no attachable tool set. None ships today.

---

## Phase 3 — Vector Retrieval (Chroma + OpenAI Embeddings)

The RAG service exposes `POST /retrieve/{collection_name}` on the internal hop (MCP servers are remote and cannot reach it); no caller uses it today. The collection name maps to a Chroma collection pre-populated with embedded documents. There is no `OPENAI_API_KEY` setting and no import-time client: each request builds `OpenAIEmbeddings(model='text-embedding-3-large')` from the caller's `openai` key in `X-Provider-Credentials` (plan 47), and without it the route answers `428 provider_key_missing`. rag_service boots with no key; `/excel/*` needs none.

```mermaid
flowchart TD
    A["POST /retrieve/{collection_name}"] --> B["require_internal_caller()"]
    B --> K{"openai key in<br/>X-Provider-Credentials?"}
    K -->|No| L["428 provider_key_missing"]
    K -->|Yes| D["OpenAIEmbeddings(model='text-embedding-3-large', the caller's key), per request"]
    D --> C["chromadb.HttpClient() + langchain_chroma.Chroma"]
    C --> E
    E["retriever.ainvoke(query, k=request.k)"]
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
    B --> C["_validate_read_only_sql(sql)<br/>_validate_sql_references_table(sql, table)"]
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
| Contains `read_csv(_auto)`, `read_parquet`, `parquet_scan`, `read_text`, `read_blob`, `read_json(_auto)`, `glob`, `httpfs`, `install` or `load` | File, network or extension access |
| `{table}` not referenced in query (`_validate_sql_references_table`) | Scope enforcement |

The DuckDB instance is entirely in-memory — it persists only for the process lifetime. If the `data/` directory is missing or contains no loadable files, the service fails at startup. `TABLES` (a global set) is the allowlist of table names; each loaded workbook is logged (`workbook_loaded`).

---

## Phase 5 — Tool Call Lifecycle Events

When an agent calls a tool, the `AGUIStreamNormalizer` translates LangGraph's raw chunk stream into a sequence of AG-UI events the UI and the dialogue bridge accumulate:

```mermaid
sequenceDiagram
    participant Graph as LangGraph
    participant Norm as AGUIStreamNormalizer
    participant Stream as SSE stream

    Graph->>Norm: messages chunks: the call as the model writes it
    Norm->>Stream: ToolCallStartEvent {tool_call_id, tool_call_name}
    Norm->>Stream: ToolCallArgsEvent deltas
    Graph->>Norm: updates chunk {ai_message: {tool_calls: [{id, name, args}]}}
    Norm->>Stream: ToolCallEndEvent {tool_call_id} (arguments complete)
    Graph->>Norm: messages chunk {tool_message: {tool_call_id, content}}
    Norm->>Stream: ToolCallResultEvent {tool_call_id, content}
```

A call whose arguments were not streamed gets its start and whole arguments at the `updates` chunk. The normalizer correlates the two stream modes with these sets:

| Set | Contents |
| --- | --- |
| `_open_tools` | Calls whose start was emitted; awaiting the result |
| `_started_tools` / `_ended_tools` / `_finished_tools` | Calls whose start / end / result was emitted (deduplication guards) |
| `_silent_tools` | Calls whose `ToolMessage` is never a tool card (they have an event of their own) |

Deduplication is necessary because LangGraph may re-emit the same `AIMessage` across multiple chunks when subgraph checkpointing is involved.

---

## Phase 6 — Special Tool Handling

Some tools have an event of their own instead of a tool card: `write_todos`, `present_artifact`, `render_chart`, `ask_user` and the two async-task tools ([agui-protocol.md](agui-protocol.md)). The two that shape a run most, and the interrupt:

### `write_todos` → Plan Snapshot

When the agent calls `write_todos`, the normalizer extracts the `todos` argument and emits a `PLAN_SNAPSHOT` custom event instead of tool call events. A JSON fingerprint of the todos list prevents re-emitting the same snapshot twice (common when subgraph checkpointing replays an AIMessage):

```mermaid
flowchart TD
    A["tool_name == 'write_todos'"] --> B["Extract todos from args"]
    B --> C["fingerprint = JSON hash of todos"]
    C --> D{Same as _last_plan?}
    D -->|Yes| E["Skip — already emitted"]
    D -->|No| F["Emit PLAN_SNAPSHOT CustomEvent"]
    F --> G["Mark the call silent"]
    G --> H["Remember the plan"]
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

The agents service never reads the blob tables: when an agent opens an upload under `/conversation/input/`, it asks the bridge's internal route for the bytes.

---

## Sharp Edges and Behavioral Notes

- **MCP sessions are kept warm per user.** Every `event_stream()` borrows one session per server of its bundle from the run owner's pool (`open_mcp_sessions(bundle, owner=user_id)`) and gives them back on exit; they close after `MCP_SESSION_IDLE_SECONDS` (10 minutes) unused. No session is ever shared between servers or users (the pool key is the owner plus the server's exact configuration, credential included). See `docs/flows/mcp-servers.md`. If MCP is off, the run does **not** fail and makes no MCP connection; a server that is down costs the run at most `MCP_CONNECT_TIMEOUT_SECONDS` (default 10) for that server only (the others open in parallel), logs `mcp_session_unavailable`, and the run goes on without its tools. A session that drops mid-run is logged `mcp_session_lost`. Each run retries every server itself, so one that comes back is picked up by the next chat.
- **`mcp_gateway` down means no MCP tools, never a failed run** — every session fails to connect, each costing only its own tools.

- **Tool attachment is a filter, not a lookup — and the filter source is the agent, not the request.** `attach_tools()` receives the run's MCP tools (every server of its bundle) and keeps only those in the agent's resolved set (`(agent.yaml declared ∪ enabled) − disabled`). If a declared tool matches no live tool, the mismatch is logged at WARNING (`agent_tools_missing`) and the agent runs without it — it does not error. With MCP off, the filter returns nothing and logs one INFO `agent_tools_mcp_disabled` instead.

- **The DuckDB instance is per-process and in-memory.** Restarting the RAG service reloads all Excel files from disk into a fresh DuckDB instance. The workbooks load at import, before the port is bound, so no request can arrive before `TABLES` is complete.

- **`write_todos` and `start_async_task` tool results are never forwarded to the client.** Their `ToolMessage` responses from LangGraph are consumed silently (`_silent_tools`, `_async_calls`). The agent graph still receives the result internally; the client only sees the `PLAN_SNAPSHOT` or `TASK_LAUNCHED` custom event.

- **HITL stops all other events in that chunk.** If a graph emits both a tool call and an `__interrupt__` in the same update chunk (possible in edge cases), only the `HITLInterruptEvent` is emitted. The client must resume the session before the tool call that triggered the interrupt can complete.

- **Plan snapshot deduplication uses JSON fingerprinting.** Because LangGraph may replay the same `AIMessage` across checkpointing boundaries, the normalizer compares a JSON hash of the todos list against `_last_plan`. The same plan items from two different chunks produces one `PLAN_SNAPSHOT` event. A plan with a single item changed produces a new event.

- **SQL validation rejects comments outright; the DuckDB engine lock is the load-bearing control.** Comments (`--`, `/*`, `*/`) are rejected before any matching, closing the comment-splitting evasion (e.g. `read/**/_csv`) of the forbidden-token denylist. A sufficiently obfuscated query (e.g., hex-encoded string literals containing SQL keywords) could still in principle slip past the string-pattern denylist — but the DuckDB instance is configured `enable_external_access=false` + `disabled_filesystems` + `lock_configuration`, so even a bypassed query cannot reach the filesystem or escape the in-memory read-only Excel copies. No persistent writes are possible.

- **`/retrieve` embeds on the caller's OpenAI key, per request.** The RAG service holds no model key; a caller must send its `openai` key in `X-Provider-Credentials` (`428 provider_key_missing` otherwise). The collections were embedded with `text-embedding-3-large`, so the query must use the same model.

- **The bridge parses agent SSE into detached run state.** `InferenceRunManager` consumes upstream AG-UI frames, updates an in-memory accumulator, and appends each parsed event to the per-run Redis stream (`inference:run:{message_id}:events`). Browser observers connect over Server-Sent Events and replay from that stream. Encoding or framing errors now fail the run instead of being forwarded as opaque bytes.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| RAG service entry & endpoints | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | `retrieve`, `get_schema`, `query_sql` route handlers |
| Vector retrieval | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | `POST /retrieve/{collection_name}` handler |
| Chroma configuration | [magenticx/rag_service/core/clients/chroma.py](../../magenticx/rag_service/core/clients/chroma.py) | `chroma_settings` |
| OpenAI embeddings client | [magenticx/rag_service/core/clients/openai.py](../../magenticx/rag_service/core/clients/openai.py) | per-request `OpenAIEmbeddings` from the caller's `X-Provider-Credentials` |
| DuckDB ingestion | [magenticx/rag_service/core/database/duck_db.py](../../magenticx/rag_service/core/database/duck_db.py) | `db`, `TABLES`, Excel loading loop |
| SQL validation | [magenticx/rag_service/main.py](../../magenticx/rag_service/main.py) | `_validate_read_only_sql()`, `_validate_sql_references_table()` |
| RAG service settings | [magenticx/rag_service/core/settings.py](../../magenticx/rag_service/core/settings.py) | `RagSettings` (Chroma host/port), `ProxySettings` |
| RAG error handling | [magenticx/rag_service/core/error_handling.py](../../magenticx/rag_service/core/error_handling.py) | `RagOperationErrorHandler`, `RagServiceExceptionHandler` (registered in `core/logging/exception_handlers.py`) |
| MCP tool keys | [magenticx/agents/utils/mcp_tools.py](../../magenticx/agents/utils/mcp_tools.py) | `build_tool_cache_key()`, `get_tool_cache_key()` |
| MCP sessions per run | [magenticx/agents/utils/mcp_sessions.py](../../magenticx/agents/utils/mcp_sessions.py) | `open_mcp_sessions()`, `resolve_servers()`, `build_run_tools()` |
| MCP egress client (proxy, 443, no redirects) | [magenticx/agents/core/security/mcp_egress.py](../../magenticx/agents/core/security/mcp_egress.py) | `mcp_http_client()`, `check_mcp_url()` |
| MCP tool hygiene + `tools_hash` | [magenticx/agents/utils/mcp_hygiene.py](../../magenticx/agents/utils/mcp_hygiene.py) | `sanitized()`, `drop_reason()`, `prefixed_name()`, `tools_hash()` |
| The run's MCP access bundle | [magenticx/agents/utils/mcp_access.py](../../magenticx/agents/utils/mcp_access.py) · [schema/mcp_access.py](../../magenticx/agents/schema/mcp_access.py) | `take_mcp_access()`, `fetch_background_mcp_access()`, `McpAccessBundle` |
| Agent base (tool filtering) | [magenticx/agents/harness/abstractions/base_agent.py](../../magenticx/agents/harness/abstractions/base_agent.py) | `attach_tools()`, the resolved MCP set |
| Per-(user, agent) tool choices | [magenticx/dialogue_bridge/engine/agents/tool_prefs.py](../../magenticx/dialogue_bridge/engine/agents/tool_prefs.py) | `read_config` (the run's `tool_config`), `set_enabled`, `set_approval` |
| LangGraph agent build & stream | [magenticx/agents/harness/abstractions/langgraph_agent.py](../../magenticx/agents/harness/abstractions/langgraph_agent.py) | `build()`, `astream()` |
| Deep agent build lifecycle | [magenticx/agents/harness/abstractions/deep_agent/agent.py](../../magenticx/agents/harness/abstractions/deep_agent/agent.py), [deep_agent/mounts.py](../../magenticx/agents/harness/abstractions/deep_agent/mounts.py) | `ensure_built()`, `register_agent()`; asset discovery |
| Tool call lifecycle events | [magenticx/agents/harness/agui/emitter.py](../../magenticx/agents/harness/agui/emitter.py) | `tool_call_start()`, `tool_call_args()`, `tool_call_result()`, `tool_call_end()` |
| Stream normalization & routing | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `handle_chunk()`, `_on_updates()`, `_on_message()` |
| Special tool handling | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `_special_tools`, `__interrupt__` priority check in `_on_updates()` |
| HITL, plan, sub-agent event models | [magenticx/agents/harness/agui/events.py](../../magenticx/agents/harness/agui/events.py) | `HITLInterruptEvent`, `PlanSnapshot`, `TaskLaunchedEvent` |
| Agent stream endpoint | [magenticx/agents/router/inference.py](../../magenticx/agents/router/inference.py) | `POST /agents/{agent_slug}/stream` |
| Agent catalog endpoints | [magenticx/agents/router/catalog.py](../../magenticx/agents/router/catalog.py) | `GET /agents`, `GET /catalog/models`, `POST /catalog/models/refresh`, `GET /builtin-tools` |
| Inference runs (bridge) | [magenticx/dialogue_bridge/router/inference/runs.py](../../magenticx/dialogue_bridge/router/inference/runs.py) | `startInferenceFlow()`, `stream_inference_run_events()`, `cancelInferenceRun()` |
| Message history serialization | [magenticx/dialogue_bridge/engine/inference/history.py](../../magenticx/dialogue_bridge/engine/inference/history.py) | `prepare_inference_history()`, `serialise_message_with_images_for_agent()` |
| Internal caller auth | [magenticx/agents/core/security/internal_trust.py](../../magenticx/agents/core/security/internal_trust.py) | `require_internal_caller()` |
