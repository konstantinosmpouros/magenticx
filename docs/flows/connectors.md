# Connectors

A **connector** is a service whose tools the agents use: Notion, Gmail, Tavily, or the user's own server at a URL. Underneath every one is a remote MCP server with one registry row, one tool-change review and one egress proxy ([mcp-servers.md](mcp-servers.md)), so plan 58 made them one thing for the user too. How it is let in is only a detail of it: **the user's own sign-in, a key, or nothing**. One rule holds for all: a connector's tools are **on for every agent**, and the user takes away what one agent should not have. The Plugins page lists them on one tab, what the user has on top and the catalogue under it. The **dialogue_bridge** keeps the rule and builds each run accordingly; the **agents** service receives a bundle and a tool config as for any run, plus, for a connector we reviewed, which of its tools only read and which must always ask. The word *server* is left for the remote address behind a connector.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>Plugins → Connectors<br/>an agent's Tools<br/>the chat's + menu"] -->|"connect, on/off"| BR["dialogue_bridge<br/>registry, OAuth client,<br/>engine/agents/connectors.py"]
    BR --> PG[("chat_db<br/>user_mcp_servers")]
    BR -->|"mcp_access + tool_config<br/>per leg"| AG["agents<br/>one MCP session per server"]
    AG --> GW["mcp_gateway"] --> V["the service's own<br/>MCP server"]
```

---

## From Connect to an answer — Full Sequence

```mermaid
sequenceDiagram
    participant U as User
    participant UI as agentic_ui
    participant BR as dialogue_bridge
    participant P as Provider
    participant AG as agents

    U->>UI: + on Notion: sees its tools (and picks the access, where there is a choice), then Continue
    UI->>BR: fresh sign-in if needed, POST mcp-servers {catalogue_id}
    UI->>BR: POST mcp-servers/notion/oauth/start
    BR-->>UI: the provider's authorize URL (popup)
    U->>P: signs in, chooses what to allow
    P->>BR: GET /plugins/oauth/callback (code, state)
    BR->>P: token, tools/list
    Note over BR: tokens encrypted, tool list approved
    U->>UI: a message in a chat
    UI->>BR: start a run
    BR->>BR: the connectors that are on
    BR->>AG: mcp_access (Notion) + tool_config.enabled (all its tools)
    AG-->>U: asks first, then answers
