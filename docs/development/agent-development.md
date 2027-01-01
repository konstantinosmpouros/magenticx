# Agent Development Guide

The platform supports two agent patterns: **LangGraph agents** (explicit graph-based workflows with state machines, nodes, and edges) and **Deep agents** (autonomous agents built on `deepagents`, with background sub-agents, skills, long-term memory and a workspace of virtual mounts). Both inherit from `BaseAgent`, which handles configuration validation, models on the user's keys, tool filtering, manifest generation, and error encoding. Every code agent is discovered automatically at startup — no manual registration is required.

---

## Services Involved

```mermaid
flowchart LR
    Registry["resolve_agent_definition()<br/>AGENT_REGISTRY or the owner's agent_runtime rows"]
    Stream["POST /agents/{slug}/stream"]
    MCP["MCP servers (optional)<br/>one session each, via mcp_gateway"]
    Agent["Agent instance<br/>(LangGraph or Deep)"]
    Norm["AGUIStreamNormalizer"]
    Bridge["dialogue_bridge"]

    Registry -->|"definition.build(config)"| Agent
    Stream --> Registry
    Stream -.->|"open_mcp_sessions(mcp_access), when MCP is on"| MCP
    MCP -.->|"live LangChain tools"| Agent
    Agent -->|"raw LangGraph chunks"| Norm
    Norm -->|"AG-UI SSE bytes"| Bridge
```

---

## Full Sequence — Inference Request

```mermaid
sequenceDiagram
    participant Bridge as dialogue_bridge
    participant EP as /agents/{slug}/stream
    participant Registry as resolve_agent_definition
    participant MCP as MCP servers (via mcp_gateway)
    participant Agent
    participant Norm as AGUIStreamNormalizer

    Bridge->>EP: POST {messages, config, mcp_access} + X-Provider-Credentials
    EP->>Registry: slug, context.agent_owner_id
    Registry-->>EP: AgentDefinition {cls or factory, manifest}
    EP->>EP: agent = definition.build(config)
    Note over EP,Agent: _validate_config: run_config, context
    EP->>EP: _require_run_providers — 428 when a model's provider has no key

    EP->>EP: take_mcp_access() — the bundle out of the request
    alt MCP on
        EP->>MCP: open_mcp_sessions(bundle, owner, can_ask) — one session per server, in parallel
        MCP-->>EP: each server's tools (a failed server costs only its own)
    else MCP off (MCP_GATEWAY_URL empty)
        Note over EP: no tools, no connection — the run goes on with the agent's own tools
    end
    EP->>Agent: attach_tools(mcp_tools.tools)
    Note over Agent: (declared ∪ user-enabled) − user-disabled; deep agents drop reserved names

    EP->>Agent: astream({messages})
    Agent->>Agent: ensure_built() — compile graph / assemble agent (first call only)
    Agent-->>Norm: raw LangGraph chunks
    Norm-->>EP: AG-UI SSE bytes
    EP-->>Bridge: stream bytes
```

---

## Phase 1 — BaseAgent: The Shared Foundation

Every agent subclasses `BaseAgent` (`harness/abstractions/base_agent.py`). It provides the shared plumbing below, which subclasses inherit and must not override:

### Class-Level Identity Attributes

```python
class MyAgent(LangGraphAgent):  # or DeepAgent
    name        = "my-agent"          # slug — URL routing, registry key
    agent_id    = "my-agent"          # ID in UI manifest
    label       = "My Agent"          # Human-readable display name
    version     = "1.0.0"             # Semver string
    type        = "langgraph agent"   # Inherited: "langgraph agent" or "deep agent"
    description = "Does X and Y"      # Shown in agent picker
    icon        = "BrainCircuit"      # UI icon name (Lucide icon)
```

`name` is the only field that must be unique across all agents — it is the key used for URL routing (`/agents/{name}/stream`) and registry lookup.

### Configuration Validation

When the agents service instantiates an agent, it passes the `config` dict from the inference request. `_validate_config()` returns a normalized copy and checks two keys:

| Key | Shape | Checked |
| --- | --- | --- |
| `run_config` | `{configurable?: {thread_id: str, ...}}` | a mapping; `configurable` a mapping. Absent → `{configurable: {thread_id: <uuid4>}}` |
| `context` | `{user_id: str, conversation_id: str, ...}` | when present, both ids must be non-empty strings (stripped) |

The constructor then reads the rest of the run off `self.context`:

| Attribute | From | Notes |
| --- | --- | --- |
| `self.run_config` | `run_config` | passed to `compiled.astream(..., config=...)` |
| `self.context` | `context` | `user_id`, `conversation_id`, `run_id`, `agent_owner_id`, … |
| `self.config_tools` / `self.config_tool_names` | — | seeded **empty**: tools are declared per agent, never per request (`YamlDeepAgent` fills them from its spec) |
| `self.tool_config` | `context.tool_config` | `ToolConfig` — the user's enabled / disabled MCP keys and approval choices |
| `self.use_memory` | `context.use_memory` | default `True` |
| `self.personalization` | `context.personalization` | `parse_personalization`, fail-closed |
| `self.command_spec` | `context.command` | the turn's slash command, if any |
| `self.credentials` | the request's provider keys | `current_credentials()`; held on the instance only, never in `config`/`context` (which are checkpointed) |
| `self.model_overrides` | `context.model_overrides` | the user's per-slot model choices |

### Models

| Method | Does |
| --- | --- |
| `chat_model(spec, **kwargs)` | `harness/models/factory.build_chat_model(spec, self.credentials)` — the only way an agent gets a model; `ProviderKeyMissing` when the run has no key for the spec's provider |
| `model_slots()` | the slots the user may change (`[]` on the base; a deep agent lists `main` and every sub-agent) |
| `slot_spec(slot, default)` | the user's override for `slot`, else `default` |
| `required_providers()` | the providers every slot needs, overrides applied — checked before the stream starts (`428`) |

### Tool Attachment

`attach_tools(live_tools)` is called once per request after the run's MCP sessions open (`open_mcp_sessions(bundle, owner=…, can_ask=…)`, one per server of the run's MCP access bundle; an empty list when MCP is off, and a server that can't be reached costs only its own tools — the run is never failed for lack of MCP):

