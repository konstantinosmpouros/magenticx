"""MCP servers a user installed (plan 39 B3): the Plugins page's library

Revision ID: 0055_user_mcp_servers
Revises: 0054_approval_modes
Create Date: 2026-11-28

``user_mcp_servers (user_id, server_id, installed_at)`` — one row per MCP
server a user installed. The bridge hides the tools of a server the user has
not installed (unless the agent declares them, Q6) and keeps their keys out of
the run's ``tool_config.enabled``.

Default installs: every existing user gets every server the gateway runs today
(``tavily``, ``arxiv`` — the server ids the agents service derives from the
tool keys), so no tool an agent uses disappears with the upgrade. New users
start with none installed. The insert lives here, not in code, so nothing
one-shot stays behind.

Downgrade drops the table — the installs only; no other data depends on it
(the per-tool choices in ``user_agent_tool_prefs`` are separate).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0055_user_mcp_servers"
down_revision: str | None = "0054_approval_modes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: The servers the gateway ran when the Plugins page shipped.
_DEFAULT_SERVERS = ("tavily", "arxiv")


def upgrade() -> None:
    op.create_table(
        "user_mcp_servers",
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("server_id", sa.String(length=64), nullable=False),
        sa.Column(
            "installed_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "server_id", name="pk_user_mcp_servers"),
    )
    insert = sa.text(
        "INSERT INTO user_mcp_servers (user_id, server_id) SELECT id, :server_id FROM users"
    )
    for server_id in _DEFAULT_SERVERS:
        op.execute(insert.bindparams(server_id=server_id))


def downgrade() -> None:
    op.drop_table("user_mcp_servers")
