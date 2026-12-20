"""Request trust and outbound TLS — the security boundary.

``internal_trust`` gates internal callers (the trusted-proxy secret), resolves
the real client IP behind the proxy chain, and builds the headers for outbound
internal calls; ``tls`` supplies the httpx SSLContext for outbound mTLS;
``mcp_egress`` is the client through the egress proxy. Key custody (the boot
unwrap of the wrapped keys, plan 48) lives in ``core.vendors.keys``.

The package re-exports nothing: import each name from the module that defines
it. ``internal_trust`` / ``tls`` import ``core.settings``, so a re-export here
would tie every importer to settings.
"""
