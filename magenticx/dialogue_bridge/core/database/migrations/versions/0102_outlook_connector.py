"""Outlook joins the connectors: mail and calendar, on a server of our own

Revision ID: 0102_outlook_connector
Revises: 0101_connector_activity
Create Date: 2026-12-30

Microsoft runs no public MCP server for Outlook that any account can use, so
this is the first entry whose server is ours: the ``mcp_servers`` container
(``mcp_gateway/servers``), reached at an address only a migration may name.
``kind`` stays ``vendor_remote``: to a user and to a run it is a connector like
Gmail. Microsoft's own API (Graph) is behind it, with the user's own token.

**The sign-in** is Microsoft's, through the platform's own app (key
``microsoft`` in ``MCP_OAUTH_CLIENTS``), for work and personal accounts alike.
The profile names its addresses, since a server of ours has none to discover,
and ``offline_access`` is what brings a refresh token. Microsoft gives apps no
way to cancel one user's access, so a disconnect only deletes the sign-in here.

**The rules.** Names were read from the server (0.205.1) on 2026-12-30, the
descriptions are ours, and ``mcp_gateway/servers/outlook/tools.txt`` serves
exactly these. Guarded (asks in every mode): what reaches other people or
throws something away; creating and changing events included, which emails
their guests.

Downgrade removes the entry and the servers users made from it.
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0102_outlook_connector"
down_revision: str | None = "0101_connector_activity"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: name -> (description, rule); the rule is read, write or guarded.
TOOLS: dict[str, tuple[str, str]] = {
    "list-mail-messages": ("Search and list your email.", "read"),
    "list-mail-folders": ("List your mail folders.", "read"),
    "list-mail-folder-messages": ("List the email in a folder.", "read"),
    "get-mail-message": ("Read one email.", "read"),
    "list-mail-attachments": ("List an email's attachments.", "read"),
    "list-calendars": ("List your calendars.", "read"),
    "get-calendar-view": ("See your events between two dates.", "read"),
    "get-specific-calendar-view": ("See one calendar's events between two dates.", "read"),
    "get-calendar-event": ("Read one event.", "read"),
    "create-draft-email": ("Write a draft, without sending it.", "write"),
    "create-reply-draft": ("Write a reply as a draft.", "write"),
    "update-mail-message": ("Mark an email as read, flag it, or change a draft.", "write"),
    "move-mail-message": ("Move an email to another folder.", "write"),
    "accept-calendar-event": ("Accept an invitation.", "write"),
    "tentatively-accept-calendar-event": ("Answer an invitation with maybe.", "write"),
    "decline-calendar-event": ("Decline an invitation.", "write"),
    "send-mail": ("Send an email.", "guarded"),
    "send-draft-message": ("Send a draft.", "guarded"),
    "reply-mail-message": ("Reply to an email.", "guarded"),
    "reply-all-mail-message": ("Reply to everyone on an email.", "guarded"),
    "forward-mail-message": ("Forward an email.", "guarded"),
    "delete-mail-message": ("Move an email to Deleted Items.", "guarded"),
    "create-calendar-event": ("Create an event and invite people.", "guarded"),
    "update-calendar-event": ("Change an event.", "guarded"),
    "delete-calendar-event": ("Delete an event.", "guarded"),
}

_LOGIN = "https://login.microsoftonline.com/common"
#: Who signed in, and a refresh token.
_IDENTITY = ["openid", "email", "profile", "offline_access"]

PROFILE: dict = {
    "client": "microsoft",
    "scopes": {
        "read": [*_IDENTITY, "Mail.Read", "Calendars.Read"],
        "write": [*_IDENTITY, "Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"],
    },
    "tools": {rule: [name for name, (_, given) in TOOLS.items() if given == rule] for rule in ("read", "guarded")},
    "auth_server": {
        "issuer": f"{_LOGIN}/v2.0",
        "authorization_endpoint": f"{_LOGIN}/oauth2/v2.0/authorize",
        "token_endpoint": f"{_LOGIN}/oauth2/v2.0/token",
    },
    "authorize": {"prompt": "select_account"},
    "auth_method": "client_secret_post",
    "account": "id_token",
}

PREVIEW: list[dict] = [
    {"name": name, "description": description, "read_only": rule == "read", "destructive": rule != "read"}
    for name, (description, rule) in TOOLS.items()
]


def upgrade() -> None:
    """Add the entry."""
    op.execute(sa.text(
        "INSERT INTO mcp_catalogue_entries (id, kind, display_name, description, url, auth_type, oauth, "
        "tools_hint, tools_preview, connector, web_search, site, category) VALUES "
        "('outlook', 'vendor_remote', 'Outlook', :description, 'http://mcp_servers:8101/mcp', 'oauth', "
        "CAST(:oauth AS JSONB), CAST(:hint AS JSONB), CAST(:preview AS JSONB), CAST(:connector AS JSONB), false, "
        "'outlook.com', 'comms')"
    ).bindparams(
        description="Search and read your email and calendar, write drafts, and send when you approve it.",
        oauth=json.dumps({"registration": ["preregistered"]}),
        hint=json.dumps(["list-mail-messages", "get-calendar-view", "create-draft-email", "send-mail"]),
        preview=json.dumps(PREVIEW), connector=json.dumps(PROFILE)))


def downgrade() -> None:
    """Remove the entry, and first the servers users made from it."""
    op.execute("DELETE FROM user_mcp_servers WHERE catalogue_id = 'outlook'")
    op.execute("DELETE FROM mcp_catalogue_entries WHERE id = 'outlook'")
