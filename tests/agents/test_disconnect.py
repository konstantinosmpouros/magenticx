"""Work is stopped when the caller of its request hangs up, also behind a ``BaseHTTPMiddleware``."""
import asyncio

from fastapi import FastAPI, Request
from starlette.middleware.base import BaseHTTPMiddleware

from core.http.disconnect import while_connected


async def _call(*, hang_up: bool) -> tuple[list[str], int]:
    """One POST through a real app; what its work went through and the status it answered."""
    app, seen, started = FastAPI(), [], asyncio.Event()

    async def passthrough(request, call_next):
        return await call_next(request)

    app.add_middleware(BaseHTTPMiddleware, dispatch=passthrough)

    async def work() -> str:
        started.set()
        try:
            await asyncio.sleep(5 if hang_up else 0)
        except asyncio.CancelledError:
            seen.append("stopped")
            raise
        seen.append("finished")
        return "done"

    @app.post("/work")
    async def route(payload: dict, request: Request):
        return await while_connected(request, work())

    body = [{"type": "http.request", "body": b"{}", "more_body": False}]
    statuses: list[int] = []

    async def receive():
        if body:
            return body.pop()
        await started.wait()
        if not hang_up:
            await asyncio.Event().wait()
        return {"type": "http.disconnect"}

    async def send(message):
        if message["type"] == "http.response.start":
            statuses.append(message["status"])

    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "path": "/work",
             "raw_path": b"/work", "root_path": "", "scheme": "http", "query_string": b"",
             "headers": [(b"content-type", b"application/json")], "client": ("t", 1), "server": ("t", 80)}
    async with asyncio.timeout(2):
        await app(scope, receive, send)
    return seen, statuses[0] if statuses else 0


async def test_the_work_stops_when_the_caller_hangs_up():
    seen, status = await _call(hang_up=True)
    assert seen == ["stopped"] and status in (0, 499)


async def test_the_work_finishes_while_the_caller_waits():
    assert await _call(hang_up=False) == (["finished"], 200)
