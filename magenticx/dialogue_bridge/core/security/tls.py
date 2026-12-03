"""Shared internal TLS for the bridge's outbound HTTPS calls (mTLS to agents).

Every internal call passes ``verify=get_httpx_verify()``: in production one
``ssl.SSLContext`` that trusts the internal CA (server verification with
hostname checking) **and** presents this service's client certificate, so the
peer (``agents``, running ``--ssl-cert-reqs CERT_REQUIRED``) can authenticate
the bridge. The certificate is only sent when the peer asks for it during the
handshake, so the context is harmless towards peers that don't.

**Why a context and not ``verify=<ca path>`` + ``cert=(cert, key)``:** httpx
0.28 builds its context from a ``verify`` path alone and silently drops
``cert=``. On that pair the bridge presented no certificate, and agents hung up
on every call (``RemoteProtocolError: Server disconnected without sending a
response``): skills, catalog, tools, workflows, runs. A certificate loaded into
the context works on every httpx version. The agents service builds its
context the same way (``agents/core/security/tls.py``).

In local dev the TLS paths are unset and ``get_httpx_verify`` returns ``True``
(system trust, no client certificate), httpx's default.
"""
from __future__ import annotations

import ssl
from functools import lru_cache

from core.settings import settings


@lru_cache(maxsize=1)
def _internal_ssl_context() -> ssl.SSLContext | None:
    """The internal CA trust plus this service's client certificate, built once.

    ``None`` without a CA (local dev). Cached because loading the CA and the
    certificate chain is not free and the material is fixed for the process
    (a rotated certificate means a restarted container); callers open a fresh
    httpx client per call.
    """
    ca = settings.tls.ca_cert_path
    if not ca:
        return None
    # SERVER_AUTH: check_hostname=True, verify_mode=CERT_REQUIRED, the CA loaded.
    ctx = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile=ca)
    cert_field = settings.tls.client_cert_path
    key_field = settings.tls.client_key_path
    cert = cert_field.get_secret_value() if cert_field is not None else None
    key = key_field.get_secret_value() if key_field is not None else None
    if cert and key:
        ctx.load_cert_chain(certfile=cert, keyfile=key)
    return ctx


def get_httpx_verify() -> ssl.SSLContext | bool:
    """The httpx ``verify=`` value: the internal context in production, ``True`` in local dev."""
    ctx = _internal_ssl_context()
    return ctx if ctx is not None else True


__all__ = ["get_httpx_verify"]
