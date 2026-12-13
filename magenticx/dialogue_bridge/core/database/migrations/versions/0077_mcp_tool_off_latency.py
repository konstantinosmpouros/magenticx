"""MCP servers: tools switched off for every agent, and the last response time

Revision ID: 0077_mcp_tool_off_latency
Revises: 0076_mcp_catalogue_categories
Create Date: 2026-12-13

Plan 51 (the Plugins redesign). Two nullable columns on ``user_mcp_servers``:

* ``disabled_tools`` (JSONB): the server's own tool names the user switched
  off on its Plugins page. Off there means off on every agent: the bridge
  carries the list in every run's MCP bundle and the agents service never
  binds those tools. ``NULL`` = every tool on.
* ``last_latency_ms`` (INTEGER): how long the last successful test or daily
  re-list took (connect + handshake + tools/list), shown as "Response".

Additive and nullable. Downgrade drops both (the switched-off tools come back
on, as they were before plan 51).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0077_mcp_tool_off_latency"
down_revision: str | None = "0076_mcp_catalogue_categories"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the two nullable columns."""
    op.add_column("user_mcp_servers",
                  sa.Column("disabled_tools", postgresql.JSONB(none_as_null=True), nullable=True))
    op.add_column("user_mcp_servers", sa.Column("last_latency_ms", sa.Integer(), nullable=True))


def downgrade() -> None:
    """Drop them."""
    op.drop_column("user_mcp_servers", "last_latency_ms")
    op.drop_column("user_mcp_servers", "disabled_tools")
