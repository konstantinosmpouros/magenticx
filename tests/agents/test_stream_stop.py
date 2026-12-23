"""Stop reaches the agent: when the bridge closes a run's stream, the work behind it ends.

It runs on the real server, because the break was between two pinned packages: uvicorn
0.32.0 announces ASGI 2.4 (a send to a client that left raises) without doing so, and
Starlette then no longer looks for the disconnect. A stopped answer was written to its
end, beside the next one, on the same checkpoint thread.
"""

from __future__ import annotations

import asyncio

import httpx
import pytest
import uvicorn
from fastapi import FastAPI
from fastapi.responses import StreamingResponse

from core.logging.middleware import RequestLoggingMiddleware
from harness.agui.keepalive import with_keepalive

pytestmark = pytest.mark.asyncio


async def test_a_reader_that_leaves_ends_the_work_behind_the_stream():
    outcome: asyncio.Future[str] = asyncio.get_running_loop().create_future()
    app = FastAPI()
    # As the service has it: the response passes through this middleware.
    app.add_middleware(RequestLoggingMiddleware)

    @app.post("/stream")
    async def stream() -> StreamingResponse:
        async def answer():
            try:
                for _ in range(40):
                    yield b"data: a word\n\n"
                    await asyncio.sleep(0.05)
                outcome.set_result("written to the end")
            except asyncio.CancelledError:
                outcome.set_result("stopped")
                raise

        return StreamingResponse(with_keepalive(answer()), media_type="text/event-stream")

    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_config=None, lifespan="off"))
    serving = asyncio.create_task(server.serve())
    try:
        async with asyncio.timeout(10):
            while not server.started:
                await asyncio.sleep(0.01)
        port = server.servers[0].sockets[0].getsockname()[1]
        first = asyncio.Event()

        async def read(client: httpx.AsyncClient) -> None:
            async with client.stream("POST", f"http://127.0.0.1:{port}/stream") as response:
                async for _ in response.aiter_bytes():
                    first.set()

        # The bridge's way: one client for all runs, and a stop cancels the task that reads.
        async with httpx.AsyncClient(trust_env=False) as client:
            reading = asyncio.create_task(read(client))
            await asyncio.wait_for(first.wait(), timeout=10)
            reading.cancel()
            await asyncio.gather(reading, return_exceptions=True)
            assert await asyncio.wait_for(outcome, timeout=10) == "stopped"
    finally:
        server.should_exit = True
        await asyncio.wait_for(serving, timeout=10)
