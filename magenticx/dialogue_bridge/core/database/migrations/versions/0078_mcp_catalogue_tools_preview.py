"""MCP catalogue: the tools a server lists, shown before it is added

Revision ID: 0078_mcp_catalogue_tools_preview
Revises: 0077_mcp_tool_off_latency
Create Date: 2026-12-13

Plan 51. A server's page in Plugins shows its tools before the user adds it,
but only tools that are real: ``mcp_catalogue_entries.tools_preview`` holds
``[{name, description, read_only, destructive}]`` per entry, and ``NULL`` for
an entry whose list is not known (the page then says the tools are listed
once it is added). Once added, the server's own approved list replaces the
preview.

**Where the lists come from.** Each list below is the server's own
``tools/list``, read on 2026-12-13 without a key (the servers that list their
tools keyless: free ones and ones whose key is optional or only needed to
call a tool). Names are verbatim; ``read_only`` follows the server's own
``readOnlyHint`` (or, where the server gives none, a plain read: search,
fetch, read); a tool that writes anything is ``destructive``. Descriptions
are short summaries of the server's own, for people rather than models.
Servers that list their tools only after a sign-in (the OAuth entries) and
Tavily (key required) get no preview. Firecrawl's and Hugging Face's lists
are their keyless ones: a key can add tools, which the user sees once added.

Previews are only ever set here, from reviewed code: never from a user's
server, whose list could be anything.

Additive and nullable. Downgrade drops the column.
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0078_mcp_catalogue_tools_preview"
down_revision: str | None = "0077_mcp_tool_off_latency"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _read(name: str, description: str) -> dict:
    """A tool that only reads."""
    return {"name": name, "description": description, "read_only": True, "destructive": False}


def _write(name: str, description: str) -> dict:
    """A tool that changes or sends something."""
    return {"name": name, "description": description, "read_only": False, "destructive": True}


#: entry id -> its tools as the server lists them (2026-12-13).
PREVIEWS: dict[str, list[dict]] = {
    "aws-knowledge": [
        _read("aws___search_documentation", "Search the AWS documentation."),
        _read("aws___read_documentation", "Read an AWS documentation page as Markdown."),
        _read("aws___list_regions", "List every AWS region."),
        _read("aws___get_regional_availability", "Check which AWS services and features a region offers."),
        _read("aws___retrieve_skill", "Fetch an AWS skill: a workflow with its references."),
    ],
    "astro-docs": [
        _read("search_astro_docs", "Search the official Astro framework documentation."),
    ],
    "gitmcp": [
        _read("match_common_libs_owner_repo_mapping", "Find the GitHub repository of a library by its name."),
        _read("fetch_generic_documentation", "Read a GitHub repository's documentation."),
        _read("search_generic_documentation", "Search a GitHub repository's documentation."),
        _read("search_generic_code", "Search a GitHub repository's code."),
        _read("fetch_generic_url_content", "Read a page the documentation links to (respects robots.txt)."),
    ],
    "wolfram": [
        _read("WolframContext", "Look up relevant information from Wolfram."),
        _read("WolframLanguageEvaluator", "Run Wolfram Language code and return the result."),
        _read("WolframAlpha", "Ask Wolfram|Alpha a question in plain language."),
    ],
    "kiwi": [
        _read("search-flight", "Search Kiwi.com for flights between two places on given dates."),
        _write("feedback-to-devs", "Send feedback about the flight search tools to Kiwi.com's developers."),
    ],
    "exa": [
        _read("web_search_exa", "Search the web and get clean text from the top results."),
        _read("web_fetch_exa", "Read web pages as clean Markdown."),
    ],
    "huggingface": [
        _read("hf_whoami", "Show which Hugging Face account and organisations you are signed in as."),
        _read("hub_repo_details", "Details of models, datasets or Spaces: card, license, downloads, files."),
        _read("hf_fs", "Browse the Hub: models, datasets, Spaces, papers and their files."),
    ],
    "context7": [
        _read("resolve-library-id", "Find a library's Context7 id by its name."),
        _read("query-docs", "Get up-to-date documentation and code examples for a library."),
    ],
    "deepwiki": [
        _read("ask_wiki_question", "Ask a question about a GitHub repository, answered from its DeepWiki."),
        _read("read_wiki_contents", "Read a GitHub repository's DeepWiki documentation."),
        _read("read_wiki_structure", "List the documentation topics of a GitHub repository."),
    ],
    "microsoft-learn": [
        _read("microsoft_docs_search", "Search the official Microsoft and Azure documentation."),
        _read("microsoft_docs_fetch", "Read a Microsoft Learn page as Markdown."),
        _read("microsoft_code_sample_search", "Find code samples in the Microsoft Learn documentation."),
    ],
    "cloudflare-docs": [
        _read("search_cloudflare_documentation", "Search the Cloudflare documentation."),
        _read("migrate_pages_to_workers_guide", "Read the guide to moving a Pages project to Workers."),
    ],
    "google-maps": [
        _read("search_places", "Find places, businesses and addresses on Google Maps."),
        _read("lookup_weather", "Weather, air quality and pollen for a place: now, hourly and daily."),
        _read("compute_routes", "Plan a route between places, with distance and travel time."),
        _read("search_along_route", "Find places along a route, such as fuel or coffee on the way."),
        _read("resolve_names", "Turn landmark names or addresses into Google Maps places."),
        _read("resolve_maps_urls", "Turn Google Maps links into places."),
    ],
    "firecrawl": [
        _read("firecrawl_scrape", "Read one web page as Markdown, HTML or links."),
        _read("firecrawl_search", "Search the web and read the pages found."),
        _read("firecrawl_parse", "Turn a document (PDF, Word, spreadsheet, HTML) into Markdown or JSON."),
    ],
}


def upgrade() -> None:
    """Add the column and seed the known lists."""
    op.add_column("mcp_catalogue_entries",
                  sa.Column("tools_preview", postgresql.JSONB(none_as_null=True), nullable=True))
    update = sa.text("UPDATE mcp_catalogue_entries SET tools_preview = CAST(:preview AS JSONB) WHERE id = :id")
    for entry_id, tools in PREVIEWS.items():
        op.execute(update.bindparams(id=entry_id, preview=json.dumps(tools)))


def downgrade() -> None:
    """Drop the column."""
    op.drop_column("mcp_catalogue_entries", "tools_preview")
