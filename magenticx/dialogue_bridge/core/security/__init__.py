"""Request trust, throttling and transport verification — the security boundary.

``internal_trust`` gates internal callers and resolves the real client IP,
``rate_limit`` throttles abuse, and ``tls`` supplies the httpx verify/cert pair
for outbound mTLS. Key custody (wrap, unwrap, data keys) lives with the other
vendor-backed capabilities in ``core.vendors.keys``.

Import each name from its module (``from core.security.tls import ...``). This
package deliberately re-exports nothing: ``internal_trust`` and ``tls`` import
``core.settings``, so a barrel here would tie every importer to settings.
"""
