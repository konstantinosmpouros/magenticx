"""Durable record of logged-out sessions

Revision ID: 0087_revoked_sessions
Revises: 0086_user_identities
Create Date: 2026-12-22

A logout was recorded only in Redis, which has no persistence and evicts keys
when its memory is full. Once the entry was gone, a copy of the session's
cookies taken before the logout worked again and could be refreshed.
``revoked_sessions`` is the durable half: the refresh path reads it, and a
background loop copies recent rows back into Redis.

It holds a random session id and an instant, and no user reference, so an
account purge has nothing to remove here; rows are pruned once every token of
the session has expired.

``users.sessions_revoked_at`` gets an index: the same loop reads the recent
"log out of all devices" instants.

New, empty table: no backfill. Downgrade drops it, which returns logout to
Redis alone.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0087_revoked_sessions"
down_revision: str | None = "0086_user_identities"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create ``revoked_sessions`` and index the log-out-everywhere instants."""
    op.create_table(
        "revoked_sessions",
        sa.Column("sid", sa.String(length=64), nullable=False),
        sa.Column("revoked_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("sid"),
    )
    op.create_index(op.f("ix_revoked_sessions_revoked_at"), "revoked_sessions", ["revoked_at"], unique=False)
    op.create_index(op.f("ix_users_sessions_revoked_at"), "users", ["sessions_revoked_at"], unique=False)


def downgrade() -> None:
    """Drop ``revoked_sessions`` and the index."""
    op.drop_index(op.f("ix_users_sessions_revoked_at"), table_name="users")
    op.drop_index(op.f("ix_revoked_sessions_revoked_at"), table_name="revoked_sessions")
    op.drop_table("revoked_sessions")
