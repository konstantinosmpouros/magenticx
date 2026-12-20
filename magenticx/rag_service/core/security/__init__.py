"""Request trust — the security boundary.

``internal_trust`` gates internal callers via the trusted-proxy secret (the
rag_service only ever receives calls from the agents service). Key custody (the
boot unwrap of the wrapped log-redaction key, plan 48) lives in
``core.vendors.keys``, the same package in every service.

Import each name from its module (``from core.security.internal_trust import
...``). This package deliberately re-exports nothing: ``internal_trust``
imports ``core.settings``, so a barrel here would tie every importer to settings.
"""
