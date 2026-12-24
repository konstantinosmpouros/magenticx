"""Authentication: session lifecycle, JWT issuance and signing, the sign-in flow.

``session`` owns the cookies and the auth dependencies, ``tokens`` the JWTs,
``signing`` the session-token keyring, ``parked`` the other accounts of a
browser, and ``oidc`` the sign-in flow: the only way in, the same for whichever
identity provider is configured. ``app_sign_in`` is its mobile-app ending. The
vendors behind signing and identity live in ``core.vendors``.

Import each name from its module; this package re-exports nothing.
"""
