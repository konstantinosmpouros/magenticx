"""Identity providers: who a sign-in is, from the IdPs ``IDENTITY_PROVIDERS`` lists.

``base`` is the ``IdentityProvider`` interface and the shared group check;
``entra`` (Microsoft Entra ID through MSAL) and ``oidc`` (any standard OpenID
Connect provider: Okta, Keycloak, Auth0, Google, …) are the backends;
``factory`` builds the listed ones. The browser flow around them (single-use state, browser
binding, re-authentication and add-account intents) is vendor-neutral and lives
in ``core.auth.oidc``. Imports only here.
"""
