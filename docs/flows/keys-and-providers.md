# Keys and providers

Every model call made for a user runs on that user's own key for that provider (plan 47). In **Settings → Providers** a person configures a provider (OpenAI, Anthropic, Google, xAI, an OpenAI-compatible endpoint the admin defined, or **a custom server of their own** — Phase 7), saves its key, and turns it on; only **active** providers feed the model pickers, the runs and the side calls. The bridge owns the provider states and the policy; the keys live in plan 46's per-user secrets store (`engine/account/user_secrets.py`), sealed under OCI KMS, opened only for one outgoing call and handed to `agents` in one request header. There is no shared model key and no fallback provider anywhere: when a provider a call needs is off or broken, the call is refused before it starts, with a message that says what to do.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>Settings → Providers,<br/>pickers, composer"] -->|"/api/v1/providers, /agents/…/model"| BR["dialogue_bridge<br/>user_providers, overrides,<br/>run-start checks"]
    BR -->|"seal / open (KMS)"| US["user_secrets<br/>(plan 46 store)"]
    BR -->|"X-Provider-Credentials<br/>(one request)"| AG["agents<br/>validate, catalogue,<br/>model-slots, runs"]
    AG -->|"user's key"| P["OpenAI · Anthropic ·<br/>Google · xAI · admin endpoint"]
    AG -->|"custom server only:<br/>CONNECT (mcp_net)"| GW["mcp_gateway<br/>egress proxy"]
    GW -->|"http or https"| CS["the user's own<br/>OpenAI-compatible server"]
```

---

## Saving a key — Full Sequence

A key is sealed, tested at once, kept only when the provider accepted it — and then **turned on in the same step** (the switch stays for turning it off and on later). A refusal shows the provider's own words; only a network failure leaves the key saved but untested.

```mermaid
sequenceDiagram
    participant UI as agentic_ui
    participant BR as dialogue_bridge
    participant ST as user_secrets (KMS)
    participant AG as agents
    participant P as Provider

    UI->>BR: PUT /v1/providers/{uid}/{provider}/key {apiKey}  (fresh sign-in, CSRF)
    BR->>ST: put(purpose = llm_provider:<provider>:api_key)  (same transaction)
    BR->>AG: POST /providers/{provider}/validate  (key in X-Provider-Credentials)
    AG->>P: list models (+ anthropic-workspace-id from X-Provider-Options)
    P-->>AG: 200 model ids / 401·403 / 400·402·404·409·422 / timeout·429·5xx
    AG-->>BR: {valid, reason: ok | auth | refused | unreachable, models, message}
    alt reason = auth or refused
        BR->>BR: rollback: nothing stored, an old key stays as it was
        BR-->>UI: 422 provider_key_rejected {message, providerMessage}
    else ok
        BR->>BR: commit: active (tested and turned on)
        BR->>BR: no embedding model yet? choose the provider's default
        BR-->>UI: the provider object (never the key)
    else unreachable
        BR->>BR: commit: configured (off)
        BR-->>UI: the provider object
    end
```

---

## Phase 1 — The lifecycle

One state per (user, provider), **derived** from one `user_providers` row and never stored twice (`engine/account/providers/records.py::provider_state`). Only `active` feeds anything else.

```mermaid
stateDiagram-v2
    [*] --> not_configured
    not_configured --> configured: save key, provider unreachable
    not_configured --> active: save key, test passed (turned on in one step)
    configured --> validated: test passed
    validated --> active: turn on
    active --> inactive: turn off (immediate)
    inactive --> active: turn on
    active --> broken: 401/403 on a call, a test or the daily check
    broken --> active: replace key, test passed (was on)
    broken --> validated: replace key, test passed (was off)
    configured --> not_configured: remove
    validated --> not_configured: remove
    active --> not_configured: remove
    inactive --> not_configured: remove
    broken --> not_configured: remove
