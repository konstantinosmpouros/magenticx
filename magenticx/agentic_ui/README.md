# Agentic UI

`agentic_ui` is the browser-facing frontend for magenticX. It is a React 18 + Vite single-page application, built into static files and served by nginx. It renders the chat workspace and the pages around it (agents, automations, workflows, artifacts, plugins), signs users in through the dialogue bridge, and follows each run's AG-UI events over a resumable Server-Sent Events (SSE) stream, folding them into a timeline of thinking, tool calls, plans, sub-agents and approvals.

The UI does not call the agents service, Redis or Postgres directly. Every backend request goes through the dialogue bridge under `/api/v1/*`, with nginx inside the UI container acting as the reverse proxy.

The authoritative reference for the code layout is [docs/development/frontend-architecture.md](../../docs/development/frontend-architecture.md). This README is the overview; where a doc covers a topic in depth, it links there.

## Responsibilities

- Sign users in through the bridge (Microsoft Entra ID by default, or the other identity providers it lists) and keep the bridge-issued session cookies fresh (silent refresh, account switching).
- Render the chat: agent selection, conversation history, message editing, branching, private mode, slash commands, queued messages.
- Fold AG-UI run events into visible answers, thinking, tool activity, plan snapshots, sub-agent traces, approvals (HITL), citations, charts and artifacts.
- Follow server-owned runs that survive navigation and refresh: hydrate active runs on load and resume each SSE stream from the last seen event (`since=<seq>`) without restarting the run.
- Follow async sub-agent tasks (plan 41) on the conversation's own event channel.
- Host the pages around the chat: the agents gallery, agent page and builder, Automations (schedules + workflows), the workflow builder, Artifacts, Plugins (skills, MCP servers, connectors).
- Host the document canvas, voice mode, dictation, sharing, reporting, search and the settings panel (model providers, usage, data export, account deletion).
- Validate files before upload and hand attachment persistence to the bridge.
- Cache lightweight UI state locally so reloads feel faster, without storing whole transcripts in the browser.

## System Position

```mermaid
flowchart LR
    User["Browser User"]
    UI["Agentic UI\nReact + Vite SPA"]
    Nginx["nginx\nstatic hosting + /api proxy"]
    Bridge["Dialogue Bridge\nFastAPI BFF"]
    Agents["Agents Service"]
    Entra["Identity provider\n(Microsoft Entra ID, ...)"]
    PG["Postgres"]
    Redis["Redis\nrun event log"]

    User --> UI
    UI --> Nginx
    Nginx --> Bridge
    Bridge --> Entra
    Bridge --> PG
    Bridge --> Redis
    Bridge --> Agents
```

## Runtime Architecture

`App.tsx` wires the global providers (TanStack Query, themes, tooltips, toasts) and the routes. `app/WorkspaceShell.tsx` is a layout route: the persistent shell (sidebar, search, settings and dialog modals, the welcome tour) that never unmounts while the URL picks the view in its `<Outlet/>`. `app/useChatWorkspace.tsx` builds the workspace bundle once per render, and the route views read it through `app/workspaceContext.ts`.

```mermaid
flowchart TD
    Main["main.tsx"]
    App["App.tsx\nproviders + routes"]
    Shell["app/WorkspaceShell\n(layout route)"]
    Workspace["app/useChatWorkspace\n+ workspaceContext"]
    Views["pages/*View\n(in the shell's Outlet)"]
    Public["Login / SharedConvPage /\nlegal pages"]
    Features["features/*"]
    Shared["shared/\nui, lib/api, lib/types, stores"]

    Main --> App
    App --> Shell
    App --> Public
    Shell --> Workspace
    Shell --> Views
    Views --> Features
    Workspace --> Features
    Features --> Shared
```

Dependencies run one way: `app`/`pages` → `features` → `shared`. `shared/` never imports from a feature.

## Routes

