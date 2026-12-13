# Catalog

The catalog is the discovery layer that tells the frontend which agents and tools are available at any given moment. `dialogue_bridge` exposes, under `/v1/catalog`, the agents (backed by an in-memory cache synced from the agents service), the builder's models and built-in tools, and personalized conversation starter suggestions generated via an LLM call. There is no MCP tool catalog: the agents service keeps none (there are no built-in MCP servers; every server is one a user added to their own registry in the bridge), so the former `GET /v1/catalog/tools` was removed. On page load the frontend fetches the agents, merges them with any previously cached snapshot from IndexedDB, and uses the result to populate the agent selector. The Plugins page's MCP servers have their own source since plan 46 — the bridge's catalogue table and the user's registry ([Phase 2 § MCP servers for the Plugins page](#mcp-servers-for-the-plugins-page-plan-39-b-plan-46), [mcp-servers.md](mcp-servers.md)). The catalog is purely informational for tools: an inference request carries only the selected agent UUID — it does **not** carry a tool list. Tool enablement is owned by the agents service (declared per agent in `agent.yaml`, disabled per (user, agent) in Settings → Agents), not computed from the catalog and sent per request. See [user-preferences.md § Tool control moved to the Agents tab](user-preferences.md#tool-control-moved-to-the-agents-tab).

---

## Services Involved

```mermaid
flowchart LR
    Browser["Browser"] -->|"GET /catalog/agents"| nginx["nginx :8050"]
    nginx --> bridge["dialogue_bridge :8002"]
    bridge -->|"GET /agents (cached)"| agents["agents service :8003"]
    bridge --- pg[("chat_postgres<br/>agents, mcp_catalogue_entries,<br/>user_mcp_servers")]
```

---

## Full Sequence — Startup Catalog Load

```mermaid
sequenceDiagram
    participant B as Browser
    participant IDB as IndexedDB (mx_ui_state)
    participant D as dialogue_bridge
    participant A as agents :8003

    B->>IDB: loadUISnapshot(userId)
    IDB-->>B: { agents[], ... } (may be stale)
    B->>B: hydrate UI from snapshot (fast path)

    B->>D: GET /v1/catalog/agents
        D->>D: get_cached_agents()
        alt cache empty
            D->>A: GET /agents
            A-->>D: AgentManifest[]
            D->>pg: UPSERT agents, deactivate removed
            D->>D: prime_agent_cache(refreshed)
        end
        D-->>B: AgentPublic[]
        B->>B: setAgents(fresh) — overrides snapshot

    B->>IDB: saveUISnapshot(userId, freshState)
```

---

## Phase 1 — Agent Catalog

### Backend: in-memory cache + sync

The agents endpoint uses an in-memory dictionary (`_AGENT_CACHE`) keyed by agent UUID. On every `GET /v1/catalog/agents` call the handler calls `get_cached_agents()`. If the cache is populated, it returns immediately. If the cache is empty (first call after restart, or after a sync error), it triggers `sync_agents_with_service(db)`:

```mermaid
flowchart TD
    A[GET /v1/catalog/agents] --> B{cache populated?}
    B -->|yes| C[return cached agents]
    B -->|no| D[GET /agents from agents service]
    D --> E[UPSERT AgentTable rows]
    E --> F[deactivate agents not in manifest]
    F --> G[prime_agent_cache]
    G --> C
```

**Sync logic:**

- Each agent in the manifest is upserted into `AgentTable` (`is_active = true`)
- Any agent in the DB that is *not* in the manifest is set `is_active = false`
- The in-memory cache is repopulated with only `is_active = true` agents
- If the agents service is unreachable, the endpoint returns 503

**Cache properties:**

- No TTL — the cache persists until the process restarts or a sync is triggered
- Only active agents are stored; inactive agents are absent from the cache
- The cache is also used by the inference system to resolve `agent_id → agent.slug` for constructing the stream URL

**Response shape:**

```json
[
  {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "name": "Research Agent",
    "description": "Researches and analyzes documents",
    "icon": "Search",
    "version": "1.0.0",
    "type": "langgraph agent",
    "isActive": true,
    "kind": "platform",
    "model": null,
    "toolCount": null,
    "skillCount": null,
    "subagentCount": null
  }
]
```

All returned agents have `isActive: true`. The endpoint never returns inactive agents.

The list is the cached platform agents plus the caller's own agents (read per request, never cached). `kind` is `"platform"` or `"custom"`, derived from `owner_user_id`, so the UI no longer has to cross-check `/v1/agents/{userId}/custom` to tell which agents are the user's. `model` and the counts are only filled in by `GET /v1/agents/{userId}/custom?include=summary` (the agent gallery), from one agents-service list call; they are `null` here.

### Frontend: icon mapping and state

`getAgents()` in `api.ts` maps each response item to the frontend `Agent` type. The critical transformation is `icon`: the backend sends a Lucide icon name string — kebab-case (`"brain-circuit"`) for agents saved from the full-set icon picker, PascalCase (`"BrainCircuit"`) for platform agents and older ones; the frontend calls `mapIcon()` to resolve it to the actual React component. The most used icons are drawn at once; any other is fetched as its own chunk on first draw (`shared/lib/lucideIcons.ts`, over lucide-react's `dynamicIconImports`), so the full set never joins the first download. This is why the frontend `Agent` type holds a `LucideIcon` component reference rather than a string.

```typescript
type Agent = {
  id: string;
  name: string;
  description: string;
  icon: LucideIcon;       // React component — NOT the string from the API
  iconName?: string;      // Original string preserved for serialization
  version?: string;
  isActive: boolean;
};
```

`iconName` is preserved separately because `LucideIcon` components cannot be serialized to IndexedDB. The snapshot stores `iconName` and re-runs `mapIcon()` on hydration.

---

## Phase 2 — Tool Catalog

### Backend: no MCP catalogue in the agents service

The agents service has no MCP tool or server catalogue — no `GET /tools`, no `GET /mcp/servers`, no manifest cache. There are no built-in or pre-installed MCP servers: every MCP server is a remote server (a URL) a user added to their own registry in the bridge — a catalogue vendor pick or a custom server — and a process-wide list would show one user's tool names to another (plan 46). The bridge therefore no longer gets MCP tools or servers from the agents service; it owns each user's registry and lists their servers and tools itself ([§ MCP servers for the Plugins page](#mcp-servers-for-the-plugins-page-plan-39-b-plan-46), [mcp-servers.md](mcp-servers.md)). The agents service sees a server's tools only inside a run whose MCP access bundle names it, so no catalog can hand a run a tool a server no longer serves.

What the agents service still answers before a run, without opening any MCP session:

| Route | MCP tools |
| --- | --- |
| `GET /agents/{user_id}/{agent_slug}/tools` (an agent's Tools tab) | only the MCP tools the agent declares: key and name, empty description, category `destructive` (no hints before a run); listed unavailable when MCP is off |
| `GET /workflows/tools` (the workflow Tool step's picker) | none — native tools only, `mcpAvailable` always false; an MCP step is resolved when it runs |

MCP is on when the agents service has `MCP_GATEWAY_URL` set (both composes set `http://mcp_gateway:4750`). MCP off is a normal state, not an outage: runs get no MCP tools, and an agent's declared MCP tools show as unavailable.

The bridge has no MCP tool catalog route either (`GET /v1/catalog/tools` and its `ToolManifest` were removed with the agents service's `GET /tools`). An MCP tool's key is `server_id/tool_name` (e.g. `github/search_issues`), the key tool prefs, agent definitions and gates use. The agent builder offers no MCP tool picker: an agent's MCP tools are switched on per agent in its Tools tab; tools an imported definition already declares stay listed in the builder, where they can be removed.

### Builder catalogs: models and built-in tools

Two more lists for building agents (uncached, `require_current_user`):

| Bridge | Agents service | Item |
| --- | --- | --- |
| `GET /v1/catalog/models` | — (built by the bridge: `model_availability.builder_model_choices`) | `{"id": "openai:gpt-6-luna", "label": "GPT-6 Luna", "default": true, "provider": "openai"}` — the offered models of the caller's **active** providers, newest first per provider ([keys-and-providers § picker rule](keys-and-providers.md#phase-2--the-picker-rule)); no UI screen reads it: the builder and every other picker use `GET /v1/providers/{uid}/models` |
| `GET /v1/catalog/builtin-tools` | `GET /builtin-tools` | `{"name", "description", "group", "hitlDefault", "locked", "gateable", "mainOnly"}` |

A draft agent has no slug yet, so the per-agent `GET /v1/agents/{userId}/{agentId}/tools` cannot answer for it; `builtin-tools` can. An upstream 404 is returned as a 404 (not a 502), so the bridge can ship before the agents service serves these routes and the UI falls back to its own lists meanwhile. Other upstream failures follow the house errors (502 / 503).

### MCP servers for the Plugins page (plan 39 B, plan 46)

Since plan 46 the Plugins page's list comes from the **bridge**: `GET /v1/plugins/{user_id}/mcp-servers` (`engine/agents/mcp_servers.py` `list_mcp_servers`) answers with

| Part | Source |
| --- | --- |
| `catalogue` | `chat_db.mcp_catalogue_entries` (enabled rows), each with `added` for the entries the user already has. Seeded and changed only by migrations (`0059`: the vendor remote servers GitHub, Notion, Linear, Atlassian, Sentry and Stripe) |
| `servers` | the user's rows of `chat_db.user_mcp_servers` (catalogue picks and their own `r-…` servers), joined with the catalogue. A vendor or custom server's tools come from the row's stored, sanitised tool snapshot |
| `secrets_window` | whether this session is inside the fresh-sign-in window ([authentication-and-session.md](authentication-and-session.md)) |

The registry, the form, OAuth and the snapshot are described in [mcp-servers.md](mcp-servers.md). Every server on the page is one the user added, so the bridge lists it from its own rows; the agents service is never asked.

An agent's **Tools** tab (`GET /v1/agents/{userId}/{agentId}/tools`) lists the agent's prebuilt tools and the MCP tools it declares from the agents service and adds one row per approved tool of the user's own servers from the bridge's snapshots (`engine/agents/tools.py` `user_server_tool_rows`); see [user-preferences.md § User-server tools](user-preferences.md#user-server-tools-plan-46).

### Where MCP servers are registered

| Kind | Where | Changed by |
| --- | --- | --- |
| Vendor remote (GitHub, Notion, Linear, Atlassian, Sentry, Stripe) | `mcp_catalogue_entries` rows with `kind = 'vendor_remote'` (URL, `auth_type`, `oauth` registration order and scopes) | a reviewed migration (`0059`) |
| A user's own server | that user's `user_mcp_servers` row (`kind = 'remote'`, id `r-<slug>`) | the user, in Plugins |

There are no built-in MCP servers and the platform holds no MCP keys: nothing is registered in the agents service. A user who wants Tavily adds it as their own server with their own key, or picks it from the catalogue if the catalogue lists it.

The retired Docker MCP Gateway sibling (docker-in-docker, its `mcp_catalog.yaml` and `mcp_secret.env`) no longer serves any tool. arXiv was dropped with it: migration `0058` deleted its `user_mcp_servers` rows and every `arxiv/…` tool pref. A user who wants arXiv adds a remote arXiv server as their own.

---

## Phase 3 — Suggestions

`GET /v1/catalog/{userId}/suggestions` generates personalized conversation starter ideas.

**Inputs:**

- `userId` — validated against the authenticated session
- `agentId` (optional query param) — if provided, fetches agent context to make suggestions relevant to that agent. It must be a platform agent or one of the caller's own (`get_usable_agent`); another user's agent id is a 404, so its name and description never reach the prompt

**Backend logic:**

1. Fetch the 8 most recent **non-private** conversations for the user
2. If `agentId` is provided, fetch the agent's name and description from the DB
3. Pass the conversation list (titles, last message, agent names) and agent context to `generate_conversation_suggestions()`, which calls the LLM
4. Return 1–10 unique, trimmed suggestion strings

**Response:**

```json
{ "suggestions": ["What were the main findings?", "Can you summarize the methodology?"] }
```

**When called:** When the user opens a new chat window. The frontend calls `getSuggestions(userId, selectedAgentId)` and renders the result as clickable starter chips. If `suggestionsEnabled` is `false` in user preferences, the frontend skips the call entirely and renders nothing.

---

## Phase 4 — Frontend Startup Hydration

The catalog is loaded as part of `useAuthRehydrateEffect`, which runs once after a successful session restore. The flow is designed to show a working UI immediately (from IndexedDB snapshot) while refreshing stale data in the background.

```mermaid
flowchart TD
    A[session restored] --> B[loadUISnapshot from IndexedDB]
    B --> C{snapshot exists?}
    C -->|yes| D[hydrate state<br/>agents, preferences]
    C -->|no| E[state = empty]
    D --> F[fetch fresh in parallel]
    E --> F
    F --> G[getAgents — always]
    F --> I[getUserPreferences — if not in snapshot]
    G --> J[setAgents, overrides snapshot]
    I --> L[setUserPreferences]
    J --> M[saveUISnapshot to IndexedDB]
    L --> M
```

Agents are **always** re-fetched even if the snapshot has them — because an agent may have been added or removed since the last load. Preferences are only fetched if not already in the snapshot (optimization to reduce startup API calls). Snapshot version 6 dropped the old `availableTools` field; `loadUISnapshot()` migrates a v5 snapshot by dropping it.

---

## Phase 5 — From Catalog to Inference Request

Only the selected agent flows into an inference request — the tool list does not. Here is the complete mapping:

### Agent selection → stream URL

```mermaid
flowchart LR
    A["User selects agent<br/>id = UUID"] --> B["Frontend stores<br/>selectedAgent = UUID"]
    B --> C["POST /v1/conversations<br/>{ agentId: UUID }"]
    C --> D["DB lookup: agents WHERE id = UUID"]
    D --> E["agent.slug from DB"]
    E --> F["POST /agents/{slug}/stream"]
```

The frontend always works with agent UUIDs. The `slug` (the URL path segment used to route to the correct agent class) lives only in the backend database, populated during the agent sync.

### Tools → resolved by the agent, not sent by the client

The catalog's tool list is **display-only**. It gives the Agents tab the built-in tools' names to render, but the frontend no longer computes an `enabledTools` list and no inference request carries one. The bridge does not forward a `config["tools"]` list to the agents service.

```mermaid
flowchart TD
    A["agent.yaml tools:<br/>(declared native + MCP)"] --> C
    B["tool_config on the run config<br/>(per-(user, agent) enabled / disabled,<br/>from chat_db.user_agent_tool_prefs)"] --> C
    C["agents service: effective MCP tools<br/>= (declared ∪ enabled) − disabled<br/>(_filter_live_tools)"]
```

Tool resolution happens entirely on the agents service when a `YamlDeepAgent` is built: it reads the tools declared in the agent's `agent.yaml`, adds the MCP tools the owner enabled and subtracts the ones they disabled — choices the bridge reads from `chat_db.user_agent_tool_prefs` and sends on the run config. An empty request tool list is meaningless now — the agent never depended on the client to tell it which tools to attach. A LangGraph agent (none ships today) would reach RAG through a graph node over HTTP, so it carries no tool set at all.

### Full inference request shapes

**New conversation inference start:**

```json
{
  "mode": "new",
  "agentId": "550e8400-e29b-41d4-a716-446655440000",
  "isPrivate": false,
  "message": {
    "sender": "user",
    "type": "text",
    "content": "Search for recent ML papers",
    "attachments": []
  }
}
```

**Existing conversation inference start:**

```json
{
  "mode": "send",
  "conversationId": "conv-uuid",
  "parentMessageId": "msg-uuid",
  "messagePath": ["msg-uuid-1", "msg-uuid-2"],
  "message": {
    "sender": "user",
    "type": "text",
    "content": "Use the search tools for this",
    "attachments": []
  }
}
```

Edit, retry, and shared conversation continuation use the same `/start` endpoint with `mode: "edit"`, `mode: "retry"`, or `mode: "shared_continue"`. The bridge persists the user-side action and AI placeholder before launching the run, so the frontend does not call conversation/message persistence APIs separately for inference starts.

---

## Phase 6 — Caching Summary

| Data | Backend cache | Frontend cache | Refresh trigger |
| --- | --- | --- | --- |
| Agents | In-memory `_AGENT_CACHE` (no TTL) | IndexedDB snapshot | Process restart; empty cache on first request |
| Tools | agents: none (no MCP catalogue). Bridge: each user's MCP registry and its stored tool snapshots | IndexedDB snapshot | Every page load if not in snapshot |
| A user's own MCP servers' tools | bridge: the row's `tools_snapshot` in `user_mcp_servers` (re-listed daily by the MCP sweep) | none | Test connection, OAuth connect, the sweep |
| Suggestions | None | None | Every new-chat open |
| Selected agent | — | IndexedDB `selectedAgent` (UUID) | On agent change |

---

## Sharp Edges and Behavioral Notes

- **Agents are synced lazily, not on a schedule.** The sync from the agents service only happens when the cache is empty. If an agent is added or removed while the dialogue_bridge process is running, the change is not visible until the process restarts (or the cache is cleared). There is no periodic background sync.

- **The icon string from the backend must be mapped before use.** The backend stores and returns icon names as plain strings (`"Search"`, `"Building2"`). These are meaningless to React until `mapIcon()` resolves them to `LucideIcon` components. If an unknown icon name is received, `mapIcon()` falls back to a default icon (`Building2`) silently — at once for a value that cannot be a name, a moment later (after the loader map arrives) for a well-formed name Lucide does not have. The bridge's agent read schemas coerce a stored icon that is not a name to `"bot"`; a write with one is a 422 (see [agent-builder.md](agent-builder.md)).

- **IndexedDB snapshots store `iconName`, not the component.** React components cannot be serialized. On hydration, the snapshot restores `iconName` and re-runs `mapIcon()`. If a new agent with an unrecognized icon name appears between sessions, the snapshot will restore correctly (default icon) rather than crashing.

- **The catalog never comes from a live MCP session.** The agents service keeps no MCP catalogue, so the bridge does not ask it for MCP tools; what the UI lists for a user's server comes from that server's stored snapshot in the bridge. This is display-only: runs load live tools from their own sessions, never from the catalog.

- **If the agents service is down, the catalog 503s and the UI shows no agents.** If the IndexedDB snapshot has a stale agent list, the UI will briefly show it and then overwrite it with an empty list when the fresh fetch fails. There is no "use stale data on error" fallback for the agents fetch.

- **Tool enablement is not in the request path at all.** No `enabledTools` list is computed by the frontend or sent to the bridge; the agents service resolves an agent's tools from its `agent.yaml` declaration minus the per-(user, agent) disabled set. Each run filters the declared tools against what its own MCP sessions serve (one session per server of the run's bundle, [mcp-servers.md](mcp-servers.md)): a declared tool no session serves is dropped (`agent_tools_missing`), a server that cannot be opened costs only its own tools, and with MCP off the run gets no MCP tools at all and carries on with the agent's own tools — never a failed run. The catalog is not a pre-flight availability check.

- **A conversation is permanently bound to an agent UUID.** The `agentId` is written to the `conversations` table at creation time and never changes. If the agent is later removed from the service and deactivated, the conversation record still references it. The inference flow will fail for that conversation until a different agent is selected.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Catalog endpoints | [magenticx/dialogue_bridge/router/agents/catalog.py](../../magenticx/dialogue_bridge/router/agents/catalog.py) | `GET /agents`, `GET /models`, `GET /builtin-tools`, `GET /{userId}/suggestions` handlers |
| Agent sync + cache | [magenticx/dialogue_bridge/engine/agents/catalog.py](../../magenticx/dialogue_bridge/engine/agents/catalog.py) | `_AGENT_CACHE`, `get_cached_agents()`, `sync_agents_with_service()`, `prime_agent_cache()`, `get_usable_agent()` |
| Agent DB table | [magenticx/dialogue_bridge/core/database/models.py](../../magenticx/dialogue_bridge/core/database/models.py) | `AgentTable`, `is_active` column |
| Pydantic schemas | [magenticx/dialogue_bridge/schema/agents/catalog.py](../../magenticx/dialogue_bridge/schema/agents/catalog.py) | `AgentPublic`, `ModelChoice`, `BuiltinToolInfo` |
| Suggestion generation | [magenticx/dialogue_bridge/engine/conversations/conversations.py](../../magenticx/dialogue_bridge/engine/conversations/conversations.py) | `generate_conversation_suggestions()` |
| MCP tool keys (agents) | [magenticx/agents/utils/mcp_tools.py](../../magenticx/agents/utils/mcp_tools.py) | `build_tool_cache_key()`, `get_tool_cache_key()` |
| Agent Tools tab rows (agents) | [magenticx/agents/utils/agent_tools.py](../../magenticx/agents/utils/agent_tools.py) | `_mcp_rows()` — the declared MCP tools only |
| Plugins list (bridge) | [magenticx/dialogue_bridge/engine/agents/mcp_servers.py](../../magenticx/dialogue_bridge/engine/agents/mcp_servers.py) | `list_mcp_servers()`, `server_view()` |
| Catalogue table and seeds | [0058_user_mcp_registry.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0058_user_mcp_registry.py), [0059_mcp_vendor_catalogue.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0059_mcp_vendor_catalogue.py) | `mcp_catalogue_entries`, the vendor rows, the arXiv clean-up |
| Frontend API calls | [magenticx/agentic_ui/src/shared/lib/api/](../../magenticx/agentic_ui/src/shared/lib/api/) | `getAgents()`, `getBuiltinTools()`, `getSuggestions()`; the models a user can pick: `getProviderModels()` in `providers.ts` ([keys-and-providers](keys-and-providers.md)) |
| Frontend types | [magenticx/agentic_ui/src/shared/lib/types/](../../magenticx/agentic_ui/src/shared/lib/types/) | `Agent`, `AgentModelOption`, `BuiltinToolInfo` |
| Icon mapping | [magenticx/agentic_ui/src/shared/lib/consts/](../../magenticx/agentic_ui/src/shared/lib/consts/) | `mapIcon()`, icon name → LucideIcon lookup |
| Startup hydration | [magenticx/agentic_ui/src/features/auth/hooks/useSessionEffects.ts](../../magenticx/agentic_ui/src/features/auth/hooks/useSessionEffects.ts) | `useAuthRehydrateEffect`, parallel catalog fetches |
| IndexedDB snapshot | [magenticx/agentic_ui/src/shared/lib/uiStateStorage.ts](../../magenticx/agentic_ui/src/shared/lib/uiStateStorage.ts) | `UISnapshotSerializable` (version 6), `loadUISnapshot()` v5 migration |
| Inference request building | [magenticx/agentic_ui/src/features/inference/inference.ts](../../magenticx/agentic_ui/src/features/inference/inference.ts) | `agentId` and start-mode payloads (no tool list is computed or sent) |
