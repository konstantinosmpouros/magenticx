"""Custom model servers per user: user_model_servers

Revision ID: 0069_user_model_servers
Revises: 0068_user_embedding_model
Create Date: 2026-12-05

Plan 47 §3.12 (decision 1). A user adds their own OpenAI-compatible server in
Settings → Keys & providers (a name, an https base URL, an optional key); it
becomes one more provider of theirs, ``endpoint:custom-<16 hex>``. This table
holds the server itself (name, URL, whether a key was given, the model facts
of the last test); its lifecycle state stays in ``user_providers`` and its key
in ``user_secrets``, like any provider's.

Additive; nobody has a server yet. Downgrade drops the table (the servers are
lost; their ``user_providers`` rows and keys stay until removed).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0069_user_model_servers"
down_revision: str | None = "0068_user_embedding_model"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the table, its per-user name uniqueness and the user index."""
    op.create_table(
        "user_model_servers",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(length=48), nullable=False),
        sa.Column("base_url", sa.String(length=300), nullable=False),
        sa.Column("needs_key", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("models", postgresql.JSONB(none_as_null=True), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("user_id", "name", name="uq_user_model_servers_user_name"),
    )
    op.create_index("ix_user_model_servers_user_id", "user_model_servers", ["user_id"])


def downgrade() -> None:
    """Drop the table (every custom server is lost)."""
    op.drop_index("ix_user_model_servers_user_id", table_name="user_model_servers")
    op.drop_table("user_model_servers")
