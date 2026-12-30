# Deployment — GitHub CD to Dennis

Production runs on **Dennis** (Oracle Cloud ARM64 VM, Docker Swarm), and every application release reaches it the same way: the image tags in [`magenticx/docker-compose-denis.yaml`](../../magenticx/docker-compose-denis.yaml) are the release, and [`.github/workflows/pipeline.yml`](../../.github/workflows/pipeline.yml) turns them into running services in two jobs: **`ci`** tests, then builds and publishes the images; **`cd`** only deploys. A release starts when a push to `main` changes `docker-compose-denis.yaml` (merging a pull request included), or when the repository owner clicks **Actions → CI/CD → Run workflow** on `main`; once the tests are green, the image steps of `ci` build each new tag natively on an ARM64 GitHub runner (one step per service), scan it and publish it to the **GitHub Container Registry** (`ghcr.io`, private packages). Only when every image is published does `cd` run: it runs in the GitHub environment **`production`** (= Dennis), calls a **Portainer stack webhook** — Portainer, which manages the stack, pulls `main` from the public repository itself and runs the Swarm rolling update — and watches the public site until the new versions answer. This pipeline never connects to Dennis over SSH, and Portainer stays the one thing that deploys, so the stack remains fully Portainer-managed. The webhook URL can do exactly one thing — redeploy what `main` already holds — which is why it is the trigger rather than a Portainer API key, which would be admin over the whole VM.

---

## Services Involved

```mermaid
flowchart LR
    You["push to main changing docker-compose-denis.yaml<br/>(or Run workflow)"] --> GHA["GitHub Actions<br/>pipeline.yml: ci → cd"]
    GHA -->|"docker push (GITHUB_TOKEN)"| GHCR["ghcr.io<br/>private packages"]
    GHA -->|"POST webhook (HTTPS via Cloudflare → NPM)"| Portainer["Portainer on Dennis"]
    Portainer -->|"git pull main"| GitHub["github.com repo (public)"]
    Portainer -->|"docker stack deploy --with-registry-auth"| Swarm["Swarm stack 'magenticx'"]
    Swarm -->|"pull images (read:packages token)"| GHCR
    GHA -->|"poll /api/health + /version.txt"| Site["agents.magenticx.com"]
```

---

## A Release — Full Sequence

The workflow has two jobs. **`ci`** is one job with a step per service: it runs on every push and pull request (on `ubuntu-24.04-arm`, since the images are built there), works out whether the change touched `docker-compose-denis.yaml`, tests every service, and — only when every test is green and the yml changed — runs one image step per service: it **publishes** the new tags (build, scan, push) for a push to `main` or a manual run, and **checks** them (build + scan, nothing pushed) for a pull request. **`cd`** deploys and builds nothing: it runs only after `ci` has published — never for a pull request — and tells Portainer to deploy.

```mermaid
sequenceDiagram
    participant Y as You
    participant CI as ci (arm64)
    participant G as GHCR
    participant CD as cd
    participant PT as Portainer (Dennis)
    participant S as Swarm

    Y->>CI: push to main changing the yml (or Run workflow)
    CI->>CI: tests green
    CI->>CI: refuse unless the repository owner started the run
    loop one step per service
        CI->>G: manifest inspect <tag>
        alt tag already published
            G-->>CI: exists → skip (never overwritten)
        else new tag
            CI->>CI: docker build --platform linux/arm64 --build-arg APP_VERSION=<tag>
            CI->>CI: Trivy: fixable CRITICAL? → job fails, nothing pushed, nothing deployed
            CI->>G: docker push
        end
    end
    CI->>G: anonymous pull of every image must be refused (private)
    CI-->>CD: every image published
    CD->>CD: refuse unless the repository owner started the run
    CD->>PT: POST stack webhook
    PT->>PT: git pull main
    PT->>S: stack deploy (new tags → Swarm pulls them)
    S->>S: rolling update, start-first; unhealthy → automatic rollback
    loop every 20 s, up to 15 min
        CD->>S: GET /api/health (.version) + /version.txt
    end
    CD-->>CD: green when both report the compose tags
```

---

## Phase 1 — Trigger: the yml changed

`docker-compose-denis.yaml` is the release, so a change to it is what starts the image steps of `ci` (and after them `cd`). The `ci` job works that out with `git diff` over the push range (`before..sha`) or the pull request's range (`base..merge`) — GitHub's push payload for Actions carries no file lists — and sets `release=true|false` for the image steps (and `deploy` for `cd`). A manual run always counts as a release.

| Event | `ci`'s image steps / `cd` do |
| --- | --- |
| Push to `main` that changed the yml (merging a PR included) | **publish** — `ci` builds and pushes, then `cd` deploys and verifies. Automatic |
| **Run workflow** on `main` | **publish** — whether or not the yml changed (without a new tag it changes nothing) |
| Pull request that changes the yml | **check** — `ci` builds + scans each new tag; nothing pushed, `cd` does not run |
| Anything else (docs-only push, PR not touching the yml, Run workflow on another branch) | nothing — CI only |

