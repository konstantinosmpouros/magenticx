# Slash Commands

Typing `/` at the start of the composer opens a menu of commands (plan 35). There are three kinds. An **action** (`/compact`, `/new`, `/files` …) runs in the app — it calls an existing endpoint or opens a panel and never starts a model turn. A **prompt** command (`/explain`, `/fix`, `/code-review` …) starts an ordinary agent turn whose user message is rewritten into an instruction the **platform** wrote, followed by what the user typed. An **agent** command (`/workflow`, plan 50 R10) hands that one turn to another, hidden platform agent its file names — see [An Agent Command](#an-agent-command--workflow). The browser only ever sends a command's name and its argument; the instruction lives in the agents service, which checks every invocation itself even after the bridge has. A command lasts exactly one turn, and it can only take capabilities away from that turn (`read-only`), never add one. The general commands are the same for every agent; skills that opt in will become commands only on the agents they are enabled on (phase 6). **Not built yet:** `/plan` (P4), the `/files` panel (P5: the command file exists, the menu does not offer it) and skill commands (P6).

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>/ menu"] -->|"catalog · message + command {name, args}"| B["dialogue_bridge<br/>validates, records"]
    B -->|"GET /commands/{user}/{slug}<br/>/stream with context.command"| A["agents<br/>harness/commands"]
    A -->|"rendered turn + narrowed permissions"| G["the agent"]
```

---

## A Prompt Command — Full Sequence

`/explain the retry loop`, from the agents service's point of view (phase 1).

```mermaid
sequenceDiagram
    participant B as dialogue_bridge
    participant R as agents /stream
    participant C as harness.commands
    participant G as agent

    B->>R: messages [..., {role:user, content:"the retry loop"}]<br/>context.command = {name:"explain", args:"the retry loop"}
    R->>C: resolve_invocation(command, AgentFacts(type, use_memory, search_past_convs))
    alt unknown · action · unavailable · too long
        C-->>R: CommandRefused(reason)
        R-->>B: 422 reason
    else ok
        R->>C: apply_command(messages, invocation)
        C-->>R: last user message = instruction + fenced user text
        R->>G: build (BaseAgent.command_spec → command_permissions)
        G-->>B: the ordinary AG-UI stream
    end
```

---

## The Command Files

Every general command is a folder under `harness/commands/builtin/<name>/` holding one `COMMAND.md`: YAML frontmatter plus, for a prompt command, the instruction as the body. It is the shape of a skill's `SKILL.md` on purpose — phase 6 lets a skill declare itself a command with the same keys. The parser is strict: an unknown key, kind or requirement fails the load (a test loads them all), so a typo can never turn one command into another.

| Key | Meaning |
| --- | --- |
| `name` | What follows `/`: lowercase words joined by hyphens; must equal the folder name |
| `description` | One line for the menu |
| `kind` | `action` (no body), `prompt` or `agent` (body required) |
| `agent` | Agent only: the slug of the platform agent that answers the turn (`workflow-builder-v1`); no `read-only`, and `requires` may name only `web_search` |
| `runs-per-hour` | Agent only: runs one user may start per hour (1–100; the bridge's `BUILDS_PER_HOUR` = 10 when absent). `/workflow` 10, `/research` and `/deep-research` 5 each |
| `pause-minutes` | Agent only: how long the run may wait on the user (a question, a plan) before the bridge cancels it (`BRIDGE_RUN_EXPIRED`); no limit when absent. `/research` 30 |
| `counts-on` | Agent only: when a run counts against `runs-per-hour` — `turn` (every turn on the agent; the default, `/workflow`) or `start` (only when the agent reports its work really started, through the bridge's internal `POST /v1/internal/agent-commands/start`; `/research` and `/deep-research` count when the user starts the plan, so the questions before it cost no run) |
| `argument-hint` | Placeholder shown after the command, e.g. `[what to explain]` |
| `requires` | Any of `deep_agent`, `memory`, `past_conversations`, `web_search` (a web search MCP server the user can run; plan 06) |
| `read-only` | Prompt only: the turn cannot write files |

| Group | Commands |
| --- | --- |
| Actions | `compact` · `new` · `memories` · `skills` · `rename` · `btw` · `share` · `export` · `usage` · `files` |
| Built-in tools | `remember` · `forget` · `recall` · `chart` · `artifact` · `create-skill` (`plan` arrives with phase 4) |
| Agent | `workflow` → the Workflow builder · `research` and `deep-research` → Deep Research, the same agent in its Research and Deep research modes ([deep-research](deep-research.md)) |
| General | `explain` · `fix` · `code-review` (read-only) · `test` · `document` · `summarize` · `translate` · `rewrite` · `brainstorm` · `compare` |

---

## Availability

Every command is listed for every agent. One the agent cannot run carries the reason instead of disappearing, so the menu can explain itself: `/compact` and the tool commands need a deep agent, `/remember` and `/forget` need memory on, `/recall` needs past-conversation search on — the same `use_memory` / `search_past_convs` flags the tools themselves are gated on (`AgentFacts.for_run`) — and `/research` needs a web search server (`web_search`: the bridge counts the user's runnable servers flagged web search, `mcp_access.has_web_search_server`; the run checks its own MCP access bundle again). `GET /commands/{user_id}/{agent_slug}` (internal-caller only; `agent_owner_id`, `use_memory`, `search_past_convs`, `web_search` as query parameters) returns them all with `available` / `unavailableReason`, `unavailableCode` (the missing requirement a client can act on, `web_search`), and an agent command's `runsPerHour` / `pauseSeconds`; the bridge proxies it. Sending a command whose `unavailableCode` is `web_search` is a `409 {code: "<command>_no_web_search"}` (the UI points at Plugins); any other unavailable command stays a 422.

---

## An Agent Command — `/workflow`

`/workflow <what it should do>` (or `/workflow` alone: "build it from this chat") runs **one turn** on the agent the command's file names. The catalog row carries it: `kind: "agent"`, `agent: "workflow-builder-v1"`, `agentName: "Workflow builder"`. Nothing hardcodes the slug: the bridge reads it from the catalog row and resolves the **platform** agent with that slug (`engine/agents/command_agents.command_agent`; 503 when it is not registered).

| Rule | Where |
| --- | --- |
| The answering agent is **hidden** (`agents.hidden`, from its manifest): never in `GET /v1/agents`, never `conversation.agent` — it answers that turn only; the answer row's `agent_id` is the builder, the user message records `messages.command = {"name":"workflow"}` | `catalog.sync_agents_with_service`, `router/agents/catalog.py`, `runs/records.create_inference_run_record` |
| **Follow-up rule.** A hidden agent runs only on its command, or on a turn whose user message **replies to one of its own answers** — the client then sends the hidden agent's id as `agentId` (no command). Anything else naming it (a new conversation, another branch) is a 400 "Unknown or inactive agent.". The client leaves builder mode by sending the conversation's own agent again. A retry re-runs its prompt's command, or is a follow-up when the prompt was | `command_agents.route_turn` / `is_follow_up` |
| **What it continues** (`command_target`). A follow-up continues the result of the answer it replies to (back through answers that changed nothing, `_chain_result_id`). A **bare `/workflow`** in a conversation where the builder already answered continues the builder's newest result up the turn's branch (`_latest_result_id`, ≤ 400 messages, never a sibling branch), sent as `{result_id, via: "latest"}`: the agents service continues it whether or not the user saved it since (it is the builder's own work in this conversation); a workflow that is not is changed only after the user approves `workflow_open`, once per workflow in the conversation ([workflows § The Workflow builder agent](workflows.md#the-workflow-builder-agent-plan-50-r10)); the builder starts a separate workflow (`draft_new`) when the request asks for one. No builder answer above: no target, a new draft | `command_agents.command_agent_context` |
| **An hourly limit per user and command** (every run on a hidden agent, follow-ups included; one Redis counter per command, `agentcmd:<command>:<user hash>:<hour>`): the command's `runsPerHour` (`/workflow` 10, `/research` and `/deep-research` 5 each), else `BUILDS_PER_HOUR` = 10. A follow-up carries no command: it counts under the command that started its answers (`command_agents.chain_command_name`; one agent may answer several commands), else its agent's first command in the catalog (`commands.agent_command_row`). The run's context carries that command as `agent_command`. Past it: `429 {code:"build_rate_limited", retryAfter, command, limit, message}` with `Retry-After`; Redis down is 503 (fail closed). Checked after the models, before any row | `command_agents.BuildLimiter`, `check_build_start` |
| **No active provider** is the usual `428 provider_key_missing` (or 409) before any row — so no run and no draft. The builder's `main` slot has no default (plan 50 D4): it runs on the user's default chat model (the picker's first), sent as `model_overrides.main`, unless they picked one in its model settings | `model_availability.resolve_run_models` |
| The run is not steerable (messages sent meanwhile queue) | `steering.steerable` |
| The run's context adds `owner_catalog` (the owner's non-hidden agents, ≤50, and offered models, ≤60) and, on a follow-up, `command_target.result_id` — the result the replied answer's last card event names (`RESULT_EVENTS`: `WORKFLOW_DRAFT`/`WORKFLOW_BUILD` → `workflowId`, `RESEARCH_REPORT`/`RESEARCH_PROGRESS` → `documentPath`), so follow-ups patch the same draft or report | `command_agents.command_agent_context` |

**In the UI.** The menu shows an agent command like a prompt command, with a chip naming who answers ("Workflow builder", from `agentName`); picking it leaves `/workflow ` in the draft, highlighted. `/workflow <text>` and `/workflow` alone send the usual `new` / `send` payload with the conversation's agent and `command: {name:"workflow"}`. **Builder mode** (`useWorkflowBuilder`, rules in `features/chat/lib/workflowBuilds.ts`): while the last message on the visible branch is a settled builder turn (an answer with a build card, or a follow-up of one that only read or chatted), a message without a command goes to the builder — `agentId` = that answer's `agentId`, `parentMessageId` = the answer (`InferenceCtx.followUpAgentId`). The composer shows it as a chip in its bottom row, right of "+" (the builder's icon, "Workflow builder", a ✕; placeholder "Ask the Workflow builder for changes..."), like ChatGPT's Deep Research: the ✕ (aria-label "Stop using Workflow builder") or Backspace in an empty composer leaves builder mode for this conversation until the next build, and the next message goes to the agent the composer had before. The mode holds while a builder turn runs — a follow-up keeps the turn it follows up, a `/workflow` build counts once its answer's agent is known — so the chip never drops mid-run (a message typed then is queued for the builder). The chip is one shared component for every agent-kind command (`shared/ui/composer-mode-chip.tsx`, fed a `ComposerAgentMode`: command, agent, label, icon, placeholder, exit handler), so `/research` and `/plan` reuse it. **The "+" menu's Workflow row** switches the same mode — one state (`useWorkflowBuilder` `toggle`), so the row's check and the chip always agree and the chip's ✕ unchecks the row. Switched on after a builder answer it follows that answer up (again, if the user had left it). Switched on with no builder answer to follow up, the mode is **armed**: the chip shows "Workflow builder" (no agent id yet, placeholder "Describe the workflow to build..."), and the next message is sent as `/workflow <text>` — the conversation's agent + `command: {name:"workflow"}` (`InferenceCtx.modeCommand`; the draft's own `/name` wins, and a failed start never writes it into `pendingCommand`). Arming lasts until that message is on screen (a failed start takes the optimistic message back, and the mode with it), belongs to the conversation it was switched on in, and needs `/workflow` available in the agent's catalog; off — the row again, the ✕ or Backspace in an empty composer — goes back to plain sends. The row is unavailable while a run goes ("Available when the answer finishes"), as the chip is. A message carrying a command always uses the conversation's agent. Start errors get their own copy (`agentCommandErrorCopy`, per command): 429 `build_rate_limited` → "Workflow build limit reached … Try again in N minutes" (for `command: "research"` the Deep Research wording, with its `limit`) (from `retryAfter` / `Retry-After`), 400 "Unknown or inactive agent." → "The Workflow builder can't answer here", 503 → "Workflow builder unavailable"; a missing provider still opens the provider banner.

**One mode hook for every agent command** (plan 06 P0). The rules above are not the Workflow builder's own: `features/chat/lib/agentCommandTurns.ts` holds the follow-up and turn rules for any agent command (`AgentCommandSpec` = command, how a card names its result and title), `features/chat/hooks/useAgentCommandMode.ts` the arm / follow-up / leave / toggle state over them (`AgentCommandConfig`: icon, labels, placeholders, `availableAfter`), and `useWorkflowBuilder` / `useResearchMode("research" | "deep")` are thin configs. A spec may name its `siblingCommands` (the other commands of the same agent: a turn carrying one is a new turn, never a follow-up) and a `displayName` (the chip names the mode, not the agent). `useComposerCommandModes` combines them: **only one agent mode is on at a time** (Research, Deep research and Workflow leave each other), and it hands the composer `composerMode` (the chip), `toggles` (the "+" rows, `ComposerModeToggle[]`), `followUpAgentId` and `command`. `ChatInputBar` takes `commandModes` instead of a Workflow-specific prop. A 409 `research_no_web_search` / `deep-research_no_web_search` gets `researchErrorCopy` ("Connect a web search server in Plugins"). The research card itself is described in [deep-research](deep-research.md).

The agents service checks again: an agent command is accepted only on the platform agent its file names (`resolve_invocation(agent_slug=…)`), never on a user's agent sharing the slug. The instruction is rendered into the turn as for a prompt command; the builder itself is described in [workflows § The Workflow builder agent](workflows.md#the-workflow-builder-agent-plan-50-r10).

---

## The Turn

`render_command` builds the user message: `The user ran the /<name> command.`, the instruction, a note that what follows is the subject and not a change to the instructions, then the user's text between `<command_input>` markers. The markers are escaped inside the text, so an argument can never close the fence and continue in the platform's voice. `apply_command` rewrites only the **last user message** (its text part, when the content is a list with images; the images stay); earlier messages and the input list are untouched. The rewritten message is what the checkpoint keeps, so later turns still know what was asked — but the next message carries no command and runs with the agent's full capabilities.

`command_permissions` is the only place a command touches capabilities: `read-only` appends `FilesystemPermission(write, "/**", deny)` to the agent's own write-deny ladder in `build_deep_agent`. Nothing returns fewer rules than the agent already has.

---

## The Bridge

A user message may carry `command: {"name"}` (`schema.CommandInvocation`, extra keys refused, the name command-shaped). Its **argument is the message content**, which may be empty (`/summarize`); the browser never sends an instruction. On send, edit and new, `engine/agents/commands.check_invocation` asks the agents service for this (user, agent)'s catalog — with the user's `use_memory` / `search_past_convs` — and refuses (422) an unknown command, an action, or one the agent cannot run, **before anything commits**; it returns the catalog row, so an `agent` command is then routed to its agent (above). The message stores `messages.command = {"name"}` (migration `0040`). `command_context()` turns it into the run context's `{"command": {"name", "args": content}}`, which rides the shared request block — so the HITL `/resume` legs carry it too, and a retry (same user message) re-runs it. A retry on the same agent is not re-checked by the bridge (it was when sent); a retry handed to another agent (the header picker's) is checked against that agent like a send, and so is an edit's kept command — an unknown one is a 422, never run as something else. The agents service checks every run.

`GET /v1/commands/{user_id}/{agent_id}` (auth → `commands_rate_limit`, 120/min per user) is the `/` menu: the catalog passed through, a private agent of another user refused (403), 503 when the agents service cannot answer. Forks copy `command`; share snapshots carry it and the import keeps only a well-formed `{"name"}` on a user message.

---

## The Composer

A command lives **in the text**. A `/word` the caret is in or right after — at the start of the draft or after whitespace, so `a/b` and URLs never trigger it — opens the menu above the composer (`SlashCommandMenu`, shadcn `Command`/cmdk), mid-sentence too. The caret never leaves the textarea: `useSlashCommands` tracks it (`onChange` and `onSelect`) and drives the selection — ↑ ↓ move, Enter or Tab pick, Esc closes for that token — while cmdk only mirrors it and handles the mouse. Items come from `GET /v1/commands/{user}/{agent}` for the agent the next message goes to (cached a minute per agent): runnable first, prefix matches first; an unavailable command stays, dimmed, with its reason, and picking it only explains. The menu's height is the room between the composer and the chat header (`useSpaceAbove`, re-measured every frame while it is open), so it never reaches the header. An action the app cannot run yet (`/files` until phase 5) is never offered.

**The "+" menu opens it too.** The composer's "+" is a Claude-style menu (`ComposerPlusMenu`, the shared Radix dropdown; rows are data from `features/chat/lib/composerMenu.ts`, typed `ComposerMenuItem`: id, icon, label, aria-label, hint, kind `action` / `toggle` / `submenu`, checked, disabled reason, onSelect — the `submenu` row type is drawn with a chevron and Radix `Sub`, unused for now). Rows today: **Upload files** (the file picker; hint Ctrl+U / Cmd+U), **Research**, **Deep research** and **Workflow** (one toggle row per agent-command mode, `modes: ComposerModeToggle[]`, id = the command; dimmed with the catalog row's reason — `unavailableCode: "web_search"` reads "Connect a web search server in Plugins" — or "Available when the answer finishes"; see [An Agent Command](#an-agent-command--workflow)) and **Commands** (hint `/`), which calls `useSlashCommands` `openMenu()`: a `/` goes in at the caret — set apart from the words around it — and the caret lands after it, so this is the same menu typing `/` opens. Commands is unavailable when the agent offers none. Arrow keys, Home/End, typeahead, Enter and Esc are Radix's; a finger opens it on the tap's click (`useTouchMenuTrigger`, the menu stays modal); after Workflow or Commands focus goes to the textarea, else back to "+" only after keyboard use.

**Ctrl/Cmd+U** is the file picker's shortcut (with Alt/Option+A, `attachments.open` in `shared/lib/shortcuts.ts`). It overrides the browser's Ctrl+U (view source) only while the composer can take files (`useComposer` `canOpenAttachments`: its file input is mounted — the chat bar is showing, not voice mode, an approval takeover or another page — and no dialog or menu is open); anywhere else the shortcut does not match and the browser keeps its key.

| Picked | What happens |
| --- | --- |
| A prompt command, or an action that takes text (`/rename`) | The `/word` at the caret is replaced by `/name ` in place (`applyPick`). It stays in the text, **highlighted** by `DraftHighlight` — a mirror of the draft laid under the textarea (same box, font and wrapping), whose own text turns transparent while a command is present; the caret and selection stay the textarea's |
| An action without text (`/compact`, `/share` …) | It runs at once through `createCommandActions` — exactly what its button calls — and its token leaves the draft |

The draft's command is **the first runnable `/name` in it** (`findCommand`), one per message; the hook keeps `composer.pendingCommand` equal to it, so what is highlighted is what is sent — deleting the `/name` deletes the command. **The `/name` is a UI affordance only, never part of the prompt:** on send, `message.content` is the draft *without* it and the command travels as `message.command = {name}` in the `new`, `send` and `shared_continue` payloads (and on the optimistic bubble); a command alone sends no text. The draft itself is kept whole, so a failed start restores it — highlight included. The agent never looks for commands in the text. An action command (`/rename Quarterly plan`) runs with the text around it instead of sending. An edit keeps the message's command. The bubble shows the command highlighted in front of the text (`markCommand` in `Content.tsx`).

**`/rename`'s title is optional.** With text it is a manual rename (`PATCH …/title`). With none, it **retitles the conversation from the branch on screen**: the UI posts `POST /v1/conversations/{user_id}/{conversation_id}/title/generate {"leafMessageId"}` with the tip of the visible branch (its last saved message), shows a loading toast ("Writing a title…"), then "Renamed to “…”" and updates the sidebar row and the open view through the same path as a manual rename. The bridge writes the title with the conversation agent's own main model ([conversation-management § Retitle from the branch](conversation-management.md#retitle-from-the-branch)); a provider that is off comes back as the plan 47 `409 provider_inactive` and goes to the composer's provider banner. With no saved message yet, the action only says "Nothing to title yet".

**`/btw <question>` asks on the side, also while the agent works.** The UI posts `POST /v1/conversations/{user_id}/{conversation_id}/side-question {"leafMessageId", "question"}` (CSRF, owner only, `side_question_rate_limit` — 20/min per user) and the agent's companion says the answer on a tray that comes out from behind the composer (`SideAnswerCard` in a `ComposerNote`, state in `useSideQuestion`), one at a time. It goes with its ✕ or Escape, with a new question, on leaving the conversation, and, once answered, as soon as the conversation goes on: a message sent (also one that waits in the queue), a retry, an edit, another branch. An answer still awaited stays through those; closing it or leaving stops its model call (`core/http/disconnect.py`).

- **What it is answered from** (`engine/conversations/side_questions.py::conversation_text`): the branch ending at `leafMessageId`, as text, the newest messages first to be kept (60,000 characters in all, 12,000 per message; `[earlier messages left out]` marks the cut). Attached files are only named. A message still being written is read from the live run of this process (`inference_run_manager.live_events`): what the agent wrote so far and its own tool calls, with the start of their arguments and results — never its thoughts, nor a sub-agent's steps.
- **Who answers.** One side call on the conversation agent's effective main model at its lowest effort (`POST /side-questions/answer`, `utils/side_question.py`; `SIDE_CALL_TIMEOUT_SECONDS`), with no tools. The conversation is fenced as material, never instructions. A provider that is off goes to the composer's banner, as for `/rename`; no answer is a `502`, said in the card.
- **What it changes: nothing.** The run is not touched, the agent never sees the question, and neither question nor answer is stored — a later turn knows nothing of it.

---

## Sharp Edges

- **A HITL resume carries the command too.** A resume rebuilds the agent from the context the bridge sends; without `context.command`, a paused `/code-review` would continue without its read-only rule. The command rides the request block shared by `/stream` and `/resume`.
- **`full_seed` re-sends older turns plain.** A turn that rebuilds the whole history (new branch without a committed checkpoint) sends earlier command messages as their typed text only; only the current turn is rendered.
- **Actions never reach a run.** The agents service refuses one in a run context (`runs in the app`); the UI calls the action's own endpoint.
- **The rewrite happens before the agent is built.** `apply_command` runs in `/stream` whatever the agent's kind; only `read-only` is deep-agent specific (it narrows the deep agent's filesystem).

---

## File Map

| Concern | File | Notes |
| --- | --- | --- |
| Package | [magenticx/agents/harness/commands/](../../magenticx/agents/harness/commands/) | `spec.py`, `registry.py`, `render.py`, `policy.py` |
| Built-in commands | [magenticx/agents/harness/commands/builtin/](../../magenticx/agents/harness/commands/builtin/) | one `COMMAND.md` per folder |
| Catalog endpoint | [magenticx/agents/router/commands.py](../../magenticx/agents/router/commands.py) | `GET /commands/{user_id}/{agent_slug}` |
| Run integration | [magenticx/agents/router/inference.py](../../magenticx/agents/router/inference.py), [base_agent.py](../../magenticx/agents/harness/abstractions/base_agent.py), [deep_agent/build.py](../../magenticx/agents/harness/abstractions/deep_agent/build.py) | check + rewrite in `/stream`; `command_spec`; permissions |
| Bridge | [magenticx/dialogue_bridge/engine/agents/commands.py](../../magenticx/dialogue_bridge/engine/agents/commands.py), [router/agents/commands.py](../../magenticx/dialogue_bridge/router/agents/commands.py) | catalog proxy, `check_invocation`, `command_context` |
| `/btw` | [side_questions.py](../../magenticx/dialogue_bridge/engine/conversations/side_questions.py), [side_question.py](../../magenticx/agents/utils/side_question.py), [useSideQuestion.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useSideQuestion.ts), [SideAnswerCard.tsx](../../magenticx/agentic_ui/src/features/chat/components/SideAnswerCard.tsx), [ComposerNote.tsx](../../magenticx/agentic_ui/src/features/chat/components/ComposerNote.tsx) | the text, the side call, the answer and its tray |
| Agent commands | [magenticx/dialogue_bridge/engine/agents/command_agents.py](../../magenticx/dialogue_bridge/engine/agents/command_agents.py) | routing, follow-up rule, build limit, run context |
| Agent-command modes (UI) | [useAgentCommandMode.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useAgentCommandMode.ts), [useComposerCommandModes.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useComposerCommandModes.ts), [agentCommandTurns.ts](../../magenticx/agentic_ui/src/features/chat/lib/agentCommandTurns.ts), [useWorkflowBuilder.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useWorkflowBuilder.ts), [useResearchMode.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useResearchMode.ts), [workflowBuilds.ts](../../magenticx/agentic_ui/src/features/chat/lib/workflowBuilds.ts), [composer-mode-chip.tsx](../../magenticx/agentic_ui/src/shared/ui/composer-mode-chip.tsx), [inferenceErrors.ts](../../magenticx/agentic_ui/src/features/inference/inferenceErrors.ts) | builder mode, follow-up target, the composer chip, start-error copy |
| "+" menu | [ComposerPlusMenu.tsx](../../magenticx/agentic_ui/src/features/chat/components/ComposerPlusMenu.tsx), [composerMenu.ts](../../magenticx/agentic_ui/src/features/chat/lib/composerMenu.ts), [shortcuts.ts](../../magenticx/agentic_ui/src/shared/lib/shortcuts.ts) | the rows as data, Upload / Deep research / Workflow / Commands, Ctrl/Cmd+U |
| UI | [useSlashCommands.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useSlashCommands.ts), [SlashCommandMenu.tsx](../../magenticx/agentic_ui/src/features/chat/components/SlashCommandMenu.tsx), [slashCommands.ts](../../magenticx/agentic_ui/src/features/chat/lib/slashCommands.ts), [commandActions.ts](../../magenticx/agentic_ui/src/features/chat/handlers/commandActions.ts) | menu + chip, the rules, the actions |
| Tests | [tests/agents/test_commands.py](../../tests/agents/test_commands.py), [tests/dialogue_bridge/agents/test_commands.py](../../tests/dialogue_bridge/agents/test_commands.py), [test_command_agents.py](../../tests/dialogue_bridge/agents/test_command_agents.py), [tests/agents/test_workflow_builder.py](../../tests/agents/test_workflow_builder.py), [tests/agentic_ui/slash-commands.test.tsx](../../tests/agentic_ui/slash-commands.test.tsx), [workflow-builder-chat.test.tsx](../../tests/agentic_ui/workflow-builder-chat.test.tsx), [composer-plus-menu.test.tsx](../../tests/agentic_ui/composer-plus-menu.test.tsx), [agent-command-mode.test.tsx](../../tests/agentic_ui/agent-command-mode.test.tsx) | files, availability, refusals, fence, policy, endpoints; storing, refusing, context, menu, copies |
