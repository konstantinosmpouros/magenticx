"""Attachments: images from other sites, saved on the answer that shows them

Revision ID: 0061_attachment_source_url
Revises: 0060_mcp_web_search_flag
Create Date: 2026-12-03

An answer's Markdown can show a picture from another site
(``![alt](https://…)``). The first time the chat displays it, the bridge
fetches it once through the egress proxy and saves it on that answer as an
attachment with the new ``origin = 'remote_image'``; a reload then shows the
saved copy, with no new fetch (``engine/conversations/remote_images.py``).

* ``attachments.source_url`` — the URL the image was fetched from, exactly as
  the answer wrote it; NULL for every other origin. ``origin`` is a plain
  string column, so the new value needs no DDL.
* ``uq_attachments_remote_image_url`` — unique on (``message_id``,
  ``source_url``) for ``origin = 'remote_image'`` rows only: the save route's
  lookup, and one row per image when two tabs save it at once. Partial, so
  hand-written here (autogenerate ignores ``postgresql_where``).

Additive: a nullable column and an index over rows that do not exist yet; no
existing row changes. Downgrade drops both, and with them only the saved
copies of remote images (the chat then fetches them again).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0061_attachment_source_url"
down_revision: str | None = "0060_mcp_web_search_flag"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("attachments", sa.Column("source_url", sa.String(length=2048), nullable=True))
    op.create_index(
        "uq_attachments_remote_image_url",
        "attachments",
        ["message_id", "source_url"],
        unique=True,
        postgresql_where=sa.text("origin = 'remote_image'"),
    )


def downgrade() -> None:
    # No data is deleted (CLAUDE.md: a destructive migration needs the owner's
    # say-so). Saved images keep their rows with origin 'remote_image', which
    # older code treats as an unknown origin; remove them by hand if needed.
    op.drop_index("uq_attachments_remote_image_url", table_name="attachments")
    op.drop_column("attachments", "source_url")
