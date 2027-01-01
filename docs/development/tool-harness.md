# Tool Harness

This document describes every tool a **deep agent** can call: where each tool comes from, how they are assembled at build time, how MCP tools are injected at stream time from the run's own MCP sessions (one per server in the run's MCP access bundle, plan 46), and what a user can switch off. The tool *manifest* — which tools exist and which the agent declared — lives entirely in the **agents** service (`harness/`). The user's per-agent on/off **choices** are owned by **dialogue_bridge** in `chat_db` and reach the agent on the run config; the Agents tab in **agentic_ui** is their UI. The mental model to hold throughout: tools are declared **per agent** (in `agent.yaml` or the agent's class), never per request. Per agent, a user can disable an MCP tool the agent declares or enable another tool from the servers they added on the Plugins page (the platform runs no MCP server of its own), and choose which tools ask for approval; no choice can remove a builtin. The per-user MCP flow end to end (registry, OAuth, the bundle, the `mcp_gateway` egress proxy) is in [mcp-servers.md](../flows/mcp-servers.md).

The single assembly line, in `DeepAgent.build_deep_agent()`:

```text
self.tools = _filter_live_tools(live MCP) + declared natives      # MCP: (declared ∪ enabled) − disabled
tools = unique_by_name([*self.tools, *self._builtin_tools()])    # plus the auto-attach builtins
create_deep_agent(tools = tools, ...)                             # framework then adds its own builtins
```

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>agent page: Tools / Approvals"] -->|"switch / list"| BR["dialogue_bridge<br/>/v1/agents proxy"]
    BR -->|"baseline rows (internal mTLS)"| AG["agents<br/>tool harness"]
    BR -->|"per run: mcp_access bundle"| AG
    AG -->|"one MCP session per server<br/>via mcp_gateway (egress proxy)"| MCP[("remote MCP servers<br/>catalogue (vendor), user's own")]
    BR -->|"user_agent_tool_prefs,<br/>user_mcp_servers"| PG[("chat_db")]
```

---

## The four classes of tool

A deep agent's live toolset is drawn from four distinct sources. The native ones are code we authored; the rest are the framework's or external.

| Class | Examples | Origin | How it attaches | Disable-able |
| --- | --- | --- | --- | --- |
| **framework** | `write_todos`, `ls`, `read_file`, `write_file`, `edit_file`, and for delegation (plan 41) `start_async_task`, `cancel_async_task`, `list_async_tasks` (with them, ours: `message_agent`, `check_subagent`, plan 56) | Provided by the **deepagents** library — not our code. | Added inside `create_deep_agent(...)` (the async ones by `AsyncTaskMiddleware`, the talk tools by `TaskTalkMiddleware`). Names are *reserved* — a colliding MCP tool is dropped. | No — always present |
| **native · auto-attach** | `remember`, `forget`, `search_past_conversations`, `render_chart`, `view_image`, `present_artifact`, `start_page`, `present_page`, `create_skill`, `ask_user`, `list_comments`, `reply_to_comment`, `add_comment`, `review_suggestions`, `start_conversation`, `list_conversations`, `rename_conversations`, `pin_conversations`, `archive_conversations`, `look_back`, `user_guide`, `user_setup`, `notify_user`, `build_workflow`, `workflow_node_schema`, `workflow_options`, `workflow_read`, `workflow_open`, `draft_patch`, `workflow_test_step`, `workflow_finish`, `list_schedules`, `create_schedule`, `update_schedule`, `delete_schedule` | **Custom-made, platform-owned.** Registered in `harness/tools/registry.py` (the workflow tools in their own package) with `auto_attach=True`. | Given to every deep agent via `_builtin_tools()`, each behind a gate. | No via the Agents tab — `remember`/`search_past_conversations` follow the Personalization prefs; `render_chart`, `present_artifact` and `create_skill` are always on |
| **native · opt-in** | none today | Same registry, `auto_attach=False`. | By name (`{ native: <name> }` in `agent.yaml`, `resolve_native_tool()`). Deep Research binds its card tools and the provider's own `web_search` itself, outside the registry. | No via the Agents tab (as above) |
| **MCP** | `github/search_issues`, `notion/…`, `r-my-tools/search` | Remote MCP servers opened per run — the user's catalogue (vendor) servers and their own (`r-…`) servers; there are no built-in ones. A **live manifest**, not code. | Declared in `agent.yaml` (`tool_name` + `server_id`, catalogue servers only — a declared `r-…` key is a spec error); or **enabled per agent** from the user's servers (Agents tab; a user-added server's tools start **off**, with Ask first on). Filtered from the run's live tools at stream time. | Yes — per (user, agent): disable a declared one, or enable any tool of the user's servers |

---

## Phase 1 — Assembly at build time

When a deep agent is built, the four sources converge. The user's choices act in one place only: `_filter_live_tools()` picks the live MCP tools, `(declared ∪ enabled) − disabled`. Native builtins (`_builtin_tools()`) are added after that filter, and the **framework builtins are added afterwards by `create_deep_agent` itself**, so no user choice can remove either.

```mermaid
flowchart TD
    MCP["declared MCP tools<br/>agent.yaml: tool_name + server_id"] --> FILT["attach_tools() → _filter_live_tools()<br/>(declared ∪ enabled) − disabled"]
    NAT["declared native tools<br/>agent.yaml: native: name"] --> ST["self.tools"]
    FILT --> ST
    AUTO["native auto-attach builtins"] --> BT["_builtin_tools()<br/>each gated"]
    ST --> COMB["self.tools + _builtin_tools()"]
    BT --> COMB
    COMB --> DIS["unique_by_name()"]
    DIS --> CDA["create_deep_agent(tools = ...)"]
    FW["deepagents framework builtins"] --> CDA
    CDA --> OUT["compiled deep agent"]
```

| Key fact | Value / detail |
| --- | --- |
| Assembly call | `resolved_tools = unique_by_name([*self.tools, *self._builtin_tools()])` in `deep_agent/build.py` |
| `self.tools` | the MCP tools `_filter_live_tools()` kept from the run's live MCP tools + resolved declared native tools |
| Framework builtins | added by `create_deep_agent`, **outside** any user choice |
| Registry warm-up | with no `user_id` in context, `_builtin_tools()` returns `[]` (no identity to bind) |

---

## Phase 2 — MCP injection at stream time

The inference request carries **no tool list**, but it does carry the run's **MCP access bundle**: the top-level `mcp_access` field of the `/stream` and `/resume` bodies, built by the bridge for every leg from the run owner's registry and secrets (never inside `config`, which is checkpointed). On every `/stream` (and `/resume`), the router takes the bundle out of the request (`utils/mcp_access.take_mcp_access`, which also strips a copy a caller nested in `config.context`) and opens the run's sessions with `open_mcp_sessions(bundle, owner=…, can_ask=…)` (`utils/mcp_sessions.py`): **one MCP session per server** in the bundle, opened in parallel, each with its own deadline (`MCP_CONNECT_TIMEOUT_SECONDS`), over streamable HTTP or SSE, and every one through the `mcp_gateway` egress proxy (`core/security/mcp_egress.py`). The bundle is the only source of servers: no bundle (an old bridge, MCP off at the bridge) opens none. MCP off here (`MCP_GATEWAY_URL` empty) means no MCP connection at all — there is no direct route to fall back to. A server that fails, times out, serves a bad tool list or changed since the user approved it costs only its own tools (`mcp_session_unavailable`, `mcp_tools_changed`); the run never fails for lack of MCP. A call whose session ends under it (a lapsed sign-in, a dropped connection) fails at once with an error `ToolMessage` instead of hanging (`_LiveSession`). A run paused on an MCP tool's approval and resumed without that server gets an error `ToolMessage` for that call, which the model reads. The agent keeps only the tools whose canonical cache key it resolved — for a `YamlDeepAgent`, the declared keys are seeded in `__init__` from its `agent.yaml`, and the user's per-agent choices arrive as `tool_config`. This is identical across the send / edit / retry / resume flows; the mode only changes which history and checkpoint are fed, never the tools.

```mermaid
flowchart LR
    REQ["/stream request<br/>(no tools; mcp_access bundle)"] --> TAKE["take_mcp_access()<br/>bundle out of the request"]
    REQ --> BUILD["definition.build(config)"]
    BUILD --> YAML["YamlDeepAgent.__init__<br/>seeds config_tool_names from agent.yaml"]
    TAKE --> OPEN["open_mcp_sessions(bundle)<br/>one session per server, via mcp_gateway"]
    OPEN --> RT["McpRunTools.tools<br/>renamed, hygiene-checked, tagged"]
    RT --> ATT["attach_tools(mcp_tools.tools)"]
    YAML --> ATT
    ATT --> KEEP["keep tools whose cache key ∈ (declared ∪ enabled) − disabled"]
    KEEP --> ST["self.tools"]
