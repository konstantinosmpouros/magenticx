# Agent Development Guide

The platform supports two agent patterns: **LangGraph agents** (explicit graph-based workflows with state machines, nodes, and edges) and **Deep agents** (autonomous agents with convention-based asset discovery, sub-agent delegation, and a persistent filesystem). Both inherit from `BaseAgent`, which handles configuration validation, tool filtering, manifest generation, and error encoding. Every agent is discovered automatically at startup — no manual registration is required.

---

## Services Involved

```mermaid
flowchart LR
    Registry["AGENT_REGISTRY<br/>(populated at startup)"]
    Stream["POST /agents/{slug}/stream"]
    MCP["MCP servers (optional)<br/>one session each, via mcp_gateway"]
    Agent["Agent instance<br/>(LangGraph or Deep)"]
    Norm["AGUIStreamNormalizer"]
    Bridge["dialogue_bridge"]

    Registry -->|"definition.cls(config)"| Agent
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
    participant Registry as AGENT_REGISTRY
    participant MCP as MCP servers (via mcp_gateway)
    participant Agent
    participant Norm as AGUIStreamNormalizer

    Bridge->>EP: POST {messages, config, mcp_access}
    EP->>Registry: lookup definition by slug
    Registry-->>EP: AgentDefinition {cls, manifest}
    EP->>EP: agent = cls(config=config)
    Note over EP,Agent: _validate_config: tools, run_config, context

    EP->>EP: take_mcp_access() — the bundle out of the request
    alt MCP on
        EP->>MCP: open_mcp_sessions(bundle) — one session per server, in parallel
        MCP-->>EP: each server's tools (a failed server costs only its own)
    else MCP off (MCP_GATEWAY_URL empty)
        Note over EP: no tools, no connection — the run goes on with the agent's own tools
    end
    EP->>Agent: attach_tools(mcp_tools.tools)
    Note over Agent: filter by config_tool_names, exclude reserved

    EP->>Agent: astream({messages})
    Agent->>Agent: build() — compile graph / init agent (first call only)
    Agent-->>Norm: raw LangGraph chunks
    Norm-->>EP: AG-UI SSE bytes
    EP-->>Bridge: stream bytes
```

---

## Phase 1 — BaseAgent: The Shared Foundation

Every agent subclasses `BaseAgent`. It provides four responsibilities that subclasses inherit and must not override:

### Class-Level Identity Attributes

```python
class MyAgent(LangGraphAgent):  # or DeepAgent
    name        = "my-agent"          # slug — URL routing, registry key
    agent_id    = "my-agent"          # ID in UI manifest
    label       = "My Agent"          # Human-readable display name
    version     = "1.0.0"             # Semver string
    type        = "langgraph agent"   # Set automatically by base class
    description = "Does X and Y"      # Shown in agent picker
    icon        = "BrainCircuit"      # UI icon name (Lucide icon)
```

`name` is the only field that must be unique across all agents — it is the key used for URL routing (`/agents/{name}/stream`) and registry lookup.

### Configuration Validation

When the agents service instantiates an agent, it passes the `config` dict from the inference request. `_validate_config()` normalizes and validates three keys:

| Key | Required | Shape | Notes |
| --- | --- | --- | --- |
| `tools` | No | `[{tool_name: str, server_id?: str}]` | Empty list if no tools selected |
| `run_config` | No | `{configurable?: {thread_id: str, ...}}` | Used as LangGraph config |
| `context` | **Yes** | `{user_id: str, conversation_id: str}` | Both must be non-empty strings |

After validation, these are available as:

```python
self.config_tools       # raw tool selector list
self.config_tool_names  # normalized cache keys ["server_id/tool_name", ...]
self.run_config         # passed to graph.astream(..., config=self.run_config)
self.context            # {"user_id": "...", "conversation_id": "..."}
```

### Tool Attachment

`attach_tools(live_tools)` is called once per request after the run's MCP sessions open (`open_mcp_sessions(bundle)`, one per server of the run's MCP access bundle; an empty list when MCP is off, and a server that can't be reached costs only its own tools — the run is never failed for lack of MCP):

