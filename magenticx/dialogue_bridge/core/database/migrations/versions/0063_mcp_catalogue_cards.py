"""MCP catalogue cards: each entry's vendor site (its logo) and category

Revision ID: 0063_mcp_catalogue_cards
Revises: 0062_mcp_more_catalogue
Create Date: 2026-12-04

The catalogue is shown as cards with the vendor's logo and a filter by kind.
Two columns on ``mcp_catalogue_entries``:

* ``site`` — the vendor's own site. Its icon is the entry's logo, fetched and
  cached by the bridge's icon proxy (``engine/conversations/favicons.py``), so
  the browser only ever asks our origin. Named per entry, not taken from the
  server's URL: GitHub's server runs on ``api.githubcopilot.com``, whose icon is
  Copilot's, and Microsoft Learn's on a subdomain with no icon of its own.
* ``category`` — the filter's kind: ``search`` (web search), ``dev`` (code and
  docs) or ``work`` (work apps). Existing rows default to ``dev`` and are set
  below.

Additive; downgrade drops both columns.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0063_mcp_catalogue_cards"
down_revision: str | None = "0062_mcp_more_catalogue"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: (entry id, vendor site, category) for every entry seeded so far.
_CARDS: tuple[tuple[str, str, str], ...] = (
    ("tavily", "tavily.com", "search"),
    ("exa", "exa.ai", "search"),
    ("github", "github.com", "dev"),
    ("huggingface", "huggingface.co", "dev"),
    ("context7", "context7.com", "dev"),
    ("deepwiki", "deepwiki.com", "dev"),
    ("microsoft-learn", "microsoft.com", "dev"),
    ("cloudflare-docs", "cloudflare.com", "dev"),
    ("sentry", "sentry.io", "dev"),
    ("notion", "notion.com", "work"),
    ("linear", "linear.app", "work"),
    ("atlassian", "atlassian.com", "work"),
    ("stripe", "stripe.com", "work"),
)


def upgrade() -> None:
    op.add_column("mcp_catalogue_entries", sa.Column("site", sa.String(253), nullable=True))
    op.add_column("mcp_catalogue_entries", sa.Column(
        "category", sa.String(16), nullable=False, server_default="dev"))
    op.create_check_constraint(
        "ck_mcp_catalogue_entries_category", "mcp_catalogue_entries", "category IN ('search', 'dev', 'work')")
    update = sa.text("UPDATE mcp_catalogue_entries SET site = :site, category = :category WHERE id = :id")
    for entry_id, site, category in _CARDS:
        op.execute(update.bindparams(id=entry_id, site=site, category=category))


def downgrade() -> None:
    op.drop_constraint("ck_mcp_catalogue_entries_category", "mcp_catalogue_entries", type_="check")
    op.drop_column("mcp_catalogue_entries", "category")
    op.drop_column("mcp_catalogue_entries", "site")