```

| Key fact | Value / detail |
| --- | --- |
| Manifest source | `open_mcp_sessions(bundle)` — the tools of every server in the run's bundle (none without a bundle); empty when MCP is off |
| Tool key | read from `tool.metadata["mcp_key"]` (`server_id/tool_name`, stamped by `utils/mcp_sessions.py`) by `get_tool_cache_key`; a tool without one is keyed by its own name |
| Model-facing name | catalogue tools keep their served names (prefixed only when one collides with another server's tool or a reserved name); a user's remote server's tools are `<prefix>__<tool>` (cut to 64 characters with an 8-hex sha256 suffix) |
| Filter key | `config_tool_names` (spec-derived for YAML agents; empty for base/LangGraph) plus `tool_config` |
| Reviewed connectors | the bundle entry's `read_tools` / `guarded_tools` become `tool.metadata["mcp_rule"]` (`read` / `guarded`), which the approval modes read (below) |
| A server that asks the user itself | Google's MCP servers answer a sensitive call with a question; `utils/mcp_approvals.py` shows it on the chat's question panel and sends the call again with the answer. Where nobody can be asked (`can_ask` false) the call is refused. See [agents-service-reference § 11](agents-service-reference.md#11-mcp-integration--tool-attachment) |
| Which tools cite | `BaseAgent.is_web_search_tool(name)` — per run, from the attached tools' metadata (`mcp_web_search`: the server is flagged `web_search`); never a process-wide cache. No other tool's result is read for sources |
| Base agent default | `BaseAgent.__init__` leaves `config_tools` / `config_tool_names` empty — nothing tool-related rides on the request |

---

## Phase 3 — The native builtins and their gates

Each auto-attach builtin's `builder(ctx)` returns the tool **or** `None` when its gate is off — so "off" means the tool is simply never attached. Gates read from the run context, which the bridge threads from the user's preferences.

| Tool | What it does | Gate — attached only when… |
| --- | --- | --- |
| `remember` | Writes a durable fact to this (user, agent)'s long-term memory. | `use_memory` is on (same flag that mounts `/memories/`) |
| `search_past_conversations` | Semantic recall across the user's earlier conversations (pgvector). | `search_past_convs` is opted in |
| `render_chart` | Draws a chart inline in the reply from data the agent supplies — 8 types (`bar`, `line`, `area`, `pie`, `radar`, `radial`, `scatter`, `composed`) and 3 modifiers (`stacked`, `horizontal`, `show_values`). Not HITL-gated — it draws, it does not write. | a `conversation_id` exists (no preference gate) |
| `present_artifact` | Hands a finished `output/` file to the user as a document card, placed inline at the point of the call — or an image a tool returned (a path under `/large_tool_results/images/`, read-only for the agent), which it copies to `/conversation/output/images/<call>-image-<n>.<ext>` (`paths.presented_copy`, the same rule the normalizer names the card by) and presents — or the https link of an image a search tool listed (Tavily's `images`): no file is touched, and the bridge fetches it through its egress proxy at finalize and keeps it as the deliverable, named by `image_link_filename` on both sides (`engine/inference/output_capture.py`) — so an agent presents each document as it becomes ready rather than only at the end of the turn. | a `conversation_id` exists (no preference gate) |
| `start_page` · `present_page` | A **live page**: a small website of the agent's own (`/conversation/output/<slug>/`) shown as a card that opens beside the chat. The first opens the card and returns how a page is written; the second reads the page, refuses it with the list of what would not work, or stores it as a version. Card tools; never ask. See [live-pages](../flows/live-pages.md). | same as `present_artifact` |
| `view_image` | Shows the model an image from `/conversation/input/`, `/conversation/output/`, `/large_tool_results/images/` (a tool result's images past the ones the model was shown, saved by `ToolImagesMiddleware`) or `/conversation_history/media/` (images of compacted messages, named by `look_back`), whole or zoomed into a pixel `region`. Returns a `ToolMessage` carrying a text note plus an **image content block** — a JSON string of base64 would reach the model as text and be worth nothing. PNG/JPEG/GIF/WebP, capped by `VIEW_IMAGE_MAX_BYTES` (10 MB). Rendered *bare* in the UI: titled with the file ("View photo.jpg"), no Parameters pane, no Result heading — just the picture, or the error. | a `conversation_id` exists (no preference gate) |
| `create_skill` | Authors a reusable skill into the user's pool (`add_custom_to_user`) and enables it for the calling agent (`assign_user_skill_to_agent`). Both are writes to `agent_runtime`, so the skill is readable by the *next* tool call in the same run. Writes the **user-managed** tier (tier ②), so the user can still switch it off on the agent's Skills tab (Agents → an agent → Skills) — not the read-only tier ① an agent's declared `skills:` resolves to. | ungated, but **approval-gated by default** (see below) |
| `ask_user` | Asks the user 1–3 clarifying questions (each with 0–6 suggested answers, `multiple` for multi-select) and pauses the run on a LangGraph `interrupt` whose value is `{"type": "ask_user", "questions": [{id: "q1", question, options, multiple, required}, …]}`. A `required` question is one the agent cannot go on without (Deep research's "what should I research?"): the panel offers no Skip for it, and `resume_value` refuses a skip or a blank answer (422). The answer comes back through the HITL `/resume` path as `Command(resume={"answers": [...], "skipped": bool})` and becomes the tool's result. **Never approval-gated** (`BuiltinTool.gateable=False`: `resolve_interrupt_on` strips it from every layer, and its Agents-tab row is `approvalLocked` with `approval: false`). **Main agent only**: it refuses inside a sub-agent — an in-graph one detected from its checkpoint namespace (two or more `tools:` segments), an async task (plan 41, which runs top-level on its own thread) from the `async_task_id` the TaskRunner puts on its run context (read from LangGraph's run context, or from the context the tool was built with, `build_ask_user_tool(context=...)`) — and `YamlDeepAgent` drops it from explicit sub-agent tool lists. | a `conversation_id` exists **and** the run is interactive (`context.interactive`, false for a scheduled task's run) |
| `list_comments` | Plan 44 v2 — the **one read** of the comments, on demand: `path` (optional — one canvas document, validated like `add_comment`'s; omitted = every canvas document of the conversation), `status` `open` (default) \| `resolved` \| `all`, `limit` 1–50 (default 20, clamped). Returns a plain-text listing (format stated once in `harness/tools/canvas_comments/listing.py`, parsed by the chat's step view): a header `Canvas comments — {status} threads: showing N of M.`, then per document its threads — `[thread <id>] [open \| resolved by user \| resolved by you] «quote» — user\|you: comment` with the newest 10 replies indented — fenced in `<canvas_comments>` with `<canvas_` escaped, the note's per-piece caps (`notes.thread_text`), ≤ 8000 characters, the rest counted. One store statement (`DocumentCommentStore.list_threads`: the threads plus a lateral join on their replies), read-only — **not** counted against the write budget. The per-turn note already lists the open threads; this is for resolved ones or more than the note shows. | same as the two writes below |
| `reply_to_comment` | Plan 44 v2 — comments are the user's instruction channel on a canvas passage. Adds a reply (`author='agent'`) under an **open** thread of the run's conversation: `thread_id` (the id the turn's canvas note lists), `body` 1–2000. Recorded on the document's latest version. There is **no resolve tool**: the agent never resolves a thread — the user does, from the canvas. | the conversation has **at least one canvas document** (see below) **and** the run is not a background task |
| `review_suggestions` | Plan 44, Phase 4.6 — the user's **pending suggestions** (Suggesting mode: one set per document, the proposed text on its `base_version`, `conversation_file_suggestions`): `path` (validated like `add_comment`'s), `decision` `accept` \| `reject`. Used **only when the user explicitly asks** (prompt + canvas note). `reject` deletes the set — no version, no file change (*Rejected the user's suggestions on brief.md; the document is unchanged.*). `accept` only when the set's base is the document's **latest version** and the file still holds that version's text: the proposed text is written into the document's file through the run's `ConversationFiles.edit` — the same compare-and-swap read-modify-write `edit_file` uses, with the run's slug and run id — so the bridge's run-end capture records it as the **agent's** next version (change shine, seen markers moved, as after any agent edit); then the set it applied is deleted (`DocumentSuggestionStore.delete(..., saved_at=)`, so a set the user saved again meanwhile survives). A set on an older version, or a file the agent changed earlier this turn, is refused with *ask the user to review them in the canvas* — never merged. No set → *There are no pending suggestions on that document.* Refusals are `Could not apply\|reject\|review the suggestions: …`. **Not** counted against the comment-write budget. | same as the comment tools, plus the run's conversation files |
| `add_comment` | A new thread (`author='agent'`) on a passage of a canvas document's **latest** version: `path`, `quote` 1–300, `body` 1–2000. The quote is found in the canvas text — the markdown with its syntax stripped, mirroring the UI's `buildTextIndex` (`harness/conversation_files/anchors.py`) — exactly, across whitespace, or with the quote's own marks removed; the anchor stores the text it matched plus ≤ 120 chars of context each side. The agent's file is recorded as its version first (the run-end capture's own step, idempotent), so a quote from this run's draft is found. Meant for an assumption or a question while drafting — never to chat. | same |
| `start_conversation` · `list_conversations` · `rename_conversations` · `pin_conversations` · `archive_conversations` | The user's own conversations (plan 57): start one nested under this one, or list, rename, pin and archive theirs. See below. | `context.manage_conversations`: the bridge sets it for a person's own chat, never for a scheduled task, a workflow or a trial; and never in a background task |
| `look_back` | Finds or reads what was said earlier in this conversation, in the part a compaction folded away: `words`, `message` or neither, and `page`. No argument names a file: it reads the history of the run's own thread. A read. See [context-compaction § Looking back](../flows/context-compaction.md#looking-back-at-what-was-folded). | the run has a conversation's files; every node of the tree gets it, whatever its tool list (`DeepAgent.look_back_tools`) |
| `user_guide` | One page of the app's user guide (`page`: `guide/connectors`). A read. See below. | the image has the guide |
| `user_setup` | What the user has set up: connectors and whether each works, the services they could still connect, schedules, workflows, their own agents, model providers, each with the page it is on. No arguments, a read. See below. | the conversation tools' gate |
| `notify_user` | A push notification on the user's phone with a short text of the agent's own (`message`, at most 200 characters), while it works. Never asks. See below. | `context.notify_user`: the bridge sets it for a chat and for a schedule's run, never for a trial or an agent behind a command; and never in a background task or a workflow's step |
| `build_workflow` · `workflow_node_schema` · `workflow_options` · `workflow_read` · `workflow_open` · `draft_patch` · `workflow_test_step` · `workflow_finish` | Build a workflow, or change one (group **Automations**). Card tools. `workflow_finish` asks in every mode and then saves it and puts it live; `workflow_test_step` asks in every mode when the step changes something outside. See [workflows § Workflows an agent builds](../flows/workflows.md#workflows-an-agent-builds). | `context.build_workflows`: the bridge sets it for a deep agent in a chat with the user, never for a private chat, a schedule's run, a trial, a workflow's step or a hidden agent; and never in a background task |
| `list_schedules` · `create_schedule` · `update_schedule` · `delete_schedule` | The user's schedules (group **Automations**). All but the list ask, in every mode. See [scheduled-tasks § Schedules from the chat](../flows/scheduled-tasks.md#schedules-from-the-chat). | the conversation tools' gate |

**The conversation tools (plan 57).** `harness/tools/conversations/` only asks: the bridge does everything and checks every call again (`POST /v1/internal/conversations/{id}/start|list|change`, with the user and the run that calls). A change names each conversation by id **and** the title it has now: the approval card can show titles, and the bridge skips a pair that does not match, so what the user approved is what is changed. Up to 50 for one call; nothing deletes. `start_conversation` is limited to 3 for each message of the user, in every approval mode. Rules and the way the result comes back: [conversation-management § A conversation the agent starts](../flows/conversation-management.md#a-conversation-the-agent-starts).

**What the user has set up, and the user guide.** The map of the app in the prompt (`platform_prompt.py`) is short and the same for everybody, so it stays in the provider's cache. The details are read when they are needed:

- `user_setup` (`harness/tools/user_setup/`) asks the bridge (`POST /v1/internal/conversations/{id}/setup`, the same `calling_run` check; `engine/account/setup_overview.py`). Names, states and ids only: never a key, an account's address, a prompt or a workflow's steps. At most 50 of a kind; workflows the agents service did not give are said to be missing and the rest still comes.
- `user_guide` (`harness/tools/user_guide/`) reads one page of the guide people read under `/docs` (`agentic_ui/docs/src/content/docs`: `guide/` and `mobile/`), copied into the image by the agents `Dockerfile` through the named build context `user_guide`, so there is one guide. Every deep agent has it, sub-agents too; the pages are listed in the tool's description, and only a listed page is opened. **A change in the guide reaches the agents with their next image**, so bump `agents` too when it matters.
- The prompt also gives the addresses an answer may link to (`LINKS`, `SETTINGS_LINKS`); the agentic UI opens them in place ([frontend-architecture](frontend-architecture.md)).

**A notification on the user's phone.** `notify_user` (`harness/tools/notify_user/`) only asks: the bridge checks the answer it comes from, allows 3 for each answer, and knows whether there is a phone and whether the switch is on (`POST /v1/internal/conversations/{id}/notify`). Its result says in words what became of it, so the agent never claims a notification that was not sent. It is a UX tool, so it never asks in any mode: only the user's own phone rings, and nobody is there to approve it in a schedule's run. The whole flow: [notifications § An agent's own notification](../flows/notifications.md#an-agents-own-notification).

**The comment tools (plan 44 v2).** One read, two writes. Gate: `NativeToolContext.comments_available` — a `user_id` and `conversation_id`, `has_canvas_documents`, a write budget, and no `async_task_id`. `has_canvas_documents` is probed by `DeepAgent.ensure_built()` before the graph is assembled (`_probe_canvas_documents`: one `DocumentVersionStore.document_paths(limit=1)` — the same version rows the per-turn canvas note reads; fail-open to *no tools* on any error) because the registry's builders are synchronous. Scope comes from the run config, never from a tool argument; every store statement filters on user and conversation, so another conversation's thread id is "not found". **Not HITL-gated** (a comment is not a document edit and nothing leaves the conversation) but **bounded**: a `CommentWriteBudget` the agent instance owns (one per run — a `/stream` or a `/resume` builds its own) gives the two write tools **10 writes per run** together (`list_comments` only reads and spends none); an attempt that reaches the store spends one, the 11th returns `Could not …: you have made the 10 comment changes allowed in one turn…`. Every refusal is a `Could not reply|comment|list comments: …` string (no such thread in this conversation, already resolved, a reply id, the quote is not in the document, the document's 200 threads / the thread's 50 replies, too long); only an unexpected database error reaches `ToolErrorMiddleware`. The prompt explains them in `documents_prompt.py` (`PromptContext.has_canvas_comments`, the same gate). Writes go through `DocumentCommentStore.agent_reply / agent_thread`, under the per-document advisory lock and the store's encryption.

Registration order in `registry.py` is the attach order: `remember → forget → search_past_conversations → render_chart → view_image → present_artifact → start_page → present_page → create_skill → ask_user → list_comments → reply_to_comment → add_comment → review_suggestions → start_conversation → list_conversations → rename_conversations → pin_conversations → archive_conversations → look_back → user_guide → user_setup → notify_user`, then the seven workflow tools, which `harness/tools/workflow_builder/tool.py` registers itself (the workflow engine they need reads the registry). These are **not** toggled in the Agents tab: `remember` and `search_past_conversations` follow the Personalization prefs above, while `render_chart`, `present_artifact` and `create_skill` are always on.

---

### Provenance on agent-authored skills

`create_skill` passes `created_by_agent=<slug>` into `add_custom_to_user`, which
stamps three fields on the pool entry (`SkillManifestEntry`, `schema/skills.py`):

| Field | Value for an agent-authored skill | Value for a user upload |
| --- | --- | --- |
| `origin` | `"agent"` | `"user"` (the default) |
| `created_by_agent` | the authoring agent's slug | `None` |
| `created_at` | ISO-8601 UTC | the same |

The fields stop at the agents service for now — the bridge contracts and
`toUserSkill` in `shared/lib/schemas.ts` are field-whitelisted, so surfacing an
"authored by your agent" badge needs them added there too.

### The delegation gate: `start_async_task` (plan 41)

Every sub-agent is a background task, so delegation is `start_async_task`, a builtin gated by default; `message_agent`, `check_subagent`, `cancel_async_task` and `list_async_tasks` are not gated by default (the user drives them through the orchestrator). `message_agent` and `check_subagent` (`harness/async_tasks/talk.py`, plan 56) carry words between two agents one step apart, or read a sub-agent's session, and grant nothing. An agent with sub-agents has both; a sub-agent without any has only `message_agent`, to the agent that started it. There is no blocking `task` tool.

One trace of that old name stays on purpose: `AgentSpec` still reads a stored definition's `hitl.task` and rewrites it to `hitl.start_async_task` on load (`DEPRECATED_GATE_KEYS`; the new key wins when both are stated), because dropping it would silently remove a gate from an older definition. Users' stored per-tool choices were migrated by the bridge (migration `0046`).

### Default gates

`BuiltinTool.hitl_default` (`harness/tools/builtins.py`) marks the tools that ask by default, and `builtin_hitl_defaults()` feeds them **under** the agent's own gates (the merge is in *Approval: four layers* below). `create_skill` is one; starting, renaming, pinning and archiving conversations are others. Like every default gate except `execute` (locked), the user may turn it off for an agent: the agent builder saves that choice as the user's approval preference, and `validate_definition` (`harness/abstractions/user_agents.py`) only refuses a spec gate that names a tool the agent lacks, gates `ask_user`, or clears `execute`.

## Phase 3b — What the model is shown: tools on demand (plan 59)

A run may hold hundreds of tools; the model sees a short, fixed list. Every provider caches a request from its beginning (tools, system prompt, then the conversation), so one tool added or removed throws away the cache of everything behind it, and with eleven connectors the definitions alone were 56,000 of the 87,000 tokens of a one-line question. So **no MCP tool and no grouped built-in is ever sent as a tool**. The model has three instead, the same bytes in every run:

| Tool | What the model gets | What the chat shows |
| --- | --- | --- |
| `discover_tools(source?, words?)` | The services connected and the built-in groups; one service's tools, a line each (our cut of the description, at most 110 characters); or the tools whose name or description has the words | The service's logo and "See what Gmail offers", with how many tools; several services as a row of logos. Never the list |
| `load_tools(names)` | The full description and schema of up to 10 tools | The tools' names in words, each with its service's logo. Never a schema |
| `use_tool(name, arguments)` | The tool's own result | **Nothing of it anywhere**: the step, the approval card, the records and the metrics show the real tool |

`ToolsOnDemandMiddleware` (`harness/middlewares/tools_on_demand.py`) is the one place that knows. The real tools stay registered in the graph; at the model's boundary the middleware takes them out of the request, writes the earlier calls of the history back as the `use_tool` calls the model made, and turns a `use_tool` call in the reply into the call it stands for. Everything after it (approval mode and gates, the tool node, sources, metrics) sees an ordinary call. Arguments that do not fit the schema stay a `use_tool` call, whose answer says what is wrong: nobody is asked to approve a call that cannot run. The live stream unwraps the envelope as it arrives (`StreamedEnvelope` in `harness/tools/on_demand/names.py`, read by the normalizer).

- **What is connected** is in the `<context>` line of the user's message (`Connected services: GitHub, Gmail.`), only when it differs from what the conversation was last told. So "what do you have access to?" is answered at once, and connecting something changes neither the tool list nor the system prompt.
- **Built-in tools** are never taken from an agent. The ones needed only when the user asks for what they do are grouped (`BUILTIN_GROUPS` in `harness/tools/on_demand/catalogue.py`: conversations, canvas, charts, skills, notify the user, automations). A new built-in of that kind goes in a group. The groups are part of the fixed description, so they change only with a release. `build_workflow`'s result carries the definitions of the other tools of its group, so a build loads one tool.
- **No embeddings and no index**: `words` matches names and descriptions.
- **Limits**: the catalogue holds only what the run was given (the user's choices, `MAX_TOOLS_PER_RUN`, `MCP_MAX_SERVERS_PER_USER`), so nothing here can widen it.

The first use of a service costs one to three more model steps; a loaded tool stays in the history and is not loaded again. Measured on Claude Haiku 5.5 with eleven connectors, the same eleven questions cost 66% less, and a conversation starts at about 25,000 tokens instead of 86,000.

---

## Phase 4 — What a user can change, and how

The **Tools** section of an agent's page switches **MCP tools only**, and in two directions: **disable** a tool the agent declares, or **enable** any other tool of the user's MCP servers for just this agent (their rows come from the bridge's stored snapshot of each server). Builtins show there but cannot be switched (they're managed as in Phase 3). The choices are rows in the bridge's `chat_db`, sent to the agents service on the next run's config. Matching is by the canonical cache key. One tool is switched with `POST …/tools/enabled` (`{toolKey, enabled}`); a server's switch flips all its tools with `PUT …/tools/enabled` (`{toolKeys, enabled}`, up to 500 keys), one manifest fetch and one transaction — an unknown key (404) or a builtin (400) refuses the whole batch and stores nothing.

```mermaid
flowchart LR
    UI["Agent page → Tools<br/>switch an MCP tool or a whole server"] --> BR["bridge<br/>POST /v1/agents/.../tools/enabled (one)<br/>PUT /v1/agents/.../tools/enabled (batch)<br/>CSRF + validate_userId"]
    BR --> TP["user_agent_tool_prefs<br/>one row per override"]
    TP -. next run, on the run config .-> RD["context.tool_config<br/>enabled / disabled / approvals"]
    RD --> APD["(declared ∪ enabled) − disabled<br/>BaseAgent._filter_live_tools"]
