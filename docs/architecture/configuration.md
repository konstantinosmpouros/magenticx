# Configuration — Every Environment Variable, Per Service

Each Python service is configured entirely through environment variables read by **Pydantic `BaseSettings`** classes in its `core/settings.py`; the infrastructure services (Postgres, Redis, nginx, the `mcp_gateway` egress proxy) are configured by image env vars, command flags or a baked-in config file. The sibling projects — the sandbox runner, Langfuse and the monitoring stack — are configured in their own repositories. This document is the exhaustive reference for *how much you can tune each service without touching code* — every var, its default, and what it does. For the inverse — the short list of *what each service cannot boot without* — see its companion, [service-startup.md](service-startup.md). Defaults shown are the **in-code defaults**; the production compose overrides only a handful (mostly URLs, TLS paths, `LOG_FORMAT=json`, and `*_FILE` secret pointers). Settings are **case-insensitive**, load from `magenticx/.env` in local dev, and ignore unknown vars (`extra="ignore"`). Anything backed by a secret follows the `<NAME>_FILE` indirection documented in [secrets.md](secrets.md).

---

## Services Involved

```mermaid
flowchart LR
    Env[".env / compose env / Swarm secret files"] --> S1["dialogue_bridge<br/>core/settings.py"]
    Env --> S2["agents<br/>core/settings.py"]
    Env --> S4["infra: postgres · redis<br/>nginx"]
    EP["entrypoint-*.sh"] -->|"REQUIRE_TLS / REQUIRE_MTLS"| S1 & S2 & S4
```

## How to read these tables

