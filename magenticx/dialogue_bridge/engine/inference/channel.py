"""The conversation channel (plan 41 §14.4): one Redis Stream per conversation.

What every screen that has a conversation open must learn, whichever of them
(or the server) caused it: background-task frames (``{"type": "task", ...}``),
every run that starts (``run_started`` — a message, edit or retry sent from any
of the user's devices, a wake-up, a queued send, a scheduled fire), the
composer queue's state (``queue``) and the conversations its agent started or
changed (``conversations``). The conversation's SSE
stream (``router/inference/tasks.py``) tails it.

**The person's stream** beside it (``user:{id}:rows``) carries what their
conversation list must show whichever conversation is open: a row as it now is
(``conversation``: an answer began, waits or ended, a rename, a pin, …) or gone
(``conversation_removed``), their own groups (``conversation_groups``) and their
schedules (``scheduled_task``, ``scheduled_task_removed``). A conversation's SSE stream carries these too, so a
screen needs one connection, not two (a browser allows six to one host over
HTTP/1.1); a screen with no conversation open listens to the list alone.

**Why a stream, not pub/sub.** A socket that drops for a moment reconnects with
the last entry id it saw and loses nothing; pub/sub would drop every frame
published in the gap. And nothing lives in process memory: whichever bridge
process publishes, whichever serves the socket, and across a restart, the
stream is the one source. It is small and short-lived — capped at
``ASYNC_TASKS_CHANNEL_MAXLEN`` entries and EXPIREd
``ASYNC_TASKS_CHANNEL_TTL_SECONDS`` after its last frame — because the durable
state is in PostgreSQL (``conversation_tasks``, ``messages``,
``conversations.queued_messages``); a client that was away longer re-reads that.

Publishing never raises: losing a live frame is better than failing the
status update, wake-up or run start that produced it.
"""
from __future__ import annotations

import json
from typing import Any, AsyncIterator, Optional

from redis.exceptions import RedisError

from core.cache import LazyRedisStreams
from core.logging import get_logger
from core.settings import settings
from schema import (
    ConversationGroupOut,
    ConversationGroupsFrame,
    ConversationRemovedFrame,
    ConversationRowFrame,
    ConversationsFrame,
    ConversationSummary,
    InferenceRunOut,
    InferenceStartResponse,
    QueuedMessageOut,
    QueueFrame,
    RunStartedFrame,
    ScheduledTaskFrame,
    ScheduledTaskOut,
    ScheduledTaskRemovedFrame,
    TaskActivityEntry,
    TaskActivityFrame,
    TaskFrame,
    TaskOut,
)

logger = get_logger(__name__)

_KEY_PREFIX = "conversation"
_FIELD = "payload"


def channel_key(conversation_id: str) -> str:
    return f"{_KEY_PREFIX}:{conversation_id}:channel"


def rows_key(user_id: str) -> str:
    """The stream of a person's conversation list."""
    return f"user:{user_id}:rows"


def _decode(value: Any) -> Any:
    return value.decode() if isinstance(value, bytes) else value


class ConversationChannel(LazyRedisStreams):
    """Append to and tail the per-conversation streams and each person's list stream."""

    def _read_block_ms(self) -> int:
        return settings.async_tasks.read_block_ms

    async def publish(self, conversation_id: str, frame: dict[str, Any]) -> Optional[str]:
        """Append one frame to a conversation's stream; returns its entry id, or None when Redis failed."""
        return await self.append(channel_key(conversation_id), frame)

    async def append(self, key: str, frame: dict[str, Any]) -> Optional[str]:
        """Append one frame to the stream ``key``; returns its entry id, or None when Redis failed."""
        try:
            client = await self._get_client()
            entry_id = await client.xadd(
                key,
                {_FIELD: json.dumps(frame, ensure_ascii=False)},
                maxlen=settings.async_tasks.channel_maxlen,
                approximate=True,
            )
            await client.expire(key, settings.async_tasks.channel_ttl_seconds)
            return _decode(entry_id)
        except (RedisError, OSError):
            logger.warning(
                "conversation_channel_publish_failed",
                "Could not publish a conversation channel frame",
                exc_info=True,
                stream=key.split(":", 1)[0],
                frame_type=frame.get("type"),
            )
            return None

    async def last_entry_id(self, key: str) -> str:
        """The newest entry id, or ``"0"`` for an empty stream: the cursor a
        fresh subscriber tails from (live frames only)."""
        client = await self._get_client()
        entries = await client.xrevrange(key, count=1)
        return _decode(entries[0][0]) if entries else "0"

    async def tail(self, cursors: dict[str, str]) -> AsyncIterator[tuple[str, str, dict[str, Any]]]:
        """Yield ``(key, entry_id, frame)`` after each stream's cursor, forever.

        Never ends on its own — the socket handler cancels it when the client
        goes away. Malformed entries are skipped.
        """
        client = await self._get_reader()
        cursors = dict(cursors)
        while True:
            result = await client.xread(cursors, count=100, block=settings.async_tasks.read_block_ms)
            for stream, entries in result or ():
                key = _decode(stream)
                for entry_id, fields in entries:
                    cursors[key] = _decode(entry_id)
                    raw = fields.get(_FIELD) or fields.get(_FIELD.encode())
                    try:
                        frame = json.loads(raw) if raw else None
                    except json.JSONDecodeError:
                        frame = None
                    if isinstance(frame, dict):
                        yield key, cursors[key], frame