```

| Key fact | Value / detail |
| --- | --- |
| Effective set | `(declared_mcp ∪ enabled) − disabled`, computed in `BaseAgent._filter_live_tools` over the run's live MCP tools only |
| Scope | per `(user, agent)` — never bleeds across users or agents |
| Store | `chat_db.user_agent_tool_prefs` — one row per choice, keyed `(user_id, agent_slug, tool_key)`. `state` = `disabled` \| `enabled` \| `NULL` (**MCP only**); `requires_approval` is tri-state. Migrations `0021`–`0023`. |
| Catalog source | the agents service lists only the MCP tools the agent declares (it holds no MCP catalogue); every other MCP row — the tools of the user's own and vendor servers — is added by the bridge (`user_server_tool_rows` in `engine/agents/tools.py`) from each server's approved tool snapshot |
| Natives | never enter either set — the bridge refuses a `state` for a builtin, and the filter only considers the run's MCP tools, so `present_artifact` can never be disabled |
| Applies to | deep agents only — LangGraph agents expose no tool model |

### The user's servers — the Plugins library (plan 39 B3, plan 46)

Each user has their own set of MCP servers (`chat_db.user_mcp_servers`, the registry): vendor servers picked from the catalogue (`mcp_catalogue_entries`, bundle kind `catalogue`) and servers they added themselves (`r-<slug>`, kind `remote`). There are no built-in servers — a user who wants Tavily adds it with their own key. The registry, OAuth and the per-run bundle are in [mcp-servers.md](../flows/mcp-servers.md); what matters for the harness is how the bridge shapes the tool rows and the run's `tool_config`:

| Where | Rule |
| --- | --- |
| The agent's tool rows (`GET …/tools`, `_fetch_tool_manifest`) | The agents service's baseline rows (the prebuilt tools and the agent's declared MCP tools) pass plan 39's filter, which marks each declared MCP row with whether its server is installed (`serverInstalled`). The bridge then appends one row per **approved** tool of each enabled server (`user_server_tool_rows`): `enabled: true`, `onByDefault: true`, `approval: true`, `declared: false`, `serverId`, `serverKind` (`catalogue` \| `remote`), `trusted` (mirrored, unused for approvals). Every row's `category` comes from its server's hints (display only) and its gate is never locked. A server whose health is `changed`, `blocked` or `auth_required` lists its tools as unavailable with the reason |
| The run's `context.tool_config` (run manager, at run start) | `enabled` keys whose server is not installed are dropped (plan 39; `disabled` and `approvals` untouched). Then `connectors.switch_on` adds every tool the user's connectors leave on ([connectors.md](../flows/connectors.md)), and `default_ask_first` writes `approvals[key] = true` for every tool of a user-added server the user has not chosen for — Ask first is on by default; an explicit choice wins |

- **Q6 — an agent-declared server always loads.** Declared tools come from `agent.yaml`, not from `enabled`, so the run filter never touches them; the Tools tab shows them with `serverInstalled: false` so it can say the server is not in the user's Plugins. Only catalogue servers can be declared: a declared `r-…` key is a spec error (`validate_definition`), so a shared or imported agent can never point at someone's private server.
- **A hidden row is an unknown tool.** Because the filter runs where the manifest is fetched (`_fetch_tool_manifest`), `POST`/`PUT …/tools/enabled` and `PUT …/tools/approvals` on an undeclared tool of an uninstalled server are a 404, like any unknown key.
- **On by default, Ask first on.** Whatever the user added (called a connector in the app, [connectors.md](../flows/connectors.md)) is on for every agent (`onByDefault` on the row, `connectors.switch_on` on the run), whichever way it is let in; taking a tool off one agent is a choice on its Tools tab.
- **Trust plays no part.** Every server's hints become its tools' category (display only); no row is locked for an untrusted server, and the mode alone decides (`ask_changes` asks every MCP tool, `autopilot` none), except for a reviewed connector's own rules (below).
- **Removing a server deletes its choices** — every `<server_id>/…` row of `user_agent_tool_prefs`.

---

## Phase 5 — User-authored agents inside the same harness

A user can build their own agent (the agent builder under `/agents`), and the point of the design is that **nothing about the harness changes**: the same `AgentSpec`, the same `YamlDeepAgent`, the same four tool classes, the same override sets. A user-authored agent cannot express a capability a platform agent cannot — because the prompt is user data but the *capability surface* stays platform-governed.

```mermaid
flowchart LR
    SPEC["user's agent.yaml<br/>tools: [mcp refs, native names]"] --> VAL["validate_definition()<br/>offered model · known natives · no r-… MCP refs<br/>gate keys · quotas · path confinement"]
    VAL --> RES["resolve_agent_definition(slug, owner_user_id)"]
    RES --> BUILD["YamlDeepAgent → build_deep_agent<br/>identical to a platform agent"]
    BUILD --> OVR["(declared ∪ enabled) − disabled<br/>from the run config"]
