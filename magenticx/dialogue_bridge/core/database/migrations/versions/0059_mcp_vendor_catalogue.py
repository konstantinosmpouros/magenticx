"""MCP catalogue: the reviewed vendor remote servers

Revision ID: 0059_mcp_vendor_catalogue
Revises: 0058_user_mcp_registry
Create Date: 2026-12-02

Plan 46 D5. Each entry is a vendor's **official remote MCP server**: the user
connects it with their own account (OAuth, or a token for GitHub) and we run
no instance of it. URLs checked against each vendor's documentation on
2026-12-02:

=============  ===========================================  =====================
GitHub         ``https://api.githubcopilot.com/mcp/``       token (a PAT). OAuth
                                                            needs our own GitHub
                                                            OAuth app (no DCR)
Notion         ``https://mcp.notion.com/mcp``               OAuth
Linear         ``https://mcp.linear.app/mcp``               OAuth (DCR)
Atlassian      ``https://mcp.atlassian.com/v2/mcp``         OAuth (the endpoint
                                                            Atlassian now
                                                            recommends; v1 stays
                                                            supported)
Sentry         ``https://mcp.sentry.dev/mcp``               OAuth
Stripe         ``https://mcp.stripe.com``                   OAuth (CIMD / DCR)
=============  ===========================================  =====================

Slack and Google Workspace are left out: neither offers dynamic registration,
so each needs an OAuth app the owner registers first (``MCP_OAUTH_CLIENTS``).

``oauth.registration`` lists how our client may register, in the spec's order
(``preregistered`` → ``cimd`` → ``dcr``); ``oauth.scopes`` empty means the
scopes the server's protected-resource metadata advertises. Logos are not
shipped yet (the UI shows its generic tile).

Additive. Downgrade deletes the entries, and first the users' servers added
from them (they reference the entry); their stored secrets stay until the
account purge, unreadable by any older release that has no such servers.
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0059_mcp_vendor_catalogue"
down_revision: str | None = "0058_user_mcp_registry"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OAUTH = {"registration": ["preregistered", "cimd", "dcr"], "scopes": []}

_ENTRIES = (
    {
        "id": "github",
        "display_name": "GitHub",
        "description": "Repositories, issues, pull requests and code search on GitHub, with your personal access token.",
        "url": "https://api.githubcopilot.com/mcp/",
        "auth_type": "token",
        # OAuth only with a pre-registered GitHub OAuth app (MCP_OAUTH_CLIENTS).
        "oauth": {"registration": ["preregistered"], "scopes": []},
        "tools_hint": ["search_repositories", "list_issues", "create_issue", "create_pull_request"],
    },
    {
        "id": "notion",
        "display_name": "Notion",
        "description": "Search, read and update the pages and databases of your Notion workspace.",
        "url": "https://mcp.notion.com/mcp",
        "auth_type": "oauth",
        "oauth": _OAUTH,
        "tools_hint": ["notion-search", "notion-fetch", "notion-create-pages", "notion-update-page"],
    },
    {
        "id": "linear",
        "display_name": "Linear",
        "description": "Find, create and update issues, projects and comments in Linear.",
        "url": "https://mcp.linear.app/mcp",
        "auth_type": "oauth",
        "oauth": _OAUTH,
        "tools_hint": ["list_issues", "get_issue", "create_issue", "list_projects"],
    },
    {
        "id": "atlassian",
        "display_name": "Atlassian",
        "description": "Jira issues and Confluence pages from your Atlassian cloud site.",
        "url": "https://mcp.atlassian.com/v2/mcp",
        "auth_type": "oauth",
        "oauth": _OAUTH,
        "tools_hint": ["searchJiraIssuesUsingJql", "getJiraIssue", "createJiraIssue", "getConfluencePage"],
    },
    {
        "id": "sentry",
        "display_name": "Sentry",
        "description": "Errors, issues and performance data from your Sentry organisation.",
        "url": "https://mcp.sentry.dev/mcp",
        "auth_type": "oauth",
        "oauth": _OAUTH,
        "tools_hint": ["find_organizations", "search_issues", "get_issue_details", "search_events"],
    },
    {
        "id": "stripe",
        "display_name": "Stripe",
        "description": "Customers, payments, invoices and the Stripe docs, from your Stripe account.",
        "url": "https://mcp.stripe.com",
        "auth_type": "oauth",
        "oauth": _OAUTH,
        "tools_hint": ["list_customers", "list_payment_intents", "create_invoice", "search_stripe_documentation"],
    },
)


def upgrade() -> None:
    insert = sa.text(
        "INSERT INTO mcp_catalogue_entries (id, kind, display_name, description, logo, url, auth_type, "
        "oauth, tools_hint) VALUES (:id, 'vendor_remote', :display_name, :description, NULL, :url, :auth_type, "
        "CAST(:oauth AS JSONB), CAST(:tools_hint AS JSONB))"
    )
    for entry in _ENTRIES:
        op.execute(insert.bindparams(
            **{**entry, "oauth": json.dumps(entry["oauth"]), "tools_hint": json.dumps(entry["tools_hint"])}
        ))


def downgrade() -> None:
    ids = tuple(entry["id"] for entry in _ENTRIES)
    # A user's server that came from one of these entries references it.
    op.execute(
        sa.text("DELETE FROM user_mcp_servers WHERE catalogue_id IN :ids").bindparams(
            sa.bindparam("ids", value=ids, expanding=True)
        )
    )
    op.execute(
        sa.text("DELETE FROM mcp_catalogue_entries WHERE id IN :ids").bindparams(
            sa.bindparam("ids", value=ids, expanding=True)
        )
    )