```

---

## Phase 1 — What is a connector

Every row of the user's registry is one (`user_mcp_servers`), and every entry of the catalogue can become one. Two things about it come from how it is let in, and neither changes what an agent gets:

| How it is let in | Examples | What is particular to it |
| --- | --- | --- |
| The user's own sign-in | Notion, Linear, Stripe, … (56 entries) | an access choice, Read only / Read & write (`mcp_registry.has_access_levels`: a catalogue entry with `auth_type = 'oauth'`); Disconnect instead of Remove |
| The user's own sign-in, reviewed | Gmail, Google Drive, Google Calendar, GitHub, Outlook, once this installation has its own app there | the above, with a profile we wrote (Phase 3) |
| A key, or nothing | Exa, Tavily, Context7, … | the key is replaced from the ⋯ menu |
| Added by its URL | anything | its own form (Edit); a server nobody reviewed, so its tools ask first and a change to them waits for the user |

A service is in one place, never two: what the user has is under "Your connectors" and leaves Browse. One added by the URL of a connector we list can be swapped for ours from its ⋯ menu (**Use the catalogue version**).

---

## Phase 2 — Two levels, from the top down

| Where | What is decided | For whom |
| --- | --- | --- |
| The connector's page (Plugins); a chat's **+** menu has its on/off | the whole connector on or off, its access (Read only / Read & write), each tool on or off | every agent |
| An agent's page, Tools | any of the tools left on above, taken away | that agent |

A user connects a service, not eleven tools, so what the connector's page leaves on is **on for every agent** as soon as it is connected: `connectors.connector_tool_keys` is that list over every connector that can run (`mcp_registry.runnable`: switched on, checked, no tool change waiting; its approved tools, minus withheld, minus `user_mcp_servers.disabled_tools`), `switch_on` writes it into the run's `tool_config.enabled`, and `user_server_tool_rows` marks the rows `onByDefault`. An agent that gives one up stores a `disabled` choice (`user_agent_tool_prefs`), which the agents service subtracts last. A tool off on the connector's page is a locked "Off in Plugins" row on every agent's.

**Access, for every connector signed in to.** `Read only` / `Read & write` is chosen in the Connect dialog (Read only preselected) and changed on the page; `user_mcp_servers.oauth.access` keeps it, and an account connected before the choice existed reads as Read & write. What stands behind it differs (`connector_profiles.access_needs_sign_in`, `accessBySignIn` in the UI): for Google and Outlook (Phase 3) the provider grants it by scopes, so a change is a new sign-in; for GitHub, also reviewed, it is ours to keep by our own list of its tools; for the other 56 the sign-in gives everything and Read only is ours to keep, so it changes at once (`PATCH …/mcp-servers/{id}` `{"access"}`). For those 56 the read tools are the ones the service itself marks `readOnlyHint`; one it says nothing about counts as a change and is withheld. That word only ever takes tools away: it never lets one run unasked. A service that marks nothing has no tools under Read only, and the page says so.

Approvals follow the chat's mode: every connector's tool asks first by default, and in "Ask before changes" every MCP tool asks, because the only word on what a tool does is its server's own. The exception is a connector whose tools we reviewed.

---

## Phase 3 — A reviewed connector

`mcp_catalogue_entries.connector` (migration `0088`) holds what we reviewed about a service; `engine/agents/connector_profiles.py` reads it. `NULL` means nothing was reviewed. Five entries have one: Gmail, Google Drive, Google Calendar, GitHub (`0100`) and Outlook (`0102`). The page knows it by the entry's `reviewed`.

**Access levels.** Here the level (Phase 2) decides the OAuth scopes asked for, and under Read only every tool that is not a read by our own list is withheld as well, so neither the token nor the tool list allows a change. The level is stored on the user's row (`user_mcp_servers.oauth.access`) only when the sign-in completes: an abandoned "Allow changes" leaves the account as it was. Before the first sign-in the level asked for waits as `oauth.asked_access`, so trying again asks for the same. Changing it is a new sign-in.

**Tool rules.** By the server's own tool names, set by us; the server's hints change nothing.

| Rule | Ask before changes | Autopilot | Gmail's |
| --- | --- | --- | --- |
| `read` | runs | runs | search, read, list |
| `write` (any tool we did not list) | asks | runs | drafts, labels |
| `guarded` | asks | **asks** | send, reply, forward, trash, spam |
| `blocked` | never offered | never offered | `create_filter`: it would forward or hide mail long after the chat ended |

Guarded tools ask even on Autopilot because what they do reaches other people or throws something away, and the text that asks for it may come from an email the agent just read. Creating or changing a calendar event counts: it writes to the guests. The bridge sends the two lists in the bundle (`read_tools`, `guarded_tools`), `utils.mcp_sessions` stamps the rule on the tool and `ApprovalPolicy.decide` applies it. These rules are about agents. A workflow's **Tool step never asks**, for a guarded tool too: its user chose the tool and approved the workflow when it went live. Only the service's own question, below, still stops one: nobody answers it for the user, and the step fails with `service_asks`. An Agent step asks by its own approval mode, and its guarded tools in every mode.

**What the call is about.** A delete, a reply or a move names its email, event or file only by an opaque id. Before the approval card opens, `utils/mcp_items.py` reads the item with the connector's own reading tool (Outlook, Gmail, Google Calendar, Google Drive) and the card shows its subject and people, its title and time, or its name in place of the id. It comes from the service, never from the model's words, and the model never sees it. It is read after the model's reply (`ApprovalModeMiddleware.awrap_model_call`), only for calls that will ask, and travels as an `Item: {json}` line at the end of the request's `description`. If the reading tool is switched off, fails or takes over 4 seconds, the card shows the id as before.

**How a call's values read.** One set of rules writes the fields of every tool, with none known by name (`argRows` in `features/chat/lib/approvalActions.ts`): an object's values open into rows under its name, said once (`group` on `ApprovalField`), and so does each item of a list with more than three facts ("Attendees 1"), a date reads as a date, a switch as Yes or No, a service's own choice without the name it repeats, and an HTML email as its text with the address of each link. HTML that holds something a reader would not see (a comment, a picture) is shown as written. A file sent as base64 is its size, and several files are how many they are and how many lines ("50 files, 6100 lines"); their names and text are not shown there. JSON never is: a list has one item on each line when it does not fit on one, and an object sent as a JSON string opens like any other.

**The service's own question.** Google checks a sensitive call itself: instead of running it, its server answers `input_required` with a question and its choices ("Allow once", "Don't allow", sometimes "Always allow for this recipient"). `utils/mcp_approvals.py` shows it on the chat's question panel (the `ask_user` interrupt) and sends the same call again with the user's choice; a skip or free text is a refusal. The model never answers it, and where nobody can (a workflow, a scheduled run, a background sub-agent: `open_mcp_sessions(can_ask=False)`) the call is not made. For a personal `@gmail.com` account Google asks only for what reaches others or goes to the Trash: reads and drafts run. It comes on top of our own approval, so sending an email asks twice, once by us and once by Google.

**Whose account.** Google's and Microsoft's `id_token` names who signed in; the page and the row show "maria@example.com · Read only". A permission the user unticked on Google's page fails the connection (`permissions_missing`) rather than leaving tools that fail one by one.

**Accounts never mix.** Between users: a started sign-in is a single-use `state` bound to the user, the server and the login session that asked (`complete` refuses any other), every token is encrypted for one user and one server, a run's bundle is built from its owner's rows alone, and a warm session in the agents service belongs to one owner and one exact token. Between one user's own accounts:

| When | What happens |
| --- | --- |
| The access is changed, or a lapsed sign-in renewed, as another account | Refused (`account_mismatch`): nothing is stored, the connected account goes on. Google's page is pointed at the right one (`login_hint`) |
| **Use another account** (`oauth/start?switch_account=true`) | The one way to change it: every token of the old account is replaced, and its refresh token deleted when the new answer has none |
| A refresh of the old account ends after the new sign-in | Its answer is dropped: both take the row's lock before writing, and a refresh compares `connected_at` first |

Different connectors may use different accounts (Gmail as one, Drive as another); each page names its own. A provider that does not say who signed in cannot be compared, so there the first row does not apply.

**GitHub picks repositories, not scopes.** It runs behind our own **GitHub App**, whose permissions are fixed on the app (contents, issues and pull requests read and write; checks, commit statuses and team members read). A token does only what both the app and the user may do, and only in the repositories the user picked on GitHub. An OAuth App would be simpler and worse: GitHub has no read-only scope for private repositories, and `repo` is full control of all of them. What follows from it:

- The sign-in asks for no scopes (`_scopes` sends none for a profile without them), and Read only / Read & write changes at once.
- **Choose repositories** on the page opens GitHub's own page for it (`repositories_url`, from the app's name `app` in `MCP_OAUTH_CLIENTS`), and right after the sign-in a "One more step" dialog leads there (`RepositoriesDialog`): a connector that said "ready" would find nothing private. Until the user picks some, only public repositories are in reach.
- The token answer does not say who signed in, so the bridge asks `GET https://api.github.com/user` once (`account_url`).
- Disconnect deletes the user's grant to our app (`revoke_method: "delete_grant"`, GitHub's own call, not RFC 7009). The app stays installed on the repositories, without anyone's token, until the user removes it on GitHub.
- Guarded: merging, deleting a file, writing a review (it can approve). Never offered: creating and forking repositories, the secret scan, `ui_get`.
- Before `0100` it took a personal access token. Such a connector asks for the sign-in, and the old key is deleted once that completes.

