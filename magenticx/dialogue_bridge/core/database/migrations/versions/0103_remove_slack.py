"""Slack leaves the catalogue

Revision ID: 0103_remove_slack
Revises: 0102_outlook_connector
Create Date: 2026-12-30

The entry came with ``0088`` and was never usable: Slack needs an app of the
installation's own and none was ever registered, so it only stood under "Coming
later". It is kept only where somebody's server came from it.

Downgrade adds the entry back as ``0088`` wrote it.
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0103_remove_slack"
down_revision: str | None = "0102_outlook_connector"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_READ_SCOPES = [
    "search:read.public", "search:read.private", "search:read.mpim", "search:read.im", "search:read.files",
    "search:read.users", "channels:read", "groups:read", "mpim:read", "im:read", "channels:history",
    "groups:history", "mpim:history", "im:history", "canvases:read", "files:read", "users:read", "users:read.email",
]
_CONNECTOR = {
    "client": "slack",
    "scopes": {"read": _READ_SCOPES, "write": [*_READ_SCOPES, "chat:write", "canvases:write", "reactions:write"]},
    "tools": {
        "read": [
            "slack_search_public", "slack_search_public_and_private", "slack_search_channels", "slack_search_users",
            "slack_read_channel", "slack_read_thread", "slack_read_canvas", "slack_read_user_profile",
        ],
        "others": "guarded",
    },
    "auth_method": "client_secret_post",
    "revoke_url": "https://slack.com/api/auth.revoke",
    "account": "team",
}


def upgrade() -> None:
    """Remove the entry, unless somebody's server came from it."""
    op.execute(
        "DELETE FROM mcp_catalogue_entries WHERE id = 'slack' "
        "AND NOT EXISTS (SELECT 1 FROM user_mcp_servers WHERE catalogue_id = 'slack')"
    )


def downgrade() -> None:
    """Add the entry back."""
    op.execute(sa.text(
        "INSERT INTO mcp_catalogue_entries (id, kind, display_name, description, url, auth_type, oauth, "
        "tools_hint, connector, web_search, site, category) VALUES "
        "('slack', 'vendor_remote', 'Slack', :description, 'https://mcp.slack.com/mcp', 'oauth', "
        "CAST(:oauth AS JSONB), CAST(:hint AS JSONB), CAST(:connector AS JSONB), false, 'slack.com', 'comms') "
        "ON CONFLICT (id) DO NOTHING"
    ).bindparams(
        description="Search and read your channels and messages, and post when you approve it.",
        oauth=json.dumps({"registration": ["preregistered"]}),
        hint=json.dumps(["search", "read channels", "send messages"]),
        connector=json.dumps(_CONNECTOR),
    ))
