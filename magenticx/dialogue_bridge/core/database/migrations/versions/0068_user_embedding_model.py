"""Each user's embedding model: user_providers.embedding_model

Revision ID: 0068_user_embedding_model
Revises: 0067_embeddings_any_dimension
Create Date: 2026-12-05

Plan 47 phase 4. A user picks one embedding model in Settings → Keys &
providers, from an active provider that offers one; conversation search and
``search_past_conversations`` run on it. It is stored on the provider's own row
(the spec, e.g. ``openai:text-embedding-3-small``), so removing the provider
removes the choice, and a partial unique index keeps it to one per user.

Additive; nobody has a choice yet, so semantic search is off for everyone until
they pick a model. Downgrade drops the index and the column.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0068_user_embedding_model"
down_revision: str | None = "0067_embeddings_any_dimension"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable column and the one-per-user partial unique index."""
    op.add_column("user_providers", sa.Column("embedding_model", sa.String(length=256), nullable=True))
    op.create_index(
        "uq_user_providers_embedding_choice",
        "user_providers",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("embedding_model IS NOT NULL"),
    )


def downgrade() -> None:
    """Drop the index and the column (the choices are lost)."""
    op.drop_index("uq_user_providers_embedding_choice", table_name="user_providers")
    op.drop_column("user_providers", "embedding_model")