**Outlook runs on a server of ours.** Microsoft's own mail and calendar servers accept only a few apps it chose, so the platform runs one itself: the open-source `@softeria/ms-365-mcp-server`, in the `mcp_servers` container ([mcp-servers.md § Our own MCP servers](mcp-servers.md#our-own-mcp-servers-mcp_servers)). To the user it is a connector like the others. What is particular to it:

- The profile names Microsoft's sign-in (`auth_server`, `login.microsoftonline.com/common`: personal and work accounts), because the server is ours and has none to discover. No `resource` is sent, which Microsoft refuses.
- 25 tools: 9 read, 7 change by the approval mode (drafts, flags, folders, answering an invitation), 9 always ask (sending, replying, forwarding, deleting, and making or changing an event, which emails its guests).
- **Microsoft lets no app end a user's sign-in**, so its profile says so (`McpCatalogueEntryOut.ends_at_provider: false`) and the page and the Disconnect dialog tell the user: our copy is deleted, and the app is removed in their Microsoft account's settings.

**Our own app.** Google, GitHub and Microsoft issue no client by themselves, so the platform needs an app there: `MCP_OAUTH_CLIENTS`, keys `google` (one app for all three), `github` and `microsoft` (Outlook). Without it the entry is `available: false`: its page shows the tools, the tab lists it under "Coming later", and adding it is a 422 `not_available`.

