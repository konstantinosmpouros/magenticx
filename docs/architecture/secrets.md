# Secrets — What Each One Is and Where It Belongs

Every sensitive value the production stack needs is delivered as a **file**, never as a plaintext environment variable in the compose YAML or the Portainer "Environment variables" dropdown. The core stack uses **Docker Swarm secrets** (namespaced `magenticx_*`, mounted read-only at `/run/secrets/<alias>` on a tmpfs); the plain-Compose sandbox sibling uses **bind-mounted files**; the session-signing private key is **never delivered at all** — it lives in an OCI KMS HSM; and since plan 48 every encryption and MAC key arrives only as **KMS ciphertext** in the compose env, unwrapped once at boot ([§ Encryption keys in OCI KMS](#encryption-keys-in-oci-kms-plan-48)). The credentials **users** hand the platform (an MCP server's token, OAuth tokens, their model-provider keys) are a different kind of secret: they live in `chat_db`, each envelope-encrypted under its own KMS data key ([§ The per-user secrets store](#the-per-user-secrets-store-plan-46)). This document is the authoritative inventory of every secret across `docker-compose-denis.yaml` and the Dennis composes of the sibling projects ([monitoring](https://github.com/konstantinosmpouros/monitoring), [sandbox](https://github.com/konstantinosmpouros/sandbox)) — what it is, which services consume it, and what breaks without it. It does **not** contain any secret values; those live only in Portainer's Secrets tab, OCI, Microsoft Entra, GitHub environment secrets, or the operator's offline notes.

---

## Services Involved

```mermaid
flowchart LR
    Portainer["Portainer<br/>Secrets tab"] -->|"Swarm secret<br/>(magenticx_*)"| Tmpfs["/run/secrets/<alias><br/>(tmpfs, ro)"]
    Tmpfs -->|"<NAME>_FILE env<br/>→ _resolve_file_backed_secret()"| Py["dialogue_bridge<br/>agents<br/>rag_service"]
    Tmpfs -->|"load-secrets-and-exec.sh<br/>(file → env var)"| Nginx["agentic_ui (nginx)"]
    SbFile["/opt/sandbox/secrets/<br/>(bind mount)"] --> Sb["sandbox_runner<br/>(sibling repo)"]
    KMS["OCI KMS<br/>(HSM signing key)"] -->|"Sign(digest)<br/>API key scoped to Dennis"| Py
    Compose["compose env<br/>&lt;NAME&gt;_WRAPPED<br/>(KMS ciphertext)"] -->|"Decrypt once at boot"| KMSEnc["OCI KMS<br/>(HSM AES keys)"]
    KMSEnc -->|"plaintext key, in memory only<br/>API key scoped to Dennis"| Py
    Rows[("chat_db user_secrets<br/>wrapped DEK + ciphertext")] -->|"per call: Decrypt(DEK)<br/>DenisUserSecretsKey"| KMSEnc
```

---

## How a secret reaches a service

These are the delivery paths; a single service may use more than one.

| Mechanism | Used by | How it works |
| --- | --- | --- |
| **Swarm secret → `*_FILE` env** | the three Python services | The compose `secrets:` list mounts `/run/secrets/<alias>`. A `<NAME>_FILE` env var points at that path; `_resolve_file_backed_secret()` in each `core/settings.py` reads the file, strips it, and feeds the value into a Pydantic `SecretStr`. If `*_FILE` is unset it falls back to the plain env var (this is what local `.env` dev uses). |
| **Swarm secret → env via shim** | `agentic_ui` (nginx) | nginx's `envsubst` can only read env vars, not files. `load-secrets-and-exec.sh` reads `/run/secrets/trusted_proxy_secret` into `$TRUSTED_PROXY_SECRET`, then exec's the TLS entrypoint. The UI gets no other secret. |
| **Swarm secret → file path in config** | `chat_postgres`, `setup`, `redis`, `grafana`, `alertmanager` | The service's own config consumes the file directly: Postgres `POSTGRES_PASSWORD_FILE`, the `setup` job's `steps/10_db_roles.sh` (`POSTGRES_PASSWORD_FILE`, `BRIDGE_DB_PASSWORD_FILE`, `AGENTS_DB_PASSWORD_FILE`, handed to psql through its own environment, never a command line), Redis `$(cat /run/secrets/redis_password)` in its command, Grafana `GF_SECURITY_ADMIN_USER__FILE` / `GF_SECURITY_ADMIN_PASSWORD__FILE`, Alertmanager `password_file:` in `alertmanager.yml`. |
| **Bind-mounted file** | `sandbox_runner` | Plain `docker compose` (not Swarm), so it can't use Swarm secrets; the runner reads copies of two magenticx secrets from `/opt/sandbox/secrets/`. |
| **Key held in an HSM (never delivered)** | `dialogue_bridge` | The session-JWT signing key lives in OCI KMS (`SESSION_SIGNING_BACKEND=oci`; Azure Key Vault with `azure`) and is **never delivered to any service**. The bridge holds only an API key (Swarm secret) permitted to request signatures over a digest, from Dennis only. |
| **KMS-wrapped key in the compose env** | the three Python services | `<NAME>_WRAPPED` holds KMS ciphertext (not a secret). `core/vendors/keys/` decrypts it once at boot with the service's own OCI API key (a Swarm secret) and keeps the plaintext in process memory. Parked refresh tokens go further: one KMS data key per token, no key in the bridge at all. See [§ Encryption keys in OCI KMS](#encryption-keys-in-oci-kms-plan-48). |
| **Per-user secret in `chat_db`** (plan 46) | `dialogue_bridge` (then, per run, `agents`) | A value a **user** saved: envelope-encrypted under its own KMS data key in `user_secrets`, opened by the bridge for one outgoing call, and passed to `agents` only inside one run's request body. See [§ The per-user secrets store](#the-per-user-secrets-store-plan-46). |

The in-container **alias** (e.g. `redis_password`) is intentionally fixed so application code never changes when the external Swarm name is bumped during rotation.

---

## Core stack secrets — `docker-compose-denis.yaml`

Thirteen Swarm secrets, declared at the bottom of the compose with `external: true` and a `magenticx_`-prefixed `name:` (the two Langfuse keys keep their sibling's names). The alias column is both the `secrets:` entry name and the `/run/secrets/<alias>` path. None of them is an encryption key: since plan 48 those arrive only as KMS ciphertext ([§ Encryption keys in OCI KMS](#encryption-keys-in-oci-kms-plan-48)). None is a model-provider key either: `magenticx_openai_api_key` (once mounted in `agents` and `rag_service` as `OPENAI_API_KEY_FILE`) was **retired by plan 47** — every model, embedding and retrieval call runs on the user's own key ([§ Model-provider keys](#model-provider-keys-plan-47)). The owner deletes it in Portainer after the release is live and revokes it at OpenAI ([deployment § Plan 47 release](deployment.md#plan-47-release--model-providers-and-per-user-keys)); `tests/dialogue_bridge/test_provider_keys_compose.py` fails if it comes back.

| External Swarm name | Alias / path | Resolved via | Consumed by | Purpose / functionality |
| --- | --- | --- | --- | --- |
| `magenticx_trusted_proxy_secret` | `trusted_proxy_secret` | `TRUSTED_PROXY_SECRET_FILE` (bridge); shim (nginx) | `dialogue_bridge`, `agentic_ui` | Edge-proxy marker: the UI's nginx injects it as `X-Internal-Proxy-Secret` on every browser request. The bridge uses it only to trust the forwarded client IP (`is_trusted_proxy_request` → `resolve_client_ip`); it authorizes nothing. The bridge refuses to start without it. |
| `magenticx_internal_service_secret` | `internal_service_secret` | `INTERNAL_SERVICE_SECRET_FILE` | `rag_service`, `agents`, `dialogue_bridge` | The credential between services, in the same `X-Internal-Proxy-Secret` header. `require_internal_caller` validates it on every internal hop; `internal_service_headers()` sends it. Not the base of the async-task launch-token key on Dennis: that key is its own KMS-wrapped value (`ASYNC_TASKS_LAUNCH_SECRET_WRAPPED`), and it alone signs and verifies. A key derived from this secret is used only where no launch secret is set at all (local dev). Never given to `agentic_ui`. **Must differ from `magenticx_trusted_proxy_secret`. Missing it = 403 on all internal calls, and the Python services refuse to start.** Must exist **before** the release that references it, or the stack deploy fails. |
| `magenticx_redis_password` | `redis_password` | `REDIS_PASSWORD_FILE` (bridge, agents); `cat` in command (redis) | `dialogue_bridge`, `agents`, `redis` | Redis AUTH password. Redis holds the per-run inference event-log streams and the background-task streams; the bridge and agents read/write them over `rediss://`. |
| `magenticx_postgres_password` | `postgres_password` | `POSTGRES_PASSWORD_FILE` | `chat_postgres`, `setup` | Password for the `admin` Postgres superuser. `setup` uses it to create the per-service roles below; no application service holds it ([deployment § Per-service DB roles](deployment.md#per-service-db-roles--setup-r1--r2)). |
| `magenticx_bridge_db_password` | `bridge_db_password` | `BRIDGE_DB_PASSWORD_FILE` (setup); `DATABASE_PASSWORD_FILE` (bridge) | `setup`, `dialogue_bridge` | Password of `bridge_app`, the bridge's own Postgres role: owner of `chat_db` only, not a superuser, cannot connect to `agent_runtime`. Spliced into the password-less `DATABASE_URL` at settings load. `setup` re-syncs it on every run. Random hex (`openssl rand -hex 24`), different from the other two Postgres passwords (`setup` exits 1 if any two match). |
| `magenticx_agents_db_password` | `agents_db_password` | `AGENTS_DB_PASSWORD_FILE` (setup); `AGENT_RUNTIME_DATABASE_PASSWORD_FILE` (agents) | `setup`, `agents` | Password of `agents_app`, the agents' own Postgres role: owner of `agent_runtime` only, not a superuser, cannot connect to `chat_db`. Same rules as `magenticx_bridge_db_password`. |
| `langfuse_public_key` | `langfuse_public_key` | `LANGFUSE_PUBLIC_KEY_FILE` | `agents` | Public key of the Langfuse project `magenticx` (agent traces). Copy of `/opt/langfuse/secrets/init_project_public_key`. Must exist **before** the release that references it, or the stack deploy fails. |
| `langfuse_secret_key` | `langfuse_secret_key` | `LANGFUSE_SECRET_KEY_FILE` | `agents` | Secret key of the same project: with it, a caller on the `langfuse` network can write traces into that project. Copy of `/opt/langfuse/secrets/init_project_secret_key`. Rotate with new keys in Langfuse → Project settings → API keys, a versioned Swarm name, and a release. |
| `magenticx_oci_signer_key` | `oci_signer_key` | `OCI_API_PRIVATE_KEY_FILE` | `dialogue_bridge` | API private key of the dedicated OCI principal whose **only** permission is `use keys` on the session-signing HSM key, **and only from Dennis** (IAM network-source condition). It cannot read, export or rotate the key — only request a signature over a digest. OCI API keys carry no expiry date; rotate it on any suspected leak (see below). Without it, new logins and refreshes stop. Since plan 48 the same principal also wraps and unwraps the bridge's encryption keys (policy `DenisBridgeKeysPolicy`), so without it the bridge cannot boot either. |
| `magenticx_agents_oci_key` | `agents_oci_key` | `OCI_API_PRIVATE_KEY_FILE` | `agents` | API private key of OCI principal `DenisAgentsKeyUser` (plan 48): **Decrypt only**, with `DenisAgentRuntimeKey` and `DenisLogRedactionKey`, only from Dennis. Unwraps the agents' keys at boot; without it `agents` cannot start once a `*_WRAPPED` value is set. |
| `magenticx_rag_oci_key` | `rag_oci_key` | `OCI_API_PRIVATE_KEY_FILE` | `rag_service` | API private key of OCI principal `DenisRagKeyUser` (plan 48): **Decrypt only**, with `DenisLogRedactionKey`, only from Dennis. Unwraps the log-redaction key at boot. |
| `magenticx_oracle_client_secret` | `oracle_client_secret` | `OIDC_ORACLE_CLIENT_SECRET_FILE` | `dialogue_bridge` | Client secret of the OCI Identity Domains app `mAgenticX` (domain "Default"), the second sign-in button. Created 2026-12-21. OCI client secrets do not expire; regenerate it in the app and recreate the Swarm secret under a versioned name to rotate. |
| `magenticx_entra_client_secret_2027` | `entra_client_secret` | `ENTRA_CLIENT_SECRET_FILE` | `dialogue_bridge` | Microsoft Entra app-registration **client secret** for the OIDC relying-party (auth-code + PKCE) sign-in — **the only way into the platform**. The bridge refuses to start without it. **Expires on a calendar date: record it below and rotate before it lapses**, or nobody can sign in. |

**`magenticx_mcp_oauth_clients` → `/run/secrets/mcp_oauth_clients`, `MCP_OAUTH_CLIENTS_FILE`** (bridge). Our own OAuth apps at the connector providers that issue no client by themselves (Google, Slack): a JSON object `{"google": {"client_id": "…", "client_secret": "…"}, "slack": {…}}`, read by `McpSettings.oauth_clients` (`MCP_OAUTH_CLIENTS` or its `_FILE`; anything but a JSON object refuses the boot). On Dennis it is a Swarm secret mounted in `dialogue_bridge` only, with the Google app alone; Slack stays under "Coming later" there until its app is added. Locally the compose builds the same JSON from `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` in `magenticx/.env`. These are the platform's credentials, not a user's: the tokens each user's sign-in returns are rows of [the per-user secrets store](#the-per-user-secrets-store-plan-46). Setup: [connectors.md](../flows/connectors.md#setting-up-the-google-app).

> `dialogue_bridge`, `agents`, and `rag_service` **refuse to start** without `internal_service_secret`; the bridge also requires `trusted_proxy_secret` and refuses to start if the two are equal. Outside `development`/`test`, the bridge additionally requires a session HMAC key (on Dennis `SESSION_TOKEN_SECRET_WRAPPED`). In **every** environment it requires the config of every identity provider listed in `IDENTITY_PROVIDERS` (on Dennis Entra and Oracle: `entra_client_secret` + tenant/client ids, and `oracle_client_secret`; a generic OIDC IdP's client secret is `OIDC_CLIENT_SECRET(_FILE)` or `OIDC_<ID>_CLIENT_SECRET(_FILE)`) and the session-signing config (`oci_signer_key` + the KMS settings, or the local-dev file key). Any service with a `<NAME>_WRAPPED` value set **refuses to start** if it cannot unwrap it (no OCI config, KMS refused, or still unreachable after the retries) — it never falls back to the plaintext file in that case.

---

## Encryption keys in OCI KMS (plan 48)

Before plan 48 every encryption and MAC key was a plaintext Swarm secret, so a copy of the file plus a database dump, a backup or a Redis dump decrypted everything offline. Now the master keys are AES-256 keys in OCI KMS HSMs that never leave them. A service holds only KMS ciphertext and an OCI API key that may use **its own** keys, **only from Dennis**. Every unwrap is in OCI Audit, and disabling a key or a policy is a kill switch.

**Release state:** complete since R2 (`dialogue_bridge` v2.20.29, `agents` v1.23.33, `rag_service` v1.4.6). On Dennis every encryption and MAC key exists only as KMS ciphertext in the compose env; no plaintext key secret or `*_FILE` key env is mounted, and `tests/dialogue_bridge/core/test_kms_compose.py` fails if one comes back. Release record: [deployment.md § One-time: encryption keys in OCI KMS](deployment.md#one-time-encryption-keys-in-oci-kms-plan-48).

### How a wrapped key reaches a service

| Step | What happens |
| --- | --- |
| Resolution order | `<NAME>_WRAPPED` (KMS ciphertext) → `<NAME>_FILE` → `<NAME>`. The first one set wins. Dennis sets only `<NAME>_WRAPPED`; the other two forms are for local dev. |
| Backend | `KMS_BACKEND=oci` on Dennis (OCI SDK, the service's `OCI_*` settings and API key). `KMS_BACKEND=file` locally: AES-256-GCM under `KMS_DEV_KEY` from `.env`, same format and AAD rules. `file` never reaches KMS. `KMS_BACKEND=azure` is the alternative cloud: Azure Key Vault / Managed HSM as an envelope — a fresh data key per payload, AES-256-GCM locally with the purpose as AAD, and Key Vault wraps only the data key (`RSA-OAEP-256`); `<NAME>_KMS_KEY_ID` is then the versioned key URL and the principal is `AZURE_*` (or a managed identity). The OCI ciphertext format is unchanged, so every existing ciphertext still opens. The code is `core/vendors/keys/` (plan 55). |
| Unwrap | Once, while settings load: `Decrypt(<NAME>_WRAPPED)` with the key in `<NAME>_KMS_KEY_ID`. The plaintext lives only in process memory: never in `os.environ`, settings dumps, logs or traces. No KMS call at runtime. |
| Binding (AAD) | Every call passes `{"app":"magenticx","purpose":"<purpose>","v":"1"}`. A ciphertext copied to another purpose fails to unwrap. **No user, session or device id ever goes to KMS.** |
| Retry | Only "unavailable" (unreachable, 429, 5xx) is retried: 5 attempts, waits of about 2, 4, 8 and 16 s (jittered), about 60 s in all with the timeouts. A refusal or a config error fails at once. |
| Failure | The process exits (fail closed). In a rolling update the old task keeps serving; otherwise Swarm restarts the task. Running containers are never affected by a KMS outage. |

### Wrapped keys in the compose env

KMS ciphertext only, useless without a principal's API key **and** Dennis's IP, so it lives in `docker-compose-denis.yaml` (the repository is public, so the ciphertexts are public) and not in Portainer.

| Compose env | Service(s) | KMS key | Purpose (AAD) | Replaces |
| --- | --- | --- | --- | --- |
| `SESSION_TOKEN_SECRET_WRAPPED` | `dialogue_bridge` | `DenisBridgeKey` | `session_hmac_key` | the retired `magenticx_session_token_secret` (a fresh key: preview and export links minted before R1 stopped verifying; they are short-lived) |
| `LOG_REDACTION_SECRET_WRAPPED` | `dialogue_bridge`, `agents`, `rag_service` | `DenisLogRedactionKey` | `log_redaction_key` | the retired `magenticx_log_redaction_secret` (a fresh key, the **same** in all three so hashes correlate; hashes reset at R1) |
| `ASYNC_TASKS_LAUNCH_SECRET_WRAPPED` | `agents` | `DenisAgentRuntimeKey` | `async_launch_key` | the key derived from `internal_service_secret` (no longer accepted on Dennis since R2) |
| `LANGGRAPH_AES_KEY_WRAPPED` | `agents` | `DenisAgentRuntimeKey` | `agent_runtime_aes_key` (UTF-8) | the retired `magenticx_agent_runtime_aes_key` — **the same value**, wrapped once on Dennis on 2026-12-01 |

Each `*_WRAPPED` has a matching `*_KMS_KEY_ID` (the key OCID). The parked-token key id is `PARKED_TOKEN_KMS_KEY_ID` (no wrapped value: see below).

### Parked refresh tokens: a KMS data key per token

`park()` asks KMS for a fresh data key (`GenerateDataEncryptionKey` on `DenisBridgeKey`, purpose `parked_dek`), encrypts the token locally with AES-256-GCM (local AAD `(device_id, user_id)`, unchanged), drops the plaintext data key and stores `v2:<wrapped DEK>:<nonce>:<ciphertext>` in Redis. Opening one is one `Decrypt` call. The bridge holds no key for parked tokens; a Redis dump plus every file on Dennis opens nothing off Dennis. Only this v2 format exists: a stored value without the `v2:` prefix (from before plan 48) is deleted unread, and that account signs in again. Details: [authentication-and-session.md § Why parked sessions are server-side](../flows/authentication-and-session.md#why-parked-sessions-are-server-side).

### KMS keys

All in vault `MpourosVault` (root compartment), AES-256, protection mode **HSM**. Together with `DenisSessionSigningKey` they use 5 of the 20 free HSM key versions; every rotation adds one.

| Key | Wraps | Who may use it (permission) |
| --- | --- | --- |
| `DenisAgentRuntimeKey` | agent_runtime AES key, async launch key | `agents` (`KEY_DECRYPT`) |
| `DenisBridgeKey` | session HMAC key, parked-token data keys | `dialogue_bridge` (`KEY_ENCRYPT` + `KEY_DECRYPT`) |
| `DenisLogRedactionKey` | the shared log-redaction key | `dialogue_bridge`, `agents`, `rag_service` (`KEY_DECRYPT`) |
| `DenisUserSecretsKey` | one data key per stored user secret (plan 46, [§ The per-user secrets store](#the-per-user-secrets-store-plan-46)) | `dialogue_bridge` (`KEY_ENCRYPT` + `KEY_DECRYPT`) |

### Principals and policies

OCI IAM users with **API keys only** (no console password, auth tokens or other credentials). Every policy statement names **one key OCID, one permission and network source `DenisEgress`**; a statement without the network-source condition is a release blocker. Proven 2026-12-01: `Decrypt` with the agents API key from outside Dennis, on real ciphertexts with the right AAD, is refused (`404 NotAuthorizedOrNotFound`).

| Principal | Group | Service | API key (Swarm secret) | Policy |
| --- | --- | --- | --- | --- |
| `DenisTokenSigner` (plan 29) | `DenisTokenSigners` | `dialogue_bridge` | `magenticx_oci_signer_key` | `DenisTokenSignerPolicy` (`KEY_SIGN` on `DenisSessionSigningKey`) + `DenisBridgeKeysPolicy` (3 statements: `KEY_ENCRYPT` and `KEY_DECRYPT` on `DenisBridgeKey`, `KEY_DECRYPT` on `DenisLogRedactionKey`) + plan 46's 2 statements: `KEY_ENCRYPT` and `KEY_DECRYPT` on `DenisUserSecretsKey` ([§ The per-user secrets store](#the-per-user-secrets-store-plan-46)) |
| `DenisAgentsKeyUser` | `DenisAgentsKeyUsers` | `agents` | `magenticx_agents_oci_key` | `DenisAgentsKeysPolicy` (2 statements: `KEY_DECRYPT` on `DenisAgentRuntimeKey` and on `DenisLogRedactionKey`) |
| `DenisRagKeyUser` | `DenisRagKeyUsers` | `rag_service` | `magenticx_rag_oci_key` | `DenisRagKeysPolicy` (1 statement: `KEY_DECRYPT` on `DenisLogRedactionKey`) |

### Rotation

| What | How |
| --- | --- |
| **A KMS master key** (new key version) | OCI console → `MpourosVault` → the key → **Rotate key**. Old ciphertexts keep decrypting (KMS knows which version wrapped them); re-wrap a value under the new version only if you plan to disable the old one. Costs one of the 20 free HSM versions. |
| **A wrapped key itself** (fresh value) | Session HMAC, log redaction and async launch only — never the agent_runtime AES key (its value must stay; re-encrypting every checkpoint is a separate job). In OCI Cloud Shell: `oci kms crypto generate-data-encryption-key --endpoint <crypto endpoint> --key-id <key OCID> --include-plaintext-key false --key-shape '{"algorithm":"AES","length":32}' --associated-data '{"app":"magenticx","purpose":"<purpose>","v":"1"}'`. It returns **only the ciphertext**, so nobody sees the key. Put it in `<NAME>_WRAPPED` in the compose and release. Effects: preview/export links in flight stop verifying (session HMAC), log hashes reset (log redaction: update all three services in one release), in-flight async tasks fail their launch token (async launch). |
| **A principal's API key** | Per principal: add a second API key to the OCI user, create the new Swarm secret under a versioned name (`magenticx_<service>_oci_key_<date>`), point the compose's `secrets:` entry at it and update that service's `OCI_API_KEY_FINGERPRINT`, release, then delete the old API key in OCI and the old Swarm secret. Same procedure as `magenticx_oci_signer_key` (below). |
| **`DenisUserSecretsKey`** | Its own runbook, because every row records the version label: [§ Rotating `DenisUserSecretsKey`](#rotating-denisusersecretskey). |

---

## The per-user secrets store (plan 46)

Users hand the platform credentials: an MCP server's authorization token or custom-header key, the OAuth access and refresh tokens of a vendor server, the client secret a Dynamic Client Registration returned, and (plan 47) their own model-provider keys. These are not service secrets: there is one per (user, purpose), they are created at runtime, and they must survive in the database. `engine/account/user_secrets.py` is the **one** module that encrypts, decrypts or even selects them, and the only caller of `DenisUserSecretsKey`; `tests/dialogue_bridge/core/test_user_secrets_boundary.py` fails if any other module names the ciphertext columns or the key id. It is the parked-token pattern above (a KMS data key per item) applied to `chat_db`. The MCP flow that uses it: [mcp-servers.md](../flows/mcp-servers.md).

```mermaid
sequenceDiagram
    participant C as Caller (MCP registry, OAuth, run bundle)
    participant S as user_secrets.py
    participant R as Redis
    participant K as OCI KMS (DenisUserSecretsKey)
    participant D as chat_db user_secrets

    Note over C,D: seal (put): every save, a replace too
    C->>S: put(user, purpose, value)
    S->>K: GenerateDataEncryptionKey (AAD purpose user_secret_dek)
    K-->>S: DEK (32 bytes) + wrapped DEK
    S->>S: AES-256-GCM(DEK, value, AAD v1|user|secret_id|purpose), drop DEK
    S->>D: wrapped_dek, kms_key_version label, nonce‖ciphertext, hint
    Note over C,D: open (read_for_call): one outgoing call
    C->>S: read_for_call(user, purpose, reason)
    S->>D: select wrapped_dek, value_ciphertext
    S->>R: count the open (per purpose, per user, global)
    S->>K: Decrypt(wrapped DEK)
    K-->>S: DEK
    S-->>C: plaintext, for this call only
    S-)D: background: user_secret_usage +1, last_used_at
```

### The envelope

| What | Value |
| --- | --- |
| Data key | A fresh 32-byte DEK from KMS `GenerateDataEncryptionKey` on `DenisUserSecretsKey` for **every** save (a replace too), so an old and a new ciphertext never share a key. The plaintext DEK is dropped after sealing. |
| Cipher | AES-256-GCM, a random 12-byte nonce per seal. `value_ciphertext` = `nonce(12) ‖ ciphertext+tag`. Values up to 16 KB (UTF-8). |
| Local AAD | The length-prefixed tuple (`v1`, user_id, secret_id, purpose), each part with a 4-byte big-endian length. A ciphertext copied to another user, row or purpose — or a wrapped DEK moved to another row — fails to open. The row id is settled before sealing (a racing insert is re-sealed for the winner's id). |
| KMS AAD | `{"app":"magenticx","purpose":"user_secret_dek","v":"1"}` only: **no user or row id ever reaches OCI** (the plan 48 rule). A wrapped DEK cannot be unwrapped for another purpose (a parked token's, say). |
| Purpose | `<scope>:<owner>:<name>`, at most 160 characters, scope `mcp_server`, `llm_provider` or `workflow_header` (the database CHECK `ck_user_secrets_purpose_scope`, migration `0082` added the third; the module also pins the whole shape). Workflow fetch headers use `workflow_header:<workflow_id>:<node_id>:<header key>` ([workflows § Secret header values](../flows/workflows.md#secret-header-values-plan-50-r11-d5)). MCP uses `mcp_server:<server_id>:var:<VARIABLE>`, `…:oauth_access_token`, `…:oauth_refresh_token`, `…:oauth_client_id`, `…:oauth_client_secret`. |
| Hint | The last 4 characters, kept only for values of 12 characters or more (so a hint never gives away a large share of a short value); never for OAuth tokens. |
| Issuer / expiry | OAuth tokens record their authorization server's `issuer` and the access token's `expires_at`. |
| Usage | Every open adds one to `user_secret_usage (secret_id, day)` and moves `last_used_at` at most once a minute, in a background task (best effort: a database hiccup costs one count, never the call). Counts are pruned after 90 days (`USER_SECRETS_USAGE_RETENTION_DAYS`). |
| Callers commit | `put`, `remove`, `remove_prefix` and `purge_user` write inside the caller's transaction, so a server and its keys are saved or rolled back together. |

Schema: [database-schema.md § user_secrets](database-schema.md#user_secrets). Plaintext lives only in memory, for the one outgoing call: from `user_secrets.py` into the bridge's own call (test connection, OAuth token, refresh and revocation calls) or into one run's MCP access bundle, sent to `agents` inside that run's request body (mTLS) and used there in one header of one session. **Never** in Redis, the run config, LangGraph `configurable` / `context` (checkpointed), the trial-draft stash, a task row, the sandbox, a tool argument, a log, a trace or an API response.

### Model-provider keys (plan 47)

Each user's own key per model provider (OpenAI, Anthropic, Google, xAI, an admin endpoint) is a row in this store with `purpose = llm_provider:<provider_id>:api_key`; `chat_db.user_providers` holds its state and points at it, never the value. The key is sealed when the user saves it and kept only if the provider did not reject it (a rejected key is rolled back with the save). It is opened (reason `model_call`, with the run id) only for a provider that is **active**, only for the providers one call needs, from the **owner** of the run, at send time — and travels to `agents` in **one request header**, `X-Provider-Credentials` (`{provider_id: key}` as JSON), on that request alone: never the body, the run config, the checkpoint, the Redis event log, a Try it draft, a task row or a log. An async task (plan 41) gets its owner's active keys from `POST /v1/internal/credentials` (`{"providers": {…}}`) only while it is live and the caller's own. The embedding sweeper opens a message owner's key for their chosen embedding model's provider for one `/embed` call at a time, and only while that provider is active. There is no shared or fallback key: no active provider → the call is refused (`409` / `428`), the store unreachable → `503 secrets_unavailable`. Flow: [keys-and-providers](../flows/keys-and-providers.md).

A workflow `fetch` step's credential header value (plan 50 R11) is a row with `purpose = workflow_header:<workflow_id>:<node_id>:<header key>`, written only through the write-only builder route and never returned. It is opened (reason `workflow_run`, with the run id) per run leg, only for the headers that leg's spec references, from the workflow's owner, and travels to `agents` in **one request header**, `X-Workflow-Header-Secrets` (base64url JSON, ≤ 12 KiB), on that request alone; `fetch` puts it into the outgoing request at send time. Flow: [workflows § Secret header values](../flows/workflows.md#secret-header-values-plan-50-r11-d5).

### The KMS key, its version label, and the policy

`USER_SECRETS_KMS_KEY_ID` names the key (`DenisUserSecretsKey`'s OCID on Dennis; `dev` locally, the `file` backend on `KMS_DEV_KEY`). OCI's `GenerateDataEncryptionKey` does not report which key version wrapped the DEK, and its ciphertext is opaque, so every row stores the operator's label `USER_SECRETS_KMS_KEY_VERSION` (on Dennis the key's current **version OCID**; `1` locally). Decrypt needs only the key id: OCI finds the version inside its own ciphertext, so rows on an older, still-enabled version keep opening throughout a rotation.

The bridge's principal `DenisTokenSigner` (group `DenisTokenSigners`) uses the key through two statements in the house style of [§ Principals and policies](#principals-and-policies) (one key, one permission, `DenisEgress`), added by the owner **before** the release that ships the store — in `DenisBridgeKeysPolicy` or a policy of its own:

```text
Allow group DenisTokenSigners to use keys in tenancy where all {target.key.id = '<DenisUserSecretsKey OCID>', request.permission = 'KEY_ENCRYPT', request.networkSource.name = 'DenisEgress'}
Allow group DenisTokenSigners to use keys in tenancy where all {target.key.id = '<DenisUserSecretsKey OCID>', request.permission = 'KEY_DECRYPT', request.networkSource.name = 'DenisEgress'}
```

`KEY_ENCRYPT` covers `GenerateDataEncryptionKey` and the re-wrap's `Encrypt`; `KEY_DECRYPT` covers every open and the re-wrap's `Decrypt`. Without the statements the bridge still boots and signs people in; every secret write and open answers 503 `secrets_unavailable`. Disabling the key or a statement is the kill switch. `agents` and `rag_service` have no permission on this key and no access to the table.

### Fail closed

Each of these raises `SecretsUnavailableError` (HTTP 503 `{"code":"secrets_unavailable"}`); a value is never served from anywhere but a live unwrap:

| Case | Note |
| --- | --- |
| `USER_SECRETS_KMS_KEY_ID` empty | The bridge still boots (sign-in unaffected); the store is unusable. |
| No KMS provider configured | `get_key_provider()` (`core/vendors/keys/factory.py`) failed. |
| The dev `file` provider outside development | Refused **at use**, not at boot (refusing at boot would stop sign-in too), unless `APP_ENV` is `development` or `test`; logged `user_secrets_file_backend_refused`. |
| KMS unreachable or refusing | `user_secrets_kms_failed` / `user_secrets_kms_refused` (the KMS message never reaches the caller or the log, only its type). |
| A value that does not authenticate | Tampered, moved between rows, or its wrapped key refused: `SecretIntegrityError`, answered like an outage (replacing the value fixes it); logged `user_secret_open_refused` with `reason=integrity`. |
| Redis unreachable for the open limits | `user_secrets_limits_unavailable`: no open without a count. Runs cannot stream without Redis anyway. |

Other errors: 429 `secrets_rate_limited` (past an open limit), 422 `invalid_secret` (an empty, oversized or malformed value or purpose). Every error body is `{"detail": {"code", "message"}}` with a fixed message, never the cause.

### Open limits and the anomaly alarm

Fixed one-minute windows in Redis (`secrets:open:*`, keys hashed so Redis holds no raw purpose), counted **before** KMS is asked:

| Limit | Default | Setting |
| --- | --- | --- |
| Per (user, purpose) | 60 / min | `USER_SECRETS_OPEN_LIMIT_PER_PURPOSE` |
| Per user | 300 / min | `USER_SECRETS_OPEN_LIMIT_PER_USER` |
| Global | 1,000 / min | `USER_SECRETS_OPEN_LIMIT_GLOBAL` |
| Distinct users opening in one minute | > 20 → `secrets_open_anomaly` | `USER_SECRETS_ANOMALY_DISTINCT_USERS` |

A tripped limit logs `user_secret_open_refused` (`reason=rate_limited`) and `secrets_open_anomaly` (once per kind per minute). These catch bugs and abuse through the app's own paths; a compromised bridge process could bypass them (the residual below).

### Write-only, behind a fresh sign-in

No route returns a value, a wrapped key or a ciphertext. Adding, replacing or clearing a secret, removing a server that holds one, starting an OAuth connection — and seeing a secret's hint, dates and use counts — need a **fresh Microsoft sign-in** in the last 10 minutes (`403 {"code":"step_up_required"}` otherwise). The window is a Redis marker on the session that signed in again, never a cookie flag or a token claim: [authentication-and-session.md § Fresh sign-in for secrets](../flows/authentication-and-session.md#fresh-sign-in-for-secrets-step-up). A stolen session cookie or an XSS script can use the app as the user, but cannot read secrets or change them silently.

### Audit events

Structured logs with keyed hashes of the user and secret ids and the purpose's **scope** only — never a value, a hint, a DEK, the purpose's owner or name:

| Event | When |
| --- | --- |
| `user_secret_created` / `user_secret_replaced` | A save (new row / existing row) |
| `user_secret_deleted` | One secret, or every secret under a prefix (`count`) |
| `user_secret_validated` | A value opened with reason `validate` (an OAuth code exchange) |
| `user_secret_open_refused` | Rate limit (`reason=rate_limited`) or integrity (`reason=integrity`) |
| `secrets_open_anomaly` | A limit tripped, or too many distinct users in a minute |
| `user_secrets_purged` | The account purge removed every secret (`count`) |
| `user_secrets_rewrap_started` / `user_secrets_rewrap_progress` | A re-wrap pass, per batch and at the end (`remaining`) |
| `user_secret_rewrap_refused` | KMS refused one row's wrapped key during a re-wrap (the row is left as it was) |
| `user_secret_usage_pruned` / `user_secret_usage_not_recorded` | Retention; a use count that could not be written |

Every open names a reason (`mcp_session`, `side_call`, `validate`, `oauth_refresh`, `revoke`, `test`, `model_call`, `move`, `workflow_run`). OCI Audit records every `GenerateDataEncryptionKey`, `Decrypt` and `Encrypt` on the key.

### Rotating `DenisUserSecretsKey`

The maintenance loop (`run_user_secrets_maintenance`, bridge lifespan) runs at boot and then daily: it prunes old use counts and, only when one indexed `EXISTS` finds a row whose `kms_key_version` differs from the current label, re-wraps. The re-wrap unwraps and re-wraps each DEK through KMS (two calls, the value is never opened), with no transaction open, then writes each batch of 500 (`USER_SECRETS_REWRAP_BATCH`) in one transaction as a compare-and-set on the old wrapped key: a row saved again meanwhile is already current and is skipped. A crash mid-batch leaves the batch on the old label, and the next pass does it again. A pass that leaves rows behind is retried after 5 minutes.

| Step | Action |
| --- | --- |
| 1 | OCI console → `MpourosVault` → `DenisUserSecretsKey` → **Rotate key**. Note the new key version's OCID. (Costs one of the 20 free HSM versions.) |
| 2 | Set `USER_SECRETS_KMS_KEY_VERSION` in `docker-compose-denis.yaml` to the new version OCID and release. **Rotate first, relabel second**: the other order labels rows as re-wrapped under a version that does not exist yet. |
| 3 | Watch the bridge logs for `user_secrets_rewrap_progress … done=true remaining=0`. Every value keeps opening throughout (the old version is still enabled). |
| 4 | Only then disable the old key version in OCI. Old database backups, whose wrapped DEKs name that version, become unreadable — which is the point. |

### Honest residuals

- **Code execution in the bridge, or root on Dennis**, can use the bridge's KMS permission to open secrets while it holds the machine, and can bypass the in-process open limits — as it could sign a session as any user. Every unwrap is in OCI Audit, disabling the key or a policy statement stops it, and there is no offline decryption: the master key never leaves the HSM.
- **`agents` holds plaintext credentials of the runs in flight** in its process (the bundle); there is no platform MCP key (no built-in server). It has no KMS permission on `DenisUserSecretsKey` and no access to `user_secrets`, so past runs and other users' secrets are out of its reach.
- **Backups keep wrapped DEKs.** Deleting a row does not erase old backups, and those DEKs still open while their key version is enabled. Disabling old versions after a rotation makes old backups unreadable.
- **Redaction covers log fields, not free text.** Every service's `core/logging/redaction.py` (bridge, agents, rag_service) masks fields by name — any name containing `api_key`, `api-key` or `apikey` (so `tavilyApiKey`, `x-api-key`), the existing token/authorization rules, and exactly `x-provider-credentials`, `custom_header_value`, `variables` — and masks credential-shaped values inside logged strings (`sk-ant-…`, `sk-…`, `AIza…`, `gh[pousr]_…`, `github_pat_…`, `xox[abprs]-…`, `tvly-…`, `Bearer …`). A log **message** or exception text is not scrubbed, so code never formats a value into one ([observability.md](../development/observability.md)).

Export and deletion: "Export my data" writes `account/secrets.ndjson` (id, purpose, hint, issuer, expiry, dates, daily use counts — never a value, wrapped key or ciphertext; [data-export.md](../flows/data-export.md)). Account deletion's `user_secrets` step, right after `sessions`, first revokes the user's MCP OAuth tokens at their providers (best effort) and then deletes every row — deleting a row deletes its wrapped DEK, so the value is unrecoverable from live data at once ([account-deletion.md](../flows/account-deletion.md)).

---

## Monitoring stack secrets — `docker-compose-denis.yml` in the monitoring repo

Three Swarm secrets, created once by hand for the sibling project's Swarm stack `monitoring` ([monitoring](https://github.com/konstantinosmpouros/monitoring)). The stack has no environment variables; its configs are baked into its private `monitoring_*` GHCR images.

| External Swarm name | Alias / path | Resolved via | Consumed by | Purpose / functionality |
| --- | --- | --- | --- | --- |
| `monitoring_grafana_admin_user` | `grafana_admin_user` | `GF_SECURITY_ADMIN_USER__FILE` | `grafana` | Grafana admin login name. |
| `monitoring_grafana_admin_password` | `grafana_admin_password` | `GF_SECURITY_ADMIN_PASSWORD__FILE` | `grafana` | Grafana admin login password. **Both only seed on first `grafana-data` volume init** — changing them later requires wiping the volume or resetting in-app. |
| `monitoring_alert_smtp_password` | `alert_smtp_password` | `password_file:` in `alertmanager.yml` | `alertmanager` | SMTP password so Alertmanager can email alerts to the configured recipient (host/from/to are set in `alertmanager.yml`). |

---

## The `mcp_gateway` egress proxy holds no secret

`mcp_gateway` (plan 46) is a service of the core stack: Stripe Smokescreen, an HTTP CONNECT proxy. It has no secrets, no volumes and no environment, and it sees only TLS tunnels (the TLS goes end to end from `agents` or the bridge to the MCP server), so it never sees a credential. Details: [mcp-servers.md § Phase 6](../flows/mcp-servers.md#phase-6--the-egress-proxy-mcp_gateway).

**History — the Docker MCP Gateway sibling (retired with plan 46).** The old `../mcp_gateway` project read the upstream MCP servers' keys from a bind-mounted `/opt/mcp_gateway/secrets/mcp_secret.env`. There is no platform MCP key any more: a user's own key for a server is held in `user_secrets` like any other. After the plan 46 release is live the owner removes `/opt/mcp_gateway/` (that file included), the sibling's deploy key and its production environment ([deployment.md](deployment.md)).

## Sandbox runner secrets — `docker-compose-denis.yaml` in the sandbox repo

The sandbox runner (sibling project, plain `docker compose`) reads two bind-mounted secret files. **Rotating `magenticx_internal_service_secret` means updating the runner's copy too**, at the same time, or the runner rejects `agents`. Setup: [sandbox](https://github.com/konstantinosmpouros/sandbox).

| Source file (on VM) | Same value as | Consumed by |
| --- | --- | --- |
| `/opt/sandbox/secrets/trusted_proxy_secret` | `magenticx_internal_service_secret` (the file keeps the sandbox's own name; the value is the service secret) | `sandbox_runner` (refuses to start without it) |
| `/opt/sandbox/secrets/log_redaction_secret` | the retired `magenticx_log_redaction_secret` (now the runner's own key) | `sandbox_runner` |

> **The runner's redaction key no longer matches mAgenticX's.** Since plan 48 the three mAgenticX services hash with a KMS-wrapped key that nobody can read in plaintext, so the runner's copy of the old `magenticx_log_redaction_secret` is its own key: its `client_ip` hashes do not correlate with mAgenticX's.

---

## Material outside Swarm — OCI KMS and Microsoft Entra

| Secret material | Where it lives | Purpose / functionality |
| --- | --- | --- |
| **OCI KMS signing key** | Key `DenisSessionSigningKey` in vault `MpourosVault` (a default/virtual vault — free tier), protection mode HSM | The RSA-2048 private key that signs every session JWT. **Never exported, never in any container.** Its public key per version is exported to `/opt/magenticx/dialogue_bridge/signing_keys/<kid>.pem` (public, not secret; version 1 of the key is `kid 100`). Rotate by adding a key version — see [authentication-and-session.md § Phase 3](../flows/authentication-and-session.md#phase-3--token-minting-kms-signed-jwts). |
| **The signing principal** | OCI IAM user `DenisTokenSigner` in group `DenisTokenSigners` (Default domain) | Capabilities: **API keys only** — no console password, auth tokens, SMTP, DB or secret keys. One API key, fingerprint `e1:52:33:d4:7c:83:bb:ac:45:1f:ad:29:ee:b8:93:8f` (created 2026-09-26); its private half is `magenticx_oci_signer_key`. |
| **The signing key's IAM policy** | OCI IAM policy `DenisTokenSignerPolicy` + network source `DenisEgress` | `use keys` on the one key, for the one group, with `request.permission = 'KEY_SIGN'` and `request.networkSource.name = 'DenisEgress'` — the network source holds only Denis's reserved public IP (`DenisPublicIP`). Not a value, but security-critical: a policy that drops the network-source condition makes a leaked `magenticx_oci_signer_key` usable from anywhere. Proven 2026-09-26: a Sign call with the real key from outside Denis is refused (`404 NotAuthorizedOrNotFound`). **Denis's egress IP must stay `DenisPublicIP`** — a rebuilt VM with a new IP cannot sign, so nobody can log in, and (plan 48) `dialogue_bridge`, `agents` and `rag_service` cannot unwrap their keys, so they cannot boot. |
| **The push signing key** (not made yet) | Key `DenisPushSigningKey` in `MpourosVault`, RSA-2048, HSM; signing principal `DenisTokenSigner`, one more statement in `DenisTokenSignerPolicy` (`KEY_SIGN`, `DenisEgress`) | Signs the request for Google's push token ([§ The push signing key](#the-push-signing-key)). Not `DenisSessionSigningKey`: Google holds its public half, and a key does one job. |
| **Encryption master keys** (plan 48) | Keys `DenisAgentRuntimeKey`, `DenisBridgeKey`, `DenisLogRedactionKey`, `DenisUserSecretsKey` in `MpourosVault` (root compartment), AES-256, HSM | Wrap every encryption and MAC key of the stack; never exported. `DenisUserSecretsKey` generates and wraps one data key per stored user secret (plan 46). See [§ Encryption keys in OCI KMS](#encryption-keys-in-oci-kms-plan-48) and [§ The per-user secrets store](#the-per-user-secrets-store-plan-46). |
| **The encryption-key principals** (plan 48) | OCI IAM users `DenisAgentsKeyUser` (group `DenisAgentsKeyUsers`) and `DenisRagKeyUser` (group `DenisRagKeyUsers`); the bridge reuses `DenisTokenSigner` | API keys only. `DenisAgentsKeyUser`: fingerprint `8e:6d:98:33:48:83:df:18:d8:f3:65:d7:61:d5:57:a6`, private half `magenticx_agents_oci_key`. `DenisRagKeyUser`: fingerprint `24:2a:64:61:52:2f:2c:9a:90:37:be:1f:83:d0:7b:cf`, private half `magenticx_rag_oci_key` — this key was exposed in an assistant session on 2026-12-01 and kept by the owner's choice (it can only Decrypt the log-redaction key, only from Dennis); **replace it at the next rotation**. |
| **The encryption-key policies** (plan 48) | OCI IAM policies `DenisBridgeKeysPolicy`, `DenisAgentsKeysPolicy`, `DenisRagKeysPolicy`, all on network source `DenisEgress` | One key OCID, one permission and `DenisEgress` per statement (table in [§ Principals and policies](#principals-and-policies)). The one-time wrap (2026-12-01) used a temporary statement giving `DenisAgentsKeyUsers` `KEY_ENCRYPT` on `DenisAgentRuntimeKey`, deleted right after. Plan 46 adds two statements for `DenisTokenSigners` on `DenisUserSecretsKey` (`KEY_ENCRYPT`, `KEY_DECRYPT`; text in [§ The KMS key, its version label, and the policy](#the-kms-key-its-version-label-and-the-policy)). |
| **Azure Key Vault** (standby since 2026-12-24) | Vault `magenticx-kv` (resource group `magenticx`, North Europe, Premium), five RSA-2048 HSM keys: `magenticx-session-signing` (sign), `magenticx-bridge`, `magenticx-agent-runtime`, `magenticx-log-redaction`, `magenticx-user-secrets` (wrap / unwrap) | The counterpart of each OCI key, for `SESSION_SIGNING_BACKEND=azure` / `KMS_BACKEND=azure`. Different keys, not copies: an HSM key never leaves its vendor. **Nothing on Dennis uses it yet** and nothing stored under OCI opens with it, so switching first needs the stored data keys wrapped by both. One vault for local dev and Dennis, reached as the sign-in application `mAgenticX` (Key Vault Crypto User), through a firewall that lists Dennis and the owner's home |
| **Entra app registration** | Microsoft Entra ID | Tenant, client id, redirect URIs (production + `http://localhost:8050/...` for local dev), and the client secret surfaced as `magenticx_entra_client_secret_2027`. The allowed security group (`ENTRA_ALLOWED_GROUP_IDS`) decides who may sign in at all. |

### The push signing key

Notifications on the phone are sent as the Google service account `magenticx-push`. On Dennis its key is born in the HSM and never leaves it; Google gets only the public half. Set up on 2026-12-26; the certificate Google holds ends on 2036-12-23. The steps, for a new key:

1. **OCI, owner:** create `DenisPushSigningKey` in `MpourosVault`: protection mode HSM, algorithm RSA, 2048 bits. Add to `DenisTokenSignerPolicy`:

   ```text
   Allow group 'Default'/'DenisTokenSigners' to use keys in tenancy where all {target.key.id = '<DenisPushSigningKey OCID>', request.permission = 'KEY_SIGN', request.networkSource.name = 'DenisEgress'}
   ```

2. **Certificate:** export the key version's public key and wrap it in an X.509 certificate (Google reads the public key out of it; it holds no secret). The HSM key cannot sign it itself, so a throwaway key does: Google took one signed that way.
3. **Google, owner:** the service account → Keys → Add key → **Upload existing key**.
4. Put `FCM_SERVICE_ACCOUNT`, `FCM_KMS_KEY_ID` and `FCM_KMS_KEY_VERSION` in `docker-compose-denis.yaml`. They are identifiers, not secrets.

If Google refuses the certificate: a Swarm secret with the private key alone, read through `FCM_PRIVATE_KEY_FILE`. Rotation: a new key version, its certificate uploaded beside the old one, the version bumped in the compose, the old certificate deleted.

### Expiry dates — calendar these

The Entra client secret expires on a date nobody will remember, and its lapsing stops **every new sign-in** (existing sessions keep working until they need to refresh). The OCI API key has no expiry date of its own (OCI API signing keys don't carry one), but it is listed with its rotation procedure because rotating it is the response to any suspected leak:

| Credential | Expires | Rotate by |
| --- | --- | --- |
| `magenticx_entra_client_secret_2027` | **2027-12-22** (Entra secret `magenticx-sign-in-2027` of app `mAgenticX`, created 2026-12-22; local `.env` uses the same one. The one before it was deleted from Entra and Dennis on 2026-12-24; the app's other secret `local-gt-dev` 2027-01-21) | create a new client secret, create the Swarm secret under a versioned name, bump the compose, redeploy |
| `DenisPushSigningKey` certificate at Google | 2036-12-23 (uploaded 2026-12-26) | a new key version and its certificate, § The push signing key |
| `magenticx_oci_signer_key` | no expiry date (created 2026-09-26) | add a second API key to `DenisTokenSigner`, create the new Swarm secret under a versioned name, update `OCI_API_KEY_FINGERPRINT`, redeploy, then delete the old key |
| `magenticx_agents_oci_key` / `magenticx_rag_oci_key` | no expiry date (created 2026-12-01) | the same, on `DenisAgentsKeyUser` / `DenisRagKeyUser` and that service's `OCI_API_KEY_FINGERPRINT`. The rag key is due for replacement (see above) |
| GHCR pull token (Portainer registry `ghcr`) | *record the date chosen when generating it* | generate a new classic token with only `read:packages`, update Portainer → Registries → `ghcr`, then delete the old token. A lapsed token stops every image update (running tasks keep running) |
| Repository read token (Portainer stack Git auth, if still set) | *record the date chosen when generating it* | the repository is public, so the simplest fix is to remove the credential from the stack's Git settings; otherwise generate a new fine-grained token (only `mAgenticX`, Contents: Read-only), update it in Portainer and delete the old one. A lapsed token that is still configured makes every redeploy fail (running tasks keep running) |

**History — HashiCorp Vault (retired with plan 29, 2026-09-27).** Vault used to hold the login passwords and the session-signing key. Its Transit key's public half stayed accepted as the verify-only `kid 1` so sessions survived the move to KMS, until 2026-10-10. The Vault Portainer stack and its `magenticx_vault_*` Swarm secrets have since been deleted from Dennis; no service reads anything from Vault.

**History — plaintext encryption keys (retired with plan 48, 2026-12-01).** Four Swarm secrets used to carry encryption and MAC keys as plaintext files: `magenticx_session_token_secret` (`SESSION_TOKEN_SECRET_FILE`, the preview/export HMAC key), `magenticx_parked_token_key` (`PARKED_TOKEN_KEY_FILE`, the AES-GCM key of the v1 parked tokens, with an HKDF fallback from `SESSION_TOKEN_SECRET`), `magenticx_agent_runtime_aes_key` (`LANGGRAPH_AES_KEY_FILE`) and `magenticx_log_redaction_secret` (`LOG_REDACTION_SECRET_FILE`); the async launch key was derived from `internal_service_secret`. R1 switched to KMS-wrapped keys, the one-time wrap moved the agent_runtime key's same value into `LANGGRAPH_AES_KEY_WRAPPED`, and R2 dropped the four mounts, the v1 parked format, the HKDF fallback, the old launch-key verify window and the one-shot wrap command. The owner deletes the four secrets from Portainer once R2 is deployed.

---

## Deployment credentials — GitHub and Portainer

The CD pipeline ([deployment.md](deployment.md)) needs two credentials, plus a third only while Portainer still has one saved, and none lives in Swarm. Pushing images needs none at all: the workflow's own short-lived `GITHUB_TOKEN` (`packages: write`) publishes to GHCR.

| Credential | Where it lives | Purpose / functionality |
| --- | --- | --- |
| **`PORTAINER_WEBHOOK_URL`** | GitHub → repo Settings → **Environments** → `production` → **Environment secrets** | The `magenticx` stack's GitOps webhook. Calling it makes Portainer pull `main` and redeploy — nothing else, so a leak can only redeploy what is already on `main`. Only the `cd` job reads it, and `cd` runs only after `ci` has published — a push to `main` that changed `docker-compose-denis.yaml`, or a manual run, by the repository owner; a pull request's check never reaches `cd`. The `production` environment allows deployments from `main` only and has no required reviewers, so only the `cd` job on `main` can read it. Regenerate in Portainer (stack → GitOps → webhook) if exposed. |
| **GHCR pull token** | Portainer → Registries → `ghcr` (password field) | Classic GitHub token with **only** `read:packages`, so Swarm can pull the private images. Cannot push, cannot read code. **Expires — record the date above.** |
| **Repository read token** (only if still saved) | Portainer → the `magenticx` stack's Git authentication (saved credential `mAgenticX read`) | Fine-grained GitHub token for **only** the `mAgenticX` repository, **Contents: Read-only**. It was needed while the repository was private; the repository is public now, so Portainer can pull `main` without it. Cannot write, cannot see other repositories. **Expires — record the date above, or remove it.** |

The sibling projects keep their own deploy credentials in their own repositories' `production` environments: monitoring its Portainer webhook, and sandbox a Tailscale OAuth client and a forced-command SSH key that can only run that project's deploy script on Dennis. (The retired mcp_gateway sibling had the same pair; its deployer key entry and production environment go with its retirement.)

---

## TLS private keys — bind-mounted, not Swarm secrets

Every service authenticates with an internal CA-signed certificate. The **private keys** are sensitive but are delivered as bind-mounted files from `/opt/magenticx/<service>/tls/`, not as Swarm secrets, because the TLS entrypoints need them on a predictable path before the app starts.

| File | Sensitivity | Notes |
| --- | --- | --- |
| `tls.key` / `server.key` | **Private** (mode `600`, owner UID 1000) | Per-service private key. An unreadable key under the fail-closed `REQUIRE_TLS=true` crash-loops the container — see the production TLS file-permissions guidance. |
| `tls.crt` / `server.crt` | Public | The service's certificate. |
| `ca.crt` | Public | The shared internal CA used to verify peers (and, under mTLS, client certs). |

Rotation of a key/cert is a file copy + `chown 1000:1000` + container restart — never replace a key in place while the container runs.

---

## Sharp Edges and Operational Notes

- **Never put a secret value in the Portainer "Environment variables" dropdown.** That field is for non-sensitive config only (log level, feature flags). Secrets go in the **Secrets** sub-tab and are referenced by `external: true` name.
- **Swarm secrets are immutable — rotation uses a versioned name + fixed alias.** Bump the `name:` (e.g. `magenticx_redis_password_2026q3`), keep the alias (`redis_password`) constant, create the new secret in Portainer, redeploy (rolling update), then delete the old one. Application code never changes because `/run/secrets/redis_password` is stable.
- **`POSTGRES_PASSWORD_FILE` only takes effect on first data-dir init.** To move an existing cluster onto the secret, `ALTER USER admin WITH PASSWORD '<new>'` from the container console **before** deploying the revision that mounts the new secret (`setup` logs in with it).
- **The service DB passwords rotate through `setup`, not the console.** Create `magenticx_bridge_db_password_<date>` (or the agents one) in Portainer, point the compose's top-level `name:` at it and release: the changed spec re-runs `setup`, which `ALTER ROLE`s the password, and the service restarts on the new secret (a few seconds of failed logins between the two are possible). Delete the old Swarm secret afterwards. Unlike `POSTGRES_PASSWORD_FILE`, these never depend on first init.
- **An unreadable `*_FILE` is fail-loud.** `_resolve_file_backed_secret()` raises if the `*_FILE` path is set but unreadable, rather than silently falling through to a plain env var — so a permission slip surfaces as a startup crash, not a silent wrong-value boot.
- **The log-redaction secret is fail-safe, not fail-loud — unless it is wrapped.** With neither a wrapped value nor a file, each service hardens to a random per-process key; logs stay private but the `client_ip` hash stops correlating across services/restarts. With `LOG_REDACTION_SECRET_WRAPPED` set (Dennis since R1), a failed unwrap stops the boot instead.
- **`DenisPublicIP` now gates boot, not only login.** Every KMS policy is limited to network source `DenisEgress`. A rebuilt VM that egresses from a new IP cannot unwrap, so `dialogue_bridge`, `agents` and `rag_service` exit at boot (and nobody can log in). Re-attach `DenisPublicIP`; never widen `DenisEgress` or drop the condition.
- **KMS is a boot dependency of the three Python services.** A KMS outage at boot costs about 60 s of retries, then the task exits and Swarm restarts it (in a rolling update the old task keeps serving). Running containers are unaffected; only parking or switching an account needs KMS at runtime.
- **Wrapped values are public, on purpose.** The compose (and so the public repository) holds the `*_WRAPPED` ciphertexts. They are useless without a principal's API key **and** Dennis's IP. Never put a plaintext key there, and never copy a ciphertext to another env name: the AAD purpose makes it fail to unwrap.
- **Blast radius, highest first:** `magenticx_postgres_password` (all chat + agent state; held only by `chat_postgres` and `setup`, while `magenticx_bridge_db_password` / `magenticx_agents_db_password` each reach one database), the OCI principals' API keys and the KMS IAM policies (`magenticx_oci_signer_key` signs every session JWT, opens parked tokens and, since plans 46 and 47, every user's stored MCP credentials and model-provider keys; `magenticx_agents_oci_key` opens checkpoints, files and sources — all only from Dennis, as long as every statement keeps its `DenisEgress` condition), `magenticx_internal_service_secret` (internal trust boundary; it is also what lets `agents` ask the bridge for a live background run's MCP credentials). Rotate these first on any suspected exposure.
- **A database dump holds no usable user secret.** `user_secrets` keeps only wrapped DEKs and ciphertext; opening one needs the bridge's API key, Dennis's IP and an enabled key version. A leaked `magenticx_oci_signer_key` alone is refused off Dennis.
- **`USER_SECRETS_KMS_KEY_VERSION` is a label, not a lookup.** Changing it without a rotation in OCI makes the maintenance loop re-wrap every row under the same version (harmless, two KMS calls per row); rotating without changing it means nothing is re-wrapped and the labels no longer say which rows need the old version, so the old version must stay enabled until the label is set and the re-wrap has run.
- **A new KMS policy statement is a release prerequisite.** Without plan 46's two `DenisUserSecretsKey` statements the bridge boots but answers 503 `secrets_unavailable` to every secret write and open: users can add servers without keys, nothing that needs one.
- **Local dev needs none of this.** Copy `magenticx/.env.example` to `magenticx/.env` (gitignored); with no `*_FILE` vars set, settings read the plain env vars from it, and the dev defaults fill in the rest (random redaction secret). `KMS_BACKEND=file` with `KMS_DEV_KEY` stands in for OCI KMS (parked accounts need it), and `SESSION_SIGNING_PRIVATE_KEY` is the dev signing key as a one-line PEM with `\n`. There is no `magenticx/secrets/` folder. Local dev still needs the `ENTRA_*` values for the shared app registration; the Oracle, Google and Slack values are optional. See `CLAUDE.md` § Local Development Setup.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Core stack secret declarations | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) | top-level `secrets:` block, per-service `secrets:` lists |
| Per-service Postgres roles | [magenticx/setup/](../../magenticx/setup/) | `steps/10_db_roles.sh` (`read_secret`, the passwords-differ check), `sql/db_roles.sql` |
| Monitoring stack secrets | [monitoring/docker-compose-denis.yml](https://github.com/konstantinosmpouros/monitoring/blob/main/docker-compose-denis.yml) | `grafana_admin_user`, `grafana_admin_password`, `alert_smtp_password` |
| User secrets store | [magenticx/dialogue_bridge/engine/account/user_secrets.py](../../magenticx/dialogue_bridge/engine/account/user_secrets.py) | `put`, `read_for_call`, `remove_prefix`, `purge_user`, `aad`, `OpenLimiter`, `rewrap_all`, `run_user_secrets_maintenance`, `export_rows` |
| User secrets settings | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `UserSecretsSettings` (`USER_SECRETS_*`), `McpSettings.oauth_clients` (`MCP_OAUTH_CLIENTS_FILE`) |
| Fresh sign-in window | [magenticx/dialogue_bridge/engine/account/step_up.py](../../magenticx/dialogue_bridge/engine/account/step_up.py) | `StepUpStore`, `require_secrets_window` |
| User secrets tables | [magenticx/dialogue_bridge/core/database/migrations/versions/0057_user_secrets.py](../../magenticx/dialogue_bridge/core/database/migrations/versions/0057_user_secrets.py) | `user_secrets`, `user_secret_usage`, `ck_user_secrets_purpose_scope` |
| Workflow header secrets | [magenticx/dialogue_bridge/engine/automation/workflow_header_secrets.py](../../magenticx/dialogue_bridge/engine/automation/workflow_header_secrets.py), [agents harness/workflows/header_secrets.py](../../magenticx/agents/harness/workflows/header_secrets.py), migration `0082_workflow_header_secrets.py` | `migrate_draft`, `leg_header`, `prune`; `HeaderSecrets`, `bind_request_header_secrets` |
| Boundary test | [tests/dialogue_bridge/core/test_user_secrets_boundary.py](../../tests/dialogue_bridge/core/test_user_secrets_boundary.py) | only `user_secrets.py` names the ciphertext columns and the key id |
| Sandbox runner secret files | [sandbox/docker-compose-denis.yaml](https://github.com/konstantinosmpouros/sandbox/blob/main/docker-compose-denis.yaml) | `/opt/sandbox/secrets/` bind mount |
| File-backed secret resolution | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `_resolve_file_backed_secret` |
| nginx secret shim | [magenticx/agentic_ui/load-secrets-and-exec.sh](../../magenticx/agentic_ui/load-secrets-and-exec.sh) | `/run/secrets/trusted_proxy_secret` → env |
| Session signing keys | [magenticx/dialogue_bridge/core/auth/signing.py](../../magenticx/dialogue_bridge/core/auth/signing.py), [core/vendors/signing/](../../magenticx/dialogue_bridge/core/vendors/signing/) | the keyring, public-key loading, the self-check; `OciSigner`, `AzureKeyVaultSigner`, `FileSigner`, `build_signer` |
| KMS key provider (identical copy per service) | [dialogue_bridge](../../magenticx/dialogue_bridge/core/vendors/keys/), [agents](../../magenticx/agents/core/vendors/keys/), [rag_service](../../magenticx/rag_service/core/vendors/keys/) `core/vendors/keys/` | `OciKeyProvider`, `AzureKeyVaultProvider`, `FileKeyProvider`, `get_key_provider`, `associated_data`, `unwrap.unwrap_secret` (retry, fail closed); copies pinned by `tests/dialogue_bridge/core/test_vendor_keys_copies.py` |
| Wrapped-key resolution | each service's `core/settings.py` | `unwrap.unwrap_secret(...)` calls before `_resolve_file_backed_secret` |
| Parked tokens (v2 envelope) | [magenticx/dialogue_bridge/core/auth/parked.py](../../magenticx/dialogue_bridge/core/auth/parked.py) | `_seal`, `_is_v2`, `_open` |
| Local key settings | [magenticx/.env.example](../../magenticx/.env.example) | § Keys: `KMS_BACKEND`, `KMS_DEV_KEY`, `SESSION_SIGNING_PRIVATE_KEY`, optional `*_WRAPPED` |
| Env var reference | [docs/architecture/configuration.md](configuration.md) | which env var points at each secret |
