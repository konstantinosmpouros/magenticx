"""Per-user MCP registry: mcp_catalogue_entries, registry columns, Tavily and arXiv dropped

Revision ID: 0058_user_mcp_registry
Revises: 0057_user_secrets
Create Date: 2026-12-02

Plan 46 Part D (D1). Three changes, one transaction:

* **``mcp_catalogue_entries``** — the remote MCP servers the platform offers
  to add, seeded and changed only by migrations (``kind = 'vendor_remote'``,
  the only kind). There are no built-in servers: every server is a remote one
  the user adds to their own registry. The vendor entries are seeded in
  ``0059``.
* **``user_mcp_servers`` becomes the registry**: kind, catalogue id, display
  name, URL, auth type and custom header name, enabled / trusted, health and
  the last check, the tool snapshot and its hash, the non-secret OAuth
  settings, created / updated. Index ``(user_id, enabled)`` for the per-run
  read.
* **Tavily and arXiv are dropped** (confirmed with the user 2026-12-02): the
  platform runs no MCP server of its own any more, and holds no Tavily key.
  Plan 39's installs (``0055``) only ever named these two servers, so their
  ``user_mcp_servers`` rows and every ``tavily/…`` and ``arxiv/…`` key in
  ``user_agent_tool_prefs`` (one row per (user, agent, tool) — no JSON lists
  to rewrite) are deleted. A user who wants either adds its remote server as
  their own, with their own key.

Downgrade drops the new columns and the catalogue table; the deleted Tavily
and arXiv rows are not restored (the servers they pointed at no longer exist).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0058_user_mcp_registry"
down_revision: str | None = "0057_user_secrets"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: The servers plan 39 installed (``0055``), both run by the platform and both gone.
_DROPPED_SERVERS = ("tavily", "arxiv")


def upgrade() -> None:
    op.create_table(
        "mcp_catalogue_entries",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("display_name", sa.String(length=80), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("logo", sa.String(length=256), nullable=True),
        sa.Column("url", sa.String(length=2048), nullable=True),
        sa.Column("auth_type", sa.String(length=16), server_default="none", nullable=False),
        sa.Column("oauth", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("tools_hint", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("kind IN ('vendor_remote')", name="ck_mcp_catalogue_entries_kind"),
        sa.CheckConstraint("auth_type IN ('none', 'token', 'oauth')", name="ck_mcp_catalogue_entries_auth_type"),
    )

    # Tavily and arXiv are gone: their installs and every per-agent choice about their tools.
    for server_id in _DROPPED_SERVERS:
        op.execute(sa.text("DELETE FROM user_mcp_servers WHERE server_id = :server_id").bindparams(
            server_id=server_id))
        op.execute(sa.text(
            "DELETE FROM user_agent_tool_prefs WHERE substr(tool_key, 1, :length) = :prefix"
        ).bindparams(length=len(server_id) + 1, prefix=f"{server_id}/"))

    for column in (
        sa.Column("kind", sa.String(length=16), server_default="catalogue", nullable=False),
        sa.Column("catalogue_id", sa.String(length=64), nullable=True),
        sa.Column("display_name", sa.String(length=80), nullable=True),
        sa.Column("url", sa.String(length=2048), nullable=True),
        sa.Column("auth_type", sa.String(length=16), server_default="none", nullable=False),
        sa.Column("auth_header", sa.String(length=64), nullable=True),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("trusted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("health", sa.String(length=16), server_default="unknown", nullable=False),
        sa.Column("last_checked_at", sa.DateTime(), nullable=True),
        sa.Column("last_error_code", sa.String(length=32), nullable=True),
        sa.Column("tools_snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("tools_hash", sa.String(length=64), nullable=True),
        sa.Column("oauth", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
    ):
        op.add_column("user_mcp_servers", column)

    op.create_foreign_key(
        "fk_user_mcp_servers_catalogue_id", "user_mcp_servers", "mcp_catalogue_entries",
        ["catalogue_id"], ["id"],
    )
    op.create_check_constraint("ck_user_mcp_servers_kind", "user_mcp_servers", "kind IN ('catalogue', 'remote')")
    op.create_check_constraint(
        "ck_user_mcp_servers_auth_type", "user_mcp_servers", "auth_type IN ('none', 'token', 'header', 'oauth')"
    )
    op.create_index("ix_user_mcp_servers_user_enabled", "user_mcp_servers", ["user_id", "enabled"])


def downgrade() -> None:
    op.drop_index("ix_user_mcp_servers_user_enabled", table_name="user_mcp_servers")
    op.drop_constraint("ck_user_mcp_servers_auth_type", "user_mcp_servers", type_="check")
    op.drop_constraint("ck_user_mcp_servers_kind", "user_mcp_servers", type_="check")
    op.drop_constraint("fk_user_mcp_servers_catalogue_id", "user_mcp_servers", type_="foreignkey")
    # Rows of the user's own remote servers have no meaning in the old table.
    op.execute("DELETE FROM user_mcp_servers WHERE kind = 'remote'")
    for name in (
        "updated_at", "created_at", "oauth", "tools_hash", "tools_snapshot", "last_error_code",
        "last_checked_at", "health", "trusted", "enabled", "auth_header", "auth_type", "url",
        "display_name", "catalogue_id", "kind",
    ):
        op.drop_column("user_mcp_servers", name)
    op.drop_table("mcp_catalogue_entries")
