# Agent Builder

The agent builder is where a user creates and edits their own agents: a lead with a nested team of sub-agents, each with its own instructions, model and tools, plus skills, reference files and approval settings. It lives in the **Agents** section of **agentic_ui** (`/agents/new`, `/agents/:agentId/edit`) and is drawn as a canvas: the agent and its team as a tree of nodes, with an inspector for whichever node is picked. Nothing is saved while the user builds. The draft lives in the browser (autosaved to `localStorage`), the builder's own rules check it live, **Try it** runs it uncommitted in a side chat, and only **Create** or **Commit** (a saved agent's save: "Save your changes as a new version") stores it, first through the server's validate and then as a create or update. The **dialogue_bridge** proxies every call under the agent's catalog id and keeps the catalog row (`chat_db.agents`) in step. The **agents** service owns the definition: it validates it (`validate_definition`) and stores it with its files in `agent_runtime`, together with a version for every save ([agent-version-history](agent-version-history.md)). The mental model is **one draft, many ways in**. The blank canvas, a starter template, an imported YAML, a duplicate, an unsaved draft left from an earlier visit, and "Replace from YAML…" on an existing agent all produce the same `AgentDraft`, and from there the builder behaves identically.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>/agents/new · /agents/:id/edit"] -->|"validate · render · import · create · update (CSRF)"| B["dialogue_bridge<br/>/v1/agents/{uid}/custom/*"]
    B -->|"internal, by slug"| A["agents<br/>/users/{uid}/custom-agents/*"]
    B --> C[("chat_db<br/>agents (catalog row)")]
    A --> DB[("agent_runtime<br/>agent_definitions · agent_definition_files<br/>agent_definition_versions")]
    UI -.->|"draft autosave"| LS[("localStorage<br/>agent-draft:{uid}:{agentId|new}")]
```

---

## Commit — Full Sequence

What Create or Commit does once the builder's own rules pass.

```mermaid
sequenceDiagram
    participant UI as agentic_ui
    participant B as dialogue_bridge
    participant A as agents
    participant DB as agent_runtime

    UI->>UI: checkDraft (client rules) — a blocking issue jumps to its node
    UI->>B: POST /v1/agents/{uid}/custom/validate
    B->>A: POST /users/{uid}/custom-agents/validate
    A-->>UI: {valid, issues} — issues placed on nodes by path
    UI->>B: POST /v1/agents/{uid}/custom (create) or PUT …/custom/{agent_id} (update)
    B->>A: POST|PUT /users/{uid}/custom-agents[/{slug}]
    A->>A: validate_definition again (the write is the authority)
    A->>DB: definition + files + a new version, one transaction
    A-->>B: UserAgentSummary
    B->>B: upsert the catalog row (create: compensate upstream if this fails)
    B-->>UI: AgentPublic
    UI->>B: PUT …/tools/enabled — the MCP tools picked in Tools (one batch on, one off)
    UI->>B: PUT the approval choices for the agent's tools (one batch)
    UI->>UI: navigate to /agents/{id} with a "Created" / "Saved" notice
```

---

## Phase 1 — Where a Draft Comes From

`AgentBuilderPage` gathers the starting draft and hands it to `BuilderWorkspace`. Every way in produces an `AgentDraft`. Some starting points are **unsaved work**: they are guarded and autosaved from the first render. Others are only a starting point and leave no trace until the user changes something.

```mermaid
flowchart TD
    N["/agents/new"] --> S[start screen]
    S -->|"?via=canvas"| BL[blank draft]
    S -->|"?via=canvas&template=id"| T[template draft]
    S -->|"?via=canvas&resume=1"| R[stored draft]
    S -->|"?via=import"| I[import view] -->|"Open in the builder"| ID[imported draft]
    N -->|"?from=agentId"| D[duplicate: slug-copy]
    E["/agents/:id/edit"] --> SD[saved definition]
    E -->|"?via=import"| RI["import view, replacing"] -->|"Open in the builder"| RD[imported draft vs saved]
```

| Way in | Route | Draft | Unsaved from the start? |
| --- | --- | --- | --- |
| Blank canvas | `/agents/new?via=canvas` | `emptyDraft(defaultModel)` | No |
| Starter template | `…?via=canvas&template=<id>` | `template.draft(defaultModel)`: one of twelve, from `lib/agentTemplates/` | No. Opening one and leaving writes nothing |
| Continue unsaved | `…?via=canvas&resume=1` | The stored draft, opened directly on the canvas | Yes |
| Import a YAML | `…?via=import`, then Create or "Open in the builder" | `draftFromImport(result)` with the server's issues placed | Yes |
| Duplicate | `/agents/new?from=<agentId>` | `duplicateDefinition`: slug `<slug>-copy`, name `<name> copy` | Yes |
| Edit | `/agents/:agentId/edit` | `draftFromDetail(saved)`; offers to restore a draft an earlier visit stored | No |
| Replace from YAML | `/agents/:agentId/edit?via=import` | The import, checked as an update of this agent | Yes, measured against the saved agent (`savedDraft`) |

The start screen offers the canvas and the import as two cards. Below them is "Continue the agent you left unsaved" (only when a stored draft exists), and below that the starter templates. A template is an ordinary filled-in draft: a lead with five to seven sub-agents (at least one nested), instructions built on the shared `LEAD_RULES`, and two or three guides under `guides/` that the prompts read at `/reference/guides/…`. Tools are left empty on purpose, because MCP tools depend on what each account has connected.

---

## Phase 2 — Building on the Canvas

The canvas draws the draft as a tree (`@xyflow/react`). Clicking a node opens it in the inspector. The lead has tabs (`?section=identity|instructions|tools|skills|files|approvals`); a sub-agent has its name, description, instructions, model and tools. The team is edited on the canvas itself: add a child, delete a node (asking first when it has a team of its own). The builder's own rules (`checkDraft` in `agentRules.ts`) run on every change and mirror the server's table, so most mistakes show on their node before anything is sent.

| Rule | Limit (client and server) |
| --- | --- |
| Team depth | At most 3 levels below the lead |
| Sub-agent name | A slug (`fact-checker`), ≤ 48 characters, unique among siblings, not repeated down its branch |
| Name / description | Lead name ≤ 80 characters, description ≤ 50 (one short line for its card); sub-agent description ≤ 1,000 and required (the lead picks sub-agents by it) |
| Instructions | Required at every node; ≤ 64 KiB each (lead and every sub-agent) |
| Tools | A sub-agent's tools only narrow what the agent above it has |
| Files | ≤ 20 of the user's own (the generated prompt files — `AGENT.md`, one per sub-agent — are not counted), ≤ 100 stored in all with the prompts, ≤ 256 KiB each, ≤ 1 MiB total, `.md .txt .yaml .yml`, folders ≤ 3 deep |
| How many agents / versions | No cap on either |
| Icon | A Lucide icon name, ≤ 64 characters of letters, digits and hyphens (see the icon note below) |

The server checks what only it can know (the model catalogue, the user's skill pool, reserved slugs; a tool of a server the user added themselves — an `r-…` key — is refused outright, since a definition can be shared or imported and must never point at someone's private server; any other MCP tool is checked when the agent runs, against its owner's servers) when the user saves, not on a timer. On Create or Commit the bridge also applies plan 47's picker rule to every model the draft names (see [Models](#models-the-picker-rule-plan-47)). Its issues are placed on the nodes of the draft that was sent (by `uid`), and a node's server issues are dropped as soon as that node is edited.

### Tools: picking MCP tools while building

The main agent's **Tools** tab lists the user's own MCP servers (from Plugins, the shared `useMcpServerList` query) as cards: logo with a status dot, name, "host · 3 of 46 on", one switch for the whole server (on only when every tool is, the count tells the rest; switching one that isn't turns every tool on) and an arrow that opens its tools, five at first, then "Show all N tools". A server that is off, needs a sign-in or a key, or can't be reached shows its status word and a link to Plugins, and can't be switched. A search across tool names and descriptions shows only the matching tools, grouped by server and opened, with the match marked; the filter inside the search bar keeps All / On / Off and chosen servers (its own "Find a server" list, about six rows tall). The user's connectors ([connectors.md](connectors.md)) follow in a section of their own with the same cards: their tools start on, also for a new agent (`enabledBaseline`), a switch there is for this agent only, and what is off in Plugins is off for every agent. The built-ins sit below as one folded card, and MCP tools an imported definition declares in `tools:` stay listed under "In the definition", removable as before. Sub-agents keep their own form.

Every tool of an MCP server the user added starts off, and the picks are **not part of the draft or its YAML**, for two reasons:

| Why | Detail |
| --- | --- |
| They are per (user, agent) | Enablement lives in `chat_db.user_agent_tool_prefs`, keyed by the agent's id, so nothing can be written before the agent exists |
| A definition must not name private servers | `tools:` can be shared, exported and imported; the bridge refuses a definition that names a user's own `r-…` server ([Phase 2](#phase-2--building-on-the-canvas)) |

So the builder keeps the picks in its own state (`lib/builderMcpTools.ts`: `toolEnableChanges` against the agent's live rows, or all off for a new agent) and writes them after the agent is stored, with `PUT …/tools/enabled` (`setAgentToolsEnabled`): one batch for the tools switched on and one for those switched off, keys `server_id/tool_name`. A new agent sends only the ones switched on. The tools switched on also become rows in **Approvals** (`approvalRows(… mcpTools)`): a server's tool asks first by default, an ordinary switch whether or not the server is marked Trusted. Unsaved picks count as unsaved changes for the leave guard and the autosave (stored next to the draft as `mcpPicks`), and **Try it** runs with them: every trial message carries the changes a save would send (`tools`), which the bridge narrows to the caller's own servers' tools and lays over the run's tool config for that run only.

### Approvals: Ask first, drawn like Tools

The **Approvals** tab ("Ask first", with an "N ask" count) is drawn with the Tools tab's own pieces (`components/tools/`: `ToolGroupList.tsx`, the search bar and filter in `ToolsFilter.tsx`, the "Ask first" list in `AskFirstList.tsx`; `useToolGroupFilter`), so the two tabs look and behave the same; only the switch's meaning changes, to "asks first". Both tabs map their rows onto one shape (`lib/toolGroups.ts`: `toolsTabGroups`, `approvalsTabGroups`).

These switches are the "Ask for selected tools" mode's list: in that mode only the tools switched on here ask, plus `execute` always (so it is held on). The other modes ignore them — "Always ask" asks everything but the helper tools, "Ask before changes" asks the built-ins that change things and every MCP tool, Autopilot asks nothing (not even `execute`). A server's Trusted flag plays no part: every MCP tool has an ordinary switch.

| Part | What it shows |
| --- | --- |
| Search + filter | Show **All · Asks · Doesn't ask**; the sources are the MCP servers this agent uses and Built-in |
| MCP servers · N used | One card per server the agent uses (tools switched on in Tools, and those its definition declares): "host · 2 of 3 ask", one switch for all its tools (on only when they all ask; the count tells the rest), open to its rows. |
| Built-in · 5 of 17 ask | One card, open at first, "17 tools every agent has", its own switch over the tools that can be switched, first five then "Show all". `execute` is held on ("Always asks · …"), `ask_user` and the other helpers held off ("Never asks · …"), each with a greyed switch |

Every switch dispatches `set-approval` on the draft; the rows, their defaults and what a save sends are unchanged (`approvalRows`, `approvalChanges`), saved after the tools as in [Phase 5](#phase-5--commit). A failed save keeps the banner with **Retry** at the top of the tab. The agent's own page draws its Tools and Approvals tabs with the same pieces ([mcp-servers.md](mcp-servers.md)).

---

## Phase 3 — Unsaved Work: Autosave and the Leave Guard

The draft is written to `localStorage` under `agent-draft:{userId}:{agentId|new}` about 700 ms after a change, but only while it (or the Tools tab's MCP picks, stored with it as `mcpPicks` and restored with it) differs from where it started. When edits are undone back to the start, the copy that this visit wrote is removed, so a template or an edit opened and left untouched leaves nothing behind. Editing an agent offers to restore a draft an earlier visit stored for it. A new agent's stored draft is offered as "Continue the agent you left unsaved" on the start screen. Leaving with unsaved changes asks first, both inside the app (`guardedLeave`) and on tab close (`beforeunload`).

| Key fact | Value / detail |
| --- | --- |
| Storage key | `agent-draft:{userId}:{agentId}`, or `…:new` for a new agent |
| Autosave delay | 700 ms (`AUTOSAVE_DELAY_MS`) |
| Cleared | On a successful save, and when the draft is back to its starting point |

---

## Phase 4 — YAML: View, Import, Replace

An agent can also be written as an `agent.yaml` with its `.md` files. The **YAML** button in the builder's bar opens the draft rendered by the server (`…/render`), read-only and kept up to date as the user builds, with **Copy**, **Download .zip** (a saved agent's export, which imports back unchanged) and, on an existing agent, **Replace from YAML…**.

The import (`…/import`) takes pasted text, `agent.yaml` with its files, or one `.zip`. The bridge unpacks and size-checks the upload (`build_import_payload`). The agents service parses it (`parse_agent_yaml`: an inline `prompt:` becomes a generated file, a missing `slug` comes from the name, `model: x` means `model: {main: x}`) and runs `validate_definition`. It never saves. The result is drawn on the same canvas, read-only, beside a summary and its issues. From there the user can **Create** it as it is, **Open in the builder** to change or fix it, or choose another file.

**Replace from YAML** is the same import with `replacing=<agentId>`. The bridge checks ownership and sends the agent's slug upstream. A YAML without `slug:` takes that slug, and one with a different slug is an issue, because slugs never change. Create becomes **Replace ‹name›**, confirmed first, and is an update of the agent. "Open in the builder" opens the YAML as unsaved changes measured against the saved agent. The replaced definition stays in the agent's History.

| Key fact | Value / detail |
| --- | --- |
| Import rate limit | `AGENT_IMPORT_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS`, 10 per 60 s per user |
| Upload bounds (bridge) | One `.zip` or a manifest with its files; ≤ 1.25 MiB together; no symlinks, nothing outside the folder |
| YAML size | ≤ 256 KiB |

---

## Phase 5 — Commit

Create (a new agent) or Commit (a saved one) runs the client rules, then the server's validate, then the create or update, then the MCP tools picked in Tools, then the approval choices. The tools go first because an MCP tool's approval needs its tool row on. Both are separate calls: they are the user's per-account preferences for the agent's tools, not part of the definition. If either fails, the agent already exists, so the builder stays on that tab (**Tools**: "The tool choices weren't saved"; **Approvals**) with **Retry**, which runs from the step that failed, and a later save is an update. A successful save clears the stored draft and lands on the agent's page with a notice. The agents service records a version only when the definition actually changed.

---

## Phase 6 — Try it: Chat With the Uncommitted Draft

**Try it** in the builder's bar opens a side chat that runs the draft as it is now. Nothing is saved as the agent and no version is created. Each message sends the current draft (`buildAgentPayload`), the draft's Approvals choices and the Tools tab's unsaved MCP picks, so the user can change instructions and keep chatting; a "Draft changed" divider marks a turn whose draft differs from the turn before. The builder's own rules must pass before a message is sent, and a server 422 places its issues on the nodes, as Commit does.

```mermaid
sequenceDiagram
    participant UI as agentic_ui (TryItPanel)
    participant B as dialogue_bridge
    participant R as Redis
    participant A as agents

    UI->>B: POST /v1/agents/{uid}/custom/try {agentId?, conversationId?, message, draft, approvals, tools}
    B->>A: POST /users/{uid}/custom-agents/validate (422 → issues)
    B->>B: trial conversation (is_trial, is_private), the draft's models (require_run_models), run record
    B->>R: trial:draft:{run_id} (TTL 2 h)
    B-->>UI: InferenceStartResponse (observed over the run SSE stream)
    B->>A: POST /agents/{slug}/stream {definition, config} (and every /resume leg)
    A->>A: build_trial_definition — uncached; /reference/ from the draft's files
```

The bridge reuses the whole run pipeline (event log, SSE frames, approvals and ask-user, Stop, usage), with the definition sent inline instead of loaded from the database. A trial of a saved agent runs under that agent's catalog row, so it uses the agent's real memory, skills and saved tool rows, with the draft's approvals and MCP picks laid over them for that run only. A never-created draft has no catalog row: its trial conversation has `agent_id` NULL (allowed only when `is_trial`), runs as a transient agent built from the draft, and has memory off.

| Key fact | Value / detail |
| --- | --- |
| Visibility | Hidden everywhere: conversation lists and routes (404), search, suggestions, embeddings, run lists, data export, the Usage conversation list. Tokens still count in the daily rollups |
| Lifetime | Reset or leaving the builder deletes the trial conversation (checkpoints and files reaped). The sweeper deletes trials older than `AGENT_TRIAL_CONVERSATION_TTL_HOURS` (24) |
| Draft stash | Redis `trial:draft:{run_id}`, `AGENT_TRIAL_DRAFT_TTL_SECONDS` (7200); missing → the run fails with "draft expired" |
| Rate limit | `AGENT_TRIAL_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS`, 30 per 60 s per user |
| MCP picks (`tools`) | `server/tool` → on/off, ≤ 500; only keys of the caller's own servers' approved tools are kept (others dropped, never refused), stashed with the draft, applied by `overlay_tools` before the usual installed-server filter; nothing is written to `user_agent_tool_prefs` |
| Modes | New and continue only: no edit, retry, fork, branch or share |
| Cache | A trial definition never enters `_USER_AGENT_CACHE`; a normal run of the same slug gets the saved agent |

---

## Models: the picker rule (plan 47)

The builder's `ModelSelect` (the main agent and each sub-agent; a sub-agent can also take "Same as above") wraps the shared `ModelPicker` (`shared/ui/model-picker.tsx`). It reads the **picker list**, `GET /v1/providers/{uid}/models` (`useProviderModels`, one TanStack query shared with every other picker), which follows plan 47's **picker rule**: only the models of the user's **active** providers that their key listed and the catalogue offers, grouped by provider, newest first (`{providers: [{id, name, models: [{spec, name, contextWindow, reasoning, effortLevels, …}]}]}`).

| Key fact | Value / detail |
| --- | --- |
| Preselected on a new draft | The model the picker list marks `default`, blank or from a template: Claude while the user's Anthropic is active, else the first model of the first active provider ([keys-and-providers § Claude by default](keys-and-providers.md#claude-by-default)); `useAgentCatalogs` → `defaultModel` |
| No active provider | The list is empty; the picker says "Turn on a provider to choose a model" |
| Saved model whose provider is off | Stays shown, with the chip that says why ("Needs OpenAI · off") |
| Commit (create or update) | `check_definition_models`: a model outside the offered set → `422 {code: "model_provider_inactive", specs, providers, message}`, before anything reaches the agents service |
| Try it | The draft's own models are checked before the run row (`require_run_models`: `409 provider_inactive` / `provider_key_invalid`, `428 provider_key_missing`); the run uses the owner's keys, and the Redis draft never carries a key |
| Flat form | `GET /v1/catalog/models` (`builder_model_choices`) answers the same list flattened to `{id, label, default, provider}`; the builder does not read it |

See [keys-and-providers](keys-and-providers.md).

## Sharp Edges and Behavioral Notes

- **The slug is fixed at creation.** It comes from the name when the agent is created and never changes after that. A rename on edit keeps the slug, the server refuses a different slug on an update (or a replacing import), and a duplicate gets `<slug>-copy`.
- **Unknown fields cannot reach a stored agent.** Every spec model is `extra="forbid"`, so a YAML with a field the server doesn't know is refused, not stored. The builder writes back every field the server has (name, description, icon, prompt, model, memory, tools, skills, team, approval defaults, files). Only `version` (always `1.0.0`) and `id` (`<slug>-v1`) are normalised on a builder save. If `AgentSpec` gains a field, `buildAgentPayload` must learn it too, or a builder save will drop it.
- **The UI reads specs fail-open.** `AgentSpecSchema` (zod, `.passthrough()`) types the spec on reads. A malformed field becomes absent rather than breaking the page.
- **A save rewrites the whole folder.** `draftFromDetail` must account for every file: generated prompt files fold back into their nodes, and everything else becomes a reference file. A file it dropped would be deleted by the next save.
- **Replace skips the approval step.** Replacing directly from the import screen updates the definition only. The user's approval preferences stay as they were. "Open in the builder" then Commit applies them as usual.
- **The icon is a Lucide name, picked from all of them.** The Identity tab's Icon field (`IconPicker`) opens a searchable grid of every Lucide icon (~1,500): search by name and by Lucide's tags and old names ("money" finds `banknote`), group chips, a Recent row (last 8 picks, `localStorage`, best effort), keyboard navigation. The grid renders only the rows in view; the catalog of names and tags (`iconCatalog.ts`, generated by `agentic_ui/scripts/lucide-icon-catalog.mjs` — rerun it after a lucide-react bump) loads when the picker opens, and each icon is fetched on first draw (`shared/lib/lucideIcons.ts`), so neither joins the first download. New picks store the kebab name (`brain-circuit`); agents saved earlier carry the PascalCase export name (`BrainCircuit`), which `mapIcon()` still reads. **Validation:** the bridge refuses (422) a write whose `spec.icon` is not `^[A-Za-z0-9-]{1,64}$` after trimming (`schema/agents/icons.py`); reads coerce such a stored value to `"bot"` (the bridge's agent schemas, and `AgentSpec`'s `coerce_icon` in the agents service, so an old agent with an emoji icon still loads); `draftFromDetail` opens it as `bot`.
- **The model list comes only from the server.** `GET /v1/providers/{uid}/models` drives the pickers and the labels (`useAgentCatalogs` in the builder, `useModelOptions` in the gallery and on an agent's page, both over `useProviderModels`). The UI keeps no list of its own: when the read fails, the Model field says so with **Try again**, a new draft has no model ("Choose a model."), and labels fall back to the id without its provider prefix.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Page: ways in, edit, replace | [magenticx/agentic_ui/src/features/agents/pages/AgentBuilderPage.tsx](../../magenticx/agentic_ui/src/features/agents/pages/AgentBuilderPage.tsx) | `via`, `template`, `resume`, `from`, `createImported`, `openImported` |
| Builder: draft, checks, save, autosave | [magenticx/agentic_ui/src/features/agents/components/builder/BuilderWorkspace.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/BuilderWorkspace.tsx) | `save`, `afterSave`, `applyTools`, `applyApprovals`, `savedDraft`, `unsaved`, `offerRestore` |
| Tools tab: MCP picks | [magenticx/agentic_ui/src/features/agents/components/builder/inspector/ToolsSection.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/inspector/ToolsSection.tsx), [ToolsFilter.tsx](../../magenticx/agentic_ui/src/features/agents/components/tools/ToolsFilter.tsx), [lib/builderMcpTools.ts](../../magenticx/agentic_ui/src/features/agents/lib/builderMcpTools.ts) | `ToolsSearchBar`, `serverBlock`, `toolEnableChanges`, `toolsTabGroups` |
| Tools and Approvals cards (shared) | [magenticx/agentic_ui/src/features/agents/components/tools/ToolGroupList.tsx](../../magenticx/agentic_ui/src/features/agents/components/tools/ToolGroupList.tsx), [tools/AskFirstList.tsx](../../magenticx/agentic_ui/src/features/agents/components/tools/AskFirstList.tsx), [lib/toolGroups.ts](../../magenticx/agentic_ui/src/features/agents/lib/toolGroups.ts), [hooks/useToolGroupFilter.ts](../../magenticx/agentic_ui/src/features/agents/hooks/useToolGroupFilter.ts), [inspector/ApprovalsSection.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/inspector/ApprovalsSection.tsx) | `ToolGroupCard`, `GroupSwitch`, `Eyebrow`, `FilterSummary`, `visibleGroups`, `approvalsTabGroups` |
| Start screen | [magenticx/agentic_ui/src/features/agents/components/builder/StartScreen.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/StartScreen.tsx) | the cards (`StartCard`, shared with `/workflows/new`: `shared/ui/start-card.tsx`), the leftover link, `TemplateCard` |
| Import / replace view | [magenticx/agentic_ui/src/features/agents/components/builder/ImportView.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/ImportView.tsx) | `replacing`, `ImportResult`, the confirm |
| The YAML guide beside the import | [magenticx/agentic_ui/src/features/agents/components/builder/YamlHelp.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/YamlHelp.tsx), [lib/yamlHelp.ts](../../magenticx/agentic_ui/src/features/agents/lib/yamlHelp.ts) | the example, the field reference, `commonErrors`, `helpFieldFor` (an issue's path → its field) |
| YAML view | [magenticx/agentic_ui/src/features/agents/components/builder/YamlPanel.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/YamlPanel.tsx) | Copy, Download .zip, Replace from YAML… |
| Client rules and limits | [magenticx/agentic_ui/src/features/agents/lib/agentRules.ts](../../magenticx/agentic_ui/src/features/agents/lib/agentRules.ts) | `checkDraft`, `MAX_*`, `draftFiles` |
| Draft ↔ spec | [magenticx/agentic_ui/src/features/agents/lib/agentSpec.ts](../../magenticx/agentic_ui/src/features/agents/lib/agentSpec.ts) | `buildAgentPayload`, `draftFromDetail`, `draftFromImport`, `duplicateDefinition` |
| Spec schema (reads) | [magenticx/agentic_ui/src/shared/lib/schemas.ts](../../magenticx/agentic_ui/src/shared/lib/schemas.ts) | `AgentSpecSchema` |
| Starter templates | [magenticx/agentic_ui/src/features/agents/lib/agentTemplates/](../../magenticx/agentic_ui/src/features/agents/lib/agentTemplates/) | `index.ts` (`AGENT_TEMPLATES`), `shared.ts` (`LEAD_RULES`) |
| Autosave | [magenticx/agentic_ui/src/features/agents/hooks/useDraftAutosave.ts](../../magenticx/agentic_ui/src/features/agents/hooks/useDraftAutosave.ts) | `AUTOSAVE_DELAY_MS`, the `wrote` ref |
| Server validate on save | [magenticx/agentic_ui/src/features/agents/hooks/useServerValidation.ts](../../magenticx/agentic_ui/src/features/agents/hooks/useServerValidation.ts) | `validateNow` |
| Bridge routes and proxy | [magenticx/dialogue_bridge/router/agents/user_agents.py](../../magenticx/dialogue_bridge/router/agents/user_agents.py), [engine/agents/user_agents.py](../../magenticx/dialogue_bridge/engine/agents/user_agents.py) | `import_my_agent` (`replacing`), `create_custom_agent`, `update_custom_agent` |
| Upload unpacking | [magenticx/dialogue_bridge/engine/agents/agent_import.py](../../magenticx/dialogue_bridge/engine/agents/agent_import.py) | `build_import_payload` |
| Agents routes | [magenticx/agents/router/user_agents.py](../../magenticx/agents/router/user_agents.py) | `validate_custom_agent`, `import_custom_agent`, `create_custom_agent`, `update_custom_agent` |
| Validation, YAML parse/render | [magenticx/agents/harness/abstractions/user_agents.py](../../magenticx/agents/harness/abstractions/user_agents.py) | `validate_definition`, `parse_agent_yaml`, `render_agent_yaml`, `_MAX_*` |
| Try it (UI) | [magenticx/agentic_ui/src/features/agents/components/builder/TryItPanel.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/TryItPanel.tsx), [hooks/useAgentTrial.ts](../../magenticx/agentic_ui/src/features/agents/hooks/useAgentTrial.ts) | the panel, the trial run hook, "Draft changed" |
| Try it (bridge) | [magenticx/dialogue_bridge/engine/agents/trials.py](../../magenticx/dialogue_bridge/engine/agents/trials.py), [engine/agents/trial_drafts.py](../../magenticx/dialogue_bridge/engine/agents/trial_drafts.py) | start, reset, sweeper; `TrialAgent`, the Redis stash, `overlay_approvals`, `overlay_tools` |
| Try it (agents) | [magenticx/agents/router/inference.py](../../magenticx/agents/router/inference.py), [utils/agents.py](../../magenticx/agents/utils/agents.py) | `_run_definition`, `build_trial_definition`, `DraftDefinitionStore` |
| Icon picker | [magenticx/agentic_ui/src/features/agents/components/builder/inspector/IconPicker.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/inspector/IconPicker.tsx), [lib/iconSearch.ts](../../magenticx/agentic_ui/src/features/agents/lib/iconSearch.ts), [lib/iconCatalog.ts](../../magenticx/agentic_ui/src/features/agents/lib/iconCatalog.ts) | `IconPicker`, `searchIcons`, `ICON_GROUPS`, the generated catalog |
| Icon checks | [magenticx/dialogue_bridge/schema/agents/icons.py](../../magenticx/dialogue_bridge/schema/agents/icons.py), [agent_spec.py](../../magenticx/agents/harness/abstractions/agent_spec.py) | `check_agent_icon` (write, 422), `coerce_agent_icon` / `coerce_icon` (read) |
| Model field and picker list | [magenticx/agentic_ui/src/features/agents/components/builder/inspector/controls.tsx](../../magenticx/agentic_ui/src/features/agents/components/builder/inspector/controls.tsx), [shared/ui/model-picker.tsx](../../magenticx/agentic_ui/src/shared/ui/model-picker.tsx), [hooks/useAgentCatalogs.ts](../../magenticx/agentic_ui/src/features/agents/hooks/useAgentCatalogs.ts) | `ModelSelect`, `ModelPicker`, `defaultModel`, `modelsFailed` |
| Model checks (bridge) | [magenticx/dialogue_bridge/engine/agents/model_availability.py](../../magenticx/dialogue_bridge/engine/agents/model_availability.py) | `picker`, `check_definition_models` (`422 model_provider_inactive`), `require_run_models`, `builder_model_choices` |
| Spec models | [magenticx/agents/harness/abstractions/agent_spec.py](../../magenticx/agents/harness/abstractions/agent_spec.py) | `AgentSpec`, `SubAgentSpec` (`extra="forbid"`) |