### Setting up the Google app

The app is of type **External**, so that everyone who uses the installation connects their own Google account:

1. In a Google Cloud project, enable the Gmail, Drive and Calendar APIs and their three MCP APIs (`gmailmcp`, `drivemcp`, `calendarmcp`).
2. **Google Auth Platform** → Get started → **External**. Under *Branding* give the home page, `/privacy` and `/terms`: without them it cannot be published. A logo would ask for verification.
3. **Clients** → **Web application**; under *Authorized redirect URIs* add `http://localhost:8050/api/v1/plugins/oauth/callback` and the public one, `https://<host>/api/v1/plugins/oauth/callback`.
4. Tick **Use this client for an AI-powered agent**: without it Google's MCP servers refuse the token. (Signing in to mAgenticX with Google is another purpose and needs a client of its own.)
5. **Audience** → **Publish app**. In *Testing* only named test users can connect, and their sign-in lapses after 7 days.
6. Put the id and secret in `magenticx/.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and recreate `dialogue_bridge`. The secret is shown once.

Published but not verified, the app takes **100 people in all**, over the project's whole life, and each sees "Google hasn't verified this app" and goes on past it. Gmail and Drive reading are restricted scopes: more people, or no warning, need Google's verification with a yearly security assessment. A **Personal** app needs none of this, but only the account that made it can connect, and it cannot be changed to External later.

A sign-in belongs to the app it was made with: after moving to another app, everyone connects again.

### Setting up the GitHub app

1. GitHub → Settings → Developer settings → **GitHub Apps** → **New GitHub App**. Any name; its address `github.com/apps/<name>` is what `GITHUB_APP` takes.
2. **Callback URL**: `http://localhost:8050/api/v1/plugins/oauth/callback` and the public one. Leave **Expire user authorization tokens** on and **Request user authorization during installation** off. **Setup URL**: `https://<host>/plugins/mcp/github`, with *Redirect on update*, so picking repositories comes back to the page.
3. **Webhook**: off. **Permissions**: repository contents, issues, pull requests *Read and write*; checks, commit statuses *Read-only*; organization members *Read-only*.
4. **Any account** may install it. Leave **wildcard matching** off on both callback URLs.
5. **Generate a new client secret**, then `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_APP` in `magenticx/.env`. No private key is needed: the platform never acts as the app itself.

### Setting up the Microsoft app (Outlook)