A pull request never publishes: Portainer only ever deploys `main`, so its images could not go live before the merge anyway, and publishing would permanently take the tag (tags are never overwritten) with code that is not merged yet. The merge is a push to `main`, and that releases. A publish run **fails closed** unless the repository owner (`github.triggering_actor`) pushed or started it, so a collaborator given write access later still cannot ship. One `ci` run per branch at a time (`ci-<ref>`, so two releases never build the same tag at once) and one deploy at a time (`deploy-production`); a PR's run is superseded by the PR's next push. GitHub keeps only the newest *waiting* run of a group, so if a release push is still waiting when another push to `main` lands, it is cancelled — re-run it with **Run workflow**.

---

## Phase 2 — Build: one step per service

Each service is one step running [`.github/scripts/release_image.sh`](../../.github/scripts/release_image.sh) on `ubuntu-24.04-arm` (native ARM64 — no QEMU; free for a public repository). `agents` is built with one more folder, the user guide (`--build-context user_guide=…`, `additional_contexts` in the local compose), which its Dockerfile copies in. It reads the service's tag from the compose file and asks GHCR whether it already exists. **Tags are immutable**: an existing tag is never rebuilt or pushed again, so a tag always names the same bytes, a re-run is harmless, and rolling back to an old tag is always possible. If the registry answer is ambiguous (network trouble rather than "not found"), the step fails instead of guessing, because a wrong guess would overwrite a published tag. Any failed step stops the job, and `cd` needs `ci`, so a half-built release never deploys.

The tag is baked in as `APP_VERSION`: the Python services stamp it on every log line (`"version"`), the bridge reports it on `/health`, and the UI serves it as `/version.txt`. A Trivy scan rejects any image with a **fixable** CRITICAL vulnerability — the image is never pushed. After the builds, every image named in the compose file is pulled with **no credentials**; if that works the image is public, and the job fails before deploying.

