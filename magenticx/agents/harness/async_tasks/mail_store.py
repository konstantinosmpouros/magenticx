"""The messages between a task and the agent that started it, in ``agent_runtime`` (plan 56).

One row per message. ``direction`` says which way it went: ``down`` (from the
parent to the task) or ``up`` (from the task to its parent). The row is the
record; Redis only rings.

``read_at`` is set once the reader's model has it. ``needs_reply`` marks a
message a task cannot finish without an answer to; ``replied_at`` is when its
parent wrote back, and until then the task stays open (``waiting_parent``).
``closed_at``: the task ended first, so nobody needs it any more.
``wake_held_at`` keeps an unread message from waking the orchestrator after the
user stopped it; its next run still reads it.

Texts are encrypted like the task's context. Part of
:class:`harness.async_tasks.store.AsyncTaskStore`.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal

from harness.conversation_files.cipher import get_file_cipher

Direction = Literal["down", "up"]

MAIL_DDL = """
CREATE TABLE IF NOT EXISTS async_task_messages (
    message_id   text PRIMARY KEY,
    task_id      text NOT NULL REFERENCES async_tasks (task_id) ON DELETE CASCADE,
    direction    text NOT NULL,
    body         bytea NOT NULL,
    body_cipher  text NOT NULL DEFAULT 'none',
    needs_reply  boolean NOT NULL DEFAULT false,
    sent_at      timestamptz NOT NULL DEFAULT now(),
    read_at      timestamptz,
    replied_at   timestamptz,
    closed_at    timestamptz,
    wake_held_at timestamptz
);
CREATE INDEX IF NOT EXISTS ix_async_task_messages_task ON async_task_messages (task_id, direction);
CREATE INDEX IF NOT EXISTS ix_async_task_messages_unread ON async_task_messages (sent_at)
    WHERE read_at IS NULL AND closed_at IS NULL;
