"""First-page thumbnails of PDF / Office attachments: attachment_thumbnails

Revision ID: 0074_attachment_thumbnails
Revises: 0073_usage_daily_task_input
Create Date: 2026-12-07

The Artifacts page's cards and the chat's artifact tiles show a PDF, Word or
PowerPoint file as its first page. The page is rendered once (pypdfium2, from
the PDF itself or from the Office file's cached LibreOffice PDF) and kept
here, one WebP row per attachment, deleted with the attachment
(``ON DELETE CASCADE``). ``version`` names the rendering, so a change to it
renders the page again instead of serving the old picture.

Additive only: one new table.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0074_attachment_thumbnails"
down_revision: str | None = "0073_usage_daily_task_input"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "attachment_thumbnails",
        sa.Column("attachment_id", sa.String(), nullable=False),
        sa.Column("version", sa.String(length=16), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["attachment_id"], ["attachments.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("attachment_id"),
    )


def downgrade() -> None:
    op.drop_table("attachment_thumbnails")
