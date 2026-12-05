"""Per-user model choice per agent slot: user_agent_model_overrides

Revision ID: 0066_user_agent_model_overrides
Revises: 0065_user_providers
Create Date: 2026-12-05

Plan 47 §4 / §3.5, phase 5. A user may run any agent — a platform agent too —
on a model of their own choosing, per model slot (``main``, a sub-agent path,
``summarizer``). One row per (user, agent slug, slot), holding the model spec
(``<provider>:<model>``); no row = the agent's default for that slot. The
choice is the user's alone and cascades with the account.

Additive; downgrade drops the table.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0066_user_agent_model_overrides"
down_revision: str | None = "0065_user_providers"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create ``user_agent_model_overrides`` keyed on (user_id, agent_slug, slot)."""
    op.create_table(
        "user_agent_model_overrides",
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("agent_slug", sa.String(length=128), nullable=False),
        sa.Column("slot", sa.String(length=256), nullable=False),
        sa.Column("model_spec", sa.String(length=256), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "agent_slug", "slot", name="pk_user_agent_model_overrides"),
    )


def downgrade() -> None:
    """Drop ``user_agent_model_overrides``."""
    op.drop_table("user_agent_model_overrides")
