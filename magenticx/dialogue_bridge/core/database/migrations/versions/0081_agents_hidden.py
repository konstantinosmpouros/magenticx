"""Hidden platform agents (never in the agent picker)

Revision ID: 0081_agents_hidden
Revises: 0080_workflow_triggers
Create Date: 2026-12-14

Plan 50 R10.

* ``agents.hidden``: a platform agent the user never picks — the Workflow
  builder, which runs only through its ``/workflow`` command (and replies to
  its own answers). Synced from the agents service's manifest; the
  ``GET /v1/agents`` picker list leaves it out. Default ``false``, so every
  existing row is unchanged.

Downgrade drops the column.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0081_agents_hidden"
down_revision: str | None = "0080_workflow_triggers"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add ``agents.hidden`` (false for every existing row)."""
    op.add_column("agents", sa.Column("hidden", sa.Boolean(), nullable=False, server_default=sa.text("false")))


def downgrade() -> None:
    """Drop ``agents.hidden``."""
    op.drop_column("agents", "hidden")
