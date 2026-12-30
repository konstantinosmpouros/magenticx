"""Stored approval choices follow ``check_session`` to its new name, ``check_subagent``

Revision ID: 0104_check_subagent
Revises: 0103_remove_slack
Create Date: 2026-12-30

A choice a user stored for the old name moves to the new one, as
``0096_agent_message_tools`` did before. A (user, agent) pair that already chose
for the new name keeps that choice, so the unique key can never collide. Agent
definitions are rewritten by the agents service when it reads them.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0104_check_subagent"
down_revision: str | None = "0103_remove_slack"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_RENAME = sa.text(
    "UPDATE user_agent_tool_prefs AS p SET tool_key = :new "
    "WHERE p.tool_key = :old AND NOT EXISTS ("
    "SELECT 1 FROM user_agent_tool_prefs AS q "
    "WHERE q.user_id = p.user_id AND q.agent_slug = p.agent_slug AND q.tool_key = :new)"
)


def upgrade() -> None:
    """Move each stored choice to the new name."""
    op.get_bind().execute(_RENAME, {"old": "check_session", "new": "check_subagent"})


def downgrade() -> None:
    """Move them back."""
    op.get_bind().execute(_RENAME, {"old": "check_subagent", "new": "check_session"})
