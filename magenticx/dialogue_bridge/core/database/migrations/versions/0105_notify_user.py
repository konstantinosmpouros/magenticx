"""What an agent tells its user's phone itself: a kind of notification, its text and its switch

Revision ID: 0105_notify_user
Revises: 0104_check_subagent
Create Date: 2026-12-31

``notifications.kind`` may be ``from_agent``, and ``notifications.message``
holds what the agent wrote, only while the row waits to be sent.
``user_preferences.notify_agents`` is its switch in Settings, on by default.

Additive, no backfill. Downgrade drops both columns; the rows of the new kind
stay, as finished ``answer`` ones, so nothing left waiting is sent as something
it is not.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0105_notify_user"
down_revision: str | None = "0104_check_subagent"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CHECK = "ck_notifications_kind"


def upgrade() -> None:
    """Allow the kind; add its text and its switch."""
    op.drop_constraint(_CHECK, "notifications", type_="check")
    op.create_check_constraint(
        _CHECK, "notifications", "kind IN ('needs_you', 'automation', 'answer', 'from_agent')"
    )
    op.add_column("notifications", sa.Column("message", sa.String(length=200), nullable=True))
    op.add_column(
        "user_preferences", sa.Column("notify_agents", sa.Boolean(), nullable=False, server_default="true")
    )


def downgrade() -> None:
    """Drop the switch and the text, and give the rows a kind the old check knows."""
    op.drop_column("user_preferences", "notify_agents")
    op.execute(
        "UPDATE notifications SET kind = 'answer', "
        "status = CASE WHEN status = 'pending' THEN 'dropped' ELSE status END "
        "WHERE kind = 'from_agent'"
    )
    op.drop_column("notifications", "message")
    op.drop_constraint(_CHECK, "notifications", type_="check")
    op.create_check_constraint(_CHECK, "notifications", "kind IN ('needs_you', 'automation', 'answer')")