| Route | View | Notes |
| --- | --- | --- |
| `/`, `/c/:conversationId` | `ChatView` | Inside `WorkspaceShell` |
| `/agents`, `/agents/:agentId` | `AgentsView` → gallery, agent page | Agent page tabs: Overview, Tools, Skills, Approvals, Memory, History |
| `/agents/new`, `/agents/:agentId/edit` | `AgentsView` → agent builder | |
| `/automations` | `AutomationsView` | Schedules and workflows; `/tasks` redirects here, query kept |
| `/workflows/new`, `/workflows/:id/edit` | `WorkflowBuilderView` | |
| `/workflows/:id`, `/workflows/:id/runs/:runId` | `WorkflowView` | A workflow's latest run, or one run |
| `/artifacts` | `ArtifactsView` | Every file of the user's, across conversations |
| `/plugins`, `/plugins/mcp/:serverId`, `/plugins/skill/:skillId` | `PluginsView` | Connectors and skills, a tab each (`?kind=skill`), the user's on top and Browse under them, one open list with `?section=`; a connector's or skill's own page |
| `/login` | `Login` | One sign-in button per identity provider the bridge lists |
| `/share/:token` | `SharedConvPage` | Public read-only snapshot, optional signed-in continuation |
| `/terms`, `/privacy`, `/cookies` | Legal pages | Reachable before cookie consent |
| anything else | `NotFound` | |

Every page except the chat is lazy-loaded and prefetched once someone is signed in (`app/routeLoaders.ts`).

## Features

Each feature owns its `components/`, `hooks/`, `handlers/` and `lib/` under `src/features/<feature>/`.

