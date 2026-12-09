"""Drop user_preferences.voice_mode_language: voice mode has no language picker

Revision ID: 0075_drop_voice_mode_language
Revises: 0074_attachment_thumbnails
Create Date: 2026-12-07

The language preference only chose which language voice mode *opened* in, and
did not stop the model from answering Greek speech in Spanish. Voice mode now
infers the one or two languages a user likely speaks for every session — from
the conversation's script and the browser's languages
(``engine/inference/voice_languages.py``) — and keeps the model to them, so the
stored choice is read by nothing.

**Destructive, confirmed by the owner (2026-12-07):** the column and the
languages users had picked are dropped. Downgrade re-creates the column with
its old default (``english``); the old values are not restored.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0075_drop_voice_mode_language"
down_revision: str | None = "0074_attachment_thumbnails"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_column("user_preferences", "voice_mode_language")


def downgrade() -> None:
    op.add_column(
        "user_preferences",
        sa.Column("voice_mode_language", sa.String(), nullable=False, server_default="english"),
    )