```

| Guarantee | How it holds |
| --- | --- |
| No user-supplied tool code | `tools:` entries are *references* — an MCP `server/tool` pair (checked when the agent runs, against the run owner's servers; a user's own `r-…` server is refused at save), or a native name validated against the in-code registry. There is no path by which a spec contributes executable code. |
| `execute` always asks | `locked_gates()` is merged last at run time and `resolve_interrupt_on` then forces `execute` by name, at every depth (sub-agents and Try-it trials resolve through it too); `validate_definition` and the spec loader (`AgentSpec.reference_errors`) reject `hitl: {execute: false}`. `GET /builtin-tools` lists `execute` only where sandboxed execution is active. The other default gates are the user's choice per agent (their approval preferences, set from the builder or the agent's Approvals tab), not a floor in the spec. |
| Models come from the user's offered list | A model is a `provider:model` spec, not free text: the bridge refuses a save whose models are not offered by one of the user's **active** providers (`422 model_provider_inactive`, [keys-and-providers](../flows/keys-and-providers.md#phase-2--the-picker-rule)), and a run on a provider that is off or broken is refused before it starts. |
| Definitions are config, never code | `extra="forbid"` on every spec model; the agent folder accepts `.md/.txt/.yaml/.yml` only, ≤20 of the user's own files (prompts not counted) and ≤100 in all, ≤256 KiB each, ≤1 MiB total, depth ≤3; a user agent's prompt (main or sub-agent) ≤64 KiB. No cap on how many agents a user has or how many versions an agent keeps. |
| Overrides work identically | The rows are keyed on `(user_id, agent_slug, tool_key)`, so a user agent and a platform one are handled the same way and two users' same-named agents cannot alias. |
| Sub-agents can only narrow | A sub-agent's `tools:` must be a **subset of the tools of the agent above it** (the agent's own declared tools for a top-level one) — `AgentSpec` refuses anything else at parse time, for platform and user agents alike, so delegating is never a route to a tool the agent was not given. At run time the sub-agent's MCP tools are picked from the parent's **already-filtered** set, so a tool the user switched off for the agent is absent for its sub-agents too. |
| Skills are references too | `skills:` must name skills already in the user's pool. Nothing is copied: the names ride in the `/default_skills/` mount's store namespace and resolve against the pool on each read, so the mount cannot drift from what the user actually holds. It is write-denied and layered *after* the user-enabled tier, so skills can be added to but never removed. See [agent-development](agent-development.md). |

The agent's own definition folder is additionally mounted read-only at `/reference/`, so prompt-adjacent material (notes, checklists, examples) is readable on demand — but a run cannot rewrite its own definition, and therefore cannot edit its next system prompt.

### Sub-agent tools

`YamlDeepAgent.register_subagents` builds each spec sub-agent with its own model and tools:

| Spec | What the sub-agent gets |
| --- | --- |
| `tools:` empty or absent | **Everything the agent above it has in this run** — declared MCP tools (after the user's overrides), native tools and the always-on builtins, **minus `ask_user`** (only the main agent may pause the run on a question). The `tools` key is left off the `SubAgent`; `build_deep_agent` fills in the inherited list. |
| `tools:` non-empty | **Exactly those, never more.** Natives are resolved fresh; MCP refs are picked from the parent's filtered tools. A ref the parent does not have this run (switched off, or not served by its server this run) is skipped and logged as `yaml_subagent_tools_unavailable` — the list stays a restriction rather than widening to "inherit". |
| `model:` | The sub-agent's model; absent falls back to `model.subagents[name]`, then the main model. Allowlisted like every model id. |
| `subagents:` | Its own sub-agents (same keys, recursively), run as background tasks it starts with `start_async_task` — at most 3 levels below the agent, unique sibling names, no name repeated below itself, and each level's `tools:` a subset of what the level above may use. See [agent-development § Nested sub-agents](agent-development.md#nested-sub-agents-a-sub-agent-with-sub-agents-of-its-own). |

Approval gates are **never set per sub-agent**, so each one — at every depth — inherits the agent's resolved `interrupt_on` (re-resolved for its own tools, locked gates last) — giving a sub-agent a tool cannot route around that tool's gate.

---

## Where skills come from

Skills reach an agent through two mounts, and the split is by *when the content was authored*, not by which agent is running:

| Mount | Tier | Backed by | Writable |
| --- | --- | --- | --- |
| `/platform_skills/` (every deep agent) | platform | the image, at `harness/skill_registry/platform_skills/` (plan 44); the sandbox box has the document skills at the same path | no |
| `/default_skills/` (platform agent) | ① | the image, at `global/agents/<slug>/skills/` | no |
| `/default_skills/` (user-authored agent) | ① | `agent_runtime`, resolved from the spec's `skills:` against the author's pool | no |
| `/skills/` | ② | `agent_runtime`, the `agent_skills` rows for this (user, agent) | no |

**The rule is build-time content on the volume, runtime content in the database of the service that consumes it.** A platform agent's bundled skills ship in its image: identical for every user, never written at runtime, and not tamperable — so they stay a directory. Everything a *user* owns is a row.

Both database-backed mounts are one `StoreBackend` over one `SkillStore`, namespaced `(user_id, agent_slug, tier)`; only the tier keeps them apart. The store dispatches **per skill**: a `custom` pool entry reads its `skill_files` rows, a `global` one reads the shared catalogue on the volume. Doing that inside the store is what lets the mount stay a plain `StoreBackend` and inherit its directory synthesis — `ls` splits keys on `/` and reports the first segment as a directory, which is exactly what `SkillsMiddleware` discovery needs.

The bridge proxies the Skills tab to this service, so those reads **fail when the agents service is down**. Deliberate — a stale answer about which skills an agent is running with is worse than no answer.

See [database-schema](../architecture/database-schema.md#agent_runtime-tables) for the three tables.

---

## Sharp Edges and Behavioral Notes

- **`view_image` returns a `ToolMessage`, not a string.** It is the only native
  tool that does, because the image has to reach the model as a content block —
  which also means it needs the tool call's id, injected via
  `Annotated[str, InjectedToolCallId]` on the args schema (LangChain strips it
  from the model-facing schema, so the model never sees or supplies it).
- **Zooming is a second look, and it depends on the first.** A `region` is in
  pixels of the full image, which the model cannot guess, so every `view_image`
  result leads with a text block stating the dimensions. The loop is: view
  whole → read the size → call again with the region worth reading closely.
  Region handling is deliberately forgiving in one direction and strict in the
  other: a region overshooting an edge is **clamped** (a model estimating
  coordinates off a previous look routinely overshoots, and failing costs a
  round trip to learn nothing), while one that misses the image entirely is an
  error naming the real dimensions.
- **A crop is rescaled, not returned at native size.** Below `MIN_DETAIL_EDGE`
  (768px) it is enlarged — the point of a zoom is to read something small, and
  eighty pixels of text is eighty pixels either way — but never past
  `MAX_UPSCALE` (6x), beyond which there is no information left to recover.
  A crop over `MAX_DETAIL_EDGE` (2048px) is shrunk, so a zoom cannot return
  something bigger than the full view. Transparency survives (PNG); everything
  else re-encodes as JPEG q88.
- **Prose arguments are un-double-escaped before saving.** A model sometimes sends a long multi-line argument with its line breaks escaped twice, so the tool receives a literal backslash + `n`; saved as-is, a SKILL.md becomes one line whose `#` title swallows the document. `create_skill` (its `instructions`) and `remember` (`summary`, `content`) pass their text through `harness/tools/text_args.py::undo_double_escaping`, which only acts on text with **no** real line break that **does** contain `\n` — so genuine backslash sequences in normal prose survive. It is deliberately not applied to `write_file` / `edit_file` contents, where a one-line script may legitimately contain `\n`. The UI's approval preview applies the same rule (`undoDoubleEscaping`), so what you approve is what gets saved.
- **`view_image` maps extensions to mime types itself**, rather than calling
  `mimetypes.guess_type`, which reads the host mime database. The agents image
  does not know `.webp` there, so a format the tool advertises would have been
  refused depending on where it ran.
