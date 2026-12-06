"""Message embeddings of any dimension, tagged with the producing model's spec

Revision ID: 0067_embeddings_any_dimension
Revises: 0066_user_agent_model_overrides
Create Date: 2026-12-05

Plan 47 phase 4: conversation embeddings move from one shared OpenAI model
(``text-embedding-3-small``, 1536 dims) to each user's own embedding model,
whose vectors may have any length. Hand-written (autogenerate cannot express
expression or partial HNSW indexes).

* ``embedding`` becomes ``vector`` without a fixed dimension; ``dimensions``
  records each row's length (backfilled from ``vector_dims``).
* ``model`` now holds the full spec: the existing rows (made by the shared key's
  ``text-embedding-3-small``) become ``openai:text-embedding-3-small`` — kept,
  and still searchable by a user who picks that model. Nothing is deleted.
* The single ``ix_message_embeddings_hnsw`` (on ``vector(1536)``) is replaced by
  partial HNSW cosine indexes, one per common dimension, on an expression cast
  (pgvector's way to index mixed dimensions): 768, 1024, 1536 as ``vector(N)``,
  3072 as ``halfvec(3072)`` (HNSW on ``vector`` stops at 2000 dims; ``halfvec``
  needs pgvector ≥ 0.7 — the image has 0.8). A search uses the same expression.
  Other dimensions are searched exactly (still filtered by user and model); a
  new common dimension is one more migration like this one.
* ``ix_message_embeddings_model`` serves the per-model filters.

Downgrade returns to ``vector(1536)`` and deletes the vectors of any other
length first (they cannot be stored in that column) — run it only knowingly.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0067_embeddings_any_dimension"
down_revision: str | None = "0066_user_agent_model_overrides"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: Dimensions indexed as ``vector(N)`` (HNSW limit 2000) and as ``halfvec(N)`` (limit 4000).
VECTOR_INDEX_DIMENSIONS = (768, 1024, 1536)
HALFVEC_INDEX_DIMENSIONS = (3072,)


def upgrade() -> None:
    """Make the column dimension-free, add ``dimensions``, spec the model, index per dimension."""
    op.execute("DROP INDEX IF EXISTS ix_message_embeddings_hnsw")
    op.execute("ALTER TABLE message_embeddings ALTER COLUMN embedding TYPE vector")
    op.add_column("message_embeddings", sa.Column("dimensions", sa.Integer(), nullable=True))
    op.execute("UPDATE message_embeddings SET dimensions = vector_dims(embedding)")
    op.alter_column("message_embeddings", "dimensions", nullable=False)
    op.execute("UPDATE message_embeddings SET model = 'openai:' || model WHERE position(':' in model) = 0")
    op.create_index("ix_message_embeddings_model", "message_embeddings", ["model"])
    for dims in VECTOR_INDEX_DIMENSIONS:
        op.execute(
            f"CREATE INDEX ix_message_embeddings_hnsw_{dims} ON message_embeddings "
            f"USING hnsw ((embedding::vector({dims})) vector_cosine_ops) WHERE dimensions = {dims}"
        )
    for dims in HALFVEC_INDEX_DIMENSIONS:
        op.execute(
            f"CREATE INDEX ix_message_embeddings_hnsw_{dims} ON message_embeddings "
            f"USING hnsw ((embedding::halfvec({dims})) halfvec_cosine_ops) WHERE dimensions = {dims}"
        )


def downgrade() -> None:
    """Back to one ``vector(1536)`` column and index (vectors of other lengths are deleted)."""
    for dims in (*VECTOR_INDEX_DIMENSIONS, *HALFVEC_INDEX_DIMENSIONS):
        op.execute(f"DROP INDEX IF EXISTS ix_message_embeddings_hnsw_{dims}")
    op.drop_index("ix_message_embeddings_model", table_name="message_embeddings")
    op.execute("DELETE FROM message_embeddings WHERE dimensions <> 1536")
    op.execute(
        "UPDATE message_embeddings SET model = substr(model, length('openai:') + 1) "
        "WHERE model LIKE 'openai:%'"
    )
    op.drop_column("message_embeddings", "dimensions")
    op.execute("ALTER TABLE message_embeddings ALTER COLUMN embedding TYPE vector(1536)")
    op.execute(
        "CREATE INDEX ix_message_embeddings_hnsw ON message_embeddings "
        "USING hnsw (embedding vector_cosine_ops)"
    )
