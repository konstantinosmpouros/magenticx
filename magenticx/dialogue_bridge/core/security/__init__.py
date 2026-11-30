"""Request trust, throttling, transport verification and key custody — the security boundary.

``internal_trust`` gates internal callers and resolves the real client IP,
``rate_limit`` throttles abuse, ``tls`` supplies the httpx verify/cert pair for
outbound mTLS, and ``kms`` unwraps keys and envelopes data with OCI KMS.

Import each name from its module (``from core.security.tls import ...``). This
package deliberately re-exports nothing: ``core.settings`` imports
``core.security.kms`` while it is still loading, and a barrel here would pull in
``internal_trust`` (which imports ``core.settings``) in the middle of that — an
import cycle.
"""