- **How a tool step looks in the UI is decided per tool — and never as raw JSON.**
  A step is a row (icon, a title built from its arguments — *Read report.csv*,
  *Search "x" in skills* · *2 files*; `features/chat/lib/toolPresentation.ts` — its
  time and approval state) that opens, height-animated, onto the tool's own view
  (`message_parts/ToolCallViews.tsx` → `ToolStepBody`, the views in
  `message_parts/tool_views/`): `ls` / `glob` as file chips relative to the listed
  folder (folders first; deepagents' *No files found* reads *Empty folder*), `grep`
  as file chips (counts in count mode; in content mode a chip opens that file's
  lines with the match highlighted), `read_file` as its row alone (*lines 1–6* from
  deepagents' `@@ lines A-B of T @@` header), `write_file` as the file by type
  (Markdown rendered, CSV a table, code highlighted, clipped with *Show all*; while
  its arguments stream, *Writing summary.md…* with the text so far, read leniently
  from the partial JSON), `edit_file` a diff, `list_async_tasks` as each task's name
  with its status icon. `message_agent` and `check_subagent` that went through are rows
  of the conversation, not steps ([async-subagents](../flows/async-subagents.md#agents-half--a-task-and-its-parent-talk-plan-56)).
  **Every tool of ours has a name in words** (`common:lib.tools.<tool_name>`, seven
  languages) **and an icon** (`TOOL_PRESENTATION`); `tests/agentic_ui/tool-presentation.test.ts`
  reads this service's sources and fails for one that lacks either. `execute` is a row
  titled by the call's optional `description` (else a phrase from the command, *Run
  the tests*) over one dark command panel (`tool_views/ExecutePanel.tsx`): `$ command`
  (a long one cut to its first line with *+N lines*), the output behind a chevron,
  and a footer with the sandbox's notes and the outcome (*✓ Success*, *exit 1*,
  *Stopped: time limit*, *Waiting for approval*); a result too large for the
  context shows where it was saved and its head/tail, never the model's
  instructions. **A failure keeps that view** and adds one human line under the row
  (`tool_views/StepErrorLine.tsx`, wording in `lib/toolOutcome.ts`): *Couldn't read
  budget.xlsx — file not found*; an MCP server's auth failure reads *Linear needs
  reconnecting* with a link to Plugins, a timeout *Acme CRM didn't answer
  (30 s)*. A gated call looks exactly like the same tool's step plus a *Needs
  approval* chip (the decision is the composer card's); a declined one is muted with
  *You declined: …*. The block's title skips failed and declined steps. The canvas
  comment tools keep their comment views (`message_parts/CommentToolViews.tsx`):
  *Commented on brief* / *Replied to a comment on brief* / *Read the comments on brief*,
  the passage as a muted «…» line, the agent's words as a quoted card, a `Could not …`
  result as one destructive line (meta *not posted*); `review_suggestions` is titled by
  where it stands (`reviewSuggestionsTitle`). An MCP tool is titled **Server · Tool**
  (*Tavily · Search*) from the user's server list (`lib/mcpToolDirectory.ts`, through
  `McpToolOriginContext`), else from a `server__tool` or `server/tool` name; its
  arguments are one short note without what the row's note already says (*max results
  5 · search depth advanced*), its pages source cards for a server marked *Searches
  the web*, any other result rows / a tree (`message_parts/JsonResultView.tsx`,
  parsing in `lib/jsonResult.ts`: one row per record, the title a safe link, up to four
  facts) or a Markdown preview with no raw HTML and no remote images
  (`UntrustedMarkdown`); images the tool returned beside its text (see
  [agui-protocol.md § Image results](agui-protocol.md)) show as tiles. MCP output is
  **untrusted**: links are http(s)-only with `noopener noreferrer nofollow`, and a
  result the bridge cut at 16,000 characters is closed at its last complete member and
  says it was cut. Unrecognised output falls back to readable text, never a JSON box.
  The parsers read the real formats; a change upstream should come with a case in
  `tests/agentic_ui/tool-calls.test.ts` / `tool-step-views.test.tsx`.
- **`present_artifact` is always on; native builtins can't be disabled here.** Only MCP tools can be switched. The bridge refuses to store a `state` for a builtin, and `_filter_live_tools` only ever considers the run's MCP tools, so even a stray row naming a native is inert. `remember` / `search_past_conversations` are turned on/off via the Personalization prefs, not this section.
- **Framework builtins are un-disable-able.** They enter through `create_deep_agent`, downstream of every user choice. Neither the Tools section nor an override row can touch `write_todos`, `read_file`, etc.
- **The agents service lists declared MCP tools only.** `list_agent_tools` holds no MCP catalogue and opens no session: a declared MCP tool's row carries its key and name, an empty description and category `destructive` (its server's hints are read only when a run opens the session). Every other MCP row comes from the bridge, from the user's own servers — a per-user list the agents service never holds.
- **MCP off: declared MCP tools list as unavailable.** With `MCP_GATEWAY_URL` empty each declared MCP ref is listed with `available=false`, `unavailableReason="MCP is not enabled on this deployment"` (`MCP_DISABLED_REASON`) — the same fields a builtin without its sandbox gets. At run time `_filter_live_tools` returns `[]` with one INFO `agent_tools_mcp_disabled` rather than the `agent_tools_missing` WARNING.
- **Overrides are fail-open.** A run config that carries no override fields, or junk in them, coerces to two empty sets (`key_set` in `harness/tools/gates.py`) — never a silently emptied tool set. The safe default is the agent's declared baseline.
- **One UI boolean means two opposite things.** For a tool the agent *declares* (on by default) "off" is a stored row and "on" is the absence of one; for an undeclared MCP tool it is mirrored. Writing back-to-default as a deleted row is what keeps the table proportional to real choices instead of accumulating rows meaning "normal".
- **One owner for the choices.** `list_agent_tools` reports the **baseline only** — declared MCP tools on, everything else off — and the bridge overlays the user's rows. The agents service holds no opinion about what the user chose, so there is no second copy to disagree with.
- **Reserved names win over MCP.** `utils/mcp_sessions.py` never lets an MCP tool take a prebuilt tool's name or `task` (it is prefixed, or dropped with `mcp_tool_name_collision`), and `DeepAgent._apply_live_tools` still drops any live MCP tool whose name collides with a reserved deepagents builtin, so a rogue server can't shadow `read_file`.
- **The request never carries tools.** `config["tools"]` is not sent by the bridge and not read by `BaseAgent`. A `YamlDeepAgent` is the only thing that populates `config_tool_names`, from its spec; the user's choices arrive separately as `tool_config`.
- **LangGraph agents are unaffected by all of this.** They bind their own tools inside their nodes; none ships today.
- **A user agent can never shadow a platform one.** Resolution checks the platform cache *first*, and creation rejects a reserved platform slug outright — so the per-agent tools endpoint is never ambiguous about which agent it is configuring.
- **Python deep agents declare no MCP tools.** Without an `agent.yaml` spec, `config_tool_names` is empty, so a Python deep agent gets framework + native builtins only.

