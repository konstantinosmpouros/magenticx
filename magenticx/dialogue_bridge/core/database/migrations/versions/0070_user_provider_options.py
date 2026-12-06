"""Non-secret provider settings per user: user_providers.options

Revision ID: 0070_user_provider_options
Revises: 0069_user_model_servers
Create Date: 2026-12-05

Plan 47. Some keys need a setting next to them to work: an Anthropic key that
is not scoped to a workspace must send ``anthropic-workspace-id`` with every
call. The value is not a secret (a workspace id), so it is stored on the
provider's own row as ``{"workspace_id": "…"}`` and sent in the
``X-Provider-Options`` header, never with the key.

Additive and nullable. Downgrade drops the column (the workspace ids are lost).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0070_user_provider_options"
down_revision: str | None = "0069_user_model_servers"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable JSONB column."""
    op.add_column("user_providers", sa.Column("options", postgresql.JSONB(none_as_null=True), nullable=True))


def downgrade() -> None:
    """Drop the column."""
    op.drop_column("user_providers", "options")