| Key fact | Value / detail |
| --- | --- |
| Image name | `ghcr.io/konstantinosmpouros/magenticx_<service>:vX.Y.Z` — prefixed like OrthodoxAI's `orthodoxai_<service>`, since GHCR packages share one account-wide namespace |
| Push credential | the workflow's own `GITHUB_TOKEN` (`packages: write`) — nothing stored |
| Labels | `org.opencontainers.image.source` (links the package to this repo), `.revision` (commit), `.version` (tag) |
| Scanner | `ghcr.io/aquasecurity/trivy:0.75.0`, pinned by digest; `--severity CRITICAL --ignore-unfixed` |
| Actions | only GitHub's own (`checkout`, `setup-python`, `setup-node`, `upload-artifact`), each pinned to a commit SHA — everything else is the runner's own `docker`, `curl`, `python3` |
| Images | six: `dialogue_bridge`, `agents`, `agentic_ui`, `mcp_gateway` — the egress proxy, built from `magenticx/mcp_gateway/egress/` like the others (`release_image.sh mcp_gateway mcp_gateway/egress`, the second word its folder; ARM64, Trivy, in the private-image check). Its Dockerfile compiles Stripe Smokescreen v1.0.1 from a pinned commit (`SMOKESCREEN_COMMIT`, checked after the fetch, so a moved tag cannot change what is built) onto `distroless/static:nonroot` by digest; `APP_VERSION` is only a label there — `mcp_servers`, our own MCP servers, from `magenticx/mcp_gateway/servers/` — and `setup`, the one-shot per-service Postgres roles job (Alpine + the psql client; `APP_VERSION` is a label; [§ Per-service DB roles](#per-service-db-roles--setup-r1--r2)) |
| Documentation site | `agentic_ui`'s image also carries the public documentation ([`magenticx/agentic_ui/docs`](../../magenticx/agentic_ui/docs/README.md), static files), built in a stage of its own in the same Dockerfile. The app's stage copies its sources by name, so a change to the documentation does not rebuild the app. CI builds and verifies it in the step "agentic_ui — build". nginx serves it at `/docs` to anyone, with the app's security headers and a 404 of its own. A change to the text alone is still a release: bump `agentic_ui`'s tag |

---

## Phase 3 — Deploy and verify

The `cd` job builds nothing: it runs in the `production` environment and POSTs the webhook stored there as the environment secret `PORTAINER_WEBHOOK_URL`. Portainer pulls `main` and redeploys; Swarm resolves each tag to its digest and only restarts services whose image or spec actually changed. The webhook returns before Swarm finishes, and the old tasks keep answering until the new ones are healthy, so a plain 200 proves nothing: the job polls `https://agents.magenticx.com/api/health` (`version`) and `/version.txt` until they equal the `dialogue_bridge` and `agentic_ui` tags in the compose file, for up to 15 minutes. `agents` is internal and not reachable from outside; it is guarded by its Swarm healthcheck and the automatic rollback.

| Key fact | Value / detail |
| --- | --- |
| Update order | `start-first` — the old task serves until the new one is healthy |
| Shutdown (`dialogue_bridge`) | `stop_grace_period: 60s` (Docker's default is 10 s) and uvicorn `--timeout-graceful-shutdown 15`: on SIGTERM open connections get 15 s, then the scheduler drains — it stops claiming and finishes the fires it already claimed, up to `SCHEDULER_DRAIN_TIMEOUT_SECONDS` (20 s) — well inside the grace period. A fire cut off anyway stays in the firing ledger and the new task's sweeper re-fires it ([scheduled tasks § Shutdown drain](../flows/scheduled-tasks.md#shutdown-drain)) |
| Failed update | `failure_action: rollback` on all four app services, `mcp_gateway` and `mcp_servers` — an image that never turns healthy reverts by itself |
| GitHub environment | `production`: deployment branches `main` only, no required reviewers, holds `PORTAINER_WEBHOOK_URL`. The sibling projects use the same environment name and rules |

---

## Day to Day

| You do | What happens |
| --- | --- |
| Open a pull request that bumps a tag in `docker-compose-denis.yaml` — **patch only** (`v1.21.14 → v1.21.15`) | `ci` **check**: the new image builds and passes the scan, nothing is published |
| Merge it (or push the bump straight to `main`) | `ci` tests and **publishes** the new tag, then `cd` has Portainer pull `main` and deploy, and goes green when the new versions answer |
| **Actions** → **CI/CD** → **Run workflow** → `main` | re-runs a release by hand (e.g. after a failed one) |
| **Roll back** | revert the tag in the compose file and push / merge — the old image is still in GHCR. For an emergency, Portainer → Services → *service* → **Rollback** |

---

## Setting Up the Stack in Portainer (runbook)

The stack moved from Docker Hub to this flow once, in 2026; Docker Hub is no longer used. These are the steps to set it up again, for example after rebuilding Dennis. Do them in order. The first run publishes the images; the stack is created in step 5.

**1. Run CD once.** **Actions** → **CI/CD** (left list) → **Run workflow** → Branch `main` → **Run workflow**. After the tests, the image steps of `ci` publish every tag GHCR doesn't have yet and the privacy check passes; `cd`'s webhook step then **fails on purpose** if `PORTAINER_WEBHOOK_URL` does not exist yet.

**2. Check the packages** at `github.com/konstantinosmpouros?tab=packages`: seven `magenticx_*` packages (`magenticx_mcp_gateway`, `magenticx_mcp_servers` and `magenticx_setup` included), **Private**, each linked to `mAgenticX`.

**3. GitHub — a GHCR pull token for Dennis.** Avatar → **Settings** → **Developer settings** → **Personal access tokens** → **Tokens (classic)** → **Generate new token (classic)** (fine-grained tokens cannot read GHCR):

| Field | Value |
| --- | --- |
| Note | `Dennis Portainer — GHCR pull` |
| Expiration | 1 year — record the date in [secrets.md § Expiry dates](secrets.md) |
| Scopes | **only** `read:packages` |
| | **Generate token** → copy it once |

**4. Portainer — registry.** **Registries** → **Add registry** → **Custom registry**:

| Field | Value |
| --- | --- |
| Name | `ghcr` |
| Registry URL | `ghcr.io` |
| Authentication | ☑ — Username `konstantinosmpouros`, Password = the token from step 3 |
| | **Add registry** |

**5. Portainer — the stack.** If a `magenticx` stack already exists, back up both databases first (on Dennis), then delete it and wait until its networks are gone (`sudo docker network ls | grep magenticx_` prints nothing — deploying earlier fails with "network already exists"). External secrets, external networks (`proxy`, `sandbox`) and named volumes (`chat_convs`, `magenticx_data`) stay. `mcp_net` and `mcp_egress_net` belong to the stack and are recreated with it.

```bash
PG=$(sudo docker ps -q -f name=magenticx_chat_postgres)
sudo docker exec "$PG" pg_dump -U admin -d chat_db -Fc > ~/chat_db_$(date +%F).dump
sudo docker exec "$PG" pg_dump -U admin -d agent_runtime -Fc > ~/agent_runtime_$(date +%F).dump
```

**Stacks** → **Add stack**:

| Field | Value |
| --- | --- |
| Name | `magenticx` — **the same name**, so the existing volumes and secrets re-attach |
| Build method | **Repository** |
| Authentication | off — the repository is public |
| Repository URL | `https://github.com/konstantinosmpouros/magenticx` |
| Repository reference | `refs/heads/main` |
| Compose path | `magenticx/docker-compose-denis.yaml` |
| GitOps updates | ☑ → Mechanism **Webhook** → **copy the webhook URL** |
| Re-pull image / Force redeployment | leave **off** — Business Edition only, and not needed: every release is a new tag (so the service spec changes and Swarm pulls it) and a new commit (so Portainer has something to deploy) |
| Skip TLS Verification | **off** |
| Environment variables | none |
| | **Deploy the stack** |

Labels can differ slightly between Portainer versions. If GitOps updates offers only **Polling**, stop there — the `cd` job assumes a webhook and needs adjusting first.

**6. Verify:** `sudo docker service ls` shows every `magenticx_*` service `1/1` (the one-shot `magenticx_setup` shows `0/1`, its task **Complete**); `https://agents.magenticx.com/api/health` returns the `dialogue_bridge` tag as `"version"`; `https://agents.magenticx.com/version.txt` returns the `agentic_ui` tag; Microsoft sign-in works.

**7. GitHub — store the webhook and finish the run.** Repo → **Settings** → **Environments** → `production` (create it if missing: **Deployment branches and tags** → **Selected branches** → `main`; no required reviewers) → **Environment secrets** → **Add environment secret**: Name `PORTAINER_WEBHOOK_URL`, Value = the URL from step 5 → **Add secret**. Then open the run from step 1 → **Re-run jobs** → **Re-run failed jobs**. Only `cd` re-runs (the images are published), the webhook redeploys (a no-op now) and the job goes green — the pipeline is proven end to end.

---

## One-time: encryption keys in OCI KMS (plan 48)

Plan 48 moved every encryption and MAC key into OCI KMS ([secrets.md § Encryption keys in OCI KMS](secrets.md#encryption-keys-in-oci-kms-plan-48)). It shipped in two releases with a one-time wrap between them, so no data was re-encrypted and nobody was signed out.

| Step | What | State |
| --- | --- | --- |
| K0 | The four KMS keys, principals `DenisAgentsKeyUser` / `DenisRagKeyUser`, the three `Denis*KeysPolicy` policies, the Swarm secrets `magenticx_agents_oci_key` / `magenticx_rag_oci_key`, the three fresh wrapped keys | Done 2026-12-01 |
| **R1** | `dialogue_bridge` v2.20.28, `agents` v1.23.32, `rag_service` v1.4.5: session HMAC, log-redaction and async-launch keys unwrapped at boot; parked tokens become per-token KMS envelopes | Done 2026-12-01 |
| Wrap | The existing agent_runtime AES key wrapped under `DenisAgentRuntimeKey` on Dennis, under a temporary `KEY_ENCRYPT` policy deleted right after; the result is `LANGGRAPH_AES_KEY_WRAPPED` (the same value, so old conversations still open) | Done 2026-12-01 |
| **R2** | `dialogue_bridge` v2.20.29, `agents` v1.23.33, `rag_service` v1.4.6: the compose no longer mounts the four plaintext key secrets; the one-shot wrap command, the parked v1 read and HKDF fallback, and the old launch-key verify are deleted | Done 2026-12-01 |

**Remaining operator step (plan 48):** once R2 is deployed (CD green, old conversations open on Dennis), Portainer → **Secrets** → delete `magenticx_agent_runtime_aes_key`, `magenticx_parked_token_key`, `magenticx_session_token_secret` and `magenticx_log_redaction_secret`. Not before: deleting a Swarm secret the running compose still references makes the next stack deploy fail. `tests/dialogue_bridge/core/test_kms_compose.py` fails if any of the four, or its `*_FILE` env var, comes back into the Dennis compose.

---

## Plan 46 release — per-user MCP servers and the egress proxy

The release that ships plan 46 adds the `mcp_gateway` service (a new image), the per-user secrets store and the MCP registry (migrations `0057`–`0059`, run by the bridge at start), and retires the Docker MCP Gateway sibling project. See [mcp-servers](../flows/mcp-servers.md) and [secrets § The per-user secrets store](secrets.md#the-per-user-secrets-store-plan-46).

**Before the release** (owner, by hand — the stack deploy fails or the store stays closed otherwise):

| # | Where | What |
| --- | --- | --- |
| 1 | OCI → the bridge's KMS policy (`DenisBridgeKeysPolicy` or a policy of its own) | Two statements letting the group `DenisTokenSigners` use `DenisUserSecretsKey` only, one with `KEY_ENCRYPT` and one with `KEY_DECRYPT`, each only from `DenisEgress` — exact text in [secrets.md § The KMS key, its version label, and the policy](secrets.md#the-kms-key-its-version-label-and-the-policy). Without them the bridge still boots, but every secret write or open answers 503 `secrets_unavailable`. |

`USER_SECRETS_KMS_KEY_ID` and `USER_SECRETS_KMS_KEY_VERSION` (the key's current version OCID) are already in `docker-compose-denis.yaml`; they are identifiers, not secrets. A later key rotation is a compose change too — the runbook is in [secrets.md § Rotating `DenisUserSecretsKey`](secrets.md#rotating-denisusersecretskey).

**Collation rebuild (`setup` v1.0.1, step `20_collation`).** The floating `pgvector/pgvector:pg16` image moved Dennis' glibc from 2.36 to 2.41 under the existing databases, so Postgres warned of a collation version mismatch on all four. The step reindexes each mismatched database concurrently and refreshes its version; it does nothing when the versions match, so the next glibc change is handled by the next `setup` run (any `setup` tag bump).

**First release:** the new package `magenticx_mcp_gateway` is created by the push. If it comes out public, the `Verify every image is private` step fails the release — set it **Private** (package settings → Danger Zone → Change visibility) and re-run.

**After it is live** (CD green, a user's server tests and runs through `mcp_gateway`) — retire the old sibling on Dennis:

| # | What |
| --- | --- |
| 1 | Stop the old `mcp_gateway` compose project (`docker compose -p mcp_gateway down` in its folder) |
| 2 | Remove `/opt/mcp_gateway/` and `/opt/deploy/mcp_gateway.sh`, and the deployer key's `authorized_keys` entry that forced that script |
| 3 | `docker network rm mcp_gateway` — the old external overlay; nothing in the stack references it any more |
| 4 | GitHub: disable the sibling repository's `production` environment and archive the repository |
| 5 | The workspace `CLAUDE.md` row for `mcp_gateway/` — the owner's edit |
| 6 | Portainer → **Secrets**: delete `magenticx_tavily_api_key` if it was ever created — no compose references it (there are no built-in MCP servers; Tavily is a custom server a user adds with their own key) |

**Locally**, once: `docker compose -p mcp_gateway down` (the old sibling), `docker network rm mcp_net` (the old fixed-name network the sibling joined; the stack's own `mcp_net` is project-scoped now), and drop any `TAVILY_API_KEY=` line from `magenticx/.env` (nothing reads it).

---

## Plan 47 release — model providers and per-user keys

The release that ships plan 47 removes the platform's OpenAI key: every model, embedding and retrieval call runs on the user's own provider key ([keys-and-providers](../flows/keys-and-providers.md)). The compose no longer mounts `openai_api_key` in `agents` or `rag_service`, the `agents` entrypoint loses its secret-to-env wrapper, and the bridge runs migrations `0065`–`0071` at start: `user_providers` and `user_agent_model_overrides`, `message_embeddings` of any dimension (the model stored as the full spec), the user's embedding model, `user_model_servers` (custom servers), `user_providers.options` (Anthropic workspace id) and `users.time_zone` / `locale`. The agents service creates `agent_runtime.model_catalog` on boot and fills it from models.dev at once. See [conversation-embeddings](../flows/conversation-embeddings.md).

**Before the release:** nothing to create in Portainer. `MODEL_OVERRIDES` and `LLM_ENDPOINTS` are optional and not in the compose; their defaults (none) apply.

**After it is live** (CD green, chats run on a user's own key) — and after a day of normal use:

| # | Where | What |
| --- | --- | --- |
| 1 | Portainer → **Secrets** | Delete `magenticx_openai_api_key` — no compose references it any more. Not before the release is live: deleting a secret the running compose still mounts makes the next stack deploy fail. |
| 2 | OpenAI → API keys | Revoke the old platform key, after confirming Orthodox AI runs on its own, different key (`orthodoxai_openai_api_key`) — revoking a shared key would stop the kiosk. |

**What users see:** nobody can chat until they set up a provider in **Settings → Providers** (a run without an active provider is refused with a prompt to add one). Search over past conversations (`search_past_conversations`, "Reference chat history") needs OpenAI or Google turned on there: the bridge then chooses the user's **embedding model** by itself and their messages are embedded in the background on their own key. Existing `text-embedding-3-small` vectors are kept and stay searchable for a user whose model is `openai:text-embedding-3-small` (OpenAI's default).

---

## Per-service DB roles — `setup` (R1 → R2)

The bridge and agents each have their own Postgres login, so neither can read, drop or rewrite the other's database (until 2026-12-10 both used the `admin` superuser). The one-shot service `setup` ([`magenticx/setup/`](../../magenticx/setup/)) makes them. On every run it connects as `admin` (on Dennis `sslmode=verify-full` against `/opt/magenticx/postgres/tls/ca.crt`), waits for Postgres, applies the state below idempotently, logs `setup: roles applied (bridge_app → chat_db, agents_app → agent_runtime)` and exits 0.

| What `setup` does | Detail |
| --- | --- |
| Roles | Creates `bridge_app` and `agents_app` if missing: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` |
| Passwords | Re-syncs both from `BRIDGE_DB_PASSWORD(_FILE)` / `AGENTS_DB_PASSWORD(_FILE)` on every run; refuses (exit 1) if any two of the three Postgres passwords match |
| Databases | Creates `agent_runtime` if missing (the agents service no longer does); `bridge_app` owns `chat_db`, `agents_app` owns `agent_runtime` |
| Objects | Moves every non-extension object in each database's `public` schema (tables, sequences, types, functions) to that database's role |
| Isolation | `REVOKE ALL ON DATABASE chat_db, agent_runtime, postgres, template1 FROM PUBLIC`: neither role can connect to the other's database |
| pgvector | `CREATE EXTENSION IF NOT EXISTS vector` in `chat_db` (installing it needs a superuser; the bridge's migration `0010` then finds it) |

On Dennis it is a Swarm service with `restart_policy: on-failure` (it retries until it succeeds, then shows **Complete** in Portainer) and re-runs whenever its spec changes: a new tag or a rotated secret name. Locally it is a compose service with `restart: "no"` that the bridge and agents wait for (`service_completed_successfully`).

It shipped in **two releases**, because Swarm has no `depends_on`: with `start-first` updates, a bridge already configured for `bridge_app` could start before `setup` had created the role. A rebuilt Dennis needs no such split: the services restart until `setup` has run.

| Step | What | State |
| --- | --- | --- |
| Before R1 | The Swarm secrets `magenticx_bridge_db_password` and `magenticx_agents_db_password`, each a fresh `openssl rand -hex 24`, all different from `magenticx_postgres_password`. The stack deploy fails without them. | Done 2026-12-09 |
| **R1** | Adds `setup` (`magenticx_setup:v1.0.0`) with the two new secrets; `agents` v1.24.6 stops creating `agent_runtime`. The bridge and agents still connected as `admin`. | Live 2026-12-10 (`setup` Complete, roles verified) |
| **R2** | The bridge's `DATABASE_URL` user becomes `bridge_app` with `DATABASE_PASSWORD_FILE=/run/secrets/bridge_db_password`; the agents' `AGENT_RUNTIME_DATABASE_URL` user becomes `agents_app` with `AGENT_RUNTIME_DATABASE_PASSWORD_FILE=/run/secrets/agents_db_password`. Both lose the `postgres_password` secret, which then stays only with `chat_postgres` and `setup`. | Live 2026-12-10 (bridge_app + agents_app connected; admin only in Postgres and setup) |

**First release:** the new package `magenticx_setup` is created by the push. If it comes out public, the `Verify every image is private` step fails the release — set it **Private** (package settings → Danger Zone → Change visibility) and re-run.

**Rotation** (either service password): create a new versioned Swarm secret (e.g. `magenticx_bridge_db_password_<date>`), point the compose's top-level `name:` at it and release. The changed spec re-runs `setup`, which sets the new password, and the service restarts on the new secret. Delete the old secret afterwards.

**Locally:** nothing to do. `BRIDGE_DB_PASSWORD` / `AGENTS_DB_PASSWORD` in `magenticx/.env` are optional (dev defaults `magenticx-dev-bridge-db` / `magenticx-dev-agents-db`); the local compose already connects as the two roles.

---

## Vendor-agnostic core release (plan 55)

The release that ships plan 55 moves every cloud and identity vendor behind `core/vendors/` ([overview § Vendors behind one interface per capability](overview.md#vendors-behind-one-interface-per-capability)). Dennis keeps the same vendors — OCI KMS, OCI signing, Microsoft Entra — so nothing changes in OCI, Entra or Portainer, and every existing KMS ciphertext still opens (the OCI format is unchanged). Oracle sign-in came after it, with the Swarm secret `magenticx_oracle_client_secret`.

| What | Why it matters |
| --- | --- |
| `SESSION_SIGNING_BACKEND=kms` → `oci` in `docker-compose-denis.yaml` | **Must ship in the same release as a `dialogue_bridge` tag bump.** The old image refuses `oci`, the new one refuses `kms`: a compose change without the new image, or the image without the compose change, crash-loops the new bridge task (Swarm keeps the old one, but the release never lands). |
| Migration `0085_user_identity_issuer` | Runs at bridge start. Additive: adds the nullable `users.oidc_issuer`, makes `ix_users_oidc_subject` non-unique and adds the unique `uq_users_oidc_issuer_subject`. No backfill, no data loss; each existing account gets its issuer on its owner's next Entra sign-in. The old image keeps working on the new schema during the `start-first` overlap. |
| `ENTRA_POST_LOGIN_REDIRECT` / `ENTRA_WELCOME_REDIRECT` / `ENTRA_LOGIN_ERROR_REDIRECT` renamed `LOGIN_*` | No compose set them, so nothing to change. |
| Migration `0086_user_identities` | Runs at bridge start. Additive: a new, empty `user_identities` table (linked sign-in methods). No backfill; the old image ignores it during the overlap. |
| `IDENTITY_PROVIDER` renamed `IDENTITY_PROVIDERS` (a list) | At this release Dennis set neither and used the default `entra`; the compose now sets `IDENTITY_PROVIDERS=entra,oracle`. A deployment that set `IDENTITY_PROVIDER=oidc` must set `IDENTITY_PROVIDERS=oidc` instead — the old name is no longer read, so it would silently fall back to `entra` (and refuse to start without `ENTRA_*`). |
| `agents` and `rag_service` | Their key code moved to `core/vendors/keys/` (same `KMS_BACKEND=oci` and env). No coupling: they ship with their next tag bump. |

**After it is live:** sign in with Microsoft once (proves Entra + OCI signing), and check the bridge log for `kms_secret_unwrapped` at boot.

---

## Removing `rag_service` and Chroma

Nothing called `rag_service` or its Chroma server (`vectordb`), so both were removed on 2026-12-27. The release was only the changed `docker-compose-denis.yaml` (no image was built), and the Portainer stack update removed the two services by itself. Deleted afterwards, the same day:

- Dennis: the volume `magenticx_vectorstore`, `/opt/magenticx/vectorstores` and `/opt/magenticx/rag_service`, and the Swarm secret `magenticx_rag_oci_key`.
- OCI: the policy `DenisRagKeysPolicy`, the user `DenisRagKeyUser` with its API key, and the group `DenisRagKeyUsers`.

`/opt/magenticx/data` (the agents' own data) and the key `DenisLogRedactionKey` (used by the bridge and agents) stayed. The vectors can only be rebuilt from their source documents.

--- | --- | --- |
| 1 | Portainer → Services | Check that `magenticx_rag_service` and `magenticx_vectordb` are gone. A stack update may leave services that are no longer in the file; remove the two by hand if they still run |
| 2 | Dennis | Only then: delete the volume `magenticx_vectorstore`, `/opt/magenticx/vectorstores` (the vectors) and `/opt/magenticx/rag_service` (its TLS files). `/opt/magenticx/data` is the agents' own data and **stays** |
| 3 | Portainer → Secrets | Delete `magenticx_rag_oci_key` |
| 4 | OCI | Delete the policy `DenisRagKeysPolicy`, the user `DenisRagKeyUser` with its API key, and the group `DenisRagKeyUsers`. The key `DenisLogRedactionKey` **stays**: the bridge and agents use it |

Until step 2 a revert of the compose brings both services back with their data; after it the vectors can only be rebuilt from their source documents.

---

## After a reboot of Dennis

Unattended upgrades reboot the VM by themselves when a kernel update needs it. Docker then starts containers before Swarm's overlay networks are ready, and two kinds never recover alone: a Swarm task that came up without its network (Swarm sees it running) and a plain-compose container that failed to start (Docker does not retry it). On 2026-12-24 that took down `nginx_npm`, so every site, and `langfuse-web`.

`deploy/boot-check/dennis-boot-check.sh` runs once per boot, from `dennis-boot-check.service`. It waits for Docker, gives the services 90 seconds, then checks that the proxy gets through to a site and that every container of the `langfuse` and `sandbox` projects runs. It restarts only what fails, up to three rounds. It never reboots the VM.

| Do | Command on Dennis |
| --- | --- |
| Look without changing anything | `sudo /opt/deploy/dennis-boot-check.sh --check` |
| What it did at the last boot | `sudo journalctl -u dennis-boot-check` |
| Stop it from running | `sudo systemctl disable dennis-boot-check` |

It is installed by hand, not by CD: after a change here, copy the script to `/opt/deploy/` (root, `0755`) and the unit to `/etc/systemd/system/`, then `sudo systemctl daemon-reload`. On a rebuilt VM add `sudo systemctl enable dennis-boot-check`.

---

## Sharp Edges and Behavioral Notes

- **No tag bump, no release** — a code change without a tag bump is never built (the existing tag is skipped). A Run workflow then only redeploys what is already there. Bump the tag in the same change as the code.
- **The repository is public, the images are not, and every release proves it** — anyone can read the code and the compose file, but the images exist only as private GHCR packages (the runner is a throwaway VM; Dennis keeps its pulled copies locally). The `Verify every image is private` step fails the release if any of them can be pulled anonymously — e.g. a new package that came out public, or someone flipped one in its settings. Nothing secret may ever go into the repository: secrets are Swarm secrets on Dennis or `production` environment secrets in GitHub.
- **Tags are never overwritten** — to rebuild a service, bump its tag. Deleting a package version in GHCR is the only way to reuse a tag; don't.
- **Portainer CE redeploys only on a new commit** — without the Business-only *Force redeployment*, a webhook call when `main` hasn't moved since the last deploy is a no-op. Harmless: a release always carries a new commit (the tag bump). It is also why tags must change per release — *Re-pull image* (Business) is what a reused tag would need.
- **The compose file is edited in git only** — a Git-based stack has no editor in Portainer. Stack environment variables set in Portainer survive redeploys; anything in the file comes from `main`.
- **A push that changes the yml goes straight to production** — the `production` environment deliberately has no required reviewers. The pull request's `ci` check is the review point: it proves the images build and pass the scan before you merge.
- **Destructive migrations run on the bridge's start** — read any new file under `core/database/migrations/versions/` before you push or merge the tag bump.
- **Credentials that expire** — the GHCR pull token (Swarm can no longer pull new images) and, if the stack still has one saved from when the repository was private, the repository read token (Portainer can no longer pull `main`, so redeploys fail; remove it rather than renew it). Running tasks keep running either way; rotate before the dates recorded in [secrets.md](secrets.md).
- **Cloudflare sits in front of both calls** — the webhook (`portainer.magenticx.com`) and the smoke check (`agents.magenticx.com`) go through Cloudflare. If Bot Fight Mode or "Under Attack" is ever enabled, GitHub's runners get challenged and the job fails; add a WAF skip rule for the webhook path rather than turning the protection off.
- **A leaked webhook URL** can only redeploy what `main` already holds. Still: regenerate it in Portainer (stack → GitOps → webhook) and update the `production` environment secret.
- **Still manual** — mTLS entrypoint scripts (bind-mounted files, staged rollout in CLAUDE.md § Internal mTLS), creating or rotating Swarm secrets, and every OCI KMS object (keys, principals, policies, wrapped values — [secrets.md § Rotation](secrets.md#rotation)).
- **A release needs KMS at boot** — since plan 48 `dialogue_bridge` and `agents` unwrap their keys from OCI KMS when they start, only from `DenisPublicIP`. A KMS outage or a new egress IP during a release makes the new tasks exit after about 60 s of retries; `failure_action: rollback` keeps the old tasks serving.
- **The siblings deploy themselves, from their own repositories.** Monitoring is the Swarm stack `monitoring`, released through its own Portainer webhook. The sandbox runner is a plain Docker Compose project (dind needs `privileged`, which Swarm ignores); its pipeline reaches Dennis over Tailscale with a forced-command SSH key that can only run that project's deploy script. Nothing in this repository deploys it. `mcp_gateway` is **not** a sibling any more: it is a service of this stack, released by this pipeline.
- **The Google, GitHub and Outlook connectors run on our own apps there.** The Swarm secret `magenticx_mcp_oauth_clients_v4` (JSON) is mounted in `dialogue_bridge` and read through `MCP_OAUTH_CLIENTS_FILE`; `https://agents.magenticx.com/api/v1/plugins/oauth/callback` is registered in all of them. Outlook's is the Entra app `magenticX Outlook`, open to personal and work accounts. GitHub's is the GitHub App `magenticx`, open to every account. Google's is an External app, in production and not verified (Google Cloud project `magenticx`, since 2026-12-29): any Google account can connect, 100 people in all, past a warning ([connectors.md](../flows/connectors.md#setting-up-the-google-app)).
- **MCP and `execute` are set in the compose file, not in Portainer** — the code defaults leave both off, and `docker-compose-denis.yaml` turns both on: `MCP_GATEWAY_URL=http://mcp_gateway:4750` on `agents` and `dialogue_bridge` (the egress proxy of this stack), and `SANDBOX_EXECUTION_ENABLED=true` + `SANDBOX_RUNNER_URL=https://sandbox_runner:8090` for [sandbox](https://github.com/konstantinosmpouros/sandbox) (see [sandboxed-execution.md](../flows/sandboxed-execution.md)). To run production without MCP, set both lines to `- MCP_GATEWAY_URL=` and release: no MCP connection at all, declared MCP tools listed unavailable, Plugins tests and OAuth answer 503. On but `mcp_gateway` (or one server) down: chats still run — each server's session waits up to `MCP_CONNECT_TIMEOUT_SECONDS` (default 10) and the run continues without those tools (`mcp_session_unavailable` in the agents logs). The external `sandbox` overlay stays required: it was created once by hand and is shared with the sibling's compose. To run production without `execute`, set `SANDBOX_EXECUTION_ENABLED=false` and release.
- **A new external Swarm secret must exist before the release that mounts it** — Portainer refuses the stack deploy otherwise, and the old tasks keep running.
- **Package name collisions** — GHCR packages live in the account namespace. The images are prefixed `magenticx_` so they cannot clash with OrthodoxAI's same-named services. A pre-existing package of the same name linked to a different repository makes the push fail with `denied` (never an overwrite).

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| CI + CD jobs | [.github/workflows/pipeline.yml](../../.github/workflows/pipeline.yml) | `ci` (its *Is this a release?* step, `RELEASE_MODE`, the owner check, one test step and one image step per service, the privacy check), `cd` (its `if:`, owner check, webhook, wait for live) |
| Build, scan, push one service | [.github/scripts/release_image.sh](../../.github/scripts/release_image.sh) | tag lookup, "already published?" check, Trivy gate |
| The release (tags + stack config) | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) | `image: ghcr.io/...`, `deploy.update_config` / `rollback_config` |
| Version baked into images | `magenticx/<service>/Dockerfile` | `ARG APP_VERSION` |
| Bridge version on `/health` | [magenticx/dialogue_bridge/main.py](../../magenticx/dialogue_bridge/main.py) | `health()` |
| UI version file | [magenticx/agentic_ui/Dockerfile](../../magenticx/agentic_ui/Dockerfile) | `/usr/share/nginx/html/version.txt` |
| Documentation under `/docs` | [magenticx/agentic_ui/nginx.conf.template](../../magenticx/agentic_ui/nginx.conf.template) | `location = /docs`, `location ^~ /docs/`; the `docs` stage of the UI's Dockerfile |
| The check after a reboot | [deploy/boot-check/](../../deploy/boot-check/) | `proxy_ok`, `broken_containers`, `recreate`; installed on Dennis by hand |
| Deployment credentials | [docs/architecture/secrets.md](secrets.md) | § Deployment credentials |
| KMS wiring per service | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) | `KMS_BACKEND`, `SESSION_SIGNING_BACKEND=oci`, `OCI_*`, `*_KMS_KEY_ID`, `*_WRAPPED`, `agents_oci_key`, `USER_SECRETS_KMS_KEY_ID` / `_VERSION` |
| The MCP egress proxy image | [magenticx/mcp_gateway/egress/Dockerfile](../../magenticx/mcp_gateway/egress/Dockerfile) | `SMOKESCREEN_VERSION` / `SMOKESCREEN_COMMIT` (bump together), distroless base digest |
| Per-service Postgres roles | [magenticx/setup/](../../magenticx/setup/) | `steps/10_db_roles.sh`, `sql/db_roles.sql`, `sql/own_objects.sql`; the `setup` service in both composes |
| MCP networks on Dennis | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) | `mcp_gateway` service, `mcp_net` (internal), `mcp_egress_net` |
