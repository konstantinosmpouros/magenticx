"""Research preferences on the user's preferences

Revision ID: 0087_research_preferences
Revises: 0086_user_identities
Create Date: 2026-12-21

Plan 06 (Deep Research): Settings → Research keeps the user's source rules.

* ``user_preferences.research`` (JSONB on Postgres, ``NOT NULL DEFAULT '{}'``):
  ``{denyDomains[≤200], allowDomains[≤200], preferPrimary, defaultDepth,
  defaultTemplate}``; ``{}`` = never set. The server default fills every
  existing row, so there is no backfill. No index: it is read by user id with
  the rest of the row.

Downgrade drops the column (every user's research rules are lost).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0087_research_preferences"
down_revision: str | None = "0086_user_identities"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add ``research`` with an empty-object default."""
    op.add_column(
        "user_preferences",
        sa.Column(
            "research",
            sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=False,
            server_default="{}",
        ),
    )


def downgrade() -> None:
    """Drop it: Deep Research runs with neutral source rules."""
    op.drop_column("user_preferences", "research")
