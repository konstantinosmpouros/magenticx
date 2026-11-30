# Secrets — What Each One Is and Where It Belongs

Every sensitive value the production stack needs is delivered as a **file**, never as a plaintext environment variable in the compose YAML or the Portainer "Environment variables" dropdown. The core stack uses **Docker Swarm secrets** (namespaced `magenticx_*`, mounted read-only at `/run/secrets/<alias>` on a tmpfs); the plain-Compose siblings (MCP gateway, sandbox runner) use **bind-mounted files**; the session-signing private key is **never delivered at all** — it lives in an OCI KMS HSM; and since plan 48 every encryption and MAC key arrives only as **KMS ciphertext** in the compose env, unwrapped once at boot ([§ Encryption keys in OCI KMS](#encryption-keys-in-oci-kms-plan-48)). This document is the authoritative inventory of every secret across `docker-compose-denis.yaml` and the Dennis composes of the sibling projects ([monitoring](https://github.com/konstantinosmpouros/monitoring), [mcp_gateway](https://github.com/konstantinosmpouros/mcp_gateway), [sandbox](https://github.com/konstantinosmpouros/sandbox)) — what it is, which services consume it, and what breaks without it. It does **not** contain any secret values; those live only in Portainer's Secrets tab, OCI, Microsoft Entra, GitHub environment secrets, or the operator's offline notes.

---

## Services Involved

```mermaid
flowchart LR
    Portainer["Portainer<br/>Secrets tab"] -->|"Swarm secret<br/>(magenticx_*)"| Tmpfs["/run/secrets/<alias><br/>(tmpfs, ro)"]
    Tmpfs -->|"<NAME>_FILE env<br/>→ _resolve_file_backed_secret()"| Py["dialogue_bridge<br/>agents<br/>rag_service"]
    Tmpfs -->|"load-secrets-and-exec.sh<br/>(file → env var)"| Nginx["agentic_ui (nginx)"]
    File["/opt/mcp_gateway/secrets/<br/>mcp_secret.env (bind mount)"] --> Gw["mcp_gateway<br/>(sibling repo)"]
    SbFile["/opt/sandbox/secrets/<br/>(bind mount)"] --> Sb["sandbox_runner<br/>(sibling repo)"]
    KMS["OCI KMS<br/>(HSM signing key)"] -->|"Sign(digest)<br/>API key scoped to Dennis"| Py
    Compose["compose env<br/>&lt;NAME&gt;_WRAPPED<br/>(KMS ciphertext)"] -->|"Decrypt once at boot"| KMSEnc["OCI KMS<br/>(HSM AES keys)"]
    KMSEnc -->|"plaintext key, in memory only<br/>API key scoped to Dennis"| Py
```

---

## How a secret reaches a service

There are five delivery paths; a single service may use more than one.

| Mechanism | Used by | How it works |
| --- | --- | --- |
| **Swarm secret → `*_FILE` env** | the three Python services | The compose `secrets:` list mounts `/run/secrets/<alias>`. A `<NAME>_FILE` env var points at that path; `_resolve_file_backed_secret()` in each `core/settings.py` reads the file, strips it, and feeds the value into a Pydantic `SecretStr`. If `*_FILE` is unset it falls back to the plain env var (this is what local `.env` dev uses). |
| **Swarm secret → env via shim** | `agentic_ui` (nginx) | nginx's `envsubst` can only read env vars, not files. `load-secrets-and-exec.sh` reads `/run/secrets/trusted_proxy_secret` into `$TRUSTED_PROXY_SECRET`, then exec's the TLS entrypoint. The UI gets no other secret. |
| **Swarm secret → file path in config** | `chat_postgres`, `redis`, `grafana`, `alertmanager` | The service's own config consumes the file directly: Postgres `POSTGRES_PASSWORD_FILE`, Redis `$(cat /run/secrets/redis_password)` in its command, Grafana `GF_SECURITY_ADMIN_USER__FILE` / `GF_SECURITY_ADMIN_PASSWORD__FILE`, Alertmanager `password_file:` in `alertmanager.yml`. |
| **Bind-mounted file** | `mcp_gateway`, `sandbox_runner` | Both are plain `docker compose` (not Swarm), so they can't use Swarm secrets. The gateway's upstream MCP-server API keys live in `mcp_secret.env`, passed via `--secrets`; the runner reads copies of two magenticx secrets from `/opt/sandbox/secrets/`. |
| **Key held in an HSM (never delivered)** | `dialogue_bridge` | The session-JWT signing key lives in OCI KMS and is **never delivered to any service**. The bridge holds only an API key (Swarm secret) permitted to request signatures over a digest, from Dennis only. |
| **KMS-wrapped key in the compose env** | the three Python services | `<NAME>_WRAPPED` holds KMS ciphertext (not a secret). `core/security/kms.py` decrypts it once at boot with the service's own OCI API key (a Swarm secret) and keeps the plaintext in process memory. Parked refresh tokens go further: one KMS data key per token, no key in the bridge at all. See [§ Encryption keys in OCI KMS](#encryption-keys-in-oci-kms-plan-48). |

The in-container **alias** (e.g. `openai_api_key`) is intentionally fixed so application code never changes when the external Swarm name is bumped during rotation.

---

## Core stack secrets — `docker-compose-denis.yaml`

Fifteen Swarm secrets, declared at the bottom of the compose with `external: true` and a `magenticx_`-prefixed `name:`. The alias column is both the `secrets:` entry name and the `/run/secrets/<alias>` path. Four of them are plaintext encryption keys that plan 48 replaces with KMS-wrapped values; they stay mounted as a fallback until release **R2**, after which the owner deletes them (eleven remain). Rows marked **R2 retires** say so.

| External Swarm name | Alias / path | Resolved via | Consumed by | Purpose / functionality |
| --- | --- | --- | --- | --- |
| `magenticx_openai_api_key` | `openai_api_key` | `OPENAI_API_KEY_FILE` | `rag_service`, `agents` | OpenAI key for embeddings (rag), every LLM/agent call, and STT / TTS / realtime voice. |
| `magenticx_trusted_proxy_secret` | `trusted_proxy_secret` | `TRUSTED_PROXY_SECRET_FILE` (bridge); shim (nginx) | `dialogue_bridge`, `agentic_ui` | Edge-proxy marker: the UI's nginx injects it as `X-Internal-Proxy-Secret` on every browser request. The bridge uses it only to trust the forwarded client IP (`is_trusted_proxy_request` → `resolve_client_ip`); it authorizes nothing. The bridge refuses to start without it. |
| `magenticx_internal_service_secret` | `internal_service_secret` | `INTERNAL_SERVICE_SECRET_FILE` | `rag_service`, `agents`, `dialogue_bridge` | The credential between services, in the same `X-Internal-Proxy-Secret` header. `require_internal_caller` validates it on every internal hop; `internal_service_headers()` sends it. No longer the base of the async-task launch-token key on Dennis: that key is now its own KMS-wrapped value (`ASYNC_TASKS_LAUNCH_SECRET_WRAPPED`); until R2, `agents` still accepts tokens signed with the old key derived from this secret (`ASYNC_TASKS_LAUNCH_ACCEPT_LEGACY=true`). The derived key remains the fallback only where no launch secret is set at all (local dev). Never given to `agentic_ui`. **Must differ from `magenticx_trusted_proxy_secret`. Missing it = 403 on all internal calls, and the Python services refuse to start.** Must exist **before** the release that references it, or the stack deploy fails. |
| `magenticx_session_token_secret` | `session_token_secret` | `SESSION_TOKEN_SECRET_FILE` | `dialogue_bridge` | **R2 retires.** General-purpose HMAC key (e.g. short-lived DOCX-preview and data-export tokens). **No longer the auth-session secret** — auth is stateless KMS-signed JWTs. Since R1 a fresh key from `SESSION_TOKEN_SECRET_WRAPPED` wins; this file is only the fallback. |
| `magenticx_parked_token_key` | `parked_token_key` | `PARKED_TOKEN_KEY_FILE` | `dialogue_bridge` | **R2 retires.** Since R1 only *reads* the old (v1) parked values; new ones get a KMS data key per token. AES-GCM key (**at least** 32 bytes, base64 or hex; longer is condensed with HKDF) encrypting the refresh tokens of *parked* accounts in Redis, so a Redis-only compromise yields no usable credential. Dedicated rather than derived from `session_token_secret` so it rotates on its own — rotating it signs every parked account out, which must not be a side effect of rotating an unrelated key. Omitted locally: the bridge then derives it from `SESSION_TOKEN_SECRET` (HKDF) rather than ever storing tokens unencrypted. |
| `magenticx_redis_password` | `redis_password` | `REDIS_PASSWORD_FILE` (bridge); `cat` in command (redis) | `dialogue_bridge`, `redis` | Redis AUTH password. Redis holds the per-run inference event-log streams; the bridge reads/writes them over `rediss://`. |
| `magenticx_postgres_password` | `postgres_password` | `POSTGRES_PASSWORD_FILE` (pg); `DATABASE_PASSWORD_FILE` (bridge); `AGENT_RUNTIME_DATABASE_PASSWORD_FILE` (agents) | `chat_postgres`, `dialogue_bridge`, `agents` | Password for the `admin` Postgres role. The bridge connects to `chat_db`; agents connects to the separate `agent_runtime` DB (LangGraph checkpointer) on the same instance. Spliced into each password-less `DATABASE_URL` at settings load. |
| `magenticx_agent_runtime_aes_key` | `agent_runtime_aes_key` | `LANGGRAPH_AES_KEY_FILE` | `agents` | **R2 retires.** AES key for the LangGraph `EncryptedSerializer` — at-rest encryption of checkpoint blobs, conversation files, sources and scratch rows in `agent_runtime`. Empty ⇒ no encryption, so this is what makes stored conversation state ciphertext. Still the live source in R1; the one-time wrap puts **the same value** into `LANGGRAPH_AES_KEY_WRAPPED`, so nothing is re-encrypted. |
| `magenticx_log_redaction_secret` | `log_redaction_secret` | `LOG_REDACTION_SECRET_FILE` | `dialogue_bridge`, `agents`, `rag_service` | **R2 retires.** Shared HMAC key so the hashed `client_ip` (`h:<16hex>`) correlates across services. Since R1 a fresh key from `LOG_REDACTION_SECRET_WRAPPED` wins in all three; this file is only the fallback. Neither set ⇒ each process falls back to a random per-process key (correlation degrades, logs stay private). See [observability.md](../development/observability.md). |
| `langfuse_public_key` | `langfuse_public_key` | `LANGFUSE_PUBLIC_KEY_FILE` | `agents` | Public key of the Langfuse project `magenticx` (agent traces). Copy of `/opt/langfuse/secrets/init_project_public_key`. Must exist **before** the release that references it, or the stack deploy fails. |
| `langfuse_secret_key` | `langfuse_secret_key` | `LANGFUSE_SECRET_KEY_FILE` | `agents` | Secret key of the same project: with it, a caller on the `langfuse` network can write traces into that project. Copy of `/opt/langfuse/secrets/init_project_secret_key`. Rotate with new keys in Langfuse → Project settings → API keys, a versioned Swarm name, and a release. |
| `magenticx_oci_signer_key` | `oci_signer_key` | `OCI_API_PRIVATE_KEY_FILE` | `dialogue_bridge` | API private key of the dedicated OCI principal whose **only** permission is `use keys` on the session-signing HSM key, **and only from Dennis** (IAM network-source condition). It cannot read, export or rotate the key — only request a signature over a digest. OCI API keys carry no expiry date; rotate it on any suspected leak (see below). Without it, new logins and refreshes stop. Since plan 48 the same principal also wraps and unwraps the bridge's encryption keys (policy `DenisBridgeKeysPolicy`), so without it the bridge cannot boot either. |
| `magenticx_agents_oci_key` | `agents_oci_key` | `OCI_API_PRIVATE_KEY_FILE` | `agents` | API private key of OCI principal `DenisAgentsKeyUser` (plan 48): **Decrypt only**, with `DenisAgentRuntimeKey` and `DenisLogRedactionKey`, only from Dennis. Unwraps the agents' keys at boot; without it `agents` cannot start once a `*_WRAPPED` value is set. |
| `magenticx_rag_oci_key` | `rag_oci_key` | `OCI_API_PRIVATE_KEY_FILE` | `rag_service` | API private key of OCI principal `DenisRagKeyUser` (plan 48): **Decrypt only**, with `DenisLogRedactionKey`, only from Dennis. Unwraps the log-redaction key at boot. |
| `magenticx_entra_client_secret` | `entra_client_secret` | `ENTRA_CLIENT_SECRET_FILE` | `dialogue_bridge` | Microsoft Entra app-registration **client secret** for the OIDC relying-party (auth-code + PKCE) sign-in — **the only way into the platform**. The bridge refuses to start without it. **Expires on a calendar date: record it below and rotate before it lapses**, or nobody can sign in. |

> `dialogue_bridge`, `agents`, and `rag_service` **refuse to start** without `internal_service_secret`; the bridge also requires `trusted_proxy_secret` and refuses to start if the two are equal. Outside `development`/`test`, the bridge additionally requires a `session_token_secret`. In **every** environment it requires the Entra config (`entra_client_secret` + tenant/client ids) and the session-signing config (`oci_signer_key` + the KMS settings, or the local-dev file key). Any service with a `<NAME>_WRAPPED` value set **refuses to start** if it cannot unwrap it (no OCI config, KMS refused, or still unreachable after the retries) — it never falls back to the plaintext file in that case.

---

## Encryption keys in OCI KMS (plan 48)

Before plan 48 every encryption and MAC key was a plaintext Swarm secret, so a copy of the file plus a database dump, a backup or a Redis dump decrypted everything offline. Now the master keys are AES-256 keys in OCI KMS HSMs that never leave them. A service holds only KMS ciphertext and an OCI API key that may use **its own** keys, **only from Dennis**. Every unwrap is in OCI Audit, and disabling a key or a policy is a kill switch.

**Release state:** the compose is at R1 (`dialogue_bridge` v2.20.28, `agents` v1.23.32, `rag_service` v1.4.5). In R1 the agent_runtime AES key is still the plaintext Swarm secret until the one-time wrap, and the old plaintext paths remain as fallbacks; R2 removes them. Runbook: [deployment.md § One-time: encryption keys in OCI KMS](deployment.md#one-time-encryption-keys-in-oci-kms-plan-48).

### How a wrapped key reaches a service

| Step | What happens |
| --- | --- |
| Resolution order | `<NAME>_WRAPPED` (KMS ciphertext) → `<NAME>_FILE` → `<NAME>`. The first one set wins. |
| Backend | `KMS_BACKEND=oci` on Dennis (OCI SDK, the service's `OCI_*` settings and API key). `KMS_BACKEND=file` locally: AES-256-GCM under `KMS_DEV_KEY` from `.env`, same format and AAD rules. `file` never reaches KMS. |
| Unwrap | Once, while settings load: `Decrypt(<NAME>_WRAPPED)` with the key in `<NAME>_KMS_KEY_ID`. The plaintext lives only in process memory: never in `os.environ`, settings dumps, logs or traces. No KMS call at runtime. |
| Binding (AAD) | Every call passes `{"app":"magenticx","purpose":"<purpose>","v":"1"}`. A ciphertext copied to another purpose fails to unwrap. **No user, session or device id ever goes to KMS.** |
| Retry | Only "unavailable" (unreachable, 429, 5xx) is retried: 5 attempts, waits of about 2, 4, 8 and 16 s (jittered), about 60 s in all with the timeouts. A refusal or a config error fails at once. |
| Failure | The process exits (fail closed). In a rolling update the old task keeps serving; otherwise Swarm restarts the task. Running containers are never affected by a KMS outage. |

### Wrapped keys in the compose env

KMS ciphertext only, useless without a principal's API key **and** Dennis's IP, so it lives in `docker-compose-denis.yaml` (the repository is public, so the ciphertexts are public) and not in Portainer.

| Compose env | Service(s) | KMS key | Purpose (AAD) | Replaces |
| --- | --- | --- | --- | --- |
| `SESSION_TOKEN_SECRET_WRAPPED` | `dialogue_bridge` | `DenisBridgeKey` | `session_hmac_key` | `magenticx_session_token_secret` (a fresh key: preview and export links minted before R1 stop verifying; they are short-lived) |
| `LOG_REDACTION_SECRET_WRAPPED` | `dialogue_bridge`, `agents`, `rag_service` | `DenisLogRedactionKey` | `log_redaction_key` | `magenticx_log_redaction_secret` (a fresh key, the **same** in all three so hashes correlate; hashes reset at R1) |
| `ASYNC_TASKS_LAUNCH_SECRET_WRAPPED` | `agents` | `DenisAgentRuntimeKey` | `async_launch_key` | the key derived from `internal_service_secret`, still accepted for verify until R2 (`ASYNC_TASKS_LAUNCH_ACCEPT_LEGACY=true`) |
| `LANGGRAPH_AES_KEY_WRAPPED` | `agents` | `DenisAgentRuntimeKey` | `agent_runtime_aes_key` (UTF-8) | `magenticx_agent_runtime_aes_key` — **the same value**, added by the one-time wrap after R1 |

Each `*_WRAPPED` has a matching `*_KMS_KEY_ID` (the key OCID). The parked-token key id is `PARKED_TOKEN_KMS_KEY_ID` (no wrapped value: see below).

### Parked refresh tokens: a KMS data key per token

`park()` asks KMS for a fresh data key (`GenerateDataEncryptionKey` on `DenisBridgeKey`, purpose `parked_dek`), encrypts the token locally with AES-256-GCM (local AAD `(device_id, user_id)`, unchanged), drops the plaintext data key and stores `v2:<wrapped DEK>:<nonce>:<ciphertext>` in Redis. Opening one is one `Decrypt` call. The bridge holds no key for parked tokens; a Redis dump plus every file on Dennis opens nothing off Dennis. Old `v1` values are still read with `parked_token_key` until R2. Details: [authentication-and-session.md § Why parked sessions are server-side](../flows/authentication-and-session.md#why-parked-sessions-are-server-side).

### KMS keys

All in vault `MpourosVault` (root compartment), AES-256, protection mode **HSM**. Together with `DenisSessionSigningKey` they use 5 of the 20 free HSM key versions; every rotation adds one.

| Key | Wraps | Who may use it (permission) |
| --- | --- | --- |
| `DenisAgentRuntimeKey` | agent_runtime AES key, async launch key | `agents` (`KEY_DECRYPT`); `KEY_ENCRYPT` only during the one-time wrap |
| `DenisBridgeKey` | session HMAC key, parked-token data keys | `dialogue_bridge` (`KEY_ENCRYPT` + `KEY_DECRYPT`) |
| `DenisLogRedactionKey` | the shared log-redaction key | `dialogue_bridge`, `agents`, `rag_service` (`KEY_DECRYPT`) |
| `DenisUserSecretsKey` | user-secret data keys | reserved for plan 46 (`secrets_service`); no principal yet |

### Principals and policies

OCI IAM users with **API keys only** (no console password, auth tokens or other credentials). Every policy statement names **one key OCID, one permission and network source `DenisEgress`**; a statement without the network-source condition is a release blocker. Proven 2026-12-01: `Decrypt` with the agents API key from outside Dennis, on real ciphertexts with the right AAD, is refused (`404 NotAuthorizedOrNotFound`).

| Principal | Group | Service | API key (Swarm secret) | Policy |
| --- | --- | --- | --- | --- |
| `DenisTokenSigner` (plan 29) | `DenisTokenSigners` | `dialogue_bridge` | `magenticx_oci_signer_key` | `DenisTokenSignerPolicy` (`KEY_SIGN` on `DenisSessionSigningKey`) + `DenisBridgeKeysPolicy` (3 statements: `KEY_ENCRYPT` and `KEY_DECRYPT` on `DenisBridgeKey`, `KEY_DECRYPT` on `DenisLogRedactionKey`) |
| `DenisAgentsKeyUser` | `DenisAgentsKeyUsers` | `agents` | `magenticx_agents_oci_key` | `DenisAgentsKeysPolicy` (2 statements: `KEY_DECRYPT` on `DenisAgentRuntimeKey` and on `DenisLogRedactionKey`) |
| `DenisRagKeyUser` | `DenisRagKeyUsers` | `rag_service` | `magenticx_rag_oci_key` | `DenisRagKeysPolicy` (1 statement: `KEY_DECRYPT` on `DenisLogRedactionKey`) |

### Rotation

| What | How |
| --- | --- |
| **A KMS master key** (new key version) | OCI console → `MpourosVault` → the key → **Rotate key**. Old ciphertexts keep decrypting (KMS knows which version wrapped them); re-wrap a value under the new version only if you plan to disable the old one. Costs one of the 20 free HSM versions. |
| **A wrapped key itself** (fresh value) | Session HMAC, log redaction and async launch only — never the agent_runtime AES key (its value must stay; re-encrypting every checkpoint is a separate job). In OCI Cloud Shell: `oci kms crypto generate-data-encryption-key --endpoint <crypto endpoint> --key-id <key OCID> --include-plaintext-key false --key-shape '{"algorithm":"AES","length":32}' --associated-data '{"app":"magenticx","purpose":"<purpose>","v":"1"}'`. It returns **only the ciphertext**, so nobody sees the key. Put it in `<NAME>_WRAPPED` in the compose and release. Effects: preview/export links in flight stop verifying (session HMAC), log hashes reset (log redaction: update all three services in one release), in-flight async tasks fail their launch token (async launch). |
| **A principal's API key** | Per principal: add a second API key to the OCI user, create the new Swarm secret under a versioned name (`magenticx_<service>_oci_key_<date>`), point the compose's `secrets:` entry at it and update that service's `OCI_API_KEY_FINGERPRINT`, release, then delete the old API key in OCI and the old Swarm secret. Same procedure as `magenticx_oci_signer_key` (below). |

---

## Monitoring stack secrets — `docker-compose-denis.yml` in the monitoring repo

Three Swarm secrets, created once by hand for the sibling project's Swarm stack `monitoring` ([monitoring](https://github.com/konstantinosmpouros/monitoring)). The stack has no environment variables; its configs are baked into its private `monitoring_*` GHCR images.

| External Swarm name | Alias / path | Resolved via | Consumed by | Purpose / functionality |
| --- | --- | --- | --- | --- |
| `monitoring_grafana_admin_user` | `grafana_admin_user` | `GF_SECURITY_ADMIN_USER__FILE` | `grafana` | Grafana admin login name. |
| `monitoring_grafana_admin_password` | `grafana_admin_password` | `GF_SECURITY_ADMIN_PASSWORD__FILE` | `grafana` | Grafana admin login password. **Both only seed on first `grafana-data` volume init** — changing them later requires wiping the volume or resetting in-app. |
| `monitoring_alert_smtp_password` | `alert_smtp_password` | `password_file:` in `alertmanager.yml` | `alertmanager` | SMTP password so Alertmanager can email alerts to the configured recipient (host/from/to are set in `alertmanager.yml`). |

---

## MCP gateway secret — `docker-compose-denis.yaml` in the mcp_gateway repo

The MCP gateway (sibling project, [mcp_gateway](https://github.com/konstantinosmpouros/mcp_gateway)) runs as **plain `docker compose`** (the dind variant can't run under Swarm), so it cannot consume Swarm secrets. Its upstream API keys are a bind-mounted file.

| Source file (on VM) | Mount → flag | Consumed by | Purpose / functionality |
| --- | --- | --- | --- |
| `/opt/mcp_gateway/secrets/mcp_secret.env` | `→ /app/mcp_secret` (`--secrets`) | `mcp_gateway` | API keys for the upstream MCP servers the gateway spawns (e.g. the **Tavily** API key for web search; `arxiv-mcp-server` needs none). The gateway injects these into the per-server containers it launches. |

> Treat `mcp_secret.env` like any other secret: root-owned, `chmod 600`, created by hand outside the CD checkout in `/opt/mcp_gateway/repo`, never committed. It is not managed by Swarm, so it won't appear in Portainer's Secrets tab.

## Sandbox runner secrets — `docker-compose-denis.yaml` in the sandbox repo

The sandbox runner (sibling project, plain `docker compose`) reads bind-mounted copies of two magenticx Swarm secrets. **Rotating either in magenticx means updating the copy too**, or the runner rejects `agents` (internal service secret) or its log hashes stop correlating (redaction secret). Update the copy at the same time as the Swarm secret. Setup: [sandbox](https://github.com/konstantinosmpouros/sandbox).

| Source file (on VM) | Same value as | Consumed by |
| --- | --- | --- |
| `/opt/sandbox/secrets/trusted_proxy_secret` | `magenticx_internal_service_secret` (the file keeps the sandbox's own name; the value is the service secret) | `sandbox_runner` (refuses to start without it) |
| `/opt/sandbox/secrets/log_redaction_secret` | `magenticx_log_redaction_secret` | `sandbox_runner` |

> **Plan 48 breaks the redaction-key copy.** Since R1 the three mAgenticX services hash with the fresh KMS-wrapped key, which nobody can read in plaintext, so the runner's copy of the old `magenticx_log_redaction_secret` no longer matches: its `client_ip` hashes do not correlate with mAgenticX's. The copy keeps working on its own after R2 deletes the Swarm secret.

---

## Material outside Swarm — OCI KMS and Microsoft Entra

| Secret material | Where it lives | Purpose / functionality |
| --- | --- | --- |
| **OCI KMS signing key** | Key `DenisSessionSigningKey` in vault `MpourosVault` (a default/virtual vault — free tier), protection mode HSM | The RSA-2048 private key that signs every session JWT. **Never exported, never in any container.** Its public key per version is exported to `/opt/magenticx/dialogue_bridge/signing_keys/<kid>.pem` (public, not secret; version 1 of the key is `kid 100`). Rotate by adding a key version — see [authentication-and-session.md § Phase 3](../flows/authentication-and-session.md#phase-3--token-minting-kms-signed-jwts). |
| **The signing principal** | OCI IAM user `DenisTokenSigner` in group `DenisTokenSigners` (Default domain) | Capabilities: **API keys only** — no console password, auth tokens, SMTP, DB or secret keys. One API key, fingerprint `e1:52:33:d4:7c:83:bb:ac:45:1f:ad:29:ee:b8:93:8f` (created 2026-09-26); its private half is `magenticx_oci_signer_key`. |
| **The signing key's IAM policy** | OCI IAM policy `DenisTokenSignerPolicy` + network source `DenisEgress` | `use keys` on the one key, for the one group, with `request.permission = 'KEY_SIGN'` and `request.networkSource.name = 'DenisEgress'` — the network source holds only Denis's reserved public IP (`DenisPublicIP`). Not a value, but security-critical: a policy that drops the network-source condition makes a leaked `magenticx_oci_signer_key` usable from anywhere. Proven 2026-09-26: a Sign call with the real key from outside Denis is refused (`404 NotAuthorizedOrNotFound`). **Denis's egress IP must stay `DenisPublicIP`** — a rebuilt VM with a new IP cannot sign, so nobody can log in, and (plan 48) `dialogue_bridge`, `agents` and `rag_service` cannot unwrap their keys, so they cannot boot. |
| **Encryption master keys** (plan 48) | Keys `DenisAgentRuntimeKey`, `DenisBridgeKey`, `DenisLogRedactionKey`, `DenisUserSecretsKey` in `MpourosVault` (root compartment), AES-256, HSM | Wrap every encryption and MAC key of the stack; never exported. `DenisUserSecretsKey` is reserved for plan 46. See [§ Encryption keys in OCI KMS](#encryption-keys-in-oci-kms-plan-48). |
| **The encryption-key principals** (plan 48) | OCI IAM users `DenisAgentsKeyUser` (group `DenisAgentsKeyUsers`) and `DenisRagKeyUser` (group `DenisRagKeyUsers`); the bridge reuses `DenisTokenSigner` | API keys only. `DenisAgentsKeyUser`: fingerprint `8e:6d:98:33:48:83:df:18:d8:f3:65:d7:61:d5:57:a6`, private half `magenticx_agents_oci_key`. `DenisRagKeyUser`: fingerprint `24:2a:64:61:52:2f:2c:9a:90:37:be:1f:83:d0:7b:cf`, private half `magenticx_rag_oci_key` — this key was exposed in an assistant session on 2026-12-01 and kept by the owner's choice (it can only Decrypt the log-redaction key, only from Dennis); **replace it at the next rotation**. |
| **The encryption-key policies** (plan 48) | OCI IAM policies `DenisBridgeKeysPolicy`, `DenisAgentsKeysPolicy`, `DenisRagKeysPolicy`, all on network source `DenisEgress` | One key OCID, one permission and `DenisEgress` per statement (table in [§ Principals and policies](#principals-and-policies)). The one-time wrap adds a temporary statement giving `DenisAgentsKeyUsers` `KEY_ENCRYPT` on `DenisAgentRuntimeKey`; it is deleted right after. |
| **Entra app registration** | Microsoft Entra ID | Tenant, client id, redirect URIs (production + `http://localhost:8050/...` for local dev), and the client secret surfaced as `magenticx_entra_client_secret`. The allowed security group (`ENTRA_ALLOWED_GROUP_IDS`) decides who may sign in at all. |

### Expiry dates — calendar these

The Entra client secret expires on a date nobody will remember, and its lapsing stops **every new sign-in** (existing sessions keep working until they need to refresh). The OCI API key has no expiry date of its own (OCI API signing keys don't carry one), but it is listed with its rotation procedure because rotating it is the response to any suspected leak:

| Credential | Expires | Rotate by |
| --- | --- | --- |
| `magenticx_entra_client_secret` | *record the date from the Entra app registration* | create a new client secret, create the Swarm secret under a versioned name, bump the compose, redeploy |
| `magenticx_oci_signer_key` | no expiry date (created 2026-09-26) | add a second API key to `DenisTokenSigner`, create the new Swarm secret under a versioned name, update `OCI_API_KEY_FINGERPRINT`, redeploy, then delete the old key |
| `magenticx_agents_oci_key` / `magenticx_rag_oci_key` | no expiry date (created 2026-12-01) | the same, on `DenisAgentsKeyUser` / `DenisRagKeyUser` and that service's `OCI_API_KEY_FINGERPRINT`. The rag key is due for replacement (see above) |
| GHCR pull token (Portainer registry `ghcr`) | *record the date chosen when generating it* | generate a new classic token with only `read:packages`, update Portainer → Registries → `ghcr`, then delete the old token. A lapsed token stops every image update (running tasks keep running) |
| Repository read token (Portainer stack Git auth, if still set) | *record the date chosen when generating it* | the repository is public, so the simplest fix is to remove the credential from the stack's Git settings; otherwise generate a new fine-grained token (only `mAgenticX`, Contents: Read-only), update it in Portainer and delete the old one. A lapsed token that is still configured makes every redeploy fail (running tasks keep running) |

**History — HashiCorp Vault (retired with plan 29, 2026-09-27).** Vault used to hold the login passwords and the session-signing key. Its Transit key's public half stayed accepted as the verify-only `kid 1` so sessions survived the move to KMS, until 2026-10-10. The Vault Portainer stack and its `magenticx_vault_*` Swarm secrets have since been deleted from Dennis; no service reads anything from Vault.

---

## Deployment credentials — GitHub and Portainer

The CD pipeline ([deployment.md](deployment.md)) needs two credentials, plus a third only while Portainer still has one saved, and none lives in Swarm. Pushing images needs none at all: the workflow's own short-lived `GITHUB_TOKEN` (`packages: write`) publishes to GHCR.

| Credential | Where it lives | Purpose / functionality |
| --- | --- | --- |
| **`PORTAINER_WEBHOOK_URL`** | GitHub → repo Settings → **Environments** → `production` → **Environment secrets** | The `magenticx` stack's GitOps webhook. Calling it makes Portainer pull `main` and redeploy — nothing else, so a leak can only redeploy what is already on `main`. Only the `cd` job reads it, and `cd` runs only after `ci` has published — a push to `main` that changed `docker-compose-denis.yaml`, or a manual run, by the repository owner; a pull request's check never reaches `cd`. The `production` environment allows deployments from `main` only and has no required reviewers, so only the `cd` job on `main` can read it. Regenerate in Portainer (stack → GitOps → webhook) if exposed. |
| **GHCR pull token** | Portainer → Registries → `ghcr` (password field) | Classic GitHub token with **only** `read:packages`, so Swarm can pull the private images. Cannot push, cannot read code. **Expires — record the date above.** |
| **Repository read token** (only if still saved) | Portainer → the `magenticx` stack's Git authentication (saved credential `mAgenticX read`) | Fine-grained GitHub token for **only** the `mAgenticX` repository, **Contents: Read-only**. It was needed while the repository was private; the repository is public now, so Portainer can pull `main` without it. Cannot write, cannot see other repositories. **Expires — record the date above, or remove it.** |

The sibling projects keep their own deploy credentials in their own repositories' `production` environments: monitoring its Portainer webhook, and mcp_gateway / sandbox a Tailscale OAuth client and a forced-command SSH key that can only run that project's deploy script on Dennis.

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
- **Swarm secrets are immutable — rotation uses a versioned name + fixed alias.** Bump the `name:` (e.g. `magenticx_openai_api_key_2026q3`), keep the alias (`openai_api_key`) constant, create the new secret in Portainer, redeploy (rolling update), then delete the old one. Application code never changes because `/run/secrets/openai_api_key` is stable.
- **`POSTGRES_PASSWORD_FILE` only takes effect on first data-dir init.** To move an existing cluster onto the secret, `ALTER USER admin WITH PASSWORD '<new>'` from the container console **before** deploying the revision that switches the bridge/agents to the file-backed password.
- **An unreadable `*_FILE` is fail-loud.** `_resolve_file_backed_secret()` raises if the `*_FILE` path is set but unreadable, rather than silently falling through to a plain env var — so a permission slip surfaces as a startup crash, not a silent wrong-value boot.
- **The log-redaction secret is fail-safe, not fail-loud — unless it is wrapped.** With neither a wrapped value nor a file, each service hardens to a random per-process key; logs stay private but the `client_ip` hash stops correlating across services/restarts. With `LOG_REDACTION_SECRET_WRAPPED` set (Dennis since R1), a failed unwrap stops the boot instead.
- **`DenisPublicIP` now gates boot, not only login.** Every KMS policy is limited to network source `DenisEgress`. A rebuilt VM that egresses from a new IP cannot unwrap, so `dialogue_bridge`, `agents` and `rag_service` exit at boot (and nobody can log in). Re-attach `DenisPublicIP`; never widen `DenisEgress` or drop the condition.
- **KMS is a boot dependency of the three Python services.** A KMS outage at boot costs about 60 s of retries, then the task exits and Swarm restarts it (in a rolling update the old task keeps serving). Running containers are unaffected; only parking or switching an account needs KMS at runtime.
- **Wrapped values are public, on purpose.** The compose (and so the public repository) holds the `*_WRAPPED` ciphertexts. They are useless without a principal's API key **and** Dennis's IP. Never put a plaintext key there, and never copy a ciphertext to another env name: the AAD purpose makes it fail to unwrap.
- **Blast radius, highest first:** `magenticx_postgres_password` (all chat + agent state), the OCI principals' API keys and the KMS IAM policies (`magenticx_oci_signer_key` signs every session JWT and opens parked tokens; `magenticx_agents_oci_key` opens checkpoints, files and sources — all only from Dennis, as long as every statement keeps its `DenisEgress` condition), `magenticx_openai_api_key` (cost + data egress), `magenticx_internal_service_secret` (internal trust boundary), `magenticx_agent_runtime_aes_key` (checkpoint confidentiality, offline — until R2 deletes it). Rotate these first on any suspected exposure.
- **Local dev needs none of this.** Copy `magenticx/.env.example` to `magenticx/.env` (gitignored); with no `*_FILE` vars set, settings read the plain env vars from it, and the dev defaults fill in the rest (random redaction secret). `KMS_BACKEND=file` with `KMS_DEV_KEY` stands in for OCI KMS (parked accounts need it), and `SESSION_SIGNING_PRIVATE_KEY` is the dev signing key as a one-line PEM with `\n`. There is no `magenticx/secrets/` folder. Local dev still needs the `ENTRA_*` values for the shared app registration. See `CLAUDE.md` § Local Development Setup.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Core stack secret declarations | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) | top-level `secrets:` block, per-service `secrets:` lists |
| Monitoring stack secrets | [monitoring/docker-compose-denis.yml](https://github.com/konstantinosmpouros/monitoring/blob/main/docker-compose-denis.yml) | `grafana_admin_user`, `grafana_admin_password`, `alert_smtp_password` |
| MCP gateway secret file | [mcp_gateway/docker-compose-denis.yaml](https://github.com/konstantinosmpouros/mcp_gateway/blob/main/docker-compose-denis.yaml) | `--secrets` flag + `mcp_secret.env` bind mount |
| Sandbox runner secret files | [sandbox/docker-compose-denis.yaml](https://github.com/konstantinosmpouros/sandbox/blob/main/docker-compose-denis.yaml) | `/opt/sandbox/secrets/` bind mount |
| File-backed secret resolution | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `_resolve_file_backed_secret` |
| nginx secret shim | [magenticx/agentic_ui/load-secrets-and-exec.sh](../../magenticx/agentic_ui/load-secrets-and-exec.sh) | `/run/secrets/trusted_proxy_secret` → env |
| Session signing keys | [magenticx/dialogue_bridge/core/auth/signing.py](../../magenticx/dialogue_bridge/core/auth/signing.py) | KMS signer, public-key loading, the self-check |
| KMS key provider (one copy per service) | [dialogue_bridge](../../magenticx/dialogue_bridge/core/security/kms.py), [agents](../../magenticx/agents/core/security/kms.py), [rag_service](../../magenticx/rag_service/core/security/kms.py) `core/security/kms.py` | `OciKeyProvider`, `FileKeyProvider`, `associated_data`, `unwrap_secret` (retry, fail closed) |
| Wrapped-key resolution | each service's `core/settings.py` | `kms.unwrap_secret(...)` calls before `_resolve_file_backed_secret` |
| Parked tokens (v2 envelope, v1 read) | [magenticx/dialogue_bridge/core/auth/parked.py](../../magenticx/dialogue_bridge/core/auth/parked.py) | `_seal`, `_open_v2`, `_open_v1` |
| One-time wrap of the agent_runtime key (deleted in R2) | [magenticx/agents/core/security/kms_wrap_existing.py](../../magenticx/agents/core/security/kms_wrap_existing.py) | `wrap_existing_key` (encrypt, round-trip check, ciphertext to stdout) |
| Local key settings | [magenticx/.env.example](../../magenticx/.env.example) | § Keys: `KMS_BACKEND`, `KMS_DEV_KEY`, `SESSION_SIGNING_PRIVATE_KEY`, optional `*_WRAPPED` |
| Env var reference | [docs/architecture/configuration.md](configuration.md) | which env var points at each secret |
