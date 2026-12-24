"""Request trust — the security boundary.

``internal_trust`` gates internal callers by ``INTERNAL_SERVICE_SECRET`` (only
the stack's own services may call this one). ``provider_credentials`` reads the
caller's model key from its request header. Key custody (the boot unwrap of the
wrapped log-redaction key, plan 48) lives in ``core.vendors.keys``, the same
package in every service.

Import each name from its module (``from core.security.internal_trust import
...``). This package deliberately re-exports nothing: ``internal_trust``
imports ``core.settings``, so a barrel here would tie every importer to settings.
"""
