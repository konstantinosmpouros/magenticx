"""Problems people report with the product

Revision ID: 0111_problem_reports
Revises: 0110_withdraw_notifications
Create Date: 2027-01-02

``problem_reports``: the person's words, one picture if they added it, and what
they were using. It goes with the account (``ON DELETE CASCADE``).

Additive, no backfill. Downgrade drops the table with every report in it.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0111_problem_reports"
down_revision: str | None = "0110_withdraw_notifications"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the table."""
    op.create_table(
        "problem_reports",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("words", sa.Text(), nullable=False),
        sa.Column("source", sa.String(length=8), nullable=False),
        sa.Column("version", sa.String(length=40), nullable=False),
        sa.Column("device", sa.String(length=200), nullable=False),
        sa.Column("picture", sa.LargeBinary(), nullable=True),
        sa.Column("picture_mime", sa.String(length=32), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("source IN ('app', 'web')", name="ck_problem_reports_source"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_problem_reports_user_id"), "problem_reports", ["user_id"], unique=False)
    op.create_index(op.f("ix_problem_reports_created_at"), "problem_reports", ["created_at"], unique=False)


def downgrade() -> None:
    """Drop the table."""
    op.drop_index(op.f("ix_problem_reports_created_at"), table_name="problem_reports")
    op.drop_index(op.f("ix_problem_reports_user_id"), table_name="problem_reports")
    op.drop_table("problem_reports")
