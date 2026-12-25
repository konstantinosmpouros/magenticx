# Cloud sign-in and Azure Key Vault, locally

Try the bridge against the cloud services the self-hosted IdPs in [`../idp`](../idp/README.md)
cannot stand in for: **Google**, **AWS** (Cognito), **Oracle** (OCI Identity Domains) and
**Azure Key Vault** (session signing + key wrapping). Each needs your own account; nothing
here creates one.

Every value below goes in `magenticx/.env` (gitignored). Never paste a secret into a chat
or a file under git. The redirect URI to register everywhere is
`http://localhost:8050/api/v1/auth/oidc/callback`.

## Google

1. [Google Cloud console](https://console.cloud.google.com) → a new project → **Google Auth
   Platform** → *Get started*: app name `mAgenticX`, audience **External**, your email.
2. **Audience** → *Test users* → add your Google address (the app stays in *Testing*).
3. **Clients** → *Create client* → **Web application** → *Authorized redirect URIs*: the URI above.
4. In `.env`:

   ```dotenv
   OIDC_GOOGLE_CLIENT_ID=<client id>
   OIDC_GOOGLE_CLIENT_SECRET=<client secret>
   OIDC_GOOGLE_ALLOWED_EMAILS=<you@gmail.com>   # or @yourcompany.com
   ```

Google sends no groups, so access is by **verified** email or `@domain`. It rejects
`prompt=login`, so a re-authentication sends `max_age` alone (`OIDC_GOOGLE_REAUTH_PROMPT=omit`).

This client is for signing in to mAgenticX. The Gmail, Drive and Calendar connectors use another
one, `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` ([connectors.md](../../docs/flows/connectors.md#setting-up-the-google-app)).

## AWS (Cognito)

1. AWS console → **Cognito** → *Create user pool* → **Traditional web application**, sign-in with
   **email**, return URL: the URI above. Keep the default **Essentials** plan (free up to 10k users;
   it is what honours `prompt=login`).
2. The app client → **Login pages** → *Edit*: scopes `openid`, `email`, `profile`.
3. **Groups** → create `magenticx-users`. **Users** → create yourself, add to the group. A second
   user outside the group proves the refusal.
4. In `.env` (region and pool id are on the pool's overview):

   ```dotenv
   OIDC_AWS_ISSUER=https://cognito-idp.<region>.amazonaws.com/<user pool id>
   OIDC_AWS_CLIENT_ID=<app client id>
   OIDC_AWS_CLIENT_SECRET=<app client secret>
   ```

## Oracle (OCI Identity Domains)

1. OCI console → **Identity & Security → Domains** → your domain (e.g. *Default*) →
   **Integrated applications** → *Add application* → **Confidential Application**, name `mAgenticX`.
2. **OAuth configuration** → *Configure this application as a client now*: grant types
   **Authorization code** and **Refresh token**, redirect URLs the URI above and
   `https://agents.magenticx.com/api/v1/auth/oidc/callback`, tick **Allow non-HTTPS URLs**
   (for localhost). As **post-logout redirect URLs** add
   `http://localhost:8050/api/v1/auth/oidc/signed-out` and
   `https://agents.magenticx.com/api/v1/auth/oidc/signed-out`: without them "Another account" ends
   on an Oracle error page. Submit, then **Actions → Activate**.
3. The domain → **Settings → Domain settings** → tick **Configure client access** (*Access signing
   certificate*): without it the domain's public keys need a login and no token can be verified.
4. The app → **Edit application** → tick **Enforce grants as authorization**, then
   **Users** → *Assign users* → the people who may sign in. Oracle then issues tokens only to
   them, and the bridge trusts that (`OIDC_ORACLE_ACCESS_BY_IDP=true`): no email list.
5. In `.env` (the domain URL is on the domain's overview, without `:443`):

   ```dotenv
   OIDC_ORACLE_DOMAIN_URL=https://idcs-<id>.identity.oraclecloud.com
   OIDC_ORACLE_CLIENT_ID=<client id>
   OIDC_ORACLE_CLIENT_SECRET=<client secret>
   # Asks "Which account?" when one is already open at Oracle. Registered in step 2.
   OIDC_ORACLE_POST_LOGOUT_REDIRECT_URI=http://localhost:8050/api/v1/auth/oidc/signed-out
   IDENTITY_PROVIDERS=entra,oracle
   ```

Oracle needs no override: the main local compose passes these values, so a plain
`docker-compose … up -d --build --no-deps dialogue_bridge` keeps the button.

Every domain names the one issuer `https://identity.oraclecloud.com/` and serves discovery on its
own host, hence `OIDC_ORACLE_DISCOVERY_URL`. The bridge refuses two IdPs with the same issuer.

## Start the bridge with Google or AWS

List only the IdPs you have set up; a listed IdP without its values stops the bridge from booting.

```bash
IDENTITY_PROVIDERS=entra,oracle,google,aws docker-compose -p magenticx \
  -f magenticx/docker-compose.yaml -f dev/cloud/docker-compose.cloud.yaml \
  up -d --no-deps dialogue_bridge
```

## Azure Key Vault

Needs an Azure subscription in your Entra tenant. There is one vault and one Entra application,
the same one people sign in with: no separate dev copies.

1. Portal → **Key vaults** → *Create*: permission model **Azure RBAC**, and under *Networking* only the
   addresses that need it. Premium keeps the keys in an HSM ($1 a month for each key used in the
   last 30 days); Standard costs cents. Give yourself **Key Vault Crypto Officer** on it (to create keys).
2. **Keys** → *Generate*, RSA 2048: `magenticx-session-signing`, `magenticx-bridge`,
   `magenticx-agent-runtime`, `magenticx-log-redaction` and `magenticx-user-secrets`. Open each key's current version and copy its **Key Identifier** (the URL that
   ends in the version).
3. The vault → **Access control (IAM)** → *Add role assignment* → **Key Vault Crypto User** →
   the sign-in application (`ENTRA_CLIENT_ID`).
4. In `.env`, beside the `ENTRA_*` values that are already there:

   ```dotenv
   AZURE_SIGNING_KEY_ID=https://<vault>.vault.azure.net/keys/magenticx-session-signing/<version>
   AZURE_BRIDGE_KEY_ID=https://<vault>.vault.azure.net/keys/magenticx-bridge/<version>
   AZURE_AGENT_RUNTIME_KEY_ID=https://<vault>.vault.azure.net/keys/magenticx-agent-runtime/<version>
   AZURE_LOG_REDACTION_KEY_ID=https://<vault>.vault.azure.net/keys/magenticx-log-redaction/<version>
   AZURE_USER_SECRETS_KEY_ID=https://<vault>.vault.azure.net/keys/magenticx-user-secrets/<version>
   ```

5. Check the vault and write the local files (public key, wrapped boot keys):

   ```bash
   PYTHONPATH=magenticx/dialogue_bridge .venv/dialogue_bridge/Scripts/python dev/cloud/azure_kv.py
   ```

6. Start the app on it; every login is then signed in the vault:

   ```bash
   docker-compose -p magenticx --env-file magenticx/.env --env-file dev/cloud/.local/azure.env \
     -f magenticx/docker-compose.yaml -f dev/cloud/docker-compose.azure-kv.yaml \
     up -d --no-deps rag_service agents dialogue_bridge
   ```

   Both `--env-file` flags are needed: the second adds the vault-wrapped boot keys,
   and naming any env file stops compose from reading `magenticx/.env` by itself.

While the app runs on the vault, provider keys saved before do not open (they were wrapped
by `KMS_DEV_KEY`). Start it without the override and they work again.

**One key service at a time.** The same holds between Oracle and Azure: the code runs on either by
configuration, but what one wrapped the other cannot open. Moving a deployment that has data means
wrapping its boot keys with the new vendor (`LANGGRAPH_AES_KEY` with the same value) and moving the
stored user secrets once, which nothing does yet; without that people save their keys again.

**Oracle KMS from a laptop** is refused by design: every policy there admits only Dennis' address
(network source `DenisEgress`), and the principals' API keys live only on Dennis.

## Status

| Service | Status |
| --- | --- |
| Google | Set up here, not yet run end to end |
| AWS Cognito | Set up here, not yet run end to end |
| OCI Identity Domains | ✅ 2026-12-21: sign-in for two users, linking to a Microsoft account (Free domain *Default*, app `mAgenticX`). Email comes from UserInfo: the id_token has none |
| Azure Key Vault | ✅ 2026-12-21: signing (sessions and refresh tokens, kid 100, RS256 verified with the vault's public key), boot unwrap of `SESSION_TOKEN_SECRET`, refresh, logout — Keycloak login on a Standard vault (North Europe; West Europe takes no new customers). Parked tokens and saved provider keys: their data keys wrapped and opened by the vault, another user's open refused. The vault and application of that run were replaced on 2026-12-24 by the real ones; on those, all five keys sign or wrap, and the bridge, agents and rag_service boot on them (a real login was not repeated) |
