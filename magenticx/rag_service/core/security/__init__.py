"""Request trust and key custody — the security boundary.

``internal_trust`` gates internal callers via the trusted-proxy secret (the
rag_service only ever receives calls from the agents service), and ``kms``
unwraps the KMS-wrapped keys this service holds (plan 48). Mirrors
``dialogue_bridge/core/security`` so the security surface lives in the same
place in every service.

Import each name from its module (``from core.security.internal_trust import
...``). This package deliberately re-exports nothing: ``core.settings`` imports
``core.security.kms`` while it is still loading, and a barrel here would pull in
``internal_trust`` (which imports ``core.settings``) in the middle of that — an
import cycle.
"""
