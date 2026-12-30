"""The user's own groups in the sidebar: conversation_groups, conversations.group_id, conversation_group_workflows

Revision ID: 0106_conversation_groups
Revises: 0105_notify_user
Create Date: 2026-12-31

A group has a name and a place. A conversation says which group it is in on its
own row, and a workflow in a small table keyed by the workflow (its definition
lives in the agents service's database, so there is no foreign key to it): one
group at most for each, by construction. Deleting a group sets the first to NULL
and removes the second, so nothing in it is lost.

Additive only: every conversation starts in no group, so nothing to backfill.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0106_conversation_groups"
down_revision: str | None = "0105_notify_user"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the two tables, the column and their indexes."""
    op.create_table(
        "conversation_groups",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("position", sa.Integer(), server_default="0", nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_conversation_groups_user_position", "conversation_groups", ["user_id", "position"])

    op.create_table(
        "conversation_group_workflows",
        sa.Column("workflow_id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("group_id", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["group_id"], ["conversation_groups.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("workflow_id"),
    )
    op.create_index("ix_conversation_group_workflows_user_id", "conversation_group_workflows", ["user_id"])
    op.create_index("ix_conversation_group_workflows_group_id", "conversation_group_workflows", ["group_id"])

    op.add_column("conversations", sa.Column("group_id", sa.String(), nullable=True))
    op.create_foreign_key(
        "fk_conversations_group_id",
        "conversations",
        "conversation_groups",
        ["group_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_conversations_group_id", "conversations", ["group_id"])
    # Hand-written: autogenerate does not see partial-index predicates.
    op.create_index(
        "ix_conversations_user_grouped",
        "conversations",
        ["user_id", "updated_at"],
        postgresql_where=sa.text("group_id IS NOT NULL"),
    )


def downgrade() -> None:
    """Drop them: the groups go, the conversations and workflows stay."""
    op.drop_index("ix_conversations_user_grouped", table_name="conversations")
    op.drop_index("ix_conversations_group_id", table_name="conversations")
    op.drop_constraint("fk_conversations_group_id", "conversations", type_="foreignkey")
    op.drop_column("conversations", "group_id")
    op.drop_table("conversation_group_workflows")
    op.drop_table("conversation_groups")
