"""MCP catalogue: Tavily, Exa and documentation servers; optional keys

Revision ID: 0062_mcp_more_catalogue
Revises: 0061_attachment_source_url
Create Date: 2026-12-04

More reviewed **official remote MCP servers** for the catalogue, so a user picks
them from the list instead of typing a URL. Each was probed through the egress
proxy with the bridge's own connection test on 2026-12-04 (URL rules, then MCP
initialize + tools/list):

===============  =======================================  ===================  ==========
Entry            URL                                      Key                  Web search
===============  =======================================  ===================  ==========
Tavily           ``https://mcp.tavily.com/mcp/``          required, Bearer     yes
Exa              ``https://mcp.exa.ai/mcp``               optional, x-api-key  yes
Hugging Face     ``https://huggingface.co/mcp``           optional, Bearer     no
Context7         ``https://mcp.context7.com/mcp``         optional, Bearer     no
DeepWiki         ``https://mcp.deepwiki.com/mcp``         none                 no
Microsoft Learn  ``https://learn.microsoft.com/api/mcp``  none                 no
Cloudflare Docs  ``https://docs.mcp.cloudflare.com/mcp``  none                 no
===============  =======================================  ===================  ==========

**Optional keys.** Three columns describe a ``token`` entry's key:
``key_header`` (the header it goes in; ``NULL`` = ``Authorization: Bearer``),
``key_optional`` (the server also runs without one, at its free limits) and
``key_url`` (where a user gets a key). A user's server added from an optional
entry starts keyless; a key added later (behind the fresh sign-in, like every
secret) lifts the vendor's free limits.

* **Tavily** needs the user's own key, sent as ``Authorization: Bearer`` (the
  ``token`` kind, like GitHub's). Without one it answers with an OAuth
  challenge; the key keeps it a one-step add. It is a web search server, so its
  results are citable (``[src:ID]``) — the id ``tavily`` is the one migration
  0060 already named.
* **Exa** searches the web with no key, at its free rate limit; a key goes in
  its ``x-api-key`` header.
* **Hugging Face** and **Context7** answer without a key at their free limits;
  a key goes in ``Authorization: Bearer``.
* **DeepWiki, Microsoft Learn, Cloudflare Docs** are free and take no key.

Left out: servers that put the key in the URL (Firecrawl), which our URL rules
refuse, and servers with no official remote endpoint (Brave Search).

Logos are not shipped yet (the UI shows its generic tile). Additive. Downgrade
deletes the entries, and first the users' servers added from them (their
stored secrets stay until the account purge), then drops the three columns.
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0062_mcp_more_catalogue"
down_revision: str | None = "0061_attachment_source_url"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ENTRIES = (
    {
        "id": "tavily",
        "display_name": "Tavily",
        "description": "Web search, page extraction and site crawling for agents, with your Tavily API key.",
        "url": "https://mcp.tavily.com/mcp/",
        "auth_type": "token",
        "key_header": None,
        "key_optional": False,
        "key_url": "https://app.tavily.com/home",
        "web_search": True,
        "tools_hint": ["tavily-search", "tavily-extract", "tavily-crawl", "tavily-map"],
    },
    {
        "id": "exa",
        "display_name": "Exa",
        "description": "Neural web search and page fetching: free without a key, more with yours.",
        "url": "https://mcp.exa.ai/mcp",
        "auth_type": "token",
        "key_header": "x-api-key",
        "key_optional": True,
        "key_url": "https://dashboard.exa.ai/api-keys",
        "web_search": True,
        "tools_hint": ["web_search_exa", "web_fetch_exa"],
    },
    {
        "id": "huggingface",
        "display_name": "Hugging Face",
        "description": "Models, datasets, Spaces and papers on the Hugging Face Hub.",
        "url": "https://huggingface.co/mcp",
        "auth_type": "token",
        "key_header": None,
        "key_optional": True,
        "key_url": "https://huggingface.co/settings/tokens",
        "web_search": False,
        "tools_hint": ["hub_repo_details", "hf_fs", "hf_whoami"],
    },
    {
        "id": "context7",
        "display_name": "Context7",
        "description": "Up-to-date documentation and code examples for libraries and frameworks.",
        "url": "https://mcp.context7.com/mcp",
        "auth_type": "token",
        "key_header": None,
        "key_optional": True,
        "key_url": "https://context7.com/dashboard",
        "web_search": False,
        "tools_hint": ["resolve-library-id", "query-docs"],
    },
    {
        "id": "deepwiki",
        "display_name": "DeepWiki",
        "description": "Ask questions about any public GitHub repository and read its generated wiki.",
        "url": "https://mcp.deepwiki.com/mcp",
        "auth_type": "none",
        "key_header": None,
        "key_optional": False,
        "key_url": None,
        "web_search": False,
        "tools_hint": ["ask_wiki_question", "read_wiki_structure", "read_wiki_contents"],
    },
    {
        "id": "microsoft-learn",
        "display_name": "Microsoft Learn",
        "description": "Search and read Microsoft's official documentation and code samples.",
        "url": "https://learn.microsoft.com/api/mcp",
        "auth_type": "none",
        "key_header": None,
        "key_optional": False,
        "key_url": None,
        "web_search": False,
        "tools_hint": ["microsoft_docs_search", "microsoft_docs_fetch", "microsoft_code_sample_search"],
    },
    {
        "id": "cloudflare-docs",
        "display_name": "Cloudflare Docs",
        "description": "Search Cloudflare's developer documentation.",
        "url": "https://docs.mcp.cloudflare.com/mcp",
        "auth_type": "none",
        "key_header": None,
        "key_optional": False,
        "key_url": None,
        "web_search": False,
        "tools_hint": ["search_cloudflare_documentation"],
    },
)


#: Where a user gets a key for the token entries already in the catalogue.
_EXISTING_KEY_URLS = {"github": "https://github.com/settings/personal-access-tokens"}


def upgrade() -> None:
    op.add_column("mcp_catalogue_entries", sa.Column("key_header", sa.String(64), nullable=True))
    op.add_column("mcp_catalogue_entries", sa.Column(
        "key_optional", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.add_column("mcp_catalogue_entries", sa.Column("key_url", sa.String(256), nullable=True))
    insert = sa.text(
        "INSERT INTO mcp_catalogue_entries (id, kind, display_name, description, logo, url, auth_type, "
        "oauth, tools_hint, web_search, key_header, key_optional, key_url) VALUES (:id, 'vendor_remote', "
        ":display_name, :description, NULL, :url, :auth_type, NULL, CAST(:tools_hint AS JSONB), :web_search, "
        ":key_header, :key_optional, :key_url)"
    )
    for entry in _ENTRIES:
        op.execute(insert.bindparams(**{**entry, "tools_hint": json.dumps(entry["tools_hint"])}))
    for entry_id, key_url in _EXISTING_KEY_URLS.items():
        op.execute(sa.text("UPDATE mcp_catalogue_entries SET key_url = :key_url WHERE id = :id").bindparams(
            key_url=key_url, id=entry_id))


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
    op.drop_column("mcp_catalogue_entries", "key_url")
    op.drop_column("mcp_catalogue_entries", "key_optional")
    op.drop_column("mcp_catalogue_entries", "key_header")