- **Env var** is the exact name to set (in `.env`, the compose `environment:` list, or Portainer's env dropdown for non-secrets).
- **Default** is what you get if the var is unset. `—` means required (no default; startup fails if missing). `(secret)` means it resolves via `*_FILE` or the plain var per [secrets.md](secrets.md).
- A few vars accept **alias names** (shown as `A` / `B`) via Pydantic `AliasChoices` — either works.
- **CSV** vars accept a comma-separated string (e.g. `a,b,c`).
- Validated bounds, where they exist, are noted — out-of-range values raise at startup.

---

## dialogue_bridge

The BFF, and the richest configuration surface.

### App & lifecycle

| Env var | Default | What it does |
| --- | --- | --- |
| `APP_ENV` / `ENV` | `development` | Environment name. **Anything other than `development`/`test` makes `SESSION_TOKEN_SECRET` mandatory, refuses the dev file signer (`SESSION_SIGNING_BACKEND=file`)** and disables dev secret fallbacks. **Dennis sets `APP_ENV=production` explicitly** — unset means `development`, which silently switches all of this off. |
| `APP_VERSION` / `IMAGE_TAG` | `unknown` | Version string stamped onto every log line. |
| `LOG_SERVICE_NAME` | `dialogue_bridge` | `service` field in logs. |
| `RUN_MIGRATIONS_ON_STARTUP` | `true` | Run `alembic upgrade head` in the lifespan before serving. Set `false` as the emergency knob if a bad migration is keeping the container down. |

### Database (`DatabaseSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | — | `postgresql+asyncpg://…` URL. Password may be omitted and spliced in from the secret. The user is the bridge's own role `bridge_app` (made by [`setup`](#setup-one-shot-job)), locally and on Dennis. |
| `DATABASE_PASSWORD_FILE` | (secret) | File-backed DB password, spliced into a password-less `DATABASE_URL`. An inline password in the URL always wins (local dev: `bridge_app:${BRIDGE_DB_PASSWORD}`). On Dennis the `bridge_db_password` secret. |
| `DATABASE_ECHO` | `false` | SQLAlchemy statement echo. |
| `DATABASE_POOL_PRE_PING` | `true` | Validate pooled connections before use. |
| `DATABASE_POOL_RECYCLE` | `1800` | Recycle connections older than N seconds. |
| `DATABASE_POOL_SIZE` | `5` | Base async pool size. |
| `DATABASE_MAX_OVERFLOW` | `20` | Extra connections allowed above pool size under load. |

### Session & cookies (`SessionSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `SESSION_COOKIE_SECURE` | `true` | `Secure` flag on auth cookies. With this on **and** no domain set, cookie names get the `__Host-` prefix. |
| `SESSION_COOKIE_SAMESITE` | `lax` | `SameSite` policy. |
| `SESSION_COOKIE_DOMAIN` | `None` | Cookie domain; `None` ⇒ host-locked (`__Host-` names). |
| `SESSION_COOKIE_NAME` | auto | Access-cookie name; defaults to `__Host-mx_session` (host-locked) or `mx_session`. |
| `SESSION_REFRESH_COOKIE_NAME` | auto | Refresh-cookie name; `__Host-mx_refresh` / `mx_refresh`. |
| `SESSION_CSRF_COOKIE_NAME` | auto | CSRF-cookie name; `__Host-mx_csrf` / `mx_csrf`. |
| `SESSION_OIDC_BINDING_COOKIE_NAME` | auto | Name of the cookie that ties a sign-in to the browser that started it (login-CSRF defence); same `__Host-` rule. |
| `SESSION_CSRF_HEADER_NAME` | `X-CSRF-Token` | Header the SPA echoes the CSRF token in. |
| `SESSION_TOKEN_SECRET` | (secret) | General-purpose HMAC key (DOCX-preview tokens). Required outside dev/test; dev generates a random one. |

### Session signing (`SigningSettings`)

Who signs session JWTs and which public keys verify them. Production signs with an **HSM-protected RSA key** — in OCI KMS (`oci`, Dennis) or Azure Key Vault / Managed HSM (`azure`); local dev signs with a file key. The vendor code is `core/vendors/signing/`. Verification never makes a network call — every accepted public key is a file loaded at boot. The bridge **refuses to start** if this is incomplete, in every environment. See [authentication-and-session.md § Phase 3](../flows/authentication-and-session.md#phase-3--token-minting-kms-signed-jwts).

| Env var | Default | What it does |
| --- | --- | --- |
| `SESSION_SIGNING_BACKEND` | `oci` | `oci` (OCI KMS, Dennis), `azure` (Azure Key Vault) or `file` (local dev only — refused unless `APP_ENV` is `development`/`test`). The old value `kms` is refused. |
| `SESSION_SIGNING_ACTIVE_KID` | `100` | `kid` stamped on newly minted tokens. 1 … 100000. |
| `SESSION_SIGNING_KEYS` | `None` | `kid:key_version,…` — the HSM key versions the bridge may sign with: the key version OCID on `oci`, the full versioned Key Vault key URL on `azure` (`100:https://<vault>.vault.azure.net/keys/<name>/<version>`, split at the first colon). Must include the active kid. Required for `oci` and `azure`. |
| `SESSION_SIGNING_LEGACY_KIDS` | `None` | Comma list of **verify-only** kids: public keys of a retired signing key whose private half is no longer reachable, so tokens it signed keep verifying until they age out. Each needs its `<kid>.pem`; none may be the active kid or a `SESSION_SIGNING_KEYS` kid. Unset on Dennis — its last use, the pre-plan-29 key `1`, was removed on 2026-10-10. |
| `SESSION_SIGNING_PUBLIC_KEYS_DIR` | `/app/signing_keys` | Directory of `<kid>.pem` public keys; every accepted kid needs one. Bind-mounted on Dennis from `/opt/magenticx/dialogue_bridge/signing_keys/`. |
| `SESSION_SIGNING_PRIVATE_KEY` / `SESSION_SIGNING_PRIVATE_KEY_FILE` | (secret) | `file` backend only: the unencrypted PEM private key (in `.env` one line, `\n` for the line breaks). |
| `OCI_KMS_CRYPTO_ENDPOINT` | `None` | The crypto endpoint of the OCI KMS "vault" holding the key (`https://…-crypto.kms.<region>.oraclecloud.com`). Must be `https://`. OCI calls a KMS key container a *vault* — unrelated to the HashiCorp Vault this platform no longer uses. |
| `OCI_KMS_KEY_ID` | `None` | OCID of the HSM signing key. |
| `OCI_USER_OCID` / `OCI_TENANCY_OCID` / `OCI_API_KEY_FINGERPRINT` / `OCI_REGION` | `None` | Identity of the dedicated signing principal. |
| `OCI_API_PRIVATE_KEY_FILE` | (secret) | That principal's API key (Swarm secret `magenticx_oci_signer_key`). |
| `OCI_KMS_CONNECT_TIMEOUT_SECONDS` / `OCI_KMS_READ_TIMEOUT_SECONDS` | `5.0` / `10.0` | Per-call KMS timeouts. 0.5 … 60. The SDK does not retry `sign`, by design. |
| `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` | `None` | `azure` backend: the service principal allowed only `sign` on the signing key. With no client secret, the host's managed identity signs (`AZURE_CLIENT_ID` picks a user-assigned one). |
| `AZURE_CLIENT_SECRET` | (secret) | `azure` backend: that principal's secret (file-backed via `AZURE_CLIENT_SECRET_FILE`). Unset ⇒ managed identity. |
| `AZURE_KEY_VAULT_CONNECT_TIMEOUT_SECONDS` / `AZURE_KEY_VAULT_READ_TIMEOUT_SECONDS` | `5.0` / `10.0` | Per-call Key Vault timeouts. SDK retries are off, like OCI. Only the digest is sent; RS256 over SHA-256. |

### Notifications on the phone (`PushSettings`)

Off while `FCM_SERVICE_ACCOUNT` is empty. With it, one of the two keys is mandatory or the bridge refuses to start. See [notifications](../flows/notifications.md).

| Env var | Default | What it does |
| --- | --- | --- |
| `FCM_SERVICE_ACCOUNT` | (empty) | Email of the Google service account that sends (`…@<project>.iam.gserviceaccount.com`). Not a secret; the project is read from it. |
| `FCM_PRIVATE_KEY` / `FCM_PRIVATE_KEY_FILE` | (secret) | Local dev: that account's private key, a PEM on one line with `\n`. Only the key, never Google's JSON. Wins over the HSM key. |
| `FCM_KMS_KEY_ID` / `FCM_KMS_KEY_VERSION` | (empty) | Dennis: the HSM signing key and its version, in the service of `SESSION_SIGNING_BACKEND` and with its principal. On `azure` only the version, as the full versioned key URL. |

### Reported bugs (`ProblemReportSettings`)

See [problem-reports](../flows/problem-reports.md).

| Env var | Default | What it does |
| --- | --- | --- |
| `PROBLEM_PICTURE_MAX_BYTES` / `_MAX_PIXELS` / `_MAX_SIDE_PX` | `5242880` / `40000000` / `2000` | A report's picture: refused above the first two, stored with its longest side at most the third. |

### JWT (`JWTSettings`)

| Env var | Default | What it does | Bounds |
| --- | --- | --- | --- |
| `JWT_ISSUER` | `magenticx-bridge` | `iss` claim. | — |
| `JWT_AUDIENCE` | `magenticx` | `aud` claim. | — |
| `JWT_ACCESS_TTL_SECONDS` | `28800` (8h) | Access-token lifetime. | 60 … 86400 |
| `JWT_REFRESH_IDLE_TTL_SECONDS` | `1036800` (12d) | Rolling idle window — refresh `exp` slides forward by this on each refresh. Being idle longer than this logs the user out. | 300 … 2592000 |
| `JWT_REFRESH_ABSOLUTE_TTL_SECONDS` | `1728000` (20d) | Hard cap from original login — the refresh `exp` never exceeds `lat + this`, forcing a full re-auth. | 3600 … 15552000 |
| `JWT_REFRESH_REUSE_GRACE_SECONDS` | `30` | Grace during which the just-rotated-from refresh `jti` is still accepted (avoids false reuse-detection on a retried/concurrent refresh). | 0 … 300 |
| `JWT_LEEWAY_SECONDS` | `30` | Clock-skew leeway on verification. | 0 … 300 |

### Identity provider (`IdentitySettings`)

**The only way to sign in** (plan 29 removed username/password). `IDENTITY_PROVIDERS` lists the IdPs people may sign in with, in login-button order (`core/vendors/identity/`, plan 55). **Every listed IdP's three core values are mandatory in every environment**: the bridge refuses to start without them (`IDENTITY_PROVIDERS=… is missing …`), because it would otherwise serve a login page with a dead button. The landing redirects and the one callback URL (`/api/v1/auth/oidc/callback`) are the same for every IdP. With more than one listed, a signed-in person can link the others to their account ([authentication-and-session.md § Several IdPs and linked sign-in methods](../flows/authentication-and-session.md#several-idps-and-linked-sign-in-methods)).

| Provider id | Kind | Reads |
| --- | --- | --- |
| `entra` | Microsoft Entra ID (MSAL); button label "Microsoft" | `ENTRA_*` |
| `oidc` | Generic OpenID Connect; label `OIDC_LABEL`, else "Single sign-on" | the plain `OIDC_*` |
| any other id, e.g. `okta` | Generic OpenID Connect; label `OIDC_<ID>_LABEL`, else the id title-cased | **only** `OIDC_<ID>_*` (e.g. `OIDC_OKTA_ISSUER`) — a value it leaves out takes the field default, never the plain `OIDC_*` of another IdP |

| Env var | Default | What it does |
| --- | --- | --- |
| `IDENTITY_PROVIDERS` | `entra` | Comma-separated provider ids, in login-button order; the first is the default (a sign-in that names none). Ids match `^[a-z][a-z0-9_]{0,31}$`, at most 8, no duplicates — anything else refuses to start. Dennis sets `entra,oracle`. |
| `LOGIN_POST_REDIRECT` | `/` | SPA path to land on after a successful sign-in. |
| `LOGIN_WELCOME_REDIRECT` | `/login?welcome=1` | SPA path a brand-new account lands on after the sign-in that created it (the first-visit welcome, plan 49). Re-authentication, step-up and "add another account" keep their own landings. |
| `APP_SIGN_IN_RETURNS` | development/test: `dev=magenticx-dev://sign-in`, `expo-go=exp://127.0.0.1:8081/--/sign-in`, `web=http://localhost:8081/sign-in`; anywhere else: empty | Where the browser is sent to open the **mobile app** after an app sign-in, as `name=address` pairs (CSV). The app names its entry and never brings an address. Empty = app sign-in is off. Outside development/test only `https` on public hosts (a verified app link): any app can claim a custom scheme, so one there stops the bridge from starting. |
| `LOGIN_ERROR_REDIRECT` | `/login` | SPA path (with an `?sso=<reason>` query) to bounce to when sign-in is denied/fails. |

#### Microsoft Entra ID (`EntraSettings`, provider id `entra`)

Required: `ENTRA_TENANT_ID` + `ENTRA_CLIENT_ID` + `ENTRA_CLIENT_SECRET`. Local dev uses the same app registration with `http://localhost:8050/api/v1/auth/oidc/callback` added to its redirect URIs.

| Env var | Default | What it does |
| --- | --- | --- |
| `ENTRA_TENANT_ID` | `None` | Directory (tenant) id. |
| `ENTRA_CLIENT_ID` | `None` | Application (client) id of the app registration. |
| `ENTRA_CLIENT_SECRET` | (secret) | Client secret (file-backed via `ENTRA_CLIENT_SECRET_FILE` / Swarm secret in prod). **Expires** — an expired secret is a full new-login outage; its date is recorded in [secrets.md](secrets.md). |
| `ENTRA_REDIRECT_URI` | `None` | Exact registered callback URL, e.g. `http://localhost:8050/api/v1/auth/oidc/callback`. Falls back to forwarded-origin derivation if unset. |
| `ENTRA_ALLOWED_GROUP_IDS` | `None` | Comma-separated Entra security-group Object IDs allowed to sign in. Empty = no restriction (enforced fail-closed). |
| `ENTRA_AUTHORITY_HOST` | `https://login.microsoftonline.com` | Entra authority host (override for sovereign clouds). |

#### Generic OpenID Connect (`OidcSettings`, provider id `oidc` or any named id)

Required: `OIDC_ISSUER` + `OIDC_CLIENT_ID` + `OIDC_CLIENT_SECRET` for `oidc`; for a named IdP the same names with its own prefix (`OIDC_<ID>_ISSUER`, …, built by `oidc_settings_for`). Every variable below exists in both forms: `OIDC_<SUFFIX>` and `OIDC_<ID>_<SUFFIX>`. The bridge runs the authorization-code flow with PKCE itself and validates the id_token against the issuer's JWKS ([authentication-and-session.md § Identity providers](../flows/authentication-and-session.md#identity-providers)).

| Env var | Default | What it does |
| --- | --- | --- |
| `OIDC_ISSUER` | `None` | The issuer exactly as the IdP's discovery document names it; `iss` must match it. **Must be `https://`** (refused otherwise, also locally). |
| `OIDC_CLIENT_ID` | `None` | The client id registered at the IdP. |
| `OIDC_CLIENT_SECRET` | (secret) | Client secret (file-backed via `OIDC_CLIENT_SECRET_FILE`). |
| `OIDC_REDIRECT_URI` | `None` | Exact registered callback URL (`…/api/v1/auth/oidc/callback`). Falls back to forwarded-origin derivation if unset. |
| `OIDC_ALLOWED_GROUPS` | `None` | Comma-separated group values allowed to sign in, matched against `OIDC_GROUPS_CLAIM`. This, `OIDC_ALLOWED_EMAILS` or `OIDC_ACCESS_BY_IDP` must be set, or the bridge refuses to boot. |
| `OIDC_ALLOWED_EMAILS` | `None` | Comma-separated emails or `@domain`s allowed to sign in; only a verified email matches. For IdPs with no groups claim (Google). |
| `OIDC_DISCOVERY_URL` | `None` | The discovery document's URL when it is not `<issuer>/.well-known/openid-configuration` (OCI Identity Domains). It must still name `OIDC_ISSUER`. https only. |
| `OIDC_ACCESS_BY_IDP` | `false` | `true`: the IdP itself decides who signs in (it issues tokens only to the users assigned to the app — OCI Identity Domains "Enforce grants as authorization"), so no list is needed; a list set beside it still narrows. Only for an IdP whose users are ours alone, never Google or a self-service pool. Dennis sets it for `oracle`. |
| `OIDC_REAUTH_PROMPT` | `login` | How a re-authentication asks again: `login` sends `prompt=login` + `max_age`; `omit` sends `max_age` alone (Google rejects `prompt=login`). `auth_time` is checked either way. |
| `OIDC_ALWAYS_ASK_LOGIN` | `false` | `true`: an ordinary sign-in also sends `prompt=login`, so the IdP asks for the password instead of reusing a session the browser already has there. Set for `oracle`: the Oracle Cloud console shares the app's identity domain. |
| `OIDC_POST_LOGOUT_REDIRECT_URI` | `None` | Setting it turns on "Which account?": a sign-in first looks for a session already open at the IdP and asks whether to use that account or another, signing out there for the second ([flow](../flows/authentication-and-session.md#which-account-an-idp-with-a-session-already-open-oracle)). The absolute URL of `/api/v1/auth/oidc/signed-out`, registered word for word at the IdP as a post-logout redirect URL. Set for `oracle` on Dennis; locally from `.env`. |
| `OIDC_GROUPS_CLAIM` | `groups` | The id_token claim that carries the groups. |
| `OIDC_SCOPES` | `openid profile email` | Requested scopes; must include `openid`. |
| `OIDC_TOKEN_AUTH_METHOD` | `client_secret_basic` | How the client authenticates at the token endpoint: `client_secret_basic` or `client_secret_post`. |
| `OIDC_TIMEOUT_SECONDS` | `10.0` | Timeout of every call to the IdP (discovery, JWKS, token). 1 … 60. |
| `OIDC_LABEL` | `None` | The sign-in button's label ("Sign in with <label>"), at most 40 characters. Unset: "Single sign-on" for `oidc`, the id title-cased for a named IdP. |
| `OIDC_BRAND` | `None` | Which supported IdP this is, for its own sign-in button: `keycloak`, `authentik`, `zitadel`, `authelia`, `google`, `aws` or `oracle` (anything else refuses to boot). Unset: the provider id when it is one of them, else a neutral button. See `docs/flows/authentication-and-session.md` § Supported IdPs. |

### Internal TLS client (`TlsSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `INTERNAL_CA_CERT_PATH` | `None` | CA used to verify peer services (and Postgres `verify-full`). |
| `INTERNAL_CLIENT_CERT_PATH` | `None` | This service's client cert, presented for mTLS to `agents`. (Wrapped in `SecretStr` so the path can't leak in a settings dump.) |
| `INTERNAL_CLIENT_KEY_PATH` | `None` | Matching client key. |

### Upstream, inference, rate limits

| Env var | Default | What it does |
| --- | --- | --- |
| `AGENTS_SERVICE_URL` | `https://agents:8003` | Base URL of the agents service. |
| `UPSTREAM_RETRY_DELAY_SECONDS` | `0.2` | Pause before the single retry of an agents-service call that failed in transport (0–5 s). |
| `INFERENCE_TOOL_RESULT_MAX_CHARS` | `16000` | Cap on stored `TOOL_CALL_RESULT` content in the event log; oversized results are truncated and flagged. |
| `INFERENCE_QUEUE_MAX_MESSAGES` | `5` | Composer queue: the most messages a conversation holds while an answer runs (1–20). One more queued send is a 409 and its text stays in the composer. |
| `INFERENCE_STEER_DOORBELL_TTL_SECONDS` | `86400` | Steering: the longest the Redis doorbell `run:{id}:steer` outlives a run that never cleared it (60 s – 7 days). Only a cap — a claim, the run-end send or a cancel clears it. |
| `INFERENCE_SSE_HEARTBEAT_SECONDS` | `15.0` | A run's SSE stream sends a `: ping` comment after this long without a frame, so idle proxies (Cloudflare ~100 s) keep it open (1–60). |
| `INFERENCE_BATCH_HITL_RESUME` | `true` | Several approvals pending at once and answered together go to the agents service in one resume. `false`: one resume per decision, in order (slower, nothing lost). |
| `AUTH_RATE_LIMIT_MAX_ATTEMPTS` | `15` | Started sign-ins per window (per resolved client IP): `GET /oidc/login`, adding an account (`?park=true`) and a fresh sign-in for secrets included. People behind one NAT share the budget. |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS` | `60` | Auth rate-limit window. |
| `INFERENCE_RATE_LIMIT_MAX_ATTEMPTS` | `10` | Inference starts per window (per user). |
| `INFERENCE_RATE_LIMIT_WINDOW_SECONDS` | `60` | Inference rate-limit window. |
| `SPEECH_RATE_LIMIT_MAX_ATTEMPTS` | `20` | Speech calls (dictation, read-aloud, previews) per window (per user). |
| `SPEECH_RATE_LIMIT_WINDOW_SECONDS` | `60` | Speech rate-limit window. |
| `VOICE_TURN_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | Voice mode's turns per user: transcribing a spoken turn and speaking pieces of the answer (`/v1/voice/agent/…`). |
| `EXPORT_PDF_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Conversation PDF exports (CPU-heavy render) per user; the list of their diagrams counts apart, with the same limit. |
| `SHARE_CREATE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Share-link creation (mints public tokens) per user. |
| `SKILL_UPLOAD_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Custom-skill uploads (agents-service disk writes) per user. |
| `UI_LANGUAGE_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | Reads of the interface language (`GET /v1/preferences/{uid}/ui-language`, once per sign-in) per user. |
| `UI_LANGUAGE_WRITE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `30` / `60` | Saves of the interface language (`PUT …/ui-language`) per user. |
| `SKILL_CATALOGUE_SEARCH_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Skill catalogue searches per verified session (the search runs as the user types, debounced). |
| `SKILL_CATALOGUE_DETAIL_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `30` / `60` | Catalogue skills opened (inspected before an Add) per verified session. Its own bucket, tighter than search: the first open of a skill nobody holds makes the agents service download it. |
| `EXPORT_TOKEN_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Data-export download tokens per user (the export itself is bounded by the cooldown column). |
| `ACCOUNT_DELETION_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `3600` | Requesting or cancelling an account deletion, per user. |
| `APP_RELEASE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Asking for the oldest app version that works (`GET /v1/app/release`, no session), per client IP. |
| `PROBLEM_REPORT_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `3600` | Reporting a problem (`POST /v1/problems/{user}`), per user. |
| `COMMANDS_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | The composer's slash-command menu (`GET /v1/commands/{user}/{agent}`), per user. |
| `PROFILE_UPDATE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `3600` | Changing the display name or photo in Edit profile, per user. |
| `AVATAR_MAX_UPLOAD_BYTES` | `5242880` | Largest photo upload accepted; refused while reading, before decoding. |
| `AVATAR_READ_CHUNK_BYTES` | `65536` | Chunk size the upload is read in. |
| `AVATAR_MAX_PIXELS` | `40000000` | Largest image (width × height, from its header) the decoder will touch. |
| `AVATAR_SIZE_PX` | `256` | Side of the square WebP that is stored. |
| `SKILL_REMOTE_ADD_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Remote-skill Adds per user — each can make the agents service download a skill, so the Add route cannot be used as a fetch amplifier. |
| `AGENT_IMPORT_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Agent-builder imports per user (`POST /v1/agents/{user_id}/custom/import`): each unpacks an upload in memory and has the agents service parse it. |
| `AGENT_TRIAL_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `30` / `60` | Agent-builder "Try it" messages per user (`POST /v1/agents/{user_id}/custom/try`, plan 40): each starts a run and carries the whole draft. Its own bucket, so trying a draft never uses up chat starts. |
| `WORKFLOW_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Workflows (plan 38), per user: reading definitions, run lists, run detail and opening a run's event stream. |
| `WORKFLOW_MUTATE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `60` | Workflows, per user: create, save, delete a definition; cancel a run. |
| `WORKFLOW_BUILDER_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | Workflows: the node catalog and live validation, called while editing. No `{user_id}` in their path, so keyed on the verified session. |
| `WORKFLOW_RUN_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `6` / `60` | Workflows, per user: starting or resuming a run — each spends work on the user's behalf, so the tightest bucket. |
| `MESSAGE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `30` / `60` | Message creation (attachment/blob growth) per user. |
| `SUGGESTIONS_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Starter-suggestion generation (LLM-backed) per user. |
| `TITLE_GENERATE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | `/rename` with no text (`POST …/title/generate`, one main-model call) per user. |
| `SIDE_QUESTION_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `60` | The recap of an old conversation (`POST …/recap`), at most one main-model call each, per user. |
| `COMPACTION_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `600` | Compacting a conversation (the context panel's button or `/compact`), or undoing it (plan 34), per user, after auth — each compaction is a summary call over most of the conversation. |
| `SOURCES_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | Reading a conversation's citation sources (`GET /v1/conversations/{user}/{conversation}/sources`, plan 42), per user, after auth — each read is one agents-service call. |
| `DOCUMENT_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | Opening a canvas document, its history or one version (`GET /v1/conversations/{user}/{conversation}/documents…`, plan 44), per user, after auth — each read is one agents-service call. |
| `DOCUMENT_SAVE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `30` / `60` | Saving a canvas document version (`POST …/documents/versions`, plan 44), per user, after auth + CSRF — each save writes a version. |
| `DOCUMENT_EXPORT_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Exporting a canvas document (`POST …/documents/export`, plan 44 4.5), per user, after auth + CSRF — docx / pdf run in the sandbox box. |
| `OFFICE_PREVIEW_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `30` / `60` | An Office PDF preview (`GET /v1/attachments/{uid}/{aid}/preview.pdf`, plan 44 4.5), per user, after auth — a box run on a cache miss. |
| `DOCUMENT_COMMENT_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Writing a canvas comment — add, reply, resolve / reopen, edit, delete (`…/documents/comments`, plan 44 4.4), per user, after auth + CSRF. Reading the comments counts as a document read. |
| `DOCUMENT_SUGGESTION_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Saving or dropping a canvas document's pending suggestions (`PUT` / `DELETE …/documents/suggestion`, plan 44 4.6, Suggesting mode), per user, after auth + CSRF. Reading the set counts as a document read. |
| `THUMBNAIL_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `600` / `60` | Artifacts-page card previews (`GET /v1/attachments/thumbnail/{uid}/{aid}`), per user, after auth — its own bucket; a fast scroll through a grid asks for dozens, and the browser cache answers repeats. |
| `PAGE_OPEN_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | Opening a live page (`POST /v1/pages/{uid}/{cid}/{vid}/open`), per user; a card's small picture opens it too. |
| `PAGE_LIVE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `1200` / `60` | The files an open live page loads (`GET /v1/pages/live/{token}/…`), per the user its token was made for, else per IP. Not counted in the general budget: a page can have 200 files. |
| `PAGE_ZIP_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Downloading a live page as a ZIP, per user: it reads every original upload. |
| `FAVICON_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `600` / `60` | Site icons for the source chips (`GET /v1/favicons/{user}?host=`, plan 42), per user, after auth — an answer can show dozens; most are served from Redis. |
| `FAVICONS_ENABLED` | `true` | Fetch site icons for the source chips at all; off → every chip shows the site's initial. |
| `FAVICON_SERVICE_URLS` | DuckDuckGo `ip3`, then Google `s2` | Comma-separated icon services tried in order, `{host}` = the validated hostname (the bridge never contacts the sites themselves). |
| `FAVICON_TIMEOUT_SECONDS` / `FAVICON_MAX_BYTES` | `4` / `32768` | Per upstream call and for the whole (concurrent) lookup; a bigger icon is refused. |
| `FAVICON_CACHE_TTL_SECONDS` / `FAVICON_MISS_TTL_SECONDS` | `604800` / `86400` | Redis `favicon:v3:{host}`: an icon for a week, "no icon" for a day. |
| `FAVICON_MEMORY_MAX_HOSTS` / `FAVICON_MEMORY_MAX_BYTES` | `512` / `4194304` | The per-process LRU in front of Redis (hits and misses, same TTLs); `0` hosts turns it off. |
| `FAVICON_MAX_CONNECTIONS` | `20` | The shared keep-alive connection pool to the icon services. |
| `USAGE_ANALYTICS_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Every Settings → Usage read (plan 33), per user, after auth. Generous for browsing; one conversation's page can count older answers from their event logs. |
| `FILES_LIST_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | The Artifacts page's file listing (`GET /v1/attachments/files/{user_id}`, plan 44), per user, after auth. Metadata only, but each page (search, filters, load more) joins across all of the user's files. |
| `REFRESH_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Session refresh (OCI KMS mint) per client IP. |
| `STREAM_CONNECT_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `60` | Connects to the live SSE streams per user — the run stream, the conversation channel and the task drill-down share one budget (`stream_connect_rate_limit`, `429`). |
| `MCP_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Plugins MCP servers (plan 46), per user: the server list and the `mcp.json` view. |
| `MCP_ADD_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `3600` | Adding an MCP server (`POST …/mcp-servers` and the catalogue shortcut `PUT …/mcp-servers/{id}`), per user — each may test a server or save a secret. |
| `MCP_UPDATE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `3600` | Changing a server (`PATCH`), per user. |
| `MCP_REMOVE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `3600` | Removing a server (`DELETE`), per user. |
| `MCP_TEST_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Connection tests (unsaved form or saved server), per user — each is an outbound call through `mcp_gateway`. |
| `MCP_TEST_HOURLY_RATE_LIMIT_MAX_ATTEMPTS` | `60` | The same tests' hourly ceiling (window fixed at 3600 s). |
| `MCP_WARM_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Opening the user's MCP sessions ahead of a run (`POST /v1/inference/runs/{uid}/warm`), per user. |
| `MCP_PREVIEW_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `30` / `60` | Reviewing an edited `mcp.json` (`POST …/config/preview`), per user. |
| `MCP_APPLY_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `3600` | Applying an edited `mcp.json` (`PUT …/config`), per user. |
| `MCP_OAUTH_START_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `60` | Starting an MCP OAuth connection, per user. |
| `MCP_OAUTH_CALLBACK_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `60` | The public OAuth callback (`GET /v1/plugins/oauth/callback`), **per client IP** (no session to key on). |
| `MCP_CLIENT_METADATA_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Our public OAuth client metadata document (`GET /v1/plugins/oauth/client-metadata.json`), **per client IP**. |
| `TASK_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | Reading a conversation's background tasks (plan 41), per user. |
| `TASK_MUTATE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `30` / `60` | Stopping or answering a background task, or cancelling the queued message, per user. |
| `PROVIDER_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Settings → Providers (plan 47), per user: the provider list and the picker list (`GET /v1/providers/{uid}`, `…/models`). |
| `PROVIDER_KEY_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `3600` | Saving a provider key (`PUT …/{provider}/key`), per user — each seals a secret and makes an outbound test call. |
| `PROVIDER_TEST_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `3600` | Re-testing a provider (`POST …/{provider}/test`), per user. |
| `PROVIDER_TOGGLE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `3600` | Turning a provider on or off (`PATCH …/{provider}`), per user. |
| `PROVIDER_REMOVE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `10` / `3600` | Removing a provider and its key (`DELETE …/{provider}`), per user. |
| `MODEL_SLOTS_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | An agent's model slots (`GET /v1/agents/{uid}/{agent}/model`, also the effort in the composer's run settings), per user. |
| `MODEL_SLOTS_WRITE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `20` / `60` | Changing an agent's model per slot (`PUT …/model`), per user. |
| `ONBOARDING_READ_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `120` / `60` | Reading the "Get started" checklist (`GET /v1/preferences/{uid}/onboarding`), per user. |
| `ONBOARDING_WRITE_RATE_LIMIT_MAX_ATTEMPTS` / `_WINDOW_SECONDS` | `60` / `60` | Changing the checklist (`PATCH /v1/preferences/{uid}/onboarding`), per user. |
| `USER_RATE_LIMIT_MAX_CALLS` | `300` | App-wide aggregate budget per verified user (per-IP fallback) per window. |
| `USER_RATE_LIMIT_WINDOW_SECONDS` | `60` | Budget window. |
| `INFERENCE_MAX_ACTIVE_RUNS_PER_USER` | `5` | Concurrent in-flight runs per user. |

Every per-user limit (keyed on the path's `{user_id}`) is declared as an endpoint parameter **after** the auth and CSRF dependencies, never in `dependencies=[...]` on the route or router — FastAPI solves those first, which would let an anonymous caller drain any user's budget by naming them in the URL. `tests/dialogue_bridge/core/test_rate_limit_order.py` checks every route. The login/refresh limits (per IP) and the catalogue search and preview (per verified session) stay route-level, because they must apply before authentication.

All rate limits are counted in **Redis** via `fastapi-redis-sdk` (they survive restarts and hold across replicas) and **fail open** on a Redis outage. The SDK's own `REDIS_*` env settings are **not** read from the environment — `core/cache/integration.py` primes them programmatically from the values above plus the Redis section below (so the file-backed password and internal CA are honored), then scrubs the password back out of the process env.

### Model pricing (`PricingSettings`)

The Usage tab's cost figures (plan 41, see [usage-analytics](../flows/usage-analytics.md#pricing)). The default price table lives in `utils/pricing.py`; these variables only override it.

| Env var | Default | What it does |
| --- | --- | --- |
| `MODEL_PRICES_JSON` | empty (defaults only) | JSON object `{model: prices}` merged over the defaults, USD per 1M tokens. An entry replaces that model's whole default, adds a new model, or — with `null` — removes a default price (the model becomes "unpriced"). |
| `MODEL_PRICES_JSON_FILE` | unset | Path to a file holding the same JSON (the repo's `*_FILE` convention); wins over `MODEL_PRICES_JSON` when set and non-empty. |

```json
{
  "gpt-4.1": {"input": 2.00, "cached_input": 0.50, "output": 8.00},
  "my-proxy:custom-model": {"input": 1.00, "output": 4.00},
  "gpt-6-luna": {
    "input": 0.10, "cached_input": 0.01, "output": 0.50,
    "long_context": {"above_input_tokens": 272000, "input": 0.20, "cached_input": 0.02, "output": 0.75}
  },
  "o3-mini": null
}
```

`input` and `output` are required; `cached_input` defaults to `input`; `long_context` replaces all three prices for a call whose input exceeds `above_input_tokens` (a positive integer). Prices must be non-negative numbers, and unknown keys are refused (a typo such as `"ouput"` must not price at zero). The table is parsed when `utils.pricing` is imported at startup: **bad JSON or a bad entry stops the bridge**. A model name is matched exactly, then without a `provider:` prefix, then without a `-YYYY-MM-DD` suffix. Changing a price never re-prices stored answers. The defaults are estimates — verify them against your invoice.

### Redis (`RedisSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `REDIS_URL` | `redis://redis:6379/0` | Stream backend (prod uses `rediss://`). |
| `REDIS_PASSWORD` | (secret) | Redis AUTH password. |
| `REDIS_STREAM_MAXLEN` | `20000` | Max entries per per-run event stream (approx-trimmed). |
| `REDIS_STREAM_MAX_BYTES` | `8388608` | Max bytes one run's stream holds; past it the oldest entries go first. `MAXLEN` counts entries, and one entry can carry a whole tool result. |
| `REDIS_STREAM_TERMINAL_TTL_SECONDS` | `3600` | TTL on a stream after the run reaches a terminal state. |
| `REDIS_STREAM_READ_BLOCK_MS` | `30000` | Blocking-read timeout when tailing a stream. |

### Data export (`ExportSettings`)

See [data-export](../flows/data-export.md). The archive is streamed, so these bound what is in flight, not its size.

| Env var | Default | What it does |
| --- | --- | --- |
| `DATA_EXPORT_ENABLED` | `true` | Kill switch: `false` stops new exports (status reports it, the token is refused) without a release. Set in neither compose. |
| `EXPORT_COOLDOWN_MINUTES` | `10080` | One export per user per window (a week), enforced on `users.last_export_at`; 1–43200 (30 days). |
| `EXPORT_MAX_CONCURRENT` | `2` | Exports at once across the service (1–4), one per user. |
| `EXPORT_PAGE_ROWS` | `50` | Rows per keyset page (1–500). |
| `EXPORT_CHUNK_BYTES` | `1048576` | Bytes per attachment slice (64 KiB – 8 MiB). |
| `EXPORT_MAX_SECONDS` | `21600` | Absolute ceiling on one export (600–86400) — a backstop; the stall timeout is what ends a dead download. |
| `EXPORT_STALL_SECONDS` | `300` | A download whose client accepts nothing for this long is ended, freeing its slot and cooldown (30–3600). |
| `EXPORT_MAX_BYTES_PER_SECOND` | `26214400` | Speed cap for one export (~200 Mbit/s; 1 MiB – 1 GiB). |
| `EXPORT_TOKEN_TTL_SECONDS` | `60` | Lifetime of the one-time download token. |

### Account deletion (`AccountDeletionSettings`)

See [account-deletion](../flows/account-deletion.md). The batch and rate bounds are what keep a purge of a very large account from locking tables or saturating a disk the other stacks share; none of them limits the account's size.

| Env var | Default | What it does |
| --- | --- | --- |
| `ACCOUNT_DELETION_ENABLED` | `true` | Kill switch: `false` refuses new requests and pauses the purger. Set in neither compose. |
| `ACCOUNT_DELETION_GRACE_DAYS` | `14` | Days from the request to the purge; signing in during them can cancel (1–30, never 0). |
| `ACCOUNT_DELETION_REAUTH_MAX_AGE_SECONDS` | `600` | A request needs a Microsoft sign-in at most this old (60–3600). |
| `ACCOUNT_PURGE_INTERVAL_SECONDS` | `300` | How often the purger looks for a due deletion. |
| `ACCOUNT_PURGE_CONVERSATION_BATCH` | `25` | Conversations per purge round. |
| `ACCOUNT_PURGE_MESSAGE_BATCH` | `1000` | Messages per delete transaction. |
| `ACCOUNT_PURGE_BLOB_BATCH` / `_BLOB_BATCH_BYTES` | `20` / `67108864` | Attachment blobs per transaction — at most this many and this many bytes (always at least one). |
| `ACCOUNT_PURGE_MAX_BYTES_PER_SECOND` | `33554432` | Ceiling on attachment bytes deleted per second — and so on the WAL written (1 MiB – 1 GiB). |
| `ACCOUNT_PURGE_THREAD_BATCH` | `200` | Checkpoint thread ids per call to the agents service. |
| `ACCOUNT_PURGE_RETRY_MAX_SECONDS` | `3600` | Ceiling for the back-off after a failed purge step. |

### User secrets (`UserSecretsSettings`)

The per-user secrets store (plan 46 Part A): MCP tokens, custom-header keys, OAuth tokens, model-provider keys, workflow header values. Read only by `engine/account/user_secrets.py` and `engine/account/step_up.py`. Design, rotation and residuals: [secrets.md](secrets.md).

| Env var | Default | What it does |
| --- | --- | --- |
| `USER_SECRETS_KMS_KEY_ID` | `""` | The KMS key that generates and wraps every secret's data key (`DenisUserSecretsKey` on Dennis; unset locally = the dev key under `KMS_BACKEND=file`). Optional on purpose: unset, the bridge still boots and every secret write or open fails closed with 503 `secrets_unavailable`. The `file` backend is refused at use (not at boot) unless `APP_ENV` is `development` or `test`. |
| `USER_SECRETS_KMS_KEY_VERSION` | `1` | The label stored with each wrapped data key (1–255 characters; on Dennis the key's current version OCID). OCI does not report which version wrapped a key, so after a rotation the operator sets the new label and releases; the maintenance loop re-wraps every row still on the old one. Rotate first, relabel second. |
| `USER_SECRETS_OPEN_LIMIT_PER_PURPOSE` | `60` | Opens per minute per (user, secret purpose). Past it: 429 `secrets_rate_limited`. |
| `USER_SECRETS_OPEN_LIMIT_PER_USER` | `300` | Opens per minute per user. |
| `USER_SECRETS_OPEN_LIMIT_GLOBAL` | `1000` | Opens per minute across the service. |
| `USER_SECRETS_ANOMALY_DISTINCT_USERS` | `20` | More distinct users opening secrets in one minute logs `secrets_open_anomaly`. |
| `USER_SECRETS_STEP_UP_WINDOW_SECONDS` | `600` | How long a fresh Microsoft sign-in (`purpose=secrets`) lets the newly minted session manage secrets (60–3600). |
| `USER_SECRETS_STEP_UP_STARTS_PER_HOUR` | `10` | Fresh sign-ins for secrets one user may start per hour (429 past it). |
| `USER_SECRETS_REWRAP_BATCH` | `500` | Rows per re-wrap transaction after a key rotation (1–5000). |
| `USER_SECRETS_USAGE_RETENTION_DAYS` | `90` | Daily use counts (`user_secret_usage`) are pruned after this (1–3650). |

The open limits are counted in Redis in one-minute fixed windows and, unlike the route rate limits, **fail closed**: Redis down means no secret is opened (503).

### Model providers (`ProviderSettings`)

Each user's own model providers and keys (plan 47). See [keys-and-providers](../flows/keys-and-providers.md). Rate limits are in the table above (`PROVIDER_*`, `MODEL_SLOTS_*`). The keys themselves are `user_secrets` rows (§ User secrets above).

| Env var | Default | What it does |
| --- | --- | --- |
| `LLM_ENDPOINTS` | `[]` | The admin-defined OpenAI-compatible endpoints offered to users, as JSON (a list, or an object keyed by id) — the **same value the agents service reads**: it is deliberately **not** wired into either compose or `.env.example` (owner decision: a user adds their own server in Settings → Providers instead, `CUSTOM_MODEL_SERVERS_MAX` below), so it takes effect only when added to both services' environment at deploy time — for servers inside the stack's own network, which the egress proxy would refuse. The bridge keeps only each entry's `id` (`[A-Za-z0-9][A-Za-z0-9_.-]{0,39}`, unique), display name (`name`, `display_name` or `label`; else the id) and whether a per-user key is needed (`needs_key`, `requires_key` or `key_required`; default `true`). The base URL and models stay in agents: no user can point anything at a host. Offered as provider `endpoint:<id>` to every user. A bad id, or one starting with `custom-` (reserved for users' own servers), is a startup error. |
| `CUSTOM_MODEL_SERVERS_MAX` | `10` | How many custom OpenAI-compatible servers one user may add in Settings → Providers (0–50; plan 47 §3.12). Each is the user's own provider `endpoint:custom-<16 hex>`, reached only through the `mcp_gateway` egress proxy (the agents service's `MCP_GATEWAY_URL`; empty = custom servers cannot be reached). |
| `CUSTOM_SERVERS_ALLOW_PRIVATE` | `true` | Whether a custom server's URL may name a private IP or a local / single-label host (a laptop or LAN vLLM). Only the bridge's save check; the egress proxy decides reachability — locally `smokescreen.local.yaml` allows the RFC 1918 ranges, on Dennis `smokescreen.yaml` refuses them. Link-local, multicast and unspecified addresses are always refused. Not set in either compose. |
| `PROVIDER_VALIDATE_TIMEOUT_SECONDS` | `15.0` | The whole test call through the agents service (`POST /providers/{id}/validate`, which gives the provider 10 s); a timeout counts as unreachable (0 < x ≤ 60). |
| `PROVIDER_CHECK_INTERVAL_HOURS` | `24` | The daily check re-tests an active provider last checked longer ago than this (1–168). |
| `PROVIDER_CHECK_LOOP_SECONDS` | `3600` | How often the check loop wakes (60–86400); a full batch looks again at once. |
| `PROVIDER_CHECK_BATCH_SIZE` | `50` | Providers re-tested per pass (1–1000). |
| `MODEL_CATALOG_CACHE_SECONDS` | `60` | How long the agents service's model catalogue (`GET /catalog/models`) is kept in the bridge before it is asked again (0–3600). The picker rule and the save-time check read it. |

### MCP servers (`McpSettings`)

Per-user MCP servers and connectors (plan 46 Part D): the registry, test connection, OAuth and the background sweep. See [mcp-servers](../flows/mcp-servers.md) and [connectors](../flows/connectors.md). Rate limits are in the table above (`MCP_*_RATE_LIMIT_*`).

| Env var | Default | What it does |
| --- | --- | --- |
| `MCP_GATEWAY_URL` | `""` (MCP off) | The `mcp_gateway` egress proxy, `http://mcp_gateway:4750` in both composes. Every connection to a user's server or an OAuth endpoint goes through it, with no direct fallback. Empty: no remote MCP call, routes that need one answer 503 `mcp_unavailable`, servers are saved untested, and runs carry no `mcp_access` (the run opens no MCP server). |
| `MCP_PROBE_TIMEOUT_SECONDS` | `10.0` | The whole connection test, both transports (0 < x ≤ 60). |
| `MCP_OAUTH_HTTP_TIMEOUT_SECONDS` | `10.0` | One OAuth HTTP call: discovery, token, refresh, revoke (0 < x ≤ 60). |
| `MCP_MAX_SERVERS_PER_USER` | `20` | Servers one user may have, connectors included (1–100). |
| `MCP_MAX_TOOLS_PER_SERVER` | `100` | A test that lists more fails with `too_many_tools` (1–1000). |
| `MCP_OAUTH_REDIRECT_URI` | `""` | The OAuth callback. Empty: derived from the first listed identity provider's redirect URI (`ENTRA_REDIRECT_URI`, `OIDC_REDIRECT_URI` or `OIDC_<ID>_REDIRECT_URI`; same origin and API prefix, `…/api/v1/plugins/oauth/callback`), so neither compose sets it. |
| `MCP_OAUTH_CLIENT_NAME` | `magenticX` | `client_name` of our client metadata document and DCR registrations (1–80 characters). |
| `MCP_OAUTH_CLIENTS` / `MCP_OAUTH_CLIENTS_FILE` | `{}` | Our own OAuth apps at the providers that issue no client by themselves (neither CIMD nor DCR: Google, GitHub, Microsoft), a JSON object `{"<key>": {"client_id": "…", "client_secret": "…"}}`. The key is a catalogue id, or the one its connector profile names (`google` for Gmail, Drive and Calendar; `github`, which also has `app`, the GitHub App's name in its address; `microsoft` for Outlook). An empty `client_id` = that app is not set up, and its connectors stay under "Coming later". Locally the compose builds it from `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` / `GITHUB_APP` and `OUTLOOK_CLIENT_ID` / `OUTLOOK_CLIENT_SECRET` in `.env` ([setup steps](../flows/connectors.md#setting-up-the-google-app)). On Dennis it is a Swarm secret read through `MCP_OAUTH_CLIENTS_FILE`. Anything but a JSON object is a startup error. |
| `MCP_OAUTH_STATE_TTL_SECONDS` | `600` | A started OAuth connection must come back within this (60–3600). |
| `MCP_OAUTH_REFRESH_LEEWAY_SECONDS` | `300` | An access token with less than this left is refreshed before a run or test uses it; the sweep refreshes at twice this (30–3600). |
| `MCP_SWEEP_INTERVAL_SECONDS` | `300` | The background sweep's cadence (30–86400). |
| `MCP_SWEEP_BATCH_SIZE` | `50` | Servers re-listed per sweep pass (1–1000). |
| `MCP_TOOLS_RECHECK_HOURS` | `24` | A server last checked longer ago than this is re-listed by the sweep (the rug-pull check; 1–720). |
| `MCP_CREDENTIALS_TASK_WAIT_SECONDS` | `3.0` | `POST /v1/internal/credentials` waits up to this for the mirror row of a background task that just started, or of a finished one that goes on, before answering 404 (0–30). |

### Attachments, speech, share, generation

| Env var | Default | What it does |
| --- | --- | --- |
| `ATTACHMENT_MAX_SIZE_BYTES` | `26214400` (25 MB) | Max single-attachment size. |
| `ATTACHMENT_MAX_TOTAL_BYTES` | `26214400` (25 MB) | Max combined size per message. |
| `ATTACHMENT_MAX_PER_MESSAGE` | `10` | Max attachments per message. |
| `ATTACHMENT_DOCX_PREVIEW_TOKEN_TTL_SECONDS` | `60` | Lifetime of a signed DOCX-preview token. |
| `ATTACHMENT_INLINE_CACHE_MAX_AGE_SECONDS` | `300` | `Cache-Control max-age` on inline attachment responses. |
| `ATTACHMENT_STREAM_CHUNK_BYTES` | `524288` (512 KB) | Chunk size when streaming a blob. |
| `ATTACHMENT_PDF_PREVIEW_MAX_SOURCE_BYTES` | `20971520` (20 MiB) | Largest Office file rendered as a PDF preview (the sandbox runner's input cap); larger → 413. |
| `ATTACHMENT_PDF_PREVIEW_MAX_BYTES` | `31457280` (30 MiB) | Largest PDF (preview or export) the bridge accepts from the agents service, serves and caches. |
| `ATTACHMENT_THUMBNAIL_MAX_SOURCE_BYTES` | `26214400` (25 MiB) | Largest image the thumbnail route reads from the database and decodes; larger → 413. |
| `ATTACHMENT_THUMBNAIL_MAX_PIXELS` | `40000000` | Most pixels (width × height, read from the header before decoding) an image may have to be thumbnailed; more → 413. Also set as Pillow's process-wide `MAX_IMAGE_PIXELS` (decompression-bomb guard). Min `65536`. |
| `ATTACHMENT_THUMBNAIL_MAX_CONCURRENT` | `2` | Thumbnail decodes running at once across the process (a decoded 40 MP image is ~160 MB). |
| `ATTACHMENT_THUMBNAIL_PAGE_TIMEOUT_SECONDS` | `20` | How long a document's first-page render (or a workbook's grid read) may wait for its worker slot and run, together; past it → 503. One PDFium render runs at a time (not thread-safe). |
| `ATTACHMENT_THUMBNAIL_PDF_MAX_PAGES` | `10000` | A PDF with more pages is not thumbnailed → 413. |
| `ATTACHMENT_THUMBNAIL_OFFICE_MAX_CONCURRENT` | `2` | Office → PDF conversions in the sandbox box started by thumbnails at once (only when the Office PDF is not cached yet). |
| `ATTACHMENT_THUMBNAIL_SHEET_MAX_PART_BYTES` | `16777216` (16 MiB) | Largest unpacked size, from the zip directory, of a workbook part openpyxl reads whole (shared strings, styles…) for the grid snippet → 413. |
| `ATTACHMENT_THUMBNAIL_SHEET_MAX_UNPACKED_BYTES` | `209715200` (200 MiB) | Largest unpacked size of a whole workbook for the grid snippet → 413. |
| `ATTACHMENT_THUMBNAIL_CACHE_MAX_AGE_SECONDS` | `86400` | `Cache-Control: private, max-age` on thumbnails; after it the browser revalidates with the ETag (304). |
| `OUTPUT_CAPTURE_BATCH_FILES` | `20` | Presented files fetched per request for the run-end snapshot (≤ 20, the agents service's per-request cap). |
| `SPEECH_DICTATION_MAX_BYTES` | `26214400` (25 MB) | Max dictation upload. |
| `SPEECH_DICTATION_READ_CHUNK_BYTES` | `1048576` (1 MB) | Read-chunk size for dictation. |
| `SPEECH_READ_ALOUD_MAX_CHARS` | `20000` | The most of an answer that is read aloud (500–50,000; about 20 minutes of sound). A longer one ends at a sentence with "the rest of the answer is in the chat". |
| `MAX_PINNED_CONVERSATIONS` | `30` | Pins per user (1–100). The UI loads every pin in one page, whose ceiling is 100. |
| `MAX_CONVERSATION_GROUPS` | `50` | Groups a user can make in the sidebar (1–200); one more is a `409`. |
| `SHARE_DEFAULT_TTL_DAYS` | `30` | Default share-link lifetime. |
| `SHARE_MAX_TTL_DAYS` | `365` | Max share-link lifetime. |
| `GENERATION_TITLE_MAX_LEN` | `120` | Max generated title length. |
| `GENERATION_TITLE_MIN_CANDIDATES` | `3` | Min title candidates the bridge expects from agents. |
| `GENERATION_SUGGESTION_MAX_LEN` | `160` | Max suggestion length. |
| `GENERATION_SUGGESTION_MIN_CANDIDATES` | `6` | Min suggestion candidates expected. |
| `GENERATION_SUGGESTION_COUNT` | `10` | Suggestions requested. |
| `GENERATION_SUGGESTION_RECENT_CONTEXT_COUNT` | `8` | Recent messages fed as suggestion context. |
| `GENERATION_TITLE_BRANCH_TAIL_MESSAGES` | `6` | `/rename` with no text: the last messages of the branch put in the excerpt (with its first user message). |
| `GENERATION_TITLE_BRANCH_MESSAGE_MAX_CHARS` | `1500` | Cap on one message in that excerpt. |
| `GENERATION_TITLE_BRANCH_MAX_CHARS` | `8000` | Cap on the whole excerpt; the oldest tail messages go first. |

### Agent-builder "Try it" (`AgentTrialSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `AGENT_TRIAL_DRAFT_TTL_SECONDS` | `7200` | Lifetime of a trial run's draft in Redis (`trial:draft:{run_id}`). The run reads it once at start and drops it. |
| `AGENT_TRIAL_CONVERSATION_TTL_HOURS` | `24` | A trial conversation nobody Reset is deleted this long after it started (with its agents-service threads and files). |
| `AGENT_TRIAL_SWEEP_INTERVAL_SECONDS` | `3600` | How often the trial sweeper looks for expired trials. |
| `AGENT_TRIAL_SWEEP_BATCH_SIZE` | `50` | Trials deleted per sweep transaction; a full batch looks again at once. |

### Workflow runs (`WorkflowSettings`)

Plan 38, Step 1: the bridge's side of running a workflow (the agents service owns the engine; its caps are code constants). See [workflows](../flows/workflows.md).

| Env var | Default | What it does |
| --- | --- | --- |
| `WORKFLOW_APPROVAL_TTL_HOURS` | `24` (1–720) | A run paused on an approval longer than this is failed as expired, freeing the workflow's live slot. |
| `WORKFLOW_RUN_STREAM_IDLE_TIMEOUT_SECONDS` | `900` (60–86400) | A leg that has persisted nothing for this long is failed by the watchdog; also the read timeout on the agents stream. |
| `WORKFLOW_RUN_STREAM_MAX_SECONDS` | `3600` (60–86400) | Wall-clock ceiling on one leg (the start, or one resume). |
| `WORKFLOW_RUN_WATCHDOG_INTERVAL_SECONDS` | `60` (5–3600) | How often the watchdog looks for stalled legs and expired approvals. |
| `WORKFLOW_MAX_RUNS_PER_WORKFLOW` | `200` | Runs kept per workflow; the oldest finished ones are pruned on each start (a live run never is). |
| `WORKFLOW_MAX_ACTIVE_RUNS_PER_USER` | `5` (1–100) | Runs a user may have `queued` or `running` at once (429 past it); `waiting` runs hold no connection and are not counted. |
| `WORKFLOW_RUN_MAX_EVENTS` | `20000` | Events stored per run; past it one truncation marker, then only `RUN_*` and the approval interrupt. |
| `WORKFLOW_RUN_MAX_EVENT_BYTES` | `65536` | One event's serialised size; larger is stored as a marker with a preview of half this. |
| `WORKFLOW_RUN_MAX_INPUT_BYTES` | `65536` | A run's `inputs`, serialised (422 past it). |
| `WORKFLOW_MAX_SPEC_BYTES` | `524288` | A spec forwarded to the agents service (create / update / validate); the engine's own cap is 256 KiB. |
| `WORKFLOW_RUN_PERSIST_BATCH` | `50` | Events written per transaction. |
| `WORKFLOW_RUN_PERSIST_INTERVAL_MS` | `250` | Longest an event waits in the buffer before it is persisted and published live. |
| `WORKFLOW_RUNS_PAGE_SIZE` | `20` | Runs per page of the run list. |
| `WORKFLOW_RUN_STREAM_HEARTBEAT_SECONDS` | `15` | Keep-alive comment on an idle live event stream. |
| `WORKFLOW_TRIGGER_MAX_DEPENDENTS` | `5` (1–50) | Workflows one source workflow may start when it finishes; refused at Publish past it. |
| `WORKFLOW_TRIGGER_MAX_CHAIN` | `10` (1–100) | A triggered fire whose chain of source runs is this long is refused (behind Publish's cycle check). |

### Scheduler (`SchedulerSettings`)

Scheduled tasks and workflow schedules, fired by one loop in the bridge. See [scheduled-tasks](../flows/scheduled-tasks.md).

| Env var | Default | What it does |
| --- | --- | --- |
| `SCHEDULER_ENABLED` | `true` | `false`: the bridge serves traffic but fires nothing. |
| `SCHEDULER_POLL_INTERVAL_SECONDS` | `30` | The loop's tick. |
| `SCHEDULER_CLAIM_BATCH_SIZE` | `10` | Due schedules one tick claims and fires. |
| `SCHEDULER_RUN_TIMEOUT_SECONDS` | `600` | A schedule's run that worked longer than this is cancelled and its fire marked failed. Time spent waiting for its user does not count. |
| `SCHEDULER_WAIT_TIMEOUT_SECONDS` | `43200` (≥ 60) | How long such a run may wait for its user's answer; it ends earlier when the schedule's next run is due. |
| `SCHEDULER_MAX_TASKS_PER_USER` | `50` | Scheduled tasks one user may have. |
| `SCHEDULER_MIN_INTERVAL_SECONDS` | `300` | Shortest recurring cadence, interval or cron. |
| `SCHEDULER_MISSED_GRACE_SECONDS` | `300` (30–86400) | How late a workflow schedule with `missed: skip` may still fire a slot. |
| `SCHEDULER_FIRE_CLAIM_TIMEOUT_SECONDS` | `120` (≥ 30) | A claim not started after this is fired again by the sweeper. |
| `SCHEDULER_FIRE_MAX_ATTEMPTS` | `3` (1–10) | Attempts a claim gets, the first included, before it is `abandoned`. |
| `SCHEDULER_DRAIN_TIMEOUT_SECONDS` | `20` (1–120) | On shutdown, how long claimed fires may finish. Keep it well under `stop_grace_period` (60 s on Dennis). |
| `SCHEDULER_FIRE_RETENTION_DAYS` / `SCHEDULER_FIRE_FAILURE_RETENTION_DAYS` | `30` / `90` | How long finished, and failed or abandoned, fires stay in the ledger. |

### Background sub-agent tasks (`AsyncTaskSettings`)

The bridge's half of async sub-agents: mirroring tasks, relaying their events, waking the parent. The agents service has its own `ASYNC_TASKS_*` limits ([below](#async-sub-agents-and-redis-asynctaskssettings-redissettings)). See [async-subagents](../flows/async-subagents.md).

| Env var | Default | What it does |
| --- | --- | --- |
| `ASYNC_TASKS_BRIDGE_ENABLED` | `true` | Kill switch of the Redis consumers and the reconcile loop: no wake-ups and no live task frames; the routes stay. |
| `ASYNC_TASKS_CONSUMER_NAME` | `""` (the host name) | This process's name in the Redis consumer group. |
| `ASYNC_TASKS_READ_BLOCK_MS` / `ASYNC_TASKS_READ_COUNT` | `5000` / `50` | How long one group read blocks, and how many entries it takes. |
| `ASYNC_TASKS_CLAIM_IDLE_MS` | `60000` | An entry another consumer left pending this long is taken over. |
| `ASYNC_TASKS_RECONCILE_INTERVAL_SECONDS` | `60` (5–3600) | The safety-net loop's cadence. |
| `ASYNC_TASKS_UNNOTIFIED_LIMIT` | `100` | Settled tasks not yet announced, read per pass. |
| `ASYNC_TASKS_QUEUE_SWEEP_AFTER_SECONDS` | `15` | A queued message older than this with no active run is sent by the loop. |
| `ASYNC_TASKS_WAKE_RETRY_ATTEMPTS` / `ASYNC_TASKS_WAKE_RETRY_BASE_SECONDS` | `3` / `2.0` | Retries of a wake-up refused with 429, waiting base × 2ⁿ seconds. |
| `ASYNC_TASKS_WAKE_CONCURRENCY` | `4` (1–64) | Wake-ups handled at once. |
| `ASYNC_TASKS_RAW_EVENTS_MAX` | `5000` | Events stored per task; past it the oldest are dropped behind a marker. |
| `ASYNC_TASKS_CHANNEL_MAXLEN` / `ASYNC_TASKS_CHANNEL_TTL_SECONDS` | `500` / `86400` | Entries in, and idle life of, a conversation's Redis channel. |
| `ASYNC_TASKS_TASK_STREAM_BLOCK_MS` | `5000` | How often a quiet task stream checks whether its task settled. |
| `ASYNC_TASKS_LIST_LIMIT_MAX` | `500` | Tasks one list request returns at most. |

### Conversation embeddings (`EmbeddingsSettings`)

The background sweeper and search behind [conversation-embeddings](../flows/conversation-embeddings.md).

| Env var | Default | What it does |
| --- | --- | --- |
| `EMBEDDINGS_ENABLED` | `true` | Master switch of the sweeper and semantic search. |
| `EMBEDDINGS_EMBED_PATH` | `/embed` | The agents-service route that returns the vectors. |
| `EMBEDDINGS_MAX_CHARS_PER_MESSAGE` | `8000` | Characters of one message that are embedded. |
| `EMBEDDINGS_SWEEPER_BATCH_SIZE` | `64` | Messages of one owner embedded per pass. |
| `EMBEDDINGS_SWEEPER_ACTIVE_SECONDS` / `EMBEDDINGS_SWEEPER_IDLE_SECONDS` | `0.75` / `8.0` | Pause after a pass that found work / found none. |
| `EMBEDDINGS_TOOL_MESSAGE_MAX_CHARS` / `EMBEDDINGS_TOOL_MAX_LIMIT` | `800` / `20` | Characters per message, and messages per call, the agent's memory search returns at most. |

### Voice (`VoiceSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `REALTIME_DEFAULT_VOICE` | `alloy` | Default voice for voice mode and read-aloud (lowercased). |
| `REALTIME_SUPPORTED_VOICES` | `alloy,ash,ballad,coral,echo,sage,shimmer,verse,marin,cedar` | CSV allow-list of selectable voices (voice mode and read-aloud). |
| `VOICE_SPEAK_MAX_CHARS` | `600` | The longest piece of an answer voice mode speaks in one `/v1/voice/agent/{uid}/speak` call (50–4000). |
| `VOICE_MODE_DEFAULT_LANGUAGES` | `en` | Comma-separated ISO 639-1 codes voice mode falls back on when neither the conversation's script nor the browser names a language. There is no language picker: a session is told the one or two languages the user likely speaks (`engine/inference/voice_languages.py`). |

### HTTP timeouts (`HttpTimeoutSettings`)

Per-destination `httpx` timeouts, in seconds. Each destination has four knobs: `*_CONNECT_SECONDS`, `*_READ_SECONDS`, `*_WRITE_SECONDS`, `*_POOL_SECONDS`.

| Destination prefix | connect / read / write / pool defaults |
| --- | --- |
| `HTTP_AGENTS_` | 10 / 30 / 30 / 10 |
| `HTTP_GENERATION_` | 10 / 120 / 120 / 10 |
| `HTTP_SKILLS_` | 10 / 15 / 10 / 10 |
| `HTTP_INFERENCE_` | 30 / 180 / 180 / 30 |
| `HTTP_EMBEDDINGS_` | 10 / 60 / 30 / 10 |

`HTTP_COMPACTION_READ_SECONDS` (default `240`) is the read timeout of a manual compaction (plan 34): one summary call over most of the conversation while the user waits, bounded below nginx's 300 s on `/api/` so the browser always gets the bridge's own answer. Connect/write/pool follow `HTTP_INFERENCE_`.

`HTTP_CONVERSION_READ_SECONDS` (default `90`) is the read timeout of a canvas export or an Office PDF preview (plan 44 4.5): the agents service runs it in the sandbox box with a 60 s wall clock and waits 75 s itself. Connect/write/pool follow `HTTP_AGENTS_`.

`HTTP_SKILLS_REMOTE_ADD_READ_SECONDS` (default `75`) overrides only the read timeout for adding a remote skill: the agents service may download and verify up to 128 files before answering and caps that at 60 s, so the bridge waits just past it. That call is never retried.

### Proxy trust & logging

| Env var | Default | What it does |
| --- | --- | --- |
| `TRUSTED_PROXY_HEADER_NAME` | `X-Internal-Proxy-Secret` | Header carrying either secret below. |
| `TRUSTED_PROXY_SECRET` / `TRUSTED_PROXY_SECRET_FILE` | (secret) | **Required — the service refuses to start without it.** Edge-proxy marker that nginx injects on browser traffic. Only trusts the forwarded client IP (`is_trusted_proxy_request` → `resolve_client_ip`); authorizes nothing. |
| `INTERNAL_SERVICE_SECRET` / `INTERNAL_SERVICE_SECRET_FILE` | (secret) | **Required — the service refuses to start without it.** The credential between services: `require_internal_caller` checks it (`is_internal_service_request`) and `internal_service_headers()` sends it. **Must differ from `TRUSTED_PROXY_SECRET`** — the bridge refuses to start if they are equal. |
| `LOG_LEVEL` | `INFO` | Root log level (uppercased). `uvicorn.access`/`httpx` are pinned to `WARNING`. |
| `LOG_FORMAT` | `console` | `console` (dev) or `json` (prod — set in the production compose so Loki/Alloy can parse). |
| `LOG_TIMEZONE` / `TZ` | `Europe/Athens` | Timestamp timezone. |
| `LOG_REDACTION_SECRET` | (secret) | Shared HMAC key for the `client_ip` hash. Dev falls back to a random per-process key. |

### CORS (`CorsSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `CORS_ALLOWED_ORIGINS` | `localhost:8080/8050` + `127.0.0.1:8080/8050` + `localhost:8081` (the mobile app opened in a browser) (CSV, or a JSON list; the `CORS_*` tuples are `NoDecode`, so a plain origin is not JSON-parsed) | Allowed browser origins for CORS (which also keeps a foreign origin from reading the SSE streams). **Cannot contain `*` while credentials are on**, and outside `APP_ENV=development`/`test` only `https` origins on public hosts (the localhost defaults raise at startup). Dennis sets `https://agents.magenticx.com`. |
| `CORS_ALLOW_CREDENTIALS` | `true` | Allow cookies on cross-origin requests. |
| `CORS_ALLOW_METHODS` | `GET,POST,PUT,PATCH,DELETE` (CSV) | Allowed methods. |
| `CORS_ALLOW_HEADERS` | auto | Defaults to `Accept, Content-Type, Authorization, Range, If-Range, <csrf header>` if unset. |
| `CORS_EXPOSE_HEADERS` | `Content-Disposition,Content-Length,Content-Range,Accept-Ranges` (CSV) | Headers exposed to the browser (needed for download/range). |
| `CORS_MAX_AGE_SECONDS` | `600` | Preflight cache duration. |

---

## agents

LangGraph + DeepAgents runtime. Configuration splits into runtime infra, the durable checkpointer, the model catalogue, and the deep-agent filesystem. **There is no model-provider key**: every model and embedding call runs on the user's own key, delivered per request in `X-Provider-Credentials` (plan 47, [keys-and-providers](../flows/keys-and-providers.md)), so the service boots without one.

### App, MCP, traces

| Env var | Default | What it does |
| --- | --- | --- |
| `LOG_SERVICE_NAME` | `agents` | `service` field in logs. |
| `APP_ENV` / `ENV` | `development` | Environment name. |
| `APP_VERSION` / `IMAGE_TAG` | `unknown` | Version stamped on logs. |
| `MCP_GATEWAY_URL` | `""` (MCP off) | The `mcp_gateway` egress proxy (Smokescreen), `http://mcp_gateway:4750`; every MCP session leaves through it as a `CONNECT` tunnel, with no direct fallback. **Empty = MCP off**: no MCP connection at all, runs use the agent's own tools only, `GET /tools` returns `[]`, and declared MCP tools list as unavailable. Both composes hardcode it (it is no longer an `.env` setting). See [mcp-servers](../flows/mcp-servers.md). |
| `MCP_CONNECT_TIMEOUT_SECONDS` | `10` | Deadline (0 < x ≤ 120) per server session for connect, MCP handshake and tool listing, for both run sessions and catalog fetches. A server that misses it costs only its own tools (`mcp_session_unavailable`); a failed catalog fetch is not retried for 30 s. |
| `MCP_READ_TIMEOUT_SECONDS` | `300` | How long one MCP response (a tool call, an SSE event) may take to arrive (0 < x ≤ 1800). |
| `MCP_SESSION_IDLE_SECONDS` | `600` | How long an unused MCP session stays open for its owner's next run (0 ≤ x ≤ 3600; `0` closes every session at the end of its run). |
| `MCP_SESSION_PING_SECONDS` | `2` | A reused MCP session must answer a ping within this, or it is replaced (0 < x ≤ 30). |
| `LANGFUSE_BASE_URL` | `""` (tracing off) | Langfuse's internal URL, `http://langfuse-web:3000` on the `langfuse` network — never the public host. Tracing is on only with this **and** both keys set. Both composes set it; locally, stopping the Langfuse project is how you turn traces off. See [observability.md § Agent traces](../development/observability.md#agent-traces--langfuse-a-sibling-project-opt-in). |
| `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` | (secret, optional) | Keys of the Langfuse project `magenticx`, via `*_FILE`. An unreadable key file turns tracing off instead of stopping the service. |
| `LANGFUSE_SAMPLE_RATE` | `1.0` | Share of runs traced (0–1). |
| `LANGFUSE_TIMEOUT_SECONDS` | `5` | Per export request (1–30); exports run in a background thread either way. |

### Calls to the bridge (`BridgeSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `DIALOGUE_BRIDGE_URL` | `https://dialogue_bridge:8002` | The bridge's internal base URL (locally `http://`). |
| `BRIDGE_MEMORY_SEARCH_PATH` | `/v1/internal/memory/search` | Semantic search over past conversations. |
| `BRIDGE_CONVERSATIONS_PATH` | `/v1/internal/conversations` | The user's uploads behind `/conversation/input/`, and the steering claim. |
| `BRIDGE_CREDENTIALS_PATH` | `/v1/internal/credentials` | The owner's MCP access and provider keys for a background task, and the MCP access of a workflow run's Tool node. |
| `BRIDGE_AGENT_COMMAND_START_PATH` | `/v1/internal/agent-commands/start` | Counts a research's start against its command's hourly limit. |
| `BRIDGE_REQUEST_TIMEOUT_SECONDS` / `BRIDGE_CONNECT_TIMEOUT_SECONDS` | `20.0` / `10.0` | Timeouts of these calls. |

### Async sub-agents and Redis (`AsyncTasksSettings`, `RedisSettings`)

Every sub-agent runs as a background task ([async-subagents](../flows/async-subagents.md)); the caps fail closed (a refused start is a tool error the model reads).

| Env var | Default | What it does |
| --- | --- | --- |
| `REDIS_URL` / `REDIS_PASSWORD(_FILE)` | `redis://redis:6379/0` / (secret) | The stack's Redis, for the task streams the bridge reads. `rediss://` on Dennis. |
| `ASYNC_TASKS_MAX_ACTIVE_PER_USER` | `16` | Unsettled tasks per user. |
| `ASYNC_TASKS_MAX_CHILDREN_PER_TASK` | `8` | Unsettled children of one parent. |
| `ASYNC_TASKS_RUN_TIMEOUT_SECONDS` | `1800` (10–86400) | One run past this is stopped and its task errors. |
| `ASYNC_TASKS_MAX_RUNS_PER_TASK` | `50` | Runs one task may have in all. |
| `ASYNC_TASKS_LAUNCH_TOKEN_TTL_SECONDS` | `7200` (60–86400) | Lifetime of a launch token; it must outlive the longest run. |
| `ASYNC_TASKS_LAUNCH_SECRET` | (secret, optional) | Signs that token — see [§ Encryption keys in OCI KMS](#encryption-keys-in-oci-kms-cross-service-plan-48). |
| `ASYNC_TASKS_SELF_URL` | `http://agents.internal` | A name only: these requests are served in process. |
| `ASYNC_TASKS_EVENTS_MAXLEN` / `ASYNC_TASKS_EVENTS_MAX_BYTES` / `ASYNC_TASKS_EVENTS_TTL_SECONDS` | `20000` / `8388608` / `3600` | Entries, bytes and life after settling of one task's event stream. |
| `ASYNC_TASKS_STREAMS_MAXLEN` | `10000` | Entries kept in the shared status and outbox streams. |
| `ASYNC_TASKS_RESULT_PREVIEW_CHARS` | `2000` | Characters of a result kept as its preview. |

### Internal TLS client

| Env var | Default | What it does |
| --- | --- | --- |
| `INTERNAL_CA_CERT_PATH` | `None` | CA to verify the bridge and the sandbox runner (and to enable Postgres TLS on the checkpointer URL and Redis). |
| `INTERNAL_CLIENT_CERT_PATH` | `None` | Client cert presented for mTLS to the bridge and the sandbox runner. |
| `INTERNAL_CLIENT_KEY_PATH` | `None` | Matching client key. |

### Durable checkpointer (`CheckpointerSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `AGENT_RUNTIME_DATABASE_URL` | `postgresql://admin:admin@chat_postgres:5432/agent_runtime` | psycopg3 conninfo for the LangGraph `AsyncPostgresSaver`. **Raw `postgresql://` (not `+asyncpg`).** TLS is auto-appended (`sslmode=verify-full&sslrootcert=…`) when `INTERNAL_CA_CERT_PATH` is set and the URL has no `sslmode`. Both composes set the user to the agents' own role `agents_app` (made by [`setup`](#setup-one-shot-job)). The database must already exist: `setup` creates it, the service does not. |
| `AGENT_RUNTIME_DATABASE_PASSWORD_FILE` | (secret) | Password spliced into a password-less conninfo (prod: the `agents_db_password` secret). An inline password (dev: `agents_app:${AGENTS_DB_PASSWORD}`) wins. |
| `AGENT_RUNTIME_POOL_MIN_SIZE` | `2` | Min checkpointer pool connections. |
| `AGENT_RUNTIME_POOL_MAX_SIZE` | `20` | Max checkpointer pool connections. |
| `AGENT_RUNTIME_POOL_MAX_IDLE` | `300` | Idle-connection reap (seconds). |
| `AGENT_RUNTIME_POOL_TIMEOUT` | `30.0` | Wait for a pool connection (seconds). |
| `AGENT_RUNTIME_SETUP_ON_STARTUP` | `true` | Run `AsyncPostgresSaver.setup()` (idempotent DDL) on boot. Emergency opt-out, mirrors the bridge's migration knob. |
| `LANGGRAPH_STRICT_MSGPACK` | `true` | Strict msgpack deserialization allow-list — blocks the `JsonPlusSerializer` RCE class (CVE-2025-64439). Exported into the env LangGraph reads. **Leave on.** |
| `LANGGRAPH_AES_KEY` | (secret, optional) | AES key for `EncryptedSerializer` (at-rest checkpoint encryption) — and, through the same cipher, for conversation file bytes (plan 36). Empty ⇒ no encryption of either. Resolved `LANGGRAPH_AES_KEY_WRAPPED` (KMS ciphertext + `LANGGRAPH_AES_KEY_KMS_KEY_ID`, plan 48) → `LANGGRAPH_AES_KEY_FILE` → `LANGGRAPH_AES_KEY`. Handed to the serializer directly; never copied into `os.environ`. Dennis sets only the wrapped form. |

### Proxy trust, logging & redaction

| Env var | Default | What it does |
| --- | --- | --- |
| `TRUSTED_PROXY_HEADER_NAME` | `X-Internal-Proxy-Secret` | Header carrying the internal-caller secret. |
| `INTERNAL_SERVICE_SECRET` / `INTERNAL_SERVICE_SECRET_FILE` | (secret) | **Required — refuses to start without it.** Checked on every route; sent on calls to the bridge and the sandbox runner. Settings field `proxy.internal_service_secret`. `TRUSTED_PROXY_SECRET` is not read. |
| `LOG_LEVEL` | `INFO` | Root log level. |
| `LOG_FORMAT` | `console` | `console` / `json` (production sets `json`). |
| `LOG_TIMEZONE` / `TZ` | `Europe/Athens` | Timestamp timezone. |
| `LOG_REDACTION_SECRET` | (secret) | `client_ip` hash key. Falls back to `SESSION_TOKEN_SECRET`, then a random per-process key. |

### Agent registry & generation

| Env var | Default | What it does |
| --- | --- | --- |
| `DISABLED_AGENT_SLUGS` | (empty, CSV) | Agent slugs to hide from discovery (normalized lowercase, de-duped). |
| `MODEL_OVERRIDES` | `{}` | Admin overrides on the collected model catalogue (plan 47 §3.10), JSON: per `provider:model` spec, any fact (context window, efforts, …, also `kind` — `chat` / `embedding` / `other` — and an embedding model's `dimensions`) or `{"hidden": true}`. The only hand-written part of the model list — see **Models** below. Empty = none. |
| `LLM_ENDPOINTS` | `[]` | Admin-defined OpenAI-compatible endpoints as a JSON list of `{id, name, base_url, needs_key, models}`, e.g. a local vLLM inside the stack's network, reached directly. A model may declare its facts, including `kind: "embedding"` and `dimensions` for an embedding model. Ids starting with `custom-` are refused (users' own servers, which arrive per request in `X-Provider-Endpoints` and always go through the egress proxy). The bridge reads the same variable for the public facts (§ Model providers); not wired into the composes or `.env.example` (set at deploy time when wanted). |
| `DEFAULT_AGENT_MODEL` | `openai:gpt-6-luna` | The model of a workflow LLM step that names none. The builders preselect the user's own default instead ([Claude while Anthropic is active](../flows/keys-and-providers.md#claude-by-default)). |
| `MODEL_CATALOG_REFRESH_ENABLED` | `true` | The daily catalogue refresh from models.dev. |
| `MODEL_CATALOG_SOURCE_URL` | `https://models.dev/api.json` | Where it reads (no key, no user data sent). |
| `MODEL_CATALOG_REFRESH_HOURS` / `MODEL_CATALOG_INITIAL_DELAY_SECONDS` | `24` / `60` | Cadence, and the wait after a boot that already has rows (an empty table refreshes at once). |
| `MODEL_CATALOG_TIMEOUT_SECONDS` / `MODEL_CATALOG_MAX_BYTES` | `30` / `33554432` | Bounds on that download; a larger response is refused whole. |
| `MODEL_REQUEST_TIMEOUT_SECONDS` / `MODEL_MAX_RETRIES` | `600` / `2` | One chat-model HTTP call to a provider, and the client's own retries. |
| `EMBED_TIMEOUT_SECONDS` | `60` | One embedding call (a batch) to a provider. |
| `PROVIDER_VALIDATE_TIMEOUT_SECONDS` | `10` | The test call that validates a user's key (0 < x ≤ 60). The bridge has its own, longer value under the same name. |
| `TITLE_CANDIDATE_COUNT` | `4` | Title candidates generated. |
| `TITLE_MIN_CANDIDATES` | `3` | Min acceptable title candidates. |
| `TITLE_MAX_LEN` | `120` | Max title length. |
| `TITLE_TEMPERATURE` | `1.0` | Title-generation temperature. |
| `TITLE_MAX_TOKENS` | `1024` | Title-generation output cap. Titles run on the conversation's own main model (plan 47 §3.6), whose reasoning counts against it at the lowest effort. |
| `SUGGESTION_COUNT` | `10` | Suggestions generated. |
| `SUGGESTION_MAX_LEN` | `160` | Max suggestion length. |
| `SUGGESTION_TEMPERATURE` | `0.8` | Suggestion temperature. |
| `SUGGESTION_MAX_TOKENS` | `2048` | Suggestion output cap (same reason). |
| `SIDE_CALL_TIMEOUT_SECONDS` | `30` | Bound on one title, suggestions or recap call, retries included. Side calls run on the agent's main model at the lowest effort it lists (`none`, else `minimal`, else `low`; none of them → no effort sent); there is no separate utility model. |

### Runtime models & voices (`RuntimeModelsSettings`)

| Env var | Default | What it does |
| --- | --- | --- |
| `OPENAI_STT_MODEL` | `gpt-transcribe` | Dictation and voice-mode speech-to-text model. A `gpt-transcribe*` model also gets the speaker's likely languages as `languages`; older ones only the `prompt` hint. (`gpt-4o-transcribe` shuts down 2027-02-26.) |
| `REALTIME_SPEAKER_MODEL` | `gpt-realtime-2.1-mini` | The voice of read aloud and voice mode: a Realtime model used only to read. (OpenAI's text-to-speech endpoint has no model left after 2027-01-06.) |
| `REALTIME_SPEAKER_WS_URL` | `wss://api.openai.com/v1/realtime` | Read aloud's way in: the WebSocket the agents service opens (`wss://` only). |
| `REALTIME_SPEAKER_URL` | `https://api.openai.com/v1/realtime/calls` | Where the browser's WebRTC offer is sent (OpenAI's unified interface). |
| `REALTIME_SPEAKER_TIMEOUT_SECONDS` | `20` | Deadline for opening either session (0 < x ≤ 120). |
| `REALTIME_SPEAKER_MAX_OUTPUT_TOKENS` | `4096` | Ceiling per spoken piece (256–4,096, the API's own maximum), so a runaway reply is cut on the user's key. |
| `REALTIME_SPEAKER_INSTRUCTIONS` | read every message aloud word for word, never answer it, in a warm conversational voice with a native accent | The reader's session instructions (≤ 2,000 characters). |
| `REALTIME_SUPPORTED_VOICES` | `alloy,ash,ballad,coral,echo,sage,shimmer,verse,marin,cedar` (CSV) | Voice allow-list for read-aloud (voice mode speaks through it). |

### Agent models

**Omni deep agent** (`OMNI_*`): `OMNI_MAIN_MODEL`, `OMNI_RESEARCHER_MODEL` and `OMNI_WRITER_MODEL` all default to `openai:gpt-6-luna`; a user whose Anthropic is active runs on Claude instead ([keys-and-providers](../flows/keys-and-providers.md#claude-by-default)).

**Models** (plan 47 §3.10): which models exist and what each can do is **collected**, never hand-written: the provider's own list (called with the user's key) says which models a user can pick, and the `model_catalog` table in `agent_runtime` — refreshed daily from models.dev and the providers' own facts — says what each can do (context window, max output, reasoning, effort levels, tool calling, inputs, release date, price as an estimate). Merge per model: `MODEL_OVERRIDES` → the provider's facts → models.dev → the installed LangChain profile → unknown. Each row has a `kind` — `chat`, `embedding` or `other` (models.dev's `type`; Google's `supportedGenerationMethods`, where `embedContent` without `generateContent` means embedding; or an override / endpoint declaration) — and, for an embedding model, `dimensions` (models.dev's `limit.output` when > 1, an override, or learned from the first vector). **Offered** is per kind: a chat model when it has a known context window, can call tools and is not hidden; an embedding model when it is not hidden. The chat pickers show only `chat`, the bridge's embedding-model choice only `embedding`. The bridge reads the catalogue through `GET /catalog/models` (the picker rule, [keys-and-providers](../flows/keys-and-providers.md)); the agents harness reads it directly for windows, efforts and the reasoning-summary switch. The exact shapes of `MODEL_OVERRIDES` and `LLM_ENDPOINTS` are in `agents/core/settings.py`.

**Reasoning summaries** (`REASONING_SUMMARY`, default `auto`; `concise` / `detailed` / `off`): every OpenAI reasoning model is built asking for its summary of its reasoning (`reasoning_summary_kwargs`), which streams into the chat's CoT as thoughts and shows in Langfuse. `off` asks for none — OpenAI may require a verified organization for summaries. Which models reason: their `reasoning` in the model catalogue (see **Models** above). See `harness/models/providers/openai.py`.

**Reasoning effort** (no env var of its own; the levels are the model catalogue's effort levels): the user picks how hard the agent thinks per message in the composer, the bridge stores it on the user message and puts it in the run context as `effort`, and `EffortMiddleware` sends it with every model call whose model lists that level — the main agent, every sub-agent and every background task (they inherit it). OpenAI gets `reasoning.effort`, with the reasoning summary kept. Any other model call (a gpt-4o sub-agent, say) is sent exactly what it was before. `GET /agents/{user_id}/{agent_slug}/model` tells the composer which levels the agent's main model accepts. See `harness/models/effort.py`.

### Deep-agent filesystem, conversation files & summarization

| Env var | Default | What it does |
| --- | --- | --- |
| `MAGENTICX_GLOBAL_ROOT` | `/var/magenticx/global` | The global plane on the `magenticx_data` volume: platform agent folders (`agents/<slug>/`, scanned at boot; none ship in the image any more) and the skills catalogue (build-time content). |
| `PLATFORM_SKILLS_ENABLED` | `true` | The platform skills tier (plan 44): Anthropic's document skills (docx, xlsx, pptx, pdf) and our own `workflows`, mounted read-only at `/platform_skills/` in every deep agent. `false` drops the mount, and the next remote sync re-admits the catalogue copies it had refused. |
| `PLATFORM_SKILLS_ROOT` | `harness/skill_registry/platform_skills` (in the image) | Where the platform skills are read from. Tests point it elsewhere; leave it in deployments. |
| `CONVERSATION_FILE_MAX_BYTES` | `104857600` (100 MB) | Largest single conversation file (plan 36). A technical safety limit — one file is held in memory to encrypt and write it — not a quota: there is none, and no TTL. An over-cap `write_file`/`edit_file` returns an error the model can act on. |
| `CONVERSATION_INPUT_CACHE_BYTES` | `134217728` (128 MB) | Process-wide cache of upload bytes read from the bridge for `/conversation/input/`, keyed by content hash. `0` disables it. |
| `STEERING_ENABLED` | `true` | Steering: the main agent of an interactive run reads a message the user sent while it worked, before its next model call. Off: the message is sent when the run ends, as before. |
| `STEERING_CLAIM_TIMEOUT_SECONDS` | `3.0` | Timeout of the steering claim call to the bridge (0 < x ≤ 30). It sits in front of a model call, so it gives up fast; a missed message is read at the next step or sent at the run end. |
| `TOOL_RESULT_INLINE_IMAGES` | `4` | Images of one tool result the model is shown at once (`ToolImagesMiddleware`); every image is saved under `/large_tool_results/images/` for `view_image`. 0–20 |
| `MEMORY_MAX_ENTRIES` | `60` | Saved memories per (user, agent); past it `remember` refuses new ones. |
| `VIEW_IMAGE_MAX_BYTES` | `10485760` (10 MB) | Largest image `view_image` will hand to the model. Unlike the AG-UI preview bounds this caps the **model's** copy, so it guards context cost rather than display size. |
| `OUTPUT_MAX_FILE_BYTES` / `OUTPUT_MAX_FILES` | `26214400` (25 MB) / `20` | Caps on the presented-file read the bridge snapshots at run end: larger files are reported missing, more paths per request is a 422. |
| `SANDBOX_EXECUTION_ENABLED` | `false` | Fail-closed kill switch for sandboxed command execution: while false, workspace assembly refuses to mint a sandbox-capable default backend, which is exactly what would make deepagents expose its `execute` tool. Both composes set it `true`; on Dennis, set it `false` and release to remove `execute`. See [sandboxed-execution.md](../flows/sandboxed-execution.md). |
| `SANDBOX_RUNNER_URL` | `""` (no `execute`) | The sandbox runner's base URL (sibling project [sandbox](https://github.com/konstantinosmpouros/sandbox)). `execute` exists only when this is set **and** `SANDBOX_EXECUTION_ENABLED` is true. Locally `${SANDBOX_RUNNER_URL:-}`; set `http://sandbox_runner:8090` in `magenticx/.env` when the runner runs. `docker-compose-denis.yaml` sets `https://sandbox_runner:8090` (mTLS over the `sandbox` overlay). |
| `SANDBOX_RUNNER_TIMEOUT_SECONDS` | `330` | HTTP read timeout for one `execute` call (0 < x ≤ 3600). Must exceed the runner's own 300 s wall-clock kill, so a slow command comes back as the runner's `timeout` result rather than a client error. |
| `SANDBOX_RUNNER_CONNECT_TIMEOUT_SECONDS` | `10` | Connect timeout to the runner (0 < x ≤ 120). |
| `SANDBOX_CONVERSION_TIMEOUT_SECONDS` | `60` | Wall clock of the platform's own conversions in the box — canvas export, Office PDF preview (plan 44 4.5; 5 ≤ x ≤ 300). They run only when `execute` may (`SANDBOX_EXECUTION_ENABLED` + `SANDBOX_RUNNER_URL`). |
| `SUMMARIZATION_TRIGGER_FRACTION` | `0.95` | Compact automatically when the context reaches this fraction of a model's window (models with a known window — see **Models**, `context_window`). |
| `SUMMARIZATION_KEEP_FRACTION` | `0.30` | Only bounds deepagents' overflow clipping: every compaction, automatic or manual, folds everything before the latest question. |
| `SUMMARIZATION_TRIGGER_TOKENS` | `200000` | Fallback token trigger for profile-less models. |
| `SUMMARIZATION_KEEP_MESSAGES` | `20` | Fallback recent-message retention. |
| `SUMMARIZATION_MANUAL_MIN_FRACTION` | `0.05` | A **manual** compaction (the context panel's button or `/compact`, plan 34) is allowed once the context passes this fraction of the window. The UI applies the same 5% (`MANUAL_COMPACTION_MIN_PERCENT`). |

### Model-call rate-limit retry (`RateLimitRetrySettings`)

`RetryOnRateLimitMiddleware` (`harness/middlewares/rate_limit.py`), guaranteed outermost on every deep agent and declared sub-agent, waits out a provider 429 instead of failing the run. The OpenAI client's own short retries rarely outlast a per-minute token quota.

| Env var | Default | What it does |
| --- | --- | --- |
| `MODEL_RATE_LIMIT_RETRY_ATTEMPTS` | `4` (1–10) | Attempts in all, the first included. |
| `MODEL_RATE_LIMIT_RETRY_DELAY_SECONDS` | `15.0` | Wait before each retry; a larger numeric `Retry-After` from the provider wins. |
| `MODEL_RATE_LIMIT_RETRY_MAX_DELAY_SECONDS` | `120.0` | Cap on any single wait. |

A 429 with code `insufficient_quota` (the account is out of credit) is never retried. Re-issuing is safe, because a 429 is refused before any token streams. Each retry logs `model_call_rate_limited`. The run emits nothing while it waits, but the bridge's stream keeps heartbeating.

### Deep Research (`ResearchSettings`)

Platform ceilings of a research run (plan 06, [deep-research](../flows/deep-research.md)). The run's mode, from its command, sets its budget (Research `/research` 25 sources / 60 searches and reads / 8 min / 60 k output tokens, Deep research `/deep-research` 50 / 120 / 15 min / 120 k); both are clamped to these, so lowering one caps both modes at once. The defaults are the Deep research mode's own values.

| Env var | Default | What it does |
| --- | --- | --- |
| `RESEARCH_MAX_SOURCES` | `50` (1–200) | Most distinct pages (normalised URLs) one research may gather. |
| `RESEARCH_MAX_TOOL_CALLS` | `120` (1–500) | Most searches and page reads (the research's own card and file tools are not counted). |
| `RESEARCH_MAX_SECONDS` | `900` (30–3600) | Most working time; the pauses on the user do not count. |
| `RESEARCH_MAX_OUTPUT_TOKENS` | `120000` (1 000–500 000) | Most output tokens of the run's model calls. |

### Remote skill sources (`RemoteSkillsSettings`)

The skill catalogue is the allowlisted remote sources, indexed daily (see [remote-skills](../flows/remote-skills.md)). The **sources themselves are not configurable** — the allowlist is security policy and lives in code (`harness/skill_registry/remote/sources.py`), because an env-editable source URL would be an SSRF lever.

| Env var | Default | What it does |
| --- | --- | --- |
| `REMOTE_SKILLS_ENABLED` | `true` | The kill switch. `false` → no sync loop, no outbound request, an empty catalogue search, and Add answers 503. Skills users already added keep working. |
| `REMOTE_SKILLS_SYNC_INTERVAL_HOURS` | `24` | Sync cadence (jittered ±10 %; bounded 1–168). |
| `REMOTE_SKILLS_SYNC_INITIAL_DELAY_SECONDS` | `120` | First pass after boot, so it never competes with startup. |
| `REMOTE_SKILLS_FETCH_CONCURRENCY` | `8` | Parallel file reads per sync or Add (bounded 1–16). |
| `REMOTE_SKILLS_CONNECT_TIMEOUT_SECONDS` / `_READ_TIMEOUT_SECONDS` | `10` / `30` | Per-request timeouts on every outbound call. |
| `REMOTE_SKILLS_ADD_TIMEOUT_SECONDS` | `60` | Wall-clock ceiling on one Add's download and verification. |

No GitHub token: the design spends at most four REST calls a day (the branch head is read from git's `info/refs`, which costs no quota), far inside the anonymous allowance.

---

## Infrastructure services

These have no `settings.py`; they are configured by image env vars and command flags in the compose files.

### chat_postgres (`pgvector/pgvector:pg16`)

Pinned by digest in both composes.

| Env var | Value | What it does |
| --- | --- | --- |
| `POSTGRES_USER` | `admin` | Superuser created on first init. |
| `POSTGRES_PASSWORD(_FILE)` | Dennis: `/run/secrets/postgres_password`; local `admin` | Password (first-init only — see [secrets.md](secrets.md)). |
| `POSTGRES_DB` | `chat_db` | Initial database (the bridge's). The agents' `agent_runtime` DB on the same instance is created by `setup` (below). |

TLS is added by `entrypoint-postgres-tls.sh` (honors `REQUIRE_TLS`).

### setup (one-shot job)

Runs once per deploy as `admin` and exits: creates the per-service roles `bridge_app` (owner of `chat_db`) and `agents_app` (owner of `agent_runtime`), re-syncs their passwords, creates `agent_runtime` if missing and installs `vector` in `chat_db` ([deployment § Per-service DB roles](deployment.md#per-service-db-roles--setup-r1--r2)). It reads the libpq env and three passwords, each from `<NAME>_FILE` or else `<NAME>`; it exits 1 if one is empty or any two match.

| Env var | Value | What it does |
| --- | --- | --- |
| `PGHOST` / `PGUSER` | `chat_postgres` / `admin` | Where and as whom it connects (libpq). |
| `PGSSLMODE` / `PGSSLROOTCERT` | Dennis: `verify-full` / `/tls/ca.crt` | TLS to Postgres, verified against the internal CA (bind-mounted from `/opt/magenticx/postgres/tls/ca.crt`). Unset locally. |
| `POSTGRES_PASSWORD(_FILE)` | Dennis: `/run/secrets/postgres_password`; local `admin` | The `admin` password. |
| `BRIDGE_DB_PASSWORD(_FILE)` | Dennis: `/run/secrets/bridge_db_password`; local `${BRIDGE_DB_PASSWORD:-magenticx-dev-bridge-db}` | Password set on `bridge_app`. |
| `AGENTS_DB_PASSWORD(_FILE)` | Dennis: `/run/secrets/agents_db_password`; local `${AGENTS_DB_PASSWORD:-magenticx-dev-agents-db}` | Password set on `agents_app`. |

`.env.example` lists `BRIDGE_DB_PASSWORD` and `AGENTS_DB_PASSWORD` empty: optional locally, the compose falls back to the dev defaults above and uses the same values in the bridge's `DATABASE_URL` and the agents' `AGENT_RUNTIME_DATABASE_URL`. Keep them URL-safe (hex), since they are inlined into those URLs.

### redis (`redis:7.4-alpine`)

Configured entirely by **command flags**, no env vars. On Dennis: password from `/run/secrets/redis_password`, `--tls-port 6379` (plain port disabled), `--tls-auth-clients no` (password-over-TLS, not mTLS), `--maxmemory 256mb`, `--maxmemory-policy allkeys-lru`, `--save "" --appendonly no` (ephemeral). Redis holds the run and task streams plus the logout list, sign-in state and rate-limit counters, and at the limit it may evict any of them. So logouts are also recorded in Postgres (`revoked_sessions`) and copied back every 60 s, and each stream has a byte limit. `volatile-ttl` was measured and rejected: it kept every logout but evicted all in-flight sign-ins and rate-limit counters. TLS is hardwired in the command, so there is no `REQUIRE_TLS` toggle here.

### agentic_ui (nginx)

| Env var | Default / value | What it does |
| --- | --- | --- |
| `BFF_BASE_URL` | `https://dialogue_bridge:8002` | Upstream the nginx `/api/` proxy forwards to (substituted into `nginx.conf.template`). |
| `TRUSTED_PROXY_SECRET` | (from secret via shim) | Injected as `X-Internal-Proxy-Secret` on proxied requests. Edge-proxy marker only: the bridge trusts the forwarded client IP and nothing else. The UI never holds `INTERNAL_SERVICE_SECRET`. |
| `REQUIRE_TLS` | `true` | Fail-closed HTTPS (via `entrypoint-nginx-tls.sh`). |

### mcp_gateway (Smokescreen)

No env vars: configured by the baked-in [smokescreen.yaml](../../magenticx/mcp_gateway/egress/smokescreen.yaml); the local compose mounts [smokescreen.local.yaml](../../magenticx/mcp_gateway/egress/smokescreen.local.yaml) instead, which also allows the RFC 1918 ranges for a model server on the laptop or LAN (listen `0.0.0.0:4750`, the `deny_ranges` / `deny_addresses` list, `allow_self_connections: false`, `connect_timeout` 10 s, `dns_timeout` 5 s, `read_header_timeout` 10 s, `idle_timeout` 900 s, `exit_timeout` 8 s, at most 500 concurrent tunnels and 200 concurrent requests). Unknown fields are rejected at start. Changing it is a code change and an image release. The Smokescreen version and commit are build args of its `Dockerfile` (`SMOKESCREEN_VERSION`, `SMOKESCREEN_COMMIT`, bumped together).

### mcp_servers (our own MCP servers)

Nothing to set: neither compose passes it a value. Its image fixes what it runs with ([Dockerfile](../../magenticx/mcp_gateway/servers/Dockerfile)): `HTTPS_PROXY=http://mcp_gateway:4750` with `NODE_USE_ENV_PROXY=1` (its only way out), and for the Outlook server no audit log (it would write each user's address to ours), no rate limit of its own (it counts by address, and every user comes from the same two services), at most 50 items a page and 4,096 characters a tool definition.

### Sibling projects

The sandbox runner, Langfuse and the monitoring stack are separate repositories and are configured there: [sandbox](https://github.com/konstantinosmpouros/sandbox), [langfuse](https://github.com/konstantinosmpouros/langfuse), [monitoring](https://github.com/konstantinosmpouros/monitoring). mAgenticX only points at the first two, through `SANDBOX_RUNNER_URL` and `LANGFUSE_*` on agents (above). Monitoring needs nothing from it except `LOG_FORMAT=json`.

### Local compose and `.env.example` — only the big settings

The local `docker-compose.yaml` passes a service only what differs from its `core/settings.py` default or has no safe default: secrets and keys, the database URLs, the local plain-HTTP peer URLs (the defaults are Dennis' `https://`), the key and signing backends, the Entra and Oracle sign-in values, our own OAuth apps for the connectors, the sandbox runner URL and `LOG_FORMAT`. Everything else (ports, Redis URL, limits, timeouts, `LANGGRAPH_STRICT_MSGPACK`, …) is the settings default. `magenticx/.env.example` lists exactly what the compose reads from `.env`, one section per concern (Secrets, Database, Redis, Keys, Sign-in, Sibling services, Connectors, Logging).

- **No key ids locally.** With `KMS_BACKEND=file` an unset `<NAME>_KMS_KEY_ID`, `PARKED_TOKEN_KMS_KEY_ID` or `USER_SECRETS_KMS_KEY_ID` means the one dev key (`core/vendors/keys/config.py` → `key_id()`, `dev`): that backend ignores ids. Any other backend still refuses an unset id.
- **Entra by default, Oracle by `.env`.** The base compose passes `ENTRA_*`, `OIDC_ORACLE_*` and `IDENTITY_PROVIDERS` (default `entra`); `IDENTITY_PROVIDERS=entra,oracle` in `.env` adds the Oracle button, as on Dennis. Other IdPs come with an override that adds their `OIDC_<ID>_*` (`dev/idp/`, `dev/cloud/`).
- **MCP: only our own OAuth apps.** There are no built-in MCP servers, so the platform holds no MCP key, and the compose sets `MCP_GATEWAY_URL=http://mcp_gateway:4750` itself. The optional `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` / `GITHUB_APP` and `OUTLOOK_CLIENT_ID` / `OUTLOOK_CLIENT_SECRET` become the bridge's `MCP_OAUTH_CLIENTS`; empty leaves those connectors under "Coming later".
- **Dennis** follows the same rule: `docker-compose-denis.yaml` drops values equal to the defaults (`RAG_HOST`, `RAG_PORT`, `LANGGRAPH_STRICT_MSGPACK`, `SESSION_SIGNING_ACTIVE_KID`, `SESSION_SIGNING_PUBLIC_KEYS_DIR`) but keeps `SESSION_SIGNING_BACKEND=oci` explicit, pinned by a test.

---

## Encryption keys in OCI KMS (cross-service, plan 48)

Read by `core/vendors/keys/` in `dialogue_bridge` and `agents` (byte-identical copies, pinned by `tests/dialogue_bridge/core/test_vendor_keys_copies.py`). The package reads these straight from the environment, not from `core/settings.py`, because settings import it to unwrap keys at boot. Keys, principals and rotation: [secrets.md § Encryption keys in OCI KMS](secrets.md#encryption-keys-in-oci-kms-plan-48).

| Env var | Default | Services | What it does |
| --- | --- | --- | --- |
| `KMS_BACKEND` | — | bridge, agents | `oci` (Dennis), `azure` (Azure Key Vault / Managed HSM) or `file` (local dev, `.env.example` sets it). Unset: any `*_WRAPPED` value, and parking a session, fails closed. |
| `KMS_DEV_KEY` / `KMS_DEV_KEY_FILE` | — | bridge, agents | `file` backend only: base64 of 32 random bytes, the local stand-in for the HSM keys. |
| `OCI_KMS_CRYPTO_ENDPOINT`, `OCI_USER_OCID`, `OCI_TENANCY_OCID`, `OCI_API_KEY_FINGERPRINT`, `OCI_REGION`, `OCI_API_PRIVATE_KEY_FILE` | — | bridge, agents | `oci` backend: the service's own OCI principal (the bridge shares them with its session signer). Identifiers, not secrets, except the API key file (a Swarm secret). The endpoint must be `https://`. |
| `OCI_KMS_CONNECT_TIMEOUT_SECONDS` / `OCI_KMS_READ_TIMEOUT_SECONDS` | `5` / `10` | bridge, agents | Per-call timeouts. SDK retries are off; only the boot unwrap retries (5 attempts, about 60 s). |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` / `AZURE_CLIENT_SECRET_FILE` | — | bridge, agents | `azure` backend: the service principal allowed to wrap / unwrap with the key. No secret ⇒ the host's managed identity. The bridge shares them with its `azure` session signer. |
| `AZURE_KEY_VAULT_CONNECT_TIMEOUT_SECONDS` / `AZURE_KEY_VAULT_READ_TIMEOUT_SECONDS` | `5` / `10` | bridge, agents | Per-call Key Vault timeouts; SDK retries are off. |
| `<NAME>_WRAPPED` | — | per key | Base64 KMS ciphertext of the key; wins over `<NAME>_FILE` and `<NAME>`. Unwrapped once at boot; a failed unwrap stops the boot. Used for `SESSION_TOKEN_SECRET` (bridge), `LOG_REDACTION_SECRET` (all three), `ASYNC_TASKS_LAUNCH_SECRET` and `LANGGRAPH_AES_KEY` (agents). Dennis sets only this form for those keys (no `*_FILE`); the file and plain forms are for local dev. |
| `<NAME>_KMS_KEY_ID` | — (`dev` under `file`) | per key | The KMS key that wrapped `<NAME>_WRAPPED`: an OCID on `oci`, the full versioned Key Vault key URL on `azure`. Required when the wrapped value is set, except under `KMS_BACKEND=file`. |
| `PARKED_TOKEN_KMS_KEY_ID` | — | bridge | KMS key for the per-token data keys of parked sessions ([§ Multi-account sign-in](#multi-account-sign-in-dialogue_bridge)). |
| `USER_SECRETS_KMS_KEY_ID` / `USER_SECRETS_KMS_KEY_VERSION` | `""` / `1` | bridge | KMS key and version label for the per-secret data keys of the user-secrets store (plan 46) — [§ User secrets](#user-secrets-usersecretssettings). |
| `ASYNC_TASKS_LAUNCH_SECRET` | — | agents | HMAC key of the async-task launch token. Unset ⇒ a key derived from `INTERNAL_SERVICE_SECRET` (local dev). On Dennis it comes from `ASYNC_TASKS_LAUNCH_SECRET_WRAPPED`. When a launch secret is set, only it signs and verifies; the derived key is never accepted alongside it. |

---

## Deploy-time safety toggles (cross-service)

These flip behavior at boot; all are **fail-closed by default** (secure unless explicitly disabled).

| Env var | Default | Services | Effect when `true` (default) | Set `false` to… |
| --- | --- | --- | --- | --- |
| `REQUIRE_TLS` | `true` | bridge, agents, postgres, nginx | Refuse to start if cert/key (or CA for nginx) is missing/unreadable. | Allow plaintext fallback (emergency only). |
| `REQUIRE_MTLS` | `true` | bridge, agents (uvicorn) | Require + verify a CA-signed **client** cert (`--ssl-cert-reqs 2`). | One-way TLS (server-auth only) — the lever for the zero-downtime mTLS rollout. |
| `RUN_MIGRATIONS_ON_STARTUP` | `true` | bridge | Run `alembic upgrade head` before serving. | Boot without migrating (to run alembic by hand). |
| `AGENT_RUNTIME_SETUP_ON_STARTUP` | `true` | agents | Run checkpointer `setup()` DDL on boot. | Skip DDL (DB already set up / debugging). |
| `LANGGRAPH_STRICT_MSGPACK` | `true` | agents | Block the msgpack RCE deserialization class. | **Don't** — only to debug a serialization issue. |

---

## Sharp Edges and Behavioral Notes

- **Prod must set `APP_ENV=production` explicitly.** The default is `development`, so leaving it unset does *not* mean production — it switches off every production-only check (mandatory `SESSION_TOKEN_SECRET`, refusing the dev file signer, no random dev-secret fallbacks). Dennis ran unset for a long time on the mistaken belief that unset meant "not development"; plan 29 added `APP_ENV=production` to its compose.
- **`INTERNAL_SERVICE_SECRET` is a hard start gate** on both Python services, and the bridge also requires `TRUSTED_PROXY_SECRET` — a `model_validator` raises if either is empty, or (bridge) if the two are equal. This is the single most common "service won't boot" cause after a secret rename.
- **A shell variable overrides `.env`.** docker compose takes a Windows/shell environment variable over `magenticx/.env`; a stale `TRUSTED_PROXY_SECRET` in the shell equal to `INTERNAL_SERVICE_SECRET` makes the bridge refuse to start.
- **`*_FILE` unreadable is fail-loud; `*_FILE` unset is a silent fallback.** A set-but-unreadable secret path raises at startup (so a permission slip is loud), but an *unset* `*_FILE` quietly falls back to the plain env var — which is exactly what local `.env` dev relies on.
- **`LOG_FORMAT` defaults to `console`.** Prod must run `json` (the production compose sets it on both) or Alloy can't extract the `level` label and the Loki dashboards/error alerts break.
- **The redaction secret only affects `client_ip`** now (`user_id`/`session_id` are logged raw to match the DB — see [observability.md](../development/observability.md)). Without the shared secret, `client_ip` correlation degrades to per-process; it never leaks the raw IP.
- **JWT TTLs and CORS are validated.** Out-of-range JWT durations raise; `CORS_ALLOWED_ORIGINS` containing `*` with credentials on raises, and so does a non-`https` or loopback origin outside development/test. These are startup failures, not silent clamps.
- **Cookie names auto-prefix `__Host-`** when `SESSION_COOKIE_SECURE=true` and no `SESSION_COOKIE_DOMAIN` is set. Set a domain only if you genuinely need cross-subdomain cookies — it drops the `__Host-` hardening.
- **Two databases, two settings.** `DATABASE_*` (bridge) and `AGENT_RUNTIME_DATABASE_*` (agents checkpointer) are different DBs on the same Postgres instance, and the latter is a **raw psycopg** conninfo (`postgresql://`), not the bridge's `postgresql+asyncpg://`.
- **A bad `MODEL_PRICES_JSON` is a start failure**, not a silent fallback to the defaults: the bridge refuses to boot rather than price every answer wrong.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| bridge settings | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | every `*Settings` class + `validation_alias` |
| agents settings | [magenticx/agents/core/settings.py](../../magenticx/agents/core/settings.py) | checkpointer, model catalogue, deep agents, filesystem, async tasks, `RateLimitRetrySettings` |
| model price table | [magenticx/dialogue_bridge/utils/pricing.py](../../magenticx/dialogue_bridge/utils/pricing.py) | `DEFAULT_PRICES`, `parse_price_table()`, `call_cost_micros()` |
| vendor backends (keys, signing, identity) | [magenticx/dialogue_bridge/core/vendors/](../../magenticx/dialogue_bridge/core/vendors/) | each capability's `factory.py` (which env var picks the vendor) and `config.py` (the keys env readers) |
| TLS toggles | [magenticx/tls/entrypoint-tls.sh](../../magenticx/tls/entrypoint-tls.sh) | `REQUIRE_TLS`, `REQUIRE_MTLS` |
| nginx env substitution | [magenticx/agentic_ui/nginx.conf.template](../../magenticx/agentic_ui/nginx.conf.template) | `BFF_BASE_URL`, `TRUSTED_PROXY_SECRET` (edge-proxy marker only) |
| core stack compose | [magenticx/docker-compose-denis.yaml](../../magenticx/docker-compose-denis.yaml) | per-service `environment:` overrides |
| MCP egress proxy config | [magenticx/mcp_gateway/egress/smokescreen.yaml](../../magenticx/mcp_gateway/egress/smokescreen.yaml) | deny ranges, timeouts, concurrency caps |
| MCP rate limits | [magenticx/dialogue_bridge/core/security/rate_limit.py](../../magenticx/dialogue_bridge/core/security/rate_limit.py) | `mcp_*_rate_limit` (per user, the two OAuth routes per IP) |
| secret delivery | [docs/architecture/secrets.md](secrets.md) | which var is backed by which secret |

### Multi-account sign-in (dialogue_bridge)

| Variable | Default | Purpose |
| --- | --- | --- |
| `MULTI_ACCOUNT_ENABLED` | `true` | Master switch for several signed-in accounts per browser. Set `false` to remove the surface entirely — every `/v1/auth/accounts*` route then 404s. It does keep more live refresh tokens in one browser (blast radius of a stolen session goes from one account to N), bounded by the cap, at-rest encryption and per-switch rotation. |
| `PARKED_TOKEN_KMS_KEY_ID` | — (needed to park) | Since plan 48 each parked refresh token is sealed under its own KMS data key generated with this key (`DenisBridgeKey` on Dennis; unset locally = the dev key under `KMS_BACKEND=file`). Without it, or without a working `KMS_BACKEND`, parking fails closed. This v2 format is the only one: a stored value in the pre-plan-48 v1 format is dropped unread (that account signs in again). There is no app-held parked key. |
| `MAX_PARKED_ACCOUNTS` | `2` | Hard ceiling on accounts signed in **in total** (the active one plus the parked ones). A security bound, not a UI limit — each parked entry is a live bearer credential. Checked *before* authenticating on the add-account path; asking for one more surfaces the "log out of one to continue" dialog. |
| `MAX_DEVICES_PER_ACCOUNT` | `20` | How many devices one account may be signed in on at once (2 to 200). One more sign-in is never refused: the device unused the longest is signed out. Bounds `user_sessions`. |
| `SESSION_DEVICE_COOKIE_NAME` | `__Host-mx_device` / `mx_device` | Cookie holding the opaque parked-session index id. Follows the same `__Host-` rule as the session cookies. |

See [authentication-and-session § Phase 10](../flows/authentication-and-session.md) for the flow and threat model.

### Images in the event stream

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGUI_IMAGE_PREVIEW_MAX_EDGE` | `512` | **Agents**, like every `AGUI_*` here. Longest edge, in px, of the thumbnail that replaces an image in a tool result |
| `AGUI_IMAGE_PREVIEW_MAX_BYTES` | `49152` | Hard ceiling on the encoded thumbnail; over it the image is reported as omitted rather than shipped |
| `REMOTE_IMAGES_ENABLED` / `REMOTE_IMAGE_MAX_BYTES` / `REMOTE_IMAGE_TIMEOUT_SECONDS` | `true` / `5242880` / `8` | **Bridge.** Images from other sites in an answer, fetched through the egress proxy for the chat (`/v1/remote-images`). `REMOTE_IMAGE_USER_AGENT` (names the platform only; sites like Wikimedia refuse an anonymous client) · `REMOTE_IMAGE_CACHE_MAX_BYTES` (1.5 MB) / `_CACHE_TTL_SECONDS` (1 day) / `_MISS_TTL_SECONDS` (1 h) bound the Redis cache; `REMOTE_IMAGE_RATE_LIMIT_MAX_ATTEMPTS` (120) per `_WINDOW_SECONDS` (60) per user (the display `GET` and the save `POST` share the bucket); `REMOTE_IMAGE_PER_MESSAGE_MAX` (20, ≥ 1) is the most images one answer keeps saved (`origin = "remote_image"`, each inline in the conversation's messages) |
| `AGUI_IMAGE_PREVIEW_MAX_COUNT` | `24` | Thumbnails one tool result's event carries (its `images` field). 1–64 |

The model always receives the full image — these bound only what the event
stream carries. See [agui-protocol](../development/agui-protocol.md#image-results).
