"""The user's local clock context: users.time_zone + users.locale

Revision ID: 0071_user_time_zone
Revises: 0070_user_provider_options
Create Date: 2026-12-05

The agent states the user's local date and time on every run, not only UTC.
The browser sends its IANA time zone and language tag with each run start; the
last valid pair is kept on the user's row so headless runs (scheduled tasks,
background-task wake-ups) use the user's last known zone too.

Additive and nullable (NULL = never seen). Downgrade drops both columns; the
next run start writes them again.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0071_user_time_zone"
down_revision: str | None = "0070_user_provider_options"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the two nullable columns."""
    op.add_column("users", sa.Column("time_zone", sa.String(length=64), nullable=True))
    op.add_column("users", sa.Column("locale", sa.String(length=35), nullable=True))


def downgrade() -> None:
    """Drop the two columns."""
    op.drop_column("users", "locale")
    op.drop_column("users", "time_zone")
