"""Stop work whose caller has gone.

A server finishes a plain request even after its caller hung up, and a model
call nobody will read still costs. :func:`while_connected` ties the two: the
browser drops its request, this drops the one to the agents service, and that
one drops the provider's.
"""
import asyncio
from collections.abc import Coroutine
from typing import Any, TypeVar

from fastapi import HTTPException, Request

T = TypeVar("T")

#: nginx's own status for it. Nobody reads the answer; the access log does.
CLIENT_CLOSED_REQUEST = 499


async def _hung_up(request: Request) -> None:
    """Return once the caller is gone.

    Waits on ``receive`` itself: ``Request.is_disconnected`` never sees it
    behind a ``BaseHTTPMiddleware``. The body must have been read already.
    """
    while (await request.receive())["type"] != "http.disconnect":
        pass


async def while_connected(request: Request, work: Coroutine[Any, Any, T]) -> T:
    """The result of ``work``, cancelled the moment the caller of ``request`` hangs up."""
    call = asyncio.ensure_future(work)
    gone = asyncio.ensure_future(_hung_up(request))
    try:
        await asyncio.wait({call, gone}, return_when=asyncio.FIRST_COMPLETED)
        if not call.done():
            raise HTTPException(status_code=CLIENT_CLOSED_REQUEST, detail="The caller hung up.")
        return call.result()
    finally:
        call.cancel()
        gone.cancel()
        await asyncio.gather(call, gone, return_exceptions=True)