```

| State | Row | The user can |
| --- | --- | --- |
| `not_configured` | none | Connect (the row itself becomes the key field: paste, Enter) |
| `configured` | `validation = unchecked` (never `enabled`: a CHECK forbids it) | Test, Replace, Remove |
| `validated` | `passed`, not `enabled`, `disabled_at` null | Turn on, Test, Replace, Remove |
| `active` | `passed` + `enabled` | Turn off, Test, Replace, Remove |
| `inactive` | `passed`, not `enabled`, `disabled_at` set | Turn on, Remove |
| `broken` | `failed_auth` (whatever `enabled` says), `broken_at`, coarse `broken_reason` | Replace key, Remove |

| Key fact | Value / detail |
| --- | --- |
| Key storage | plan 46 `user_secrets`, `purpose = llm_provider:<provider_id>:api_key`; `user_providers.secret_id` points at it (`ON DELETE SET NULL`) |
| A rejected key | 401/403 (`auth`) or the provider's own refusal of the request — 400, 402, 404, 409, 422 (`refused`, e.g. Anthropic's "This API key is not scoped to a workspace…") — rolls the save's transaction back: no secret, no row; a replaced key stays exactly as it was. The answer is `422 provider_key_rejected` with `providerMessage`, the provider's own text (≤ 300 characters, the key scrubbed, never logged), which the form shows as "Anthropic says: …". On a stored key (Test, the daily check) `refused` marks it broken with `broken_reason = provider_refused` |
| A passed save | **Active at once** (`enabled = true`): one step from key to use; a provider turned off keeps its key and validation |
| Unreachable | Only a timeout, a connection error, a 429 or a 5xx: the key is kept, `configured`, off |
| Anthropic workspace id | An Anthropic key not scoped to a workspace must send `anthropic-workspace-id` on every call. The key form has an optional **Workspace ID** (`PUT …/anthropic/key {apiKey, workspaceId}`, `^[A-Za-z0-9_-]{1,100}$`; on another provider `422 provider_option_unsupported`). Not a secret: stored as `user_providers.options = {"workspace_id": …}` (migration `0070`), shown as `workspaceId` in the provider object, sent to agents in `X-Provider-Options: {"anthropic": {"workspace_id": …}}` with the test, every call and the background credentials (`options`) |
| `modelCount` | The chat models the pickers offer from the provider (listed by the key **and** offered by the catalogue, or a custom server's models with a known window), not every id the key lists |
| Provider unreachable at save | Saved, `configured`, switched off; Test later |
| Turning on | Needs `passed` (`409 provider_not_validated` otherwise, a broken one too). A provider that becomes active while the user has no embedding model gets its default one (Phase 6) |
| Turning off | Any state, at once, no fresh sign-in |
| Fresh sign-in (plan 46 window) | Key save and remove; showing `keyHint` and `createdAt` in the list. Not Test, not on/off |
| Broken | Any call answered `401 provider_key_invalid`, a run error event with that code, a failed Test, or the daily check |
| Daily check | `run_provider_daily_check` (bridge lifespan): every active provider not checked for `PROVIDER_CHECK_INTERVAL_HOURS` (24) is re-tested; a pass refreshes `models`, a rejection marks it broken |
| Admin endpoints | `LLM_ENDPOINTS` (the same JSON the agents service reads); the bridge keeps only `id`, display name and whether a key is needed, never the base URL. Offered as `endpoint:<id>` to every user, reached directly from inside the stack. A keyless endpoint is sent with an empty key. Ids starting with `custom-` are refused (they name users' own servers) |
| Custom servers | A user's own `endpoint:custom-<16 hex>`, same lifecycle, visible to that user only — [Phase 7](#phase-7--custom-model-servers) |

---

## Phase 2 — The picker rule

Wherever a model is chosen, the list holds only models of the user's **active** providers: a model is offered when the user's key listed it at the last check (`user_providers.models`) **and** the agents service's catalogue (`GET /catalog/models`, refreshed daily there, cached `MODEL_CATALOG_CACHE_SECONDS` here) marks it `offered`. Newest first per provider.

The catalogue (`agent_runtime.model_catalog`) gives every model a `kind` — `chat`, `embedding` or `other`, from models.dev's `type`, Google's `supportedGenerationMethods` (`embedContent` without `generateContent` = embedding), an admin `MODEL_OVERRIDES` entry or an `LLM_ENDPOINTS` declaration — and, for embedding models, `dimensions` (models.dev's `limit.output` when > 1, an override, or unknown until the first vector). `offered` is per kind: a **chat** model needs a known context window, tool calling and not hidden; an **embedding** model only not hidden. The chat pickers below show only `kind = chat`; the embedding options (Phase 6) only `kind = embedding`.

| Where | Route |
| --- | --- |
| Settings, the agent page, the builder's `ModelSelect`, workflow LLM steps | `GET /v1/providers/{uid}/models` — `{providers: [{id, name, models: [{spec, name, contextWindow, maxOutput, reasoning, effortLevels, defaultEffort, inputs, releaseDate, default}]}]}`; `default` marks exactly one model ([Claude by default](#claude-by-default)) |
| `GET /v1/catalog/models` | The same list flattened to `{id, label, default, provider}` (`builder_model_choices`); no UI screen reads it |
| Saving a custom agent (create, update) or a workflow (create, update) | A model outside the offered set → `422 {code: "model_provider_inactive", specs, providers}` before anything is written upstream |

---

## Phase 3 — Platform agents and per-slot choice

Every agent tree has model slots (`main`, each sub-agent path, `summarizer`), listed by the agents service (`GET /agents/{uid}/{slug}/model-slots`) with their defaults. A user may run any agent — a platform agent too — on a model of their own, per slot, at any time; the choice is theirs alone (`user_agent_model_overrides`).

| Route | Shape |
| --- | --- |
| `GET /v1/agents/{uid}/{agent}/model` | `{slots: [{slot, label, defaultSpec, spec, effectiveSpec, provider, available, reason}], runnable}` plus the composer's effort fields for the **effective** main model (`agentSlug`, `model`, `efforts`, `defaultEffort`) |
| `PUT /v1/agents/{uid}/{agent}/model` | `{slots: {<slot>: <spec> \| null}}` or `{all: <spec> \| null}`; null = back to default; a spec outside the offered set → `422 model_provider_inactive` |
| `reason` | `provider_inactive` (provider not active), `provider_broken`, `model_unavailable` (provider active, model not offered) |

A run sends the overrides as `model_overrides` in the run context (next to `effort`); a Try it trial runs its draft as written, without them.

### Claude by default

While the user's Anthropic is **active**, everything that has no model of the user's choosing starts on Claude. One constant in `engine/agents/model_availability.py` names the model, `PREFERRED_DEFAULT_MODEL` (`anthropic:claude-haiku-5-5`); a key that does not list it takes the newest Claude it does list. Without an active Anthropic (or when its key lists no Claude we offer) the default is the first model of the first active provider.

| What | How it gets the default |
| --- | --- |
| A platform agent's slots (Omni and its sub-agents, Deep research, Workflow builder) | `slots_with_overrides` replaces each slot's `defaultSpec` with the Claude model; the run sends it in `model_overrides` (`run_overrides`), since the agents service only knows its own defaults (`OMNI_*`). Without Anthropic those stand, and an inactive one blocks as before |
| A new custom agent, blank or from a template | The builder preselects the picker's `default` |
| A workflow LLM step: a new one, a starter template's, or one the Workflow builder adds without a model | The picker's `default` is written into the step's `config.model` |

The user's own choice per slot always wins, and a sub-agent's helpers follow the choice made for it. Saved custom agents and saved workflow steps keep the model they were saved with: turning Anthropic on changes none of them.

---

## Phase 4 — Blocking, never a fallback

Before a run row exists, `engine/agents/model_availability.py::require_run_models` (called by `engine/inference/start.py`; it wraps `resolve_run_models` and turns a `ProviderAccessError` into the HTTP refusal) names the provider of every effective slot and refuses unless all are active. The same check guards the run worker (a provider may go off while a run is queued), manual compaction (before the compaction lock), workflow runs (the LLM nodes) and dictation, read-aloud and realtime voice (OpenAI only).

```mermaid
flowchart TD
    A[needed providers] --> B{any broken?}
    B -->|yes| C["409 provider_key_invalid<br/>{providers, agentId}"]
    B -->|no| D{nothing active and<br/>none of them configured?}
    D -->|yes| E["428 provider_key_missing"]
    D -->|no| F{all active?}
    F -->|no| G["409 provider_inactive<br/>{providers, agentId}"]
    F -->|yes| H[run]
