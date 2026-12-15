"""The interface language on the user's preferences

Revision ID: 0083_user_ui_language
Revises: 0082_workflow_header_secrets
Create Date: 2026-12-15

Plan 54: the user picks the UI language from the account menu.

* ``user_preferences.ui_language`` (``VARCHAR(16)``, nullable): ``"en"`` or
  ``"el"``; NULL = follow the browser. No default, no backfill, no index. No
  CHECK either: the bridge validates against ``UI_LANGUAGES`` and reads an
  unknown value as NULL, so adding a language needs no migration.

Downgrade drops the column (every user goes back to the browser's language).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0083_user_ui_language"
down_revision: str | None = "0082_workflow_header_secrets"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable ``ui_language`` column."""
    op.add_column("user_preferences", sa.Column("ui_language", sa.String(length=16), nullable=True))


def downgrade() -> None:
    """Drop it: the UI falls back to the browser's language."""
    op.drop_column("user_preferences", "ui_language")
