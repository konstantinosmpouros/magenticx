# Local Keycloak — sign in through the generic OIDC provider

Proves `IDENTITY_PROVIDER=oidc` (plan 55, `core/vendors/identity/oidc.py`) on a laptop with a real IdP:
discovery, authorization code + PKCE, id_token validation, the `(issuer, subject)` account and the group gate.
Local development only; Dennis signs in with Entra.

| Piece | Value |
| --- | --- |
| Issuer | `https://keycloak.localhost:18443/realms/magenticx` — the browser reaches it on 127.0.0.1, the bridge through a network alias on `frontend`, so both see the same `iss` |
| Client | `magenticx-bridge`, confidential, PKCE S256, a `groups` claim in the id_token |
| Users | `kc-tester` (group `magenticx-users`, allowed) and `kc-outsider` (group `outsiders`, refused) |
| TLS | A throwaway CA from `setup.py`; the bridge trusts it through `SSL_CERT_FILE` (public CAs + this one) |

## Run

From the repo root:

```bash
.venv/dialogue_bridge/Scripts/python magenticx/dev/keycloak/setup.py   # once; writes .local/ (gitignored)
docker-compose -p magenticx -f magenticx/docker-compose.yaml \
  -f magenticx/dev/keycloak/docker-compose.keycloak.yaml up -d --no-deps keycloak dialogue_bridge
```

Open `http://localhost:8050` and sign in. The passwords are in `.local/users.json`; the Keycloak admin
console (`https://keycloak.localhost:18443/admin`) uses `.local/keycloak.env`. The browser warns about the
certificate once (or import `.local/ca.pem`).

What to expect: `kc-tester` → a new account and the welcome, then `/` on every later sign-in;
`kc-outsider` → `/login?sso=denied` and no session.

## Back to Entra

```bash
docker-compose -p magenticx -f magenticx/docker-compose.yaml up -d --no-deps dialogue_bridge
docker-compose -p magenticx -f magenticx/docker-compose.yaml \
  -f magenticx/dev/keycloak/docker-compose.keycloak.yaml rm -sf keycloak
```
