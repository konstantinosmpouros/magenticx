"""Stored approval choices follow two renamed sub-agent tools

Revision ID: 0096_agent_message_tools
Revises: 0095_nested_conversations
Create Date: 2026-12-28

``message_agent`` replaces ``update_async_task`` and ``check_session`` replaces
``check_async_task`` (plan 56). A choice a user stored for an old name moves to
the new one, as ``0046_async_tasks`` did for ``task``. A (user, agent) pair that
already chose for the new name keeps that choice, so the unique key can never
collide. Agent definitions are rewritten by the agents service when it reads them.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0096_agent_message_tools"
down_revision: str | None = "0095_nested_conversations"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_RENAMED = (("update_async_task", "message_agent"), ("check_async_task", "check_session"))

_RENAME = sa.text(
    "UPDATE user_agent_tool_prefs AS p SET tool_key = :new "
    "WHERE p.tool_key = :old AND NOT EXISTS ("
    "SELECT 1 FROM user_agent_tool_prefs AS q "
    "WHERE q.user_id = p.user_id AND q.agent_slug = p.agent_slug AND q.tool_key = :new)"
)


def upgrade() -> None:
    """Move each stored choice to the tool's new name."""
    for old, new in _RENAMED:
        op.get_bind().execute(_RENAME, {"old": old, "new": new})


def downgrade() -> None:
    """Move them back."""
    for old, new in _RENAMED:
        op.get_bind().execute(_RENAME, {"old": new, "new": old})
