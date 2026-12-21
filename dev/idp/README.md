# Local identity providers — several IdPs and linked sign-in methods

Real self-hosted IdPs on a laptop, to prove the generic OIDC provider (plan 55,
`core/vendors/identity/oidc.py`) end to end: discovery, authorization code + PKCE, id_token
validation, the `(issuer, subject)` account, the group gate, re-authentication and linking a
second IdP to the same account. Local development only; Dennis signs in with Entra alone.

Each IdP is a compose profile of `docker-compose.idp.yaml`. Each one serves https on its own
port under one throwaway CA. The browser reaches `https://<idp>.localhost:<port>` on 127.0.0.1;
the bridge reaches the same name through a network alias on `frontend`, so both see the same
`iss`. The bridge trusts the CA through `SSL_CERT_FILE` (the public CAs plus this one).

| Profile | Bridge id(s) | Issuer | Test users (allowed / refused) | Set up by |
| --- | --- | --- | --- | --- |
| `keycloak` | `keycloak` | `https://keycloak.localhost:18443/realms/magenticx` | `kc-tester` / `kc-outsider` | `setup.py` (realm import) |
| `authentik` | `authentik` | `https://authentik.localhost:19443/application/o/magenticx/` | `ak-tester` / `ak-outsider` | `setup.py` (blueprint) |
| `zitadel` | `zitadel` | `https://zitadel.localhost:20443` | `zt-tester` / `zt-outsider` | `provision.py zitadel` (its API) |
| `authelia` | `authelia` | `https://authelia.localhost:21443` | `au-tester` / `au-outsider` | `setup.py` (config + users file) |

Allowed users are in the group (or Zitadel role) `magenticx-users`; outsiders are in
`outsiders`, so it is the bridge's group gate that refuses them. Passwords are in
`.local/users.json`. `.local/` is gitignored, and nothing secret is printed.

## Run

From the repo root (`.venv/dialogue_bridge` has the two packages `setup.py` needs):

```bash
.venv/dialogue_bridge/Scripts/python dev/idp/setup.py    # keeps what it already wrote; --rotate starts over
export COMPOSE_PROFILES=keycloak,authentik,zitadel,authelia   # the IdPs you want
C="docker-compose -p magenticx -f magenticx/docker-compose.yaml -f dev/idp/docker-compose.idp.yaml"
$C up -d --no-deps keycloak authentik_postgres authentik_server authentik_worker authentik \
  zitadel_postgres zitadel authelia
.venv/dialogue_bridge/Scripts/python dev/idp/provision.py zitadel   # once it is up
DEV_IDPS=entra,keycloak,authentik,zitadel,authelia $C up -d --no-deps dialogue_bridge
```

`DEV_IDPS` becomes `IDENTITY_PROVIDERS`: list only the IdPs you started. Entra stays first, so
the `ENTRA_*` values in `magenticx/.env` must be set (every listed IdP is required at boot).
Open `http://localhost:8050`: the login page offers one button per IdP, each with its own mark. The browser warns about
the certificate once per host (or import `.local/ca.pem`).

## What was checked (2026-12-21)

These are the supported IdPs. Kanidm 1.7 was tried too and dropped: its id_token has no
`auth_time`, so a link and a re-authentication are refused (fail closed).

Per IdP: link it from `kc-tester`'s account, sign in through the linked method (same account),
unlink, sign in again (a new account), re-authenticate, log out, and an outsider refused.

| IdP | Result | Notes |
| --- | --- | --- |
| Keycloak 26.4 | ✅ all | |
| Authentik 2025.10 | ✅ all | Needs an RS256 signing key (else HS256, refused). Its email mapping says `email_verified=false`; the blueprint adds one that vouches for these dev users |
| Zitadel 3.4.2 | ✅ all | Roles arrive as an object (`urn:zitadel:iam:org:project:roles`), read by its keys |
| Authelia 4.39 | ✅ all | Needs a claims policy (email, groups in the id_token). A forced login asks for the password again and shows a consent page |

## Sharp edges

- **Keycloak's realm import runs only once.** Its data lives in the container, so recreate it
  after changing users or secrets. `setup.py` keeps existing secrets, so a plain rerun is safe.
- **Zitadel generates its client** at provisioning. `provision.py` writes the client
  id to `.local/bridge.env` (the bridge's `env_file`) and the secret next to the IdP's files.
  Delete `.local/<idp>/provisioned.json` and the IdP's volume to provision again.
- **Forced login**: the bridge sends `prompt=login&max_age=600` and checks `auth_time` itself.
  It does not send `max_age=0`, because Authelia never treats a confirmed password as fresh
  enough for it and loops.

## Back to Entra

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --no-deps dialogue_bridge
COMPOSE_PROFILES=keycloak,authentik,zitadel,authelia \
docker-compose -p magenticx -f magenticx/docker-compose.yaml -f dev/idp/docker-compose.idp.yaml \
  rm -sf keycloak authentik_postgres authentik_server authentik_worker authentik \
  zitadel_postgres zitadel authelia
```

Always name the services: `rm -sf` with none stops the whole `magenticx` stack.

The IdPs' volumes (`magenticx_authentik_db`, `magenticx_zitadel_db`, `magenticx_authelia_data`)
keep their state until you remove them.
