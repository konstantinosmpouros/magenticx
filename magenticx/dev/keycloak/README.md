# Local Keycloak — several IdPs and linked sign-in methods

Proves the generic OIDC provider (plan 55, `core/vendors/identity/oidc.py`) and signing in with several
identity providers on a laptop with a real IdP: discovery, authorization code + PKCE, id_token validation,
the `(issuer, subject)` account, the group gate, and linking a second IdP to the same account.
Local development only; Dennis signs in with Entra alone.

Keycloak serves two realms, which the bridge sees as two separate IdPs next to Entra
(`IDENTITY_PROVIDERS=entra,keycloak,partner`, set by the override):

| | `keycloak` | `partner` |
| --- | --- | --- |
| Button | Keycloak | Partner SSO |
| Issuer | `https://keycloak.localhost:18443/realms/magenticx` | `https://keycloak.localhost:18443/realms/partner` |
| Env | `OIDC_KEYCLOAK_*` | `OIDC_PARTNER_*` |
| Users | `kc-tester` (group `magenticx-users`, allowed), `kc-outsider` (group `outsiders`, refused) | `pt-tester` (group `magenticx-users`, allowed) — the identity to link |
| Client secret | `.local/client_secret` | `.local/partner_client_secret` |

| Piece | Value |
| --- | --- |
| Client | `magenticx-bridge` in each realm, confidential, PKCE S256, a `groups` claim in the id_token |
| Network | The browser reaches Keycloak on 127.0.0.1, the bridge through a network alias on `frontend`, so both see the same `iss` |
| TLS | A throwaway CA from `setup.py`; the bridge trusts it through `SSL_CERT_FILE` (public CAs + this one) |
| Entra | Stays first in the list, so the `ENTRA_*` values in `magenticx/.env` must be set (every listed IdP is required at boot) |

## Run

From the repo root:

```bash
.venv/dialogue_bridge/Scripts/python magenticx/dev/keycloak/setup.py   # once; writes .local/ (gitignored)
docker-compose -p magenticx -f magenticx/docker-compose.yaml \
  -f magenticx/dev/keycloak/docker-compose.keycloak.yaml up -d --no-deps keycloak dialogue_bridge
```

Open `http://localhost:8050`: the login page shows three buttons (Microsoft, Keycloak, Partner SSO). The
passwords are in `.local/users.json`; the Keycloak admin console (`https://keycloak.localhost:18443/admin`)
uses `.local/keycloak.env`. The browser warns about the certificate once (or import `.local/ca.pem`).

What to expect: `kc-tester` → a new account and the welcome, then `/` on every later sign-in;
`kc-outsider` → `/login?sso=denied` and no session.

## Link a second sign-in method

1. Sign in with **Keycloak** as `kc-tester`.
2. Settings → **Security** → *Sign-in methods* → **Link Partner SSO**, and sign in as `pt-tester`.
3. You land on `/?link=done` (Settings → Security opens with a toast); the session is unchanged, and the
   list now shows Partner SSO under the Keycloak method.
4. In a fresh browser (or a private window), sign in with **Partner SSO** as `pt-tester`: it opens the same
   `kc-tester` account.

**Remove** in the list deletes the link; the Keycloak method is the account's own (*Primary*) and cannot be
removed. To see a refusal: with no link in place, sign in with Partner SSO in a fresh browser (it creates
`pt-tester`'s own account), then link Partner SSO from `kc-tester` → `/?link=failed&reason=in_use` — an
identity that already opens another account is never moved or merged.

## Back to Entra

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --no-deps dialogue_bridge
docker-compose -p magenticx -f magenticx/docker-compose.yaml \
  -f magenticx/dev/keycloak/docker-compose.keycloak.yaml rm -sf keycloak
```
