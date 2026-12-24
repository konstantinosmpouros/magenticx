"""Connector profiles, and Gmail, Google Drive, Google Calendar and Slack

Revision ID: 0088_google_slack_connectors
Revises: 0087_revoked_sessions
Create Date: 2026-12-23

Plan 53. ``mcp_catalogue_entries.connector`` holds what we reviewed about a
connector: its access levels (the scopes of "Read only" and "Read & write"),
the rule of each of its tools and what its sign-in needs
(``engine.agents.connector_profiles`` reads it). NULL, the value of every
existing row, means nothing was reviewed: the provider's page decides and
every tool asks first.

Four entries come with one. Their providers issue no client by themselves, so
each needs the platform's own app (``MCP_OAUTH_CLIENTS``, keys ``google`` and
``slack``); without it the page shows the entry as not available yet.

**Where the lists come from.** The Google servers answer ``tools/list``
without a sign-in; names and what each tool does were read from them on
2026-12-23, the descriptions are ours. Slack answers only to a signed-in app
and its documentation names no tools for reading or sending, so it gets no
preview, and every tool whose name we do not know always asks.

**The rules.** Guarded (asks in every mode): what reaches other people or
throws something away. That includes creating and changing calendar events,
which emails their guests. Gmail's ``create_filter`` is never offered: a
filter forwards or hides mail silently, long after the conversation ended.

Downgrade removes the four entries, the servers users made from them, and the
column.
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0088_google_slack_connectors"
down_revision: str | None = "0087_revoked_sessions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_GOOGLE = "https://www.googleapis.com/auth/"
#: Who signed in, for the label "maria@example.com": nothing else is read from it.
_IDENTITY = ["openid", "email"]

#: name -> (description, rule); the rule is read, write, guarded or blocked.
_Tools = dict[str, tuple[str, str]]

GMAIL: _Tools = {
    "search_threads": ("Search your email.", "read"),
    "get_thread": ("Read a whole email thread.", "read"),
    "get_message": ("Read one email.", "read"),
    "list_drafts": ("List your drafts.", "read"),
    "get_draft": ("Read a draft.", "read"),
    "list_labels": ("List your labels.", "read"),
    "list_filters": ("List your email filters.", "read"),
    "create_draft": ("Write a draft, without sending it.", "write"),
    "update_draft": ("Change a draft.", "write"),
    "label_thread": ("Add labels to a thread.", "write"),
    "unlabel_thread": ("Remove labels from a thread.", "write"),
    "label_message": ("Add labels to an email.", "write"),
    "unlabel_message": ("Remove labels from an email.", "write"),
    "update_message_labels": ("Add and remove an email's labels.", "write"),
    "create_label": ("Create a label.", "write"),
    "update_label": ("Change a label's name, colour or visibility.", "write"),
    "untrash_thread": ("Take a thread out of the Trash.", "write"),
    "untrash_message": ("Take an email out of the Trash.", "write"),
    "unmark_thread_spam": ("Mark a thread as not spam.", "write"),
    "unmark_message_spam": ("Mark an email as not spam.", "write"),
    "send_message": ("Send an email.", "guarded"),
    "reply": ("Reply to an email.", "guarded"),
    "forward": ("Forward an email.", "guarded"),
    "trash_thread": ("Move a thread to the Trash.", "guarded"),
    "trash_message": ("Move an email to the Trash.", "guarded"),
    "mark_thread_spam": ("Mark a thread as spam.", "guarded"),
    "mark_message_spam": ("Mark an email as spam.", "guarded"),
    "apply_sensitive_thread_label": ("Put a thread in Trash or Spam.", "guarded"),
    "apply_sensitive_message_label": ("Put an email in Trash or Spam.", "guarded"),
    "create_filter": ("Create an email filter.", "blocked"),
}

DRIVE: _Tools = {
    "search_files": ("Search your files.", "read"),
    "list_recent_files": ("List your recent files.", "read"),
    "read_file_content": ("Read a file's text and comments.", "read"),
    "download_file_content": ("Download a file.", "read"),
    "get_file_metadata": ("See a file's details.", "read"),
    "get_file_permissions": ("See who can open a file.", "read"),
    "list_file_revisions": ("List a file's versions.", "read"),
    "list_shared_drives": ("List your shared drives.", "read"),
    "get_shared_drive_metadata": ("See a shared drive's details.", "read"),
    "create_file": ("Create or upload a file.", "write"),
    "copy_file": ("Copy a file.", "write"),
    "update_file": ("Change a file's name or details.", "write"),
    "upload_file_revision": ("Save a new version of a file.", "write"),
    "add_comment_reply": ("Reply to a comment.", "write"),
    "resolve_comment_thread": ("Resolve or reopen a comment.", "write"),
    "share_file": ("Share a file with people.", "guarded"),
    "request_access": ("Ask a file's owner for access.", "guarded"),
    "trash_file": ("Move a file to the Trash.", "guarded"),
}

CALENDAR: _Tools = {
    "list_events": ("List your events.", "read"),
    "search_events": ("Search your events.", "read"),
    "get_event": ("Read one event.", "read"),
    "list_calendars": ("List your calendars.", "read"),
    "suggest_time": ("Find a time that suits everyone.", "read"),
    "respond_to_event": ("Accept or decline an invitation.", "write"),
    "create_event": ("Create an event and invite people.", "guarded"),
    "update_event": ("Change an event.", "guarded"),
    "delete_event": ("Delete an event.", "guarded"),
}

#: Slack's tools as its connected clients see them; not in Slack's documentation, so only the
#: reads are listed and every other name is guarded.
SLACK_READS = [
    "slack_search_public", "slack_search_public_and_private", "slack_search_channels", "slack_search_users",
    "slack_read_channel", "slack_read_thread", "slack_read_canvas", "slack_read_user_profile",
]
_SLACK_READ_SCOPES = [
    "search:read.public", "search:read.private", "search:read.mpim", "search:read.im", "search:read.files",
    "search:read.users", "channels:read", "groups:read", "mpim:read", "im:read", "channels:history",
    "groups:history", "mpim:history", "im:history", "canvases:read", "files:read", "users:read", "users:read.email",
]


def _rules(tools: _Tools) -> dict[str, list[str]]:
    """The profile's tool lists; a ``write`` needs no listing, it is what an unlisted tool is."""
    return {rule: [name for name, (_, given) in tools.items() if given == rule] for rule in ("read", "guarded", "blocked")}