---

## Source tools and citations (plan 42)

A **web search tool**'s results are **citable**: the agent ends a sentence with `[src:ID]`, and the chat renders the marker as an inline citation — but only for an id a tool really returned. A tool is a web search tool when its MCP server is flagged `web_search` — a catalogue or custom server whose bundle entry the bridge flags (`schema/mcp_access.py`); the bundle is the only source of the flag. `utils/mcp_sessions.py` stamps the flag on every tool (`metadata["mcp_web_search"]`), and `BaseAgent.is_web_search_tool(name)` answers from the run's attached tools — per run, never process-wide. No other tool is ever cited, whatever links it returns: a GitHub, Notion or Linear answer, or a file the agent read, is the user's own data, not a page the agent looked up. The harness side is the readers and one middleware:

| Piece | File | What it does |
| --- | --- | --- |
| Generic reader | `harness/sources/extractors.py` `extract_generic` | Reads every web search tool's result (Tavily's included), so a newly flagged search server cites with no code: JSON objects carrying a link (`url` / `link` / `href` / …, title from `title` / `name` / …, snippet from `content` / `raw_content` / …; each gets `"cite": "[src:ID]"` first — Tavily's MCP server answers `{"results": [{url, title, content \| raw_content}], "request_id": …}`, and its `request_id` is never a source), then `Title:` / `URL:` / `Content:` blocks (Tavily's older answer; each `Title:` line becomes `[src:ID] Title: …`), then markdown links. `extract_sources(name, content, web_search=…)` / `has_extractor(name, web_search=…)`: no flag, no sources |
| Extractor registry | `harness/sources/extractors.py` | `EXTRACTORS`: web search tool name → its own `extractor(content) → (list[Source], rewritten content)`, for a server whose answer the generic reader misses. Empty today. An entry never makes a tool cite — only the flag does. |
| Ids | `harness/sources/ids.py` | `source_id(url)` = first 6 hex of `sha256(normalised URL)`; normalising lowercases scheme and host, drops `www.`, the fragment, `utm_*` and a trailing `/` (not the root's). Two pages that clash on 6 inside one result both get 8. `id_matches_url(id, url)` checks a source that arrives from outside a tool call (a share snapshot's, inserted into a continued conversation) |
| Schema | `harness/sources/model.py` | `Source{id, url, title, snippet, tool}` — `url` http(s) only, ≤ 2048, no credentials, `utm_*` stripped; `title`/`snippet` ≤ 300, control/bidi characters stripped, whitespace collapsed; `tool` ≤ 100. A page whose URL fails is dropped (its title stays unmarked) |
| Middleware | `harness/middlewares/sources.py` | `SourcesMiddleware(is_web_search_tool=…)`: runs the tool, extracts (a web search tool's result only; without the injected check nothing cites), rewrites the `ToolMessage` the model sees, stamps `response_metadata["mx_sources"]` (→ the `SOURCES` AG-UI event) and, on the async path with a user + conversation, upserts into `agent_runtime.conversation_sources`. Guaranteed by `DeepAgent._run_middleware` on the main agent, every sub-agent and every task node, directly outside `ToolErrorMiddleware` |
| Middleware | `harness/middlewares/tool_images.py` | `ToolImagesMiddleware`: every image of a tool result is saved to `/large_tool_results/images/<call>/` and named in a note for `view_image`, and the model is shown at most `TOOL_RESULT_INLINE_IMAGES` (4) of them; on a Chat Completions model call it moves tool images into a user message (tool messages there are text only). Guaranteed by `_run_middleware` between `SourcesMiddleware` and `ToolErrorMiddleware` |
| Files | `harness/sources/file_links.py` | A marker is a chat device. As soon as the model asks for a `write_file` (`content`) or `edit_file` (`new_string`) — in `wrap_model_call`, on the model's own message, so the HITL approval card (which pauses in `after_model`), the checkpointed history and the tool all see links — `SourcesMiddleware` turns each `[src:ID]` in the text into a markdown link to the page (` ([imf.org](https://…))`; several ids → links joined by `; `). Ids resolve against the sources this agent was shown, then (async path) the conversation's stored ones; an unknown id is dropped, and so is a marker whose page the paragraph already links; markers in code spans and fences stay. The same rewrite runs again around the tool call as a safety net. The prompt also tells the agent to link pages in files and to keep the markers in its chat reply even when it repeats a file (seeing links in its own file call, a model otherwise copies them into the chat and loses the pills) |
| Prompt | `harness/prompt_engineering/prompts/citations_prompt.py` | "Cite What You Found", only when `PromptContext.has_source_tools` (one of the agent's tools is a web search tool: `has_extractor(name, web_search=is_web_search_tool(name))`). Tool descriptions never repeat it |
| What the browser gets | `harness/agui/normalizer.py` `_tool_card_close` | A result with valid sources is sent as an **empty** `TOOL_CALL_RESULT`: the card shows the pages from `SOURCES` (title, link), and the page contents stay with the agent. A malformed stamp sends the text as before |

**The provider's own search** (`harness/tools/native_web_search`, plan 06) is the one non-MCP web search tool: Deep Research binds it as `web_search(query)` when the run has no web search MCP server and its model's provider has `native_web_search` (OpenAI, Anthropic). It is not auto-attached (not in `registry.py`); the agent's `is_web_search_tool` names it, so its results take the same citation path.

**Adding a source tool:** flag its MCP server `web_search` on the bridge side (a catalogue entry's flag, or the user's choice on a custom server), which sends the flag in the bundle. The generic reader usually needs nothing more. Only when its results are in a shape the generic reader misses: record one real result of the tool into `tests/agents/fixtures/sources/<tool>.txt` (the exact `ToolMessage.content` string), write an extractor in `extractors.py` that finds each page's URL / title / snippet and marks it with `marker(id)` (reuse `_resolve()` for validation, ids and the 50-sources cap), register it in `EXTRACTORS`, and test it against the fixture. Nothing else changes — the middleware, the event, the prompt gate and the store all key on the flag and the readers. An extractor must be pure; anything it cannot read comes back unchanged and uncited (`extract_sources` logs `sources_extract_failed` with the tool name only).

**Sharp edges.** Only a successful `ToolMessage` is read (an error result or a `Command` passes through). Content given as a list of content blocks is read text block by text block. A result past 50 distinct pages keeps the rest uncited. The middleware never logs a URL, title or snippet (they carry the user's search terms), and a store write that fails or takes longer than 5 s is logged and skipped — the call still returns its marked result.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Native-tool registry + builtins + gates | [magenticx/agents/harness/tools/registry.py](../../magenticx/agents/harness/tools/registry.py) | `NATIVE_TOOLS`, `NativeToolDef`, `build_auto_attach_tools`, `resolve_native_tool` |
| Gate + selection rules | [magenticx/agents/harness/tools/gates.py](../../magenticx/agents/harness/tools/gates.py) | `resolve_interrupt_on` (the four-layer merge, locked last), `user_gates` (cache key → tool name), `strip_reserved_names` (an MCP tool may not shadow a prebuilt one), `trust_level`, `key_set`/`approval_map` |
| Builtin implementations | [magenticx/agents/harness/tools/](../../magenticx/agents/harness/tools/) | One folder per tool — `<name>/tool.py` plus a barrel fixing `harness.tools.<name>` as the import path: `remember/`, `forget/`, `memory_search/`, `charts/`, `view_image/`, `present_artifact/`, `create_skill/`, `ask_user/`, `canvas_comments/` (three tools — `tool.py` the two writes and their budget, `listing.py` the read), `canvas_suggestions/` (`review_suggestions`), `conversations/` (five tools and `client.py`, their calls to the bridge), `native_web_search/`, `deep_research/`, `workflow_builder/`. The cross-cutting modules stay at the package level: `builtins.py`, `registry.py`, `gates.py`, `approval_policy.py`, `text_args.py`. |
| Assembly + builtins | [deep_agent/build.py](../../magenticx/agents/harness/abstractions/deep_agent/build.py), [deep_agent/tools.py](../../magenticx/agents/harness/abstractions/deep_agent/tools.py) | `build_deep_agent`; `_builtin_tools`, `unique_by_name`, `_apply_live_tools` |
| MCP filter (`attach_tools`, cache keys, user choices) | [magenticx/agents/harness/abstractions/base_agent.py](../../magenticx/agents/harness/abstractions/base_agent.py) | `ToolConfig`, `attach_tools`, `_filter_live_tools`, `_build_tool_key_from_config` |
| YAML → spec tools (native + MCP) | [magenticx/agents/harness/abstractions/yaml_agent.py](../../magenticx/agents/harness/abstractions/yaml_agent.py) | `config_tool_names` seed, `_resolve_native_tools` |
| Per-(user, agent) override store | [magenticx/dialogue_bridge/engine/agents/tool_prefs.py](../../magenticx/dialogue_bridge/engine/agents/tool_prefs.py) | `read_prefs`, `read_config`, `set_enabled`, `set_approval`, `apply_to_rows` |
| Baseline tool rows | [magenticx/agents/utils/agent_tools.py](../../magenticx/agents/utils/agent_tools.py) · [router/agent_tools.py](../../magenticx/agents/router/agent_tools.py) | `list_agent_tools`, `baseline_gates` |
| Per-run MCP sessions | [magenticx/agents/utils/mcp_sessions.py](../../magenticx/agents/utils/mcp_sessions.py) · [router/inference.py](../../magenticx/agents/router/inference.py) | `open_mcp_sessions`, `resolve_servers`, `build_run_tools`, `_model_names`, `_bind`, `META_*`; the `attach_tools(mcp_tools.tools)` call |
| MCP tool hygiene + rug-pull hash | [magenticx/agents/utils/mcp_hygiene.py](../../magenticx/agents/utils/mcp_hygiene.py) | `TOOL_NAME`, `MAX_TOOLS_PER_SERVER`, `MAX_TOOLS_PER_RUN`, `sanitized`, `prefixed_name`, `tools_hash` |
| A server's own approval question | [magenticx/agents/utils/mcp_approvals.py](../../magenticx/agents/utils/mcp_approvals.py) | `asks_for_approval`, `ApprovingSession`, `declare_protocol`, `NOBODY_TO_ASK` |
| Tool keys | [magenticx/agents/utils/mcp_tools.py](../../magenticx/agents/utils/mcp_tools.py) | `build_tool_cache_key`, `get_tool_cache_key` |
| User-server tool rows, Ask-first default | [magenticx/dialogue_bridge/engine/agents/tools.py](../../magenticx/dialogue_bridge/engine/agents/tools.py) · [engine/agents/mcp_access.py](../../magenticx/dialogue_bridge/engine/agents/mcp_access.py) | `user_server_tool_rows`, `_tool_category`; `default_ask_first` |
| Bridge proxy | [magenticx/dialogue_bridge/router/agents/tools.py](../../magenticx/dialogue_bridge/router/agents/tools.py) | GET list, POST `tools/enabled` + `tools/approval`, PUT `tools/enabled` + `tools/approvals` (batches; CSRF) |
| User-agent spec validation (tool refs, gate keys, quotas), YAML import/export | [magenticx/agents/harness/abstractions/user_agents.py](../../magenticx/agents/harness/abstractions/user_agents.py) | `validate_definition`, `parse_agent_yaml`, `render_agent_yaml`, `_ALLOWED_EXTENSIONS` |
| Ownership-aware resolution | [magenticx/agents/utils/agents.py](../../magenticx/agents/utils/agents.py) | `resolve_agent_definition`, `_load_user_agent`, `_USER_AGENT_CACHE` |
| Frontend tool switches (agent page) | [magenticx/agentic_ui/src/features/agents/hooks/useAgentTools.ts](../../magenticx/agentic_ui/src/features/agents/hooks/useAgentTools.ts) | optimistic toggle, `getAgentTools` / `setAgentToolEnabled` / `setAgentToolApproval` |

---

## Two kinds of tool

Everything in the Agents tab is one of two kinds, and the distinction decides
what is configurable:

| Kind | Members | Enable | Approval |
| --- | --- | --- | --- |
| `builtin` | **framework (13)** `write_todos` `ls` `read_file` `write_file` `edit_file` `glob` `grep` `execute` and the five async-task tools — **native (35)** `remember` `forget` `search_past_conversations` `render_chart` `view_image` `present_artifact` `start_page` `present_page` `create_skill` `ask_user` `list_comments` `reply_to_comment` `add_comment` `review_suggestions` `start_conversation` `list_conversations` `rename_conversations` `pin_conversations` `archive_conversations` `look_back` `user_guide` `user_setup` `notify_user` `build_workflow` `workflow_node_schema` `workflow_options` `workflow_read` `workflow_open` `draft_patch` `workflow_test_step` `workflow_finish` `list_schedules` `create_schedule` `update_schedule` `delete_schedule` | never | configurable (fixed off for the UX tools, fixed on for `execute`, `workflow_finish`, `workflow_test_step` and the three that change a schedule) |
| `mcp` | the tools of the run's MCP servers (the user's catalogue and own servers) | configurable | configurable (counts in "Ask for selected tools"; every MCP tool asks in "Ask before changes", none in Autopilot, save a reviewed connector's own rules) |

**A builtin can never be enable-configured**, and not by policy. The framework's
are added by its middleware *inside* `create_deep_agent`, downstream of the
`tools=` list we hand it — we never hold them, so nothing stored could filter one.
The native ones are ours, but their presence follows the Personalization prefs
and the conversation, not this tab. `harness/tools/builtins.py` is the roster: one entry per tool with its
group, default gate, lock, and what its availability depends on.

### Availability is derived

Some builtins are conditionally present, and the catalog reports that rather
than dropping the row — a tool that silently disappears reads as a bug:

| Tool | Present when |
| --- | --- |
| `remember`, `forget` | `use_memory` |
| `search_past_conversations` | `search_past_convs` |
| `present_artifact`, `start_page`, `present_page`, `view_image`, `render_chart` | a conversation exists |
| `ask_user` | a conversation exists (and, per run, an interactive one) |
| `list_comments` · `reply_to_comment` · `add_comment` · `review_suggestions` (group **Canvas**) | a conversation exists — per run, only when it has a canvas document and the run is not a background task |
| `start_conversation` · `list_conversations` · `rename_conversations` · `pin_conversations` · `archive_conversations` (group **Conversations**), `user_setup` (group **App**, with `user_guide`, which every run has) | a conversation exists — per run, only in a person's own chat and not in a background task |
| `look_back` (group **Conversations**) | always, in sub-agents, schedules and workflows too |
| `notify_user` (group **Interaction**) | a conversation exists — per run, only in a chat or a schedule's run and not in a background task |
| the seven workflow tools and the four schedule tools (group **Automations**) | a conversation exists — per run, only in a chat with the user and not in a background task |
| `execute` | `SANDBOX_EXECUTION_ENABLED` (**default false**) **and** `SANDBOX_RUNNER_URL` set — then the workspace default is `RemoteSandboxBackend` and deepagents adds the tool (plan 11). Its args are deepagents' `command` and `timeout` plus an optional `description` (a few words on the command's purpose, the chat's step title), added by `PlatformFilesystemMiddleware` wrapping the stock tool; it never reaches the shell |

The first two are the user's preferences, which the agents service cannot see —
the bridge passes them on the catalog request rather than the far side guessing.

## Enablement: one pass

`BaseAgent._filter_live_tools` is the only place MCP selection happens:

```text
(declared ∪ user-enabled) − user-disabled
```

It lives on the base, not on `YamlDeepAgent`, so a **code-defined** deep agent
(`OmniAgent`) honours the user's choices too: the bridge computes the tab from the
stored rows and cannot see whether the runtime follows them.

Builtins are out of reach here **structurally**: only the run's live MCP tools are
considered.

## Approval: four layers, locked last

```python
resolved = {**builtin_hitl_defaults(), **agent_own}
for name, wanted in user_choices.items():
    resolved[name] = True if wanted else resolved.pop(name, None)
resolved.update(locked_gates())
```

`agent_own` is `DeepAgent.hitl_gates` (code-defined) or `AgentSpec.hitl`
(spec-driven). The user layer is a **map**, not a set: a prebuilt tool can
default to gated, so `False` has to mean "clear that default". `locked_gates()`
is applied last, which is the enforcement point for `execute`.

This merge is now the **fallback**: what a run gates when no approval mode
reached it (a bridge from before modes). With a mode, the decision is made at
every tool call — next section.

## Approval modes: decided at every call (plan 39 A)

[`harness/tools/approval_policy.py`](../../magenticx/agents/harness/tools/approval_policy.py).
A conversation runs in one of four modes (`context.approval_mode`, live in Redis
`approval:{conversation_id}`):

| Mode | Asks first |
| --- | --- |
| `always_ask` | every tool call, except the UX tools (a question can't need approval) |
| `ask_changes` | the built-ins that change something (`write_file`, `edit_file`, `execute`, `remember`, `forget`, `create_skill`, the async-task writes, starting, renaming, pinning or archiving conversations) plus **every MCP tool**, whatever its hints (reason `mcp_tool`); read-only built-ins run. The mode alone decides: "Ask first" gates do not count |
| `ask_selected` | only the tools gated "Ask first" (the person's switches in Approvals), plus `execute` always |
| `autopilot` | nothing — not `execute`, not any MCP tool — except the guarded tools: a reviewed connector's, `workflow_finish`, `workflow_test_step` for a step that changes something outside, and the three that change a schedule |

A connector the platform reviewed ([connectors](../flows/connectors.md)) carries our rule per tool (`tool.metadata["mcp_rule"]`, read by `build_policy` into `ApprovalPolicy.rules`), not its server's claim: a `read` runs in `ask_changes`, a `guarded` one (send, share, delete) asks in every mode and no choice clears it.

A built-in is guarded when its row in `BUILTIN_TOOLS` says so (`BuiltinTool.guarded`, with `hitl_default` and `locked`); nothing else is written for it. Such are `create_schedule`, `update_schedule` and `delete_schedule`, which ask at every call, for a yes or a no, and two of a workflow's build: `workflow_finish`, which saves the workflow and puts it live, and `workflow_test_step`, when the step changes something outside. Both are checked before they ask, show what was read from the workflow itself, and run only what was approved ([workflows § The approval](../flows/workflows.md#the-approval)).

### Allowed for this chat

"Allow for this chat" on an approval lets **one exact tool** (its key: `server_id/tool`, or a built-in's name) run without asking in that conversation, its sub-agents and background tasks included, whatever its arguments and whatever the mode. For `execute` that is every command.

- **The rule** (`ApprovalPolicy.decide`, reason `allowed_in_chat`) comes right after the UX and `guarded` ones: a guarded tool still asks, and so does a name this run does not know.
- **The offer** rides on the approval itself: `interrupt_on` adds the entry `allow_for_chat:<key>` to that tool's `allowed_decisions`, which LangChain copies into `review_configs[i]` and otherwise ignores. The bridge takes the key from there, never from a client. It is absent for a UX tool, a guarded tool, a connector's own question, a workflow's step and a "Try it" trial (`context.chat_allowed_tools` is not named there).
- **The list** travels with the mode: `allowed` in `approval:{conversation_id}`, pinned in the state with it, so a resume decides the same calls again. A live value without it allows nothing, and when Redis cannot be read nothing is allowed: a tool the person took back must not run on an old list. A background task starts with an empty one for the same reason.

The bridge's side is in [inference-streaming](../flows/inference-streaming.md#allow-for-this-chat).

### What the modes read

A server's **Trusted** flag plays no part in any mode (the `trusted` column and
API field remain, unused for approvals).

- **Categories** (`BuiltinTool.category`, `ToolCategory`): read · change ·
  destructive · execute · ux. MCP tools take theirs from the server's hints
  (`tool.metadata`: `readOnlyHint` → read, `destructiveHint` → destructive, both
  false → change, **none → destructive**) — for display only: the hints are the
  server's own unchecked claims, so `ApprovalPolicy.decide` never reads an MCP
  tool's category (any tool not in `BUILTIN_BY_NAME` asks in `ask_changes`).
- **UX tools never ask, in any mode** (`ask_user`, `present_artifact`,
  `start_page`, `present_page`, `write_todos`, `render_chart`, `notify_user`, the canvas
  comment/suggestion tools, and the workflow tools but `workflow_finish` and `workflow_test_step`):
  `gateable` is derived from the category, so they are also stripped from the
  legacy merge and their Agents-tab rows are `approvalLocked`.
- **"Ask first" gates** count only in `ask_selected` (they are its "selected tools"; in `ask_changes` the mode alone decides): the
  person's choice (`tool_config.approvals`, or the live Redis value), else the
  agent author's (`spec.hitl` / `hitl_gates`).
- **Wiring** (`DeepAgent._approval_wiring`, main agent and every task node):
  deepagents still builds `HumanInTheLoopMiddleware`, but every tool gets
  `InterruptOnConfig(when=ApprovalPolicy.should_ask)`; `ApprovalModeMiddleware`
  pins the mode into the private state key `approval_policy` before each model
  call (Redis first, the run's snapshot when Redis has nothing or is down).
- **Why pinned in the state:** on resume LangGraph re-runs the step and the stock
  middleware recomputes which calls are gated, needing one decision per gated
  call. The re-run step has the state it paused with, so a mode switched during
  the pause cannot change that count; the switch applies from the next model
  call. Tested through a real deepagents agent (`tests/agents/test_approval_modes.py`).

## Sharp edges

- **`interrupt_on` is keyed by the tool's own name, the UI by cache key.** An
  MCP tool's model-facing name is not its key (`search_issues` is
  `github/search_issues`; `my_tools__search` is `r-my-tools/search`), while every
  UI surface and every stored row uses the key. Writing the cache
  key straight through matches nothing — and the failure is silent and inverted:
  the UI shows the gate armed while the tool runs unapproved. MCP keys are
  therefore resolved against the *live tools*, never parsed; builtin names are
  their own key and pass through.

- **A code-defined agent must declare its gates as a class attribute**
  (`DeepAgent.hitl_gates`). The Agents tab reads them without building the
  agent, so gates passed only as `interrupt_on=` inside `register_agent()` would
  not show there.

- **An MCP tool may not shadow a builtin name.** `_apply_live_tools` filters
  live tools against the roster (and `utils/mcp_sessions.py` already prefixes or
  drops a reserved name), so a server exposing `write_file` cannot smuggle it in.

- **A gated tool called in a loop interrupts on every call.** Gating something
  an agent leans on makes it unusable; that is the user's choice, but the UI
  says so rather than letting them find out mid-run.

- **A schedule's run waits for its user, but not for ever.** It may hit a gate with
  nobody looking: it waits up to 12 hours, or until the schedule's next run, then
  `reap_timed_out_fires()` gives it up and says that no answer came in time.

## The Agents tab

`AgentDetail` has up to five sections — Overview, Tools, Approvals, plus Memory (deep agents) and History (your own agents). Tools and
Approvals render the **same rows** through one `ToolList`, parameterised by
`axis`:

| Axis | Switch reads | Locked rows |
| --- | --- | --- |
| `enable` | `row.enabled` | `kind === "builtin"` |
| `approval` | `row.approval` | `row.approvalLocked` |

One component because the grouping, search, filtering and tallies are identical;
a near-copy would drift the first time the grouping rules changed.

Managing the user's servers is a separate surface — the **Plugins** page over the
bridge's `/v1/plugins/{user_id}/mcp-servers` routes ([mcp-servers.md](../flows/mcp-servers.md)).
It has no per-agent state and is not involved here.

## File map

| Concern | File |
| --- | --- |
| Prebuilt roster | [magenticx/agents/harness/tools/builtins.py](../../magenticx/agents/harness/tools/builtins.py) |
| Native builders | [magenticx/agents/harness/tools/registry.py](../../magenticx/agents/harness/tools/registry.py) |
| MCP selection | [magenticx/agents/harness/abstractions/base_agent.py](../../magenticx/agents/harness/abstractions/base_agent.py) — `ToolConfig`, `_filter_live_tools` |
| Gate merge | [magenticx/agents/harness/abstractions/deep_agent/tools.py](../../magenticx/agents/harness/abstractions/deep_agent/tools.py) — `_approval_wiring`, `_subagent_gates`; called from `build_deep_agent` |
| Baseline catalog | [magenticx/agents/utils/agent_tools.py](../../magenticx/agents/utils/agent_tools.py) |
| Stored choices | [magenticx/dialogue_bridge/engine/agents/tool_prefs.py](../../magenticx/dialogue_bridge/engine/agents/tool_prefs.py) |
| Overlay + guards | [magenticx/dialogue_bridge/engine/agents/tools.py](../../magenticx/dialogue_bridge/engine/agents/tools.py) |
| UI | [ToolList.tsx](../../magenticx/agentic_ui/src/features/agents/components/detail/ToolList.tsx) · [agentTools.ts](../../magenticx/agentic_ui/src/features/agents/lib/agentTools.ts) |