| Feature | What it does | Flow doc |
| --- | --- | --- |
| `chat` | Transcript, composer, sidebar, header, approval cards, slash command menu, message parts | [conversation-management](../../docs/flows/conversation-management.md), [slash-commands](../../docs/flows/slash-commands.md) |
| `inference` | The AG-UI run engine: run start/observe, the timeline fold, HITL, async sub-agent task tree | [inference-streaming](../../docs/flows/inference-streaming.md), [async-subagents](../../docs/flows/async-subagents.md), [agui-protocol](../../docs/development/agui-protocol.md) |
| `agents` | Agents gallery, agent page (with each agent's model per slot), agent builder | [agent-builder](../../docs/flows/agent-builder.md), [agent-memory](../../docs/flows/agent-memory.md), [agent-version-history](../../docs/flows/agent-version-history.md) |
| `automations` | The Automations page: schedules and workflow rows | [scheduled-tasks](../../docs/flows/scheduled-tasks.md) |
| `workflows` | Workflow builder and run view | [workflows](../../docs/flows/workflows.md) |
| `artifacts` | The Artifacts page: every file, grid or list | [attachments](../../docs/flows/attachments.md) |
| `canvas` | The document canvas for `.md` files: edit, comments, suggestions, versions, export, Ask agent | [canvas](../../docs/flows/canvas.md) |
| `plugins` | The Plugins page: skills, MCP servers and connectors | [remote-skills](../../docs/flows/remote-skills.md), [mcp-servers](../../docs/flows/mcp-servers.md), [connectors](../../docs/flows/connectors.md) |
| `settings` | Settings panel (General, Notifications, Personalization with the search model, Voice, Usage, Data controls, Storage, Safety, Security, Providers, Account), shortcuts and help panels | [keys-and-providers](../../docs/flows/keys-and-providers.md), [usage-analytics](../../docs/flows/usage-analytics.md), [data-export](../../docs/flows/data-export.md), [account-deletion](../../docs/flows/account-deletion.md), [user-preferences](../../docs/flows/user-preferences.md) |
| `voice` | Voice mode: the agent answers by voice, with the pet or the avatar on screen | [voice-mode](../../docs/flows/voice-mode.md) |
| `avatar` | The 3D character voice mode can show | [frontend-architecture § The avatar](../../docs/development/frontend-architecture.md#the-avatar) |
| `sharing` | Share panel | [conversation-sharing](../../docs/flows/conversation-sharing.md) |
| `auth` | Session effects, account switching, sign-in sky, the first-visit welcome story (plan 49) | [authentication-and-session](../../docs/flows/authentication-and-session.md) |
| `onboarding` | The pet-led tour after the welcome and the Get started lessons (plan 49) | [frontend-architecture § Get started checklist](../../docs/development/frontend-architecture.md#get-started-checklist) |
| `attachments` | Attachment preview panel and attachment handler | [attachments](../../docs/flows/attachments.md) |
| `reporting`, `search`, `catalog` | Report panel, search panel, agent and tool discovery | [catalog](../../docs/flows/catalog.md) |

### MCP servers

There are no built-in MCP tools and no tool catalogue picker in the settings. Each user adds their own remote MCP servers on **Plugins → MCP servers** (a catalogue vendor server or a custom URL), connects OAuth where needed, and switches servers and tools on per agent. A catalogue service the user signs in to with their own account is a **connector**: on or off for every agent on its page, and per chat from the composer's "+" menu. Writing a secret asks for a fresh sign-in in a popup (step-up). The stack's own `mcp_gateway` is only an egress proxy the backend uses; the UI never talks to it. See [mcp-servers.md](../../docs/flows/mcp-servers.md) and [frontend-architecture § The Plugins page](../../docs/development/frontend-architecture.md#the-plugins-page-plans-39-and-51).

## Authentication and Session Model

Sign-in is OIDC only: Microsoft Entra ID by default, or any identity provider the bridge lists (plan 55); there is no username/password login. The bridge is the sole auth surface and the UI never holds a token.

- The sign-in page draws a button per provider from the bridge's `/auth/config` (`features/auth/lib/signInOptions.ts`). A button navigates to `/api/v1/auth/oidc/login`; the bridge runs the OIDC round trip and sets HttpOnly session and refresh cookies plus a readable CSRF cookie (double-submit).
- `GET /api/v1/auth/session` restores browser state; `POST /api/v1/auth/session/refresh` renews it, both before expiry (a timer in `useSessionEffects`) and on the first 401 (`shared/lib/http.ts` → `shared/lib/sessionRefresh.ts`, single-flight across tabs).
- Several accounts can be signed in on one browser: the others are parked server-side and the account menu switches between them (`features/auth/hooks/useAccountSwitching.ts`).
- Writing a secret (a provider key, an MCP server key) can require a fresh sign-in popup (`shared/hooks/useStepUp.ts`).
- An account awaiting deletion signs in to a frozen session that shows `PendingDeletionScreen`.
- `localStorage` keeps only a lightweight session snapshot for UX continuity (`shared/lib/authStorage.ts`, key `mx_auth_session`); the bridge session is authoritative.

```mermaid
sequenceDiagram
    participant U as User
    participant UI as Agentic UI
    participant B as Dialogue Bridge
    participant E as Identity provider

    U->>UI: Click "Sign in with ..."
    UI->>B: navigate to /api/v1/auth/oidc/login
    B-->>U: 302 to the provider
    U->>E: sign in (password, MFA — at the provider)
    E-->>B: 302 to /api/v1/auth/oidc/callback
    B-->>UI: Set session, refresh and CSRF cookies, 302 to /
    UI->>B: GET /api/v1/auth/session
    B-->>UI: Authenticated user payload
    UI->>UI: Save lightweight session snapshot
```

Full flow, cookies, refresh and account switching: [authentication-and-session.md](../../docs/flows/authentication-and-session.md).

## Bootstrap and Rehydration

`useAuthRehydrateEffect(...)` (`features/auth/hooks/useSessionEffects.ts`) is the startup path for an already-open browser session. It:

1. Starts reading the IndexedDB UI snapshot for the stored user while it restores the session against the bridge (retrying while the bridge is unreachable, with the loader up).
2. Clears local browser state and shows the sign-in page if the bridge says there is no session.
3. Paints from the snapshot when it belongs to the same user.
4. Raises `sessionReady` so a deep-linked conversation starts loading, then fetches agents, skills, preferences and conversation summaries.

The local and IndexedDB caches are accelerators; server responses win.

```mermaid
flowchart TD
    Start["App opens"]
    Restore["GET /api/v1/auth/session\n(+ IndexedDB snapshot read in parallel)"]
    NoSession["Clear local session, show sign-in"]
    Snapshot["Paint from the snapshot (same user only)"]
    Ready["sessionReady: route loads its conversation"]
    Fetch["Fetch agents, skills, preferences, conversations"]

    Start --> Restore
    Restore -->|Unauthenticated| NoSession
    Restore -->|Authenticated| Snapshot
    Snapshot --> Ready
    Ready --> Fetch
```

## Data Access Layer

All network traffic goes through `src/shared/lib/api/` (one module per domain, re-exported from `index.ts`), built on `src/shared/lib/http.ts`. `http.ts` adds credentials, the CSRF token and a correlation id (`withSessionRequest` in `shared/lib/utils.ts`), refreshes the session once on a 401, and validates each response against a Zod schema from `shared/lib/schemas.ts` (strict in development, fail-open in production). A component or hook that calls `fetch()` itself is wrong.

The UI expects the backend under `/api/v1`. Main groups:

| Group | Prefix | Module |
| --- | --- | --- |
| Auth, accounts, sessions | `/auth` | `auth.ts` |
| Account (profile, avatar, deletion) | `/account` | `account.ts` |
| Catalog (agents, models, built-in tools, suggestions) | `/catalog` | `catalog.ts` |
| Agents (custom agents, tools, approvals, model) | `/agents` | `agents.ts`, `approvalModes.ts` |
| Conversations (list, archive, share, fork, compact, documents, sources, queue) | `/conversations`, `/shared-conversations` | `conversations.ts`, `sharing.ts`, `documents.ts`, `citations.ts` |
| Messages | `/messages` | `messages.ts` |
| Attachments, artifacts, thumbnails, remote images | `/attachments`, `/remote-images` | `attachments.ts`, `remoteImages.ts` |
| Inference runs (start, list active, cancel, resume, events) | `/inference/runs` | `inference.ts`, `inference-stream.ts` |
| Async sub-agent tasks (SSE via `reconnecting-stream.ts`) | `/tasks`, `/conversations/{user}/{conv}/events` | `asyncTasks.ts` |
| Skills, plugins (MCP servers), memories, slash commands | `/skills`, `/plugins`, `/memories`, `/commands` | `skills.ts`, `plugins.ts`, `memories.ts`, `commands.ts` |
| Schedules, workflows | `/scheduled-tasks`, `/workflows`, `/workflow-runs` | `tasks.ts`, `workflows.ts` |
| Model providers and keys, custom model servers | `/providers` | `providers.ts` |
| Preferences, onboarding, usage, export | `/preferences`, `/usage`, `/export` | `preferences.ts`, `onboarding.ts`, `usage.ts`, `export.ts` |
| Search, speech, voice, favicons | `/search`, `/speech`, `/voice`, `/favicons` | `search.ts`, `voice.ts`, `favicons.ts` |

The bridge side of every route: [dialogue-bridge-reference.md](../../docs/development/dialogue-bridge-reference.md).

## AG-UI Streaming Model

The most important runtime path is the detached inference run. The UI never proxies a model stream or persists messages itself. `useInferenceRuns` (`features/inference/useInferenceRuns.ts`, one instance in the workspace) handles it:

1. `POST /api/v1/inference/runs/{userId}/start` starts the run on the bridge and returns the conversation detail, sidebar summary, run and AI placeholder message. If the conversation is busy, the message can be queued instead (up to five).
2. `connectInferenceStream(...)` (`shared/lib/api/inference-stream.ts`) opens `GET /api/v1/inference/runs/{userId}/{runId}/events` as SSE. Frames are a `snapshot` on a fresh subscribe, one `event` per Redis stream entry (its `seq` is the SSE event id), then `terminal`.
3. The client keeps the last `seq` per run. After any drop it reconnects with `?since=<seq>` and the bridge replays what was missed from Redis. Backoff is `[250 ms … 30 s]` and never gives up (a run paused at an approval may wait for minutes); an offline tab waits for the browser's `online` event. A 400/401/403/404 is permanent.
4. Each event goes through `applyRunEvent(...)`, which updates the run state, the conversation list and the timeline, at most once per animation frame.

If the browser navigates away or refreshes, the run continues on the server. On remount, `getActiveInferenceRuns()` (`?status=active`) hydrates runs still in progress and reopens a stream for each. Cancel and approval resume are `POST …/{runId}/cancel` and `POST …/{runId}/resume`.

Async sub-agent tasks (plan 41) use the same SSE pattern on the conversation channel (`/conversations/{user}/{conv}/events`) and per-task streams (`/tasks/{user}/{task}/events`), through `useBackgroundTasks`.

```mermaid
sequenceDiagram
    participant UI as Chat view
    participant Hook as useInferenceRuns
    participant B as Dialogue Bridge
    participant R as Redis
    participant A as Agents Service

    UI->>Hook: beginRun(request)
    Hook->>B: POST /api/v1/inference/runs/{userId}/start
    B-->>Hook: detail + summary + run + placeholder
    B->>A: stream the agent (detached task)
    A-->>B: AG-UI events
    B->>R: XADD the run's event log
    Hook->>B: GET .../{runId}/events?since=<seq> (SSE)
    B-->>Hook: snapshot, then event frames (id = seq)
    Hook->>Hook: applyRunEvent(...) folds into the timeline
    B-->>Hook: terminal
```

Full flow: [inference-streaming.md § Phase 4 - Observation (SSE)](../../docs/flows/inference-streaming.md).

## Run Timeline

The UI shows agentic traces, not just text. `features/inference/timeline.ts` folds the run's AG-UI events into a timeline client-side: standard events (run lifecycle, thinking, text messages, tool calls) plus the app's custom events declared in `features/inference/agui.ts`:

| Event | Renders as |
| --- | --- |
| `PLAN_SNAPSHOT` | The task plan |
| `TASK_SUBAGENT`, `SUBAGENT_EVENT`, `SUBAGENT_COMPLETED`, `BEFORE_AGENT_EVENT` | Sub-agent cards and their nested timelines |
| `TASK_LAUNCHED`, `TASK_SETTLED_INLINE`, `TASK_INPUT` | Async sub-agent task tree (plan 41) |
| `HITL_INTERRUPT` | The approval card or an `ask_user` question in the composer's slot |
| `SOURCES` | Search step chips and inline citations |
| `PRESENT_ARTIFACT`, `RENDER_CHART` | File cards (a `.md` opens in the canvas) and charts |
| `TOOL_OUTPUT_DELTA` | A running tool's output as it arrives |
| `RESEARCH_PROGRESS`, `RESEARCH_REPORT` | The Deep research card, then its report tile |
| `WORKFLOW_BUILD`, `WORKFLOW_DRAFT` | The card of a workflow an agent builds, then its draft tile |
| `TOKEN_USAGE`, `CONTEXT_COMPACTION`, `USER_INTERJECTION` | Usage, compaction marker, a message queued during the answer |

The protocol itself: [agui-protocol.md](../../docs/development/agui-protocol.md).

## Conversation and Branching Model

Conversations are branch-aware rather than one linear transcript. `useBranchingHandlers(...)` (`features/chat/handlers/messages.tsx`) computes the active message path, child-message alternatives and the visible message set, so retries, edits and alternate continuations keep their branches. `ChatBody` renders the active branch; `BranchControls` switches between alternatives.

## File Attachments

Attachment validation happens in the browser before the UI sends anything to the bridge. The limits are in `src/shared/lib/uploadGuards.ts`:

- `MAX_SINGLE_FILE_MB = 25`
- `MAX_TOTAL_FILES_MB = 25`
- `PROXY_LIMIT_MB = 50` (must match nginx `client_max_body_size 50M`)

The final check accounts for base64 expansion, so browser-side validation stays inside the nginx body limit.

```mermaid
flowchart LR
    Pick["User selects files"]
    Validate["validateAttachmentsForUpload(...)"]
    Single{"Any file > 25 MB?"}
    Total{"Total raw size > 25 MB?"}
    Inflated{"Inflated payload > 50 MB?"}
    Reject["Show validation error"]
    Send["Send to bridge with message payload"]

    Pick --> Validate
    Validate --> Single
    Single -->|Yes| Reject
    Single -->|No| Total
    Total -->|Yes| Reject
    Total -->|No| Inflated
    Inflated -->|Yes| Reject
    Inflated -->|No| Send
```

## Dictation and Voice Mode

- **Dictation**: the composer records audio (`useComposerDictation`, drawn live by `DictationWave`), posts it to the bridge's `/speech/dictation/{userId}` endpoint and inserts the returned transcript into the draft.
- **Voice mode**: a spoken conversation with the chat's own agent (`features/voice/hooks/useVoiceAgentSession.ts`): each spoken turn is transcribed and sent as a normal message, and the run's answer is read aloud as it streams. The pet or the avatar shows the voice state. See [voice-mode.md](../../docs/flows/voice-mode.md).

The browser never sends audio to the agents service. Dictation, read-aloud and voice mode need the user's OpenAI provider turned on; otherwise their controls are disabled with the reason.

## Keyboard Shortcuts

Shortcuts are defined once in `src/shared/lib/shortcuts.ts`. The global listener is `features/chat/hooks/useKeyboardShortcuts.ts`, the mapping onto page actions is `features/chat/handlers/shortcuts.ts`, and composer-local keys are handled in the composer and inline edit textareas. The Shortcuts panel renders from the same registry.

Global shortcuts use `Alt` (`Option` on macOS), which browsers do not reserve; the file picker also takes `Ctrl/Cmd+U`:

| Keys | Action |
| --- | --- |
| `Alt+B` | Toggle sidebar |
| `Alt+N` | New chat |
| `Alt+K` | Open search |
| `Alt+,` or `Alt+.` | Open settings |
| `Alt+/` | Open shortcuts help |
| `Alt+L` | Focus composer |
| `Ctrl/Cmd+U` or `Alt+A` | Open file picker |
| `Alt+J` | Start dictation |
| `Alt+M` | Voice mode |
| `Alt+G` | Open agent picker |
| `Alt+P` | Toggle private mode (when the chat allows it) |
| `Esc` | Close overlays, cancel dictation or inline edit |
| `Enter` or `Ctrl/Cmd+Enter` | Send |
| `Shift+Enter` | Newline |
| `Shift+Tab` | Switch approval mode |

## Local Persistence Model

| Store | Key | Holds |
| --- | --- | --- |
| `localStorage` | `mx_auth_session` (`authStorage.ts`) | `userId`, `expiresAt`, the user, `lastConversationId`, `selectedAgent`, `isPrivateMode` |
| IndexedDB | `mx_ui_state` (`uiStateStorage.ts`) | Selected agent, private mode, active settings tab, sidebar state, last conversation id, the agent catalog, conversation summaries, preferences, the user's skills |
| TanStack Query cache | in memory | Conversation details per user (cleared on logout and account switch) |

The IndexedDB snapshot is versioned and validated on read. Images and full transcripts are never the durable local source of truth; the bridge is.

## Styling and UI Stack

| Area | Choice |
| --- | --- |
| Framework | React 18, Vite 6, TypeScript (`strict`) |
| Components | shadcn/ui on Radix primitives, plus AI Elements and other adapted components, all in `src/shared/ui/` |
| Styling | Tailwind CSS with semantic tokens; themes in `src/styles/theme/`; CSS split by domain in `src/styles/` (`index.css` is only an ordered `@import` list) |
| Motion, icons | Framer Motion, Lucide |
| Data and state | TanStack Query, Zustand (`shared/stores/`), Zod contracts (`shared/lib/schemas.ts`) |
| Markdown | `streamdown` / `react-markdown` + `remark-gfm`; KaTeX and `rehype-raw` load on demand; `shiki` is the one syntax highlighter |
| Other | Plate (the canvas editor), `@xyflow/react` (agent map, workflow builder), `recharts` (charts, lazy) |

New UI starts from a ready-made component (`npx shadcn@latest add <component>` writes to `shared/ui/`) and is adapted to the project's tokens, fonts and both themes. No raw hex colours in components. Rules: [frontend-architecture.md](../../docs/development/frontend-architecture.md).

## Production Proxy and Container Behavior

The Docker image is a two-stage build:

1. `node:22-alpine` runs `npm ci` and `vite build`, then writes a `.gz` beside every text asset.
2. `nginx:1.30-alpine` serves the static files and proxies `/api/` traffic to the bridge. The release tag is written to `/version.txt`, which the deploy job polls.

`nginx.conf.template` is the boundary between the browser and the bridge:

- strips `/api/` and proxies to `${BFF_BASE_URL}`
- overwrites client IP headers with nginx `$remote_addr`
- injects `X-Internal-Proxy-Secret ${TRUSTED_PROXY_SECRET}` (edge-proxy marker only)
- `^~ /api/v1/inference/runs/` and the `…/(conversations|tasks)/…/events` location carry the SSE streams: no buffering, no gzip, 3600 s timeouts, and the bridge's `X-Accel-Buffering: no` passed through so the proxy in front (NPM on Dennis) streams instead of buffering
- denies `/api/v1/internal/` and the bridge's API docs at the edge
- sets `client_max_body_size 50M`
- serves `.gz` files with `gzip_static`, caches hashed `/assets/` for a year, and includes `security-headers.conf` (CSP, HSTS and the rest) in every location that sets its own headers

```mermaid
flowchart LR
    Browser["Browser"]
    Nginx["nginx container"]
    Bridge["${BFF_BASE_URL}\n(default http://dialogue_bridge:8002)"]

    Browser -->|GET static assets| Nginx
    Browser -->|/api/*| Nginx
    Nginx -->|rewritten upstream request| Bridge
```

## Configuration

| Variable | Meaning |
| --- | --- |
| `BFF_BASE_URL` | Upstream for proxied API traffic. Default `http://dialogue_bridge:8002` |
| `TRUSTED_PROXY_SECRET` | Edge-proxy marker added to proxied requests. The bridge uses it only to trust the forwarded client IP; it authorizes nothing |
| `APP_VERSION` (build arg) | The release tag served as `/version.txt` |

The UI never holds `INTERNAL_SERVICE_SECRET`, the credential between services. Locally every value comes from `magenticx/.env`; on Dennis from Portainer and OCI KMS. nginx listens on port `80` inside the container.

## Directory Map

```text
src/
  main.tsx  App.tsx  error_boundary.tsx   composition root (routes + providers)
  app/        WorkspaceShell, useChatWorkspace, workspaceContext, routeLoaders, WelcomeOverlay
  pages/      one file per route (thin)
  features/   agents, artifacts, attachments, auth, automations, avatar, canvas, catalog, chat,
              inference, onboarding, plugins, reporting, search, settings, sharing, voice, workflows
  shared/
    ui/       design system (shadcn base, ai-elements, ...)
    lib/      http.ts, schemas.ts, utils.ts, *Storage.ts, shortcuts.ts, uploadGuards.ts,
              api/ (endpoints), types/ (contracts), consts/
    stores/   workspaceStore, welcomeStore, providerBlockStore (Zustand)
    hooks/    hooks more than one feature uses
    locales/  the `common` catalogue; each feature and app/ has its own locales/
  index.css   ordered @import list only
  styles/     the CSS, split by domain; theme/ holds the design tokens
nginx.conf.template, security-headers.conf, Dockerfile
```

Tests live outside the package, in `tests/agentic_ui/` at the repo root. The full, per-file layout is in [frontend-architecture.md](../../docs/development/frontend-architecture.md).

## Running Locally

The app runs only through the Docker stack, at `http://localhost:8050`. The image runs `vite build` inside, so the Vite dev server is never used to run or view the app.

From the repository root, after a change, rebuild just this service and hard-refresh the browser:

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --build --no-deps agentic_ui
```

`--no-deps` is mandatory: without it Compose also rebuilds and recreates the bridge, agents and Redis, which cuts in-flight runs. Starting the whole stack and filling in `.env`: the [repository README](../../README.md).

## Checks

These run on the host (Node 22) and in CI:

```bash
cd magenticx/agentic_ui
npm ci
npm run typecheck      # tsc over src + tests/agentic_ui; vite build does not type-check
npm run lint:ceiling   # ESLint under a warning ceiling that only goes down
npm run test           # vitest over tests/agentic_ui
```

## Releases

Releases go through GitHub CI/CD: the pipeline tests, builds and scans the image, pushes it to GHCR (private), and a Portainer webhook redeploys Dennis. The `agentic_ui` image tag in `magenticx/docker-compose-denis.yaml` is the release: bump it (patch only) in the same change as the code. Images are never built or pushed by hand. See [deployment.md](../../docs/architecture/deployment.md).

## Extension Points

- New backend endpoint: a function in `src/shared/lib/api/<domain>.ts`, its Zod schema in `shared/lib/schemas.ts`, its type in `shared/lib/types/`.
- New AG-UI event: its schema in `features/inference/agui.ts`, its fold in `features/inference/timeline.ts`, its view in `features/chat/components/message_parts/`.
- New text people read: a key in the folder's `locales/*.json` (all seven languages), rendered with `t()`. See [i18n.md](../../docs/development/i18n.md).
- New page: a thin view in `pages/`, a lazy loader in `app/routeLoaders.ts`, the route in `App.tsx`, the logic in its own `features/<feature>/`.
- A long-lived bridge stream needs its own nginx location: the generic `/api/` block times out at 300 s and does not pass `X-Accel-Buffering` on to the proxy in front.
- Persist only lightweight metadata to IndexedDB unless there is a strong reason to widen the browser cache.

## Operational Notes

- The dialogue bridge owns authentication, conversation persistence and attachment persistence.
- Live run and task updates depend on the SSE locations in `nginx.conf.template` staying unbuffered end to end (browser → Cloudflare/NPM → agentic_ui nginx → dialogue_bridge).
- Attachment validation is deliberately stricter in the browser than the raw proxy ceiling once base64 inflation is counted.
- `/version.txt` and `/healthz` are served by nginx itself.