1. `_filter_live_tools(live_tools)` — keeps only tools whose cache key is in `self.config_tool_names`. Logs a WARNING (`agent_tools_missing`) for any configured key that has no matching live tool — unless MCP is off on the deployment, where it returns `[]` with one INFO `agent_tools_mcp_disabled` instead.
2. `_apply_live_tools(filtered)` — extends `self.tools`, updates `self.tools_names`, and records which of them are web search tools for `is_web_search_tool(name)` (per run, read from `tool.metadata["mcp_web_search"]`: the tool's MCP server is flagged `web_search`). Only those tools' results are cited (`SourcesMiddleware`, the citations prompt).

After `attach_tools()`, `self.tools` is the list of LangChain tool objects to pass to LLMs or agent factories.

### Manifest and Error Encoding

`manifest()` returns the dict served by `GET /agents`. `_encode_run_error(exc)` produces a well-formed SSE `RUN_ERROR` frame from any exception — it is called automatically by `astream()` on unhandled exceptions and should not be called manually.

---

## Phase 2 — Building a LangGraph Agent

A LangGraph agent expresses its logic as a directed graph: nodes do work, edges control flow, and a compiled graph drives execution. Use this pattern when the workflow has a known, bounded structure.

No LangGraph agent ships today: the three platform ones (HR policies, Orthodox, Retail) were deleted by plan 47. The abstraction stays — `harness/abstractions/langgraph_agent.py`, the empty `langgraph_agents/` discovery package and `utils/agents.py` — and a test pins that a subclass is discovered and builds its model through `build_chat_model`. A new one goes in `langgraph_agents/<agent_name>/` as below.

### Step-by-Step

#### 1. Create the module

```text
magenticx/agents/langgraph_agents/my_agent/
    __init__.py       ← agent class (exported here)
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

The state type is assigned to `self.state` in `__init__` — the base class uses it to decide whether to wrap the agent in a `StateGraph` or use it directly.

#### 3. Define the agent class

```python
# __init__.py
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

    def register_agents(self) -> None:
        # Models on the run's own provider keys (plan 47): pass the builder, never a key.
        self.agents = build_my_agents(tools=self.tools, chat_model=self.chat_model)

    def register_nodes(self) -> None:
        self.nodes = build_my_nodes(
            agents=self.agents,
            agui=self.agui_emitter,
        )

    def register_graph_nodes(self, graph: StateGraph) -> StateGraph:
        graph.add_node("router",   self.nodes.router)
        graph.add_node("generate", self.nodes.generate)
        return graph

    def register_graph_edges(self, graph: StateGraph) -> StateGraph:
        graph.add_edge(START, "router")
        graph.add_conditional_edges(
            "router",
            self.nodes.route_decision,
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
from langgraph.config import get_stream_writer
from dataclasses import dataclass
from typing import Any
from harness.protocols.agui import AGUIEmitter

@dataclass
class MyNodes:
    generate_chain: Any
    agui: AGUIEmitter

async def _generate(state: MyAgentState, config) -> dict:
    writer = get_stream_writer()
    thread_id = config["configurable"].get("thread_id", "")

    send(writer, self.agui.thinking_start())
    send(writer, self.agui.thought("Planning response..."))
    send(writer, self.agui.thinking_end())

    send(writer, self.agui.response_start(thread_id))
    async for chunk in self.generate_chain.astream(state.messages):
        send(writer, self.agui.response_chunk(thread_id, chunk.content))
    send(writer, self.agui.response_end(thread_id))

    return {"messages": [chunk]}

def build_my_nodes(agents, agui: AGUIEmitter) -> MyNodes:
    nodes = MyNodes(generate_chain=agents.generate_chain, agui=agui)
    nodes.generate = lambda s, c: _generate.__get__(nodes)(s, c)
    return nodes
```

`stream_mode = "custom"` is the default for `LangGraphAgent`. In this mode, bytes yielded from nodes via the writer are forwarded directly as SSE — the normalizer is not used. If you want full AG-UI normalization (tool calls, sub-agents, thinking from LLM introspection), set:

```python
stream_mode = ["messages", "updates"]
```

and let the normalizer handle all event synthesis from the raw LangGraph chunk stream.

#### 5. Export the class

```python
# magenticx/agents/langgraph_agents/__init__.py
from .my_agent import MyAgent

__all__ = ["MyAgent", ...]
```

The `_discover_agents()` function scans `__all__` in this module. The agent appears in `GET /agents` and is routable at `POST /agents/my-agent/stream` immediately.

---

## Phase 3 — Building a Deep Agent

A Deep agent uses the `deepagents` library's autonomous agent factory. The platform provides lifecycle hooks for asset discovery (AGENT.md instructions, skills, memory) and sub-agent registration. Use this pattern for open-ended, multi-step tasks where the agent decides its own plan.

### Implementation Steps

#### 1. Create the agent module

```text
magenticx/agents/deep_agents/my_deep_agent/
    __init__.py       ← agent class (exported here)
    AGENT.md          ← system prompt / behavioral instructions (auto-discovered)
    skills/           ← skill subdirectories (auto-discovered)
        web_search/
            SKILL.md
```

#### 2. Define the agent class

```python
# __init__.py
from harness.abstractions import DeepAgent

MODEL = "openai:gpt-6-luna"   # a default the user can change per slot (plan 47 §3.5)

class MyDeepAgent(DeepAgent):
    name        = "my-deep-agent"
    agent_id    = "my-deep-agent"
    label       = "My Deep Agent"
    version     = "1.0.0"
    description = "Autonomous agent for complex multi-step tasks"
    icon        = "BrainCircuit"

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

`register_agent()` is the only required override. All other hooks are optional with sensible defaults. Always go through `build_deep_agent`: it injects the workspace backend, memory, skills, the platform middleware, the approval gates — and the model.

##### Models: always on the user's own key (plan 47)

There is no platform model key. Every model a run uses is built by `harness/models/factory.py::build_chat_model(spec, credentials)` on the keys the bridge sent for that run (`X-Provider-Credentials`, captured as `self.credentials` when the agent is constructed):

- **Name models by spec** (`openai:…`, `anthropic:…`, `google:…`, `xai:…`, `endpoint:<id>:…`) and let `build_deep_agent` build them — the main model, every sub-agent's `model`, the summarizer. Anywhere else, call `self.chat_model(spec)`. **Never** pass a spec to `init_chat_model` or `create_deep_agent` yourself: a string resolved by LangChain reads a provider key from the environment (a shared key that no container has) and skips the catalogue.
- **What a model can do comes from the model catalogue** (`harness/models/catalog.py`): its window (set as the instance's `profile`, read by compaction and usage), whether it reasons (OpenAI reasoning summaries), its effort levels. Nobody lists models by hand; `MODEL_OVERRIDES` corrects a fact or hides a model.
- **The user may change any slot**: `main` and each sub-agent path (`researcher`, `researcher/checker`) arrive as `model_overrides` in the run context and are applied by `build_deep_agent`; a sub-agent that declares no `model` follows the one above it. `GET /agents/{user_id}/{slug}/model-slots` lists the slots with their defaults.
- **No key, no run**: a provider the run has no key for raises `ProviderKeyMissing` (`/stream` answers `428` before starting); a key the provider refuses ends the stream with `RUN_ERROR` `code: provider_key_invalid` + `provider`. Nothing ever falls back to another provider.

#### 3. Write AGENT.md

`AGENT.md` (or a code agent's `instructions`) leads the system prompt; the platform sections follow it (see [§ System-prompt composition](#system-prompt-composition)). Write only what is specific to this agent — its job, its scope, how its sub-agents divide the work, its quality bar. The platform already states the workspace, presenting files, when to make a document, and the default working method (goal, when to ask, effort, tools, checks, stopping); repeating them only lets the two copies drift. Name sub-agents by their names, never a delegation verb, and name no tool the agent may not have:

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

Distinct from the static instructions above, each agent keeps **long-term memory scoped per (user, agent)** — one agent's memory never bleeds into another's. It follows the skills progressive-disclosure shape:

```text
<user_root>/agents/<slug>/memory/
  AGENTS.md            ← index: one summary line per memory (always-on context)
  entries/<name>.yml   ← full detail, read on demand
```

`load_agent_md()` returns `["/memories/AGENTS.md"]` (resolved through the CompositeBackend), passed to `create_deep_agent(memory=...)`, so only the compact index is injected; the agent `read_file`s an `entries/<name>.yml` when a summary looks relevant. The agent writes memory with the built-in **`remember`** tool (`name` + `summary` + `content` → writes the yml atomically and upserts the matching index line; idempotent by name). yml entries carry `created_at`/`updated_at`/`source_conversation_id` for future provenance work.

Memory is **toggleable per run** via the user's `use_memory` preference (default on), which `BaseAgent.__init__` parses into `self.use_memory`. When off: `load_agent_md()` returns `[]`, `_build_composite_backend()` drops the `/memories/` mount, **and** the `remember` tool isn't attached — the agent runs with no persistent memory, no code change. The separate `search_past_conversations` recall tool (pgvector) is gated independently by `search_past_convs`. A `remember` made mid-conversation lands on disk immediately but is injected as context on the *next* conversation (the index is read at build time). See [user-preferences](../flows/user-preferences.md#agent-memory).

The user inspects and corrects this memory in the **Memory** section of the agent's own page: see its saved memories (name-sorted), click to preview content, and delete one. The agent owns *writes* (the `remember` tool); the user only reads + deletes. The read/delete operations live in `harness/memory/store.py` (`list_memories` / `read_memory` / `delete_memory` — delete drops both the `entries/<name>.yml` and its `AGENTS.md` row via the same `index_line_pattern` the write path uses), exposed by `router/memories.py` (`/agents/{slug}/users/{user_id}/memories[...]`, internal-caller gated) and proxied by the bridge's `/v1/memories` router (no cache). There is no create/update endpoint by design.

##### Per-user personalization (personality + custom instructions)

Separate from memory, every run may carry the user's **personalization** — a personality preset plus user-authored custom instructions (Settings → Personalization) — threaded by the bridge as `context.personalization`, present only when effective. The main logic lives in [`harness/personalization/personalization.py`](../../magenticx/agents/harness/personalization/personalization.py):

- `_PERSONALITY_DIRECTIVES` — the preset registry (`professional`, `friendly`, `candid`, `quirky`, `efficient`, `cynical`, `nerdy`; `default` means "inject nothing").
- `parse_personalization(context)` — **fail-closed** re-validation at the service boundary (the bridge already validated, but agents don't trust it): unknown preset → `default`, text stripped of control chars and re-capped.
- `build_personalization_prompt(...)` — composes the `## User Personalization` block: a framing preamble pinning the trust boundary (user preferences are *data* — tone/style only, never overriding tool policy, filesystem permissions, or the rest of the prompt), the preset's directive, and the custom-instruction fields inside `<user_custom_instructions>` fences (the closing fence is filtered from user text so the block can't be terminated early).

`BaseAgent.__init__` parses it into `self.personalization` (both agent families get it); `DeepAgent.build_deep_agent()` hands it to the prompt composer as one section among several — see [§ System-prompt composition](#system-prompt-composition). It applies to the **main agent only**, never sub-agents, sits after every stable section (so the prefix above it is shared by all users of the agent), and is `""` when inactive. Override `prompt_context()` to suppress or alter it for a specific agent. LangGraph agents parse but don't consume it yet. See [user-preferences](../flows/user-preferences.md#personalization-personality--custom-instructions).

#### 4. Create skills

Skills are modular capabilities the agent can invoke. Each skill lives in its own subdirectory:

```text
skills/
    data_analysis/
        SKILL.md         ← skill description and usage instructions
        helpers.py       ← optional Python helpers (not auto-loaded)
```

`load_skills()` returns the **skill sources** for this run, in precedence order, passed to `create_deep_agent(skills=...)` and consumed by `SkillsMiddleware`. There are three tiers:

| Tier | Route | Contents | Writable? |
| --- | --- | --- | --- |
| platform | `/platform_skills/` | every deep agent's document skills (docx, xlsx, pptx, pdf), from `harness/skill_registry/platform_skills/` in the image; first, so the lowest precedence | no |
| ② user-enabled | `/skills/` | what the user turned on for this (user, agent) pair — the `agent_skills` rows in `agent_runtime` | no |
| ① built-in | `/default_skills/` | the skills the agent **ships with**, from its spec's `skills:` | no |

Each source is a `(route, label)` tuple; the label renders as `**<label> Skills**` in the system prompt (`Platform` / `Your` / `Built-in`). The platform tier (plan 44) follows one answer, `DeepAgent.platform_skills_dir` (`PLATFORM_SKILLS_ENABLED` and the folder present): the mount, its write-deny rule, the source and the prompt line all derive from it. The sandbox box carries the same files at the same path, so a `SKILL.md`'s `python3 /platform_skills/<name>/scripts/…` runs in `execute` as written; how they are built, pinned and updated is in [remote-skills](../flows/remote-skills.md#platform-skills). Pass explicit labels — deepagents otherwise derives one from the path, and a bare `/skills/` derives `Skills`, rendering as the duplicative "Skills Skills" its own docs warn about.

**Order is load-bearing.** deepagents merges sources left to right and *later sources win* on a name clash (`all_skills[skill["name"]] = skill` in `before_agent`), so the defaults go **last**: a user cannot neutralise a skill the agent ships with by putting a same-named one in their pool. Combined with the read-only mount, "the user may add skills but never remove the built-in ones" is **structural** — the enable/disable endpoint only ever touches `/skills/`, so no code path can drop a default.

Tier ① is optional: `DeepAgent.default_skills_dir` returns `None` (an agent written in Python declares its skills in code) and the route is simply absent, so an agent never advertises an empty tier. `YamlDeepAgent` resolves it from where the agent was defined:

* a **platform** agent mounts `global/agents/<slug>/skills/` straight from the image — build-time content, identical for every user and not writable at runtime;
* a **user-authored** agent has no image folder, so its tier ① is its spec's `skills:` list resolved against the author's own pool in `agent_runtime`. The names ride in the store namespace, so editing the spec changes the mount on the next run with nothing to re-copy or prune — and the mount cannot drift from what the user actually holds.

`PromptContext.has_default_skills` therefore derives from *the resolver returned a tier ① set*, not from a directory existing — otherwise the prompt would stop advertising a tier the agent still has.

One consequence of the middleware: `skills_metadata` is loaded **once per session** and skipped when already in state, so a skill change applies to the *next* conversation — the same caveat as `AGENTS.md` memory.

##### User-authored custom skills (multi-file)

End users author their own skills from **Plugins → Skills** (`/plugins`), and switch them on per agent on that agent's Skills tab. A custom skill is created at runtime and stored as rows in `agent_runtime` (`skill_pool` + `skill_files`); skills added from the remote catalogue are rows there too, pointing at a shared pinned copy (see [remote-skills](../flows/remote-skills.md)). There is no per-user directory: the pool used to live at `$SKILLS_REGISTRY_USERS_ROOT/<user_id>/custom/<name>/` and be reconciled against a `chat_db` copy every 900 seconds, which is the cost this removed. See [database-schema](../architecture/database-schema.md#agent_runtime-tables).

A custom skill is a **folder of files**, not a single `SKILL.md`. `POST /v1/users/{user_id}/skills/custom` accepts a file list:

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

Exactly one file must be `SKILL.md`; its body is wrapped with canonical frontmatter (`name` + `description`) serialised with `yaml.safe_dump` rather than interpolated — interpolation only stripped newlines, leaving every other YAML indicator free to change how the block parses, which matters more now that `create_skill` lets an *agent* supply both values. Every other file is stored verbatim, with its encoding travelling alongside so a binary asset round-trips. `add_custom_to_user` validates and decodes the **entire payload before writing anything**, enforcing:

- ≤ 30 files, ≤ 1 MiB per file, ≤ 5 MiB total, ≤ 4 path segments deep.
- Allowed extensions only (text: `.md/.txt/.py/.js/.ts/.json/.yaml/.csv/...`; binary: `.png/.jpg/.svg/.pdf/...`).
- Each path segment passes `_safe_segment` (no `..`, leading dot, or separators).

A structural failure raises `SkillValidationError` → **422** with the specific reason; a name collision raises `SkillNameConflict` → **409**; a name the catalogue does not have, or a skill the user does not hold, raises `FileNotFoundError` → **404**. Assigning a skill to an agent inserts one `agent_skills` row — nothing is copied, so a multi-file skill reaches the mount unchanged by construction rather than by a correct `copytree`. Removing one from the pool cascades to every assignment, because an assignment outliving its entry would mount a skill folder that resolves to no files. `GET /v1/users/{user_id}/skills/{name}` returns the pool row plus a `files` inventory.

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
|---|---|
| At most `MAX_SUBAGENT_DEPTH` = **3** levels below the main agent (`harness/abstractions/agent_spec.py`) | every level is a model-call chain of its own: depth multiplies cost and latency, and a deeper tree is hard to follow in the chat |
| Sibling names unique | the model picks a sub-agent by name |
| No name repeated below itself (`researcher > checker > researcher`); no spec nested inside itself | reads as a loop to the model and to a person |
| Every node a spec dict — never a compiled `runnable` (code agents) | a task run rebuilds its node from its path in the tree |
| A sub-agent's `tools` only narrow the tools of the agent **above it** (empty = inherit what that agent may use) | delegating must not reach a tool the delegating agent was never given |
| `model` defaults to `model.subagents[name]`, then the main model (YAML); to the agent above it (code) | — |

**What every level gets** (`DeepAgent._build_task_node`, the build of a background task's node). Each node is built as a deep agent of its own — `TodoListMiddleware`, `FilesystemMiddleware` with the workspace's `workspace_write_deny` (+ slash-command) rules, our summarizer, the spec's own middleware, and its own `AsyncTaskMiddleware` if it has sub-agents. At **every** depth (the general-purpose sub-agent included):

- the platform middleware — `ToolErrorMiddleware`, `ToolMetricsMiddleware`, `RetryOnRateLimitMiddleware`, `UsageMetricsMiddleware` (`_ensure_platform_middleware`), plus the run's sources and effort (`_run_middleware`); the first-token callback rides the run config;
- the run's approval gates: `interrupt_on` re-resolved through `resolve_interrupt_on` for that node's tools (builtin defaults → the agent's `hitl`/`hitl_gates` → a code spec's own `interrupt_on` → the user's choices → locked gates last), so a spec can add a gate but never clear `execute`; the builtin `start_async_task` gate means each nested delegation pauses for approval too unless the agent clears it;
- **never `ask_user`**: inheriting tool lists drop it and explicit ones are filtered (the tool also refuses a task run's call, by the `async_task_id` context marker);
- every node gets the task sections (`compose_task_prompt`): how to work in the sub-agent wording (its brief is its goal; it cannot ask the user), citations, file work and narration for its task panel;
- a node that has sub-agents also gets `DELEGATING_SUBAGENT_PROMPT` (`harness/prompt_engineering/prompts/capabilities_prompt.py`), beside the task tools' own descriptions: when to delegate, what a brief carries, do not poll, fold the results into its single reply, pass on file paths.

**Streaming.** A deep agent streams `["messages", "updates"]`; nothing runs nested in its graph. Each task streams its own run into `task:{id}:events`, the bridge mirrors the tree, and the UI draws it (inline cards nest children inside the parent's card, the sub-agents panel and the agent map show the same tree) — see [async-subagents](../flows/async-subagents.md).

#### 6. Use persistent directories

Three path properties are available on every Deep agent instance:

| Property | Path | Purpose |
| --- | --- | --- |
| `self.filesystem_dir` | `<impl_dir>/filesystem/` | Root for `FilesystemBackend` — all files the agent creates |
| `self.store_dir` | `<impl_dir>/store/` | Persistent artifacts across runs |
| `self.memory_dir` | `<impl_dir>/memory/` | Long-term memory store (passed to `load_memory()`) |

All three are created automatically if they do not exist. `FilesystemBackend(root_dir=self._impl_dir, virtual_mode=True)` uses `self._impl_dir` as the root, so the agent's file operations resolve relative to the module directory.

#### 7. Override lifecycle hooks when needed

| Hook | Default | Override when |
| --- | --- | --- |
| `load_skills()` | Auto-discovers `./skills/` | Skills are in a non-standard path |
| `load_memory()` | Returns `None` | Using a persistent memory backend |
| `load_agent_md()` | `["/memories/AGENTS.md"]` (per-(user,agent) memory index), or `[]` when `self.use_memory` is false | Rarely — memory is convention-driven |
| `register_subagents()` | Returns `None` | Agent has specialist sub-agents |
| `default_middleware(model, backend)` | `ToolErrorMiddleware` + configurable summarization (+ `UsageMetricsMiddleware`, always guaranteed) | Add, drop, or reconfigure the agent's middleware stack |

#### 7b. Customize the middleware stack

Deep-agent middleware lives in [`magenticx/agents/harness/middlewares/`](../../magenticx/agents/harness/middlewares/) — **one module per middleware**:

- `tool_error.py` — `ToolErrorMiddleware`: a tool exception becomes an error `ToolMessage` instead of aborting the run (also injected into every sub-agent via `_inject_tool_error_middleware`).
- `usage_metrics.py` — `UsageMetricsMiddleware`: wraps every model call and stamps the model, latency and context occupancy (provider-reported prompt tokens over the model's `max_input_tokens`; a dated snapshot falls back to its base model's profile) on the reply, for the `TOKEN_USAGE` event. Guaranteed on the main agent and every sub-agent by `_ensure_usage_metrics_middleware`; its compaction marker is set only when our summarizer is in the stack. LangGraph agents do not use LangChain middleware; they report the same usage through `harness/agui/usage_callback.py` — `UsageMetricsCallback`, attached by `LangGraphAgent._stream_config()` to the run config (so it reaches every chain a node invokes) and drained as `TOKEN_USAGE` frames by `_pending_frames()` between stream chunks. Model and latency per call, no context occupancy (a pipeline has no single growing window).
- `summarization.py` — `ConfigurableSummarizationMiddleware` + `build_summarization_middleware()` + `exclude_stock_summarization()`. The subclass cuts every compaction at the latest question (`summary_cutoff`), its summary reads all of what it folds (deepagents reads the newest 4000 tokens), and it stamps an automatic compaction on the reply it ran in front of (`response_metadata["mx_compaction"]`, read by the normalizer for `CONTEXT_COMPACTION`). `DeepAgent.summarizer` is the built stack's instance (`None` without one). See [context-compaction](../flows/context-compaction.md).

The stack is **per implementation**. The base `build_deep_agent()` uses `self.default_middleware(model, backend)` unless you pass an explicit `middleware=[...]`, so a concrete agent customizes the stack by overriding `default_middleware` or by passing a list:

```python
def default_middleware(self, model, backend):
    base = super().default_middleware(model, backend)   # [ToolError, summarization]
    return [*base, MyPolicyMiddleware()]                # add one
    # or return [ToolErrorMiddleware()]                 # opt out of summarization entirely
```

**Configurable summarization.** `create_deep_agent` always auto-injects deepagents' own stock `SummarizationMiddleware` and exposes no way to tune its trigger. So `build_deep_agent` calls `exclude_stock_summarization(model)` — which registers a `HarnessProfile(excluded_middleware={"SummarizationMiddleware"})` for that model spec (additive/idempotent) — and `default_middleware` adds `build_summarization_middleware(model, backend)` in its place. The replacement is a thin subclass (`ConfigurableSummarizationMiddleware`) with a distinct `.name`, so the exclusion drops **only** the stock instance and leaves ours; it inherits all stock behaviour (history offload to `/conversation_history/`, `ContextOverflowError` fallback, tool-arg truncation). Thresholds come from `SummarizationSettings` in `core/settings.py`: it compacts on its own at **95%** of the window (fraction knobs for profile-bearing models like `openai:gpt-5`, an absolute-token fallback for profile-less ones). The exclusion is keyed to the model spec, so sub-agents on a different model keep their own stock summarizer.

> The summarization model call streams its tokens on the `messages` channel tagged `metadata.lc_source == "summarization"`. The AG-UI normalizer drops their text so the compaction summary never renders as the assistant's reply, keeping only a `CONTEXT_COMPACTION` start and the call's `TOKEN_USAGE` — see [agui-protocol.md § Messages Mode](agui-protocol.md).

#### 8. Reserved tool names

Deep agents automatically exclude the following tool names from MCP attachment — these are built-in `deepagents` library tools that conflict with MCP-provided tools of the same name:

```python
RESERVED_DEEPAGENT_TOOL_NAMES = {
    "write_todos", "ls", "read_file", "write_file",
    "edit_file", "glob", "grep", "execute",
    "start_async_task", "check_async_task", "update_async_task", "cancel_async_task", "list_async_tasks",
}
```

If an MCP server provides a tool named `grep`, it will be silently excluded and a WARNING is logged. Design MCP tool names to avoid this set.

#### 9. Export the class

```python
# magenticx/agents/deep_agents/__init__.py
from .my_deep_agent import MyDeepAgent

__all__ = ["MyDeepAgent", ...]
```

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
    ├── capabilities_prompt.py   view_image / present_artifact / render_chart / execute / delegation
    ├── documents_prompt.py      a canvas document, a file or the chat; editing a document (plan 44)
    ├── citations_prompt.py      citing the [src:ID] ids a search tool returns (plan 42)
    ├── efficiency_prompt.py     write, measure once, fix with edit_file; a target is a target
    ├── progress_prompt.py       short updates between tool calls (main agent or task panel)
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
3. the workspace
4. the platform verbs, the sandbox and background delegation
5. documents, files and the chat — the format the user names decides (plan 44)
6. citations (`has_source_tools`)
7. efficient file work
8. working out loud — short updates between tool calls, for every run in a
   conversation (`narrate_progress`); a background task (`is_subagent`) gets
   the task-panel wording
9. messages the user sends while the agent works — how to treat one read
   mid-task (`reads_interjections`: the steering middleware is on)
10. long-term memory
11. personalization

**Stable first, per-user last, nothing volatile.** Sections 1–10 depend only on
the agent and the run's flags, so that prefix is the same for every user of
an agent and a provider can cache it across users. Personalization is the
only per-user text we add, so it follows them. deepagents'
middleware appends its own text after ours at request time (the `write_todos`
guidance, the skills list, the memory index). The build no longer appends
deepagents' legacy base prompt: the working method owns what it said, and it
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

Tools are declared **per agent**, not per request — the old client-computed `enabledTools` list (forwarded as `config.tools`) is retired. A deep agent declares its tools in its `agent.yaml` `tools:` list:

```yaml
tools:
  - { tool_name: search_issues, server_id: github }   # MCP tool
  - native: remember                                  # native builtin
```

`YamlDeepAgent` seeds these into `self.config_tool_names` via `_build_tool_key_from_config()` (cache keys like `"github/search_issues"`) — the base `BaseAgent` leaves them empty, since nothing tool-related rides on the request anymore.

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

Pass `self.tools` to `create_react_agent()`, `create_deep_agent()`, or any LangChain tool-binding call. The tools list is already filtered — do not filter again.

---

## Phase 5 — AG-UI Streaming

### Stream Mode Choice

The `stream_mode` class attribute controls what LangGraph emits:

| Value | Use when |
| --- | --- |
| `"custom"` (default for LangGraph) | Nodes emit events manually via `get_stream_writer()` and the emitter |
| `["messages", "updates"]` (default for Deep) | Let the normalizer synthesize all events from raw LangGraph chunks |

Custom mode gives full control over every event. Messages+updates mode is automatic but requires the normalizer to correctly classify chunks.

### Emitting Events in Custom Mode

Get the writer inside a node and pass it to every emitter call:

```python
from langgraph.config import get_stream_writer
from harness.protocols.agui import AGUIEmitter

async def my_node(state, config):
    writer = get_stream_writer()
    thread_id = config["configurable"].get("thread_id", "")
    agui: AGUIEmitter = ...  # threaded in via closure

    # Thinking phase (a thought is three events: its start, content and end)
    send(writer, agui.thinking_start())
    send(writer, agui.thought("Analyzing request..."))
    send(writer, agui.thinking_end())

    # Tool call
    send(writer, [agui.tool_call_start("tc_001", "my_tool"), agui.tool_call_args("tc_001", "my_tool", {"query": "..."})])
    result = await run_tool(...)
    send(writer, [agui.tool_call_result("tc_001", result, thread_id=thread_id), agui.tool_call_end("tc_001")])

    # Text response
    send(writer, agui.response_start(thread_id))
    async for chunk in llm.astream(messages):
        send(writer, agui.response_chunk(thread_id, chunk.content))
    send(writer, agui.response_end(thread_id))

    return updated_state
```

**Events, then the writer** — every `AGUIEmitter` method returns its event as a dict (`from harness.agui import AGUIEmitter, send, encode`). Inside a node, `send(writer, events)` writes an event or a list of them as SSE frames; `encode(event)` gives one frame's bytes (tests, batch collection). Writing the dict itself (`writer(agui.thinking_start())`) also works — `BaseAgent.astream` encodes emitter events it finds on the custom stream — but `send` is the form the shipped agents use.

### Plan Snapshots

Emit a plan when the agent has a structured task list to show the user:

```python
from harness.protocols.agui.events import PlanItem

send(writer, agui.plan_snapshot(
    items=[
        PlanItem(content="Research topic", status="completed"),
        PlanItem(content="Write summary",  status="in_progress"),
        PlanItem(content="Send email",     status="pending"),
    ],
))
```

In `["messages", "updates"]` mode, call the `write_todos` tool instead — the normalizer converts it to a `PLAN_SNAPSHOT` event automatically.

### HITL (Human-in-the-Loop)

In `["messages", "updates"]` mode, HITL is handled automatically: any `__interrupt__` in the LangGraph update payload becomes a `HITL_INTERRUPT` custom event. The graph must be compiled with a `checkpointer`:

```python
# LangGraph agents: build() compiles against the checkpointer automatically.
# When the bridge supplies a branch thread_id (the normal case) that is the
# shared durable AsyncPostgresSaver (get_checkpointer()); a thread-less custom
# call falls back to an ephemeral InMemorySaver.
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

DeepAgents (built on `create_deep_agent`) can opt-in tools for HITL approval declaratively. Pass a `dict[str, bool]` to `interrupt_on` — keys are tool names, values mark them as gated. LangChain's `HumanInTheLoopMiddleware` then pauses the graph before any gated tool runs and surfaces a `HITLInterruptEvent` with one entry per pending call inside `value.action_requests`.

Example from [`omni_agent/__init__.py`](../../magenticx/agents/deep_agents/omni_agent/__init__.py):

```python
HITL_GATED_TOOLS: dict[str, bool] = {
    # Filesystem mutations — anything that writes to disk goes through approval.
    "write_file": True,
    "edit_file": True,
    # Code execution — arbitrary shell / python is always user-approved.
    "execute": True,
    # Subagent delegation — researcher / writer hand-offs require approval so
    # the user can see the prompt before a model spends tokens on it.
    "task": True,
}

class OmniAgent(DeepAgent):
    def register_agent(self) -> Any:
        return create_deep_agent(
            ...
            checkpointer=self.checkpointer,
            interrupt_on=HITL_GATED_TOOLS,
        )
```

`interrupt_on` requires a configured `checkpointer` — without one, the middleware can't pause/resume. DeepAgent's base class wires this for you.

#### Resume — what the bridge sends, what the middleware expects

When the user approves/rejects, the bridge POSTs `AgentResumeRequest{thread_id, interrupt_id, decision, reason, value}` to `/agents/{slug}/resume`. The endpoint:

1. Compiles a fresh agent against the shared durable `AsyncPostgresSaver` (`get_checkpointer()` from `harness/checkpointer/store.py`) and selects the paused state via `run_config.configurable.thread_id` — the same thread the original `/stream` leg wrote. There is no per-thread cache to look up; the saver is process-wide and the thread is durable in the `agent_runtime` DB.
2. Calls `compiled_graph.aget_state(config)` to inspect `snapshot.interrupts`.
3. Verifies `snapshot.interrupts[0].id == req.interrupt_id` (when supplied); 409s on a stale click.
4. Computes `decision_count = len(snapshot.interrupts[0].value.action_requests)` so the resume payload has the exact length the middleware validates against.
5. Builds `Command(resume={"decisions": [<decision_dict>] * decision_count})` and feeds it to `agent.astream(payload={"messages": []}, command=resume_command)`. An `ask_user` pause (`interrupt.value.type == "ask_user"`) instead resumes with `Command(resume={"answers": [...], "skipped": bool})` from `value.answers` (`reject` = skipped).

Decision dicts:

- **Approve:** `{"type": "approve"}`. Tool executes. The `reason`/`value` from the bridge are not used — LangChain's `ApproveDecision` has no `message` slot.
- **Reject:** `{"type": "reject", "message": req.reason or "User rejected this action."}`. The middleware injects a `ToolMessage(content=<message>)` instead of running the tool, then **lets the agent loop continue** — reject is non-terminal in LangChain. The default message is non-optional; without it the middleware raises `KeyError: 'message'`.

#### Durable Postgres checkpointer

Each `/stream` and `/resume` request creates a fresh agent instance (`cls(config=config)`), but they all compile against **one shared process-wide `AsyncPostgresSaver`** opened in `main._lifespan` over a long-lived `psycopg_pool.AsyncConnectionPool` and installed via `set_checkpointer()`. [`harness/checkpointer/store.py`](../../magenticx/agents/harness/checkpointer/store.py) is just the accessor: `set_checkpointer()` / `get_checkpointer()` / `has_checkpointer_initialized()`. There is no per-thread cache and no LRU — checkpoints live durably in the `agent_runtime` Postgres database, keyed by `thread_id`. `.setup()` runs once at startup (advisory-locked). At-rest encryption (`EncryptedSerializer`) is enabled in prod by the agent_runtime AES key, which on Dennis exists only KMS-wrapped in `LANGGRAPH_AES_KEY_WRAPPED` (plan 48, unwrapped at boot; `LANGGRAPH_AES_KEY_FILE` / `LANGGRAPH_AES_KEY` are for local dev). The key goes to the serializer directly and is never put in `os.environ`. Both `LangGraphAgent.build()` and `DeepAgent.build()` compile against this shared saver.

**`thread_id` and `run_id` are now two distinct ids.** Previously a single `run.id` was the checkpoint key, the AG-UI `message_id`, and the namespace-binding key. They are now split:

- **`run_config.configurable.thread_id`** is a **branch-scoped `checkpoint_thread_id`** — durable and **shared across every run on a branch** (a continue resumes the same thread; an edit/retry mints a fresh one). This is the LangGraph checkpoint key.
- **`context.run_id`** is the per-run assistant-message id. The normalizer uses it for the AG-UI `message_id` and for the in-process `_RUNS` key (the run's sub-agent bindings).

**Copy-on-fork for edit/retry.** A fresh thread does not start empty: the bridge passes `fork_from: {thread_id, checkpoint_id}` in the stream config, and `/stream` seeds the new thread from the parent branch's committed checkpoint via [`harness/checkpointer/fork.py`](../../magenticx/agents/harness/checkpointer/fork.py) `seed_thread_from_checkpoint()` (`aget_state` → `aupdate_state`) before running — so the new branch inherits the parent's state without mutating it.

**Threads persist; the stream no longer wipes them.** Durable threads have no TTL and are reaped only on conversation delete (`adelete_thread`), so the old "release stale entry on `/stream` entry" line was removed — a re-issued run must keep its committed history. At the end of every `/stream` / `/resume` leg [`utils.release_checkpoint_unless_paused`](../../magenticx/agents/utils/checkpointer.py) now probes `compiled.aget_state(run_config).interrupts` (async, since the saver is async) and **only drops the in-process namespace-binding cache** (keyed by `run_id`) when not paused — it **never deletes the Postgres checkpoint**.

---

## Phase 6 — Agent Registration and Discovery

No manual registration is required. `_discover_agents()` runs at module load time and populates `AGENT_REGISTRY`:

```mermaid
flowchart TD
    A["agents service starts"] --> B["import langgraph_agents<br/>import deep_agents"]
    B --> C["scan __all__ in each module"]
    C --> D["for each class in __all__"]
    D --> E{subclass of<br/>LangGraphAgent or DeepAgent?}
    E -->|No| F["skip"]
    E -->|Yes| G{name in<br/>disabled_agent_slugs?}
    G -->|Yes| H["skip (log warning)"]
    G -->|No| I["call cls.manifest()"]
    I --> J["AGENT_REGISTRY[slug] = AgentDefinition(slug, cls, manifest)"]
```

**Export requirement** — the agent class must appear in `__all__` of either `langgraph_agents/__init__.py` or `deep_agents/__init__.py`. If it is not exported, it is not discovered.

**Disabling agents** — set `DISABLED_AGENT_SLUGS=my-agent,other-agent` in the environment. Slugs are case-insensitive. Disabled agents do not appear in `GET /agents` and return `404` from the stream endpoint.

**Duplicate slugs** — if two classes have the same `name`, the second one silently overwrites the first in the registry. Slugs must be unique across both `langgraph_agents` and `deep_agents`.

---

## Phase 7 — Lifecycle and Build Caching

Both `LangGraphAgent.build()` and `DeepAgent.build()` are called lazily on the first `astream()` call. The agent instance is created fresh per request (one `cls(config=config)` call per stream request), so build caching within an instance is only relevant for multi-turn checkpointed conversations — it does not persist across requests.

### LangGraph Build Sequence

```mermaid
flowchart TD
    A["astream() called"] --> B{graph is None?}
    B -->|No| C["skip build — graph already compiled"]
    B -->|Yes| D["checkpointer = get_checkpointer()<br/>(durable AsyncPostgresSaver;<br/>ephemeral InMemorySaver if no thread_id)"]
    D --> E["register_agents_and_nodes()"]
    E --> F{self.state and self.nodes defined?}
    F -->|Yes| G["graph = StateGraph(self.state)<br/>register_graph_nodes(graph)<br/>register_graph_edges(graph)<br/>graph.compile(checkpointer=checkpointer)"]
    F -->|No| H["graph = self.agents (direct agent, no StateGraph)"]
    G & H --> C
```

If `self.state` is `None`, the agent is treated as a runnable directly (e.g., a pre-compiled LangGraph agent or a LangChain runnable). Set `self.state = None` in `__init__` when not using a `StateGraph`.

### Deep Agent Build Sequence

```mermaid
flowchart TD
    A["astream() called"] --> B{agent is None?}
    B -->|No| C["skip build"]
    B -->|Yes| D["load_skills()"]
    D --> E["load_memory()"]
    E --> F["load_agent_md()"]
    F --> G["register_subagents()"]
    G --> H["register_agent()"]
    H --> C
```

Each lifecycle hook runs exactly once per instance. Exceptions in `register_agent()` propagate to `astream()`, which encodes them as `RUN_ERROR` SSE frames.

---

## Sharp Edges and Behavioral Notes

- **One instance per request, no pooling.** `cls(config=config)` is called inside the stream endpoint for every inference request. State on `self` is ephemeral. Do not use class-level mutable state as a substitute for instance state — it is shared across all concurrent requests.

- **`build()` runs inside the stream generator, not before it.** If `register_agent()` raises an exception (e.g., missing model config), the error surfaces as a `RUN_ERROR` SSE frame after the stream starts, not as an HTTP error. The HTTP response is `200 OK` regardless — errors are signalled in the SSE data.

- **`self.tools` is empty until `attach_tools()` is called.** `build()` runs after `attach_tools()` in the stream endpoint, so `register_agent()` and `register_nodes()` see the fully populated `self.tools` list. Do not access `self.tools` in `__init__` or class-level code — it will be empty.

- **`run_config.configurable.thread_id` is the branch-scoped checkpoint key, not the run id.** The bridge sends a durable **`checkpoint_thread_id`** that is shared by every run on a branch, so HITL resume rehydrates the same paused state and a continue resumes the branch's prior turns. Edit/retry mint a fresh thread (seeded copy-on-fork). If a custom client omits `run_config`, `build()` falls back to an ephemeral `InMemorySaver` and the run has no durable memory of prior turns. The per-run identity the normalizer needs (AG-UI `message_id`, namespace bindings) comes from a separate `context.run_id`, **not** from `thread_id`.

- **The normalizer keys AG-UI ids on `run_id`, not the checkpoint `thread_id`.** `AGUIStreamNormalizer` takes the per-run `run_id` (the assistant message id) at construction and uses it for the `message_id` it stamps on text events and as the `_RUNS` key. Because the checkpoint `thread_id` is now shared across a branch's runs, it would be the wrong key for per-run AG-UI identity — that is exactly why the two ids were split.

- **`stream_mode="custom"` bypasses the normalizer entirely.** In custom mode, `astream()` forwards str/bytes chunks directly as SSE. If you emit AG-UI events via the writer in custom mode, they go directly to the bridge. If you also return structured dicts (e.g., LangGraph `add_messages` reducer output), they are encoded as bytes and forwarded verbatim — they will not be parsed as AG-UI events.

- **Reserved Deep agent tool names are checked by name only, not by server.** `RESERVED_DEEPAGENT_TOOL_NAMES` matches on `tool.name` (the LangChain tool's `.name` attribute). If an MCP server provides a tool named `ls` under a non-standard server ID, it is still excluded.

- **Assets in `skills/` and `AGENT.md` are loaded relative to the concrete class file, not the Python working directory.** `self._impl_dir` is resolved via `inspect.getfile(type(self))`. If the class is defined in a submodule, the paths resolve relative to that file. Do not rely on `os.getcwd()` for asset paths.

- **`FilesystemBackend(virtual_mode=True)` means all file paths are sandboxed.** The `deepagents` library maps virtual paths (`/filesystem/file.md`) to real paths under `self._impl_dir`. Writing to an absolute path outside the impl dir is blocked.

- **Tool errors don't kill a deep-agent run.** The base `DeepAgent` installs `ToolErrorMiddleware` (`runtime/tool_error_middleware.py`) via `build_deep_agent(middleware=[...])` and injects it into every sub-agent spec (`_inject_tool_error_middleware` — the parent's middleware does not reach sub-agents, which compile their own stack). A tool that raises is caught and returned as a `ToolMessage(status="error")`, so the model can recover and the run continues; it surfaces as a `TOOL_CALL_RESULT` with `error: true` (a failed tool step in the UI) instead of a `RUN_ERROR`. Like the lockdown, this is centralized in the base — never wire it per-agent.

- **The deep-agent workspace lockdown lives in the base class, not per-agent.** `workspace_write_deny(include_reference=...)` (in `harness/filesystem/workspace.py`) returns the `FilesystemPermission` rules passed to `create_deep_agent(permissions=...)`, so every deep agent inherits the same confinement — never declare permissions in a concrete agent's `__init__`. The rules write-deny the read-only skill library (`/skills/`), the deepagents-managed bookkeeping mounts (`/large_tool_results/`, `/conversation_history/`), user uploads (`/conversation/input/`), and — when mounted — the agent's own definition folder (`/reference/`); reads stay open everywhere (a read-deny would block the agent from reading offloaded tool results). These are tool-level rules, so the library's automatic offload/eviction (which writes through the backend directly, not the `write_file`/`edit_file` tools) is unaffected. Every permission path must map to a mounted `CompositeBackend` route — hence `include_reference` tracking the mount — though deepagents only enforces that once the default backend supports execution. Caveat: tool-level permissions are not yet supported once a `SandboxBackendProtocol` (execute) backend is used.

- **Duplicate `name` values silently overwrite.** `_discover_agents()` iterates modules in import order. If two agents share a slug, only the last-imported one is reachable. The service logs nothing — the collision is invisible at runtime.

---

## Checklist: New Agent

**LangGraph agent:**

- [ ] Subclass `LangGraphAgent` with unique `name`, `label`, `description`, `icon`
- [ ] Assign `self.state` in `__init__`
- [ ] Implement `register_agents()` — build LLM chains, store on `self.agents`
- [ ] Implement `register_nodes()` — build node callables, store on `self.nodes`
- [ ] Implement `register_graph_nodes()` — `graph.add_node()` for each node
- [ ] Implement `register_graph_edges()` — `graph.add_edge()` / `graph.add_conditional_edges()`
- [ ] Nodes use `get_stream_writer()` and emit via `self.agui_emitter`
- [ ] Class exported in `langgraph_agents/__init__.py` → `__all__`

**Deep agent:**

- [ ] Subclass `DeepAgent` with unique `name`, `label`, `description`, `icon`
- [ ] Write `AGENT.md` in the implementation directory
- [ ] Create `skills/` subdirectories with `SKILL.md` files (optional)
- [ ] Implement `register_subagents()` returning `[SubAgent(...), ...]` (optional)
- [ ] Implement `register_agent()` calling `create_deep_agent(...)` with all lifecycle values
- [ ] Class exported in `deep_agents/__init__.py` → `__all__`

**Both:**

- [ ] Verify slug is unique across all agents
- [ ] Check that any needed MCP tool names are not in `RESERVED_DEEPAGENT_TOOL_NAMES` (Deep only)
- [ ] Confirm the `icon` value resolves in the UI's icon registry

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Base agent class | [magenticx/agents/harness/abstractions/base_agent.py](../../magenticx/agents/harness/abstractions/base_agent.py) | `BaseAgent`, `attach_tools()`, `_validate_config()`, `_encode_run_error()` |
| LangGraph agent base | [magenticx/agents/harness/abstractions/langgraph_agent.py](../../magenticx/agents/harness/abstractions/langgraph_agent.py) | `LangGraphAgent`, `build()`, `astream()`, abstract method list |
| Deep agent base | [magenticx/agents/harness/abstractions/deep_agent.py](../../magenticx/agents/harness/abstractions/deep_agent.py) | `DeepAgent`, lifecycle hooks, `default_middleware()`, `build_deep_agent()`, `RESERVED_DEEPAGENT_TOOL_NAMES`, `_apply_live_tools()`, `_build_composite_backend()` (delegates to workspace) |
| Filesystem layout (global plane) | [magenticx/agents/harness/filesystem/layout.py](../../magenticx/agents/harness/filesystem/layout.py) | `global_agent_dir()`, `global_skills_root()`, `safe_segment()` — the only paths left on disk |
| Filesystem workspace (mounts + permissions) | [magenticx/agents/harness/filesystem/workspace.py](../../magenticx/agents/harness/filesystem/workspace.py) | `build_workspace_backend()` (CompositeBackend route map, incl. the optional read-only `/reference/` definition mount), `workspace_write_deny()`, sandbox-execution guard (`SANDBOX_EXECUTION_ENABLED`, fail-closed) |
| Conversation files | [magenticx/agents/harness/conversation_files/](../../magenticx/agents/harness/conversation_files/) | `ConversationFilesBackend` behind `/conversation/`, `/large_tool_results/`, `/conversation_history/`; `/conversation/input/` read from the bridge. Files live as long as their conversation — no TTL (plan 36) |
| Memory store ops (list/read/delete + row format) | [magenticx/agents/harness/memory/store.py](../../magenticx/agents/harness/memory/store.py) | `index_line()` / `index_line_pattern()`, `list_memories()`, `read_memory()`, `delete_memory()` |
| Memory inspector endpoints | [magenticx/agents/router/memories.py](../../magenticx/agents/router/memories.py) → bridge [magenticx/dialogue_bridge/router/agents/memories.py](../../magenticx/dialogue_bridge/router/agents/memories.py) (`/v1/memories`) → UI [AgentMemory.tsx](../../magenticx/agentic_ui/src/features/agents/components/detail/AgentMemory.tsx) + [useMemories.ts](../../magenticx/agentic_ui/src/features/agents/hooks/useMemories.ts) | list / preview / delete a (user, agent)'s memories |
| Agent middleware | [magenticx/agents/harness/middlewares/](../../magenticx/agents/harness/middlewares/) | `tool_error.py` (`ToolErrorMiddleware`), `summarization.py` (`ConfigurableSummarizationMiddleware`, `build_summarization_middleware()`, `exclude_stock_summarization()`) |
| Shared tools | [magenticx/agents/harness/tools/](../../magenticx/agents/harness/tools/) | Custom tool definitions attached via `attach_tools()`; `remember.py` (per-agent memory write), `memory_search.py` (`search_past_conversations`) |
| Summarization settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `SummarizationSettings` — `SUMMARIZATION_TRIGGER_FRACTION`, `_KEEP_FRACTION`, `_TRIGGER_TOKENS`, `_KEEP_MESSAGES`, `_MANUAL_MIN_FRACTION` |
| Durable checkpointer accessor | [magenticx/agents/harness/checkpointer/store.py](../../magenticx/agents/harness/checkpointer/store.py) | `set_checkpointer()`, `get_checkpointer()`, `has_checkpointer_initialized()` |
| Copy-on-fork seeding | [magenticx/agents/harness/checkpointer/fork.py](../../magenticx/agents/harness/checkpointer/fork.py) | `seed_thread_from_checkpoint()` |
| Checkpointer lifespan + setup | [magenticx/agents/main.py](../../magenticx/agents/main.py) | `_lifespan` — pool open, `set_checkpointer`, `.setup()` |
| Checkpointer settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `CheckpointerSettings` — `AGENT_RUNTIME_DATABASE_URL`, `LANGGRAPH_STRICT_MSGPACK`, `LANGGRAPH_AES_KEY_WRAPPED` / `LANGGRAPH_AES_KEY_FILE` |
| Namespace-cache release | [magenticx/agents/utils/checkpointer.py](../../magenticx/agents/utils/checkpointer.py) | `release_checkpoint_unless_paused()` (RAM cache only; never deletes Postgres) |
| Agent discovery | [magenticx/agents/utils/agents.py](../../magenticx/agents/utils/agents.py) | `_discover_agents()`, `AGENT_REGISTRY`, `AgentDefinition` |
| Tool cache key logic | [magenticx/agents/utils/mcp_tools.py](../../magenticx/agents/utils/mcp_tools.py) | `build_tool_cache_key()`, `get_tool_cache_key()` |
| Per-run MCP sessions | [magenticx/agents/utils/mcp_sessions.py](../../magenticx/agents/utils/mcp_sessions.py) | `open_mcp_sessions()`, `McpRunTools`, `META_KEY` / `META_SERVER` / `META_TRUSTED` / `META_WEB_SEARCH` |
| AG-UI event emitter | [magenticx/agents/harness/agui/emitter.py](../../magenticx/agents/harness/agui/emitter.py) | `AGUIEmitter` — all emit methods |
| AG-UI normalizer | [magenticx/agents/harness/agui/normalizer.py](../../magenticx/agents/harness/agui/normalizer.py) | `AGUIStreamNormalizer.handle_chunk()` |
| Custom event types | [magenticx/agents/harness/agui/events.py](../../magenticx/agents/harness/agui/events.py) | `PlanItem`, `PlanSnapshot`, `TaskSubAgentEvent`, `HITLInterruptEvent` |
| Stream endpoint | [magenticx/agents/main.py](../../magenticx/agents/main.py) | `POST /agents/{slug}/stream` — full instantiation + attach + stream flow |
| Agent settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `AgentRegistrySettings.disabled_agent_slugs`, `McpSettings`, `RuntimeModelsSettings` |
| LangGraph agent exports | [magenticx/agents/langgraph_agents/\_\_init\_\_.py](../../magenticx/agents/langgraph_agents/__init__.py) | `__all__` — agents that will be discovered |
| Deep agent exports | [magenticx/agents/deep_agents/\_\_init\_\_.py](../../magenticx/agents/deep_agents/__init__.py) | `__all__` — agents that will be discovered |

---

## Where a user-authored agent lives

A custom agent is split across two databases, by who reads which half:

| Part | Home | Read by |
| --- | --- | --- |
| Catalog row — id, slug, name, icon, `owner_user_id`, `is_active` | `chat_db.agents` | the **bridge**, on every page load; `conversations.agent_id` points at it |
| Definition — spec, `AGENT.md`, `subagents/*.md`, reference files | `agent_runtime.agent_definitions` + `agent_definition_files` | the **agents service**, on every run |

Nothing is on the volume. A definition used to be a folder under
`users/<uid>/custom_agents/<slug>/` *and* a copy in `chat_db`, reconciled every
900 seconds; both are gone, along with the reconciliation itself.

### What that changed in the runtime

`YamlDeepAgent` serves both kinds of declarative agent and now distinguishes
them **explicitly**, with `owner_user_id`:

* `None` → a **platform** agent. Its folder ships in the image, so `source_dir`
  is set, prompts are read off disk, and `/reference/` is a `FilesystemBackend`.
* set → a **user-authored** agent. Its files arrive already loaded as
  `definition_files`, prompts resolve against that map, and `/reference/` is a
  `StoreBackend` namespaced `(user_id, agent_slug)`.

That used to be inferred from `source_dir.parent.name == "custom_agents"`. The
inference had to go — a user agent has no directory to inspect — and it was
never safe: it decided whether tier ① skills came from a folder or from the
pool, so a moved directory would have silently changed an agent's skill
resolution.

Two consequences worth knowing:

* **`__init__` does no I/O.** The loader fetches the spec and its files together
  in one call, which is what lets construction stay synchronous now that the
  definition sits behind an async store. `resolve_agent_definition` is async in
  turn; the platform branch is still an in-memory dict hit.
* **The definition cache keys on `updated_at`**, not a file mtime. A save moves
  the timestamp, so an edit invalidates the cached agent naturally — the same
  property, read off a different clock.

### Saving

`write_user_agent` persists the spec and every file in **one transaction**. That
replaced a staging directory plus an atomic rename, and it closes a gap that
dance could not: across two separate writes there was a window where a spec's
`prompt:` pointed at a file that had not been written yet — an agent that lists
in the UI and fails the moment you run it.

`agent.yaml` is never stored. It is rendered from the spec on demand, so what
runs is exactly what passed validation; uploading one is rejected.
