"""Request trust, outbound TLS and key custody — the security boundary.

``internal_trust`` gates internal callers (the trusted-proxy secret), resolves
the real client IP behind the proxy chain, and builds the headers for outbound
internal calls; ``tls`` supplies the httpx SSLContext for outbound mTLS;
``kms`` unwraps the KMS-wrapped keys at boot (plan 48).

The package re-exports nothing: import each name from the module that defines
it. ``core.settings`` imports ``core.security.kms``, which runs this file
first, and ``internal_trust`` / ``tls`` import ``core.settings`` — so a
re-export here would be an import cycle at boot.
"""