"""

MAIL_COMMENT = (
    "COMMENT ON TABLE async_task_messages IS 'Messages between a background task and the agent that started it "
    "(plan 56). Texts are encrypted with the checkpointer key.'"
)

_UNREAD = "m.read_at IS NULL AND m.closed_at IS NULL"
_OPEN = "m.direction = 'up' AND m.needs_reply AND m.replied_at IS NULL AND m.closed_at IS NULL"
_COLUMNS = (
    "m.message_id, m.task_id, m.direction, m.body, m.body_cipher, m.needs_reply, m.sent_at, m.read_at, "
    "t.name AS task_name"
)
_FROM = "async_task_messages m JOIN async_tasks t ON t.task_id = m.task_id"


def _mail(row: Mapping[str, Any]) -> dict[str, Any]:
    """A row with its text decrypted, as ``text``."""
    mail = dict(row)
    cipher, raw = str(mail.pop("body_cipher")), mail.pop("body")
    mail["text"] = get_file_cipher().decrypt(cipher, bytes(raw)).decode("utf-8")
    return mail


class TaskMailStoreMixin:
    """The ``async_task_messages`` queries, over the store's pool."""

    _pool: Any

    async def insert_mail(
        self, *, message_id: str, task_id: str, direction: Direction, text: str, needs_reply: bool = False
    ) -> None:
        cipher, blob = get_file_cipher().encrypt(text.encode("utf-8"))
        async with self._pool.connection() as conn:
            await conn.execute(
                "INSERT INTO async_task_messages (message_id, task_id, direction, body, body_cipher, needs_reply) "
                "VALUES (%s, %s, %s, %s, %s, %s)",
                (message_id, task_id, direction, blob, cipher, needs_reply),
            )

    async def get_mail(self, message_id: str) -> dict[str, Any] | None:
        rows = await self._select("m.message_id = %s", (message_id,), 1)
        return rows[0] if rows else None

    async def count_mail(self, task_id: str, direction: Direction) -> int:
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT count(*) AS n FROM async_task_messages WHERE task_id = %s AND direction = %s",
                (task_id, direction),
            )
            row = await cur.fetchone()
        return int(row["n"]) if row else 0

    async def open_questions(self, task_id: str) -> list[dict[str, Any]]:
        """What a task asked its parent and still has no reply to, oldest first."""
        return await self._select(f"m.task_id = %s AND {_OPEN}", (task_id,))

    async def mark_replied(self, task_id: str, *, unread_too: bool = False) -> None:
        """The parent wrote back to a task: what it had read of its questions is
        replied to. ``unread_too``: all of them (nobody will read the rest)."""
        async with self._pool.connection() as conn:
            await conn.execute(
                "UPDATE async_task_messages SET replied_at = now(), "
                "read_at = coalesce(read_at, now()) "
                "WHERE task_id = %s AND direction = 'up' AND needs_reply AND replied_at IS NULL "
                "AND closed_at IS NULL AND (read_at IS NOT NULL OR %s)",
                (task_id, unread_too),
            )

    async def close_mail(self, task_id: str) -> None:
        """A task ended: it reads nothing more, and needs no reply. What it told
        its parent before that is still delivered."""
        async with self._pool.connection() as conn:
            await conn.execute(
                "UPDATE async_task_messages SET closed_at = now() WHERE task_id = %s AND closed_at IS NULL "
                "AND ((direction = 'down' AND read_at IS NULL) OR (needs_reply AND replied_at IS NULL))",
                (task_id,),
            )

    async def mark_mail_read(self, message_id: str) -> None:
        async with self._pool.connection() as conn:
            await conn.execute(
                "UPDATE async_task_messages SET read_at = now() WHERE message_id = %s AND read_at IS NULL",
                (message_id,),
            )

    async def hold_mail(self, message_id: str) -> None:
        """Never wake the orchestrator with this message; its next run reads it."""
        async with self._pool.connection() as conn:
            await conn.execute(
                "UPDATE async_task_messages SET wake_held_at = now() WHERE message_id = %s", (message_id,)
            )

    async def mail_for_task(self, task_id: str) -> list[dict[str, Any]]:
        """Everything a task has not read: from its parent, and from its own sub-agents."""
        return await self._select(
            f"{_UNREAD} AND ((m.task_id = %s AND m.direction = 'down') "
            "OR (t.parent_task_id = %s AND m.direction = 'up'))", (task_id, task_id)
        )

    async def mail_for_orchestrator(
        self, *, user_id: str, conversation_id: str, branch_thread_id: str, agent_slug: str
    ) -> list[dict[str, Any]]:
        """Everything the orchestrator on one branch has not read from its sub-agents."""
        return await self._select(
            "t.parent_task_id IS NULL AND t.user_id = %s AND t.conversation_id = %s AND t.branch_thread_id = %s "
            f"AND t.agent_slug = %s AND m.direction = 'up' AND {_UNREAD}",
            (user_id, conversation_id, branch_thread_id, agent_slug),
        )

    async def mail_to_wake_with(
        self, limit: int, *, user_id: str | None = None, conversation_id: str | None = None
    ) -> list[dict[str, Any]]:
        """Unread messages to any orchestrator that may still wake it, oldest first."""
        return await self._select(
            f"t.parent_task_id IS NULL AND m.direction = 'up' AND m.wake_held_at IS NULL AND {_UNREAD} "
            "AND (%s::text IS NULL OR t.user_id = %s) AND (%s::text IS NULL OR t.conversation_id = %s)",
            (user_id, user_id, conversation_id, conversation_id), limit,
        )

    async def _select(self, where: str, params: tuple[Any, ...], limit: int = 100) -> list[dict[str, Any]]:
        """``where`` is one of the fixed clauses above; every value is a parameter."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {_COLUMNS} FROM {_FROM} WHERE {where} ORDER BY m.sent_at, m.message_id LIMIT %s",  # nosec B608
                (*params, limit),
            )
            rows = await cur.fetchall()
        return [_mail(row) for row in rows]


__all__ = ["MAIL_COMMENT", "MAIL_DDL", "Direction", "TaskMailStoreMixin"]
