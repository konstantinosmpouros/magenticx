"""What the agents did with each connector

Revision ID: 0101_connector_activity
Revises: 0100_github_sign_in
Create Date: 2026-12-29

``connector_activity``: which connector tool an answer or a background task
called, how often, whether it failed, and in which conversation. Additive and
empty: it starts filling with the next answer. Downgrade drops the table.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0101_connector_activity"
down_revision: str | None = "0100_github_sign_in"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the table and its indexes."""
    op.create_table(
        "connector_activity",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("conversation_id", sa.String(), sa.ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source_id", sa.String(), nullable=False),
        sa.Column("server_id", sa.String(), nullable=False),
        sa.Column("tool", sa.String(), nullable=False),
        sa.Column("calls", sa.Integer(), nullable=False),
        sa.Column("errors", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("source_id", "server_id", "tool", name="uq_connector_activity_source_tool"),
    )
    op.create_index("ix_connector_activity_conversation_id", "connector_activity", ["conversation_id"])
    op.create_index(
        "ix_connector_activity_user_server_created", "connector_activity", ["user_id", "server_id", "created_at"]
    )


def downgrade() -> None:
    """Drop the table with its rows."""
    op.drop_table("connector_activity")
