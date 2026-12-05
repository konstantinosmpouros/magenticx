"""Model providers per user: user_providers

Revision ID: 0065_user_providers
Revises: 0064_user_interests
Create Date: 2026-12-05

Plan 47 §4, phase 1. One row per (user, provider) the user configured:
OpenAI, Anthropic, Google, xAI or an admin-defined OpenAI-compatible endpoint
(``endpoint:<id>``). No row means ``not_configured``. The key is a plan 46
``user_secrets`` row (``purpose = llm_provider:<provider_id>:api_key``), so
this table holds no secret: ``secret_id`` points at it (``ON DELETE SET
NULL``; null for a keyless endpoint).

The state is derived from ``enabled`` + ``validation`` (+ ``disabled_at``),
never stored twice; the CHECK forbids switching on a key no test has passed.
``models`` keeps the model ids the provider listed for the key at the last
check. ``(enabled, validation)`` is indexed for the daily check of active
providers.

Additive; downgrade drops the table.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0065_user_providers"
down_revision: str | None = "0064_user_interests"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create ``user_providers`` with its unique pair, its CHECKs and the active-check index."""
    op.create_table(
        "user_providers",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("provider_id", sa.String(length=48), nullable=False),
        sa.Column("secret_id", sa.String(), nullable=True),
        sa.Column("enabled", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("validation", sa.String(length=16), server_default="unchecked", nullable=False),
        sa.Column("validated_at", sa.DateTime(), nullable=True),
        sa.Column("last_checked_at", sa.DateTime(), nullable=True),
        sa.Column("broken_at", sa.DateTime(), nullable=True),
        sa.Column("disabled_at", sa.DateTime(), nullable=True),
        sa.Column("broken_reason", sa.String(length=32), nullable=True),
        sa.Column("models", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("models_fetched_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint(
            "validation IN ('unchecked', 'passed', 'failed_auth')", name="ck_user_providers_validation"
        ),
        sa.CheckConstraint(
            "NOT (enabled AND validation = 'unchecked')", name="ck_user_providers_enabled_needs_test"
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["secret_id"], ["user_secrets.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "provider_id", name="uq_user_providers_user_provider"),
    )
    op.create_index("ix_user_providers_user_id", "user_providers", ["user_id"], unique=False)
    op.create_index("ix_user_providers_active_check", "user_providers", ["enabled", "validation"], unique=False)


def downgrade() -> None:
    """Drop ``user_providers`` (the keys themselves stay in ``user_secrets`` until removed)."""
    op.drop_index("ix_user_providers_active_check", table_name="user_providers")
    op.drop_index("ix_user_providers_user_id", table_name="user_providers")
    op.drop_table("user_providers")
