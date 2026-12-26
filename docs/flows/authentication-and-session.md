# Authentication Flow

Two different systems prove two different things. **Identity** is proven by an **OpenID Connect identity provider** — the only way to sign in (Phase 1). Which ones is configuration (`IDENTITY_PROVIDERS`, one login button each): **Microsoft Entra ID** and/or any standard OIDC IdP (Okta, Keycloak, Auth0, Google, …) — Dennis lists `entra,oracle` — and a signed-in person may link another configured IdP to their account (§ [Several IdPs and linked sign-in methods](#several-idps-and-linked-sign-in-methods)); the password, MFA and any conditional-access policy all happen at the IdP, never on our platform. **Session tokens** are signed by an **HSM-protected RSA key** — OCI KMS on Dennis, or Azure Key Vault (`SESSION_SIGNING_BACKEND`) — the private key never leaves the HSM, and the bridge sends only a SHA-256 digest to be signed (Phase 3). The dialogue bridge is a thin **token issuer**: once the IdP has proven who the user is, it mints a short-lived access JWT and a longer-lived refresh JWT and hands them to the browser as HttpOnly cookies.

Until plan 29 the platform also had username/password login through HashiCorp Vault, and Vault signed the session tokens through its Transit engine. Vault sealed itself on every reboot, so after any restart nobody could log in until a human unsealed it. Both jobs are gone and so is Vault — see Phase 9.

Sessions are **stateless**. There is no session row in the database; every request is authorised by verifying the JWT signature against a public key **loaded from a file at boot** — no per-request database or KMS call. This is what lets the bridge scale horizontally behind a gateway: any instance on any VM can validate any token on its own. The only shared state is small and Redis-backed: a **logout denylist** that makes sign-out (and a stolen-token replay) take effect instantly, and a per-user **revoke-all watermark** behind "log out of all devices". Both are empty in the normal case and both fail open on the request hot path.

> **Why the two are independent:** the *app* only ever verifies "a bridge-issued JWT". That is why Entra could be added without touching a verifier, and why the signer could move from Vault Transit to KMS without changing the token format — only where the signature comes from.

---

## Services Involved

```mermaid
flowchart LR
    Browser["Browser"]
    Bridge["dialogue_bridge<br/>(:8002)"]
    Entra["Identity provider (OIDC) — the only sign-in<br/>Entra and Oracle on Dennis"]
    KMS["Cloud HSM — HSM-held RSA key<br/>OCI KMS on Dennis"]
    Redis["Redis<br/>(OIDC flow state · logout denylist)"]
    PG["Postgres<br/>(users, by issuer + subject)"]

    Browser -->|"GET /v1/auth/oidc/login"| Bridge
    Bridge -->|"auth-code + PKCE"| Entra
    Bridge -->|"resolve user by (issuer, subject)"| PG
    Bridge -->|"Sign(SHA-256 digest) — mint RS256 JWT"| KMS
    Bridge -->|"3 HttpOnly cookies (access + refresh + csrf)"| Browser
    Bridge -.->|"verify: public key from file (no KMS, no DB)"| Bridge
    Bridge -->|"flow state · logout: denylist sid"| Redis
```

---

## Full Sequence

```mermaid
sequenceDiagram
    participant B as Browser
    participant Bridge as dialogue_bridge
    participant E as Microsoft Entra
    participant KMS as OCI KMS
    participant Redis as Redis

    B->>Bridge: GET /v1/auth/oidc/login
    Note over Bridge: rate-limit check (per client IP)
    Bridge->>Redis: store {state, nonce, PKCE} + SHA-256(binding) (10 min, single use)
    Bridge-->>B: Set-Cookie: binding (mx_oidc, 10 min) · 302 → Microsoft
    B->>E: sign in (password, MFA — at Microsoft)
    E-->>B: 302 → /v1/auth/oidc/callback?code&state
    B->>Bridge: callback + binding cookie
    Bridge->>Redis: take + delete binding(state) — must match the cookie, else refused
    Bridge->>Redis: take + delete flow(state)
    Bridge->>E: redeem code → id_token (validated by the provider backend)
    Bridge->>Bridge: group gate → resolve user by (issuer, subject) → check is_active
    Bridge->>KMS: Sign(SHA-256 of access) + Sign(SHA-256 of refresh), concurrently
    KMS-->>Bridge: RS256 signatures (private key never leaves the HSM)
    Bridge-->>B: Set-Cookie: access(8h) + refresh(rolling, ≤20d) + csrf, 302 → /

    Note over B,Bridge: Every authenticated request — STATELESS
    B->>Bridge: request + access cookie (+ X-CSRF-Token for mutations)
    Bridge->>Bridge: verify RS256 signature (public key loaded at boot, by kid)
    Bridge->>Bridge: check iss/aud/exp/nbf/typ + sub/sid present
    Bridge->>Redis: EXISTS logout:sid? (fail-open)
    Bridge-->>B: response

    Note over B,Bridge: Token refresh — STATELESS
    B->>Bridge: POST /v1/auth/session/refresh + refresh cookie + X-CSRF-Token
    Bridge->>Bridge: verify refresh JWT (typ=refresh) + denylist check
    Bridge->>KMS: Sign new access + refresh digests (same sid, same login_at)
    Bridge-->>B: new Set-Cookie: access + refresh + csrf

    Note over B,Bridge: Sign out — INSTANT, this device
    B->>Bridge: POST /v1/auth/logout + cookie + X-CSRF-Token
    Bridge->>Redis: SETEX logout:sid (until refresh would expire)
    Bridge-->>B: delete all 3 cookies, 204 No Content
```

---

## Phase 1 — Sign-In through the Identity Provider (the only way in)

The bridge is an OIDC **Relying Party** (authorization-code + PKCE). The IdP proves identity; the bridge mints its own session JWTs from that (Phase 3). There is no other login path: `POST /v1/auth/login` no longer exists, and the bridge **refuses to start** unless every IdP listed in `IDENTITY_PROVIDERS` has its three core values (`entra`: `ENTRA_TENANT_ID` + `ENTRA_CLIENT_ID` + `ENTRA_CLIENT_SECRET`; `oidc`: `OIDC_ISSUER` + `OIDC_CLIENT_ID` + `OIDC_CLIENT_SECRET`; a named id such as `okta`: the same as `OIDC_OKTA_*`) — with one unconfigured the login page would show a button that leads nowhere (or, with one IdP, no way in at all), so a mistyped env var crash-loops the new task and Swarm keeps the old one.

The flow around the IdP — the single-use Redis state, the browser binding, the re-authentication purpose, the landings — is the same for every provider (`core/auth/oidc.py`). Only building the authorization request and redeeming the callback into a verified `AuthIdentity` is the provider's (`core/vendors/identity/`). The diagram shows Entra, the default provider.

The login page shows one button per configured IdP and sends the browser to `GET /v1/auth/oidc/login?provider=<id>` (no `provider` = the first listed; an id `IDENTITY_PROVIDERS` does not list → 404). The id is stored **inside** the single-use flow record in Redis, and the callback redeems the code with the IdP that record names — never one the callback URL could name — so a state issued for one IdP can never be redeemed at another (no IdP mix-up). One callback URL, `/api/v1/auth/oidc/callback`, serves every IdP; register it at each.

```mermaid
sequenceDiagram
    participant B as Browser
    participant DB as dialogue_bridge (RP)
    participant R as Redis
    participant E as Microsoft Entra
    B->>DB: GET /v1/auth/oidc/login
    DB->>R: store {state,nonce,PKCE} (TTL 10m, single-use)
    DB-->>B: 302 → Entra (prompt=select_account)
    B->>E: pick account, sign in (+MFA)
    E-->>B: 302 → /v1/auth/oidc/callback?code&state
    B->>DB: callback
    DB->>R: fetch + delete flow(state)
    DB->>E: exchange code (PKCE + client secret)
    E-->>DB: id_token {iss, oid, email, groups}
    DB->>DB: validate token + GROUP gate → resolve user by (iss, oid) → mint JWTs
    DB-->>B: Set-Cookie + 302 → /  (failure → /login?sso=<reason>)
```

`GET /v1/auth/oidc/login` is rate-limited per resolved client IP via `fastapi-redis-sdk` (`AUTH_RATE_LIMIT_MAX_ATTEMPTS` / `AUTH_RATE_LIMIT_WINDOW_SECONDS`, Redis-counted); a `429` carries `Retry-After` + `X-RateLimit-*` headers. It bounds redirect-flow abuse — password brute force is no longer ours to throttle, because Entra owns the credential.

`GET /v1/auth/config` answers `{"oidcEnabled": true, "identityProvider": "<first id>", "providers": [{"id", "label", "kind": "entra" | "oidc"}, …]}`. The login page renders one button per entry of `providers`, in order; `oidcEnabled` and `identityProvider` stay for a browser still running an older SPA — a tab left open across the deploy — which keeps rendering its single sign-in button.

**A first sign-in lands on the welcome.** Just before the upsert (Phase 2) the callback asks `account_exists` (`engine/account/auth.py`, indexed lookups through `identity_owner_id`) whether this identity already opens an account — its own row or a linked sign-in method. When it has none — this sign-in creates the account — the browser lands on `LOGIN_WELCOME_REDIRECT` (`/login?welcome=1`, plan 49) instead of `/`; the sign-in page restores the session and plays the first-visit welcome. Re-authentication, step-up and "add another account" keep their own landings, and every later sign-in lands on `/`. Like every landing it is fixed config, never taken from the request. A page somebody opened while signed out (a link, a notification on the phone) comes back all the same: the UI keeps its own path in `sessionStorage` before it shows the sign-in page and goes there once from `/` (`shared/lib/returnTo.ts`); after a sign-out in that tab nothing is kept. A tab closed mid-welcome is not shown it again: the row now exists.

**Refusals** redirect to `/login?sso=<reason>` with no cookies set: `failed` (unknown/replayed state, a callback from a browser that did not start the sign-in, token exchange error), `denied` (group gate), `conflict` (Phase 2), `disabled` (`is_active=false`), `open_session` (another account was chosen, but the IdP would not end the session open there — § [Which account?](#which-account-an-idp-with-a-session-already-open-oracle)).

**A refused "add another account" keeps its context: `/login?sso=<reason>&add=1`.** The callback reads the add-account intent (`consume_park_intent`) *before* validating the sign-in, so a refusal can carry it. Without `add=1` the login page is not in add mode, finds the first account's session still valid, restores it and reloads into the app — which wiped the error toast within a few hundred milliseconds, so a refused second account looked like "add account" silently did nothing. The login page strips only `sso` from the URL after showing the message (never `add`), and add mode shows a **Cancel — back to my workspace** link, because the user is still signed in there and must never be stranded on the login screen.

### Identity providers

| | `entra` (the default) | `oidc` (any standard OpenID Connect IdP; `oracle` on Dennis) |
| --- | --- | --- |
| Code | `core/vendors/identity/entra.py` — `EntraProvider`, Microsoft's MSAL | `core/vendors/identity/oidc.py` — `OidcProvider`, httpx + PyJWT |
| Endpoints | the tenant's authority (`ENTRA_AUTHORITY_HOST/<tenant>`) | discovered from `<OIDC_ISSUER>/.well-known/openid-configuration`; the document must name the configured issuer exactly, and every endpoint must be `https` |
| id_token checks | by MSAL: signature vs Entra JWKS, `iss`/`aud`/`nonce`/`exp` | by the bridge: signature vs the IdP's JWKS with an **asymmetric algorithm only** (`none` and the HS* family are refused, so a token can never be signed with our own client secret); `iss`, `aud` (+ `azp` with several audiences), `exp`/`iat` with 60 s leeway, `nonce`. An unknown `kid` refetches the JWKS once, at most every 60 s |
| Mix-up defence | — | a callback `iss` parameter (RFC 9207), when sent, must be our issuer |
| Subject | `oid`, issuer = the tenant's issuer | `sub`, issuer = `iss` |
| Email | from the token | kept only if `email_verified` is not `false` |
| Groups | `groups` claim vs `ENTRA_ALLOWED_GROUP_IDS`; overage denied | `OIDC_GROUPS_CLAIM` (default `groups`: a list, a space/comma string, or an object counted by its keys — Zitadel's roles) vs `OIDC_ALLOWED_GROUPS` |
| Re-authentication, link | `prompt=login` | `prompt=login&max_age=600`, and the id_token's `auth_time` must be within 600 s (not `max_age=0`: Authelia loops on it) |
| Provider id(s) | `entra`; button label "Microsoft" | `oidc` (plain `OIDC_*`, label `OIDC_LABEL` or "Single sign-on"), or any named id reading only `OIDC_<ID>_*` (label `OIDC_<ID>_LABEL`) — several can sit side by side |

Both use PKCE (S256) with a fresh `state` and `nonce` per sign-in. Settings refuse an issuer that is not `https://` — also locally — and scopes without `openid`. Adding another OIDC IdP is configuration only (a new id in `IDENTITY_PROVIDERS` plus its `OIDC_<ID>_*`); a new *kind* of IdP is one module in `core/vendors/identity/` plus a factory entry.

### Supported IdPs

mAgenticX supports the IdPs below: each was run end to end on the local stack (`dev/idp/`, 2026-12-21) — a link from another account, sign-in through the linked method, unlink, a new account, re-authentication, logout, and an outsider refused by the group gate — and each has its own mark on the sign-in button (`shared/ui/idp-logo.tsx`). Every provider's button wears the face of Microsoft's, with its mark in place of the squares; the buttons always follow the order of `IDENTITY_PROVIDERS`, whichever one was used last; with three or more providers the page shows the first listed and folds the rest behind "More sign-in options". Back from the IdP (a back-forward-cache restore) re-arms the buttons and the Connect buttons. The mark is chosen by `brand` in `/v1/auth/config`: `microsoft` for Entra; for an OIDC IdP `OIDC_<ID>_BRAND`, else the provider id when it names one of them (`keycloak`, …). Another standard OIDC IdP may still work, behind a neutral key button, but it is not supported until it passes the same run.

| IdP | Brand | What it needs |
| --- | --- | --- |
| Microsoft Entra ID | `microsoft` | its own provider (`entra`); verified on Dennis |
| Keycloak 26 | `keycloak` | a group-membership mapper into the id_token |
| Authentik 2025.10 | `authentik` | an RS256 signing key on the provider (without one it signs with the client secret, HS256, which is refused); issuer ends with `/`; its email mapping says `email_verified=false`, so the address is dropped unless a mapping vouches for it |
| Zitadel 3.4 | `zitadel` | `OIDC_<ID>_GROUPS_CLAIM=urn:zitadel:iam:org:project:roles` (project roles, an object); the app's "user info" and "roles" in the id_token turned on |
| Authelia 4.39 | `authelia` | a claims policy that puts `email`, `email_verified`, `groups` in the id_token; scope `groups`; on a forced login it asks for the password again and shows a consent page |

Set up but not yet run end to end (needs the owner's accounts; [`dev/cloud/`](../../dev/cloud/README.md)): **Google** (`google`: no groups, so `OIDC_GOOGLE_ALLOWED_EMAILS`; rejects `prompt=login`, so `OIDC_GOOGLE_REAUTH_PROMPT=omit`), **AWS Cognito** (`aws`: `OIDC_<ID>_GROUPS_CLAIM=cognito:groups`). **OCI Identity Domains** (`oracle`) is verified ✅ (2026-12-21, a Free domain): sign-in for two users and linking to a Microsoft account. It uses the global issuer `https://identity.oraclecloud.com/` with discovery on the domain host (`OIDC_<ID>_DISCOVERY_URL`), and its id_token carries no email or groups: the bridge reads them from the UserInfo endpoint, with the access token and only when UserInfo's `sub` is the id_token's (`core/vendors/identity/oidc.py`). **Azure Key Vault** as the signing and key backend (`SESSION_SIGNING_BACKEND=azure`, `KMS_BACKEND=azure`) is verified ✅ (2026-12-21): a local bridge on a Standard vault signed every session and refresh token in the vault and unwrapped its `SESSION_TOKEN_SECRET` at boot; parked tokens and saved provider keys got their data keys from the vault and opened again, and a parked token opened as another user was refused.

### Which account? An IdP with a session already open (Oracle)

The Oracle Cloud console shares our app's identity domain, so a browser often has an Oracle session that was opened for something else. Left alone Oracle signs that person in without a word; with `prompt=login` it asks for a password but refuses anyone else's ("don't match the existing user session"); and it has no account picker (`prompt=select_account` answers `invalid_request`). So the bridge asks the question itself. **`OIDC_<ID>_POST_LOGOUT_REDIRECT_URI` turns it on** for that IdP (`offers_account_choice`); without it nothing below happens. Entra never needs it: Microsoft asks by itself.

```mermaid
sequenceDiagram
    participant B as Browser
    participant DB as dialogue_bridge
    participant O as Oracle
    B->>DB: GET /v1/auth/oidc/login?provider=oracle
    DB-->>B: 302 → authorize, prompt=none (step check)
    B->>O: who is signed in?
    alt nobody (login_required)
        O-->>DB: via the callback
        DB-->>B: 302 → authorize, prompt=login (step form)
    else an open session
        O-->>DB: via the callback: code → id_token
        DB->>DB: keep name, email, subject (10 min) — no token, no sign-in
        DB-->>B: 302 → /login?choice=<id>
        Note over B: "Which Oracle account?"
        alt this account
            B->>DB: GET /oidc/choice/continue?account=current
            DB-->>B: 302 → authorize, prompt=none (step enter)
            O-->>DB: same subject → signed in · Oracle's session stays
        else another account
            B->>DB: GET /oidc/choice/continue?account=other
            DB-->>B: 302 → authorize, prompt=none (step sign_out)
            O-->>DB: a fresh id_token, used at once
            DB-->>B: 302 → Oracle's userlogout (id_token_hint)
            O-->>B: 302 → /v1/auth/oidc/signed-out
            DB-->>B: 302 → authorize, prompt=login (empty form)
        end
    end
```

- **Nobody enters on an open session without choosing it.** Each step is its own flow with its own `state`, and the step is stored in the flow record. A silent step never completes a sign-in, except `enter`, and that one only when the IdP names exactly the subject that was chosen; if another account is open by then, the question is asked again.
- **The choice** (`auth:oidc:choice:<id>`, `core/auth/account_choice.py`) lives ten minutes, is answered once, and only in the browser that started the sign-in (the `mx_oidc` binding, compared constant-time). It holds no token. That is also why "another account" makes one more silent round trip: the id_token the sign-out needs is fetched when it is used.
- **The return from the sign-out** is found by the browser's binding, not by a parameter: the address is registered at the IdP word for word. Opened without a waiting sign-in it only shows the login page.
- **What the sign-in was for survives**: add an account, a link, the mobile app. The app needs nothing for it: its sign-in runs in the phone's browser, which shows the same question, and `AppLogin` (app and challenge) stays in Redis through every step, the sign-out included. Success, a refusal and closing the question (`error=cancelled`) all open the app on its configured address. A **link** always goes on to the form, also for the open account, since it needs fresh credentials. A **re-authentication** skips the question: it is for the same person.
- **The IdP will not say who is signed in** (for example someone who is not assigned to the app): the question is asked without a name; "current" goes to the IdP's form, and "another account" ends on `/login?sso=open_session`, because Oracle signs nobody out and back without an id_token.
- **Signing out there ends the whole session of that browser**, the Oracle Cloud console included. The panel says so before it happens.

### Group gate

Each IdP's own allowed-groups list (`ENTRA_ALLOWED_GROUP_IDS`, comma-separated group Object IDs, or `OIDC_ALLOWED_GROUPS` / `OIDC_<ID>_ALLOWED_GROUPS`) restricts who may sign in through it — a link too. The callback requires the id_token `groups` claim to intersect the allowed set, **fail closed**; a groups "overage" (too many groups for Entra to inline) is denied. With no password fallback any more, an overage is a lockout for that user — use a small dedicated security group, or App Roles. Empty = no restriction for Entra.

A generic OIDC IdP **must** have a rule: `OIDC_<ID>_ALLOWED_GROUPS`, `OIDC_<ID>_ALLOWED_EMAILS`, or both, or the bridge refuses to boot (an IdP like Google would otherwise let in every account it knows). The one alternative is an explicit `OIDC_<ID>_ACCESS_BY_IDP=true`: the IdP itself decides, issuing tokens only to the users assigned to the app — for an IdP whose directory is ours alone. Dennis signs in with Entra (by group) and Oracle (`IDENTITY_PROVIDERS=entra,oracle`; the OCI app `mAgenticX` has "Enforce grants as authorization" on, so only its assigned users get a token). Oracle also has `OIDC_ORACLE_ALWAYS_ASK_LOGIN=true`: the Oracle Cloud console uses the same identity domain, so without it an open console session would sign that person in without asking. With a session of one user open it still refuses the password of another, so the bridge asks first which account to use (§ [Which account?](#which-account-an-idp-with-a-session-already-open-oracle)). `ALLOWED_EMAILS` lists emails or `@domain`s and matches only an email the IdP marks verified (`email_verified` true, or Cognito's `"true"`); matching either rule lets the person in. Two IdPs naming the same issuer are refused at boot, since an account is found by `(issuer, subject)`.

### Security notes

Real authorization-code + **PKCE**; `state`/`nonce`/PKCE held single-use in Redis (10-min TTL) as replay defense; **login CSRF** (an attacker's own half-finished sign-in link opened by a victim, signing the victim in to the attacker's account) is stopped by binding each sign-in to the browser that started it — a random value in the `mx_oidc` cookie, its SHA-256 stored against the state, compared constant-time and consumed by `consume_login_binding` *before* the code is redeemed; no cookie, a wrong one, a reused state or a Redis error refuses the sign-in (`failed`). A second tab signing in reuses the browser's binding, so both callbacks match; full id_token validation (signature vs Entra JWKS, `iss`/`aud`/`nonce`/`exp`) by MSAL. **Entra's own tokens are never stored** — the id_token authenticates once and is discarded; only the bridge's session JWT persists. The Entra client secret is a file-backed `SecretStr` (`magenticx_entra_client_secret_2027`) and **expires** — its date belongs in `docs/architecture/secrets.md`, because an expired secret is now a full login outage. MSAL is synchronous, so all of its network calls run via `asyncio.to_thread`. The bridge needs outbound HTTPS to the identity provider (on Dennis, the Microsoft identity platform).

**Local development** signs in with the same Entra app as Dennis: its redirect URI list includes `http://localhost:8050/api/v1/auth/oidc/callback` (Entra allows `http://localhost` without TLS), and the `ENTRA_*` values live in `magenticx/.env`. The base compose passes the `ENTRA_*` and `OIDC_ORACLE_*` values and `IDENTITY_PROVIDERS` (default `entra`; `entra,oracle` in `.env` shows both, as on Dennis); another IdP comes with an override compose that adds its `OIDC_<ID>_*` (`dev/idp/`, `dev/cloud/`); the issuer must still be `https`. `dev/idp/` runs the supported self-hosted IdPs locally next to Entra, one compose profile each ([its README](../../dev/idp/README.md)). There is deliberately no dev bypass — a flag whose only purpose is to skip authentication eventually gets set in production.

---

## Phase 2 — Resolving the User by Issuer and Subject

`upsert_user_from_identity` resolves the `users` row by **`(issuer, subject)`** and nothing else — first the account's own (primary) identity (`oidc_issuer`, `oidc_subject`), then a linked sign-in method (`user_identities`). A subject (Entra's `oid`, any other IdP's `sub`) is only unique within its issuer:

```mermaid
flowchart TD
    L["sign-in<br/>issuer, subject, email, username"] --> Q1{"row where<br/>(oidc_issuer, oidc_subject) == (issuer, subject)?<br/>Entra only: or oidc_issuer IS NULL"}
    Q1 -->|yes| U["use that row<br/>fill a NULL issuer · refresh display name, last_login_at"]
    Q1 -->|no| QL{"user_identities row<br/>(issuer, subject)?"}
    QL -->|yes| UL["the account it is linked to<br/>update last_used_at"]
    QL -->|no| Q2{"username or email<br/>already taken?"}
    Q2 -->|no| NEW["create a new row (JIT)"]
    Q2 -->|yes| X["IdentityConflictError<br/>/login?sso=conflict — never a merge"]
```

**Legacy rows are adopted by Entra only.** Rows created before migration `0085` have no issuer; every one of them came from Entra. `identity_clause` (`core/database/models.py`) lets an **Entra** identity match such a row by `oid`, and the upsert writes its issuer in; the exact `(issuer, subject)` row wins over a legacy one. **No other IdP can claim a row whose issuer is `NULL`**, so adding or reordering `IDENTITY_PROVIDERS` never hands an existing account to a subject from another issuer, and a linked identity never fills in a legacy row's issuer. The same rule (plus the linked methods, `identity_owner_id`) decides whether a re-authentication signed in as the right user.

**Email is never a lookup key.** Every IdP's guidance is to identify a user by its subject within the issuer (Microsoft: `oid`, scoped by tenant), because `email` and `preferred_username` are mutable and not guaranteed unique — merging accounts on them is the class of flaw publicly disclosed as "nOAuth" in 2023. So a first-time sign-in whose email already belongs to another row is **refused**, not attached to it (`?sso=conflict`); the person resolves it by signing in to that account and **linking** the new IdP explicitly (below), or an administrator sets that row's `oidc_issuer` / `oidc_subject` deliberately. A username collision is refused the same way (the check runs before the insert, with the unique constraint as a backstop, so it is a clean redirect and never a 500).

A missing email on an existing row is backfilled from the IdP only if no other row holds it. The bridge then enforces `user.is_active` — a locally disabled user is refused (`?sso=disabled`) even though the IdP authenticated them — and updates `last_login_at`.

`vault_user_id` still exists on `users` but nothing reads it: it is the record of which row belonged to which pre-plan-29 Vault account (Phase 9).

**The name the app shows is the user's to change.** Every sign-in rewrites `display_name` from the token's `name` claim, so a name chosen in **Edit profile** is kept in its own column, `preferred_name` (migration `0036`), which a sign-in never touches. The profile's `displayName` is `preferred_name` when set, else `display_name` (`UserTable.shown_name`); it also feeds the account switcher. `PATCH /v1/account/{user_id}/profile` with `{displayName}` saves it — auth, CSRF, then `profile_update_rate_limit` (20 per hour per user); `null` or blank goes back to Microsoft's name. The name is normalized (whitespace runs collapse), capped at 64 characters, and refused outright if it holds control, zero-width or direction-changing characters, which could make it render as something else next to other names. The value is never logged.

**The photo is the user's upload** — Microsoft's token carries none. `PUT /v1/account/{user_id}/avatar` (multipart `photo`; auth → CSRF → the same rate limit) reads the body in 64 KB chunks and refuses it past `AVATAR_MAX_UPLOAD_BYTES` (5 MB) before decoding; Pillow then accepts only PNG, JPEG or WebP **by content**, refuses a header claiming more than `AVATAR_MAX_PIXELS` (a decompression bomb), applies the EXIF orientation, crops a square and re-encodes a 256 px WebP into `user_avatars` (off the event loop). Nothing the user did not see survives: no EXIF, ICC or XMP, no polyglot payload. `DELETE` removes it. `GET` serves it only to its owner and to the accounts parked on the same browser (the switcher shows them) — anyone else gets 404, so the endpoint never reveals whether a photo exists — with `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cache-Control: private, immutable`. The profile carries `avatarUpdatedAt`; the UI builds `avatarUrl` from it at the edge (`avatarPathFor`, versioned `?v=`), so every avatar on screen picks up a new photo at once. Username, email, department and role stay read-only: they come from Microsoft.

### Several IdPs and linked sign-in methods

With more than one IdP in `IDENTITY_PROVIDERS`, a signed-in person can **link** another one to their account (Settings → **Security** → *Sign-in methods*), after which either IdP opens the same account. The account's own identity (the one that created it, on `users`) is its **primary** method and cannot be removed; each linked one is a row in `user_identities` ([database-schema](../architecture/database-schema.md#user_identities)).

**Why explicit linking only, never a merge by email.** Whoever controls one IdP — a partner's Keycloak, a self-service Okta tenant — can create an account there with *anyone's* email. Merging on email would let them sign in through that IdP and walk into the matching account here (the "nOAuth" class of flaw). So two identities meet only when the person proves both in one browser: signed in with the first, they sign in fresh (`prompt=login`) at the second. Without a link, a new IdP identity whose email is taken is still refused (`?sso=conflict`).

```mermaid
sequenceDiagram
    participant UI as Settings → Security
    participant B as dialogue_bridge
    participant R as Redis
    participant P as IdP being linked
    UI->>B: POST /v1/auth/identities/link {provider} (session + CSRF)
    B->>B: check_can_link (configured, not already linked, under the limit)
    B->>R: flow {provider, PKCE, link_user_id} + binding hash (10 min, single use)
    B-->>UI: {url} + binding cookie
    UI->>P: navigate → sign in (fresh credentials)
    P-->>B: /v1/auth/oidc/callback?code&state
    B->>R: take binding + flow (the IdP and link_user_id come from the record)
    B->>P: redeem code → id_token (+ that IdP's group gate)
    B->>B: session still the account that started it? → complete_link
    B-->>UI: 302 /?link=done (or /?link=failed&reason=…) — session untouched
```

The link intent (`link_user_id`) rides **inside** the flow record, like the provider id, so it fails closed with it: a callback whose record is gone is refused, never completed as an ordinary sign-in. A link never mints, replaces or parks a session.

| Callback outcome | Lands on | When |
| --- | --- | --- |
| linked | `/?link=done` | the identity opened no account; a `user_identities` row is added and the provider joins `users.auth_providers` |
| `already` | `/?link=failed&reason=already` | the identity already opens **this** account (or its provider is already linked) |
| `in_use` | `/?link=failed&reason=in_use` | the identity opens **another** account — refused, never merged or moved |
| `mismatch` | `/?link=failed&reason=mismatch` | the browser no longer holds a session of the account that started the link (signed out, switched account) |
| `denied` | `/?link=failed&reason=denied` | that IdP's group gate refused the identity |
| `failed` | `/?link=failed&reason=failed` | the IdP returned an error or the code could not be redeemed |

A binding mismatch (the callback reached a browser that did not start the flow) is checked before the record is read, so it lands like any refused sign-in on `/login?sso=failed`. The SPA reads `?link=` once, opens Settings → Security and shows a toast. There the Sign-in methods card lists every configured provider as a row: the primary one, the connected ones (when, last used, **Disconnect** behind a confirmation) and the rest as *Not connected* with **Connect**, which starts this link. The `(issuer, subject)` and `(user_id, provider)` unique indexes close the race of two links at once.

**Limits:** one linked method per provider, at most 7 (`MAX_LINKED_METHODS`); only configured providers can be linked. A method whose provider is later removed from `IDENTITY_PROVIDERS` still lists (with its id as the label) but can no longer sign in. **A re-authentication** (`?reauth=true`) without `provider` goes to the IdP of the account's primary identity, and any of the account's methods satisfies it.

| Route | Auth | Does |
| --- | --- | --- |
| `GET /v1/auth/config` | public | `providers: [{id, label, kind}]` in button order |
| `GET /v1/auth/oidc/login?provider=<id>` | public (rate-limited) | start a sign-in at that IdP; 404 for an unlisted id |
| `GET /v1/auth/oidc/choice?id=` | the browser that started the sign-in | the open account to choose or not: `{label, brand, name, email, startedHere}`; 404 when answered, expired or someone else's |
| `GET /v1/auth/oidc/choice/continue?id=&account=current\|other\|cancel` | the same browser, once | go on with the answer (302) |
| `GET /v1/auth/oidc/signed-out` | the same browser, once | back from the IdP's sign-out → its form (302) |
| `GET /v1/auth/identities` | session | `methods` (primary first, `id` null, not removable; then linked ones with `email`, `createdAt`, `lastUsedAt`), `linkable` (configured IdPs not yet used), `maxLinked` |
| `POST /v1/auth/identities/link` | session + CSRF + auth rate limit | `{provider}` → `{url}`; sets the binding cookie. 404 unknown provider; 409 already linked, the account's own provider, or the limit |
| `DELETE /v1/auth/identities/{id}` | session + CSRF + auth rate limit | remove one of the account's own linked methods → 204; 404 otherwise (the primary has no id) |

---

## Phase 3 — Token Minting (KMS-signed JWTs)

Instead of creating a database session, the bridge mints two JWTs via `mint_tokens()`. Both are **RS256**, signed through the keyring in `core/auth/signing.py`, which holds the signer that `SESSION_SIGNING_BACKEND` picks (`core/vendors/signing/`).

### Who signs: a cloud HSM in production, a file key in local dev

| Backend | Where the private key is | Used by |
| --- | --- | --- |
| `oci` (default) | an **HSM** in OCI KMS — never exported, never in bridge memory (`OciSigner`) | Dennis |
| `azure` | an RSA key in **Azure Key Vault / Managed HSM** — never exported (`AzureKeyVaultSigner`) | an Azure deployment |
| `file` | a PEM file mounted into the container (`FileSigner`) | local development only |

The old value `kms` is refused; it is `oci` now.

**OCI KMS.** The bridge builds the JWT signing input — `base64url(header) + "." + base64url(payload)` — hashes it with SHA-256 **locally**, and sends only the 32-byte digest:

```text
KmsCryptoClient.sign(SignDataDetails(
    message            = base64(sha256(signing_input)),
    message_type       = "DIGEST",                   # claims never leave our infrastructure
    signing_algorithm  = "SHA_256_RSA_PKCS1_V1_5",    # == RS256; a PSS variant would be PS256 and fail verify()
    key_id             = OCI_KMS_KEY_ID,
    key_version_id     = <the version mapped to the active kid>))
```

The SDK is synchronous, so the call runs in a worker thread with explicit connect/read timeouts (`OCI_KMS_CONNECT_TIMEOUT_SECONDS` / `OCI_KMS_READ_TIMEOUT_SECONDS`) and **no retries** — a login fails fast rather than stalling through a backoff. Access and refresh are signed concurrently.

The bridge authenticates to KMS with the API key of a dedicated OCI principal whose **only** signing permission is `use keys` on the one signing key, **and only from Dennis** (an IAM network-source condition). KMS is a public endpoint, so that condition is what makes a leaked API key useless elsewhere — it is load-bearing, not optional (see plan 29 §5.4). Since plan 48 the same principal may also Encrypt/Decrypt with `DenisBridgeKey` and Decrypt with `DenisLogRedactionKey`, under the same condition ([secrets.md § Principals and policies](../architecture/secrets.md#principals-and-policies)).

**Azure Key Vault.** The same digest goes to `CryptographyClient.sign(RS256, digest)` — RSASSA-PKCS1-v1_5 over SHA-256, the signature PyJWT verifies — in a worker thread, with `AZURE_KEY_VAULT_CONNECT_TIMEOUT_SECONDS` / `AZURE_KEY_VAULT_READ_TIMEOUT_SECONDS` and no SDK retries. `SESSION_SIGNING_KEYS` maps each kid to the full versioned key URL (`100:https://<vault>.vault.azure.net/keys/<name>/<version>`). The bridge authenticates as a service principal (`AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET_FILE`) allowed only `sign` on that key, or as the host's managed identity when no secret is set.

**File (local dev).** A laptop cannot reach the HSM and must never hold a production credential, so local dev signs with a key from `SESSION_SIGNING_PRIVATE_KEY_FILE`. It is refused three ways outside development: the default backend is `oci`; settings refuse `file` unless `APP_ENV` is `development`/`test` (Dennis sets `APP_ENV=production`); and `test_dennis_signs_in_an_hsm_and_never_with_the_file_backend` fails CI if the Dennis compose ever selects it.

### Every signature is checked before it is issued

Whatever the backend returns, the keyring verifies it against the **pinned public key** for the active `kid` before the token leaves the process. A wrong KMS key version, a swapped `.pem`, or any other mismatch becomes a clean signing error at login — never a token that every later request would reject.

**Signing fails closed.** A KMS error of any kind — refused, unreachable, timed out, malformed response — raises `SigningError` → `TokenError`, and no token is issued. There is no fallback signer.

### Keys, `kid`s, and rotation

The JWT header `kid` is a small integer. `SESSION_SIGNING_KEYS` maps each signing `kid` to an HSM key version (`100:ocid1.keyversion…` on OCI, `100:https://<vault>.vault.azure.net/keys/<name>/<version>` on Azure); `SESSION_SIGNING_ACTIVE_KID` names the one new tokens use. KMS kids start at **100**, so they are distinguishable at a glance from the retired Vault Transit key's `1`.

Every `kid` the bridge accepts — each listed KMS version, plus any **verify-only** kid in `SESSION_SIGNING_LEGACY_KIDS` — needs its public key at `<SESSION_SIGNING_PUBLIC_KEYS_DIR>/<kid>.pem`. They are plain files (a public key is not a secret), bind-mounted on Dennis from `/opt/magenticx/dialogue_bridge/signing_keys/`, and parsed at boot: a missing, malformed or sub-2048-bit key **refuses to start** the container, so Swarm keeps the healthy old task.

**Rotation:** create a new KMS key version, export its public key as `101.pem`, add `101:<version ocid>` to `SESSION_SIGNING_KEYS`, set `SESSION_SIGNING_ACTIVE_KID=101`, deploy. Tokens with `kid 100` keep verifying; after **20 days** (`JWT_REFRESH_ABSOLUTE_TTL_SECONDS`) none can still be valid, and `100` is removed.

**The move off Vault Transit was a rotation.** The Transit public key was exported once, while Vault was still unsealed, and loaded as verify-only `kid 1` (`SESSION_SIGNING_LEGACY_KIDS=1`). Sessions minted by Vault before the cutover kept verifying — and refreshing, into KMS-signed `kid 100` tokens — so **nobody was logged out**. `SESSION_SIGNING_LEGACY_KIDS` was removed on 2026-10-10, so `kid 1` is no longer accepted: every refresh re-signs with the active kid, so a `kid 1` token had to go unrefreshed since the cutover, and the 12-day idle limit had expired the last one by 2026-10-09.

### Token model

| Token | TTL (default) | Claims |
| --- | --- | --- |
| **access** | 8 h (`JWT_ACCESS_TTL_SECONDS`) | `sub` (user id), `sid` (login/session id), `typ="access"`, `act` (is_active), `lat` (login time), `iss`, `aud`, `iat`, `nbf`, `exp`, `jti`; `pdl` while the account awaits deletion |
| **refresh** | **rolling** — `exp = min(now + IDLE, lat + ABSOLUTE)`; defaults **12 d idle** (`JWT_REFRESH_IDLE_TTL_SECONDS`) / **20 d absolute** (`JWT_REFRESH_ABSOLUTE_TTL_SECONDS`) | `sub`, `sid`, `typ="refresh"`, `lat` (login time), `iss`, `aud`, `iat`, `nbf`, `exp`, `jti`; `pdl` while the account awaits deletion |

`sid` is a per-login id shared by both tokens (and stable across refresh) — the key the logout denylist and refresh-reuse detection use. The refresh window is **rolling**: each refresh slides `exp` forward by the idle window, but never past `lat + ABSOLUTE`. Net effect — an active user stays signed in up to the absolute cap; being idle longer than the idle window logs them out; the absolute cap forces a periodic full re-auth regardless of activity. The per-refresh `jti` is what makes rotation + reuse detection possible (Phase 6).

**Product target — "stay signed in for 20 days":** with the current defaults a logged-in user is kept signed in silently for up to **20 days** (absolute cap), after which they must re-authenticate. Going **12 days** without the client managing a single refresh (browser closed / device off the whole time) expires the refresh token early. The frontend refreshes both proactively (before the access token expires) and reactively (on any `401`), so an active session slides toward the 20-day cap without ever showing the login screen. Because the access token trails the refresh cap by at most one access TTL, the effective hard logout lands at 20 days + ≤ 8 h in the edge case of a session held open right at the boundary.

```mermaid
flowchart LR
    A["🔑 Login<br/>t = 0"] --> B["🔄 Silent refresh<br/>(rotates cookies,<br/>slides the idle window)"]
    B -->|"still active"| B
    B -->|"reached t = 20 days<br/>ABSOLUTE cap"| C["🚪 Forced re-login"]
    B -->|"no refresh for 12 days<br/>IDLE cap (browser closed /<br/>device off the whole time)"| C
```

Two tokens, two jobs — the short access token is presented on every request; the long refresh token silently buys a new pair, its expiry re-derived on each refresh:

```mermaid
flowchart TD
    L["Login / every refresh"] --> AC["Access token — 8 h<br/>sent on every request"]
    L --> RF["Refresh token<br/>exp = min(now + 12d, login + 20d)"]
    RF --> N1["sliding 12-day idle window"]
    RF --> N2["hard 20-day cap from original login"]
```

### Cookies

`issue_session_cookies()` sets three cookies (unchanged transport from the previous design):

| Cookie | HttpOnly | Expiry | Purpose |
| --- | --- | --- | --- |
| `mx_session` (or `__Host-mx_session`) | Yes | access TTL (8 h) | access JWT |
| `mx_refresh` (or `__Host-mx_refresh`) | Yes | rolling refresh TTL (≤ absolute cap, 20 d) | refresh JWT |
| `mx_csrf` (or `__Host-mx_csrf`) | **No** | rolling refresh TTL | CSRF double-submit value |
| `mx_device` (or `__Host-mx_device`) | Yes | absolute refresh TTL (20 d) | opaque id indexing this browser's *parked* sessions — only issued when multi-account is enabled (Phase 10) |
| `mx_oidc` (or `__Host-mx_oidc`) | Yes | 10 min (one sign-in round-trip) | **login-CSRF binding**: set by `/oidc/login` (`issue_oidc_binding_cookie`), cleared by the callback; always `SameSite=Lax` so it survives Microsoft's redirect |

`__Host-` prefixing applies when `SESSION_COOKIE_SECURE=true` and no `SESSION_COOKIE_DOMAIN` is set. In development `mx_oidc` never gets it: the local stack is plain http, and Chrome on Android drops a `__Host-` cookie there, so every sign-in would end as `login_binding_mismatch`. The access JWT lives in an HttpOnly cookie — JavaScript cannot read it (XSS-safe), and it is still verified with **zero** server state.

---

## Phase 4 — Per-Request Verification (stateless)

Every protected endpoint depends on `require_session`. There is **no database lookup and no KMS call** on this path.

```mermaid
flowchart TD
    A["require_session"] --> B["_get_access_token_from_request()"]
    B --> C{"Bearer header? else cookie"}
    C --> D["jwt_tokens.verify(token, 'access')"]
    D --> E["parse kid → public key already in memory (loaded at boot; unknown kid → 401)"]
    E --> F["RS256 verify + iss/aud/exp/nbf/iat + require sub/sid + typ==access"]
    F -->|fail| G["401"]
    F -->|ok| H["logout_denylist.is_revoked(sid)?"]
    H -->|revoked| G
    H -->|act=false| G
    H -->|ok| I["AuthContext → set request.state + log context"]
```

`verify()` fails closed: the algorithm allow-list is **`RS256` only** (rejecting `alg:none` and HS/RS confusion), `iss`/`aud`/`exp`/`iat`/`nbf`/`sub` are required, and the `typ` claim must match — so an access token cannot be replayed at the refresh endpoint, or vice versa. Every accepted public key is loaded from a file when the keyring is built, so verification never makes a network call of any kind — a KMS outage cannot affect it. A `kid` the bridge was not configured with is rejected as "not recognised".

`require_current_user` returns a lightweight `AuthUser(id, is_active)` built **from the claims** (no DB) — and refuses a session carrying `pdl` with 403 (see *Re-authentication and accounts awaiting deletion* below). User-scoped endpoints add `require_bound_user_id`, which checks the `user_id` path parameter equals the token's `sub`. The two auth endpoints that return the full profile (`GET /session`, refresh) load the `UserTable` row from Postgres explicitly — that is the only place a user row is read on the auth path.

---

## Phase 5 — CSRF Protection

Unchanged. `require_csrf_protection` runs on every state-mutating endpoint: it compares the `X-CSRF-Token` header against the `mx_csrf` cookie with `secrets.compare_digest` (constant-time). It is skipped for safe methods and for Bearer-only clients (which cannot be targeted by browser CSRF). Because the access JWT rides in a cookie, CSRF protection is still required.

---

## Phase 6 — Token Refresh (stateless)

Access tokens expire after 8 hours. The browser calls `POST /v1/auth/session/refresh` with the refresh cookie (CSRF-protected). `require_refresh_session` verifies the refresh JWT (`typ=refresh`) and checks the denylist. The handler then checks the two durable records in Postgres, `users.sessions_revoked_at` and `revoked_sessions`, so a session that was logged out is never renewed even if Redis has forgotten the logout.

**Refresh-token rotation + reuse detection.** Every refresh rotates the refresh token (fresh `jti`); the `RefreshTokenGuard` tracks the single currently-valid `jti` per `sid` in Redis. On refresh the presented `jti` is classified: the current one — or the just-rotated-from one inside a short grace window that tolerates a legitimate concurrent/retried refresh — is **ok**; an older, already-rotated `jti` replayed past the grace is **reuse** (a stolen refresh token replayed after the real client already rotated). Reuse **revokes the whole session** (denylist the `sid`) so neither the attacker's nor the victim's copy survives — both must re-authenticate. The guard **fails open** on a Redis error (degrades to no reuse detection, never a lockout), consistent with the logout denylist.

`rotate_session()` mints a **new** access + refresh pair through the signing keyring (KMS on Dennis), preserving the original `sid` and `lat` (so the denylist still covers the session and the absolute cap is measured from the original login) while the refresh `exp` slides forward by the idle window. The new `jti` is then registered as current and the old one graced. No database row is written.

```mermaid
sequenceDiagram
    participant B as Browser
    participant Bridge as dialogue_bridge
    participant KMS as OCI KMS

    B->>Bridge: POST /session/refresh + mx_refresh cookie + X-CSRF-Token
    Bridge->>Bridge: verify refresh JWT (typ=refresh) + denylist(sid)
    Bridge->>KMS: Sign new access + refresh digests (same sid, same lat)
    Bridge-->>B: new Set-Cookie: mx_session + mx_refresh + mx_csrf
```

---

## Phase 7 — Sign Out (instant, per device)

`POST /v1/auth/logout` is CSRF-protected. Logout works in two layers:

1. **Cookie clear** — `clear_session_cookies()` deletes all three cookies, so that device immediately has no token. This alone logs the device out, with **zero server state**.
2. **Denylist (theft defense)** — `revoke_current_session()` reads the caller's token, extracts its `sid`, and writes it to the Redis denylist for the full refresh lifetime. This kills any **copy** of the token (e.g. one exfiltrated before logout) instantly, on every VM.

3. **Durable record** — `end_request_session()` (`engine/account/session_revocations.py`) also writes the `sid` to `revoked_sessions` in Postgres. Redis has no persistence and evicts keys at its 256 MB limit, and a forgotten logout raises no error: the stolen copy would simply work again.

Logout always succeeds from the browser's perspective even if no valid token is present, or Redis or Postgres is unavailable (both writes are best-effort).

**When Redis forgets.** `run_revocation_sync()` copies the logouts and log-outs-everywhere of the last access-token lifetime (8 h) from Postgres into Redis at boot and every 60 s, and prunes rows older than the refresh lifetime.

| Token, after Redis lost the logout | Checked against | Refused |
| --- | --- | --- |
| Access | Redis only | within one sync pass (60 s) |
| Refresh, or a switch to a parked account | Postgres | at once |

`revoke_current_session()` returns `(sid, user_id)` — the id comes from whichever token verified, **not** from a fresh `require_session`, because a logout commonly arrives with an already-expired access token. With multi-account enabled that identity is used to drop the account from the browser's parked index, so a signed-out account is never left listed as something to switch back into.

---

## Phase 8 — Client-Side Storage and Page Load Hydration

The browser keeps two stores so the UI rehydrates instantly. **Neither holds any token** — tokens live only in the HttpOnly cookies.

### localStorage — `mx_auth_session`

`saveSession()` writes one JSON key after login/refresh:

| Field | Source | Purpose |
| --- | --- | --- |
| `userId` | `AuthResponse.user_id` | IndexedDB key |
| `expiresAt` | `Date.now() + tokenTtl * 1000` | drives the auto-refresh timer (tokenTtl is the access TTL, ~8 h) |
| `user` | `AuthResponse.user` | profile display without a network call |
| `lastConversationId`, `selectedAgent`, `isPrivateMode` | UI state | deep-link / restore |

`loadSession()` returns `null` if absent or expired; `clearSession()` removes it; `updateSession()` is a read-merge-write.

### IndexedDB — `mx_ui_state`

A single `state` store keyed by `userId` holding a `UISnapshotSerializable` (agents, conversations, available tools, preferences, UI toggles). Icon components are stripped before storage and re-resolved on load. Bump the snapshot `version` and add a migration branch when the shape changes.

### Page Load Hydration

```mermaid
sequenceDiagram
    participant App as React App (mount)
    participant LS as localStorage
    participant API as dialogue_bridge
    participant IDB as IndexedDB

    App->>LS: loadSession() — synchronous read
    note over App: if null/expired → show login
    App->>API: restoreSessionWhenReachable() → GET /session (falls back to /session/refresh on 401)
    alt bridge unreachable (offline, 5xx, 429)
        API--xApp: no answer
        App->>App: keep the loader up, toast "Can't reach the server", retry (2s → 30s, sooner on `online`)
    end
    API-->>App: AuthResponse {userId, tokenTtl, user}
    App->>App: saveSession() — refresh expiresAt
    App->>IDB: loadUISnapshot(userId) → hydrate sidebar immediately
    App->>API: GET /agents + /conversations + /tools (parallel) → merge
```

`restoreSession()` resolves `null` (→ login screen) **only when the bridge answers** that there is no session: a `401` on `GET /session`, then a `401`/`403` on the refresh. Anything else — a network error, a `5xx`, a `429` — throws, and `restoreSessionWhenReachable()` retries it. The page-load path and the login page's own restore both use the retrying form, because both often run at the worst moment: a tab restored at browser start, or the login page reached right after waking from sleep, fires before the network is back. The login page aborts its retries on unmount.

### Auto-Refresh Scheduling

Silent refresh has **two triggers**, both routed through the single `ensureFreshSession()` primitive ([shared/lib/sessionRefresh.ts](../../magenticx/agentic_ui/src/shared/lib/sessionRefresh.ts)):

1. **Proactive (timer).** `useSessionAutoRefreshEffect` schedules a `setTimeout` to fire **10 minutes** before `expiresAt` (a 2-minute margin is too thin on an 8-hour token). Because browsers throttle/suspend timers in a backgrounded tab (and a slept device pauses them), the hook also re-evaluates on **`visibilitychange`/`focus`**: via the same scheduler it refreshes immediately if the access token already expired or is about to, otherwise re-arms the drifted timer.

   ```mermaid
   sequenceDiagram
       participant T as Timer (useSessionAutoRefreshEffect)
       participant R as ensureFreshSession
       participant L as Web Lock "mx-session-refresh"
       participant B as Bridge

       Note over T: fires ~10 min before access expiry<br/>also on visibilitychange / focus
       T->>R: ensureFreshSession()
       R->>L: acquire cross-tab lock
       alt another tab already refreshed
           L-->>R: got lock, marker still fresh
           R-->>T: already-fresh → skip network, re-arm
       else this tab does the refresh
           R->>B: POST /session/refresh
           B-->>R: rotate cookies + new tokenTtl
           R-->>T: refreshed → re-arm timer
       end
   ```

2. **Reactive (401 interceptor).** Every API call goes through `requestRaw` ([shared/lib/http.ts](../../magenticx/agentic_ui/src/shared/lib/http.ts)); a `401` triggers **one** silent refresh and **one** retry of the original request (rebuilt so it picks up the rotated CSRF cookie) before the app gives up. The live SSE streams (run stream, conversation channel, task drill-down) go through `requestRaw` too, so they get the same repair. This is what stops a stale access token — after device sleep, or a request racing the expiry — from bouncing an otherwise-valid session to the login screen. Only when the bridge **refuses** the refresh (idle > 12 d, absolute > 20 d, the `sid` was revoked, or the CSRF check failed) does the app emit `mx:unauthorized` and return to login.

   ```mermaid
   sequenceDiagram
       participant C as Component (API call)
       participant H as http.ts (requestRaw)
       participant R as ensureFreshSession
       participant B as Bridge

       C->>H: GET /conversations
       H->>B: request (access cookie expired)
       B-->>H: 401
       H->>R: ensureFreshSession()
       R->>B: POST /session/refresh (refresh + CSRF cookie)
       alt refresh token still valid (<12d idle, <20d abs)
           B-->>R: 200 — rotate access/refresh/csrf
           R-->>H: refreshed
           H->>B: RETRY GET /conversations (fresh cookie)
           B-->>H: 200
           H-->>C: data — user noticed nothing
       else bridge unreachable (network error, 5xx, 429)
           R-->>H: unavailable
           H-->>C: ApiError(status 0) — this request fails, NO logout
       else refresh token dead / revoked
           B-->>R: 401
           R-->>H: failed
           H->>H: emitUnauthorized()
           H-->>C: logout + "Session expired" → /login
       end
   ```

   The live SSE streams open through `requestRaw`, so a `401` on connect takes the same path: one silent refresh, one retry. A `401` that survives it is final for the stream (no reconnect loop); a refresh that is `unavailable` fails the connect like a dropped stream, and the stream's own backoff retries it.

`ensureFreshSession()` calls `POST /v1/auth/session/refresh` (on success the server rotates all three cookies and returns a fresh `tokenTtl`, re-arming the proactive timer). It is **single-flight** on two levels: an in-process promise singleton dedupes a burst of concurrent `401`s within a tab, and the **cross-tab Web Locks** lock (`mx-session-refresh`) ensures only one tab across the origin performs the network refresh while the rest pick up the rotated token from the shared session marker — so tabs never rotate the refresh token concurrently (which would otherwise trip server-side reuse detection). The auth endpoints themselves (`login`, `session/refresh`, `GET /session`) opt out of the interceptor via `skipAuthRetry` so a failed refresh can never recurse.

#### A refresh with no answer is not a logout

`ensureFreshSession()` has two failure results, and they must never be confused:

| Result | Means | What the app does |
| --- | --- | --- |
| `failed` | The bridge **answered** and refused: `401` (refresh token missing, expired or revoked) or `403` (CSRF double-submit failed) | The session is over — log out, back to `/login` |
| `unavailable` | **No usable answer**: a network error (offline, a laptop still re-joining Wi-Fi after sleep, Docker Desktop's port forward not back yet), a `5xx`/`502` while the bridge restarts, or a `429` | Stay signed in and retry. The proactive timer retries with backoff (2 s → 5 s → 15 s → 30 s, capped, never exhausted) and **immediately** on `online` or tab focus; it skips the timer while `navigator.onLine` is `false` and waits for `online`. The 401 interceptor fails only the one request with `ApiError(status 0)` — deliberately not `401`, which means "signed out" to `toastError` and every caller |

These used to be one result. Waking a laptop after more than 8 h made the tab visible a few seconds before the network came back; the refresh fetch rejected, the app treated it as a refused refresh token, and cleared the local session — while the refresh cookie on the server was still valid, so a page reload signed the user straight back in.

These three end-states — and only these — return the user to login; every transient access-token expiry in between is repaired silently:

```mermaid
stateDiagram-v2
    [*] --> LoggedIn: login at t=0
    LoggedIn --> LoggedIn: silent refresh (proactive + on 401)
    LoggedIn --> LoggedIn: refresh unreachable → stay signed in, retry
    LoggedIn --> LoggedOut: inactive 12 days (idle cap)
    LoggedIn --> LoggedOut: 20 days elapsed (absolute cap)
    LoggedIn --> LoggedOut: explicit logout / sid revoked
    LoggedOut --> [*]: redirect to /login
```

### Logout Cleanup

`handleLogout()` clears `mx_auth_session`, deletes the per-`userId` IndexedDB snapshot, fires `logoutSession()` (`POST /v1/auth/logout`) fire-and-forget, and resets React state to `/login`.

---

## Phase 9 — How Password Login and Vault Were Retired (plan 29)

Until plan 29, username/password login ran alongside Entra: the bridge checked the password against HashiCorp Vault's userpass backend, and Vault's Transit engine signed every session token. Vault sealed itself on every reboot, so a restart locked everyone out until someone unsealed it by hand. Both jobs were removed, and the Vault stack with them.

**Accounts were linked before the password path was removed.** The release that still had both doors resolved a login by provider subject *or* by normalized email, so a Vault-era row picked up its `oidc_subject` the first time its owner signed in with Microsoft (`auth_providers` then reads `entra,vault`). Plan 29 Phase A0 checked every active row's email against Entra, and Phase A1 had every user sign in with Microsoft once, until no active row lacked an `oidc_subject`. Only then did the release that resolves by `oid` alone ship — which is why its lack of an email match strands no one.

**Sessions survived the signer change.** The Vault Transit public key was exported while Vault was still unsealed and loaded verify-only as `kid 1` (Phase 3), so tokens Vault had signed kept verifying — and refreshing into KMS-signed `kid 100` tokens — until they aged out; `kid 1` was removed on 2026-10-10.

What remains of the old model is one column: `users.vault_user_id`, unread and kept for diagnosis (dropping it is a destructive migration for no gain). The Vault stack and its Swarm secrets are gone from Dennis.

---

## Phase 10 — Multiple accounts per browser (opt-in)

Off by default (`MULTI_ACCOUNT_ENABLED=false`); every endpoint below 404s while it is
disabled, so a deployment that does not want it cannot even probe it.

One browser can be signed in to several accounts while **exactly one is active per
request**. That invariant is the whole design: every authorization check, rate
limiter and audit line downstream keeps interpreting a request the same way, and
nothing anywhere has to ask "which of the caller's identities is this for?".

### Why parked sessions are server-side

The session cookies carry the `__Host-` prefix, which forces `Path=/`. Extra
accounts therefore cannot be parked in a cookie scoped to just the switch
endpoint: every parked JWT (~1 KB) would ride on every request, and the 4 KB
per-cookie ceiling caps a token map at about three accounts. So the active
account keeps using the normal cookies unchanged, and the dormant ones live in
Redis, indexed by the small opaque `mx_device` cookie:

```text
auth:parked:<device_id>  ->  hash { user_id: v2:<wrapped DEK>:<nonce>:<ciphertext+tag> }   TTL = refresh idle TTL
```

These properties make that acceptable for a credential store:

* **Encrypted at rest, per token, under OCI KMS** (plan 48). `park()` asks KMS for
  a fresh data key (`GenerateDataEncryptionKey` on `DenisBridgeKey`, key id
  `PARKED_TOKEN_KMS_KEY_ID`, purpose `parked_dek`), seals the token locally with
  AES-256-GCM and stores only the **wrapped** data key beside it; the plaintext
  data key is dropped. Opening it is one `Decrypt` call. So the bridge holds no
  key for parked tokens, and a Redis dump plus every file on Dennis opens nothing
  off Dennis. The `(device_id, user_id)` pair is bound in as **local** additional
  authenticated data — so a sealed blob cannot be replayed under a different
  device or user even by someone who can write Redis. Those ids never go to KMS:
  the KMS call binds only `{"app":"magenticx","purpose":"parked_dek","v":"1"}`.
  Locally, `KMS_BACKEND=file` does the same with `KMS_DEV_KEY` from `.env`; with
  `KMS_BACKEND=azure` the data key is drawn locally and Azure Key Vault wraps it.
* **Fails closed.** If KMS refuses or is unreachable, `park()` stores nothing and
  the switch or add-account fails; `take()` leaves the entry in place so it can be
  retried. A tampered wrapped key or ciphertext is discarded (sign in again).
* **v2 is the only format.** The pre-plan-48 `v1` values (sealed under an
  app-held key) can no longer be opened: that key, its HKDF fallback and the v1
  read path are gone. A stored value without the `v2:` prefix is deleted unread
  and that account is reported as not restorable, so the user signs in to it
  again.
* **Nothing identifying is stored** beside the token. Display names and emails for
  the switcher come from Postgres at request time, so a Redis dump does not also
  leak a roster of who is signed in on which browser.

### Endpoints

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/auth/accounts` | Active account + parked ones. **Never returns a token.** |
| POST | `/v1/auth/accounts/switch` | Promote a parked account; rate-limited; audited |
| POST | `/v1/auth/accounts/logout-all` | Sign out of every account on this browser |
| GET | `/v1/auth/oidc/login?park=true` | "Add another account" — a second Microsoft sign-in. The intent is stored against the flow's single-use `state` (the callback is a fresh GET from Microsoft and carries none of our query) and read back by `consume_park_intent`, which parks the outgoing session instead of replacing it |

**Three factors are required to switch**: a valid *active* session, the device
cookie, **and** a CSRF token. The device cookie alone must never suffice — that
would turn one stolen cookie into every parked account. `GET /accounts` carries
the same requirement, so the roster cannot be enumerated with a stolen device
cookie either. Neither route sits on `auth_rate_limit`: that is the per-IP
*credential* bucket protecting login and refresh, and an authenticated read
sharing it lets any chatty client starve sign-in.

### The switch

1. `take()` the parked refresh token — deleted as it is read, so it is single-use.
2. Verify it through the same `verify_token` + denylist path as a cookie-borne
   refresh, so a session revoked elsewhere cannot be promoted back.
3. Mint a fresh pair for the incoming account, preserving its `sid` so the
   denylist and the absolute refresh cap still apply to the original login.
4. Rotate the **outgoing** account's refresh token and park that.
5. Replace every cookie in one response.

Both directions rotate, which is why `RefreshTokenGuard` is not a problem here: a
parked token is never rotated *while* parked, so it stays the current `jti`; and
because each switch rotates it, a captured parked token is single-use and its
replay trips the reuse detector.

### Client side

The switch is driven by a **full-screen blocking interstitial** that is
load-bearing, not decoration: rendering it unmounts the entire workspace tree, so
nothing is left alive to receive a late response from the account being left and
paint it under the new identity. The sequence is: show interstitial → leave the
conversation route → `resetForAccountSwitch()` (blank every per-user store slice)
→ `POST /accounts/switch` → re-run the **same** post-login bootstrap → hide.

Two client-side rules that are easy to get wrong, and were:

* **The bootstrap only replaces what it fetches.** Archived and shared
  conversation lists, `selectedAgent`, starter suggestions, private mode and the
  pagination cursors are *not* fetched by it, so without `resetForAccountSwitch()`
  they survive a switch and are shown under the new identity.
* **"Add another account" ends in a hard reload**, not a router navigation. The
  workspace store is module-level, so a client-side navigate arrives at `/` still
  holding the previous account's `userId` — and every request keyed on that stale
  id is rejected as *"Token does not grant access to this user"*.

**Mobile renders the account menus inline, not as flyouts.** On desktop the
switcher and the per-account "Log out" are side submenus. A side submenu needs
room beside its parent, and on a phone there is none on either side — Radix only
shifts a side submenu up or down, never inward — so they hung off the screen. On
mobile (`useSidebar().isMobile`) the **profile header row is the switcher**:
tapping it expands the other accounts plus "Add another account" in place
(`AccountMenuItems`, real `DropdownMenu.Item`s) with the chevron turned down;
tapping again collapses it, and it always starts collapsed. The per-account
logout choices render inline under a "Log out" label. The menu content is capped
at the available height and scrolls, so a longer list cannot run off a short
screen. Help already rendered inline on mobile for the same reason.

### Logout semantics

Unchanged: logout always ends the **active** session and drops it from the parked
index. To sign out of a specific account, switch to it and then log out.
"Log out of all accounts" exists separately so a shared machine is not left
holding dormant logins.

### Known gaps

* **"Log out of all accounts" has no UI yet** — the endpoint is implemented and
  tested, but nothing calls it.
* **CSRF enforcement is tested by opting back in.** The suite overrides
  `require_csrf_protection` app-wide, so `test_multi_account.py`'s `real_csrf`
  fixture removes that override to prove a missing or mismatched token is refused
  on the switch/logout routes — and that a matching one gets through.

---

## Phase 11 — The mobile app

The app (`magenticx-mobile`) signs in through the phone's own browser, because identity providers refuse embedded web views. The browser's cookies are not the app's, so the sign-in ends by handing the app a one-time code (RFC 8252, PKCE).

```mermaid
sequenceDiagram
    participant A as App
    participant B as Phone's browser
    participant D as dialogue_bridge
    participant I as Identity provider
    A->>A: make a random verifier, keep it
    A->>B: /oidc/login?app=<name>&challenge=<SHA-256 of the verifier>
    B->>D: start (browser binding cookie, as on the web)
    D->>I: the same sign-in as on the web
    I-->>D: callback: same checks, same account resolution
    D-->>B: open the app with ?code= (no session cookie)
    B-->>A: code
    A->>D: POST /app/token (code + verifier)
    D-->>A: access and refresh token
```

| Guarantee | How |
| --- | --- |
| A caught code is worthless | It needs the verifier, works once, lives 60 seconds, and a wrong guess ends it |
| The code goes only to our app | The address is one of `APP_SIGN_IN_RETURNS`, never from the request; outside development it must be a verified `https` link |
| No token in a URL, a log or Redis | Redis holds the code's hash, the user id and the challenge; the session is minted at `/app/token` |
| The phone's browser gains nothing | The callback sets no session cookie and leaves one that is already there alone |
| One set of session rules | `renew_session` serves both refresh routes: rotation, reuse detection, logout and "log out everywhere" are the same |
| The cookie cannot be spent here | `/app/refresh` reads the `Authorization` header only |

`POST /logout` accepts the app's access **or** refresh token as a bearer, so signing out works after the access token has expired. The per-user request budget reads the same header.

### The verified link (Android)

| Part | Where |
| --- | --- |
| The address the browser ends on | `APP_SIGN_IN_RETURNS` on the bridge: `https://agents.magenticx.com/app/preview/sign-in` for the preview build, `/app/sign-in` for the store's |
| Which app may open it | `/.well-known/assetlinks.json` (`agentic_ui/public/.well-known/`): the package name and the SHA-256 of the certificate that signs it. Android reads it when the app is installed |
| When the browser keeps the address | `app-sign-in.html`, whose button opens our package by name. The code leaves the address bar |

Turn an app on only together with its entry in `assetlinks.json`: without it the phone asks which app should open the link, or none does.

The store's app is listed with **three** certificates, all of them Google's: the classic key, the post-quantum one, and the first classic one, which older phones get. They are shown in the Play Console under app signing, and a change of key there adds a new one here first. The upload key is not among them: phones never install what it signs. A phone reads the file when it installs or updates the app (Android 15 and newer also now and then), so an app installed before its entry was live must be installed again.

Not for the app: re-authentication for secrets, linking a sign-in method, several accounts.

## Sharp Edges and Behavioral Notes

- **KMS is needed to MINT a token, not to verify one.** Login and refresh call KMS. Verification uses public keys loaded at boot — if KMS is unreachable, existing sessions keep working for the rest of their access-token lifetime (≤ 8 h), while new logins and refreshes fail closed. Building the keyring reads files only, but since plan 48 the bridge **does** need KMS at boot on Dennis: it unwraps its session HMAC and log-redaction keys (about 60 s of retries, then it exits and Swarm restarts it; a running bridge is unaffected). Parking or switching an account also needs KMS (one call each).

- **Microsoft is a hard dependency of *signing in*, not of *being signed in*.** If Entra is unreachable, nobody can start a new session, but existing sessions keep working and refreshing — refresh never talks to Microsoft. The Entra client secret and the OCI signing API key both expire on a calendar date; either lapsing is a full new-login outage, so both dates are recorded in `docs/architecture/secrets.md`.

- **No database session state.** There is no `sessions` table lookup on any request, which is what makes the bridge horizontally scalable behind a gateway — any instance validates any token on its own. Moving a user between VMs never logs them out.

- **Instant logout requires shared state, by design.** A stateless token cannot be "un-issued", so per-device logout clears the cookie (zero state) and, for theft defense, denylists the `sid` in Redis. The denylist is checked per request (one O(1) `EXISTS`), **fails open** (Redis down → request still served on a valid signature; a *new* logout isn't enforced on access tokens until Redis recovers), and is empty in the common case. It is only the fast copy: the record is `revoked_sessions` in Postgres (Phase 7).

- **`SHA_256_RSA_PKCS1_V1_5` is load-bearing.** RS256 *is* PKCS#1 v1.5. Any PSS algorithm would produce PS256 tokens that fail `algorithms=["RS256"]` verification — and the keyring's self-check would refuse to issue them.

- **The OCI network-source condition is load-bearing.** Vault was reachable only on an internal overlay; KMS is a public endpoint. Without the IAM network source restricting `use keys` to Dennis, a leaked signing API key would work from anywhere. Plan 29 Phase B0 proves it by requiring a Sign call from outside Dennis to be refused.

- **`APP_ENV=production` must be set on Dennis.** `APP_ENV` defaults to `development`, and the production-only boot checks — including refusing the dev file signer — key off it. It went unset in production for a long time, which silently disabled those checks.

- **Refresh-token rotation + reuse detection (Redis-backed).** Each refresh rotates the refresh token and records its `jti` per `sid`; replaying an already-rotated refresh token past a short grace window is treated as theft and **revokes the whole session**. Bounded server state (one key per active session, TTL = the absolute cap), and it **fails open** on a Redis outage — degrading to no reuse detection (the prior posture), never to a lockout. Concurrent refreshes can't false-trip it: the client refreshes **cross-tab single-flight** (Web Locks — only one tab across the origin calls `/session/refresh`; the others see the rotated token in the shared session marker and skip), so two tabs never diverge the tracked `jti`. The server-side grace window is the backstop for the rare browser without Web Locks.

- **`is_active` is read from the claim per request, and from the DB at login/refresh.** Mid-session deactivation therefore takes effect at the next refresh (≤8 h) or via an explicit denylist entry — there is no admin-disable path wired today.

- **`__Host-` prefix is security-critical in production.** Configure `SESSION_COOKIE_SECURE=true` with no `SESSION_COOKIE_DOMAIN`.

- **localStorage is not a security boundary.** It holds profile/navigation data, never tokens. XSS reading it leaks data, not session control (the JWT is HttpOnly).

- **The cookie-consent gate sits in front of the whole router, and its wallpaper `<Login/>` must stay inert.** Until consent is stored, `App.tsx` swaps the route table for a catch-all that renders `Login` behind a blur. That instance is decoration, but the component is not passive: its session-restore effect calls `window.location.assign("/")`. A user holding a valid session cookie but no persisted consent therefore reloaded forever and could never reach the Accept button. `Login` takes a `decorative` prop that disables the navigating effect, the `document.title` takeover, the auth-config fetch, and the query-string rewrite — **any future effect with a side effect must honour it too.** Relatedly, `saveCookieConsent` can fail silently where storage is blocked (Safari ITP, "block all cookies", enterprise policy), so consent is also held in-process for the life of the document.

---

## File Map

| Concept | File | What to look for |
| --- | --- | --- |
| Session signing keys | [magenticx/dialogue_bridge/core/auth/signing.py](../../magenticx/dialogue_bridge/core/auth/signing.py) | `Keyring.sign()` (self-check), `build_keyring()`, `get_keyring()` |
| Signer backends | [magenticx/dialogue_bridge/core/vendors/signing/](../../magenticx/dialogue_bridge/core/vendors/signing/) | `Signer`, `SigningError` (`base.py`), `OciSigner`, `AzureKeyVaultSigner`, `FileSigner`, `build_signer` (`factory.py`) |
| Parked sessions | [magenticx/dialogue_bridge/core/auth/parked.py](../../magenticx/dialogue_bridge/core/auth/parked.py) | `ParkedSessionStore` (`park`, `take`), `_seal` (v2, KMS data key), `_is_v2`, `_open` |
| KMS key provider | [magenticx/dialogue_bridge/core/vendors/keys/](../../magenticx/dialogue_bridge/core/vendors/keys/) | `KeyProvider` (`generate_data_key`, `decrypt`), `get_key_provider`, `unwrap.unwrap_secret`; `OciKeyProvider`, `AzureKeyVaultProvider`, `FileKeyProvider` (local dev) |
| Identity providers | [magenticx/dialogue_bridge/core/vendors/identity/](../../magenticx/dialogue_bridge/core/vendors/identity/) | `AuthIdentity`, `IdentityProvider` (`name` = provider id, `issuer`), `enforce_groups` (`base.py`), `EntraProvider`, `OidcProvider`, `get_identity_provider(id)`, `provider_for_issuer` (`factory.py`) |
| JWT mint / verify | [magenticx/dialogue_bridge/core/auth/tokens.py](../../magenticx/dialogue_bridge/core/auth/tokens.py) | `mint_tokens()`, `verify()`, claim model |
| Session deps + cookies | [magenticx/dialogue_bridge/core/auth/session.py](../../magenticx/dialogue_bridge/core/auth/session.py) | `require_session`, `require_current_user`, `require_refresh_session`, `require_csrf_protection`, `issue_session_cookies`, `revoke_current_session` |
| Instant-logout denylist | [magenticx/dialogue_bridge/core/auth/session.py](../../magenticx/dialogue_bridge/core/auth/session.py) | `LogoutDenylist` (fail-open) |
| Durable logout record + Redis sync | [magenticx/dialogue_bridge/engine/account/session_revocations.py](../../magenticx/dialogue_bridge/engine/account/session_revocations.py) | `end_request_session`, `revoke_session`, `is_session_revoked`, `sync_revocations`, `run_revocation_sync` |
| Auth endpoints | [magenticx/dialogue_bridge/router/account/auth.py](../../magenticx/dialogue_bridge/router/account/auth.py) | `session_me`, `refresh_session`, `logout`, `auth_config`, `oidc_login`, `oidc_callback`, `_finish_link` |
| Which account? (routes) | [magenticx/dialogue_bridge/router/account/account_choice.py](../../magenticx/dialogue_bridge/router/account/account_choice.py), [sign_in_landings.py](../../magenticx/dialogue_bridge/router/account/sign_in_landings.py) | `after_silent_step`, `account_choice`, `continue_with_account`, `signed_out`; `app_landing`, `link_landing` |
| Which account? (state) | [magenticx/dialogue_bridge/core/auth/account_choice.py](../../magenticx/dialogue_bridge/core/auth/account_choice.py), [tests](../../tests/dialogue_bridge/account/test_account_choice.py) | `SignInIntent`, `Choice`, `ask_for_account`, `read_choice`, `expect_sign_out`, `consume_sign_out` |
| Which account? (panel) | [magenticx/agentic_ui/src/features/auth/components/AccountChoiceDialog.tsx](../../magenticx/agentic_ui/src/features/auth/components/AccountChoiceDialog.tsx), [hooks/useAccountChoice.ts](../../magenticx/agentic_ui/src/features/auth/hooks/useAccountChoice.ts), [tests](../../tests/agentic_ui/account-choice.test.tsx) | `AccountChoiceDialog`, `useAccountChoice` |
| Sign-in methods (routes) | [magenticx/dialogue_bridge/router/account/sign_in_methods.py](../../magenticx/dialogue_bridge/router/account/sign_in_methods.py) | `list_sign_in_methods`, `start_link`, `remove_sign_in_method` |
| Sign-in methods (logic) | [magenticx/dialogue_bridge/engine/account/sign_in_methods.py](../../magenticx/dialogue_bridge/engine/account/sign_in_methods.py) | `configured_providers`, `primary_provider`, `list_methods`, `check_can_link`, `complete_link`, `unlink`, `MAX_LINKED_METHODS` |
| Sign-in methods (schemas) | [magenticx/dialogue_bridge/schema/account/sign_in_methods.py](../../magenticx/dialogue_bridge/schema/account/sign_in_methods.py) | `SignInProviderOut`, `SignInMethodsResponse`, `LinkStart`, `LinkStartOut` |
| Your devices | [magenticx/dialogue_bridge/engine/account/devices.py](../../magenticx/dialogue_bridge/engine/account/devices.py), [router/account/devices.py](../../magenticx/dialogue_bridge/router/account/devices.py), [tests](../../tests/dialogue_bridge/account/test_devices.py) | `device_of`, `remember_device`, `list_devices`, `end_device` |
| Sign-in flow (provider-neutral) | [magenticx/dialogue_bridge/core/auth/oidc.py](../../magenticx/dialogue_bridge/core/auth/oidc.py) | `begin_login` (`provider`, `link_user_id`), `complete_login` → `CompletedLogin`, `LinkRedeemError`, `consume_login_binding`, `consume_reauth_intent` |
| User resolution | [magenticx/dialogue_bridge/core/database/models.py](../../magenticx/dialogue_bridge/core/database/models.py) | `upsert_user_from_identity`, `identity_clause` (by issuer + subject; legacy Entra rows), `linked_identity`, `identity_owner_id`, `UserIdentityTable`, `IdentityConflictError` |
| Settings | [magenticx/dialogue_bridge/core/settings.py](../../magenticx/dialogue_bridge/core/settings.py) | `JWTSettings`, `SigningSettings` (`oci` / `azure` / `file`, kids), `IdentitySettings` (`IDENTITY_PROVIDERS`, `provider_settings`, `provider_label`, landings) with `EntraSettings` / `OidcSettings` and `oidc_settings_for` (named IdPs), the identity boot guard in `Settings._finalize_secrets` |
| Signing tests | [tests/dialogue_bridge/core/test_session_signing.py](../../tests/dialogue_bridge/core/test_session_signing.py) | digest-only, self-check, KMS failures, legacy kid, boot guards, Dennis compose guard |
| Sign-in tests | [tests/dialogue_bridge/account/test_auth.py](../../tests/dialogue_bridge/account/test_auth.py), [test_identity_resolution.py](../../tests/dialogue_bridge/account/test_identity_resolution.py), [test_oidc_provider.py](../../tests/dialogue_bridge/account/test_oidc_provider.py), [test_sign_in_methods.py](../../tests/dialogue_bridge/account/test_sign_in_methods.py) | `/login` gone, identity boot guard, (issuer, subject) resolution and legacy adoption, no merge by email, refusals; the generic OIDC provider's checks; several IdPs, linking and its callback outcomes |
| Vendor tests | [tests/dialogue_bridge/core/test_vendor_azure.py](../../tests/dialogue_bridge/core/test_vendor_azure.py), [test_vendor_imports.py](../../tests/dialogue_bridge/core/test_vendor_imports.py), [test_vendor_keys_copies.py](../../tests/dialogue_bridge/core/test_vendor_keys_copies.py) | the Azure key and signing backends; SDKs imported only in `core/vendors/`; the three `keys` copies identical |
| Rate limiting | [magenticx/dialogue_bridge/core/security/rate_limit.py](../../magenticx/dialogue_bridge/core/security/rate_limit.py) | `auth_rate_limit`, `refresh_rate_limit` |
| localStorage marker | [magenticx/agentic_ui/src/shared/lib/authStorage.ts](../../magenticx/agentic_ui/src/shared/lib/authStorage.ts) | `StoredSession`, `saveSession()`, `loadSession()` |
| Silent-refresh primitive | [magenticx/agentic_ui/src/shared/lib/sessionRefresh.ts](../../magenticx/agentic_ui/src/shared/lib/sessionRefresh.ts) | `ensureFreshSession()` — single-flight + cross-tab refresh, shared by both triggers; `failed` vs `unavailable`; `sessionRetryDelay()` / `waitForSessionRetry()` backoff |
| Session restore (page load, login page) | [magenticx/agentic_ui/src/shared/lib/api/auth.ts](../../magenticx/agentic_ui/src/shared/lib/api/auth.ts) | `restoreSession()` (`null` only on a refusal), `restoreSessionWhenReachable()` (retries until the bridge answers) |
| 401 refresh-and-retry interceptor | [magenticx/agentic_ui/src/shared/lib/http.ts](../../magenticx/agentic_ui/src/shared/lib/http.ts) | `requestRaw` (reactive trigger; `skipAuthRetry` opt-out) |
| Auto-refresh scheduling | [magenticx/agentic_ui/src/features/auth/hooks/useSessionEffects.ts](../../magenticx/agentic_ui/src/features/auth/hooks/useSessionEffects.ts) | `useSessionAutoRefreshEffect` (proactive trigger, 10-min buffer) |
| Login / logout handlers | [magenticx/agentic_ui/src/features/auth/handlers/auth.ts](../../magenticx/agentic_ui/src/features/auth/handlers/auth.ts) | `createAuthHandlers` |
| Sign-in buttons (one per provider) | [magenticx/agentic_ui/src/pages/Login.tsx](../../magenticx/agentic_ui/src/pages/Login.tsx), [features/auth/lib/signInOptions.ts](../../magenticx/agentic_ui/src/features/auth/lib/signInOptions.ts), [features/auth/components/SignInButton.tsx](../../magenticx/agentic_ui/src/features/auth/components/SignInButton.tsx) | `GET /auth/config` → `signInOptions()` (bridge order; no `providers` = the one Microsoft button), Microsoft's button for `entra`, a neutral one for `oidc`; texts name Microsoft only when it is the only provider; `beginSignIn({provider, park})` → `/oidc/login?provider=…[&park=true]` |
| Linked sign-in methods (Settings → Security) | [magenticx/agentic_ui/src/features/settings/components/profile_parts/SignInMethodsCard.tsx](../../magenticx/agentic_ui/src/features/settings/components/profile_parts/SignInMethodsCard.tsx), [hooks/useSignInMethods.ts](../../magenticx/agentic_ui/src/features/settings/hooks/useSignInMethods.ts), [hooks/useSignInLinkReturn.ts](../../magenticx/agentic_ui/src/features/settings/hooks/useSignInLinkReturn.ts) | the list (Primary not removable), Remove behind a confirmation, Link → `POST /identities/link` → `location.assign(url)` (http(s) only); hidden with one provider and nothing linked, or on a 404; `/?link=done\|failed&reason=…` reopens Security with a toast |
| Your devices (Settings → Security) | [magenticx/agentic_ui/src/features/settings/components/profile_parts/DevicesCard.tsx](../../magenticx/agentic_ui/src/features/settings/components/profile_parts/DevicesCard.tsx) | `DevicesCard`, `useDeviceSessions` |

---

## Log out of all devices

Per-device sign-out denylists one `sid`. Ending **every** session a user holds
cannot work that way: nothing maps a user to their session ids. `sid` is minted
at login and never recorded against its owner, so there is no set to iterate —
and building one (a Redis set per user, written at login, pruned on expiry) would
be new state existing only to be read on a rare action.

A **watermark** needs no index. Tokens already carry `iat`, so one timestamp per
user answers the question for every token ever issued:

```text
revoke at T   →  users.sessions_revoked_at = T        (durable, chat_db)
              →  auth:revoke_all:user:<sub> = T       (cache, Redis, TTL 20d)

verify        →  iat < watermark  →  401
```

`POST /v1/auth/sessions/revoke-all` writes the column, commits, then publishes
the cache key. **That order is load-bearing:** a crash between the two leaves the
revocation *applied* (the durable row is what the refresh path reads) rather than
silently lost. Reversed, a crash would leave the cache rejecting sessions the
database has no record of — which evaporates on the next Redis flush.

### Two speeds, on purpose

| Path | Frequency | Reads | Redis unavailable |
| --- | --- | --- | --- |
| Access token (`_resolve`) | every request | Redis watermark | **fail open** |
| Refresh (`/v1/auth/session/refresh`) | ~every 8 h | the `users` row | **fail closed** |

The access path has no database session — `require_current_user` takes only an
`AuthContext`, and authenticating a request is a signature check plus one Redis
lookup. Adding a query there would put Postgres on the hottest path in the
service, so it stays fail-open exactly like the denylist beside it.

The refresh path already loads the user row to check `is_active`, so reading the
durable watermark there is free — and it is what bounds the damage: during a
Redis outage a stolen access token survives **at most its remaining 8 hours** and
can never be renewed past that. If Redis is up but lost the key, the revocation
sync (Phase 7) puts it back within 60 s.

### Sharp edges

- **No leeway on the comparison.** Token verification allows `leeway_seconds` on
  `exp`/`iat` to absorb clock skew. Applying it to the watermark would let a
  token minted moments *before* the revoke survive it — the precise thing the
  button exists to prevent. `is_stale()` is the one place the comparison lives,
  so the two paths cannot drift on this.
- **Strictly `iat < watermark`.** A token minted in the same second as the revoke
  is kept. It has to be: signing straight back in can land in that second, and if
  that token were rejected so would its replacement be — the account would be
  unreachable forever.
- **The current device is included.** "Everywhere" that spared the browser you
  pressed it in is a surprise, and the button is usually pressed because the user
  believes they are compromised.
- **Parked accounts are a second home for a session.** `core/auth/parked.py`
  holds AES-GCM encrypted refresh tokens for multi-account sign-in, and
  `resolve_parked_refresh` checks the watermark too — otherwise the account
  switcher could restore a session that was just ended. The switch also checks
  the durable column and `revoked_sessions`, like a refresh. The endpoint drops
  **this user's** parked entry on this device; other users parked in the same
  browser are untouched, because the watermark is keyed on the user.
- **`sessions_revoked_at` moves only on an explicit revoke.** If a login wrote
  it, every sign-in would log the user out of every other device.

### One device at a time: Your devices

Settings → Security also lists where the account is signed in and signs one device out (`GET /v1/auth/sessions`, `DELETE /v1/auth/sessions/{id}`, `engine/account/devices.py`). A stateless session leaves nothing to list, so `user_sessions` (migration `0090`) keeps a row per session: `start_session` writes it, `renew_session` and `GET /session` move its `last_seen_at`, `record_logout` and `revoke_all_sessions` delete it.

- **It decides nothing.** Signing a device out is `revoke_session(sid)`, the same as a logout: refused at once through Redis, never renewed because of `revoked_sessions`. A row that is missing or stale never lets anybody in or keeps anybody out, and a failed write never stops a sign-in. A stream already open on that device runs to its end: a session is checked when a stream opens.
- **Names only.** The browser's User-Agent is read into "Chrome" and "Windows" and dropped. The mobile app sends `magenticX/<version> (<system>; <model>)`, since the User-Agent of its HTTP library says nothing. Neither is trusted for anything: a person sees only what their own devices said. No IP address is kept.
- **Listed while it can be used.** `usable_session` is the one rule: used within the idle lifetime (12 days), and signed in within the absolute one (20 days) plus the life of the last access token (8 hours). The list, the limit below and the clean-up of old rows all follow it.
- **The session id stays inside.** The list carries a row id of its own.
- **This device** is refused with 409: it leaves through `/logout`, which clears its cookies too.
- **One session per browser.** Signing in again (also a re-authentication) ends the session the browser already held, whoever's it was: its tokens were about to be overwritten and nobody would hold them. Only "add another account" keeps it, parked. Leaving a parked account ends its session as well (`end_parked_session`). When KMS cannot be reached its token cannot be read: signing out of that one account answers 503 and keeps it for another try, while a sign-in and "log out of all accounts" go on and forget it, its session alive until it expires (`forget_parked_session`). A refresh of the old session still on its way during a new sign-in can overwrite or clear the new cookies; that tab then signs in again.
- **At most 20 devices per account** (`MAX_DEVICES_PER_ACCOUNT`). One more sign-in is never refused: the device unused the longest is signed out, by the same `revoke_session` (`end_surplus_devices`, after the web and the app sign-in). So the table cannot be filled by signing in over and over, and the list has no hidden rest.

### Not the same as `/v1/auth/accounts/logout-all`

Two routes, orthogonal scopes, easy to confuse:

| Route | Ends |
| --- | --- |
| `/v1/auth/accounts/logout-all` | every **account** on this **browser** |
| `/v1/auth/sessions/revoke-all` | every **browser** for this **account** |
| `DELETE /v1/auth/sessions/{id}` | one **browser or phone** of this **account** |

## Re-authentication and accounts awaiting deletion (plan 32)

Deleting an account ([account-deletion](account-deletion.md)) added two things to the session model.

### A recent sign-in, without a database read

`lat` — the original sign-in time, preserved across every rotation — used to be on the refresh token only. It is now on the access token too, so a sensitive action can require a *recent* sign-in from the session alone. A token minted before the change has no `lat` and counts as too old (fail closed).

To refresh it, the SPA sends the user through `GET /v1/auth/oidc/login?reauth=true`:

| | Ordinary sign-in | Re-authentication |
| --- | --- | --- |
| Needs a session | no | **yes** (401 without one) |
| IdP `prompt` | `select_account` (Entra) | **`login`** — the credentials are asked for again (generic OIDC also sends `max_age=600` and checks `auth_time`) |
| Flow state in Redis | `auth:oidc:flow:<state>` (+ `auth:oidc:park:` for "add account") | + `auth:oidc:reauth:<state>` = the session's user id |
| IdP | `?provider=` or the first listed | `?provider=`, else the IdP of the account's primary identity |
| Callback | resolves or creates the user by `(issuer, subject)` | the returned identity must open the session user's account — its primary or a linked method (`identity_owner_id`) — **before** the user table is touched; a mismatch neither switches nor creates an account |
| Lands on | `LOGIN_POST_REDIRECT` | the same, with `?reauth=done` (or `?reauth=failed&reason=…`, the old session untouched) |

A re-authentication may also name a **purpose** (`?purpose=secrets`, plan 46) and ask to end in a popup — see [§ Fresh sign-in for secrets](#fresh-sign-in-for-secrets-step-up).

### The `pdl` claim: a frozen session

While an account has an open `account_deletions` row, every session minted for it — at sign-in (`finalize_login`), refresh, and account switch, each reading the row it already has a database session for — carries `pdl: true`. On the hot path nothing new is read:

| Dependency | `pdl` session |
| --- | --- |
| `require_current_user`, `require_bound_user_id`, `validate_userId` | **403** *"Your account is scheduled for deletion."* |
| `require_current_user_even_if_pending`, `require_bound_user_id_even_if_pending`, `validate_userId_even_if_pending` | allowed — used only by the deletion's status and cancel, and the data export |
| `require_session` (`/session`, sign-out, account switching) | allowed — `/session` returns `pendingDeletion` so the SPA shows the pending screen |

Cancelling the deletion does not re-mint the session; the SPA calls `/session/refresh`, which re-reads the row and mints tokens without `pdl`.

## Fresh sign-in for secrets (step-up)

Plan 46 stores credentials users hand the platform (an MCP server's token, OAuth tokens; plan 47 adds model-provider keys) in the per-user secrets store ([secrets.md § The per-user secrets store](../architecture/secrets.md#the-per-user-secrets-store-plan-46)). Changing one — and even seeing its last four characters, dates and use counts — needs a **fresh Microsoft sign-in** in the last 10 minutes. A stolen session cookie or an XSS script can use the app as the user, but it cannot complete a Microsoft credential prompt, so it cannot add, replace or remove a secret silently. The fresh sign-in is the plan 32 re-authentication above with `purpose=secrets`; its callback mints a new session as usual and then grants **that new session** a window.

```mermaid
sequenceDiagram
    participant UI as agentic_ui (Plugins)
    participant P as popup (same origin)
    participant BR as dialogue_bridge
    participant R as Redis
    participant E as Microsoft Entra

    UI->>BR: a write that carries a secret
    BR-->>UI: 403 {"code":"step_up_required"}
    UI->>P: open /api/v1/auth/oidc/login?reauth=true&purpose=secrets&popup=1
    P->>BR: GET /oidc/login (session cookie)
    BR->>R: count the start (10 per user per hour)
    BR->>R: flow state + reauth intent + reauth_purpose {purpose, popup}
    BR-->>P: 302 to Entra (prompt=login)
    P->>E: credentials again
    E-->>P: 302 to /oidc/callback
    P->>BR: GET /oidc/callback
    BR->>BR: same identity as the session user? mint a new session (cookies)
    BR->>R: SET stepup:secrets:<sha256(new sid)> EX 600
    BR-->>P: 302 /step-up-done.html?ok=1&popup=1
    P-->>UI: postMessage to opener + BroadcastChannel("magenticx:popup")
    UI->>BR: the same write again (now inside the window)
```

| Key fact | Value / detail |
| --- | --- |
| Start | `GET /v1/auth/oidc/login?reauth=true&purpose=secrets[&popup=1]` (browser path `/api/v1/…`); needs a session like every re-authentication |
| `purpose` without `reauth=true` | 400 |
| Unknown `purpose` | 422 (the parameter accepts only `secrets`; `REAUTH_PURPOSES` in `core/auth/oidc.py`) |
| Start cap | `USER_SECRETS_STEP_UP_STARTS_PER_HOUR` (10) per user and hour → 429; counted in Redis (`stepup:starts:*`) and **fails open** like every rate limit (the start only sends the browser to Microsoft, the real gate). The general `auth_rate_limit` applies too |
| Purpose storage | `auth:oidc:reauth_purpose:<state>` = `{"purpose", "popup"}`, beside the plan 32 intent, single use (read and deleted at the callback). A Redis error or anything malformed reads as "no purpose" (`oidc_reauth_purpose_unavailable`), which can only withhold the window |
| The window | Redis `stepup:secrets:<sha256(session id)>`, TTL `USER_SECRETS_STEP_UP_WINDOW_SECONDS` (600, 60–3600). Granted to the session **just minted** — the one the browser now holds — never to the one that asked, and never a cookie flag or token claim the browser could set or replay. Another session, even the same user's in another browser, has none |
| Checked by | `require_secrets_window` (a dependency) and `has_secrets_window` (`engine/account/step_up.py`); **fails closed** — Redis down = no window (`step_up_window_unavailable`) |
| Refusal | `403 {"detail": {"code": "step_up_required", "message": "Please sign in again to manage your keys."}}`, logged `step_up_required`; a grant logs `step_up_granted` (session id hashed) |
| Grant failure | Redis down at the callback: the user is signed in again but lands on the failure page with `reason=unavailable` (`step_up_grant_failed`) |

**What needs the window** (the MCP routes are in [mcp-servers.md](mcp-servers.md)): adding a custom server with a token or custom header, replacing or clearing a key (`PATCH` with `authorization_token` / `custom_header`), removing a server that holds a secret, applying an `mcp.json` that adds, replaces or removes a key, and starting an OAuth connection. Reading the list or the JSON view never needs it, but outside the window a secret shows only "Saved" / "Not set" — no hint, dates or use counts. Switching a server on or off, Trusted, and accepting a tool change never need it.

### Fixed landings, no open redirect

The callback never takes a return address from the request. A fresh sign-in for secrets lands on one of:

| Case | Lands on |
| --- | --- |
| Popup, success | `/step-up-done.html?ok=1&popup=1` |
| Popup, failure | `/step-up-done.html?ok=0&reason=<code>&popup=1` |
| Full page (popups blocked), success | `/plugins?tab=installed&reauth=done` |
| Full page, failure | `/plugins?tab=installed&reauth=failed&reason=<code>` |

`<code>` is one of the callback's own refusal codes: `failed`, `denied`, `mismatch` (another Microsoft account than the session's), `conflict`, `disabled`, `unavailable` (the window could not be recorded). As with every re-authentication, a failure leaves the existing session untouched.

### The popup page and COOP

The app is served with `Cross-Origin-Opener-Policy: same-origin` (`agentic_ui/security-headers.conf`). Once a popup has been to Microsoft and back, the browser has severed the opener link: `window.opener` is null in the popup, and the opener's handle reports the popup `closed` while it is still open. So the end page cannot rely on the opener alone:

- `public/step-up-done.html` loads `step-up-done.js` (a file, not an inline script: the CSP allows scripts from this origin only). It posts `{type: "magenticx:step-up", ok}` to `window.opener` (our origin only) **and** on `BroadcastChannel("magenticx:popup")`, which reaches the app because it is keyed by origin, not by opener. Then a popup closes itself; a full-page sign-in (no opener, no `popup=1`) goes on to `/plugins?tab=installed&reauth=done|failed`.
- `shared/lib/popupAuth.ts` listens on both channels and checks every message (same origin, the expected `type`, its fields). There is no "popup closed" polling, because that signal lies after the first redirect; the wait ends with the answer, a Cancel, or 5 minutes.
- `shared/hooks/useStepUp.ts` wraps a write: it sends it and, on `403 step_up_required`, opens the popup, waits, and sends the same write once more (a second refusal is the caller's error). When the caller already knows the window is closed, the popup opens first, inside the click, because a popup opened after a request returns is often blocked. With popups blocked the whole page goes to the sign-in and comes back to `/plugins?tab=installed&reauth=done`.

The same COOP-proof pattern ends an MCP server's OAuth popup (`/mcp-oauth-done.html`, [mcp-servers.md § Phase 4](mcp-servers.md#phase-4--oauth)).

| Concept | File | What to look for |
| --- | --- | --- |
| Purpose + popup on the flow | [magenticx/dialogue_bridge/core/auth/oidc.py](../../magenticx/dialogue_bridge/core/auth/oidc.py) | `REAUTH_PURPOSES`, `ReauthPurpose`, `consume_reauth_purpose` |
| Start, callback, landings | [magenticx/dialogue_bridge/router/account/auth.py](../../magenticx/dialogue_bridge/router/account/auth.py) | `oidc_login` (`purpose`, `popup`), `_step_up_landing`, `grant_secrets_window` after `finalize_login` |
| The window | [magenticx/dialogue_bridge/engine/account/step_up.py](../../magenticx/dialogue_bridge/engine/account/step_up.py) | `StepUpStore` (`grant`, `has`, `allow_start`), `require_secrets_window`, `STEP_UP_REQUIRED` |
| Popup end page | [magenticx/agentic_ui/public/step-up-done.js](../../magenticx/agentic_ui/public/step-up-done.js) | opener message + BroadcastChannel, close or navigate |
| Popup plumbing | [magenticx/agentic_ui/src/shared/lib/popupAuth.ts](../../magenticx/agentic_ui/src/shared/lib/popupAuth.ts) | `POPUP_CHANNEL`, `POPUP_TIMEOUT_MS`, the message checks |
| The hand-off hook | [magenticx/agentic_ui/src/shared/hooks/useStepUp.ts](../../magenticx/agentic_ui/src/shared/hooks/useStepUp.ts) | `useStepUp` (`run`), the full-page return |
| Start URL | [magenticx/agentic_ui/src/shared/lib/api/auth.ts](../../magenticx/agentic_ui/src/shared/lib/api/auth.ts) | `secretsStepUpUrl` |
| Tests | [tests/dialogue_bridge/account/test_step_up.py](../../tests/dialogue_bridge/account/test_step_up.py) | the window, its expiry and its binding to the session |