```

| Path | What happens when blocked |
| --- | --- |
| Run start / send / edit / retry / shared continue, composer queue, wake-ups | The route's `409` / `428`; nothing is created (a new conversation is refused before its title call) |
| Try it | Same codes, checked on the draft's own models |
| Scheduled fire | Recorded as failed in the task (`last_error = "provider_inactive: …"`) and in the fire ledger |
| Workflow run (manual or scheduled) | Same codes before the run row; a scheduled fire records `failed` with the code |
| Manual compaction | Refused before the compaction lock is taken |
| Titles, suggestions | Skipped (no call), never a failure — and never moved to another provider |
| `/rename` with no text (retitle) | Asked for explicitly: the route's `409` / `428` naming the main model's provider |
| Dictation, read-aloud, voice mode (hearing and speaking) | `409` / `428` naming `openai` |

A provider turned off **mid-leg** does not cut the leg; the next leg (a resume) checks again and fails the run with the reason.

---

## Phase 5 — Delivery per request

At every call site the bridge opens the keys of exactly the providers the call needs, from the **owner** of the run (never client input), at send time, and puts them in one header: `X-Provider-Credentials: {"<provider_id>": "<key>", …}`. `engine/account/providers/delivery.py::credentials_for` checks each provider active first; the store is asked to open nothing else (open reason `model_call`, with the run id).

| Site | Providers sent |
| --- | --- |
| Run `/stream` and every `/resume` leg (also trials, scheduled fires, wake-ups) | Every effective slot's provider, opened again for each leg |
| Manual compaction | The agent tree's providers (+ `model_overrides` in the context) |
| Titles, suggestions, `/rename` with no text | The provider of the conversation agent's **effective main model** alone (default + the user's `main` override; a custom server comes with its `X-Provider-Endpoints` entry); the spec travels as `model` in the body. agents builds that model and calls it at the lowest effort it lists (`none`, else `minimal`, else `low`; none of them → no effort), with a small output cap and `SIDE_CALL_TIMEOUT_SECONDS`. No key for it → `204`. There is no separate utility model |
| Dictation, read-aloud, voice mode (hearing and speaking) | `openai` only |
| Workflow run legs | The LLM nodes' providers of the pinned version |
| Async tasks (plan 41) | Over `POST /v1/internal/credentials`: `{"providers": {…}}` for a live task owned by that user — the active providers of its root run's agent tree; for a workflow run, its LLM nodes' |
| Embedding sweeper | The provider of the owner's chosen embedding model, on the **owner's** key, opened for that one `/embed` call |
| `search_past_conversations` (`POST /v1/internal/memory/search`), the bridge's message search | The provider of the user's chosen embedding model, to embed the query |
| rag_service `/retrieve/{collection}` | `openai` (per-request `OpenAIEmbeddings`; `428 provider_key_missing` without it). Nothing calls it today |

The key is never in a request body, the run config, the checkpoint, the Redis event log, a Try it draft, a task row or a log (pinned by `tests/dialogue_bridge/inference/test_provider_credentials.py`).

---

## Phase 6 — Embedding model

Conversation search runs on an embedding model the **bridge chooses** for the user, on their own key — there is no shared embedding model. The user may change it in **Settings → Personalization → Memory → Search model** (Settings → Providers has no embedding section). OpenAI, Google and admin endpoints can embed (`ProviderAdapter.build_embeddings`); Anthropic and xAI offer no embedding models. A user has **at most one** (`user_providers.embedding_model`, partial unique index `uq_user_providers_embedding_choice`), held on the row of the provider it belongs to. How vectors are made and searched: [conversation-embeddings](conversation-embeddings.md).

| Route | Shape |
| --- | --- |
| `GET /v1/providers/{uid}/embedding-model` | `{spec, provider, state, pendingMessages, providers: [{id, name, models: [{spec, name, dimensions, releaseDate}]}]}` — `providers` = the active providers offering embedding models, newest first |
| `PUT /v1/providers/{uid}/embedding-model` | `{spec}` (CSRF; owner-only; `provider_toggle` rate limit, 60/h; no fresh sign-in — it writes no key) → the same object as GET. The spec must be an offered embedding model of one of this user's **active** providers (`422 {code: "embedding_model_unavailable"}`); a provider that is not this user's (another user's custom server) is `404 provider_not_found`. The current model again is a no-op (nothing re-queued); another one re-queues exactly as an automatic switch (`embedding_model.choose`) |
| `state` | `unset`, `ready`, `provider_inactive`, `provider_broken`, `model_unavailable` |
| agents `POST /embed` (internal) | `{texts, model: <spec>}`, the key in `X-Provider-Credentials` (that provider only) → `{embeddings, model, dimensions}`; `428 provider_key_missing` without the key, `422 {code: "embedding_model_unsupported"}` for a spec that is not an embedding model of a provider that embeds, `401 provider_key_invalid` when the provider rejects the key. Client built per request, no env fallback |

**Chosen for you.** When a provider becomes active (a passed key save, or turning it on) and the user has no embedding model yet, the bridge picks one (`engine/account/embedding_model.py::auto_choose`): OpenAI → `openai:text-embedding-3-small` (the model the stored vectors were made with, so they are reused), Google → its newest offered embedding model; turning on another provider picks nothing. Only a model the user's key listed and the catalogue offers; never over a model the user already has.

**Its provider removed → the next one takes over.** Removing the provider that holds the model (`DELETE /v1/providers/{uid}/{provider}`, or deleting a custom server) goes through `embedding_model.remove_provider`: the choice goes with the row, then the next **active** provider that offers an embedding model gets it — OpenAI (`text-embedding-3-small`, else its newest), then Google (newest), then the rest of the user's list in order (admin endpoints, custom servers; newest). With none, search stays off (`state: unset`) until one turns on.

**Changed by the user.** The Search model row (`SearchModelRow.tsx`) feeds the shared `ModelPicker` with GET's `providers` (each model with its dimensions) and shows the current model — the automatic choice until the user picks another. A pick opens a confirmation ("Re-index your messages with …?"); only Confirm sends the PUT. Under it a status line only when there is something to know: "Indexing N messages…" (polled every 5 s while `pendingMessages` > 0), paused ("OpenAI is off — turn it on in Settings → Providers", key rejected, model no longer offered), or, with no option at all, "Turn on OpenAI or Google in Settings → Providers to choose one." (the picker disabled).

**Its provider off or broken → no switch.** Turning it off, or a rejected key, keeps the model: search pauses (`provider_inactive` / `provider_broken`) and resumes when the provider is back, so a quick off / on never re-indexes everything.

A new model resets `messages.embedding_checked_at` for that user's messages whose vector came from another model, so the sweeper re-embeds them in the background (`pendingMessages` counts them). Old vectors are replaced as the new ones arrive, and kept when search is left off.

---

## Phase 7 — Custom model servers

A user adds their own OpenAI-compatible server — vLLM, Ollama, LM Studio, OpenRouter, a company gateway — in **Settings → Providers → Custom servers**, from the list's last row, **Add a custom server** (plan 47 §3.12, decision 1): an `http://` or `https://` base URL on any port (over http the key travels unencrypted; the form says so), with an optional API key and name behind **+ API key** / **+ Name** (an unnamed server takes its URL's host as its name; Edit renames it). It becomes one more provider of **that user alone**, `endpoint:custom-<16 hex>`, with the lifecycle of Phase 1 (saved → tested with `GET {base}/models` → on / off / broken / removed), and its models join that user's pickers, grouped under the server's name.

