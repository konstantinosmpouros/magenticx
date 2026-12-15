"""Outbound HTTP to the bridge's internal peers — the pooled agents-service client.

``peers`` owns the one long-lived, connection-pooled ``httpx.AsyncClient`` the
bridge uses for every call to the agents service, opened and closed by the app
lifespan in ``main.py``.

Import each name from its module (``from core.http.peers import peer_client``);
this package re-exports nothing, so a test that monkeypatches a module object
patches the module that uses it.
"""