conversation_channel = ConversationChannel()


async def publish_task_frame(event: str, task: TaskOut) -> None:
    """A task's status change, as the conversation's tree should show it."""
    frame = TaskFrame(event=event, task=task).model_dump(mode="json")
    await conversation_channel.publish(task.conversation_id, frame)


async def publish_task_activity(entry: TaskActivityEntry) -> None:
    """What a running task does now, for its card on every screen with the conversation open."""
    frame = TaskActivityFrame(task_id=entry.task_id, activity=entry.activity).model_dump(mode="json")
    await conversation_channel.publish(entry.conversation_id, frame)


async def publish_run_started(started: InferenceStartResponse, *, from_queue: bool = False) -> None:
    """A run began: every screen with the conversation open attaches to it
    through the existing run stream. Sent for each run, whoever started it (a
    person on any device, a wake-up, a queued send, a scheduled fire), after its
    rows are committed, so the message and the answer's placeholder can already
    be read. The screen that started it gets the frame too and ignores it: it
    knows its own run's id. ``from_queue`` marks the queued composer message
    being sent. The person's list is told too, so the row goes up and spins on
    the screens that have another conversation open."""
    run = started.run
    frame = RunStartedFrame(run=run, from_queue=from_queue).model_dump(mode="json")
    await conversation_channel.publish(run.conversationId, frame)
    await publish_row(run.userId, started.summary, waiting=False)


async def publish_queue(conversation_id: str, queued: list[QueuedMessageOut]) -> None:
    """The composer queue's new state: every queued message, oldest first (``[]`` = none)."""
    frame = QueueFrame(queued_messages=queued).model_dump(mode="json")
    await conversation_channel.publish(conversation_id, frame)


async def publish_conversations(
    conversation_id: str, changed: list[ConversationSummary], run: InferenceRunOut | None = None
) -> None:
    """The agent of ``conversation_id`` started a conversation (``run``: its answer) or changed some."""
    frame = ConversationsFrame(conversations=changed, run=run).model_dump(mode="json", exclude_none=True)
    await conversation_channel.publish(conversation_id, frame)


async def publish_row(user_id: str, row: ConversationSummary, *, waiting: bool | None = None) -> None:
    """A conversation as the person's list should now show it, on every screen of theirs.

    ``waiting``: whether its answer is paused on an approval; None from a change
    that says nothing of it (a rename, a pin). A private conversation
    (a trial is one) is in no list, so nothing is told.
    """
    if row.isPrivate:
        return
    frame = ConversationRowFrame(conversation=row, waiting=waiting).model_dump(mode="json")
    await conversation_channel.append(rows_key(user_id), frame)


async def publish_row_removed(user_id: str, conversation_id: str) -> None:
    """A conversation was deleted, and those nested under it with it."""
    frame = ConversationRemovedFrame(conversation_id=conversation_id).model_dump(mode="json")
    await conversation_channel.append(rows_key(user_id), frame)


async def publish_groups(user_id: str, groups: list[ConversationGroupOut]) -> None:
    """The person's own groups as they now are: one was made, renamed, moved or deleted, or a
    workflow went into or out of one. An app that does not know the frame ignores it."""
    frame = ConversationGroupsFrame(groups=groups).model_dump(mode="json")
    await conversation_channel.append(rows_key(user_id), frame)


async def publish_scheduled_task(user_id: str, task: ScheduledTaskOut) -> None:
    """A schedule as its row should now show it: made, changed, a run of it began, waits or
    ended, or its chat was read."""
    frame = ScheduledTaskFrame(task=task).model_dump(mode="json")
    await conversation_channel.append(rows_key(user_id), frame)


async def publish_scheduled_task_removed(user_id: str, task_id: str) -> None:
    """A schedule was deleted: a screen reads its list again, as its chats may be ordinary ones now."""
    frame = ScheduledTaskRemovedFrame(task_id=task_id).model_dump(mode="json")
    await conversation_channel.append(rows_key(user_id), frame)


async def channel_frames(
    conversation_id: str, since: Optional[str], queued: list[QueuedMessageOut], user_id: str
) -> AsyncIterator[dict[str, Any]]:
    """The conversation stream's frames: the queue's current state first (from
    the database — the channel may have expired), then every channel frame
    after ``since`` (or, on a fresh subscribe, from now on), each with its
    ``seq`` for a later ``since``. Between them, the frames of the person's
    list, from now on and without a ``seq``: a screen that was away reads its
    list again."""
    # The cursors are taken before the queue snapshot goes out, so a frame
    # published in between is tailed rather than lost.
    key, rows = channel_key(conversation_id), rows_key(user_id)
    cursors = {
        key: since or await conversation_channel.last_entry_id(key),
        rows: await conversation_channel.last_entry_id(rows),
    }
    yield QueueFrame(queued_messages=queued).model_dump(mode="json")
    async for stream, entry_id, frame in conversation_channel.tail(cursors):
        yield {**frame, "seq": entry_id} if stream == key else frame


async def row_frames(user_id: str) -> AsyncIterator[dict[str, Any]]:
    """The frames of the person's conversation list alone, from now on."""
    key = rows_key(user_id)
    async for _stream, _entry_id, frame in conversation_channel.tail(
        {key: await conversation_channel.last_entry_id(key)}
    ):
        yield frame
