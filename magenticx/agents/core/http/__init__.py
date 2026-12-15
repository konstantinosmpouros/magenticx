"""Outbound HTTP to this service's internal peers.

``peers`` keeps one pooled, mTLS ``httpx.AsyncClient`` per internal peer (the
dialogue bridge and the sandbox runner), opened and closed by the lifespan, so
a call reuses a warm connection instead of paying a new TCP + TLS handshake.
"""
