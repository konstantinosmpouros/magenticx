"""The devices an account is signed in on

Revision ID: 0090_user_sessions
Revises: 0089_connector_tool_previews
Create Date: 2026-12-25

Sessions are stateless, so nobody could say where an account is signed in or
end one device. ``user_sessions`` holds one row per session, written at sign-in
and on renewal and deleted at logout: the browser and system, or the phone's
model, and when it was last seen. Never the User-Agent or an address.

It is a list to look at, not an authority: tokens are still accepted or refused
by their signature, the Redis denylist and ``revoked_sessions``.

New, empty table: no backfill. A session that began earlier gets its row the
next time it is seen. Downgrade drops it and ends no session.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0090_user_sessions"
down_revision: str | None = "0089_connector_tool_previews"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create ``user_sessions``."""
    op.create_table(
        "user_sessions",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("sid", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("device", sa.String(length=64), nullable=True),
        sa.Column("system", sa.String(length=64), nullable=True),
        sa.Column("browser", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_user_sessions_sid"), "user_sessions", ["sid"], unique=True)
    op.create_index(op.f("ix_user_sessions_user_id"), "user_sessions", ["user_id"], unique=False)
    op.create_index(op.f("ix_user_sessions_last_seen_at"), "user_sessions", ["last_seen_at"], unique=False)


def downgrade() -> None:
    """Drop ``user_sessions``."""
    op.drop_index(op.f("ix_user_sessions_last_seen_at"), table_name="user_sessions")
    op.drop_index(op.f("ix_user_sessions_user_id"), table_name="user_sessions")
    op.drop_index(op.f("ix_user_sessions_sid"), table_name="user_sessions")
    op.drop_table("user_sessions")
