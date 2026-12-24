"""Per-run append-only event log backed by Redis Streams.

Each inference run gets its own stream at ``inference:run:{run_id}:events``.
Entries store a single ``payload`` field holding the JSON-serialized frame —
one ``events`` delta frame per upstream SSE chunk, plus the terminal frame.
The stream is capped at a configurable MAXLEN (default 20000) and a size
(``REDIS_STREAM_MAX_BYTES``, default 8 MiB), and gets an
EXPIRE applied once the run reaches a terminal state, so reconnecting
clients within the TTL window can still replay missed events from any
``since`` cursor.

Workflow runs (plan 38) use a second instance of the same log under their own
key prefix (``workflow:run:{run_id}:events``) for their live fan-out.
"""

from __future__ import annotations

import json
from typing import Any, AsyncIterator, Awaitable, Callable

from core.cache import LazyRedisStreams
from core.cache.stream_budget import StreamByteBudget
from core.settings import settings
from core.logging import get_logger


logger = get_logger(__name__)


_INFERENCE_KEY_PREFIX = "inference:run"


def _stream_key(run_id: str, prefix: str = _INFERENCE_KEY_PREFIX) -> str:
    return f"{prefix}:{run_id}:events"


class RedisEventLog(LazyRedisStreams):
    """Thin wrapper over Redis Streams for inference run events.

    Two clients per process (:class:`~core.cache.client.LazyRedisStreams`): a
    stuck server fails a publish fast instead of stalling the run, while the
    live tail may sit in ``XREAD`` for its whole block time.
    """

    def __init__(self, key_prefix: str = _INFERENCE_KEY_PREFIX) -> None:
        super().__init__()
        self._key_prefix = key_prefix
        self._budget = StreamByteBudget()

    async def append(self, run_id: str, event: dict[str, Any]) -> str:
        """Append an event to the run's stream. Returns the Redis entry ID
        (e.g. ``"1717276800123-0"``) which clients use as the ``seq`` cursor
        for resume on reconnect.
        """
        client = await self._get_client()
        payload = json.dumps(event, ensure_ascii=False)
        key = _stream_key(run_id, self._key_prefix)
        maxlen = self._budget.admit(
            key,
            len(payload.encode("utf-8")),
            max_entries=settings.redis.stream_maxlen,
            max_bytes=settings.redis.stream_max_bytes,
        )
        entry_id = await client.xadd(
            key,
            {"payload": payload},
            maxlen=maxlen,
            approximate=True,
        )
        return entry_id

    async def read_since(
        self,
        run_id: str,
        since: str | None,
        *,
        terminal_statuses: set[str],
        on_idle: Callable[[], Awaitable[bool]] | None = None,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        """Yield ``(entry_id, event)`` pairs from the run's stream.

        - ``since`` is the last-seen entry ID. ``None`` or empty starts from
          the beginning of the stream (replay full backlog).
        - Blocks on ``XREAD BLOCK`` waiting for new events. Returns when a
          terminal event is seen (status in ``terminal_statuses``) or when
          ``on_idle`` returns True after an XREAD timeout — the escape hatch
          for a run that went terminal without its terminal frame reaching
          this consumer (publish racing the subscribe, trimmed stream).
          Without it the loop blocks forever.
        """
        client = await self._get_reader()
        key = _stream_key(run_id, self._key_prefix)
        cursor = since if since else "0"
        while True:
            result = await client.xread(
                {key: cursor},
                count=100,
                block=settings.redis.read_block_ms,
            )
            if not result:
                # XREAD timed out without new events; loop and check on_idle.
                if on_idle is not None and await on_idle():
                    return
                continue
            for _stream_name, entries in result:
                for entry_id, fields in entries:
                    # Stream entries decode to str when the client is built with
                    # decode_responses=True (production — see core.cache.client)
                    # but come back as bytes otherwise. Coerce both the entry id
                    # and the payload field name so a bytes-returning client can
                    # never miss the "payload" key and silently skip every event:
                    # that would strand this live-tail loop, blocking forever on a
                    # stream that already holds its terminal frame. (fakeredis
                    # ignores decode_responses for XREAD, which is exactly this
                    # case in the test suite.)
                    if isinstance(entry_id, bytes):
                        entry_id = entry_id.decode()
                    payload_raw = fields.get("payload") or fields.get(b"payload")
                    if not payload_raw:
                        cursor = entry_id
                        continue
                    try:
                        payload = json.loads(payload_raw)
                    except json.JSONDecodeError:
                        cursor = entry_id
                        continue
                    yield entry_id, payload
                    cursor = entry_id
                    run_status = (
                        payload.get("run", {}).get("status")
                        if isinstance(payload, dict)
                        else None
                    )
                    if run_status in terminal_statuses:
                        return

    async def last_entry_id(self, run_id: str) -> str | None:
        """Return the newest entry ID in the run's stream, or None when the
        stream is empty/absent. Used to anchor the live-tail cursor before a
        synthesized snapshot frame is built, so no event can fall in a gap.
        """
        client = await self._get_client()
        entries = await client.xrevrange(_stream_key(run_id, self._key_prefix), count=1)
        return entries[0][0] if entries else None

    async def mark_terminal(self, run_id: str) -> None:
        """Apply an EXPIRE to the stream so reconnects within the TTL window
        can still replay events. After expiry Redis drops the stream entirely;
        the durable record is the assistant message row in PostgreSQL.
        """
        key = _stream_key(run_id, self._key_prefix)
        self._budget.forget(key)
        client = await self._get_client()
        await client.expire(key, settings.redis.terminal_ttl_seconds)

    async def discard(self, run_id: str) -> None:
        """Drop the run's stream outright.

        A workflow run that pauses on an approval gets its stream EXPIREd like a
        terminal run; resuming it starts a fresh stream rather than appending to
        one that is about to expire (XADD does not clear a TTL). Live viewers of
        the paused leg have already been told it paused, so nobody is reading it.
        """
        key = _stream_key(run_id, self._key_prefix)
        self._budget.forget(key)
        client = await self._get_client()
        await client.delete(key)

    async def close(self) -> None:
        clients, self._client, self._reader = (self._client, self._reader), None, None
        for client in clients:
            if client is None:
                continue
            try:
                await client.aclose()
            except Exception:
                logger.warning("redis_close_failed", "Redis client close failed", exc_info=True)


event_log = RedisEventLog()