def _preview(tools: _Tools) -> list[dict]:
    """``tools_preview`` of the tools that are offered."""
    return [
        {"name": name, "description": description, "read_only": rule == "read", "destructive": rule != "read"}
        for name, (description, rule) in tools.items() if rule != "blocked"
    ]


def _google(tools: _Tools, *, read: list[str], write: list[str]) -> dict:
    """A Google server's profile: one app for all three, a refresh token asked for each time."""
    return {
        "client": "google",
        "scopes": {
            "read": _IDENTITY + [_GOOGLE + name for name in read],
            "write": _IDENTITY + [_GOOGLE + name for name in read + write],
        },
        "tools": _rules(tools),
        # Google answers a repeated consent with a refresh token only when the consent is shown again.
        "authorize": {"access_type": "offline", "prompt": "select_account consent"},
        "auth_method": "client_secret_post",
        "account": "id_token",
    }


ENTRIES: list[dict] = [
    {
        "id": "gmail", "display_name": "Gmail", "site": "gmail.com", "category": "comms",
        "description": "Search and read your email, write drafts, and send when you approve it.",
        "url": "https://gmailmcp.googleapis.com/mcp/v1",
        "tools": GMAIL, "hint": ["search_threads", "get_thread", "create_draft", "send_message"],
        "connector": _google(GMAIL, read=["gmail.readonly"], write=["gmail.compose", "gmail.modify"]),
    },
    {
        "id": "google-drive", "display_name": "Google Drive", "site": "drive.google.com", "category": "productivity",
        "description": "Search and read your files, create new ones, and share when you approve it.",
        "url": "https://drivemcp.googleapis.com/mcp/v1",
        "tools": DRIVE, "hint": ["search_files", "read_file_content", "create_file", "share_file"],
        "connector": _google(DRIVE, read=["drive.readonly"], write=["drive.file"]),
    },
    {
        "id": "google-calendar", "display_name": "Google Calendar", "site": "calendar.google.com",
        "category": "productivity",
        "description": "See your events, find a free time, and create or change events when you approve it.",
        "url": "https://calendarmcp.googleapis.com/mcp/v1",
        "tools": CALENDAR, "hint": ["list_events", "suggest_time", "create_event"],
        "connector": _google(
            CALENDAR,
            read=["calendar.calendarlist.readonly", "calendar.events.freebusy", "calendar.events.readonly"],
            write=["calendar.events"],
        ),
    },
    {
        "id": "slack", "display_name": "Slack", "site": "slack.com", "category": "comms",
        "description": "Search and read your channels and messages, and post when you approve it.",
        "url": "https://mcp.slack.com/mcp",
        "tools": None, "hint": ["search", "read channels", "send messages"],
        "connector": {
            "client": "slack",
            "scopes": {
                "read": _SLACK_READ_SCOPES,
                "write": _SLACK_READ_SCOPES + ["chat:write", "canvases:write", "reactions:write"],
            },
            "tools": {"read": SLACK_READS, "others": "guarded"},
            "auth_method": "client_secret_post",
            "revoke_url": "https://slack.com/api/auth.revoke",
            "account": "team",
        },
    },
]


def upgrade() -> None:
    """Add the column and the four entries."""
    op.add_column(
        "mcp_catalogue_entries", sa.Column("connector", postgresql.JSONB(none_as_null=True), nullable=True)
    )
    insert = sa.text(
        "INSERT INTO mcp_catalogue_entries (id, kind, display_name, description, url, auth_type, oauth, "
        "tools_hint, tools_preview, connector, web_search, site, category) VALUES "
        "(:id, 'vendor_remote', :display_name, :description, :url, 'oauth', CAST(:oauth AS JSONB), "
        "CAST(:tools_hint AS JSONB), CAST(:tools_preview AS JSONB), CAST(:connector AS JSONB), false, :site, :category)"
    )
    for entry in ENTRIES:
        op.execute(insert.bindparams(
            **{key: entry[key] for key in ("id", "display_name", "description", "url", "site", "category")},
            oauth=json.dumps({"registration": ["preregistered"]}),
            tools_hint=json.dumps(entry["hint"]),
            tools_preview=json.dumps(_preview(entry["tools"])) if entry["tools"] else None,
            connector=json.dumps(entry["connector"]),
        ))


def downgrade() -> None:
    """Remove the four entries (and the servers made from them), then the column."""
    ids = sa.bindparam("ids", value=tuple(entry["id"] for entry in ENTRIES), expanding=True)
    # A user's server that came from one of these entries references it.
    op.execute(sa.text("DELETE FROM user_mcp_servers WHERE catalogue_id IN :ids").bindparams(ids))
    op.execute(sa.text("DELETE FROM mcp_catalogue_entries WHERE id IN :ids").bindparams(ids))
    op.drop_column("mcp_catalogue_entries", "connector")