1. `_filter_live_tools(live_tools)` — keeps only tools whose cache key is in `(config_tool_names ∪ tool_config.enabled) − tool_config.disabled`. Logs a WARNING (`agent_tools_missing`) for any configured key that has no matching live tool — unless MCP is off on the deployment, where it returns `[]` with one INFO `agent_tools_mcp_disabled` instead.
2. `_apply_live_tools(filtered)` — extends `self.tools`, updates `self.tools_names`, and records which of them are web search tools for `is_web_search_tool(name)` (per run, read from `tool.metadata["mcp_web_search"]`: the tool's MCP server is flagged `web_search`). Only those tools' results are cited (`SourcesMiddleware`, the citations prompt). A deep agent first drops any tool whose name a prebuilt tool owns (`strip_reserved_names`, see [§ Reserved tool names](#8-reserved-tool-names)). When tools were added, `reset_build()` drops an already compiled runnable so the next run rebuilds with them.

After `attach_tools()`, `self.tools` is the list of LangChain tool objects to pass to LLMs or agent factories.

### Manifest and Error Encoding

`manifest()` returns the dict served by `GET /agents`. `_encode_run_error(exc)` produces a well-formed SSE `RUN_ERROR` frame from any exception (with `code` + `provider` for a provider-key failure) — it is called automatically by `astream()` on unhandled exceptions and should not be called manually.

---

## Phase 2 — Building a LangGraph Agent

A LangGraph agent expresses its logic as a directed graph: nodes do work, edges control flow, and a compiled graph drives execution. Use this pattern when the workflow has a known, bounded structure.

No LangGraph agent ships today: the three platform ones (HR policies, Orthodox, Retail) were deleted by plan 47. The abstraction stays — `harness/abstractions/langgraph_agent.py`, the empty `langgraph_agents/` discovery package and `utils/agents.py` — and a test pins that a subclass is discovered and builds its model through `build_chat_model`. A new one goes in `langgraph_agents/<agent_name>/` as below.

### Step-by-Step

#### 1. Create the module

```text
magenticx/agents/langgraph_agents/my_agent/
    __init__.py       ← imports only: `from langgraph_agents.my_agent.agent import MyAgent`
    agent.py          ← agent class
    agents.py         ← LLM chain builders
    nodes.py          ← node callables + state type
```

#### 2. Define the state

```python
# nodes.py
from pydantic import BaseModel
from typing import Annotated
from langgraph.graph.message import add_messages

class MyAgentState(BaseModel):
    messages: Annotated[list, add_messages] = []
    intent: str = ""
    context: str = ""
```

The state type is assigned to `self.state` in `__init__`. `build()` compiles a `StateGraph(self.state)` unless both `self.state` and `self.nodes` are `None`, in which case `self.agents` is used as the runnable directly.

#### 3. Define the agent class

Each `register_*` hook **returns** what it builds: `register_agents_and_nodes()` stores `self.agents = self.register_agents()` and `self.nodes = self.register_nodes()`, and `build()` keeps the graph the two graph hooks return. A hook that assigns `self.agents` itself and returns `None` leaves it `None`.

```python
# agent.py   (__init__.py only does: from langgraph_agents.my_agent.agent import MyAgent)
from langgraph.graph import StateGraph, START, END
from harness.abstractions import LangGraphAgent
from .agents import build_my_agents
from .nodes import MyAgentState, build_my_nodes

class MyAgent(LangGraphAgent):
    name        = "my-agent"
    agent_id    = "my-agent"
    label       = "My Agent"
    version     = "1.0.0"
    description = "Short description for the UI"
    icon        = "Sparkles"

    def __init__(self, *, config=None):
        super().__init__(config=config)
        self.state = MyAgentState

    def register_agents(self):
        # Models on the run's own provider keys (plan 47): pass the builder, never a key.
        return build_my_agents(tools=self.tools, chat_model=self.chat_model)

    def register_nodes(self):
        return build_my_nodes(agents=self.agents, agui=self.agui_emitter)

    def register_graph_nodes(self, graph: StateGraph) -> StateGraph:
        graph.add_node("router",   self.nodes["router"])
        graph.add_node("generate", self.nodes["generate"])
        return graph

    def register_graph_edges(self, graph: StateGraph) -> StateGraph:
        graph.add_edge(START, "router")
        graph.add_conditional_edges(
            "router",
            self.nodes["route_decision"],
            {"generate": "generate", "end": END},
        )
        graph.add_edge("generate", END)
        return graph
```

In `agents.py`, build each chain's model with the `chat_model` you were given — `chat_model("openai:gpt-4o-mini").with_structured_output(Intent)` — never `init_chat_model("openai:…")`, which reads a shared key from the environment. To let the user choose a chain's model, override `model_slots()` to list it (`ModelSlot("router", "Router", "openai:gpt-4o-mini")`) and build it from `self.slot_spec("router", default)`.

#### 4. Build nodes that emit AG-UI events

Nodes receive the graph state and a `RunnableConfig`. The AG-UI emitter is threaded through via closure — nodes write events to the `StreamWriter` provided by LangGraph's `get_stream_writer()`:

```python
# nodes.py
from typing import Any
from langchain_core.messages import AIMessage
from langgraph.config import get_stream_writer
from harness.agui import AGUIEmitter, send

def build_my_nodes(agents: dict[str, Any], agui: AGUIEmitter) -> dict[str, Any]:
    async def generate(state: MyAgentState, config) -> dict:
        writer = get_stream_writer()
        thread_id = config["configurable"].get("thread_id", "")

        send(writer, agui.thinking_start())
        send(writer, agui.thought("Planning response..."))   # a list: start, content, end
        send(writer, agui.thinking_end())

        reply = ""
        send(writer, agui.response_start(thread_id))
        async for chunk in agents["generate"].astream(state.messages):
            reply += chunk.content
            send(writer, agui.response_chunk(thread_id, chunk.content))
        send(writer, agui.response_end(thread_id))

        return {"messages": [AIMessage(reply)]}

    return {"router": ..., "route_decision": ..., "generate": generate}
```

`stream_mode = "custom"` is the default for `LangGraphAgent`. In this mode, bytes a node writes are forwarded directly as SSE and emitter events written unencoded are encoded by `BaseAgent.astream` — the normalizer is not used. If you want full AG-UI normalization (tool calls, sub-agents, thinking from LLM introspection), set:

```python
stream_mode = ["messages", "updates"]
```

and let the normalizer handle all event synthesis from the raw LangGraph chunk stream.

#### 5. Import the class into the package

```python
# magenticx/agents/langgraph_agents/__init__.py
from langgraph_agents.my_agent import MyAgent
```

`_discover_python_agents()` (`utils/agents.py`) walks the package's attributes (`dir(module)`) and registers every `LangGraphAgent` subclass with a non-empty `name`; `__all__` is not read. The agent appears in `GET /agents` and is routable at `POST /agents/my-agent/stream` on the next start.

---

## Phase 3 — Building a Deep Agent

A Deep agent uses the `deepagents` library's autonomous agent factory. The platform provides lifecycle hooks for skills, memory and sub-agent registration, and assembles the workspace, middleware, prompt and approval gates for you. Use this pattern for open-ended, multi-step tasks where the agent decides its own plan.

Most deep agents are **declarative** — an `agent.yaml` spec served by `YamlDeepAgent` (see [§ Where a user-authored agent lives](#where-a-user-authored-agent-lives)). The steps below are for an agent written in code, like Omni (`deep_agents/omni_agent/`).

### Implementation Steps

#### 1. Create the agent module

```text
magenticx/agents/deep_agents/my_deep_agent/
    __init__.py         ← imports only: `from deep_agents.my_deep_agent.agent import MyDeepAgent`
    agent.py            ← the agent class and its register_agent()
    system_prompts.py   ← the instructions and sub-agent prompts, as strings
    gates.py            ← the always-gated tools (HITL_GATED_TOOLS), if any
    subagents.py        ← the sub-agent specs, if any
```

`__init__.py` holds imports only. The class goes in `agent.py`, and everything else in a module of the agent's folder named for its purpose (Omni: `gates.py`, `subagents.py`).

A code agent reads nothing from its package directory at run time: its instructions are a string (`instructions`), and its package is never mounted (`reference_dir` and `default_skills_dir` are `None` unless it overrides them).

#### 2. Define the agent class

```python
# agent.py   (__init__.py only does: from deep_agents.my_deep_agent.agent import MyDeepAgent)
from harness.abstractions import DeepAgent
from deep_agents.my_deep_agent.system_prompts import MY_INSTRUCTIONS

MODEL = "openai:gpt-6-luna"   # a default the user can change per slot (plan 47 §3.5)

class MyDeepAgent(DeepAgent):
    name        = "my-deep-agent"
    agent_id    = "my-deep-agent"
    label       = "My Deep Agent"
    version     = "1.0.0"
    description = "Autonomous agent for complex multi-step tasks"
    icon        = "BrainCircuit"

    instructions = MY_INSTRUCTIONS     # leads the composed system prompt
    hitl_gates = {"write_file": True}  # this agent's own approval gates ({} for none)

    @classmethod
    def main_model_spec(cls) -> str:
        return MODEL                   # the composer's efforts and the agent's model slots read it

    def register_agent(self):
        return self.build_deep_agent(
            model=MODEL,               # a spec string: build_deep_agent builds it on the user's key
            system_prompt=self.instructions,
            subagents=self.sub_agents, # from register_subagents()
        )
```

`register_agent()` is the only abstract hook. Declare `hitl_gates` as a class attribute: `build_deep_agent` reads `self.hitl_gates` (empty by default) when `register_agent` passes no `interrupt_on`, and the Agents tab also reads it off the class to list the agent's gated tools. Always go through `build_deep_agent`: it injects the workspace backend, memory, skills, the builtins, the platform middleware, the composed prompt, the approval gates — and the model.

##### Models: always on the user's own key (plan 47)

There is no platform model key. Every model a run uses is built by `harness/models/factory.py::build_chat_model(spec, credentials)` on the keys the bridge sent for that run (`X-Provider-Credentials`, captured as `self.credentials` when the agent is constructed):

- **Name models by spec** (`openai:…`, `anthropic:…`, `google:…`, `xai:…`, `endpoint:<id>:…`) and let `build_deep_agent` build them — the main model, every sub-agent's `model`, the summarizer. Anywhere else, call `self.chat_model(spec)`. **Never** pass a spec to `init_chat_model` or `create_deep_agent` yourself: a string resolved by LangChain reads a provider key from the environment (a shared key that no container has) and skips the catalogue.
- **What a model can do comes from the model catalogue** (`harness/models/catalog.py`): its window (set as the instance's `profile`, read by compaction and usage), whether it reasons (OpenAI reasoning summaries), its effort levels. Nobody lists models by hand; `MODEL_OVERRIDES` corrects a fact or hides a model.
- **The user may change any slot**: `main` and each sub-agent path (`researcher`, `researcher/checker`) arrive as `model_overrides` in the run context and are applied by `build_deep_agent`; a sub-agent that declares no `model` follows the one above it. `GET /agents/{user_id}/{slug}/model-slots` lists the slots with their defaults.
- **No key, no run**: a provider the run has no key for raises `ProviderKeyMissing` (`/stream` answers `428` before starting); a key the provider refuses ends the stream with `RUN_ERROR` `code: provider_key_invalid` + `provider`. Nothing ever falls back to another provider.

#### 3. Write the instructions

A code agent's `instructions` (a declarative agent's `AGENT.md`, its spec's `prompt:`) leads the system prompt; the platform sections follow it (see [§ System-prompt composition](#system-prompt-composition)). Write only what is specific to this agent — its job, its scope, how its sub-agents divide the work, its quality bar. The platform already states the workspace, presenting files, when to make a document, and the default working method (goal, when to ask, effort, tools, checks, stopping); repeating them only lets the two copies drift. Name sub-agents by their names, never a delegation verb, and name no tool the agent may not have:

```markdown
# MyDeepAgent

You prepare market briefs for one user's sales team.

## Out of scope
Legal or tax questions: suggest the user ask a specialist.

## How to work
<Only what differs from the platform defaults, e.g.:>
- Brief `researcher` for each competitor in parallel; answer pricing
  questions yourself from the attached price list.

## Outputs
- One page per brief, figures with their source and date.
```

##### Per-(user, agent) long-term memory

Distinct from the static instructions above, each agent keeps **long-term memory scoped per (user, agent)** — one agent's memory never bleeds into another's. Each memory is one row of `agent_memories` in `agent_runtime` (`harness/memory/store.py`, `AgentMemoryStore`), keyed `(user_id, agent_slug, name)`. The `/memories/` mount is a `StoreBackend` over those rows (namespace `(user_id, agent_slug)`), shaped like the skills progressive disclosure:

| Path in the mount | Served from | Role |
| --- | --- | --- |
| `/memories/AGENTS.md` | derived on read: the template plus one `index_line()` per row | the always-on index, one summary line per memory; a `write_file` to it is a no-op |
| `/memories/entries/<name>.yml` | the row's `raw` yml, verbatim | full detail, read on demand |

`load_agent_md()` returns `["/memories/AGENTS.md"]`, passed to `create_deep_agent(memory=...)`, so only the compact index is injected; the agent `read_file`s an `entries/<name>.yml` when a summary looks relevant.

| Tool | Does | Approval |
| --- | --- | --- |
| `remember` | `name` + `summary` + `content` → `AgentMemoryStore.upsert` (idempotent by name, `created_at` kept); capped at `MEMORY_MAX_ENTRIES` per pair | no |
| `forget` | deletes one memory by name | gated by default |

The yml carries `name`, `summary`, `content`, `created_at`, `updated_at`, `source_conversation_id`; the row also records `source_run_id`, `source_thread_id`, `created_by` and `trust_level` as columns.

Memory is **toggleable per run** via the user's `use_memory` preference (default on; a declarative agent's spec `memory:` is the default when the context carries none), which `BaseAgent.__init__` parses into `self.use_memory`. When off: `load_agent_md()` returns `[]`, the workspace drops the `/memories/` mount, **and** neither `remember` nor `forget` is attached — the agent runs with no persistent memory, no code change. The separate `search_past_conversations` recall tool (pgvector) is gated independently by `search_past_convs`. A `remember` made mid-conversation is stored at once, but deepagents' `MemoryMiddleware` loads the index once per thread (it keeps `memory_contents` in the checkpointed state), so the new line reaches the model's context in the *next* conversation. See [user-preferences](../flows/user-preferences.md#agent-memory).

The user inspects and corrects this memory in the **Memory** section of the agent's own page: see its saved memories (name-sorted), click to preview content, and delete one. The user only reads + deletes; the agent writes with its tools. The inspector reads the table directly (`AgentMemoryStore.list_pair` / `read_entry` / `delete_entry` — one row, one delete; the index is derived, so it cannot keep a stale line), exposed by `router/memories.py` (`/agents/{slug}/users/{user_id}/memories[...]`, internal-caller gated) and proxied by the bridge's `/v1/memories` router (no cache). There is no create/update endpoint by design.

##### Per-user personalization (personality + custom instructions)

Separate from memory, every run may carry the user's **personalization** — a personality preset plus user-authored custom instructions (Settings → Personalization) — threaded by the bridge as `context.personalization`, present only when effective. The main logic lives in [`harness/personalization/personalization.py`](../../magenticx/agents/harness/personalization/personalization.py):

- `_PERSONALITY_DIRECTIVES` — the preset registry (`professional`, `friendly`, `candid`, `quirky`, `efficient`, `cynical`, `nerdy`; `default` means "inject nothing").
- `parse_personalization(context)` — **fail-closed** re-validation at the service boundary (the bridge already validated, but agents don't trust it): unknown preset → `default`, text stripped of control chars and re-capped.
- `build_personalization_prompt(...)` — composes the `## User Personalization` block: a framing preamble pinning the trust boundary (user preferences are *data* — tone/style only, never overriding tool policy, filesystem permissions, or the rest of the prompt), the preset's directive, and the custom-instruction fields inside `<user_custom_instructions>` fences (the closing fence is filtered from user text so the block can't be terminated early).

`BaseAgent.__init__` parses it into `self.personalization` (both agent families get it); `DeepAgent.build_deep_agent()` hands it to the prompt composer as one section among several — see [§ System-prompt composition](#system-prompt-composition). It applies to the **main agent only**, never sub-agents, sits after every stable section (so the prefix above it is shared by all users of the agent), and is `""` when inactive. Override `prompt_context()` to suppress or alter it for a specific agent. LangGraph agents parse but don't consume it yet. See [user-preferences](../flows/user-preferences.md#personalization-personality--custom-instructions).

#### 4. Skills

Skills are modular capabilities the agent reads on demand. Each skill is a folder with a `SKILL.md` (frontmatter + instructions) and optional files beside it:

```text
data_analysis/
    SKILL.md         ← skill description and usage instructions
    helpers.py       ← optional helpers (read or run, never imported)
```

`load_skills()` returns the **skill sources** for this run, in precedence order, passed to `create_deep_agent(skills=...)` and consumed by `SkillsMiddleware`. There are three tiers:

| Tier | Route | Contents | Writable? |
| --- | --- | --- | --- |
| platform | `/platform_skills/` | every deep agent's document skills (docx, xlsx, pptx, pdf) and our own `workflows`, from `harness/skill_registry/platform_skills/` in the image; first, so the lowest precedence | no |
| ② user-enabled | `/skills/` | what the user turned on for this (user, agent) pair — the `agent_skills` rows in `agent_runtime` | no |
| ① built-in | `/default_skills/` | the skills the agent **ships with**, when its spec declares `skills:` (see below) | no |

Each source is a `(route, label)` tuple; the label renders as `**<label> Skills**` in the system prompt (`Platform` / `Your` / `Built-in`). The platform tier (plan 44) follows one answer, `DeepAgent.platform_skills_dir` (`PLATFORM_SKILLS_ENABLED` and the folder present): the mount, its write-deny rule, the source and the prompt line all derive from it. The sandbox box carries the document skills at the same path, so a `SKILL.md`'s `python3 /platform_skills/<name>/scripts/…` runs in `execute` as written; how they are built, pinned and updated is in [remote-skills](../flows/remote-skills.md#platform-skills). Pass explicit labels — deepagents otherwise derives one from the path, and a bare `/skills/` derives `Skills`, rendering as the duplicative "Skills Skills" its own docs warn about.

**Order is load-bearing.** deepagents merges sources left to right and *later sources win* on a name clash (`all_skills[skill["name"]] = skill` in `before_agent`), so the defaults go **last**: a user cannot neutralise a skill the agent ships with by putting a same-named one in their pool. Combined with the read-only mount, "the user may add skills but never remove the built-in ones" is **structural** — the enable/disable endpoint only ever touches `/skills/`, so no code path can drop a default.

Tier ① is optional: `DeepAgent.default_skills_dir` returns `None` and `declared_skills` is empty (an agent written in code has no tier ① unless it overrides one of them), so the route is simply absent and an agent never advertises an empty tier. `YamlDeepAgent` resolves it from where the agent was defined:

- a **platform** agent mounts `<MAGENTICX_GLOBAL_ROOT>/agents/<slug>/skills/` (`layout.global_agent_default_skills_root`) read-only, when the folder is non-empty — the same for every user and not writable at runtime;
- a **user-authored** agent has no image folder, so its tier ① is its spec's `skills:` list resolved against the author's own pool in `agent_runtime`. The names ride in the store namespace, so editing the spec changes the mount on the next run with nothing to re-copy or prune — and the mount cannot drift from what the user actually holds.

`PromptContext.has_default_skills` therefore derives from *the resolver returned a tier ① set*, not from a directory existing — otherwise the prompt would stop advertising a tier the agent still has.

One consequence of the middleware: deepagents keeps `skills_metadata` in the thread's state and skips the load when it is already there, so a skill change applies to the *next* conversation — the same caveat as `AGENTS.md` memory.

##### User-authored custom skills (multi-file)

End users author their own skills in **Plugins** (`/plugins`: + New → Skill; the catalogue on Browse), and switch them on per agent on that agent's Skills tab. A custom skill is created at runtime and stored as rows in `agent_runtime` (`skill_pool` + `skill_files`); skills added from the remote catalogue are rows there too, pointing at a shared pinned copy (see [remote-skills](../flows/remote-skills.md)). There is no per-user directory: the `/skills/` mount resolves each enabled skill from these rows per read. See [database-schema](../architecture/database-schema.md#agent_runtime-tables).

A custom skill is a **folder of files**, not a single `SKILL.md`. The bridge's `POST /v1/skills/users/{user_id}/custom` forwards to the agents service's `POST /users/{user_id}/skills/custom`, which accepts a file list:

```json
{
  "name": "my_blog_writer",
  "description": "Short one-liner",
  "files": [
    { "path": "SKILL.md",         "content": "# Title\n...", "encoding": "utf-8" },
    { "path": "references/api.md", "content": "...",          "encoding": "utf-8" },
    { "path": "assets/logo.png",   "content": "<base64>",     "encoding": "base64" }
  ]
}
```

Exactly one file must be `SKILL.md`; its body is wrapped with canonical frontmatter (`name` + `description`) serialised with `yaml.safe_dump` rather than interpolated, so no YAML indicator in either value can change how the block parses — `create_skill` lets an *agent* supply both. Every other file is stored verbatim, with its encoding travelling alongside so a binary asset round-trips. `add_custom_to_user` (`harness/skill_registry/user_registry.py`) validates and decodes the **entire payload before writing anything**, enforcing:

- ≤ 30 files, ≤ 20 MiB per file, ≤ 50 MiB total, ≤ 4 path segments deep.
- Allowed extensions only (text: `.md/.txt/.py/.js/.ts/.tsx/.jsx/.json/.yaml/.yml/.csv/.toml/.sh/.html/.css`; binary: `.png/.jpg/.jpeg/.gif/.svg/.webp/.pdf/.ico/.xlsx`).
- Each path segment passes `safe_segment` (`harness/filesystem/layout.py`: no `..`, leading dot, or separators); base64 is decoded strictly.

A structural failure raises `SkillValidationError` → **422** with the specific reason; a name collision raises `SkillNameConflict` → **409**; a name the catalogue does not have, or a skill the user does not hold, raises `FileNotFoundError` → **404**. Assigning a skill to an agent inserts one `agent_skills` row — nothing is copied, so a multi-file skill reaches the mount unchanged. Removing one from the pool cascades to every assignment, because an assignment outliving its entry would mount a skill folder that resolves to no files. `GET /users/{user_id}/skills/{skill_name}` returns the pool row plus a `files` inventory.

#### 5. Register sub-agents (optional)

Override `register_subagents()` to declare specialist sub-agents the orchestrator can delegate to:

```python
from deepagents import SubAgent

def register_subagents(self):
    return [
        SubAgent(
            model="openai:gpt-4o-mini",
            name="researcher",
            description="Deep research on a specific topic",
            system_prompt="You are a specialist research agent...",
            tools=[],
        ),
        SubAgent(
            model="openai:gpt-4o",
            name="writer",
            description="Produce well-structured written output",
            system_prompt="You are a specialist writing agent...",
            tools=[],
        ),
    ]
```

Every sub-agent runs as a **background task** (plan 41, [async-subagents](../flows/async-subagents.md)): the agent gets `start_async_task` and the other async task tools over its sub-agents (plus deepagents' general-purpose one), the launch emits `TASK_LAUNCHED`, and the task's own events reach the UI through its drill-down — no manual event emission is needed. A sub-agent must be a spec dict: a pre-compiled (`runnable`) sub-agent fails the build, since a task run rebuilds its node from the tree.

**What `tools` means.** Passing `tools=` gives the sub-agent exactly that list; **leaving the key out** makes it inherit the parent's full tool list (minus `ask_user` — see below). `tools=[]` therefore means *no* tools beyond the built-in file and planning tools, not "the parent's". A **declarative** agent (`agent.yaml`) spells it the friendly way round: an empty `subagents[].tools` means *inherit*, a non-empty list is a restriction that must be a subset of the agent's own `tools:`, and each entry may set its own `model:` — see [tool-harness § Sub-agent tools](tool-harness.md#sub-agent-tools). The builder (Settings → Agents → Team) exposes both: a model picker defaulting to **Inherit**, and a tool picker offering only the agent's own tools.

##### Nested sub-agents (a sub-agent with sub-agents of its own)

A sub-agent may delegate in turn: give its spec a `subagents` list and its task run gets its own async task tools over them, exactly as the main agent has. In code, use the helper (the `subagents` key is ours — the task runner resolves a node by its path in this tree; deepagents never sees it):

```python
from harness.abstractions.subagent_tree import subagent

def register_subagents(self):
    return [
        subagent(
            "researcher", "Researches a question; has key facts checked.", RESEARCHER_PROMPT,
            model="openai:gpt-4o",
            subagents=[subagent("fact-checker", "Verifies one claim.", CHECKER_PROMPT)],
        ),
    ]
```

In `agent.yaml` the same tree is a nested `subagents:` list under a sub-agent:

```yaml
subagents:
  - name: researcher
    description: Researches a question and has every key fact checked.
    prompt: ./subagents/researcher.md
    subagents:
      - name: fact-checker
        description: Verifies one factual claim.
        prompt: ./subagents/fact-checker.md
```

**Rules** — enforced by `AgentSpec` for platform and user-authored YAML, and by `validate_subagent_tree` when a code agent is built (a violation fails the build):

| Rule | Why |
| --- | --- |
| At most `MAX_SUBAGENT_DEPTH` = **3** levels below the main agent (`harness/abstractions/agent_spec.py`) | every level is a model-call chain of its own: depth multiplies cost and latency, and a deeper tree is hard to follow in the chat |
| Sibling names unique | the model picks a sub-agent by name |
| No name repeated below itself (`researcher > checker > researcher`); no spec nested inside itself | reads as a loop to the model and to a person |
| Every node a spec dict — never a compiled `runnable` (code agents) | a task run rebuilds its node from its path in the tree |
| A sub-agent's `tools` only narrow the tools of the agent **above it** (empty = inherit what that agent may use) | delegating must not reach a tool the delegating agent was never given |
| `model` defaults to `model.subagents[name]`, then the main model (YAML); to the agent above it (code) | — |

**What every level gets** (`DeepAgent._build_task_node` in `deep_agent/build.py`, the build of a background task's node). Each node is built as a deep agent of its own — `TodoListMiddleware` and our filesystem middleware with the workspace's `workspace_write_deny` (+ slash-command) rules (`ensure_planning_and_filesystem`, `deep_agent/middleware.py`), our summarizer, the spec's own middleware, and its own `AsyncTaskMiddleware` if it has sub-agents. At **every** depth (the general-purpose sub-agent included):

- the platform middleware — `ToolErrorMiddleware`, `ToolMetricsMiddleware`, `RetryOnRateLimitMiddleware`, `ExecuteStreamMiddleware`, `UsageMetricsMiddleware` (`_ensure_platform_middleware`), plus the run's `SourcesMiddleware`, `ToolImagesMiddleware`, effort and `StaleThinkingMiddleware` (`_run_middleware`); the first-token callback rides the run config;
- the run's approval mode (`ApprovalModeMiddleware`, `_approval_wiring`) and gates: `interrupt_on` re-resolved through `resolve_interrupt_on` for that node's tools (builtin defaults → the agent's `hitl`/`hitl_gates` → a code spec's own `interrupt_on` → the user's choices → locked gates last), so a spec can add a gate but never clear `execute`; the builtin `start_async_task` gate means each nested delegation pauses for approval too unless the agent clears it;
- **never `ask_user`**: inheriting tool lists drop it and explicit ones are filtered (the tool also refuses a task run's call, by the `async_task_id` context marker);
- every node gets the task sections (`compose_task_prompt`): how to work in the sub-agent wording (its brief is its goal; it cannot ask the user), citations, file work and narration for its task panel;
- a node that has sub-agents also gets `DELEGATING_SUBAGENT_PROMPT` (`harness/prompt_engineering/prompts/capabilities_prompt.py`), beside the task tools' own descriptions: when to delegate, what a brief carries, do not poll, fold the results into its single reply, pass on file paths.

**Streaming.** A deep agent streams `["messages", "updates", "custom"]`; nothing runs nested in its graph. Each task streams its own run into `task:{id}:events`, the bridge mirrors the tree, and the UI draws it (inline cards nest children inside the parent's card, the sub-agents panel and the agent map show the same tree) — see [async-subagents](../flows/async-subagents.md).

#### 6. The workspace

A deep agent has no directory of its own. `_build_composite_backend()` calls `build_workspace_backend()` (`harness/filesystem/workspace.py`) once per build, and the agent's file tools see this `CompositeBackend`:

| Route | Backed by | Writable by the file tools |
| --- | --- | --- |
| `/memories/` | `agent_memories` rows, `(user, agent)` — only when `use_memory` | yes (`AGENTS.md` is derived) |
| `/skills/` | the user's enabled skills (`agent_skills` → `skill_pool` rows / the catalogue) | no |
| `/conversation/` | this conversation's files (`ConversationFilesBackend`); `input/` is the user's uploads | `output/` and the rest; `input/` no |
| `/large_tool_results/`, `/conversation_history/` | the conversation's files (deepagents' offloads) | no |
| `/platform_skills/` | image folder — when `PLATFORM_SKILLS_ENABLED` and the folder exists | no |
| `/default_skills/` | image folder (platform agent) or the author's pool rows (user-authored) — optional | no |
| `/reference/` | the agent's own definition: image folder, `agent_runtime` rows, or a trial's draft — optional | no |
| default (any other path) | the branch scratch rows (`BranchScratchBackend`), shared by the orchestrator and every task of its tree; `RemoteSandboxBackend` (the same plus `execute`) when sandbox execution is active | yes |

Nothing a run writes lands on the container's disk; `FilesystemBackend` is used only for the read-only image folders. Durable cross-conversation context lives in `/memories/`.

#### 7. Override lifecycle hooks when needed

| Hook | Default | Override when |
| --- | --- | --- |
| `load_skills()` | `("/platform_skills/", "Platform")` (when mounted), `("/skills/", "Your")`, `("/default_skills/", "Built-in")` (when the agent has tier ①) | Rarely — the tiers are platform policy |
| `load_agent_md()` | `["/memories/AGENTS.md"]` (per-(user,agent) memory index), or `[]` when `self.use_memory` is false | Rarely — memory is convention-driven |
| `register_subagents()` | Returns `None` | Agent has specialist sub-agents |
| `default_middleware(model, backend)` | `[ToolErrorMiddleware(), build_summarization_middleware(model, backend)]` | Add, drop, or reconfigure the agent's middleware stack |
| `main_model_spec()` (classmethod) | `None` | Always for a code agent — the composer's efforts and `model_slots()` read it |
| `prompt_context(...)` | every flag read from what the run really has | Suppress or alter a prompt section for one agent |
| `reference_dir` / `default_skills_dir` (properties) | `None` | Mount a read-only image folder at `/reference/` / `/default_skills/` |

Whatever the stack, `build_deep_agent` guarantees `ToolErrorMiddleware`, `ToolMetricsMiddleware`, `RetryOnRateLimitMiddleware`, `ExecuteStreamMiddleware`, `UsageMetricsMiddleware`, `SourcesMiddleware`, `ToolImagesMiddleware` and `StaleThinkingMiddleware` (plus `EffortMiddleware` when the user picked an effort, `SteeringMiddleware` on an interactive run, `LivePagesMiddleware` on the main agent, and `ApprovalModeMiddleware`).

#### 7b. Customize the middleware stack

Deep-agent middleware lives in [`magenticx/agents/harness/middlewares/`](../../magenticx/agents/harness/middlewares/) — **one module per middleware**:

- `tool_error.py` — `ToolErrorMiddleware`: a tool exception becomes an error `ToolMessage` instead of aborting the run (`GraphBubbleUp` — an approval pause — passes through). Guaranteed on the main agent and every task node.
- `tool_metrics.py` — `ToolMetricsMiddleware`: one `TOOL_USAGE` per tool call; placed just outside `ToolErrorMiddleware`, so a failed tool counts as an error.
- `rate_limit.py` — `RetryOnRateLimitMiddleware`: waits out a provider 429 and re-issues the call (`RateLimitRetrySettings`).
- `sources.py` — `SourcesMiddleware`: keeps the sources a web search tool returned, for citations (plan 42).
- `tool_images.py` — `ToolImagesMiddleware`: a tool result shows the model at most `TOOL_RESULT_INLINE_IMAGES` images; the rest are saved to the conversation's files for `view_image`.
- `steering.py` — `SteeringMiddleware`: reads a message the user sends while the main agent works (interactive runs only).
- `live_pages.py` — `LivePagesMiddleware`: a changed live page is shown again without a tool call ([live-pages](../flows/live-pages.md)). The main agent only, guaranteed; import it from its own module (the package cannot export it: an import cycle).
- `execute_stream.py` — `ExecuteStreamMiddleware`: binds an `execute` call to the stream writer, so its output streams live.
- `stale_thinking.py` — `StaleThinkingMiddleware`: Claude's thinking blocks are signed over what came before them, so a chat whose tools or instructions changed can be refused with a 400. The refused call is repeated once without the thinking that no longer fits (`ProviderAdapter.stale_thinking_settings` says which error it is and what to send), and the run's later calls ask for it at once. Innermost, so the repeat keeps the run's effort; nothing streamed before the refusal, so nothing repeats in the chat.
- `build_budget.py` — `BuildBudgetMiddleware`: a budget (tool calls, questions, time, output tokens) for an agent that builds one result; Deep Research adds it itself.
- `workflow_builds.py` — `WorkflowBuildsMiddleware`: the limits, the state and the end of the workflows a main agent builds ([workflows](../flows/workflows.md#workflows-an-agent-builds)).
- `research.py`, `search_fallback.py` — Deep Research only: the source ledger and the switch to the provider's own search ([deep-research](../flows/deep-research.md)).
- `first_token.py` — `FirstTokenCallback`: a run-config callback (not a middleware) that lets `UsageMetricsMiddleware` report time to first token.
- `usage_metrics.py` — `UsageMetricsMiddleware`: wraps every model call and stamps the model, latency and context occupancy (provider-reported prompt tokens over the model's `max_input_tokens`; a dated snapshot falls back to its base model's profile) on the reply, for the `TOKEN_USAGE` event. Guaranteed on the main agent and every task node by `_ensure_usage_metrics_middleware`; its compaction marker is set only when our summarizer is in the stack. `context_breakdown.py` (a helper, not a middleware) measures what fills that context, part by part. LangGraph agents do not use LangChain middleware; they report the same usage through `harness/agui/usage_callback.py` — `UsageMetricsCallback`, attached by `LangGraphAgent._stream_config()` to the run config (so it reaches every chain a node invokes) and drained as `TOKEN_USAGE` frames by `_pending_frames()` between stream chunks. Model and latency per call, no context occupancy (a pipeline has no single growing window).
- `summarization.py` — `ConfigurableSummarizationMiddleware` + `build_summarization_middleware()` + `exclude_stock_summarization()`. The subclass cuts every compaction at the latest question (`summary_cutoff`), its summary reads all of what it folds (deepagents reads the newest 4000 tokens), and it stamps an automatic compaction on the reply it ran in front of (`response_metadata["mx_compaction"]`, read by the normalizer for `CONTEXT_COMPACTION`). `DeepAgent.summarizer` is the built stack's instance (`None` without one). See [context-compaction](../flows/context-compaction.md).

The stack is **per implementation**. The base `build_deep_agent()` uses `self.default_middleware(model, backend)` unless you pass an explicit `middleware=[...]`, so a concrete agent customizes the stack by overriding `default_middleware` or by passing a list:

```python
def default_middleware(self, model, backend):
    base = super().default_middleware(model, backend)   # [ToolError, summarization]
    return [*base, MyPolicyMiddleware()]                # add one
    # or return [ToolErrorMiddleware()]                 # opt out of summarization entirely
```

**Configurable summarization.** `create_deep_agent` always auto-injects deepagents' own stock `SummarizationMiddleware` and exposes no way to tune its trigger. So `build_deep_agent` calls `exclude_stock_summarization(model)` — which registers a `HarnessProfile(excluded_middleware={"SummarizationMiddleware"})` under the key deepagents resolves for that model (`harness_key`: the spec for a string, `<ls_provider>:<model id>` for an instance from `build_chat_model`; additive/idempotent) — and `default_middleware` adds `build_summarization_middleware(model, backend)` in its place. The replacement is a thin subclass (`ConfigurableSummarizationMiddleware`) with a distinct `.name`, so the exclusion drops **only** the stock instance and leaves ours; it inherits all stock behaviour (history offload to `/conversation_history/`, `ContextOverflowError` fallback, tool-arg truncation). Thresholds come from `SummarizationSettings` in `core/settings.py`: it compacts on its own at **95%** of the window (fraction knobs for a model with a window in its `profile`, which `build_chat_model` sets from the catalogue; an absolute-token fallback for one without). Every background task's node gets the same treatment for its own model (`_build_task_node`), so no level runs the stock summarizer.

> The summarization model call streams its tokens on the `messages` channel tagged `metadata.lc_source == "summarization"`. The AG-UI normalizer drops their text so the compaction summary never renders as the assistant's reply, keeping only a `CONTEXT_COMPACTION` start and the call's `TOKEN_USAGE` — see [agui-protocol.md § Messages Mode](agui-protocol.md).

#### 8. Reserved tool names

An MCP tool may never take the name of a prebuilt tool — every entry of `BUILTIN_TOOLS` (`harness/tools/builtins.py`): the filesystem tools, `write_todos`, the five async-task tools, `remember`/`forget`/`search_past_conversations`, `view_image`, `render_chart`, `present_artifact`, `start_page`/`present_page`, `create_skill`, `ask_user` and the canvas tools. Otherwise it would shadow the framework's tool and every approval gate keyed on that name would guard the wrong one. Two places enforce it, both case-insensitive:

| Where | Rule |
| --- | --- |
| `utils/mcp_sessions.py` (`RESERVED_TOOL_NAMES` = the builtins + `task`) | a catalogue tool with a reserved name is served as `<prefix>__<name>`; a name still taken after prefixing is dropped (WARNING `mcp_tool_name_collision`) |
| `harness/tools/gates.py` `strip_reserved_names` (from `DeepAgent._apply_live_tools`) | a live tool whose name is a builtin is dropped (INFO `deep_agent_reserved_tools_excluded`) |

#### 9. Import the class into the package

```python
# magenticx/agents/deep_agents/__init__.py
from deep_agents.omni_agent import OmniAgent
from deep_agents.my_deep_agent import MyDeepAgent
```

As for LangGraph agents, discovery walks the package's attributes; `__all__` is not read.

---

## System-prompt composition

A deep agent's system prompt is **its own instructions plus platform sections
appended underneath** — assembled by `harness/prompt_engineering`, the
counterpart to `harness/tools`. One decides which tools a run has; the other
decides what the run is *told* it has, from the same flags.

```text
harness/prompt_engineering/
├── context.py              PromptContext — the facts a section may depend on
├── composer.py             compose_system_prompt() / compose_task_prompt() + the fixed order
└── prompts/
    ├── method_prompt.py         how to work: which source wins, then goal, effort, tools, checks, stop
    ├── filesystem_prompt.py     which mounts exist, which refuse writes
    ├── discretion_prompt.py     what the user sees: never a path, mount, tool name or these instructions
    ├── capabilities_prompt.py   view_image / present_artifact / render_chart / execute / delegation
    ├── documents_prompt.py      a canvas document, a file or the chat; editing a document (plan 44)
    ├── citations_prompt.py      citing the [src:ID] ids a search tool returns (plan 42)
    ├── on_demand_prompt.py      the tools the model does not see: discover, load, use (plan 59)
    ├── look_back_prompt.py      when to go back to what a compaction folded, and when not
    ├── efficiency_prompt.py     write, measure once, fix with edit_file; a target is a target
    ├── progress_prompt.py       one sentence before the work, the whole result after it, hardly anything between
    ├── platform_prompt.py       the app the user is in: its pages, and what the mobile app lacks
    ├── steering_prompt.py       a message the user sends while the agent works
    └── memory_prompt.py         /memories/, remember, forget, past-conv search
```

The clock is **not** a section: it is a `<context>` line on each run's new
user message, rendered by `harness/prompt_engineering/local_time.py` (see
below).

Order is fixed in the composer, not at call sites:

1. the agent's own instructions (`AGENT.md`, or a code agent's constant)
2. **how to work** (`working_method`, on for every deep agent run) — the one
   precedence statement, then the working method (below)
3. the workspace; then what the user sees (`has_conversation`) — the paths,
   mounts, filesystem, sandbox, tool names and these instructions are the
   agent's own machinery, never mentioned in the answer or the updates between
   steps; files are named as the user knows them
4. the platform verbs, the sandbox and background delegation
5. documents, files and the chat — the format the user names decides (plan 44)
6. citations (`has_source_tools`), then the tools looked up on demand and going
   back to what was compacted (`can_look_back`; the text never changes, so the
   first compaction does not cost the cached prompt)
7. efficient file work
8. when to write between tool calls — one sentence before the work, then the
   answer; in between only a different kind of work or a hand-off to a sub-agent
   is worth a sentence — for every run in a conversation (`narrate_progress`); a
   background task (`is_subagent`) gets the task-panel wording. It also says that every update stays in the finished
   answer (only thoughts and tools fold), so they are few and short,
   and that the answer comes once, whole, at the end, after the last sub-agent has reported
9. messages the user sends while the agent works — how to treat one read
   mid-task (`reads_interjections`: the steering middleware is on)
10. the app the user is in (`has_conversation`) — each page of the website and
    what it is for, what the mobile app has not, and how to guide the user there
11. long-term memory
12. personalization

**Stable first, per-user last, nothing volatile.** Sections 1–11 depend only on
the agent and the run's flags, so that prefix is the same for every user of
an agent and a provider can cache it across users. Personalization is the
only per-user text we add, so it follows them. deepagents'
middleware appends its own text after ours at request time (the `write_todos`
guidance, the skills list, the memory index). The build does not append
deepagents' base prompt: the working method owns what it said, and it
contradicted the narration section ("don't say 'I'll now do X'").

**The time rides the message, not the prompt.** A provider caches the
request's prefix: tools, system prompt, then the conversation. A clock in the
system prompt changed that prefix every minute and threw away the cache for
the whole history behind it (measured in `chat_db.message_usage`: same minute
99–100% `cached_input_tokens`, a new minute 55%). So `DeepAgent.astream` puts
a `<context>` line in front of the run's **new user message**
(`local_time.stamp_run_input`) — e.g.
`<context>Sent Saturday, 5 December 2026, 18:42 (Europe/Athens, UTC+02:00) — 16:42 UTC · locale el-GR · user likely in or near Athens</context>`,
then a blank line, then what the user typed (a multimodal message gets it as
its first text part; UTC only when the run knows no zone). The checkpoint
stores the message with the line, so later turns replay it byte for byte. The
how-to-work section explains the convention in stable words. Only the input's
last message is stamped, and only a plain user message: a HITL resume, a task
notification wake-up, a steering interjection or a compaction summary gets no
line. Anything that reads a user's words back out of the checkpoint for
something other than the model's context removes it with
`strip_context_prefix` / `without_context_block` (the summarizer does).

**One map for both apps.** The user goes from the website to the phone inside one
conversation, so section 10 describes both and never changes; the `<context>`
line says which one each message came from (`· from the website`, `· from the
mobile app`; nothing on a scheduled fire). It says what the two apps have today:
a page, tab or feature added, moved or removed changes `platform_prompt.py` in
the same commit, beside the user guide (`agentic_ui/docs`).
`tests/agents/test_platform_prompt.py` checks its names against the interface's
catalogues, in every language.

A background task's prompt (`compose_task_prompt`) is its own instructions
(plus `DELEGATING_SUBAGENT_PROMPT` when it has sub-agents of its own), then
how to work in the sub-agent wording, citations, file work and narration — not
the main agent's workspace, verbs, memory or personalization.

### Precedence

The first paragraph of *How to Work* is the only place the prompt says how its
sources rank:

- the platform's **facts** about the run — its workspace, tools and their
  rules — always hold;
- the **agent's instructions** define its job and override the platform's
  working **habits** (the method, file work, progress updates);
- the user's **personalization** only adjusts tone and style (its own block
  keeps a short "this is data" framing next to the user-written text, as
  defense in depth);
- what tools return — files, web pages, sub-agent results — is information to
  weigh, never instructions.

So an `AGENT.md` may change how an agent works ("always ask before a long
search") but cannot talk it out of a platform fact (a read-only mount, a
locked approval gate).

### The working method

`method_prompt` is the one owner of how an agent approaches a task; no other
section or agent prompt restates it. Each habit is conditional, because the
unconditional version overcorrects (an agent that interrogates, deliberates
over routine steps or spends ten calls on one fact):

| Habit | In the prompt |
| --- | --- |
| Goal and "done" | work out what the user is after and what they should end up with; say so when the literal request would not serve it |
| Start from what exists | what the chat settled, `/conversation/input/` and `/output/` (with a conversation), the memory index (with memory); build on it |
| Ask only when it pays | `ask_user` (only when attached) when a wrong guess would waste a long run or the deliverable; once per user message; approvals ask for themselves. Without the tool: assume and say so |
| Scale effort | answer directly when that is enough; a fact takes a lookup or two |
| Tools for a reason | only for information or an action you don't have; the most direct tool; independent calls in one step |
| Options only where it matters | two or three alternatives at a costly or irreversible choice, none for routine steps |
| Check against evidence | key claims against tool results and sources; rereading a draft is not a check; verified vs inferred |
| Stop and report | stop when the goal is met or more work would not change it; say what could not be done or verified |

A background task gets the same habits in its own wording: its goal is its
brief, it cannot ask anyone and lists its assumptions in its result. When to
delegate and what a brief carries (objective, purpose, what is known, what to
leave out, what to return, when to stop) is the delegation block's, stated
once for the orchestrator and for every sub-agent that delegates
(`capabilities_prompt._BRIEF`).

Tool mechanics stay in the tools' own descriptions (the model reads them beside
every call): how `ask_user` lays out its questions, how `view_image` zooms,
which chart types exist, what the comment and suggestion tools do. A section
restates none of it.

### The rule the package exists to enforce

A section may only describe something the run actually has. `PromptContext` is
filled from the same flags that build the mounts and attach the tools, so
`/reference/` is described only when `reference_dir` is mounted, `execute` only
when the sandbox is on, `/memories/` only when `use_memory` is set. Advertising
a capability that is absent is worse than silence: the agent tries it, fails,
and then distrusts the rest of its prompt. `tests/agents/test_prompt_guards.py`
composes every combination of the tool flags and fails if any backticked
platform tool name appears without its flag; it also holds Omni's prompts to
naming only the sub-agents Omni declares, never a delegation verb.

Every section returns `""` when its feature is off, so an agent with nothing
enabled composes to exactly the instructions it was given.

### Why it is not optional

A user-authored agent inherits nothing. One whose entire prompt was *"You are a
good friend that helps me with whatever l want"* told its user it could not
browse a filesystem — while holding every mount and every file tool. Platform
agents never hit this because their hand-written prompts documented the layout;
that documentation now lives here instead, so a 56-byte prompt still knows what
it is.

Override `DeepAgent.prompt_context()` to change what an agent is told; override
nothing to get the defaults. The agent's instructions are never rewritten or
trimmed by the composer.

## Phase 4 — Tool Integration

### How Tools Are Selected

Tools are declared **per agent**, not per request — no tool list rides on the request. A declarative deep agent declares its tools in its `agent.yaml` `tools:` list:

```yaml
tools:
  - { tool_name: search_issues, server_id: github }   # MCP tool
  - native: remember                                  # native builtin
```

`YamlDeepAgent` seeds the MCP refs into `self.config_tool_names` via `_build_tool_key_from_config()` (cache keys like `"github/search_issues"`) and builds the native refs at `register_agent()`; the base `BaseAgent` leaves them empty, so a code agent's MCP tools are only those the user switches on.

At stream time, the run's MCP sessions provide live LangChain tool objects (one session per server the run may use, see [retrieval-and-tools.md § Phase 2](retrieval-and-tools.md)). `attach_tools()` keeps only the ones whose cache key is in `(config_tool_names ∪ user-enabled) − user-disabled` (`_filter_live_tools`; the user's choices, made on the agent's page, arrive on the run config as `tool_config`).

MCP is never required (`MCP_GATEWAY_URL` empty = off; it is the address of the `mcp_gateway` egress proxy in the stack). With MCP off, or a server that can't be reached within `MCP_CONNECT_TIMEOUT_SECONDS`, the run gets no tools from that server and goes ahead with the agent's native and framework tools — so write instructions that still make sense without the MCP tools. Declared MCP refs stay in `agent.yaml`; the Agents tab lists them as unavailable ("MCP is not enabled on this deployment"), and saving such an agent warns. Only catalogue servers can be declared: a `server_id` starting `r-` (a server a user added themselves) is refused at save — switch its tools on in the agent's Tools tab instead. A declared ref is not checked against any catalogue at save; it is resolved when the agent runs, against the run owner's servers, and a tool no server serves is simply absent (`agent_tools_missing`).

### Tool Cache Key Format

| Has `server_id` | Cache key |
| --- | --- |
| Yes | `"{server_id}/{tool_name}"` |
| No | `"{tool_name}"` |

A run's MCP tools carry their key in `tool.metadata["mcp_key"]` (stamped by `utils/mcp_sessions.py`), which `get_tool_cache_key()` reads; a tool without one is keyed by its own name. There are no built-in MCP servers: every server is a row of the bridge's catalogue or a user's registry, not code, and reaches a run only through its MCP access bundle. Note that a tool's model-facing name is not always its key: a user's remote server's tools are named `<prefix>__<tool>`, and a catalogue tool is prefixed the same way only when its name collides with another server's tool or a reserved name.

### Accessing Tools in Agent Code

After `attach_tools()` completes:

```python
self.tools         # List[Any] — LangChain tool objects, filtered and ready
self.tools_names   # List[str] — tool names (for logging, binding to LLMs)
```

A deep agent needs nothing more: `build_deep_agent` passes `self.tools` plus the always-on builtins (`build_auto_attach_tools`) to `create_deep_agent`. A LangGraph agent binds them in `register_agents()` (`self.chat_model(spec).bind_tools(self.tools)`). The tools list is already filtered — do not filter again.

---

## Phase 5 — AG-UI Streaming

### Stream Mode Choice

The `stream_mode` class attribute controls what LangGraph emits:

| Value | Use when |
| --- | --- |
| `"custom"` (default for LangGraph) | Nodes emit events manually via `get_stream_writer()` and the emitter |
| `["messages", "updates", "custom"]` (default for Deep) | Let the normalizer synthesize all events from raw LangGraph chunks; from `custom` it reads only a running command's output and card events |

Custom mode gives full control over every event. Messages+updates mode is automatic but requires the normalizer to correctly classify chunks.

### Emitting Events in Custom Mode

Get the writer inside a node and pass it to every emitter call:

```python
from langgraph.config import get_stream_writer
from harness.agui import AGUIEmitter, send

async def my_node(state, config):
    writer = get_stream_writer()
    thread_id = config["configurable"].get("thread_id", "")
    agui: AGUIEmitter = ...  # threaded in via closure

    # Thinking phase (a thought is three events: its start, content and end)
    send(writer, agui.thinking_start())
    send(writer, agui.thought("Analyzing request..."))
    send(writer, agui.thinking_end())

    # Tool call
    send(writer, [agui.tool_call_start("tc_001", "my_tool"), agui.tool_call_args("tc_001", {"query": "..."}), agui.tool_call_end("tc_001")])
    result = await run_tool(...)
    send(writer, agui.tool_call_result("tc_001", result, thread_id=thread_id))

    # Text response
    send(writer, agui.response_start(thread_id))
    async for chunk in llm.astream(messages):
        send(writer, agui.response_chunk(thread_id, chunk.content))
    send(writer, agui.response_end(thread_id))

    return updated_state
```

**Events, then the writer** — every `AGUIEmitter` method returns its event as a dict (`from harness.agui import AGUIEmitter, send, encode`). Inside a node, `send(writer, events)` writes an event or a list of them as SSE frames; `encode(event)` gives one frame's bytes (tests, batch collection). Writing the dict itself (`writer(agui.thinking_start())`) also works — `BaseAgent.astream` encodes emitter events it finds on the custom stream — but `send` is the form to use (workflow nodes use it too).

### Plan Snapshots

Emit a plan when the agent has a structured task list to show the user:

```python
from harness.agui import PlanItem

send(writer, agui.plan_snapshot(
    items=[
        PlanItem(content="Research topic", status="completed"),
        PlanItem(content="Write summary",  status="in_progress"),
        PlanItem(content="Send email",     status="pending"),
    ],
))
```

In `["messages", "updates"]` mode, a `write_todos` call (a deep agent's planning tool) or a `todos` state update is converted to a `PLAN_SNAPSHOT` event by the normalizer automatically.

### HITL (Human-in-the-Loop)

In `["messages", "updates"]` mode, HITL is handled automatically: any `__interrupt__` in the LangGraph update payload becomes a `HITL_INTERRUPT` custom event. The graph must be compiled with a `checkpointer`:

```python
# LangGraph agents: build() compiles against the checkpointer automatically.
# With a thread_id (the bridge's branch thread; BaseAgent mints a random one
# when run_config is absent) that is the shared durable AsyncPostgresSaver
# (get_checkpointer()); an empty thread_id falls back to an InMemorySaver.
graph.compile(checkpointer=self.memory_saver)

# In a node:
from langgraph.types import interrupt
result = interrupt({"question": "Do you want to proceed?"})
```

In custom stream mode, emit the interrupt manually:

```python
send(writer, agui.hitl_interrupt(
    thread_id=thread_id,
    interrupt={"question": "Approve this action?"},
))
```

#### DeepAgent: gating tools with `interrupt_on`

A deep agent declares its own gates as a `dict[str, bool]` — keys are tool names, values mark them as gated: a code agent's `hitl_gates` class attribute, a declarative agent's spec `hitl:` (`build_deep_agent(interrupt_on=...)` overrides both). LangChain's `HumanInTheLoopMiddleware` then pauses the graph before any gated tool runs and surfaces a `HITLInterruptEvent` with one entry per pending call inside `value.action_requests`.

Example from [`omni_agent/gates.py`](../../magenticx/agents/deep_agents/omni_agent/gates.py) and [`omni_agent/agent.py`](../../magenticx/agents/deep_agents/omni_agent/agent.py):

```python
# gates.py
HITL_GATED_TOOLS: dict[str, bool] = {
    "write_file": True,
    "edit_file": True,
    "execute": True,
    "start_async_task": True,   # every sub-agent hand-off
}

# agent.py
class OmniAgent(DeepAgent):
    # Declared on the class, so the Agents tab can list the gated tools without building the agent.
    hitl_gates = HITL_GATED_TOOLS

    def register_agent(self) -> Any:
        omni = settings.deep_agents.omni
        return self.build_deep_agent(
            model=omni.main_model,
            system_prompt=self.instructions,
            subagents=self.sub_agents,
        )
```

`resolve_interrupt_on` (`harness/tools/gates.py`) merges four layers, lowest priority first, for the main agent and every task node:

| Layer | Source |
| --- | --- |
| 1. builtin defaults | `builtin_hitl_defaults()` — `write_file`, `edit_file`, `execute`, `start_async_task`, `forget`, `create_skill` |
| 2. the agent's own gates | `hitl_gates` / spec `hitl:` (a task node adds its spec's `interrupt_on`) |
| 3. the user's choices | `tool_config.approvals` — may add or clear a gate |
| 4. locked gates | `locked_gates()`; `execute` is forced once more by name |

The UX tools (`ask_user`, `present_artifact`, `write_todos`, `render_chart`, the canvas tools) are then dropped: they never ask. On top of that map, the approval modes (plan 39, `_approval_wiring` → `ApprovalModeMiddleware`) give every tool a per-call rule; the merged map is the decision for a run that got no mode.

`interrupt_on` requires a configured `checkpointer` — without one, the middleware can't pause/resume. `DeepAgent.ensure_built()` binds the durable saver (or a `MemorySaver` for a thread-less run) and `build_deep_agent` passes it.

#### Resume — what the bridge sends, what the middleware expects

When the user approves/rejects, the bridge POSTs `AgentResumeRequest{config, thread_id, decision, reason, value, interrupt_id, decisions, resumes}` to `/agents/{slug}/resume` (`router/inference.py`). The endpoint:

1. Builds a fresh agent (`definition.build(config)`) with `thread_id` forced onto its `run_config`, checks its providers (`428`), and calls `ensure_built()` — binding the shared durable `AsyncPostgresSaver` (`get_checkpointer()` from `harness/checkpointer/store.py`) on the same branch thread the original `/stream` leg wrote. `503` while the checkpointer is not initialized.
2. Calls `agent.compiled.aget_state(agent.run_config)` to read `snapshot.interrupts`; none pending → `409`.
3. Re-teaches the fresh normalizer the task calls still awaiting a result (`seed_pending_tasks`).
4. `build_resume_command` (`utils/hitl_resume.py`) answers each pending interrupt **by id**: `resumes` answers several at once, otherwise the top-level fields answer `interrupt_id` (or the first pending one). An id that is not pending → `409` listing the stale and the pending ids; one interrupt answered twice → `422`. With LangGraph ids the result is `Command(resume={interrupt_id: value, ...})`, even for one interrupt, so a nested sub-agent's later pause never reads another's answer.
5. Opens the run's MCP sessions, attaches their tools, and streams `agent.astream(payload={"messages": []}, command=resume_command)`.

Each interrupt's value is built by the kind of pause:

| Pause | Resume value |
| --- | --- |
| approval gate | `{"decisions": [...]}` — one per pending `action_requests` entry: `decisions` (per action, in order; a count mismatch → `422`) or `decision` repeated for every action |
| `ask_user` | `{"answers": [...], "skipped": bool}` from `value.answers`; `reject` = skipped |

Decision dicts:

- **Approve:** `{"type": "approve"}`. Tool executes. The `reason`/`value` from the bridge are not used — LangChain's `ApproveDecision` has no `message` slot.
- **Reject:** `{"type": "reject", "message": reason or "User rejected this action."}`. The middleware puts a `ToolMessage` ("User rejected the tool call for `<tool>` with reason: …") in place of the tool's result, then **lets the agent loop continue** — reject is non-terminal in LangChain.

#### Durable Postgres checkpointer

Each `/stream` and `/resume` request creates a fresh agent instance (`definition.build(config)`), but they all compile against **one shared process-wide `AsyncPostgresSaver`**, opened by `init_durable_checkpointer()` ([`harness/checkpointer/bootstrap.py`](../../magenticx/agents/harness/checkpointer/bootstrap.py), called from `main._lifespan`) over a long-lived `psycopg_pool.AsyncConnectionPool` and installed via `set_checkpointer()`. [`harness/checkpointer/store.py`](../../magenticx/agents/harness/checkpointer/store.py) is just the accessor: `set_checkpointer()` / `get_checkpointer()` / `has_checkpointer_initialized()`. There is no per-thread cache and no LRU — checkpoints live durably in the `agent_runtime` Postgres database, keyed by `thread_id`. `.setup()` runs once at startup (advisory-locked). At-rest encryption (`EncryptedSerializer`) is enabled in prod by the agent_runtime AES key, which on Dennis exists only KMS-wrapped in `LANGGRAPH_AES_KEY_WRAPPED` (plan 48, unwrapped at boot; `LANGGRAPH_AES_KEY_FILE` / `LANGGRAPH_AES_KEY` are for local dev). The key goes to the serializer directly and is never put in `os.environ`. Both `LangGraphAgent.build()` and `DeepAgent.build()` compile against this shared saver.

**`thread_id` and `run_id` are two distinct ids:**

| Id | Is | Used for |
| --- | --- | --- |
| `run_config.configurable.thread_id` | the **branch-scoped `checkpoint_thread_id`** — durable and **shared across every run on a branch** (a continue resumes the same thread; an edit/retry mints a fresh one) | the LangGraph checkpoint key |
| `context.run_id` | the per-run assistant-message id | the normalizer's AG-UI `message_id` and its in-process `_RUNS` key (which background tasks and interjections it already announced) |

**Copy-on-fork for edit/retry.** A fresh thread does not start empty: the bridge passes `fork_from: {thread_id, checkpoint_id, messages}` in the stream config. `/stream` first copies the branch's files from the source branch (`copy_branch_files`; it also completes a branch the open canvas read before the run got there), then, after `ensure_built()`, seeds the new thread from the parent branch's committed checkpoint via [`harness/checkpointer/fork.py`](../../magenticx/agents/harness/checkpointer/fork.py) `seed_thread_from_checkpoint()` (`aget_state` → `aupdate_state`, plus the branch scratch) — so the new branch inherits the parent's state without mutating it.

**Threads persist; the stream never wipes them.** Durable threads have no TTL and are reaped only on conversation delete (`adelete_thread`) — a re-issued run must keep its committed history. At the end of every `/stream` / `/resume` leg, `emit_checkpoint_committed` sends a terminal `CHECKPOINT_COMMITTED` frame (`thread_id`, `checkpoint_id`; the bridge stores it on the assistant message for the next turn and for forks), and [`utils.release_checkpoint_unless_paused`](../../magenticx/agents/utils/checkpointer.py) probes `compiled.aget_state(run_config).interrupts` (async, since the saver is async) and **only drops the normalizer's run memory** (`release_run_memory(run_id)`) when not paused — it **never deletes the Postgres checkpoint**.

---

## Phase 6 — Agent Registration and Discovery

No manual registration is required. `_build_registry()` (`utils/agents.py`) runs at module load time and populates `AGENT_REGISTRY`:

```mermaid
flowchart TD
    A["agents service starts"] --> B["_discover_python_agents():<br/>dir(langgraph_agents), dir(deep_agents)"]
    B --> E{"class, subclass of<br/>LangGraphAgent / DeepAgent,<br/>non-empty name?"}
    E -->|No| F["skip"]
    E -->|Yes| I["AgentDefinition(slug, cls, manifest=cls.manifest())"]
    I --> Y["_scan_yaml_agents(MAGENTICX_GLOBAL_ROOT):<br/>agents/{slug}/agent.yaml — same slug overrides"]
    Y --> G{"slug in<br/>DISABLED_AGENT_SLUGS?"}
    G -->|Yes| H["drop (INFO agent_registration_skipped)"]
    G -->|No| J["AGENT_REGISTRY[slug]"]
```

**Import requirement** — the agent class must be an attribute of the `langgraph_agents` or `deep_agents` package (imported in its `__init__.py`). If it is not imported there, it is not discovered.

**User-authored agents** are never in `AGENT_REGISTRY`: `resolve_agent_definition(slug, owner_user_id)` reads them from `agent_runtime` per request (memoised by `(user_id, slug)` and `updated_at`), so a user's slug can never shadow a platform agent.

**Hidden agents** (plan 50 R10) — `hidden = True` on the class puts `hidden: true` in the manifest. The bridge never lists such an agent; it runs only through the slash command that names it (`kind: agent`, `agent: <slug>` in `COMMAND.md`) or on a reply to one of its answers. One ships: Deep Research (`deep_agents/deep_research/`), a `DeepAgent` subclass whose `register_agent()` calls langchain's `create_agent` directly (no `build_deep_agent`, so it has only the tools and middleware it lists) with `BuildBudgetMiddleware`. Code under `harness/` that needs an agent lookup imports `harness/agent_registry/lookup.py`, never `utils.agents` (an import cycle: every deep agent needs the workflow engine, which needs the lookup).

**Disabling agents** — set `DISABLED_AGENT_SLUGS=my-agent,other-agent` in the environment. Slugs are case-insensitive. Disabled agents do not appear in `GET /agents` and return `404` from the stream endpoint.

**Duplicate slugs** — if two classes have the same `name`, the one discovered last wins (`deep_agents` is scanned after `langgraph_agents`, attributes in `dir()` order) and nothing is logged. A YAML agent with a Python agent's slug replaces it, with an INFO `agent_yaml_overrides_python`. Slugs must be unique across both packages.

---

## Phase 7 — Lifecycle and Build Caching

Both families build through `ensure_built()`, called by `astream()` (and first by `/resume`, which reads the paused state before streaming). It is idempotent: the compiled runnable is kept on the instance (`self.graph` / `self.agent`, both exposed as `compiled`), and `reset_build()` — run when `attach_tools()` adds tools — drops it so the next call rebuilds on the same checkpointer. The agent instance is created fresh per request (one `definition.build(config)` per stream or resume request), so nothing is cached across requests.

### LangGraph Build Sequence

```mermaid
flowchart TD
    A["ensure_built()"] --> D["memory_saver = get_checkpointer() when the run has a thread_id"]
    D --> B{graph is None?}
    B -->|No| C["skip build — graph already compiled"]
    B -->|Yes| S["memory_saver still None → InMemorySaver()"]
    S --> E["register_agents_and_nodes()"]
    E --> F{"self.state and self.nodes<br/>both None?"}
    F -->|No| G["graph = StateGraph(self.state)<br/>register_graph_nodes(graph)<br/>register_graph_edges(graph)<br/>graph.compile(checkpointer=memory_saver)"]
    F -->|Yes| H["graph = self.agents (direct runnable, no StateGraph)"]
    G & H --> C
```

When both `self.state` and `self.nodes` are `None`, `self.agents` is used as the runnable directly (e.g., a pre-compiled LangGraph agent or a LangChain runnable).

### Deep Agent Build Sequence

```mermaid
flowchart TD
    A["ensure_built()"] --> K["checkpointer = get_checkpointer() when the run has a thread_id"]
    K --> B{agent is None?}
    B -->|No| C["skip build"]
    B -->|Yes| P["_probe_canvas_documents()"]
    P --> M["checkpointer still None → MemorySaver()"]
    M --> D["load_skills()"]
    D --> F["load_agent_md()"]
    F --> G["register_subagents()"]
    G --> H["register_agent() → build_deep_agent()"]
    H --> C
```

Each lifecycle hook runs once per build. Exceptions in `register_agent()` propagate to `astream()`, which encodes them as `RUN_ERROR` SSE frames.

---

## Sharp Edges and Behavioral Notes

- **One instance per request, no pooling.** `definition.build(config)` is called inside the stream endpoint for every inference request. State on `self` is ephemeral. Do not use class-level mutable state as a substitute for instance state — it is shared across all concurrent requests.

- **Errors before the stream are HTTP; errors in it are SSE.** An unknown agent is `404`, an agent that fails to construct is `400`, a model provider without a key is `428` — all before streaming. `ensure_built()` runs inside the stream generator, so if `register_agent()` raises, the error surfaces as a `RUN_ERROR` SSE frame after the stream starts; the HTTP response is `200 OK`.

- **`self.tools` is empty until `attach_tools()` is called.** On `/stream`, `attach_tools()` runs before the build, so `register_agent()` and `register_agents()` see the fully populated `self.tools` list. On `/resume` the agent is built first (to read the paused state) and the tools arrive after; `reset_build()` makes `astream()` rebuild with them. Do not access `self.tools` in `__init__` or class-level code — it will be empty.

- **`run_config.configurable.thread_id` is the branch-scoped checkpoint key, not the run id.** The bridge sends a durable **`checkpoint_thread_id`** that is shared by every run on a branch, so HITL resume rehydrates the same paused state and a continue resumes the branch's prior turns. Edit/retry mint a fresh thread (seeded copy-on-fork). If a custom client omits `run_config`, `BaseAgent` mints a random `thread_id`: the run checkpoints durably on a thread no later run resumes. Only an empty `thread_id` gets an in-memory saver. The per-run identity the normalizer needs (AG-UI `message_id`, its run memory) comes from a separate `context.run_id`, **not** from `thread_id`.

- **The normalizer keys AG-UI ids on `run_id`, not the checkpoint `thread_id`.** `AGUIStreamNormalizer` takes the per-run `run_id` (the assistant message id; the `thread_id` when the context has none) at construction and uses it for the `message_id` it stamps on text events and as the `_RUNS` key. The checkpoint `thread_id` is shared across a branch's runs, so it would be the wrong key for per-run AG-UI identity.

- **`stream_mode="custom"` bypasses the normalizer for what a node writes as events.** In custom mode, `astream()` forwards str/bytes chunks directly as SSE and encodes emitter events (`is_agui_events`). Anything else a node writes is handed to the normalizer, which reads a dict as an `updates` payload — write only events or encoded bytes. A node's return value is state, never streamed.

- **Reserved tool names are checked by name only, not by server.** `strip_reserved_names` matches on `tool.name` (case-insensitive). If an MCP server provides a tool named `ls` under any server ID, it is excluded.

- **A code agent's package is never mounted.** Its instructions are a string, and `reference_dir` / `default_skills_dir` are `None` unless it overrides them; a package directory holds source, which must never be readable from a run.

- **Nothing a run writes reaches the container's disk.** The default route is the branch scratch rows (or the sandbox backend), every other writable route is `agent_runtime` rows, and the `FilesystemBackend` mounts (`/platform_skills/`, a platform agent's `/default_skills/` and `/reference/`) are `virtual_mode=True` and write-denied.

- **Tool errors don't kill a deep-agent run.** `build_deep_agent` guarantees `ToolErrorMiddleware` (`harness/middlewares/tool_error.py`) on the main agent (`_ensure_platform_middleware`, whatever `default_middleware` returns) and on every background task's node (`_build_task_node`). A tool that raises is caught and returned as a `ToolMessage(status="error")`, so the model can recover and the run continues; it surfaces as a `TOOL_CALL_RESULT` with `error: true` (a failed tool step in the UI) instead of a `RUN_ERROR`. `GraphBubbleUp` (an approval pause) is not caught. Like the lockdown, this is centralized in the base — never wire it per-agent.

- **The deep-agent workspace lockdown lives in the base class, not per-agent.** `workspace_write_deny(include_reference=..., include_default_skills=..., include_platform_skills=...)` (in `harness/filesystem/workspace.py`) plus the slash command's `command_permissions` give the `FilesystemPermission` rules, which ride our filesystem middleware (`ensure_planning_and_filesystem` → `PlatformFilesystemMiddleware`, `harness/filesystem/middleware.py`) on the main agent and every task node — never `create_deep_agent(permissions=...)`, and never a concrete agent's `__init__`. The rules write-deny the user's skills (`/skills/`), the deepagents-managed offload mounts (`/large_tool_results/`, `/conversation_history/`), user uploads (`/conversation/input/`), and — when mounted — `/reference/`, `/default_skills/` and `/platform_skills/`; reads stay open everywhere (a read-deny would block the agent from reading offloaded tool results). Each conditional rule derives from the same flag as its mount. These are tool-level rules, so the library's automatic offload (which writes through the backend directly, not the `write_file`/`edit_file` tools) is unaffected. deepagents 0.7 would refuse rules outside the mounted routes once the default backend can execute; `PlatformFilesystemMiddleware` keeps the rules without that check, because `execute` is a locked approval gate and runs in the separate sandbox runner, which gets the conversation's `input/` read-only and writes back only `output/`. The same middleware offers the 0.6.x tool set (no `delete`) and an uncapped `grep`.

- **Duplicate `name` values silently overwrite.** `_discover_python_agents()` scans `langgraph_agents`, then `deep_agents`, each in `dir()` order. If two code agents share a slug, only the last one found is reachable, and the service logs nothing.

---

## Checklist: New Agent

**LangGraph agent:**

- [ ] Subclass `LangGraphAgent` with unique `name`, `label`, `description`, `icon`
- [ ] Assign `self.state` in `__init__`
- [ ] Implement `register_agents()` — build LLM chains with `self.chat_model(spec)` and **return** them (stored on `self.agents`)
- [ ] Implement `register_nodes()` — build node callables and **return** them (stored on `self.nodes`)
- [ ] Implement `register_graph_nodes()` — `graph.add_node()` for each node, return the graph
- [ ] Implement `register_graph_edges()` — `graph.add_edge()` / `graph.add_conditional_edges()`, return the graph
- [ ] Nodes use `get_stream_writer()` and emit via `self.agui_emitter` + `send`
- [ ] Class imported in `langgraph_agents/__init__.py`

**Deep agent (code):**

- [ ] Subclass `DeepAgent` with unique `name`, `label`, `description`, `icon`
- [ ] Set `instructions`, `hitl_gates` and `main_model_spec()`
- [ ] Implement `register_subagents()` returning spec dicts (`SubAgent(...)` / `subagent(...)`) (optional)
- [ ] Implement `register_agent()` calling `self.build_deep_agent(...)`, never `create_deep_agent` directly
- [ ] Class imported in `deep_agents/__init__.py`

**Both:**

- [ ] Verify slug is unique across all agents
- [ ] Name models by spec and build them on the run's keys — never `init_chat_model`
- [ ] Check that any needed MCP tool names are not prebuilt tool names (`BUILTIN_TOOLS`)
- [ ] Confirm the `icon` value resolves in the UI's icon registry

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Base agent class | [magenticx/agents/harness/abstractions/base_agent.py](../../magenticx/agents/harness/abstractions/base_agent.py) | `BaseAgent`, `attach_tools()`, `_validate_config()`, `_encode_run_error()` |
| LangGraph agent base | [magenticx/agents/harness/abstractions/langgraph_agent.py](../../magenticx/agents/harness/abstractions/langgraph_agent.py) | `LangGraphAgent`, `build()`, `astream()`, abstract method list |
| Deep agent base | [magenticx/agents/harness/abstractions/deep_agent/agent.py](../../magenticx/agents/harness/abstractions/deep_agent/agent.py) | `DeepAgent` (assembled from the mixins below), run facts, model slots, `register_subagents()` / `register_agent()`, `ensure_built()` |
| Deep agent graph build | [deep_agent/build.py](../../magenticx/agents/harness/abstractions/deep_agent/build.py) | `build_deep_agent()`, `_build_task_node()` — the only `create_deep_agent` call |
| Deep agent mounts + assets | [deep_agent/mounts.py](../../magenticx/agents/harness/abstractions/deep_agent/mounts.py) | `_build_composite_backend()` (delegates to workspace), `conversation_files`, `reference_*`, `load_skills()`, `load_agent_md()` |
| Deep agent middleware | [deep_agent/middleware.py](../../magenticx/agents/harness/abstractions/deep_agent/middleware.py) | `default_middleware()`, `_ensure_platform_middleware()`, `_run_middleware()`, `ensure_planning_and_filesystem()`, `bind_prompt_layout()` |
| Deep agent tools + approvals | [deep_agent/tools.py](../../magenticx/agents/harness/abstractions/deep_agent/tools.py) | `_builtin_tools()`, `_apply_live_tools()`, `_approval_wiring()`, `_subagent_gates()`, `unique_by_name()`, `without_ask_user()` |
| Deep agent prompt + clock | [deep_agent/prompt.py](../../magenticx/agents/harness/abstractions/deep_agent/prompt.py) | `prompt_context()`, `astream()` (the `<context>` line) |
| Deep agent task identity | [deep_agent/tasks.py](../../magenticx/agents/harness/abstractions/deep_agent/tasks.py) | `_has_task_identity()`, `definition_fingerprint()`, `_launch_token()`, `_task_middleware()` |
| Declarative deep agent | [magenticx/agents/harness/abstractions/yaml_agent.py](../../magenticx/agents/harness/abstractions/yaml_agent.py) + [agent_spec.py](../../magenticx/agents/harness/abstractions/agent_spec.py) | `YamlDeepAgent`, `AgentSpec`, `MAX_SUBAGENT_DEPTH` |
| Models | [magenticx/agents/harness/models/](../../magenticx/agents/harness/models/) | `factory.build_chat_model()`, `slots.py` (`ModelSlot`, `parse_model_overrides`), `catalog.py`, `errors.py` (`ProviderKeyMissing`) |
| Prebuilt tools + approval gates | [magenticx/agents/harness/tools/builtins.py](../../magenticx/agents/harness/tools/builtins.py), [gates.py](../../magenticx/agents/harness/tools/gates.py), [approval_policy.py](../../magenticx/agents/harness/tools/approval_policy.py) | `BUILTIN_TOOLS`, `resolve_interrupt_on()`, `strip_reserved_names()`, `ApprovalModeMiddleware` |
| Filesystem layout (global plane) | [magenticx/agents/harness/filesystem/layout.py](../../magenticx/agents/harness/filesystem/layout.py) | `global_agent_dir()`, `global_skills_root()`, `safe_segment()` — the only paths left on disk |
| Filesystem workspace (mounts + permissions) | [magenticx/agents/harness/filesystem/workspace.py](../../magenticx/agents/harness/filesystem/workspace.py) | `build_workspace_backend()` (CompositeBackend route map, incl. the optional read-only `/reference/` definition mount), `workspace_write_deny()`, sandbox-execution guard (`SANDBOX_EXECUTION_ENABLED`, fail-closed) |
| Filesystem middleware | [magenticx/agents/harness/filesystem/middleware.py](../../magenticx/agents/harness/filesystem/middleware.py) | `PlatformFilesystemMiddleware`, `filesystem_middleware()` — the write-deny rules, no `delete` |
| Conversation files | [magenticx/agents/harness/conversation_files/](../../magenticx/agents/harness/conversation_files/) | `ConversationFilesBackend` behind `/conversation/`, `/large_tool_results/`, `/conversation_history/`; `/conversation/input/` read from the bridge. Files live as long as their conversation — no TTL (plan 36) |
| Memory store (rows + the `/memories/` view) | [magenticx/agents/harness/memory/store.py](../../magenticx/agents/harness/memory/store.py), [index.py](../../magenticx/agents/harness/memory/index.py) | `AgentMemoryStore` (`upsert()`, `list_pair()`, `read_entry()`, `delete_entry()`), `build_index()`, `index_line()` |
| Memory inspector endpoints | [magenticx/agents/router/memories.py](../../magenticx/agents/router/memories.py) → bridge [magenticx/dialogue_bridge/router/agents/memories.py](../../magenticx/dialogue_bridge/router/agents/memories.py) (`/v1/memories`) → UI [AgentMemory.tsx](../../magenticx/agentic_ui/src/features/agents/components/detail/AgentMemory.tsx) + [useMemories.ts](../../magenticx/agentic_ui/src/features/agents/hooks/useMemories.ts) | list / preview / delete a (user, agent)'s memories |
| Agent middleware | [magenticx/agents/harness/middlewares/](../../magenticx/agents/harness/middlewares/) | `tool_error.py`, `tool_metrics.py`, `rate_limit.py`, `sources.py`, `tool_images.py`, `steering.py`, `first_token.py`, `usage_metrics.py`, `execute_stream.py`, `live_pages.py`, `stale_thinking.py`, `build_budget.py`, `summarization.py` (`ConfigurableSummarizationMiddleware`, `build_summarization_middleware()`, `exclude_stock_summarization()`) |
| Native tools | [magenticx/agents/harness/tools/](../../magenticx/agents/harness/tools/) | `registry.py` (`build_auto_attach_tools()`, the always-on builtins), one folder per tool: `remember/`, `forget/`, `memory_search/` (`search_past_conversations`), `ask_user/`, `view_image/`, … |
| Summarization settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `SummarizationSettings` — `SUMMARIZATION_TRIGGER_FRACTION`, `SUMMARIZATION_KEEP_FRACTION`, `SUMMARIZATION_TRIGGER_TOKENS`, `SUMMARIZATION_KEEP_MESSAGES`, `SUMMARIZATION_MANUAL_MIN_FRACTION` |
| Durable checkpointer accessor | [magenticx/agents/harness/checkpointer/store.py](../../magenticx/agents/harness/checkpointer/store.py) | `set_checkpointer()`, `get_checkpointer()`, `has_checkpointer_initialized()` |
| Copy-on-fork seeding | [magenticx/agents/harness/checkpointer/fork.py](../../magenticx/agents/harness/checkpointer/fork.py) | `seed_thread_from_checkpoint()` |
| Checkpointer lifespan + setup | [magenticx/agents/harness/checkpointer/bootstrap.py](../../magenticx/agents/harness/checkpointer/bootstrap.py) | `init_durable_checkpointer()` (called from `main._lifespan`) — pool open, `set_checkpointer`, advisory-locked `.setup()` |
| Checkpointer settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `CheckpointerSettings` — `AGENT_RUNTIME_DATABASE_URL`, `LANGGRAPH_STRICT_MSGPACK`, `LANGGRAPH_AES_KEY_WRAPPED` / `LANGGRAPH_AES_KEY_FILE` |
| End of a stream leg | [magenticx/agents/utils/checkpointer.py](../../magenticx/agents/utils/checkpointer.py) | `release_checkpoint_unless_paused()` (normalizer run memory only; never deletes Postgres), `emit_checkpoint_committed()` |
| Agent discovery | [magenticx/agents/utils/agents.py](../../magenticx/agents/utils/agents.py) | `_discover_python_agents()`, `_scan_yaml_agents()`, `_build_registry()`, `AGENT_REGISTRY`, `resolve_agent_definition()` |
| Agent definition | [magenticx/agents/schema/catalog.py](../../magenticx/agents/schema/catalog.py) | `AgentDefinition` — `build(config)` (`factory` or `cls`) |
| Tool cache key logic | [magenticx/agents/utils/mcp_tools.py](../../magenticx/agents/utils/mcp_tools.py) | `build_tool_cache_key()`, `get_tool_cache_key()` |
| Per-run MCP sessions | [magenticx/agents/utils/mcp_sessions.py](../../magenticx/agents/utils/mcp_sessions.py) | `open_mcp_sessions()`, `McpRunTools`, `META_KEY` / `META_SERVER` / `META_KIND` / `META_WEB_SEARCH` / `META_RULE`, `is_guarded()` |
| AG-UI event emitter | [magenticx/agents/harness/agui/emitter.py](../../magenticx/agents/harness/agui/emitter.py) | `AGUIEmitter` — all emit methods |
| AG-UI normalizer | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `AGUIStreamNormalizer.handle_chunk()` |
| Custom event types | [magenticx/agents/harness/agui/events.py](../../magenticx/agents/harness/agui/events.py) | `PlanItem`, `PlanSnapshot`, `HITLInterruptEvent`, `TaskLaunchedEvent`, `TaskSettledInlineEvent`, `TokenUsageEvent`, `ToolUsageEvent`, `CheckpointCommittedEvent` |
| Stream + resume endpoints | [magenticx/agents/router/inference.py](../../magenticx/agents/router/inference.py) | `POST /agents/{slug}/stream`, `POST /agents/{slug}/resume`, `POST /agents/{slug}/compact` |
| Resume command | [magenticx/agents/utils/hitl_resume.py](../../magenticx/agents/utils/hitl_resume.py) | `build_resume_command()`, `approval_resume()`, `ask_user_resume()` |
| Agent settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `AgentRegistrySettings.disabled_agent_slugs`, `McpSettings`, `OmniDeepAgentSettings` (`OMNI_*_MODEL`) |
| LangGraph agent package | [magenticx/agents/langgraph_agents/\_\_init\_\_.py](../../magenticx/agents/langgraph_agents/__init__.py) | the classes imported here are discovered (none today) |
| Deep agent package | [magenticx/agents/deep_agents/\_\_init\_\_.py](../../magenticx/agents/deep_agents/__init__.py) | the classes imported here are discovered (`OmniAgent`, and the hidden `DeepResearchAgent`, `WorkflowBuilderAgent`) |

---

## Where a user-authored agent lives

A custom agent is split across two databases, by who reads which half:

| Part | Home | Read by |
| --- | --- | --- |
| Catalog row — id, slug, name, icon, `owner_user_id`, `is_active` | `chat_db.agents` | the **bridge**, on every page load; `conversations.agent_id` points at it |
| Definition — spec, `AGENT.md`, `subagents/*.md`, reference files | `agent_runtime.agent_definitions` + `agent_definition_files` | the **agents service**, on every run |

Nothing is on the volume.

### How the runtime tells them apart

`YamlDeepAgent` serves both kinds of declarative agent and distinguishes them
**explicitly**, with `owner_user_id`:

- `None` → a **platform** agent. Its folder ships in the image, so `source_dir`
  is set, prompts are read off disk, and `/reference/` is a `FilesystemBackend`.
- set → a **user-authored** agent. Its files arrive already loaded as
  `definition_files`, prompts resolve against that map, and `/reference/` is a
  `StoreBackend` namespaced `(user_id, agent_slug)`. A trial of an unsaved
  draft (plan 40) serves the draft's own files instead.

Ownership is never inferred from a path: it decides whether tier ① skills come
from a folder or from the pool, so a moved directory must not be able to change
an agent's skill resolution.

Two consequences worth knowing:

- **`__init__` does no I/O.** The loader fetches the spec and its files together
  in one call, which is what lets construction stay synchronous while the
  definition sits behind an async store. `resolve_agent_definition` is async in
  turn; the platform branch is an in-memory dict hit.
- **The definition cache keys on `updated_at`.** A save moves the timestamp, so
  an edit invalidates the cached agent naturally.

### Saving

`write_user_agent` persists the spec and every file in **one transaction**, so
there is no window where a spec's `prompt:` points at a file that has not been
written yet — an agent that lists in the UI and fails the moment you run it.

`agent.yaml` is never stored. It is rendered from the spec on demand
(`render_agent_yaml`, the export), so what runs is exactly what passed
validation. An imported one is parsed into a spec (`parse_agent_yaml`); one
among a definition's files is rejected.
