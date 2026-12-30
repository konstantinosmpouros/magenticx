# Conversation Embeddings & Semantic Search

Every message can be embedded into a vector so the platform can answer "which of this user's past messages are most relevant to *this* query?" — the foundation for cross-chat recall. Embeddings live in Postgres via **pgvector** (`message_embeddings`, one row per message). There is no shared embedding model and no platform key (plan 47): each user **has one embedding model, chosen by the bridge** from an active provider that can embed (OpenAI, Google, an admin endpoint or a custom server that lists one) — and changeable by the user in Settings → Personalization → Memory → **Search model** — and every vector of that user's messages is made with that model on that user's own key. The bridge never calls a provider itself: it asks the **agents** service (`POST /embed`), sending the model spec and the key of that one provider in `X-Provider-Credentials`. Generation happens entirely off the request path — a background **sweeper** in the bridge embeds, per owner, the messages it has not looked at yet. Retrieval embeds the query with the same user's model and compares only vectors of that same model.

---

## Services Involved

```mermaid
flowchart LR
    UI["agentic_ui<br/>Settings → Providers (keys)<br/>Personalization → Search model"] -->|"/v1/providers/{uid}/…<br/>GET / PUT embedding-model"| BR
    BR["dialogue_bridge<br/>(choice, sweeper,<br/>internal search)"] -->|"POST /embed (mTLS)<br/>{texts, model}<br/>+ X-Provider-Credentials"| AG["agents"]
    AG -->|"owner's key"| P["OpenAI · Google ·<br/>admin endpoint"]
    BR -->|"store / KNN<br/>(per model + dimension)"| PG[("chat_postgres<br/>pgvector")]
    AG -->|"search_past_conversations →<br/>POST /v1/internal/memory/search (mTLS)"| BR
```

The vectors are consumed by an **agent tool** (`search_past_conversations`), which deep agents get when the user opts in (`search_past_convs` preference, default off), so the model can pull up the user's relevant past messages mid-reasoning. The agents service reaches the bridge-owned index through an internal, browser-denied endpoint. Personalization's Memory card shows the model (**Search model** row: the shared model picker, the indexing status) and lets the user change it after a re-index confirmation; "Reference chat history" can be switched on only once there is a search model, and says "Paused. …" while it is on and the model cannot run.

---

## Embedding Sweep — Full Sequence

How a message goes from "just created" to "searchable". The sweeper is the only writer of `message_embeddings`.

```mermaid
sequenceDiagram
    participant SW as Bridge sweeper
    participant PG as Postgres (pgvector)
    participant ST as user_secrets (KMS)
    participant AG as Agents /embed
    participant P as Provider

    loop every active/idle tick
        SW->>PG: owners with a chosen model whose provider is active
        loop each owner
            SW->>PG: one batch of that owner's unchecked messages
            SW->>ST: open the owner's key (that provider, that one call)
            SW->>AG: POST /embed {texts, model: spec} + X-Provider-Credentials
            AG->>P: embed with the owner's key
            P-->>AG: vectors
            AG-->>SW: {embeddings, model, dimensions}
            SW->>PG: UPSERT (ON CONFLICT (message_id) DO UPDATE),<br/>mark the batch checked
        end
    end
```

---

## Phase 1 — The model, chosen by the bridge (or the user)

A user has **at most one** embedding model: `user_providers.embedding_model` (the spec), on the row of the provider it belongs to, with the partial unique index `uq_user_providers_embedding_choice` (`user_id WHERE embedding_model IS NOT NULL`, migration `0068_user_embedding_model`). The options are the user's **active** providers' models whose catalogue `kind` is `embedding` (not hidden by the admin), newest first; Anthropic and xAI offer none. The bridge picks it (`engine/account/embedding_model.py`), and the user may pick another of the options:

| When | What happens |
| --- | --- |
| OpenAI or Google turns on (key saved and passed, or switched on) and the user has no model | OpenAI → `openai:text-embedding-3-small` (its newest offered model if the key does not list that one); Google → its newest offered model (`auto_choose`). Other providers never choose one by themselves |
| The provider holding the model is **removed** (key + row deleted, or the custom server deleted) | The next active provider offering one takes over — OpenAI, Google, then the rest of the user's list (admin endpoints, custom servers) — and the user's messages are re-queued for it (`remove_provider`). With none, search is off (`unset`) |
| The user picks another option (Settings → Personalization → Memory, after the "Re-index your messages with …?" confirmation) | `PUT /v1/providers/{uid}/embedding-model {spec}` (`choose`): the same re-queue as a switch; the current model again changes nothing; a custom server of another user → `404`; an option no active provider of this user offers → `422 embedding_model_unavailable` |
| That provider is **turned off** or its key is rejected | Nothing switches: `state` becomes `provider_inactive` / `provider_broken` and search pauses until it is back, so a quick off / on never re-indexes |

| Key fact | Value / detail |
| --- | --- |
| Read | `GET /v1/providers/{uid}/embedding-model` → `{spec, provider, state, pendingMessages, providers: [{id, name, models: [{spec, name, dimensions, releaseDate}]}]}` — read by the Search model row |
| Write | `PUT /v1/providers/{uid}/embedding-model` `{spec}` → the same object; CSRF, owner-only, `provider_toggle` rate limit (the read: `provider_read`) |
| `state` | `unset` (no model: search off), `ready`, `provider_inactive`, `provider_broken`, `model_unavailable` (no longer offered) |
| Changing the model | Resets `messages.embedding_checked_at` to `NULL` for that user's messages whose stored vector came from another model; the sweeper re-embeds them in the background (`pendingMessages`) |
| Dimensions | From the catalogue (models.dev's `limit.output`, an override, an endpoint's declaration) or, when unknown, learned from the first vector |

---

## Phase 2 — Storage model

Each message gets its **own** vector, in a dedicated `message_embeddings` table rather than a column on `messages`, so the hot `messages` table stays lean and vectors can be replaced without touching message rows. Since migration `0067_embeddings_any_dimension` (hand-written) one table holds vectors of several models and lengths.