```mermaid
sequenceDiagram
    participant UI as agentic_ui
    participant BR as dialogue_bridge
    participant AG as agents
    participant GW as mcp_gateway (Smokescreen)
    participant S as user's server

    UI->>BR: POST /v1/providers/{uid}/custom-servers {name, baseUrl, apiKey?}
    BR->>BR: URL shape check (http(s), any port, no creds, no link-local / metadata)
    BR->>BR: user_model_servers + user_providers (+ sealed key), one transaction
    BR->>AG: POST /providers/endpoint:custom-…/validate<br/>X-Provider-Credentials {id: key | ""}<br/>X-Provider-Endpoints {id: {base_url, egress: true, models: {}}}
    AG->>GW: CONNECT host:port (https) or proxied GET (http)
    GW->>S: GET {base}/models (TLS end to end)
    S-->>AG: model ids (+ vLLM max_model_len)
    AG-->>BR: {valid, reason, models, facts: {model: {context_window, context_source}}}
    alt reason = auth
        BR->>BR: rollback: no server, no row, no key
        BR-->>UI: 422 provider_key_rejected
    else ok / unreachable
        BR-->>UI: 201 provider (validated / configured)
    end
```

| Part | Where | What |
| --- | --- | --- |
| The server | `user_model_servers` (chat_db): `id` (`custom-<16 hex>`), `user_id` (cascade), `name` ≤ 48 (unique per user), `base_url`, `needs_key`, `models` (JSONB), timestamps | [database-schema.md](../architecture/database-schema.md#user_model_servers) |
| Its state | its `user_providers` row (`provider_id = endpoint:custom-…`), exactly like a built-in provider; always present (a custom server is never `not_configured`) | Phase 1 |
| Its key | plan 46 `user_secrets`, `purpose = llm_provider:endpoint:custom-…:api_key` | — |
| Limits | `CUSTOM_MODEL_SERVERS_MAX` (10) per user; add = the key-save limit (10/hour), edit and context window = the toggle limit (60/hour), remove = the remove limit (10/hour) | `core/settings.py` |

**Routes** (`/api/v1/providers/{uid}`; session, own user, CSRF on writes). The key, test and on/off routes of Phase 1 work with the server's provider id.

| Route | Shape | Fresh sign-in |
| --- | --- | --- |
| `POST /custom-servers` | `{name, baseUrl, apiKey?}` → `201` provider; `422 custom_server_url_invalid` (with the reason), `422 custom_server_name_taken`, `422 provider_key_rejected` (nothing stored), `409 custom_server_limit` | Only with `apiKey` |
| `PATCH /custom-servers/{serverId}` | `{name?, baseUrl?}` → provider. A new URL switches the server off and tests it again (`configured` → `validated`) | For a URL change when a key is saved (the key would follow it) |
| `PATCH /custom-servers/{serverId}/models` | `{model, contextWindow: 1024…10 000 000 \| null}` → provider; `422 custom_model_unknown` for a model the last test did not list | No |
| `DELETE /custom-servers/{serverId}` (or `DELETE /{endpoint:custom-…}`) | `204`; the server, its row and its key go | Yes |
| `GET /` | each custom server as `kind: "custom"` with `baseUrl`, `baseUrlHost` and `serverModels: [{id, contextWindow, contextSource: server \| models.dev \| user \| null}]`; after the platform's providers, oldest first | — |

**The URL check before saving** (`utils/public_url.py`, `normalize_server_url`): `http` or `https` on any port; no userinfo, query or fragment; the host is a public IP literal (private, loopback, link-local, CGNAT, multicast, reserved and unspecified ranges refused, IPv4-mapped IPv6 too) or a dotted DNS name that is not `localhost` / `*.localhost`, not single-label (Docker service names), not under `.internal`, `.local`, `.lan`, `.home.arpa` and similar, and whose last label is not numeric (`127.1`, `0x7f.1`). Stored canonical (lowercase host, the scheme's default port dropped, no trailing slash). The public-host rules above apply only when `custom_servers_allow_private` is off; it **defaults to on** (a settings default, not a compose flag), so private IPs, single-label and local names may be saved — link-local (the metadata service), multicast and unspecified addresses never. **The egress proxy is the real guard**: on Dennis its strict `smokescreen.yaml` refuses every private, loopback, link-local and CGNAT address at connect time, so a private server saved there is never reached (and Dennis cannot see a home LAN anyway). The local stack runs `mcp_gateway` with `smokescreen.local.yaml` (compose `command` + read-only mount), which allows the RFC 1918 ranges, so a laptop or LAN vLLM (`http://192.168.x.x:8000/v1`, `http://host.docker.internal:8000/v1`) works locally.

**Model facts.** The agents service's validate answer carries, for a custom server only, each listed model's window and its source: the server's own `max_model_len` (vLLM) → `server`; else a **models.dev match** by model id, then by its last `/` segment, under OpenAI, Anthropic, Google and xAI in that order (`openai/gpt-4o` on OpenRouter → `openai:gpt-4o`) → `models.dev`, which also brings reasoning, effort levels, tool calling, inputs and kind. They are stored on the server's row (at most 200 models), never in the platform's `model_catalog`. A model with no known window is **not offered** until the user types one in the row (`user_context_window`, kept across tests; a source's value wins). A model is offered to the chat pickers when its kind is `chat`, its window is known and it is not known to lack tool calling; to the embedding options when a models.dev match says `embedding`. Titles and suggestions run on a custom server only when it serves the agent's main model.

**Delivery — `X-Provider-Endpoints`.** Next to `X-Provider-Credentials` (`{"endpoint:custom-…": "<key>" | ""}`), every call that needs a custom server carries its definition, built by `engine/account/providers/delivery.py::credentials_for` from the **owner's** row at send time — never from client input, never logged, never in the run config, checkpoint, event log or task rows:

```json
{"endpoint:custom-0123456789abcdef": {
  "base_url": "https://llm.example.com/v1",
  "egress": true,
  "models": {"llama-3.3-70b": {"kind": "chat", "context_window": 131072}}
}}
```

`models` holds only the models the call runs (the run's effective slots, the compaction's, a workflow's LLM nodes, the embedding model), so the header stays well under the agents service's 16 KiB header limit; only offered models are ever sent. Async tasks get the same object as `endpoints` in the `POST /v1/internal/credentials` answer (every offered model: a body, not a header). Admin `LLM_ENDPOINTS` need no header (their definition is the env's, reached directly, `egress: false`).

**In the agents service** the endpoints ride on the request's `ProviderCredentials` (one contextvar). The header is refused with `422 provider_endpoints_invalid` (content never echoed) unless every id is `endpoint:custom-<16 hex>` and also in `X-Provider-Credentials`, `egress` is exactly `true`, the base URL is http or https (any port) with no userinfo, query or fragment (`check_endpoint_url`), and the bounds hold (16 servers, 200 models each, facts of `LlmEndpointModel`). `provider_adapter` finds a custom server only in the call's credentials; its `ChatOpenAI` / `OpenAIEmbeddings` get an async **and** a sync httpx client through `mcp_gateway` (`core/security/mcp_egress.py`: `proxy=MCP_GATEWAY_URL`, `trust_env=False`, no redirects, `endpoint=True`: the http(s) / any-port / no-userinfo hook on every request — MCP clients keep https / 443), and the validate list call uses the same client. Every endpoint model, admin or custom, is built with `stream_usage=True` (langchain-openai leaves it off for a custom base URL), so a streamed call reports its tokens. No proxy configured → no direct connection: validate answers `unreachable`, a model call fails with `endpoint_egress_unavailable` (`503` on `/embed`, a run error, a failed workflow step). `model_facts(spec)` for a custom spec merges the call's header facts with the models.dev match on every read, never cached and never stored, so context windows, compaction and efforts honour them.

---

## Provider capabilities — native web search

Deep Research (plan 06) searches with the user's web search MCP server when they have one; otherwise with the research model's provider's own web search, on the user's key. Which providers can is a capability of their adapter, `ProviderAdapter.native_web_search` (`agents/harness/models/providers/`), mirrored for the bridge's availability check in `engine/account/providers/offering.py` `NATIVE_WEB_SEARCH_PROVIDERS` (a test pins the two):

| Provider | Native search | Tool bound per search call | Citations used |
| --- | --- | --- | --- |
| OpenAI | yes | Responses API `{"type": "web_search"}`, `max_tool_calls: 1` | `url_citation` annotations (`url`, `title`, `start_index`, `end_index`) |
| Anthropic | yes | `{"type": "web_search_20250305", "name": "web_search", "max_uses": 1}` (basic search, no dynamic filtering) | `web_search_result_location` (`url`, `title`, `cited_text`) and `web_search_tool_result` pages |
| Google | no | — | Gemini `generateContent` grounding chunks carry a "URI reference" and a title, not the page URL |
| xAI | no | — | its `web_search` is on the Responses API; `langchain-xai` calls chat completions |
| Admin endpoints, custom servers | no | — | — |

The search costs the user's own provider usage (a search fee plus tokens), like every call on their key. See [deep-research § Gathering](deep-research.md).

## Sharp edges

- **428 vs 409.** `provider_key_missing` is answered only when nothing is active **and** none of the providers the call needs is even configured; a configured provider that is merely off is `provider_inactive` ("OpenAI is off"), which says what to turn on.
- **An unreachable test leaves the key off.** Replacing a key while the provider is unreachable stores it `configured` and switched off: an untested key is never on (the CHECK enforces it). Test, then turn it on.
- **Slots come from the agents service.** If `model-slots` cannot be read, the run is refused with `503` — the bridge never starts a run on a guess about which keys it needs.
- **`broken` needs the provider id.** A run error event marks a provider broken only when it carries `provider` (top level or in `value`).
- **No embedding model, no conversation search.** `search_past_conversations` answers `409 embedding_model_missing` ("Conversation search needs OpenAI or Google turned on in Settings → Providers.") until OpenAI or Google (or an embedding-capable server that then holds the model after a removal) gives the user one, and the sweeper leaves that user's messages unchecked; Personalization's "Reference chat history" cannot be switched on without a search model (aria-disabled, the reason in a tooltip and the hint, linking to Providers); already on, it stays on and says "Paused. …" with the reason.
- **A custom server is one user's.** Every query is scoped to the owner (`model_servers.server_row` filters on `user_id`); another user's id answers `404` on every route, and `credentials_for` for another user refuses it as not active before any key or URL is read.
- **Moving a keyed server needs the fresh sign-in**, because the saved key would be sent to the new host; the move also switches the server off until a test at the new URL passes.
- **A custom server needs the egress proxy.** With `MCP_GATEWAY_URL` empty in the agents service its tests answer `unreachable` and its models cannot run; there is never a direct connection to a user's URL.
- **The catalogue cache is per process** (`MODEL_CATALOG_CACHE_SECONDS`, 60 s): a model the daily refresh adds appears in the picker within that time.

---

## File map

| Concept | File |
| --- | --- |
| Lifecycle, delivery, daily check, export rows, purge | `magenticx/dialogue_bridge/engine/account/providers/` (one module per part: `offering`, `records`, `access`, `delivery`, `validation`, `lifecycle`, `views`, `daily_check`, `export`) |
| Custom servers: rows, ids, facts, wire shape / add, edit, context window, remove | `engine/account/model_servers.py` / `engine/account/custom_servers.py` |
| The URL shape check | `utils/public_url.py` |
| Picker rule, slots, overrides, run-start and save-time checks | `magenticx/dialogue_bridge/engine/agents/model_availability.py` |
| Routes | `router/account/providers.py` (`/v1/providers`), `router/agents/model_choice.py` (`/v1/agents/…/model`), `router/agents/catalog.py` (`/v1/catalog/models`) |
| Schemas | `schema/account/providers.py` |
| Tables | `core/database/models.py` (`UserProviderTable`, `UserAgentModelOverrideTable`, `UserModelServerTable`), migrations `0065_user_providers`, `0066_user_agent_model_overrides`, `0068_user_embedding_model`, `0069_user_model_servers` |
| Custom servers in agents: the header, the adapter, egress, per-call facts | `magenticx/agents/harness/models/credentials.py` (`X-Provider-Endpoints`, `CustomEndpoint`), `providers/__init__.py`, `providers/endpoint.py`, `catalog.py` (`dev_match`, `custom_validation_facts`), `core/security/mcp_egress.py` |
| Key test, embedding endpoint, adapters, catalogue (agents) | `magenticx/agents/router/providers.py` → `utils/providers.py` (`check_provider_key`), `router/embeddings.py` (`POST /embed`) → `utils/embeddings.py` (`embed_texts`), `harness/models/factory.py` (`build_embeddings`), `harness/models/providers/`, `harness/models/catalog.py` (`kind`, `dimensions`) |
| Settings | `core/settings.py` (`ProviderSettings`: `LLM_ENDPOINTS`, `PROVIDER_*`, `MODEL_CATALOG_CACHE_SECONDS`; the `PROVIDER_*` / `MODEL_SLOTS_*` rate limits) |
| Background credentials | `engine/inference/credentials.py`, `router/internal/credentials.py` |
| Side calls (titles, suggestions) in agents | `magenticx/agents/harness/models/side_calls.py` (`side_call_model_or_none`, `invoke_side_call`) |
| Search model (UI) | `features/settings/components/profile_parts/SearchModelRow.tsx`, `features/settings/hooks/useEmbeddingModel.ts`, `features/settings/lib/searchModel.ts`, `shared/lib/api/providers.ts` (`getEmbeddingModel`, `setEmbeddingModel`) |
| Tests | `tests/agentic_ui/personalization-search-model.test.tsx`, `tests/dialogue_bridge/account/test_custom_servers.py`, `tests/agents/test_custom_model_servers.py`, `tests/agentic_ui/custom-servers.test.tsx`, `tests/dialogue_bridge/account/test_providers.py`, `tests/dialogue_bridge/agents/test_model_availability.py`, `tests/dialogue_bridge/inference/test_provider_credentials.py` |
