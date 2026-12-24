# Service Startup — Minimum Requirements to Boot

This document answers one question per service: **what does it absolutely need in order to start?** It is the operational companion to [configuration.md](configuration.md) — where that doc is the exhaustive *"everything you can tune"* reference, this one is the short *"the boot fails without these"* list. Three of the services are FastAPI/uvicorn apps whose `core/settings.py` validates its inputs at import time (a missing required secret raises before the server ever binds a port), and whose FastAPI **lifespan** then connects to the data stores it cannot run without (fail-fast, so the container crash-loops until the dependency is reachable rather than serving in a broken state). The infrastructure services (Postgres, Redis, Chroma, nginx) start from image defaults plus a handful of command flags and the fail-closed TLS entrypoints. Everything a service needs at boot falls into one of the three gate types in the legend below; everything *else* it talks to is connected lazily and only degrades a feature, not the boot.

---

## Services Involved

```mermaid
flowchart LR
    NGINX["agentic_ui<br/>(nginx)"] -->|"upstream, per-request"| BFF["dialogue_bridge"]
    BFF -->|"alembic upgrade head<br/>BOOT (fail-fast)"| PG_CHAT[("chat_postgres<br/>chat_db")]
    BFF -->|"sign-in (OIDC)"| ENTRA[("identity providers<br/>(Microsoft Entra, Oracle on Dennis)")]
    BFF -->|"sign session JWTs<br/>(login / refresh)"| KMS[("cloud KMS<br/>(OCI KMS on Dennis)")]
    BFF -->|"streams, lazy"| REDIS[("redis")]
    BFF -->|"per-inference"| AGENTS["agents"]
    AGENTS -->|"checkpointer pool<br/>BOOT (fail-fast)"| PG_RT[("chat_postgres<br/>agent_runtime")]
    AGENTS -.->|"no caller today"| RAG["rag_service"]
    AGENTS -.->|"per-run, lazy, optional"| MCP["mcp_gateway<br/>(egress proxy)"]
    BFF -.->|"MCP test / OAuth, lazy"| MCP
    BFF -.->|"user secrets, lazy"| KMS
    RAG -->|"per-retrieval, lazy"| CHROMA[("vectordb")]
```

Note: in Swarm there is **no `depends_on` ordering** — every service may start in any order. Services that need a dependency at boot **fail fast and let Swarm restart them** until the dependency is up; they do not block-wait. So "X needs Y at boot" means "X crash-loops until Y is reachable," not "Swarm starts Y first."

---

## How to read the gate types

Each requirement below is tagged with how it blocks startup:

| Gate | Symbol | What happens if it's missing | When it fires |
| --- | --- | --- | --- |
| **Hard config gate** | 🔴 | A `model_validator` in `core/settings.py` raises. The process **never starts** — uvicorn doesn't bind. | At settings import (instant). |
| **Boot dependency** | 🟠 | The FastAPI lifespan tries to connect and **fails fast**; the container exits non-zero and Swarm restarts it on a loop. | During lifespan, before serving. |
| **Fail-closed transport** | 🔒 | An `entrypoint-*.sh` refuses to start the server because a cert/key/CA is missing or unreadable (`REQUIRE_TLS`/`REQUIRE_MTLS` default `true`). | Before the app process even launches. |
| **Lazy / runtime** | 🟢 | Boot succeeds; the dependency is only contacted when a request needs it. Its absence degrades **one feature**, not the service. | On first request that uses it. |

The "Configure via" column links to the exact section of [configuration.md](configuration.md).

---

## dialogue_bridge

The BFF has the largest boot surface — it is the only service that is both the session issuer (needs its identity providers configured and a signing key) and the schema owner (runs migrations).