| Key fact | Value / detail |
| --- | --- |
| Table | `message_embeddings` (PK `message_id`, FK → `messages.id` CASCADE) |
| Vector type | `vector` without a fixed dimension, plus `dimensions` (integer, backfilled from `vector_dims`) |
| `model` | The full spec (`openai:text-embedding-3-small`, `google:…`, `endpoint:<id>:…`). `0067` backfilled the old rows to `openai:text-embedding-3-small`: kept, and still searchable for users whose model it is (OpenAI's default). Indexed (`ix_message_embeddings_model`) |
| HNSW indexes | Partial, on an expression cast: `ix_message_embeddings_hnsw_768` / `_1024` / `_1536` on `(embedding::vector(N)) vector_cosine_ops WHERE dimensions = N`; `ix_message_embeddings_hnsw_3072` on `(embedding::halfvec(3072)) halfvec_cosine_ops WHERE dimensions = 3072` (HNSW on `vector` stops at 2000) |
| Other dimensions | Searched exactly — still filtered by user and model, so the scan is small. A new common dimension = one more index migration |
| Extension | `vector` (image `pgvector/pgvector:pg16`); enabled by migration `0010` |

---

## Phase 3 — Generation (the sweeper)

Embeddings are produced by a background loop (`run_embedding_sweeper`) started in the bridge lifespan, **not** by hooks in the inference path. Each pass takes the owners who have a chosen model whose provider is `active`; for each, one batch of that owner's messages the sweeper has not looked at yet (`messages.embedding_checked_at IS NULL`, served newest-first by the partial index `ix_messages_embedding_pending`). The owner's key is opened from the secrets store for that one `/embed` call. The qualifying messages are embedded and upserted, and the **whole** batch is marked checked in the same transaction: embedded, or found not embeddable (private, empty, an error, a failed run — any old vector of such a message is deleted). A run still in flight is left for a later pass. The same mechanism handles fresh messages (seconds), the backfill, and a model change (the reset messages drain behind the fresh ones); a failed pass commits nothing and is retried next tick.

| Key fact | Value / detail |
| --- | --- |
| Whose messages | Owners with a chosen model and the provider `active`. Owners without a model, or with the provider off or broken, are **skipped** — their messages stay unchecked (not marked done) and are embedded once a model is ready |
| Eligibility | `content` non-null/non-empty · `is_error = false` · `streaming_status IS NULL OR = 'completed'` · conversation `is_private = false` |
| Ordering | `created_at DESC` — recent conversations become searchable first |
| Batch / cadence | `EMBEDDINGS_SWEEPER_BATCH_SIZE` (64) per owner · active `0.75s` / idle `8s` between passes |
| Write | `INSERT … ON CONFLICT (message_id) DO UPDATE` — a vector of the old model is replaced, so old rows disappear as they are replaced |
| Key rejected | A `401 provider_key_invalid` from `/embed` marks the provider `broken` ([keys-and-providers](keys-and-providers.md)); that owner is skipped until the key is replaced |
| Content cap | first `EMBEDDINGS_MAX_CHARS_PER_MESSAGE` (8000) chars per message |
| Disable switch | `EMBEDDINGS_ENABLED=false` → the loop is a no-op |

---

## Phase 4 — The embed endpoint (agents)

`POST /embed` (internal, `require_internal_caller`; the route in `router/embeddings.py`, the logic in `utils/embeddings.py::embed_texts`) embeds a batch with the model the caller names, on the key the caller sends. No shared key, no env fallback; the client is built per request (`build_embeddings` in `harness/models/factory.py`, through the provider's `ProviderAdapter.build_embeddings`). The first answer of a model whose dimensions no source stated records them in the catalogue (`record_embedding_dimensions`).

| Key fact | Value / detail |
| --- | --- |
| Request | `{"texts": [...], "model": "<spec>"}` (≤ 256 texts, ≤ 32,000 chars each), the key in `X-Provider-Credentials` (that provider only) |
| Response | `{"embeddings": [[...]], "model": "<spec>", "dimensions": n}` |
| No key | `428 provider_key_missing` |
| Not an embedding model | `422 {"code": "embedding_model_unsupported"}` — the spec is not an embedding model of a provider that embeds |
| Key rejected | `401 provider_key_invalid` |
| Custom server, no egress proxy | `503 endpoint_egress_unavailable` |
| Other provider failure, or a malformed answer | `502` / `503` |

---

## Phase 5 — Retrieval (the agent tool)

A deep agent can be given a built-in tool, **`search_past_conversations`**, so the model can recall the user's earlier context on demand. It is **opt-in**: attached only when the user enabled the `search_past_convs` preference (default off — see [user-preferences](user-preferences.md)), which the bridge threads into the run config as `context.search_past_convs`. When called, the tool POSTs to the bridge's internal `/v1/internal/memory/search`, which embeds the query with the **user's chosen model** on their key and compares only vectors of that model (`WHERE e.model = :spec`, with the dimension's index expression and predicate) over the user's non-private messages — returning the nearest **individual messages**, each with its conversation title, who said it, the message's created/updated dates, and a similarity score. The current conversation is excluded. (The sidebar's message search is a separate text match, `engine/conversations/search.py`, and does not use the vectors.)

The tool is built **per run**, closing over the current `user_id` + `conversation_id` (from the agent's `self.context`). That's safe because each request builds its own agent instance and compiled graph — nothing is shared across users. The bridge owns `chat_db`, so the agent reaches the index through this internal hop rather than touching the DB directly.

| Key fact | Value / detail |
| --- | --- |
| Tool | `search_past_conversations(query, limit=5)` — attached by `DeepAgent._builtin_tools()` → `build_auto_attach_tools` (`harness/tools/registry.py`) **only when** `context.search_past_convs` is true |
| Endpoint | `POST /v1/internal/memory/search` (auth: `require_internal_caller` — internal proxy secret + **denied at nginx**) |
| No model | `409 {"code": "embedding_model_missing", "message": "Conversation search needs OpenAI or Google turned on in Settings → Providers."}`; the tool returns "Searching past conversations is off for this user: " + that message to the model |
| Provider off / broken | The usual `409 provider_inactive` / `provider_key_invalid` (`428 provider_key_missing` without a key); the tool relays any 409 / 428 the same way |
| Embedding call failed | `503` |
| Max results | `EMBEDDINGS_TOOL_MAX_LIMIT` (20); per-message content capped at `EMBEDDINGS_TOOL_MESSAGE_MAX_CHARS` (800) |
| Scope | `conversations.user_id = run user AND is_private = false AND conversation_id <> current AND e.model = <user's spec> AND e.dimensions = <query's length>` (enforced in SQL) |
| Result shape | `MemoryMessageMatch` — `messageId`, `conversationId`, `conversationTitle`, `sender`, `content`, `score`, `createdAt`, `updatedAt`. The model reads each match's `conversationId` too, on a line of its own the chat does not show, to link the conversation (`/c/<id>`) |

---

## Sharp Edges and Behavioral Notes

- **No model, no search — and no indexing.** Until a provider that can embed gives the user a model, their messages stay unchecked and search answers `409 embedding_model_missing`. Nothing is lost: the model chosen later embeds the whole backlog.
- **Removal switches, off does not.** Removing the model's provider moves search to the next provider that can embed and re-indexes; turning it off only pauses search, so switching a provider off and on costs nothing.
- **Vectors of different models never meet.** Search filters on `model = <spec>`; a vector of another model (even of the same length) is never compared. After a model change, results come back only as the sweeper re-embeds — `pendingMessages` shows how far it is.
- **The model change resets only what differs.** Messages whose vector already came from the new model keep it; the rest are reset and replaced in place (upsert), so the table never holds two vectors for one message.
- **The index is chosen by the query's shape.** Each HNSW index is partial on `dimensions = N` over a cast expression; a search must use the same cast and predicate or Postgres falls back to an exact scan. Dimensions outside 768/1024/1536/3072 always scan exactly (bounded by user + model).
- **The owner's key, never the caller's.** The sweeper opens the key of the message owner, for one call; a key rejected there marks the provider broken just as a run would.
- **The internal endpoint is fenced two ways.** `require_internal_caller` demands `INTERNAL_SERVICE_SECRET`, which nginx never holds, and `/api/v1/internal/` is **also returned 404 at the nginx edge**. Removing the nginx deny would re-open an IDOR (any browser could pass any `user_id`).
- **Reverse hop.** This is the one `agents → bridge` call (every other HTTP hop runs the other way). It reuses the agents service's internal mTLS client cert + `INTERNAL_SERVICE_SECRET`. `DIALOGUE_BRIDGE_URL` must point at the bridge (`https://dialogue_bridge:8002` in prod, `http://` locally).
- **Per-run tool binding.** `search_past_conversations` captures `user_id` at build time, relying on agent instances + graphs being per-request (`router/inference.py` → `definition.build(config=req.config)`). If graph caching is ever made cross-request, read `user_id` from `get_context()` instead.
- **Private conversations are excluded twice.** The sweeper never embeds a private conversation's messages, and the search filters `is_private = false` again.
- **Embeddings lag, by design.** A new message is searchable within a sweep tick (seconds), not instantly; nothing a user does ever waits for an embedding.
- **Vectors are bound as text + `CAST(... AS vector)`.** The bridge never reads raw vectors back into Python, so it avoids the asyncpg `register_vector` codec; vectors are sent as `'[…]'` literals and cast in SQL.
- **Postgres image is load-bearing.** pgvector requires `pgvector/pgvector:pg16`; on a stock `postgres:16.x` image `CREATE EXTENSION vector` fails and the bridge won't boot. `halfvec` needs pgvector ≥ 0.7.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Embed endpoint | [magenticx/agents/router/embeddings.py](../../magenticx/agents/router/embeddings.py), [magenticx/agents/utils/embeddings.py](../../magenticx/agents/utils/embeddings.py) | `POST /embed`; `embed_texts` (the logic and every error answer) |
| Embed request/response schema | [magenticx/agents/schema/embeddings.py](../../magenticx/agents/schema/embeddings.py) | `EmbedRequest`, `EmbedResponse`, `EMBED_MAX_TEXTS`, `EMBED_MAX_CHARS` |
| Embedding clients | [magenticx/agents/harness/models/factory.py](../../magenticx/agents/harness/models/factory.py), [magenticx/agents/harness/models/providers/](../../magenticx/agents/harness/models/providers/) | `build_embeddings`, `ProviderAdapter.build_embeddings` (OpenAI, Google, endpoint) |
| Per-request key | [magenticx/agents/harness/models/credentials.py](../../magenticx/agents/harness/models/credentials.py) | `X-Provider-Credentials` |
| Catalogue `kind` / `dimensions` | [magenticx/agents/harness/models/catalog.py](../../magenticx/agents/harness/models/catalog.py) | `model_catalog`, `record_embedding_dimensions` |
| Agent memory tool | [magenticx/agents/harness/tools/memory_search/tool.py](../../magenticx/agents/harness/tools/memory_search/tool.py) | `build_memory_search_tool`, `search_past_conversations` |
| Tool injection into deep agents | [magenticx/agents/harness/abstractions/deep_agent/tools.py](../../magenticx/agents/harness/abstractions/deep_agent/tools.py), [magenticx/agents/harness/tools/registry.py](../../magenticx/agents/harness/tools/registry.py) | `DeepAgent._builtin_tools`, `build_auto_attach_tools` |
| Sweeper + message search + agents client | [magenticx/dialogue_bridge/engine/conversations/embeddings.py](../../magenticx/dialogue_bridge/engine/conversations/embeddings.py) | `run_embedding_sweeper`, `search_user_messages`, `embed_texts` |
| The user's model | [magenticx/dialogue_bridge/engine/account/embedding_model.py](../../magenticx/dialogue_bridge/engine/account/embedding_model.py), [magenticx/dialogue_bridge/router/account/providers.py](../../magenticx/dialogue_bridge/router/account/providers.py) | `auto_choose`, `remove_provider`, `choose`, `GET` / `PUT /v1/providers/{uid}/embedding-model` |
| The Search model row (UI) | [magenticx/agentic_ui/src/features/settings/components/profile_parts/SearchModelRow.tsx](../../magenticx/agentic_ui/src/features/settings/components/profile_parts/SearchModelRow.tsx), [features/settings/hooks/useEmbeddingModel.ts](../../magenticx/agentic_ui/src/features/settings/hooks/useEmbeddingModel.ts), [features/settings/lib/searchModel.ts](../../magenticx/agentic_ui/src/features/settings/lib/searchModel.ts) | `SearchModelRow`, `useEmbeddingModel`, `searchModelLine`, `historySwitchBlock` |
| ORM models | [magenticx/dialogue_bridge/core/database/models.py](../../magenticx/dialogue_bridge/core/database/models.py) | `MessageEmbeddingTable`, `UserProviderTable.embedding_model` |
| Migrations | [magenticx/dialogue_bridge/core/database/migrations/versions/](../../magenticx/dialogue_bridge/core/database/migrations/versions/) | `0010_message_embeddings`, `0031_message_embedding_checked` (the queue), `0067_embeddings_any_dimension`, `0068_user_embedding_model` |
| Internal search endpoint | [magenticx/dialogue_bridge/router/internal/memory.py](../../magenticx/dialogue_bridge/router/internal/memory.py) | `POST /v1/internal/memory/search` |
| Internal-caller guard | [magenticx/dialogue_bridge/core/security/internal_trust.py](../../magenticx/dialogue_bridge/core/security/internal_trust.py) | `require_internal_caller` |
| nginx edge deny | [magenticx/agentic_ui/nginx.conf.template](../../magenticx/agentic_ui/nginx.conf.template) | `location ^~ /api/v1/internal/` |
| Pipeline config (bridge) | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `EmbeddingsSettings`, `HttpTimeoutSettings.embeddings_timeout` |
| Sweeper lifecycle | [magenticx/dialogue_bridge/main.py](../../magenticx/dialogue_bridge/main.py) | lifespan: `run_embedding_sweeper` start/stop |
| Request / result schemas | [magenticx/dialogue_bridge/schema/internal/memory.py](../../magenticx/dialogue_bridge/schema/internal/memory.py) | `MemorySearchRequest`, `MemoryMessageMatch` |
