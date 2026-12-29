"""The app a user's last message was sent from

Revision ID: 0099_user_last_client
Revises: 0098_started_conversations
Create Date: 2026-12-29

``users.last_client``: ``web`` or ``app``, written at each run start beside the
time zone, so the agent knows whether the user is on the website or in the
mobile app. Additive: NULL for everybody until their next message. Downgrade
drops the column.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0099_user_last_client"
down_revision: str | None = "0098_started_conversations"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the column, empty."""
    op.add_column("users", sa.Column("last_client", sa.String(length=8), nullable=True))


def downgrade() -> None:
    """Drop it."""
    op.drop_column("users", "last_client")