| Requirement | Gate | Why it blocks startup | Configure via |
| --- | --- | --- | --- |
| `TRUSTED_PROXY_SECRET` | 🔴 | `_finalize_secrets` raises: *"Refusing to start without the edge-proxy shared secret."* | [Proxy trust & logging](configuration.md#proxy-trust--logging) |
| `INTERNAL_SERVICE_SECRET` | 🔴 | `_finalize_secrets` raises: *"Refusing to start without an internal-caller shared secret."* — and *"INTERNAL_SERVICE_SECRET must differ from TRUSTED_PROXY_SECRET."* if the two are equal. | [Proxy trust & logging](configuration.md#proxy-trust--logging) |
| `DATABASE_URL` | 🔴 | The field is `Field(...)` — **no default**. Pydantic raises at import if unset. (Password may come from `DATABASE_PASSWORD_FILE`.) | [Database](configuration.md#database-databasesettings) |
| Every listed identity provider's config | 🔴 | **Every environment.** OIDC sign-in is the only way in. Each id in `IDENTITY_PROVIDERS` (default `entra`) must be complete: `entra` needs `ENTRA_TENANT_ID` + `ENTRA_CLIENT_ID` + `ENTRA_CLIENT_SECRET`; `oidc` needs `OIDC_ISSUER` (https) + `OIDC_CLIENT_ID` + `OIDC_CLIENT_SECRET`; a named id (e.g. `okta`) the same as `OIDC_OKTA_*`. Without them the login page would show a button that leads nowhere, so `_finalize_secrets` refuses to start: *"Sign-in is the only way in, but IDENTITY_PROVIDERS=… is missing …. Refusing to start."* A malformed list (empty, more than 8, a duplicate, an id outside `^[a-z][a-z0-9_]{0,31}$`) or a non-https issuer is refused by `IdentitySettings` itself. | [Identity provider](configuration.md#identity-provider-identitysettings) |
| Session signing config | 🔴 | **Every environment.** `SESSION_SIGNING_BACKEND=oci` (the default) needs the KMS endpoint, key id, key versions and the signing principal's identity + API key; `azure` needs the versioned Key Vault key URLs in `SESSION_SIGNING_KEYS` and the `AZURE_*` principal (or a managed identity); `file` needs a private key and is refused outside `development`/`test`. The old value `kms` is refused. `SigningSettings` raises listing whatever is missing. | [Session signing](configuration.md#session-signing-signingsettings) |
| Signing public keys | 🔴 | `main.lifespan` builds the keyring **first**: every accepted kid needs a readable, RSA ≥ 2048-bit `<kid>.pem` in `SESSION_SIGNING_PUBLIC_KEYS_DIR`, or the container exits before migrations run. Reads files only — the **signing** key's KMS is not contacted at boot. | [Session signing](configuration.md#session-signing-signingsettings) |
| `SESSION_TOKEN_SECRET` | 🔴 | **Outside `development`/`test` only.** Raises if empty (dev auto-generates a random one). General-purpose HMAC key — DOCX-preview tokens + log-redaction fallback. | [Session & cookies](configuration.md#session--cookies-sessionsettings) |
| `chat_postgres` (`chat_db`) reachable | 🟠 | The lifespan runs `alembic upgrade head` in a subprocess **before serving** (unless `RUN_MIGRATIONS_ON_STARTUP=false`). If Postgres is down, migrations fail and boot aborts. | [App & lifecycle](configuration.md#app--lifecycle) |
| TLS cert/key (+ CA for mTLS) | 🔒 | `REQUIRE_TLS`/`REQUIRE_MTLS` default `true`; `entrypoint-tls.sh` refuses to start if the cert/key/CA is missing or unreadable. | [Deploy-time safety toggles](configuration.md#deploy-time-safety-toggles-cross-service) |
| JWT TTLs / CORS in range | 🔴 | Out-of-range `JWT_*_TTL_SECONDS` raise; `CORS_ALLOWED_ORIGINS` with `*` while credentials on raises; outside development/test, a non-`https` or loopback origin raises. Validated, not clamped. | [JWT](configuration.md#jwt-jwtsettings) · [CORS](configuration.md#cors-corssettings) |
| Unwrapping the `*_WRAPPED` keys (`SESSION_TOKEN_SECRET`, `LOG_REDACTION_SECRET`) | 🔴 | **Whenever a wrapped value is set (Dennis).** Settings decrypt it once with the key service (`KMS_BACKEND`). Unreachable: 5 attempts, about 60 s, then the process exits; refused or misconfigured: it exits at once. No fallback to the plain form. | [Encryption keys](configuration.md#encryption-keys-in-oci-kms-cross-service-plan-48) |
| **The signing HSM** (OCI KMS / Azure Key Vault) reachable | 🟢 | Not a boot gate. Without it, new logins and refreshes fail closed; existing sessions keep working (verification is offline). | [Session signing](configuration.md#session-signing-signingsettings) |
| **The identity provider** reachable | 🟢 | Not a boot gate. Without it nobody can start a new session; existing sessions and refreshes are unaffected (refresh never calls the IdP). The generic `oidc` provider fetches the discovery document and JWKS on first sign-in, not at boot. | [Identity provider](configuration.md#identity-provider-identitysettings) |
| **Redis** reachable | 🟢 | Connected lazily for the per-run event streams. Boot succeeds; inference streaming fails if Redis is down. | [Redis](configuration.md#redis-redissettings) |
| **agents** service reachable | 🟢 | Contacted per-inference only. | [Upstream, inference, rate limits](configuration.md#upstream-inference-rate-limits) |
| `USER_SECRETS_KMS_KEY_ID` | 🟢 | **Not** a boot gate, on purpose (sign-in must not depend on it). Unset, unreachable KMS, or the `file` KMS backend outside `development`/`test` (refused at use, logged `user_secrets_file_backend_refused`): every secret write or open fails closed with 503 `secrets_unavailable`, so MCP servers that need a key drop out of runs. Redis down also refuses every open (the open limits fail closed). | [User secrets](configuration.md#user-secrets-usersecretssettings) |
| `LLM_ENDPOINTS` well-formed | 🔴 | When set, must be a JSON list (or object) of endpoints with valid, unique ids, or settings raise. Unset: only the four built-in providers are offered. | [Model providers](configuration.md#model-providers-providersettings) |
| User model keys (plan 47) | 🟢 | Not a boot gate. A user with no **active** provider cannot run anything (`409` / `428` before a run starts; titles and suggestions are skipped); the bridge itself, sign-in and every non-model route work. KMS down → every model call answers 503 `secrets_unavailable`. | [Model providers](configuration.md#model-providers-providersettings) |
| **mcp_gateway** reachable | 🟢 | Not a boot gate. With `MCP_GATEWAY_URL` empty the bridge makes no remote MCP call at all (tests and OAuth answer 503 `mcp_unavailable`, servers are saved untested) and sends no `mcp_access` to the agents. With it set but the proxy down, a test reports `unreachable`. | [MCP servers](configuration.md#mcp-servers-mcpsettings) |

**Minimum to boot (prod):** `TRUSTED_PROXY_SECRET` + a different `INTERNAL_SERVICE_SECRET`, `DATABASE_URL` (+ DB password secret), the HSM signing config + its public key files, the identity providers' config, the wrapped keys and a reachable KMS to unwrap them, `APP_ENV=production`, a reachable `chat_db`, and valid TLS material. In **dev/test**, the hard gates are both proxy secrets, `DATABASE_URL` and a signing key (the `file` backend is allowed); session secrets auto-fallback and TLS entrypoints aren't used. `MCP_OAUTH_CLIENTS` (or its `_FILE`), when set, must be a JSON object, or settings raise; an empty client id in it only leaves that provider's connectors unavailable.

**Background loops** started in the lifespan after migrations (none blocks the boot; each never dies on an error and is stopped on shutdown):

| Loop | Module | What it does |
| --- | --- | --- |
| `run_user_secrets_maintenance` | `engine/account/user_secrets.py` | At boot and then daily: prunes `user_secret_usage` older than `USER_SECRETS_USAGE_RETENTION_DAYS`, and — only when `USER_SECRETS_KMS_KEY_ID` is set and an indexed `EXISTS` finds rows on an old `kms_key_version` label — re-wraps their data keys (`user_secrets_rewrap_progress`). Retries after 5 minutes on a KMS or database failure. |
| `run_mcp_sweep` | `engine/agents/mcp_sweep.py` | Every `MCP_SWEEP_INTERVAL_SECONDS` while MCP is on: refreshes OAuth tokens that expire soon and re-lists the tools of servers not checked for `MCP_TOOLS_RECHECK_HOURS`. |
| `run_provider_daily_check` | `engine/account/providers/daily_check.py` | Every `PROVIDER_CHECK_LOOP_SECONDS` (1 h): re-tests each **active** model provider not checked for `PROVIDER_CHECK_INTERVAL_HOURS` (24) through the agents service — a pass refreshes its model list, a rejected key marks it `broken`, an unreachable provider is only stamped (plan 47). |

On shutdown the bridge also waits up to 5 s for secret use-count writes still in flight (`drain_usage_writes`; `user_secret_usage_drain_timeout` if some are lost).

---

## agents

The LangGraph + DeepAgents runtime. Smaller config surface, but it has a **hard boot dependency on its own database** — the durable checkpointer.

| Requirement | Gate | Why it blocks startup | Configure via |
| --- | --- | --- | --- |
| `INTERNAL_SERVICE_SECRET` | 🔴 | `_require_proxy_secret` raises — same internal-caller gate as the other Python services. `TRUSTED_PROXY_SECRET` is not read. | [Proxy trust, logging & redaction](configuration.md#proxy-trust-logging--redaction) |
| Unwrapping the `*_WRAPPED` keys (`LANGGRAPH_AES_KEY`, `ASYNC_TASKS_LAUNCH_SECRET`, `LOG_REDACTION_SECRET`) | 🔴 | Same as the bridge: set (Dennis) means the key service must answer at boot, or the process exits. | [Encryption keys](configuration.md#encryption-keys-in-oci-kms-cross-service-plan-48) |
| `chat_postgres` (`agent_runtime`) reachable | 🟠 | The lifespan calls `_init_durable_checkpointer`, which opens the `AsyncPostgresSaver` psycopg pool and (by design) **fails fast and loud** if `agent_runtime` is unreachable, then runs `setup()` DDL when `AGENT_RUNTIME_SETUP_ON_STARTUP=true`. It no longer creates the DB: `setup` does (below), and until it has run the pool cannot connect. No checkpointer ⇒ no boot. | [Durable checkpointer](configuration.md#durable-checkpointer-checkpointersettings) |
| TLS cert/key (+ CA for mTLS) | 🔒 | `REQUIRE_TLS`/`REQUIRE_MTLS` default `true`; the entrypoint refuses to start without readable certs. The checkpointer URL also auto-appends `sslmode=verify-full` when `INTERNAL_CA_CERT_PATH` is set. | [Deploy-time safety toggles](configuration.md#deploy-time-safety-toggles-cross-service) |
| Model-provider key | — | **None exists** (plan 47): every run, title, suggestion, dictation, read-aloud, realtime and `/embed` call brings the user's own key in `X-Provider-Credentials` (absent → `428 provider_key_missing`), and each client is built per request. Nothing about models is read at boot; the model catalogue refresh needs no key. | [keys-and-providers.md](../flows/keys-and-providers.md) |
| **mcp_gateway** reachable | 🟢 | A service of the stack, never a start gate — and not contacted at all if `MCP_GATEWAY_URL` is empty (MCP off: no MCP connection is attempted, there is no direct route). When set, each run leg opens one session per server of its bundle through the proxy; a server (or the proxy) that is down or misses `MCP_CONNECT_TIMEOUT_SECONDS` costs the run those tools, never the run (`mcp_session_unavailable`). There are no built-in servers, so nothing MCP is fetched at start or for the tool catalog. | [App, MCP, traces](configuration.md#app-mcp-traces) |
| **sandbox_runner** reachable | 🟢 | An optional sibling project, never a start gate. It only decides whether `execute` works: with `SANDBOX_RUNNER_URL` empty the tool does not exist; with it set but the runner down, each `execute` call returns an error result and the run continues — there is no unsandboxed fallback. | [sandboxed-execution.md](../flows/sandboxed-execution.md) |

**Minimum to boot (prod):** `INTERNAL_SERVICE_SECRET`, a reachable `agent_runtime` DB already created by `setup` (+ its password secret), the wrapped keys and a reachable KMS, and valid TLS material. No model key is needed to boot: model calls run on the users' own keys (plan 47).

---

## rag_service

The generic retrieval backend — the smallest boot surface. Notably, it does **not** need the vector store up to start.

| Requirement | Gate | Why it blocks startup | Configure via |
| --- | --- | --- | --- |
| `INTERNAL_SERVICE_SECRET` | 🔴 | `_require_proxy_secret` raises — identical gate to the others. `TRUSTED_PROXY_SECRET` is not read. | [rag_service](configuration.md#rag_service) |
| Unwrapping `LOG_REDACTION_SECRET_WRAPPED` | 🔴 | Same as the bridge: set (Dennis) means the key service must answer at boot, or the process exits. | [Encryption keys](configuration.md#encryption-keys-in-oci-kms-cross-service-plan-48) |
| TLS cert/key (+ CA for mTLS) | 🔒 | `REQUIRE_TLS`/`REQUIRE_MTLS` default `true`. | [Deploy-time safety toggles](configuration.md#deploy-time-safety-toggles-cross-service) |
| Excel workbooks in `data/` | 🟠 | DuckDB tables are loaded from the `data/` workbooks at import (`core/database/duck_db.py`). A missing `data/`, or no readable workbook in it, fails the import; one unreadable workbook is skipped with a warning. `data/` is part of the image. | [rag_service](configuration.md#rag_service) |
| Model-provider key | — | **None exists** (plan 47): `/retrieve` builds its embeddings client per request from the caller's `openai` key in `X-Provider-Credentials` (absent → `428 provider_key_missing`); `/excel/*` needs no model. Nothing calls `/retrieve` today. | [rag_service](configuration.md#rag_service) |
| **vectordb** (Chroma) reachable | 🟢 | The Chroma `HttpClient` is created **per `/retrieve` request**, not at boot. rag_service starts fine with Chroma down; only retrieval calls fail. | [vectordb](configuration.md#vectordb-chromadbchroma063) |

**Minimum to boot:** `INTERNAL_SERVICE_SECRET`, one readable workbook in `data/` and, on Dennis, valid TLS material and OCI KMS (it unwraps the log-redaction key). Everything else is lazy, and no model key is needed.

---

## Infrastructure services

These have no `settings.py`; they boot from image env vars + command flags. Their "minimum" is mostly the secret they initialize from and the fail-closed TLS entrypoint.

| Service | Minimum to start | Notes |
| --- | --- | --- |
| **chat_postgres** | `POSTGRES_PASSWORD_FILE` (first-init only), `POSTGRES_DB=chat_db` | TLS via `entrypoint-postgres-tls.sh` (🔒 `REQUIRE_TLS`). The `agent_runtime` DB is created by `setup`, not by Postgres or the agents service. The password file only takes effect on **first** data-dir init. See [secrets.md](secrets.md). |
| **setup** (one-shot) | `chat_postgres` reachable as `admin`; `POSTGRES_PASSWORD`, `BRIDGE_DB_PASSWORD`, `AGENTS_DB_PASSWORD` (each `_FILE` or plain), all three non-empty and different; on Dennis the internal CA at `/tls/ca.crt` (`PGSSLMODE=verify-full`) | Not a server: it waits up to 2 min for `pg_isready`, creates `bridge_app` / `agents_app` and `agent_runtime`, sets ownership, rebuilds text indexes if the OS collation changed, exits 0. Any failure exits 1: locally the bridge and agents then never start (`service_completed_successfully`); on Dennis Swarm retries it (`on-failure`). See [deployment § Per-service DB roles](deployment.md#per-service-db-roles--setup-r1--r2). |
| **redis** | `/run/secrets/redis_password` | Configured purely by command flags; TLS is **hardwired** in the command (`--tls-port 6379`, plain port disabled) — no `REQUIRE_TLS` toggle. Ephemeral (`--save "" --appendonly no`). |
| **vectordb** | `vectorstore` volume mount | `IS_PERSISTENT=TRUE`, `PERSIST_DIRECTORY=/chroma/chroma`. No auth/TLS today (tracked in the security audit). |
| **agentic_ui (nginx)** | `BFF_BASE_URL`, `TRUSTED_PROXY_SECRET` (via the secret shim), TLS material | 🔒 `REQUIRE_TLS` via `entrypoint-nginx-tls.sh`; needs the CA to verify the bridge upstream. The `load-secrets-and-exec.sh` shim reads the proxy secret from `/run/secrets` into the env before `envsubst` renders the template. Never holds `INTERNAL_SERVICE_SECRET`. |
| **mcp_gateway** | Nothing: no dependencies, no secrets, no volumes, no env vars | Smokescreen starts from the baked-in `/etc/smokescreen.yaml` (an unknown field there stops it). Health is a static `/usr/local/bin/healthcheck` binary that TCP-connects to `:4750` (distroless, no shell), never an egress attempt. No TLS of its own: it only relays `CONNECT` tunnels whose TLS is end to end. |

---

## Fail-closed transport — the cross-cutting boot gate

The single most common "service won't boot" cause after secrets is TLS. The `magenticx/tls/entrypoint-*.sh` scripts default `REQUIRE_TLS=true` and `REQUIRE_MTLS=true`, and test **readability** (`-r`), so a cert that exists but is `root:600`-owned (unreadable by the UID-1000 container user) crash-loops the service instead of silently downgrading to plaintext. After copying or rotating any TLS file on the production VM, fix ownership/permissions (the `chown -R 1000:1000` + `chmod` recipe lives in the deployment guide) or the affected service will refuse to start. Local dev never runs these entrypoints, so it stays HTTP-only with no certs and no flags.

---

## Sharp Edges and Behavioral Notes

- **`INTERNAL_SERVICE_SECRET` is the universal gate.** All three Python services raise immediately without it, and the bridge also without `TRUSTED_PROXY_SECRET` or when the two are equal — the first thing to check when a service won't boot after a secret rename. On Dennis, `magenticx_internal_service_secret` must exist before the release that references it, or the stack deploy fails.
- **A shell variable overrides `.env`.** docker compose takes a Windows/shell environment variable over `magenticx/.env`; a stale `TRUSTED_PROXY_SECRET` in the shell equal to `INTERNAL_SERVICE_SECRET` makes the bridge refuse to start.
- **"Dev mode" relaxes three of the bridge's four hard gates.** With `APP_ENV` unset or `development`/`test`, `SESSION_TOKEN_SECRET` is not required (an auto-fallback kicks in), the dev file signer is allowed, and the TLS entrypoints aren't used — but both proxy secrets, `DATABASE_URL`, the identity provider's config and a signing key are *always* required. **Unset means `development`**, so the production compose sets `APP_ENV=production` explicitly; it went unset for a long time, silently disabling the production-only checks.
- **agents fails fast on its own DB, by design.** Unlike a lazily-connected store, the checkpointer is opened in the lifespan and the comment is explicit: *fail fast and loud if `agent_runtime` is unreachable.* This is intentional — a running agents service with no checkpointer would lose every conversation on the first turn, so it refuses to serve at all.
- **rag_service starts without Chroma; agents and the bridge start without `mcp_gateway`; the bridge starts without Redis and without `USER_SECRETS_KMS_KEY_ID`.** These are all 🟢 lazy — the service boots green and only the dependent feature fails. MCP goes further: it is optional, so a missing proxy does not even fail the run — the agent just runs without its MCP tools. The secrets store fails **closed**: no key id, no KMS or no Redis means 503 `secrets_unavailable`, never a cached value. Don't diagnose a down vectordb by looking at whether rag_service started; look at whether `/retrieve` calls fail.
- **KMS is a boot dependency on Dennis, not locally.** All three Python services unwrap their keys at start, and OCI answers only from `DenisPublicIP`, so a KMS outage or a new egress IP keeps a new task from starting while running ones carry on. Locally `KMS_BACKEND=file` never leaves the process.
- **Swarm ignores `depends_on`.** Boot order is not guaranteed. The whole design leans on fail-fast + restart loops: bring up Postgres and the dependent services stop crash-looping on their own. There is no orchestrated "wait for X."
- **Two databases, one instance.** The bridge migrates `chat_db`; agents owns `agent_runtime` on the *same* Postgres, each as its own role (`bridge_app`, `agents_app`), so both also need `setup` to have run once. Either can independently block its owner's boot. See [configuration.md → two databases, two settings](configuration.md#sharp-edges-and-behavioral-notes).
- **`*_FILE` unreadable is fail-loud; unset is a silent fallback** to the plain env var (what local `.env` relies on). A permission slip on a mounted secret raises at startup — it does not quietly skip.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| bridge start gates | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `_finalize_secrets` (`TRUSTED_PROXY_SECRET`, `INTERNAL_SERVICE_SECRET`, must-differ check, every listed identity provider, `SESSION_TOKEN_SECRET`, dev-signer refusal); `IdentitySettings` (`IDENTITY_PROVIDERS` list rules, https issuers) and `oidc_settings_for` (a named IdP's `OIDC_<ID>_*`); `SigningSettings` (signing config); `DatabaseSettings.url = Field(...)` |
| bridge migration lifespan | [magenticx/dialogue_bridge/main.py](../../magenticx/dialogue_bridge/main.py) | `lifespan` → `_run_alembic_upgrade`, `RUN_MIGRATIONS_ON_STARTUP`; `run_user_secrets_maintenance`, `run_mcp_sweep`, `drain_usage_writes` |
| secrets store fail-closed | [magenticx/dialogue_bridge/engine/account/user_secrets.py](../../magenticx/dialogue_bridge/engine/account/user_secrets.py) | `_key_id`, `_provider` (file backend refused outside dev/test), `OpenLimiter` |
| mcp_gateway image | [magenticx/mcp_gateway/Dockerfile](../../magenticx/mcp_gateway/Dockerfile) | Smokescreen build, `HEALTHCHECK`, `USER 65532` |
| agents proxy gate | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | `_require_proxy_secret` |
| agents checkpointer boot | [magenticx/agents/harness/checkpointer/bootstrap.py](../../magenticx/agents/harness/checkpointer/bootstrap.py) | `init_durable_checkpointer` (fail-fast), called from `main.py`'s lifespan |
| per-service DB roles + `agent_runtime` creation | [magenticx/setup/](../../magenticx/setup/) | `steps/10_db_roles.sh` (secrets, `pg_isready` wait), `sql/db_roles.sql` |
| collation rebuild after an OS glibc change | [magenticx/setup/steps/20_collation.sh](../../magenticx/setup/steps/20_collation.sh) | for each database whose `datcollversion` differs from the OS: `REINDEX DATABASE CONCURRENTLY`, then `REFRESH COLLATION VERSION`; a no-op otherwise |
| rag start gate | [magenticx/rag_service/core/settings.py](../../magenticx/rag_service/core/settings.py) | `_require_proxy_secret` |
| rag DuckDB load | [magenticx/rag_service/core/database/duck_db.py](../../magenticx/rag_service/core/database/duck_db.py) | `TABLES` loaded from `data/` at import |
| TLS fail-closed | [magenticx/tls/entrypoint-tls.sh](../../magenticx/tls/entrypoint-tls.sh) | `REQUIRE_TLS`, `REQUIRE_MTLS`, `-r` readability check |
| full tunable surface | [docs/architecture/configuration.md](configuration.md) | every env var, per service |
| secret delivery | [docs/architecture/secrets.md](secrets.md) | which var is backed by which secret |