1. Entra admin center → **App registrations** → **New registration**, a registration of its own (not the sign-in app). Accounts: **any organization and personal Microsoft accounts**.
2. **Authentication** → Web → the two redirect URIs, `http://localhost:8050/api/v1/plugins/oauth/callback` and the public one.
3. **API permissions** → Microsoft Graph → **Delegated**: `Mail.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.Read`, `Calendars.ReadWrite`, `offline_access`, `openid`, `email`, `profile`.
4. **Certificates & secrets** → a client secret; note its end date in [secrets.md](../architecture/secrets.md#expiry-dates--calendar-these).
5. `OUTLOOK_CLIENT_ID`, `OUTLOOK_CLIENT_SECRET` in `magenticx/.env`.

The app's publisher is not verified by Microsoft, so some companies let their people connect it only after their administrator agrees.

---

## Phase 4 — One switch

A connector is on or off, `user_mcp_servers.enabled`, and there is one switch for it wherever it is drawn: on its page in Plugins and in the composer's **+** menu (`useConnectorSwitches`), which send the same `PATCH …/mcp-servers/{id}` `{"enabled": bool}`. Off is off for every agent, chat, background task, workflow and scheduled run: `registry.runnable` leaves it out before its sign-in is read. The menu lists the connectors that are set up (`isConnectorSetUp`: signed in or given their key, checked, no tool change waiting), the ones switched off too, so one can be switched back on from there. A running answer keeps the servers its leg opened; a switch applies from the next leg.

**A switch in the middle of a chat changes the tools under it.** Claude signs its earlier thinking over the tools it had, and the newer models refuse the whole request once those change. `StaleThinkingMiddleware` (agents) then sends the call again asking to leave that thinking out, so the chat goes on; the same covers an added MCP server or an edited agent.

---

## Phase 5 — Recent activity

A connector acts in the user's own accounts, so its page lists what the agents last did there: which tool, how often, whether it failed, in which chat and when, newest first (30 at most, 4 shown before "Show all"). A row opens its chat.

- **Where it comes from.** `ToolMetricsMiddleware` marks a connector tool's `TOOL_USAGE` event with its `server/tool` key (`mcp_key`), so the list never guesses from a tool's name. The backend writes `connector_activity` rows (migration `0101`) when an answer ends, a stopped or failed one too, and when a background task settles (`engine/agents/connector_activity.py`). `GET /v1/plugins/{user_id}/mcp-servers/{server_id}/activity` reads them.
- **What it never holds.** What was sent, searched or read, and to whom: the event has no arguments and no output. That is only in the chat.
- **Private chats** are neither named nor linked. A chat's rows go when it is deleted.
- **Not listed:** a workflow's own steps (its run page shows them), and anything before the release that added the list.
- The names are the service's own, in words ("Send message"), so they are in English in every language.

## Phase 6 — Disconnect or remove

Disconnect (Remove, for one with no account) is the registry's `DELETE`: the tokens are revoked at the provider (best effort), every stored secret, per-agent choice and the row are deleted, behind the fresh sign-in. Google revokes the user's whole grant to our app whichever token is sent, so while another Google connector of the same account is connected only our copy is deleted, and the last one revokes the grant (deleting the mAgenticX account always does). GitHub's metadata names no revocation, so its profile does (`revoke_url`). Microsoft has no such call at all (Phase 3).

---

## Known sharp edges

- **Connecting switches a service on for every agent at once,** one added by its URL too. That is why the default "Ask first" matters: only Autopilot, a user who cleared a gate, or a workflow's Tool step lets a connector act without asking.
- **A sign-in left half-way adds the connector.** Its page then says "Connect needed" and lists what it will do, from the catalogue; trying again asks for the access chosen the first time.
- **The account's name is known only with a profile.** Other providers do not say who signed in, so those connectors show "Connected", not an address.
- **Before the sign-in, the tools shown are not the server's answer.** Google's servers list theirs without a sign-in (read into `0088`); for the rest the page shows what the vendor's documentation names, uncounted, or says the list comes with the sign-in.
- **Read only is one wall on GitHub.** The token may write what the app may write, so what holds is that the changing tools are never offered. The repositories picked are the other limit.
- **An organization's repositories may need its owner.** Whoever cannot install apps there sends a request from GitHub's page, and the repositories appear once it is accepted.
- **Google runs with a real account since 2026-12-24** (Dennis: sign-in, both access levels, reading from all three, sending an email); changing a file or an event has not been tried.
- **Outlook runs with a real account since 2026-12-30** (locally: sign-in with Read & write, reading mail and calendar, a draft); sending, and changing an event, have not been tried.
- **Three providers need a public address to sign in** (PagerDuty, ElevenLabs, Leonardo.Ai): they accept only a client-metadata URL on https, so they connect on Dennis and not on a local stack.
- **Many connectors are many tools in every message.** Each run sends the description of every tool left on, for every agent. The ceilings are 100 tools a connector and 300 a run, while a provider may take fewer in one request. Until the agent picks the relevant ones itself (TODO, "Only the relevant tools in each message"), switch off what is not used.

---

## File map

| Concept | File | What to look for |
| --- | --- | --- |
| The rule | [mcp_registry.py](../../magenticx/dialogue_bridge/engine/agents/mcp_registry.py), [connectors.ts](../../magenticx/agentic_ui/src/shared/lib/connectors.ts) | `runnable`, `has_access_levels`; `isConnectorSetUp`, `signsInWithAccount`, `entrySignsIn` |
| What every agent gets | [connectors.py](../../magenticx/dialogue_bridge/engine/agents/connectors.py) | `connector_tool_keys`, `switch_on` |
| A chat whose tools changed | [stale_thinking.py](../../magenticx/agents/harness/middlewares/stale_thinking.py), [anthropic.py](../../magenticx/agents/harness/models/providers/anthropic.py) | `StaleThinkingMiddleware`, `AnthropicProvider.stale_thinking_settings` |
| Recent activity | [connector_activity.py](../../magenticx/dialogue_bridge/engine/agents/connector_activity.py), [ConnectorActivity.tsx](../../magenticx/agentic_ui/src/features/plugins/components/server_parts/ConnectorActivity.tsx) | `record_activity`, `list_activity` |
| A run's bundle | [mcp_access.py](../../magenticx/dialogue_bridge/engine/agents/mcp_access.py) | `build_bundle` |
| Columns | migrations `0088_google_slack_connectors`, `0089_connector_tool_previews`, `0100_github_sign_in`, `0102_outlook_connector` | `mcp_catalogue_entries.connector`, `tools_preview` |
| Reviewed profiles | [connector_profiles.py](../../magenticx/dialogue_bridge/engine/agents/connector_profiles.py) | `profile_of`, `ConnectorProfile.rule`, `levels_of`, `access_of`, `withheld_tools`, `is_available` |
| The sign-in | [mcp_oauth.py](../../magenticx/dialogue_bridge/engine/agents/mcp_oauth.py) | `start(access=…, switch_account=…)`, `complete`, `_current_connection`, `_scopes_refused`, `_account`, `_shares_grant` |
| What a call is about | [mcp_items.py](../../magenticx/agents/utils/mcp_items.py), [hitl.ts](../../magenticx/agentic_ui/src/features/inference/hitl.ts) | `item_reader`, `ApprovalPolicy.describe`, `hitlItem` |
| Google's own question | [mcp_approvals.py](../../magenticx/agents/utils/mcp_approvals.py) | `ApprovingSession`, `asks_for_approval`, `declare_protocol` |
| The rule in a run | [approval_policy.py](../../magenticx/agents/harness/tools/approval_policy.py), [mcp_sessions.py](../../magenticx/agents/utils/mcp_sessions.py) | reasons `reviewed_read`, `guarded`; `META_RULE`, `is_guarded` |
| Plugins tab | [ConnectorsList.tsx](../../magenticx/agentic_ui/src/features/plugins/components/ConnectorsList.tsx), [ConnectorPage.tsx](../../magenticx/agentic_ui/src/features/plugins/components/ConnectorPage.tsx), `mcp_parts/ConnectDialog.tsx`, `server_parts/{ConnectorHero,ConnectorTools,ConnectorAside,AccessChoice}.tsx`, `plugins_parts/YourConnectorRow.tsx` | `lib/browse.ts` `yourConnectors`, `browseEntries`, `connectorSections`; `lib/groups.ts` |
| Chat menu | [useConnectorSwitches.ts](../../magenticx/agentic_ui/src/features/chat/hooks/useConnectorSwitches.ts), [composerMenu.ts](../../magenticx/agentic_ui/src/features/chat/lib/composerMenu.ts) | `connectorRows` |
| Tests | `tests/dialogue_bridge/agents/test_connectors.py`, `test_connector_profiles.py`, `test_outlook_connector.py`, `tests/agents/test_connector_rules.py`, `test_mcp_approvals.py`, `test_mcp_items.py`, `tests/agentic_ui/connectors.test.tsx` | |
