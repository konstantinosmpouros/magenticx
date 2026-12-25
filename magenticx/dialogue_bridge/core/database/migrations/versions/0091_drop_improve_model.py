"""Drop the "Improve the model" choice

Revision ID: 0091_drop_improve_model
Revises: 0090_user_sessions
Create Date: 2026-12-26

``user_preferences.improve_model`` held an opt-in to training on a user's
conversations. No code ever read it, and magenticX trains no models: the
privacy policy says so. The switch is gone from the website and the app, so the
stored answers go too.

Downgrade restores the column with its default (off), not the answers.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0091_drop_improve_model"
down_revision: str | None = "0090_user_sessions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Drop ``user_preferences.improve_model``."""
    op.drop_column("user_preferences", "improve_model")


def downgrade() -> None:
    """Restore ``user_preferences.improve_model``, off for everybody."""
    op.add_column(
        "user_preferences",
        sa.Column("improve_model", sa.Boolean(), nullable=False, server_default="false"),
    )
