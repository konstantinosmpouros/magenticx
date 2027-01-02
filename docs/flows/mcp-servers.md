# MCP Servers — Per-User Registry, OAuth and Per-Run Sessions

This is the machinery under the **connectors** ([connectors.md](connectors.md): what the user sees, what is on for whom). Each user keeps their own list of remote MCP servers, called connectors in the app, on the Plugins page (`/plugins`: theirs on top, the catalogue under them, one page each, plan 58), the way ChatGPT, Claude and Copilot do: a pick from a reviewed **catalogue** of vendor servers (GitHub, Notion, Linear …) or a **custom server** added by its URL, stored with the same fields as the Claude API's MCP connector (`name`, `url`, `authorization_token`). The same list can be read and edited as the universal `mcp.json` every MCP client uses. `dialogue_bridge` is the source of truth for everything per user: which servers exist (`user_mcp_servers`), their health and approved tool list, and their credentials (envelope-encrypted in `user_secrets`, [secrets.md § The per-user secrets store](../architecture/secrets.md#the-per-user-secrets-store-plan-46)). `agents` never reads the registry: for every stream or resume leg the bridge builds that run's **MCP access bundle** (which servers, their URLs and headers) and sends it in the request body, and `agents` opens one MCP session per server for that run only. Every connection to an MCP server or one of its OAuth endpoints — the agents' sessions, the bridge's connection test and OAuth calls — leaves through `mcp_gateway`, an egress proxy that refuses every non-public address. We run no MCP server process ourselves: a remote server is a URL. There are **no built-in servers** and the platform holds no MCP key: a user who wants Tavily picks it from the catalogue and gives their own key, and any other server is added by its remote URL as a custom server.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>Plugins: connectors, their pages,<br/>mcp.json, an agent's Tools tab"] -->|"session + CSRF<br/>fresh sign-in for secrets"| BR["dialogue_bridge<br/>registry, catalogue, mcp.json,<br/>OAuth client, secrets store, sweep"]
    BR --> PG[("chat_db<br/>user_mcp_servers, mcp_catalogue_entries,<br/>user_secrets, user_secret_usage")]
    BR -->|"GenerateDataEncryptionKey / Decrypt<br/>only from DenisEgress"| KMS["OCI KMS HSM<br/>DenisUserSecretsKey"]
    BR -->|"per leg: mcp_access in the<br/>/stream or /resume body (mTLS)"| AG["agents<br/>one MCP session per server"]
    AG -->|"background runs:<br/>POST /v1/internal/credentials"| BR
    AG -->|"CONNECT (mcp_net)"| GW["mcp_gateway :4750<br/>Smokescreen egress proxy"]
    BR -->|"test, OAuth discovery,<br/>token, refresh, revoke"| GW
    GW -->|"public internet, TLS end to end<br/>(mcp_egress_net)"| RS["remote MCP servers<br/>GitHub, Notion, Linear,<br/>a user's own URL"]
```

---

## Adding a Server — Full Sequence

A custom server with a token, from the dialog to the first run that uses it.

```mermaid
sequenceDiagram
    participant UI as agentic_ui
    participant BR as dialogue_bridge
    participant GW as mcp_gateway
    participant MS as MCP server
    participant DB as chat_db
    participant AG as agents

    UI->>BR: POST /v1/plugins/{user}/mcp-servers {name, url, authorization_token}
    BR-->>UI: 403 step_up_required (no fresh sign-in window)
    Note over UI,BR: popup: fresh sign-in, then the same POST again
    UI->>BR: POST … (inside the window)
    BR->>BR: URL rules + DNS (mcp_url_guard)
    BR->>GW: CONNECT host:443
    GW->>MS: initialize POST, then MCP session: initialize + tools/list
    MS-->>BR: tools (through the tunnel)
    BR->>BR: hygiene, snapshot, tools_hash
    BR->>DB: user_mcp_servers row (enabled, health ok) + sealed token
    BR-->>UI: 201 the server (tools off on every agent, Ask first on)
    Note over UI,AG: later: its tools are on for every agent, and the user chats
    BR->>DB: registry rows + open the token (KMS Decrypt)
    BR->>AG: POST /agents/{slug}/stream {…, mcp_access: {servers: [r-my-tools {url, headers, tools_hash}]}}
    AG->>GW: one session per server, in parallel
    GW->>MS: initialize + tools/list
    AG->>AG: hygiene, compare tools_hash, name as my_tools__<tool>
    AG-->>BR: AG-UI events (tool calls ask first)
