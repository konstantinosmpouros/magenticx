"""Users: the interests picked in the first-visit welcome

Revision ID: 0064_user_interests
Revises: 0063_mcp_catalogue_cards
Create Date: 2026-12-05

The welcome story (plan 49) asks "What brings you here?". The answer is kept
on the user's row as ``users.interests``: a JSON list of interest ids in the
order picked. NULL means the question was never answered (every existing
account), so there is no backfill. Stored only; nothing reads it yet.

Additive; downgrade drops the column.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0064_user_interests"
down_revision: str | None = "0063_mcp_catalogue_cards"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable ``users.interests`` JSON column."""
    op.add_column("users", sa.Column("interests", sa.JSON(), nullable=True))


def downgrade() -> None:
    """Drop ``users.interests``."""
    op.drop_column("users", "interests")
