"""Taking a question off the phones again once it was answered

Revision ID: 0110_withdraw_notifications
Revises: 0109_page_ask
Create Date: 2027-01-01

``push_devices.withdraws``: the app on this phone can take a notification off
by itself. ``notifications.shown``: the tag a sent question stands under, and
the phones that can take it off. ``notifications.kind`` may be ``withdraw``, the
row that asks them to.

Additive, no backfill: what was sent before is left to stand, as it was.
Downgrade drops both columns; rows of the new kind stay, finished, as
``needs_you`` ones, so nothing left waiting is sent as something it is not.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0110_withdraw_notifications"
down_revision: str | None = "0109_page_ask"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CHECK = "ck_notifications_kind"


def upgrade() -> None:
    """Allow the kind; add what a phone can do and where a question stands."""
    op.drop_constraint(_CHECK, "notifications", type_="check")
    op.create_check_constraint(
        _CHECK, "notifications", "kind IN ('needs_you', 'automation', 'answer', 'from_agent', 'withdraw')"
    )
    op.add_column("notifications", sa.Column("shown", postgresql.JSONB(), nullable=True))
    op.add_column("push_devices", sa.Column("withdraws", sa.Boolean(), nullable=False, server_default="false"))


def downgrade() -> None:
    """Drop both, and give the rows a kind the old check knows."""
    op.drop_column("push_devices", "withdraws")
    op.drop_column("notifications", "shown")
    op.execute(
        "UPDATE notifications SET kind = 'needs_you', "
        "status = CASE WHEN status = 'pending' THEN 'dropped' ELSE status END "
        "WHERE kind = 'withdraw'"
    )
    op.drop_constraint(_CHECK, "notifications", type_="check")
    op.create_check_constraint(
        _CHECK, "notifications", "kind IN ('needs_you', 'automation', 'answer', 'from_agent')"
    )
