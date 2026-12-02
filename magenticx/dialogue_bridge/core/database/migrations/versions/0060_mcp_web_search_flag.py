"""MCP servers: the "web search server" flag

Revision ID: 0060_mcp_web_search_flag
Revises: 0059_mcp_vendor_catalogue
Create Date: 2026-12-02

Citations (``[src:ID]``, plan 42) come only from web search tools. Which MCP
servers are web search servers is now data, not a hard-coded list:

* ``mcp_catalogue_entries.web_search`` — set by migrations only. ``tavily``
  is the one web search entry; the vendor entries (GitHub, Notion, Linear,
  Atlassian, Sentry, Stripe) stay false. A user's server added from an entry
  takes the entry's flag.
* ``user_mcp_servers.web_search`` — the user's own choice for a ``remote``
  server ("Searches the web" on the add/edit form). Unused for ``catalogue``
  rows.

The bridge sends the flag in each server's entry of the per-run MCP access
bundle, and the agents service reads only those servers' tool results for
citable sources.

Additive: both columns are ``NOT NULL DEFAULT false``, so every existing row
reads false (no server is cited until marked). Downgrade drops the two
columns.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0060_mcp_web_search_flag"
down_revision: str | None = "0059_mcp_vendor_catalogue"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "mcp_catalogue_entries",
        sa.Column("web_search", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "user_mcp_servers",
        sa.Column("web_search", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.execute("UPDATE mcp_catalogue_entries SET web_search = true WHERE id = 'tavily'")


def downgrade() -> None:
    op.drop_column("user_mcp_servers", "web_search")
    op.drop_column("mcp_catalogue_entries", "web_search")