```

---

## Phase 1 — The Catalogue and the Registry

The catalogue is data, not code: `mcp_catalogue_entries` is a bridge table seeded and changed only by migrations, so adding a reviewed vendor is a release of that migration and nothing else. A user's server is a row of `user_mcp_servers`, keyed `(user_id, server_id)`; every read is scoped by the user, so another user's server id is simply not found (404), never a 403 that confirms it exists.

| Catalogue entry | Kind | URL | Signs in with |
| --- | --- | --- | --- |
| `github` (0059) | `vendor_remote` | `https://api.githubcopilot.com/mcp/` | the user's sign-in through our own GitHub App (0100; a PAT before it; `registration: ["preregistered"]`) |
| `notion`, `linear`, `atlassian`, `sentry`, `stripe` (0059; **connectors**, like every OAuth entry: [connectors.md](connectors.md)) | `vendor_remote` | `https://mcp.notion.com/mcp`, `https://mcp.linear.app/mcp`, `https://mcp.atlassian.com/v2/mcp`, `https://mcp.sentry.dev/mcp`, `https://mcp.stripe.com` | OAuth (`registration: ["preregistered", "cimd", "dcr"]`, scopes from the server's metadata) |
| `tavily` (0062) | `vendor_remote` | `https://mcp.tavily.com/mcp/` | a token (the user's Tavily API key, as `Authorization: Bearer`); a **web search** server |
| `exa` (0062) | `vendor_remote` | `https://mcp.exa.ai/mcp` | an **optional** key in Exa's `x-api-key` header: without one it runs at Exa's free limit; a **web search** server |
| `huggingface`, `context7` (0062) | `vendor_remote` | `https://huggingface.co/mcp`, `https://mcp.context7.com/mcp` | an **optional** key as `Authorization: Bearer` (free limits without one) |
| `deepwiki`, `microsoft-learn`, `cloudflare-docs` (0062) | `vendor_remote` | `https://mcp.deepwiki.com/mcp`, `https://learn.microsoft.com/api/mcp`, `https://docs.mcp.cloudflare.com/mcp` | nothing (free; no keyed plan) |

**More entries and categories (migration 0076).** 59 more vendor servers, each probed on 2026-12-13 through the egress proxy with the connection test and, for OAuth, the bridge's own discovery (matching `issuer`, `S256`, and DCR or CIMD offered). `category` is now what a server is for; the 13 earlier entries were re-categorised (`work` is retired):

| Category (UI label) | Entries (★ = added by 0076) | Signs in with |
| --- | --- | --- |
| `docs` (Docs) | `context7`, `deepwiki`, `microsoft-learn`, `cloudflare-docs`; ★ `aws-knowledge`, `astro-docs`, `gitmcp` | nothing (Context7: optional key) |
| `search` (Web search) | `tavily`, `exa`; ★ `perplexity` (OAuth), `firecrawl` (optional Bearer key), `parallel` (OAuth), `apify` (OAuth), `wolfram` (nothing) | as noted; Perplexity, Firecrawl and Parallel are **web search** servers |
| `dev` (Developer) | `github`, `huggingface`; ★ `gitlab`, `cloudflare` (Workers bindings), `supabase`, `neon`, `prisma`, `postman`, `buildkite`, `jam`, `socket`; ★ `render` (required Bearer key) | OAuth unless noted |
| `data` (Analytics) | ★ `posthog`, `mixpanel`, `amplitude` | OAuth |
| `observability` | `sentry`; ★ `datadog` (US1, core tools), `pagerduty`, `newrelic`, `honeycomb`, `grafana` | OAuth |
| `productivity` | `notion`, `linear`, `atlassian`; ★ `monday`, `airtable`, `todoist`, `miro`, `attio`, `granola`, `fathom`, `otter` | OAuth |
| `comms` (Comms) | ★ `resend`, `calcom`, `calendly`, `intercom` | OAuth |
| `content` | ★ `gamma`, `webflow` | OAuth |
| `image` | ★ `adobe` (Adobe for Creativity), `recraft`, `ideogram`, `leonardo`, `krea`, `fal`, `replicate` | OAuth |
| `video` | ★ `higgsfield`, `runway`, `heygen`, `descript` | OAuth |
| `audio` / `3d` | ★ `elevenlabs` / ★ `meshy` | OAuth |
| `finance` | `stripe`; ★ `paypal`, `square` | OAuth |
| `automation` | ★ `zapier`, `make` | OAuth |
| `maps` (Maps & travel) | ★ `google-maps` (required key in `X-Goog-Api-Key`), `kiwi` (nothing) | as noted |

PagerDuty, ElevenLabs and Leonardo.Ai offer CIMD only (no DCR): their sign-in works where the client-metadata URL is public `https` (Dennis), not on a plain-`http` local stack. An OAuth entry's `tools_hint` is empty (its tools/list needs the sign-in) except Perplexity's documented tools; the keyless entries' hints are their real tools. Left out after the probe: Zoom (no DCR or CIMD), Stack Overflow (no usable discovery), Ramp and Morningstar (their OAuth endpoints fail the URL rules), Black Forest Labs (no MCP server at the documented URL), WordPress.com (its OAuth metadata names a URL with a query string). Servers that need an allowlisted client or our own OAuth app (Vercel, Figma, Canva, Box, ClickUp, Dropbox, Asana, HubSpot) and per-account URLs (Snowflake, Databricks) were not added.

**A catalogue server's key** (0062). A `token` entry describes its key with `key_header` (where it goes: `NULL` = `Authorization: Bearer`, else the vendor's header such as Exa's `x-api-key`), `key_optional` (the server also runs keyless, at the vendor's free limits) and `key_url` (the vendor's "get a key" page). The API returns this as `key: {header, optional, url}` on the entry and on every catalogue server, `null` when the entry takes no key. The UI always sends the key as `authorization_token`; the bridge saves it in the slot the entry names, so the row reads like a custom one: `auth_type='token'`, or `'header'` with `auth_header` = the entry's header. An optional-key server is added keyless (`auth_type='none'`, no fresh sign-in); adding a key later (Plugins row ⋯ → **Add key**, behind the fresh sign-in) lifts the free limits, and clearing it goes back to keyless. A required key (Tavily, GitHub) stays expected when cleared: the server leaves runs until a key is saved again. A catalogue server takes no custom header of the user's own (422), and one whose entry takes no key refuses a token (422).

Every 0062 entry was checked with the connection test through the egress proxy before it was added. Servers that take their key in the URL (Firecrawl's old key-in-path form; its `Authorization` header form is a 0076 entry) cannot be entries: the URL rules refuse a query string, and a key in the path would be stored in the clear. Gmail, Google Drive, Google Calendar came with 0088: they offer no dynamic registration, so each needs an OAuth app the owner registers first (`MCP_OAUTH_CLIENTS`; [connectors.md](connectors.md)). Logos are the vendors' site icons (migration 0063, below). Schema: [database-schema.md § mcp_catalogue_entries](../architecture/database-schema.md#mcp_catalogue_entries), [§ user_mcp_servers](../architecture/database-schema.md#user_mcp_servers).

| Key fact | Value / detail |
| --- | --- |
| Server ids | A catalogue server keeps its catalogue id (`github`, `notion`), so its `user_agent_tool_prefs` keys are stable. A custom server is `r-<slug>` (ASCII, lower case, dashes, ≤ 40 characters), **fixed at creation**: a rename changes only the display name. `test`, `config` and `oauth` can never be ids (route words) |
| Tool keys | `server_id/tool_name`, as everywhere (`github/search_code`, `r-my-tools/search`) |
| `kind` | `catalogue` (a vendor pick) or `remote` (a custom URL). Catalogue entries are `vendor_remote` only: there is no built-in kind |
| `auth_type` | `none`, `token`, `header` or `oauth`, derived from what the user gave — there is no picker |
| `health` | `unknown` (never tested), `ok`, `auth_required` (sign-in failed / Reconnect needed), `unreachable`, `blocked` (address not allowed), `changed` (tool list changed since approval) |
| Web search (`web_search`, 0060) | Marks a server that searches the web: **only web search servers' tool results get source citations** (`[src:ID]`) in answers. A catalogue server's flag is its entry's, set by migrations (`tavily` and `exa`, 0062) and read-only in the UI ("Searches the web" on its page). A custom server's is the user's choice ("Searches the web" in its form; off by default). The API returns `web_search` on every server and catalogue entry |
| Secrets | In `user_secrets`, purpose `mcp_server:<server_id>:<name>`: `var:<VARIABLE>` (the token or header value, named by its `${VARIABLE}`), `oauth_access_token`, `oauth_refresh_token`, `oauth_client_id`, `oauth_client_secret` (DCR) |
| Variables | `<SLUG>_TOKEN` for the authorization token, `<SLUG>_<HEADER>` for a custom header, upper snake case (`MY_TOOLS_TOKEN`, `MY_TOOLS_X_API_KEY`). One bearer token and at most one custom header per server |
| Caps | 20 servers per user (`MCP_MAX_SERVERS_PER_USER`, 422 `too_many_servers`); names unique per user (409 `name_taken`) |
| One server, one row | A server whose **address** is already one of the user's is refused (409 `mcp_server_duplicate`, [below](#one-server-one-row--duplicates-and-replace)) |
| Tool previews (`tools_preview`, 0078) | Plan 51: an entry's tools as the server itself lists them, `[{name, description, read_only, destructive}]`, so the server's Plugins page can show them before it is added. Seeded by migration from each server's own keyless `tools/list` (2026-12-13): `aws-knowledge`, `astro-docs`, `gitmcp`, `wolfram`, `kiwi`, `exa`, `huggingface`, `context7`, `deepwiki`, `microsoft-learn`, `cloudflare-docs`, `google-maps`, `firecrawl` (Firecrawl's and Hugging Face's are their keyless lists). The OAuth entries list theirs only after a sign-in: 46 of them show the main tools their vendor's documentation names (0089), and the four of 0088 their own lists. A tool is never invented, and never taken from a user's server. Served as `tools_preview` on each catalogue entry (`[]` when unknown); once added, the server's own approved list replaces it |
| Tools switched off (`disabled_tools`, 0077) | Plan 51: the server's own tool names the user switched off on its Plugins page, **off for every agent**. `PATCH {disabled_tools: [...]}` sets the whole list (`[]` = all on): at most 100 names of ≤ 128 characters, folded when repeated, and every one must be in the **approved** list (a name the server does not serve, or serves only in an unreviewed change, is a 422 that names nothing back). No fresh sign-in. Carried in every run's bundle ([Phase 5](#phase-5--the-per-run-bundle)); the agent's Tools tab shows such a tool unavailable, "Off in Plugins." |
| Response time (`last_latency_ms`, 0077) | The last **successful** test's or re-list's wall time (connect + handshake + `tools/list`), ms; a failed test keeps the previous value |
| The list | `GET …/mcp-servers` → `{servers, catalogue (each with added), secrets_window}`. An entry is also `added` when a custom server lives at its URL: then `added_by_url: true` and `added_server_id` names that `r-…` server ("Added by URL" on the card). Every server's tools come from its stored snapshot; the agents service is not asked |

---

## Phase 2 — Adding a Server: by URL, and Test Connection

A custom server is stored with exactly the Claude API connector's fields, so a server described for the Claude API pastes in unchanged (the `mcp.json` view takes it whole). Adding one in the UI (**Add → Connector by URL**) needs only its URL: leaving the URL field runs a test with no credential, whose `auth_hint` picks how it signs in — **Sign in**, **API key** or **None**, marked "Detected"; the user can change it — and says *why* a server does not work, with a reason they can act on.

| Field | Claude API | Our form |
| --- | --- | --- |
| **Name** | `name` | 1–80 characters, unique per user; becomes `r-<slug>` and the tool prefix. Optional in the form: left empty, the URL's host stands in (`mcp.` / `www.` dropped) |
| **URL** | `url` | Required; the URL rules below. The transport is detected (streamable HTTP, else the old HTTP+SSE) |
| **API key** | `authorization_token` | Shown when the server signs in with an API key (required then), write-only; sent as `Authorization: Bearer <token>` on every call. Saving it needs the fresh sign-in. With **None** chosen no key is sent |
| **Custom header** (Advanced, API key only) | — | One header name (`^[A-Za-z0-9-]{1,64}$`) + a write-only value, for servers that want their key in another header (`X-Api-Key`) |
| **Searches the web** (Advanced) | — | A switch (off by default): "Its results get source citations in answers." Sent as `web_search: true` only when on; a strict bool on the bridge (`"true"` or `1` is a 422) |

A catalogue pick sends `{catalogue_id}` only — `web_search` with it is a 422, since the entry's flag is the catalogue's (plan 39's `PUT …/mcp-servers/{id}` shortcut does the same for an entry that needs no key, and now returns the full list). A new server arrives **enabled, untrusted, with every tool on for every agent and Ask first on**. A catalogue server that runs with nothing (no key, or an optional key not given) is **tested at once** on add, like a custom server, so it joins runs without the user pressing Test; one that still needs a key or a sign-in is tested when that arrives (the key's `PATCH`, the OAuth callback). In the UI the entries that take a key or nothing are **Plugins → MCP servers** (plan 51) and those with a sign-in are **Plugins → Connectors**, drawn the same way ([connectors.md](connectors.md)): one search over the open kind: six groups fold the fifteen `category` values (Knowledge: docs, search · Dev: dev, observability · Data · Work: productivity, comms, content · Creative: image, video, audio, 3d · Business: finance, automation, maps), each a section of compact rows, and one Filter menu holds Show (all, installed, not installed) and Needs (free, a key, a sign-in), shown as removable tokens; all of it is kept in the URL, and Show is remembered in the browser until it is taken off. A row holds the vendor's logo, name and a line of description, and ends in **+** (Connect for a sign-in) or, once added, "✓ Installed" ("Needs you" when it waits for a sign-in, a key or a review). A server added by its URL is in no catalogue, so the list shows it first, under "Added by you". Add follows: added at once, the key dialog (a required key cannot be skipped, an optional one can — from the server's page, **Use a key**), or the vendor's sign-in. The row itself opens the server's page (`/plugins/mcp/<id>`): what it does, its tools (the entry's `tools_preview` before it is added), how it connects, and Add.

**Logos (migration 0063).** A server's logo is the icon of its vendor's site, served by the bridge's own icon proxy (`engine/conversations/favicons.py`, the source chips' proxy: fetched from fixed icon services by hostname only, raster only, cached in Redis), so the browser only ever asks our origin. Both views carry `logo_host`: a catalogue entry's `site`; a user's server takes its entry's `site`, else the registrable domain of its own URL (`mcp_registry.brand_host`: `https://mcp.figma.com/mcp` → `figma.com`). The tile shows the name's initial when there is no host, no icon, or no signed-in user; the approval card in the chat uses the same `logo_host`.

**The URL rules** (`engine/agents/mcp_url_guard.py`, at save, at Apply of the JSON and at every test, and on every URL OAuth discovery returns), each refusal a fixed sentence that never echoes the URL, logged `mcp_ssrf_refused` with the host hashed:

| Rule | Refused with |
| --- | --- |
| `https` only, port 443, no userinfo, no query string or fragment, ≤ 2,048 characters | `invalid_url` (port: `address_not_allowed`) |
| A fully-qualified public name: no IP literal in any spelling (dotted, decimal, octal, hex, IPv6, IPv4-mapped), no bare service name (`chat_postgres`, `redis`), no special-use suffix (`.internal`, `.local`, `.localhost`, `.home.arpa`, …), an alphabetic TLD | `address_not_allowed` |
| IDNA (UTS 46) normalised; a label mixing scripts (a Cyrillic `а` in `pаypal`) is a homograph | `invalid_url` |
| Every A/AAAA record a global unicast address (no private, loopback, link-local incl. `169.254.169.254`, CGNAT `100.64.0.0/10`, ULA, multicast, reserved); a host that does not resolve | `address_not_allowed` |

This is the fast, explainable first layer; `mcp_gateway` is the enforcing one ([Phase 6](#phase-6--the-egress-proxy-mcp_gateway)).

**Test connection** (`engine/agents/mcp_probe.py`, whole test ≤ `MCP_PROBE_TIMEOUT_SECONDS` = 10 s, through the proxy):

```mermaid
flowchart TD
    A[URL rules + DNS] -->|refused| X1[address_not_allowed / invalid_url]
    A --> B["plain initialize POST<br/>(streamable HTTP)"]
    B -->|"401 + WWW-Authenticate resource_metadata=…<br/>and no credentials given"| X2[oauth_required]
    B -->|"401 / 403 otherwise"| X3[sign_in_failed]
    B -->|"400 404 405 406 415, or not JSON-RPC"| C["GET: an event stream?<br/>(old HTTP+SSE)"]
    C -->|no| X4[not_mcp]
    B -->|"other non-2xx"| X5[unreachable]
    B -->|2xx JSON-RPC| D["SDK session: initialize + tools/list<br/>(paginated, bounded)"]
    C -->|yes| D
    D --> E{hygiene}
    E -->|"> MCP_MAX_TOOLS_PER_SERVER (100)"| X6[too_many_tools]
    E -->|every name disallowed| X7[bad_tool_names]
    E -->|ok| F[snapshot + tools_hash]
```

`timeout` covers the 10 s cap. Only an RFC 9728 challenge (`401` with `resource_metadata`) is `oauth_required`; a bare `401` is `sign_in_failed`. Every test answer (`McpTestResult`) carries `latency_ms`, the probe's wall time. **A URL-only add** (plan 51): a test of an unsaved server sent with **no** credential also answers `auth_hint` — `none` (it listed its tools: add it as it is), `oauth` (`oauth_required`: add it, then Connect), `key` (`sign_in_failed`, a refusal without OAuth metadata: ask for a key); any other failure, or a test sent with a credential, answers `null`. When the server signs in with OAuth (detected, or chosen), the dialog's button reads **Add and sign in**: the server is saved as an OAuth server ("Connect needed") and its sign-in opens in the same click. With MCP off on the bridge (`MCP_GATEWAY_URL` empty) a server is saved untested (health `unknown`, so it never runs).

**The snapshot** (`engine/agents/mcp_snapshot.py`): only what passed the hygiene rules is stored and shown — names `^[A-Za-z0-9_-]{1,64}$` (else the tool is dropped), descriptions stripped of control, zero-width and bidi characters and markup and cut to 1,024 characters, input schemas ≤ 32 KB and ≤ 8 deep (else the tool is dropped). Each tool keeps `read_only` / `destructive` from the server's hints (MCP's defaults when absent). `tools_hash` is a SHA-256 over the list **as served** (name, description, inputSchema; order-independent) — the same function, verbatim, as in `agents`.

**Editing** (`PATCH`): name, URL and `web_search` (custom servers only; a catalogue server's `web_search` is a 422 `invalid_request`), token, custom header, `enabled`, `trusted` (stored, unused for approvals; the UI no longer sends it), `accept_tool_change`, `disabled_tools` (plan 51, see [Phase 1](#phase-1--the-catalogue-and-the-registry)). Only a key change needs the fresh sign-in. A new URL or new credentials are tested again server-side (a new URL takes the new list as approved). A URL change on an **OAuth** server revokes its tokens at the provider and forgets them (they are audience-bound to the old URL), so the server needs Connect again.

### One server, one row — duplicates and replace

Before the 2026-12 check a user could add Tavily by its URL (`r-tavily`) and again from the catalogue (`tavily`), and every agent got each Tavily tool twice. Now every add, and a custom server's URL change, compares the server's **address** with the user's other servers (`engine/agents/mcp_duplicates.py`): scheme + lower-case host + path without trailing slashes; query, fragment and port are dropped (`https://MCP.tavily.com/mcp/` = `https://mcp.tavily.com/mcp`; `/mcp` and `/sse` on one host are two servers). A catalogue server's address is its entry's URL. Only the user's own rows are compared. A match is refused before any test, key write or fresh sign-in:

```json
{"detail": {"code": "mcp_server_duplicate", "message": "You already have Tavily (added by URL): it is the same server.",
            "existingServerId": "r-tavily", "existingKind": "remote", "name": "Tavily", "catalogueId": "tavily"}}
```

`catalogueId` is there when the address is a catalogue entry's; the message never echoes a URL. Adding the same catalogue entry twice stays idempotent (the row is returned).

**Replace.** `POST …/mcp-servers {catalogue_id, replace_server_id}` (same CSRF, rate limit and owner checks as the add; `replace_server_id` without `catalogue_id` is a 422) adds the entry in place of the user's custom server at the same address, in one transaction: an `r-…` id that is not the user's is a 404, one at another address (or a catalogue server) a 422 `replace_mismatch`, and the fresh sign-in is needed when the custom server holds a secret.

| Moves to the catalogue server | How |
| --- | --- |
| The key | Opened (reason `move`) and **sealed again** under `mcp_server:<catalogue_id>:var:<VAR>` — a value's AAD binds its row id and purpose, so it is never copied. Only when it reaches the server the same way: a Bearer token for an entry that takes `Authorization: Bearer`, or a custom header of the very name the entry wants. An OAuth sign-in or another header is not carried: the answer says `key_required` and the user adds the key again (⋯ → Add key) |
| Tool list | The approved snapshot, `tools_hash` and health, when the key came along or none is needed: same server, same credentials, so nothing is called |
| On/off (and the stored `trusted` flag, unused for approvals) | Copied |
| Per-agent tool choices | `r-x/<tool>` → `<catalogue_id>/<tool>` (same server, same tool names) |

Then the custom server is removed like `DELETE` (its secrets purged, its OAuth tokens revoked). The answer is the new server with `replaced: {server_id, key_carried, key_required, prefs_moved}`. In the UI, a refused add turns the dialog into **Already added** ("You already have Tavily (added by URL)") with **Replace with the catalogue version** when the existing server was added by URL at an entry's address; a catalogue card marked **Added by URL** opens a page whose **Use the catalogue version** opens the same step. Existing duplicates are not touched: the user removes one or replaces. The mcp.json Apply keeps its own URL matching ([Phase 3](#phase-3--the-mcpjson-view)).

**Removing** (`DELETE`, 204, idempotent): OAuth tokens revoked at the provider (best effort), every `mcp_server:<id>:` secret deleted, the server's `<id>/…` per-agent tool choices deleted, then the row. Needs the fresh sign-in when the server holds a secret.

---

## Phase 3 — The mcp.json View

The MCP tab's **mcp.json** button opens a dialog with the user's servers as one file in the format every MCP client uses (Claude Code, Cursor, Claude Desktop, VS Code, Windsurf, Cline). It is a **view of the registry**, not a stored file: `GET …/config` renders it, `POST …/config/preview` reviews an edited copy and stores nothing, `PUT …/config` applies it in one transaction through the same rules as the form.

```json
{
  "mcpServers": {
    "notion": { "type": "http", "url": "https://mcp.notion.com/mcp" },
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    },
    "My Tools": {
      "type": "http",
      "url": "https://tools.example.com/mcp",
      "headers": { "X-Api-Key": "${MY_TOOLS_X_API_KEY}" }
    }
  }
}
```

**Render.** Keys are the catalogue id (vendor servers) or the display name (custom servers); `type` is `sse` for a server on the old transport, else `http`; every key is a `${VARIABLE}`, never a value. Every server the user added is in the file, but nothing no other client has a field for (on/off, Trusted, web search, per-agent tool choices): a custom server added from the file arrives with web search off, and Apply never changes an existing server's flag. Beside the file, a **Variables** list: each variable `saved` / `missing`, with its hint and last use only inside the fresh-sign-in window.

**Preview and Apply.**

| In the edited or pasted JSON | What happens |
| --- | --- |
| `${GITHUB_TOKEN}` already saved | Kept |
| `${X}` not saved yet | Listed in `needs_variables`; the review asks for its value in a write-only field. Left empty, the server is added as "Key needed" |
| A variable named differently from the server's own | Satisfied by the server's saved key and written back under the server's name |
| A literal key in `headers` (`"Bearer ghp_…"` from a vendor's docs) | Moved into the store under the server's variable; the file shows the variable from then on. Never echoed in the review, an error or a log |
| A server with only a `url` | Added like the form (tools off, Ask first on) and tested at Apply; if it answers `oauth_required` it is added as "Connect needed" |
| A URL that is a vendor entry's | Becomes that catalogue server |
| A new key with the URL of one existing custom server | That server, renamed (its id stays) |
| A server missing from the file | Removed with its keys and per-agent choices (its OAuth sign-in revoked) |
| `"servers"` (VS Code), `"serverUrl"` (Windsurf), `type` missing / `"streamable-http"` / `"streamableHttp"`, `${env:X}` (Cursor), `${input:x}` (VS Code), VS Code's top-level `"inputs"` | Accepted and written back in the universal form (`mcpServers`, `type: "http"`, `${X}`; `inputs` ignored) |
| `"type": "sse"` | Accepted |
| A local server (`command` / `args` / `env`, `type: "stdio"`) | Refused with its line: "Local servers can't run in the cloud: use the server's remote URL." |
| A URL that breaks the rules, an unknown field, more than 20 servers, a bad or duplicate name, a header scheme other than `Bearer`, more than one custom header | Refused with its line (`utils/json_lines.py` maps every key to its line number); **any error applies nothing** (422 `invalid_config` with every error) |

The preview returns `{changes: [{server, action: add|change|remove, notes}], errors, needs_variables, needs_step_up}`. Apply needs the fresh sign-in when it writes or removes a secret; new servers and moved URLs are tested first (in parallel, outside the transaction), then everything is written in one transaction (`mcp_config_applied` with counts).

---

## Phase 4 — OAuth

For an OAuth server the bridge is the OAuth client, so the user signs in to the vendor from our app and the tokens land in the secrets store (`engine/agents/mcp_oauth.py`, MCP authorization spec 2026-07-28). Starting a connection needs the fresh-sign-in window and is capped at 10 per minute per user.

```mermaid
sequenceDiagram
    participant UI as agentic_ui
    participant P as popup
    participant BR as dialogue_bridge
    participant R as Redis
    participant AS as authorization server
    participant MS as MCP server

    UI->>BR: POST …/mcp-servers/{id}/oauth/start?popup=1
    BR->>MS: discovery via mcp_gateway: RFC 9728 protected-resource metadata
    BR->>AS: RFC 8414 (then OpenID) metadata: issuer must match, PKCE S256 required
    BR->>BR: register: pre-registered → CIMD → DCR, else 422 oauth_unsupported
    BR->>R: mcp:oauth:state:<state> {user, server, sha256(sid), popup, verifier, issuer, …} TTL 600
    BR-->>UI: {authorize_url}
    UI->>P: open authorize_url
    P->>AS: user signs in, consents
    AS-->>P: 302 /api/v1/plugins/oauth/callback?code&state&iss
    P->>BR: GET /plugins/oauth/callback (session cookie)
    BR->>R: GETDEL the state (single use)
    BR->>BR: same user and session? iss matches?
    BR->>AS: token request (code, verifier, resource) via mcp_gateway
    BR->>BR: seal access + refresh tokens (issuer, expires_at)
    BR->>MS: test: list tools into the snapshot
    BR-->>P: 303 /mcp-oauth-done.html?server_id&ok=1&popup=1
    P-->>UI: postMessage + BroadcastChannel("magenticx:popup")
```

| Key fact | Value / detail |
| --- | --- |
| Discovery | The URL the server's `401` challenge names (`resource_metadata`, on the server's own host), else `/.well-known/oauth-protected-resource` with and without the path; a server without one (the 2025-03 spec) is its own authorization server. Then RFC 8414, then OpenID Discovery; `issuer` must equal the one asked for and `S256` must be offered. Every discovered URL passes the URL rules and goes through `mcp_gateway`; documents ≤ 64 KB; no redirects followed |
| Registration order | The catalogue entry's `oauth.registration` (default `cimd`, `dcr`): **pre-registered** client from `MCP_OAUTH_CLIENTS` (per catalogue id, or the key its connector profile names: one Google app serves three entries; its secret is the platform's) → **CIMD** (our client id is the URL of our Client ID Metadata Document; only when the server advertises `client_id_metadata_document_supported` **and** our redirect URI is https, so never locally) → **DCR** (the issued client id and secret stored as `oauth_client_id` / `oauth_client_secret`) → 422 `oauth_unsupported`. (The spec's last resort, a client id the user pastes, has no field yet) |
| The flow | PKCE `S256`; the RFC 8707 `resource` on the authorize, token and refresh requests; scopes from the catalogue entry, else the server's metadata. `state` is single use, 10 minutes (`MCP_OAUTH_STATE_TTL_SECONDS`), bound to the user, the server and the session (a hash of its id), carrying the popup flag |
| Callback checks | Unknown, used or expired state, or another user or session → `state_mismatch`; provider `error` → `access_denied` / `authorization_failed`; `iss` (RFC 9207) **required** when the server advertises it and **compared** whenever present → `issuer_mismatch`; a failed or non-bearer token answer → `token_exchange_failed`. No CSRF token on this route: the state is the check. A Redis error reading the state refuses (`mcp_oauth_state_unavailable`) |
| Redirect URI | Derived from `ENTRA_REDIRECT_URI` (same origin and API prefix: `…/api/v1/plugins/oauth/callback`); override `MCP_OAUTH_REDIRECT_URI`. Nothing new on NPM or Cloudflare: both public routes live under `agents.magenticx.com/api/` |
| Our CIMD document | `GET /api/v1/plugins/oauth/client-metadata.json`: `client_id` (its own URL), `client_name` (`MCP_OAUTH_CLIENT_NAME`), `client_uri`, `redirect_uris`, `grant_types` (`authorization_code`, `refresh_token`), `response_types`, `token_endpoint_auth_method: none`. Public, no session, `Cache-Control: public, max-age=3600`, 60/min per IP |
| Landings | Static pages only (the CSP allows no inline script): popup → `/mcp-oauth-done.html?server_id=…&ok=1&popup=1` (or `ok=0&error_code=…`), which posts `{type: "magenticx:mcp-oauth", server_id, ok, error_code}` to the opener and on `BroadcastChannel("magenticx:popup")` (COOP severs the opener: [authentication-and-session.md § The popup page and COOP](authentication-and-session.md#the-popup-page-and-coop)); full page → `/plugins?tab=installed&oauth=done` (or `oauth=failed`). 303, `Cache-Control: no-store`, 20/min per IP |
| Stored | Tokens in `user_secrets` with their `issuer` and the access token's `expires_at` (no hint). The row's `oauth` JSONB keeps only non-secrets: issuer, token / revocation endpoints, registration method, client auth method, resource, `connected_at` (and the client id unless DCR issued it) |
| Refresh | At run start and in the test when the access token has less than `MCP_OAUTH_REFRESH_LEEWAY_SECONDS` (300) left, and in the sweep at twice that. A refusal (`400`/`401`) marks the server "Reconnect needed" (health `auth_required`); a network failure changes nothing |
| Revoke | RFC 7009, refresh token then access token, best effort, when a server is removed, its URL changes, or the account is deleted (`revoke_all_for_user`, before the secrets purge) |
| UI states | `oauth.state` on the server: `connect_needed`, `connected`, `reconnect_needed`; **Sign in** on its row (what needs the user comes first in "Your connectors") and on its page |

---

## Phase 5 — The Per-Run Bundle

`agents` must open the run owner's servers with their credentials, without the credentials ever touching anything that persists. So the bridge builds the bundle **for every stream and resume leg** (`build_bundle` in `engine/agents/mcp_access.py`, called by `_mcp_access_field` in `engine/inference/runs/legs.py`) and adds it as the top-level `mcp_access` field of that one request body. Built again per leg, an OAuth token is fresh even after a long approval pause.

```json
{"servers": [
  {"id": "r-my-tools", "kind": "remote", "url": "https://tools.example.com/mcp", "transport": "streamable_http",
   "prefix": "my_tools", "headers": {"Authorization": "Bearer …"}, "tools_hash": "9f2c…",
   "web_search": false, "disabled_tools": ["delete_note"]}
]}
```

| Which servers | Rule |
| --- | --- |
| Built-in servers | None: the bundle holds only servers the user added, and the platform holds no MCP key |
| Catalogue (vendor) and remote servers | Only when **runnable**: enabled, health `ok` or `unreachable`, an approved `tools_hash`, no pending tool change. `unknown` (never tested) is not runnable — fail closed |
| Credentials | `Authorization: Bearer` for a token or an OAuth access token (refreshed first when due), the custom header for a header key; opened with reason `mcp_session` |
| `web_search` | On every catalogue and remote entry (`mcp_access.web_search_of`): a catalogue server's entry flag (the row's own column is ignored, so a vendor server can never be made a citation source), a remote server's user choice. `agents` reads only those servers' tool results for citable sources ([Phase 7](#phase-7--in-the-run-sessions-naming-hygiene-approvals)). |
| `disabled_tools` | On every entry (plan 51): the server's own tool names the user switched off in Plugins (`[]` when none). `agents` never binds them, in a chat run, an async task or a workflow Tool step ([Phase 7](#phase-7--in-the-run-sessions-naming-hygiene-approvals)) |
| A secret that cannot be opened | That **server** is left out (`mcp_server_skipped`: `credentials_missing`, or the store's code), never the run |
| MCP off on the bridge (`MCP_GATEWAY_URL` empty) | No bundle; the field is left out and the run opens no MCP server |
| Registry unreadable (database error) | No bundle (`mcp_access_unavailable`); the run opens no MCP server |

**Where the bundle never goes:** `request_payload`, the run config, LangGraph `configurable` / `context` (both checkpointed), Redis, the run event log, the trial-draft stash, a task row, a log line or a trace. In `agents` the field is `repr=False, exclude=True` and its header values are `SecretStr`; `take_mcp_access` also strips a bundle found inside `config.context` (`mcp_access_in_context`) before anything builds an agent from that config, and an invalid bundle is a 422 that never quotes it.

**Tool choices for the run.** The bridge also sets "Ask first" on in the run's `tool_config.approvals` for every approved tool of a user-added server the user has not chosen for (`default_ask_first`; an explicit choice either way wins). `filter_tool_config` keeps plan 39's rule: `enabled` keys of a server that is not added or switched off leave the config; `disabled` and `approvals` only narrow, so they pass through.

---

## Phase 6 — The Egress Proxy (mcp_gateway)

A user types a URL; without a guard, `http://chat_postgres:5432`, `http://redis:6379`, the metadata address or a tailnet address would be one test away. `mcp_gateway` is the one door out for MCP traffic: [Stripe Smokescreen](https://github.com/stripe/smokescreen), an HTTP CONNECT proxy. It is not an MCP server and holds no secret: the TLS goes end to end through its tunnel, so it never sees a request or a credential, only decides **where** a connection may go. It resolves the host and connects to the very address it checked, so DNS rebinding cannot swap the target after the bridge's check.

| Key fact | Value / detail |
| --- | --- |
| Image | `ghcr.io/konstantinosmpouros/magenticx_mcp_gateway` (private), built from `magenticx/mcp_gateway/egress/`: Smokescreen v1.0.1 pinned to commit `b464c02d…` (checked after the fetch), static Go build on distroless `static:nonroot` (UID 65532), plus a static healthcheck binary (a TCP connect to the listener, never an egress attempt). ARM64 + amd64, Trivy-scanned by CI |
| Port | 4750; `MCP_GATEWAY_URL=http://mcp_gateway:4750` on `agents` **and** `dialogue_bridge` |
| Networks | `mcp_net` (internal: `agents`, `dialogue_bridge`, `mcp_gateway`, `mcp_servers`) and `mcp_egress_net` (`mcp_gateway` alone: its only route out). Never on `backend`. Pinned by `tests/dialogue_bridge/core/test_mcp_compose.py` |
| Deny ranges (`smokescreen.yaml`) | `0.0.0.0/8`, `10.0.0.0/8` (the overlays), `100.64.0.0/10` (the tailnet), `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `192.0.0.0/24`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`, `::1/128`, `fc00::/7`, `fe80::/10`, `ff00::/8`; addresses `169.254.169.254`, `fd00:ec2::254`; no self-connections. Smokescreen's own defaults refuse the rest of the non-public space |
| No ACL | The destinations are arbitrary public servers users add, so a hostname allowlist cannot exist; the IP filter is the policy |
| Port 443 | **Enforced by the clients**, not the proxy (Smokescreen has no port rule): `core/security/mcp_egress.py` (one copy per service) checks https / 443 / no userinfo before connecting and again in an httpx request hook on every request |
| Clients | `mcp_http_client()`: `proxy=MCP_GATEWAY_URL`, `trust_env=False` (no `HTTP(S)_PROXY`, `NO_PROXY` or `.netrc` can change the route), `follow_redirects=False`, one client per server (its headers are that server's). No proxy configured = no client at all, never a direct connection. A test transport is refused outside development/test |
| Timeouts and caps | `connect_timeout` 10 s, `dns_timeout` 5 s, `read_header_timeout` 10 s, `idle_timeout` 900 s (a quiet SSE stream between events), `exit_timeout` 8 s; 500 concurrent tunnels, 200 concurrent requests. Dennis: 128 MB, 128 pids, read-only root, `cap_drop: ALL`, `no-new-privileges`, start-first update with rollback |
| Refusals | Smokescreen's JSON log line `CANONICAL-PROXY-DECISION` with `allow=false` and `requested_host` (the plain host) |
| Down | No MCP tools for runs (each session fails within its connect timeout); the run continues. The bridge's test answers `unreachable` |

**Not only MCP.** A user's own **custom model server** (plan 47 §3.12, Settings → Providers) is reached the same way: the agents service builds its `ChatOpenAI` / `OpenAIEmbeddings` with the async and sync clients of `core/security/mcp_egress.py` (`mcp_http_client`, `mcp_sync_http_client`: the proxy, `trust_env=False`, no redirects, the https / 443 / no-userinfo hook), and the key test (`GET {base}/models`) goes through it too. Its URL arrives per request in `X-Provider-Endpoints`, never from the environment; the bridge refuses private and local addresses before saving (`utils/public_url.py`) and Smokescreen refuses them at connect time. Deploy-time `LLM_ENDPOINTS` (inside the stack's own network) are the one model path that connects directly. See [keys-and-providers § Phase 7](keys-and-providers.md#phase-7--custom-model-servers).

### Our own MCP servers (mcp_servers)

Some services have no public MCP server an app like ours may use. For those the platform runs one, in the second half of the same folder: `magenticx/mcp_gateway/egress/` is the door, `magenticx/mcp_gateway/servers/` is what runs on our side of it. One container (`mcp_servers`), a folder and a port for each server; today one, `outlook` on 8101 ([connectors.md](connectors.md)).

| Key fact | Value / detail |
| --- | --- |
| Holds | Nothing: no secret, no volume, no database. Each request carries the user's own short-lived token (`Authorization: Bearer`), which the bridge keeps encrypted and refreshes |
| Networks | `mcp_net` alone, which has no route out: the server reaches its vendor only through `mcp_gateway` (`HTTPS_PROXY`), under the same deny ranges. The door has no list of allowed hosts, so what it adds is that nothing private is in reach and every destination is logged |
| Who may name it | Only a migration (a catalogue entry with `http://mcp_servers:<port>/mcp`). A URL a user types is still https on a public host; the bridge and the agents accept this address for a catalogue server alone, and connect to it directly, with a client that goes to that host and nowhere else (`mcp_http_client(local=True)`) |
| Its tools | The vendor list is cut to what the connector needs (`outlook/tools.txt`) and goes through the same hygiene as any other, except that a definition may nest 16 deep instead of 8 (an email inside a tool's arguments does) |
| Updating | A release at least 14 days old, pinned with its whole dependency tree in `package-lock.json`; the steps are in the head of its `Dockerfile`. A changed tool list asks every user to accept it, like any server's |

---

## Phase 7 — In the Run: Sessions, Naming, Hygiene, Approvals

`open_mcp_sessions(bundle)` (`agents/utils/mcp_sessions.py`) opens one MCP session per server, opened in parallel, each with its own deadline (`MCP_CONNECT_TIMEOUT_SECONDS`, 10 s: connect + handshake + tool listing) and `MCP_READ_TIMEOUT_SECONDS` (300 s) per response, over streamable HTTP or SSE as the bundle says, through the proxy with only that server's headers. A server that fails, times out, serves a bad list or changed since approval costs **only its own tools**, never the run. No bundle = no MCP server; MCP off on `agents` = no MCP connection at all. The same loader serves stream and resume legs, async tasks and the workflow Tool node.

**Warm sessions.** A run that names its owner (chat stream and resume legs, async tasks, the workflow Tool node) borrows its sessions from that owner's pool and leaves them open for the next run for `MCP_SESSION_IDLE_SECONDS` (600 s, 10 minutes) after the last use, so a conversation pays the connect + handshake once rather than every turn. A pooled session belongs to one owner and one exact server configuration (URL, transport and headers, keyed by a SHA-256 hash, so a rotated credential is a new session); it is never shared between users. A reused session idle over a minute must answer a ping within `MCP_SESSION_PING_SECONDS` (2 s) or it is replaced (one used in the last minute is trusted without the round trip); when the approved `tools_hash` no longer matches its list, the list is read again. A failed session is closed at once; idle ones are closed by a reaper (every 30 s) and all of them on shutdown (`close_mcp_pool`). `POST /mcp/warm` (internal) opens the user's sessions ahead of their next run; the bridge calls it from `POST /v1/inference/runs/{user_id}/warm` (`engine/agents/mcp_warm.py`, CSRF, `mcp_warm_rate_limit` 10/min per user, `202 {warming}`, off the request), which the UI calls when voice mode starts and when a conversation is opened or a new chat starts (at most once every 4 minutes per tab). `MCP_SESSION_IDLE_SECONDS=0` turns pooling off.

```mermaid
flowchart TD
    A[bundle entry] --> D["URL check (https, 443)<br/>refused → mcp_server_skipped"]
    D --> E[open session, list tools]
    E -->|failed / timed out| X1[mcp_session_unavailable: its tools only]
    E --> G{"> 100 tools?"}
    G -->|yes| X3[mcp_server_too_many_tools]
    G -->|no| F{"tools_hash = approved?"}
    F -->|no| X2[mcp_tools_changed: server dropped for this run]
    F -->|yes| H["hygiene per tool<br/>(bad name or schema → mcp_tool_dropped)"]
    H --> I{"run total > 300?"}
    I -->|yes| X4[mcp_run_too_many_tools: this server's dropped]
    I -->|no| J[name, tag, bind]
```

| Rule | Detail |
| --- | --- |
| Naming | Catalogue tools keep their names. A custom server's tools are always `<prefix>__<tool>` (`my_tools__search`), cut to 64 characters with an 8-hex SHA-256 suffix on overflow. A catalogue name that is reserved (a prebuilt tool, or `task`) or clashes with another server's tool is prefixed too. A name still taken is dropped (`mcp_tool_name_collision`), never shadowing another tool. The session still calls the server by the name it serves. A workflow's step keeps the prefixed name in every case (`gmail__send_message`), so it means the same tool whatever is connected later ([workflows](workflows.md)). |
| Metadata | Each LangChain tool carries `mcp_key` (`server/tool`), `mcp_server_id`, `mcp_server_kind`, `mcp_web_search`, and the server's `readOnlyHint` / `destructiveHint` (the tool's category, for display only — no approval mode relaxes on them). `get_tool_cache_key` reads the key from it |
| Citations | Only a **web search** server's tools hand out `[src:ID]` sources: a catalogue or custom server whose bundle entry carries `web_search: true` (default `false`). The flag lands on every tool as `mcp_web_search`; `BaseAgent.is_web_search_tool` answers per run (it feeds `SourcesMiddleware` and the citations prompt), never process-wide. Any other server's tools never cite, whatever links they return |
| No process-wide catalogue | `agents` keeps no MCP tool catalogue or manifest cache: every server is a user's, so its tools exist only inside the run whose bundle names it (a process-wide cache would show one user's tool names to another) |
| Agent specs | A declared `r-…` tool key is an error at save (a definition can be shared or imported, and must not point at someone's private server). A catalogue server's tools are checked when the agent runs: there is no process-wide catalogue to check them against at save |
| A session lost mid-call | A refused request (a 401 once the sign-in lapsed), a timeout or a dropped connection makes the SDK close the session and leave the call unanswered. `_LiveSession` ends every call with its session: the tool fails with a message naming the sign-in, and the run goes on |
| Tools switched off | A bundle entry's `disabled_tools` are dropped after the `tools_hash` check (which covers the list as served) and before hygiene and naming (`mcp_tool_disabled`, server id + count): no run binds them, and a workflow Tool step naming one fails `tool_unavailable` (plan 51) |
| Tool selection | As before: `(declared ∪ enabled) − disabled` over the live tools (the ones left after the server-level switch) |

**Approvals and trust.** Trust plays **no part** in approvals: the conversation's approval mode alone decides, the same for every MCP tool whoever added its server (`harness/tools/approval_policy.py`).

| Mode | An MCP tool |
| --- | --- |
| Always ask | Asks |
| Ask before changes | **Always asks**, whatever its server's `readOnlyHint` / `destructiveHint` say — the hints are the server's own unchecked claims (reason `mcp_tool`) |
| Ask for selected tools | Asks only when its "Ask first" switch is on (on by default for a server you added — `default_ask_first`) |
| Autopilot | Never asks |

A connector we reviewed is the one exception: its reads run in "Ask before changes" and its guarded tools (send, share, delete) ask in every mode ([connectors.md § Phase 3](connectors.md)).

The `user_mcp_servers.trusted` column and the API's `trusted` field are kept (no destructive migration) but nothing reads them for approvals, and the Plugins page no longer offers a Trusted switch; the agents service ignores a bundle's `trusted` (accepted only so a bundle from a bridge mid-rollout still validates), and the bridge no longer sends it. On the agent's Tools tab (`user_server_tool_rows` in `engine/agents/tools.py`, built by the bridge from the snapshots of enabled servers) the rows read: off on every agent until switched on (`declared: false`, never declarable), Ask first on — an ordinary switch, never locked — with the category from the server's hints (display only); row fields `serverId`, `serverKind`, `trusted` (mirrored, unused for approvals). A server with health `changed`, `blocked` or `auth_required` shows its rows unavailable with a reason ("This server's tools changed: review them in Plugins.", …). The agent page's Tools and Approvals tabs are drawn with the agent builder's own cards (`features/agents/components/tools/`: `ToolGroupList`, `ToolsFilter`, `AskFirstList`), one column on every width:

| Tab | What it shows |
| --- | --- |
| Tools (`detail/ToolList.tsx`) | One card per server the user has, in their order (`agentToolGroups`), then any server only the agent's definition lists ("not in your Plugins, this agent lists it"): logo with its status dot, "host · 3 of 46 on", a whole-server switch (on only when every tool is; the count tells the rest) that sends one batch (`PUT …/tools/enabled`), and an arrow that opens its tools, five at first, then "Show all N tools". A server that is off, needs a sign-in or a key, or can't be reached shows its status word and a link to Plugins, and can't be switched; an unavailable row says why in its line. The built-ins are one folded card (always on). Footer: "Add or remove servers in Plugins." |
| Approvals (`detail/AgentApprovals.tsx`) | "Ask first", exactly as in the builder: one card per server the agent has tools on from ("2 of 3 ask"), then the built-ins, open at first. `execute` is held on ("Always asks"), a helper held off ("Never asks"); a card's switch sends one batch (`PUT …/tools/approvals`, `useAgentTools.setApprovals`) |

Both have one search bar with filter A inside it: Show (All · On · Off, or All · Asks · Doesn't ask) and a short source list with its own find box. Every switch applies at once; the one being saved goes busy.

---

## Phase 8 — Rug Pulls and the Background Sweep

A server can change a tool's description or schema after the user approved it (OWASP MCP03, the "rug pull"). Every test, sweep re-list and run start compares the live list's `tools_hash` with the approved one.

| Where | On a different hash |
| --- | --- |
| Bridge (test, sweep) — `record_probe` | The new list is held as **pending** in `tools_snapshot.pending` (with the added / removed / changed names), health becomes `changed` (`mcp_tools_changed`), and the server leaves every run until the user reviews it. The "Tools changed" banner shows under the server's row: **Accept** (`PATCH {accept_tool_change: true}` approves the pending list, health `ok`) or keep it disabled. A new URL or a first connect takes the list as approved (`fresh`) |
| `agents` (run start) | That server's tools are dropped **for this run** only (`mcp_tools_changed`, server id only); the review happens in the bridge |

A failed test changes health and the error code only, never the snapshot (health `unreachable`, or `blocked` / `auth_required` by code); a server with a pending change keeps `changed`. A successful one also writes `last_latency_ms`. Whenever a list becomes the approved one (a test or re-list with the same hash, a fresh list, **Accept**), `disabled_tools` forgets names it no longer has; a tool that is new in it starts **on** at the server (still off on every agent until chosen).

**The sweep** (`run_mcp_sweep`, bridge lifespan, every `MCP_SWEEP_INTERVAL_SECONDS` = 300 s, only when MCP is on):

1. **Refresh** every enabled OAuth server whose access token expires within twice the run-start leeway (and that has a refresh token), so a run rarely waits for one.
2. **Re-list** the tools of up to `MCP_SWEEP_BATCH_SIZE` (50) enabled, runnable servers last checked more than `MCP_TOOLS_RECHECK_HOURS` (24) ago, with their saved credentials.

One failure costs one server (`mcp_sweep_refresh_skipped`, `mcp_sweep_recheck_skipped`), never the loop; `mcp_sweep_pass` logs the counts.

---

## Phase 9 — Background Work

Async sub-agent tasks (plan 41) and workflow runs (plan 38) outlive the request that started them, so no request body can carry their bundle. Their runner asks the bridge over the internal hop. The same route also hands a task its owner's provider keys (plan 47): see [keys-and-providers](keys-and-providers.md).

| Key fact | Value / detail |
| --- | --- |
| Route | `POST /v1/internal/credentials` — `require_internal_caller` + mTLS, denied at the nginx edge (`/api/v1/internal/`). Body `{user_id, task_id}` or `{user_id, workflow_run_id}` |
| Callers | `task_mcp_tools` in `harness/async_tasks/run_context.py` (once per task run) and the workflow Tool node (`_call_mcp`, per call), both through `fetch_background_mcp_access` (`BRIDGE_CREDENTIALS_PATH`), which makes no call at all when MCP is off on `agents`. A task's model keys come from the same route through `fetch_background_provider_credentials` (`task_provider_credentials`) |
| Live task | Its mirror row (`conversation_tasks`) belongs to that user and is not settled. The mirror is written from the `tasks:status` Redis stream, so an unknown task id, or one still recorded as settled (a finished task that a message made go on), is looked up again for up to `MCP_CREDENTIALS_TASK_WAIT_SECONDS` (3 s) |
| Live workflow run | `workflow_runs.status` is `queued`, `running` or `waiting`, and the run is that user's |
| Anything else | 404 — the same for an unknown, settled or foreign id, so the route cannot probe ids (`mcp_credentials_refused`) |
| Answer | `{"mcp_access", "providers", "endpoints", "options"}`: the bundle (`null` when MCP is off on the bridge), the keys of the owner's active providers the run's models need, their custom model servers among them and the providers' non-secret options. `Cache-Control: no-store`, built by hand (a response model would mask the header values), logged only as counts and provider ids (`mcp_credentials_issued`) |
| On the agents side | A 404 or an unreachable bridge → no MCP server (`mcp_credentials_unavailable`). The bundle lives in memory for that run, never on the task row, in its context or in Redis |

---

## Sharp Edges and Behavioral Notes

- **The registry lives in the bridge; `agents` sees one run's bundle.** Nothing in `agents` can list a user's servers. A run started without a bundle (an old bridge, MCP off at the bridge) opens no MCP server.
- **`MCP_GATEWAY_URL` empty turns MCP off, on each service separately.** On `agents`: no MCP connection at all. On the bridge: no test, no OAuth (503 `mcp_unavailable` on the routes that need one), no bundle; servers can still be saved, untested.
- **An untested server never runs.** Health `unknown` is not runnable; neither is a server with no approved `tools_hash` or with a pending change. Saving with MCP off on the bridge, or a URL change whose new credentials are missing, leaves a server in that state until a test passes.
- **"Unreachable" still runs.** A server whose last test or re-list could not connect keeps its approved list and joins runs; if it is still down, the session fails within its connect timeout and costs only its tools.
- **There are no built-in servers.** The platform runs no MCP server and holds no MCP key; every server, Tavily included, is one the user added with their own key; in "Ask before changes" every one of its tools asks.
- **Port 443 is the clients' rule, the address is the proxy's.** Smokescreen has no port filter: a client that skipped `core/security/mcp_egress.py` could reach a public host on another port. Both services build every MCP and OAuth client through it.
- **A URL change on an OAuth server costs its connection.** Tokens are audience-bound (`resource`), so they are revoked and deleted, and the user connects again.
- **Removing a server is the only thing that deletes its prefs.** Disabling it keeps the per-agent choices (and hides its tool rows); removing deletes `<id>/…` prefs.
- **The test-connection and OAuth routes reach the internet on the user's behalf.** They are rate-limited per user (tests 10/min and 60/hour, OAuth starts 10/min), every URL is checked twice (rules + proxy), and no redirect is followed from an MCP endpoint.
- **The tool ceiling per user is the agents' 300 tools per run** (`MAX_TOOLS_PER_RUN`); a server over 100 tools (`MCP_MAX_TOOLS_PER_SERVER`, and `agents`' own constant) fails its test.
- **Logs name hashes and ids, never values or URLs.** The bridge hashes `user:server` and hosts; `agents` logs the server id and kind (a custom server's id is `r-<slug>` of the name the user chose). No event carries a header, a token or a URL.
- **The JSON view is not a file.** Nothing is stored as JSON; Download produces the rendered view. A file that names a key differently from the server's variable is satisfied by the saved key and written back with the server's name.
- **Workflow Tool steps resolve by model-facing name.** A user-server tool is `my_tools__search` at run time; the spec check at save cannot know a user's servers ([workflows.md](workflows.md)).

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Plugins routes | [magenticx/dialogue_bridge/router/agents/mcp_servers.py](../../magenticx/dialogue_bridge/router/agents/mcp_servers.py) | every `/v1/plugins/{user_id}/mcp-servers…` route, its rate limit, `require_secrets_window` on OAuth start |
| Public OAuth routes | [magenticx/dialogue_bridge/router/agents/mcp_oauth.py](../../magenticx/dialogue_bridge/router/agents/mcp_oauth.py) | `mcp_oauth_callback`, `mcp_oauth_client_metadata` |
| Registry CRUD, test, list | [magenticx/dialogue_bridge/engine/agents/mcp_servers.py](../../magenticx/dialogue_bridge/engine/agents/mcp_servers.py) | `add_server`, `update_server`, `remove_server`, `delete_server`, `test_new_server`, `test_saved_server`, `list_mcp_servers`, `start_server_oauth`, `filter_tool_config` |
| Duplicates | [magenticx/dialogue_bridge/engine/agents/mcp_duplicates.py](../../magenticx/dialogue_bridge/engine/agents/mcp_duplicates.py), `_replace_remote` in `mcp_servers.py` | `address_key`, `find_duplicate`, `duplicate_error` |
| Shared registry ground | [magenticx/dialogue_bridge/engine/agents/mcp_registry.py](../../magenticx/dialogue_bridge/engine/agents/mcp_registry.py) | `remote_server_id`, `token_variable`, `header_variable`, `var_purpose`, `record_probe`, `accept_pending`, `runnable` |
| URL rules | [magenticx/dialogue_bridge/engine/agents/mcp_url_guard.py](../../magenticx/dialogue_bridge/engine/agents/mcp_url_guard.py) | `check_url_static`, `check_url`, `address_is_public` |
| Connection test | [magenticx/dialogue_bridge/engine/agents/mcp_probe.py](../../magenticx/dialogue_bridge/engine/agents/mcp_probe.py) | `probe_server`, `ProbeResult.error_code` |
| Hygiene, snapshot, hash | [magenticx/dialogue_bridge/engine/agents/mcp_snapshot.py](../../magenticx/dialogue_bridge/engine/agents/mcp_snapshot.py) | `tools_hash`, `clean_description`, `build_snapshot`, `diff_tools` |
| OAuth client | [magenticx/dialogue_bridge/engine/agents/mcp_oauth.py](../../magenticx/dialogue_bridge/engine/agents/mcp_oauth.py) | `discover`, `_register`, `start`, `complete`, `refresh`, `access_token`, `revoke`, `revoke_all_for_user`, `client_metadata_document` |
| mcp.json engine | [magenticx/dialogue_bridge/engine/agents/mcp_config_json.py](../../magenticx/dialogue_bridge/engine/agents/mcp_config_json.py) | `render`, `plan_config`, `preview`, `apply` |
| JSON line numbers | [magenticx/dialogue_bridge/utils/json_lines.py](../../magenticx/dialogue_bridge/utils/json_lines.py) | `parse_with_lines` |
| Run bundle | [magenticx/dialogue_bridge/engine/agents/mcp_access.py](../../magenticx/dialogue_bridge/engine/agents/mcp_access.py) | `build_bundle`, `server_headers`, `web_search_of`, `default_ask_first` |
| Bundle per leg | [magenticx/dialogue_bridge/engine/inference/runs/legs.py](../../magenticx/dialogue_bridge/engine/inference/runs/legs.py) | `_mcp_access_field` |
| Background credentials | [magenticx/dialogue_bridge/engine/inference/credentials.py](../../magenticx/dialogue_bridge/engine/inference/credentials.py), [router/internal/credentials.py](../../magenticx/dialogue_bridge/router/internal/credentials.py) | `background_credentials`, `post_credentials` |
| Sweep | [magenticx/dialogue_bridge/engine/agents/mcp_sweep.py](../../magenticx/dialogue_bridge/engine/agents/mcp_sweep.py) | `refresh_due_tokens`, `recheck_tools`, `run_mcp_sweep` |
| Tools-tab rows | [magenticx/dialogue_bridge/engine/agents/tools.py](../../magenticx/dialogue_bridge/engine/agents/tools.py) | `user_server_tool_rows`, `_tool_category` |
| Bridge egress client | [magenticx/dialogue_bridge/core/security/mcp_egress.py](../../magenticx/dialogue_bridge/core/security/mcp_egress.py) | `mcp_http_client`, `check_mcp_url` |
| Settings and limits | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py), [core/security/rate_limit.py](../../magenticx/dialogue_bridge/core/security/rate_limit.py) | `McpSettings` (`MCP_*`), the `mcp_*_rate_limit` dependencies |
| Schemas | [magenticx/dialogue_bridge/schema/agents/mcp_servers.py](../../magenticx/dialogue_bridge/schema/agents/mcp_servers.py) | `McpAddBody`, `McpPatchBody`, `McpServerOut`, `McpTestResult`, `McpConfigView`, `McpConfigPreview`, `CredentialsRequest` |
| Migrations | [0058_user_mcp_registry.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0058_user_mcp_registry.py), [0059_mcp_vendor_catalogue.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0059_mcp_vendor_catalogue.py), [0060_mcp_web_search_flag.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0060_mcp_web_search_flag.py), [0062_mcp_more_catalogue.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0062_mcp_more_catalogue.py), [0063_mcp_catalogue_cards.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0063_mcp_catalogue_cards.py), [0076_mcp_catalogue_categories.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0076_mcp_catalogue_categories.py), [0077_mcp_tool_off_latency.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0077_mcp_tool_off_latency.py), [0078_mcp_catalogue_tools_preview.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0078_mcp_catalogue_tools_preview.py) | catalogue table (vendor entries only), registry columns, the Tavily and arXiv clean-up, vendor entries, the web search flag, the keyed entries (`key_header`, `key_optional`, `key_url`), the cards' logos and categories, the 0076 entries and the fifteen categories |
| Agents: sessions | [magenticx/agents/utils/mcp_sessions.py](../../magenticx/agents/utils/mcp_sessions.py) | `open_mcp_sessions`, `resolve_servers`, `build_run_tools`, `_model_names`, `META_*` |
| Agents: hygiene | [magenticx/agents/utils/mcp_hygiene.py](../../magenticx/agents/utils/mcp_hygiene.py) | `tools_hash`, `prefixed_name`, `MAX_TOOLS_PER_SERVER`, `MAX_TOOLS_PER_RUN` |
| Agents: bundle intake | [magenticx/agents/schema/mcp_access.py](../../magenticx/agents/schema/mcp_access.py), [utils/mcp_access.py](../../magenticx/agents/utils/mcp_access.py) | `McpAccessBundle`, `take_mcp_access`, `fetch_background_mcp_access` |
| Agents: tool keys | [magenticx/agents/utils/mcp_tools.py](../../magenticx/agents/utils/mcp_tools.py) | `build_tool_cache_key`, `get_tool_cache_key` |
| Agents: approvals | [magenticx/agents/harness/tools/approval_policy.py](../../magenticx/agents/harness/tools/approval_policy.py) | `ApprovalPolicy.decide` (reasons `mode`, `execute`, `mcp_tool`, `gate`, `ux_tool`, `legacy`) |
| Agents: egress client | [magenticx/agents/core/security/mcp_egress.py](../../magenticx/agents/core/security/mcp_egress.py) | `mcp_http_client`, `mcp_sync_http_client` (custom model servers too), `check_mcp_url` |
| Egress proxy | [egress/Dockerfile](../../magenticx/mcp_gateway/egress/Dockerfile), [smokescreen.yaml](../../magenticx/mcp_gateway/egress/smokescreen.yaml) | pinned commit, deny ranges, timeouts |
| Our own servers | [servers/Dockerfile](../../magenticx/mcp_gateway/servers/Dockerfile), [servers/outlook/](../../magenticx/mcp_gateway/servers/outlook/) | the pinned package, `tools.txt`, the environment that keeps it quiet and small |
| UI: Plugins page | [magenticx/agentic_ui/src/features/plugins/components/](../../magenticx/agentic_ui/src/features/plugins/components/) | `PluginsPage` (header: search, `AddMenu`; the two `KindTabs`), `ConnectorsList` ("Your connectors", "Most popular", a section per group; See all opens one), `ConnectorPage` (`server_parts/`: `ConnectorHero`, `ConnectorTools` with a switch per tool, `ConnectorIncluded`, `ConnectorAside`), `mcp_parts/` (`McpServerDialog`, `NewServerForm`, `ConnectKeyModal`, `ConnectDialog`, `McpToolChangeBanner`, `McpDuplicateNotice`, the `mcp.json` dialog) |
| UI: hooks + helpers | [magenticx/agentic_ui/src/features/plugins/hooks/](../../magenticx/agentic_ui/src/features/plugins/hooks/), [lib/](../../magenticx/agentic_ui/src/features/plugins/lib/) | `usePluginsMcp`, `useMcpServers` (on/off and per-tool switches, optimistic), `useMcpServerForm` (URL detection), `useMcpOAuthConnect`, `useMcpConfigJson`, `useMcpCatalogueAdd`, `useBrowseState` (tab, search, open list, page); `browse.ts` (`yourConnectors`, `connectorSections`), `groups.ts` (`CONNECTOR_GROUPS`, `POPULAR_CONNECTORS`), `serverPage.ts`, `mcpServers.ts` (`serverAttention`) |
| UI: popup end pages | [magenticx/agentic_ui/public/mcp-oauth-done.js](../../magenticx/agentic_ui/public/mcp-oauth-done.js) | `magenticx:mcp-oauth` message, opener + BroadcastChannel |
| UI: API client | [magenticx/agentic_ui/src/shared/lib/api/plugins.ts](../../magenticx/agentic_ui/src/shared/lib/api/plugins.ts) | the MCP calls, `startMcpOAuth` |
| Tests | [tests/dialogue_bridge/agents/](../../tests/dialogue_bridge/agents/), [tests/agents/test_mcp_sessions.py](../../tests/agents/test_mcp_sessions.py), [tests/agents/test_mcp_disabled_tools.py](../../tests/agents/test_mcp_disabled_tools.py), [tests/agents/fixtures/hostile_mcp_server.py](../../tests/agents/fixtures/hostile_mcp_server.py), [tests/dialogue_bridge/inference/test_mcp_run_bundle.py](../../tests/dialogue_bridge/inference/test_mcp_run_bundle.py), [test_credentials.py](../../tests/dialogue_bridge/inference/test_credentials.py) | URL guard, OAuth, mcp.json, isolation, per-run tools, the hostile server |
