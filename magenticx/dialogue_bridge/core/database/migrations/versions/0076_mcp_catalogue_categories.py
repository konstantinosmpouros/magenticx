"""MCP catalogue: 59 more vendor servers and finer categories

Revision ID: 0076_mcp_catalogue_categories
Revises: 0075_drop_voice_mode_language
Create Date: 2026-12-13

More reviewed **official remote MCP servers** for the catalogue, and a filter
by what a server is for rather than three broad kinds.

**Categories.** ``search`` / ``dev`` / ``work`` become ``docs``, ``search``,
``dev``, ``data``, ``observability``, ``productivity``, ``comms``, ``content``,
``image``, ``video``, ``audio``, ``3d``, ``finance``, ``automation`` and
``maps``. The 13 entries already seeded are re-categorised in place (``work``
is gone: Notion, Linear and Atlassian are ``productivity``, Stripe
``finance``; the documentation servers move from ``dev`` to ``docs``; Sentry
to ``observability``).

**The new entries.** Every one was probed on 2026-12-13 through the local
egress proxy with the bridge's own connection test (URL rules, then MCP
initialize + tools/list) and, for the OAuth ones, the bridge's own OAuth
discovery (protected-resource metadata, then the authorization server's: an
``issuer`` that matches, ``S256``, and a way for our client to register —
DCR, or CIMD). Only servers that passed are here:

* **No key** (``none``, tools listed): AWS Knowledge, Astro Docs, GitMCP,
  Wolfram, Kiwi.com. ``tools_hint`` is the real tools/list.
* **A key** (``token``): Firecrawl (optional, ``Authorization: Bearer``; its
  keyless tools are scrape and parse), Google Maps (required, Google's
  ``X-Goog-Api-Key`` header; tools listed keyless) and Render (required,
  ``Authorization: Bearer``; Render offers no OAuth client registration).
* **OAuth** (``oauth``, registration ``preregistered`` → ``cimd`` → ``dcr``,
  scopes from the server's metadata): the rest. Their tools/list needs a
  sign-in, so ``tools_hint`` is empty (Perplexity's names its documented
  tools) and the real list is the user's after Connect. PagerDuty,
  ElevenLabs and Leonardo.ai offer CIMD only (no DCR): their sign-in works
  where the bridge's client-metadata URL is public ``https`` (Dennis), not on
  a plain-``http`` local stack.

Web search servers (their results are citable, ``[src:ID]``): Perplexity,
Firecrawl and Parallel.

Left out after the probe: Zoom (no DCR or CIMD: needs an OAuth app we
register first), Stack Overflow (no usable OAuth discovery), Ramp and
Morningstar (their OAuth endpoints fail our URL rules), Black Forest Labs (not
an MCP server at the documented URL), WordPress.com (its OAuth metadata names
a URL with a query string). Servers that need an allowlisted client or our
own OAuth app (Vercel, Figma, Canva, Box, ClickUp, Dropbox, Asana, Slack,
Google Workspace, HubSpot) and per-account URLs (Snowflake, Databricks) were
not added.

Additive for the entries. Downgrade deletes them (and first the users' servers
added from them; their stored secrets stay until the account purge), maps the
categories back to ``search`` / ``dev`` / ``work`` and restores the old check.
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0076_mcp_catalogue_categories"
down_revision: str | None = "0075_drop_voice_mode_language"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: Every category the catalogue filter offers, in the filter's order.
CATEGORIES: tuple[str, ...] = (
    "docs", "search", "dev", "data", "observability", "productivity", "comms", "content",
    "image", "video", "audio", "3d", "finance", "automation", "maps",
)
_OLD_CATEGORIES: tuple[str, ...] = ("search", "dev", "work")

#: The new category of each entry seeded before this migration.
_RECATEGORISED: tuple[tuple[str, str], ...] = (
    ("tavily", "search"),
    ("exa", "search"),
    ("github", "dev"),
    ("huggingface", "dev"),
    ("context7", "docs"),
    ("deepwiki", "docs"),
    ("microsoft-learn", "docs"),
    ("cloudflare-docs", "docs"),
    ("sentry", "observability"),
    ("notion", "productivity"),
    ("linear", "productivity"),
    ("atlassian", "productivity"),
    ("stripe", "finance"),
)

_OAUTH = {"registration": ["preregistered", "cimd", "dcr"], "scopes": []}


def _free(entry_id: str, name: str, site: str, category: str, url: str, description: str,
          tools: list[str]) -> dict:
    """An entry that takes no key."""
    return {"id": entry_id, "display_name": name, "site": site, "category": category, "url": url,
            "description": description, "auth_type": "none", "oauth": None, "key_header": None,
            "key_optional": False, "key_url": None, "web_search": False, "tools_hint": tools}


def _keyed(entry_id: str, name: str, site: str, category: str, url: str, description: str, tools: list[str],
           *, header: str | None, optional: bool, key_url: str, web_search: bool = False) -> dict:
    """An entry that takes the user's key (``header`` None = ``Authorization: Bearer``)."""
    return {"id": entry_id, "display_name": name, "site": site, "category": category, "url": url,
            "description": description, "auth_type": "token", "oauth": None, "key_header": header,
            "key_optional": optional, "key_url": key_url, "web_search": web_search, "tools_hint": tools}


def _signin(entry_id: str, name: str, site: str, category: str, url: str, description: str, tools: list[str],
            *, web_search: bool = False) -> dict:
    """An entry the user connects with their own account (OAuth)."""
    return {"id": entry_id, "display_name": name, "site": site, "category": category, "url": url,
            "description": description, "auth_type": "oauth", "oauth": _OAUTH, "key_header": None,
            "key_optional": False, "key_url": None, "web_search": web_search, "tools_hint": tools}


_ENTRIES: tuple[dict, ...] = (
    # Docs
    _free("aws-knowledge", "AWS Knowledge", "aws.amazon.com", "docs", "https://knowledge-mcp.global.api.aws",
          "Search and read AWS documentation, regional availability and API references.",
          ["aws___search_documentation", "aws___read_documentation", "aws___list_regions",
           "aws___get_regional_availability"]),
    _free("astro-docs", "Astro Docs", "astro.build", "docs", "https://mcp.docs.astro.build/mcp",
          "Search the Astro framework's official documentation.", ["search_astro_docs"]),
    _free("gitmcp", "GitMCP", "gitmcp.io", "docs", "https://gitmcp.io/docs",
          "Documentation and code of any public GitHub repository, fetched on demand.",
          ["fetch_generic_documentation", "search_generic_documentation", "search_generic_code"]),
    # Search
    _signin("perplexity", "Perplexity", "perplexity.ai", "search", "https://api.perplexity.ai/mcp",
            "Web search, cited answers and deep research from Perplexity, with your account.",
            ["perplexity_search", "perplexity_ask", "perplexity_research", "perplexity_reason"], web_search=True),
    _keyed("firecrawl", "Firecrawl", "firecrawl.dev", "search", "https://mcp.firecrawl.dev/v2/mcp",
           "Scrape any web page to clean text: free without a key, search and crawl with yours.",
           ["firecrawl_scrape", "firecrawl_parse"], header=None, optional=True,
           key_url="https://www.firecrawl.dev/app/api-keys", web_search=True),
    _signin("parallel", "Parallel", "parallel.ai", "search", "https://search-mcp.parallel.ai/mcp",
            "Web search built for agents, from Parallel.", [], web_search=True),
    _signin("apify", "Apify", "apify.com", "search", "https://mcp.apify.com",
            "Thousands of ready-made scrapers and crawlers (Actors) for web data.",
            []),
    _free("wolfram", "Wolfram", "wolfram.com", "search", "https://agenttools.wolfram.com/mcp",
          "Computation, maths, units and curated facts from Wolfram|Alpha and the Wolfram Language.",
          ["WolframAlpha", "WolframContext", "WolframLanguageEvaluator"]),
    # Dev
    _signin("gitlab", "GitLab", "gitlab.com", "dev", "https://gitlab.com/api/v4/mcp",
            "Issues, merge requests, pipelines and code search on GitLab.com.",
            []),
    _signin("cloudflare", "Cloudflare Workers", "cloudflare.com", "dev", "https://bindings.mcp.cloudflare.com/mcp",
            "Workers, KV, R2, D1 and Hyperdrive in your Cloudflare account.",
            []),
    _signin("supabase", "Supabase", "supabase.com", "dev", "https://mcp.supabase.com/mcp",
            "Your Supabase projects: SQL, tables, migrations, logs and edge functions.",
            []),
    _signin("neon", "Neon", "neon.tech", "dev", "https://mcp.neon.tech/mcp",
            "Serverless Postgres on Neon: projects, branches, SQL and migrations.",
            []),
    _signin("prisma", "Prisma Postgres", "prisma.io", "dev", "https://mcp.prisma.io/mcp",
            "Create and manage Prisma Postgres databases and run queries.",
            []),
    _signin("postman", "Postman", "postman.com", "dev", "https://mcp.postman.com/mcp",
            "Workspaces, collections, environments and API specs in Postman.",
            []),
    _keyed("render", "Render", "render.com", "dev", "https://mcp.render.com/mcp",
           "Services, deploys, logs, metrics and Postgres on Render, with your API key.",
           ["list_services", "list_deploys", "list_logs", "query_render_postgres"], header=None, optional=False,
           key_url="https://dashboard.render.com/u/settings#api-keys"),
    _signin("buildkite", "Buildkite", "buildkite.com", "dev", "https://mcp.buildkite.com/mcp",
            "Pipelines, builds, jobs and their logs on Buildkite.",
            []),
    _signin("jam", "Jam", "jam.dev", "dev", "https://mcp.jam.dev/mcp",
            "Bug reports from Jam with their console logs, network requests and repro steps.",
            []),
    _signin("socket", "Socket", "socket.dev", "dev", "https://mcp.socket.dev/",
            "Supply-chain security scores and alerts for open-source dependencies.", []),
    # Data
    _signin("posthog", "PostHog", "posthog.com", "data", "https://mcp.posthog.com/mcp",
            "Product analytics, feature flags, experiments and SQL over your PostHog data.",
            []),
    _signin("mixpanel", "Mixpanel", "mixpanel.com", "data", "https://mcp.mixpanel.com/mcp",
            "Events, funnels, retention and reports from your Mixpanel projects.",
            []),
    _signin("amplitude", "Amplitude", "amplitude.com", "data", "https://mcp.amplitude.com/mcp",
            "Charts, dashboards, cohorts and experiments in Amplitude.",
            []),
    # Observability
    _signin("datadog", "Datadog", "datadoghq.com", "observability", "https://mcp.datadoghq.com/v1/mcp",
            "Logs, metrics, traces, monitors and incidents in Datadog (US1 site, core tools).",
            []),
    _signin("pagerduty", "PagerDuty", "pagerduty.com", "observability", "https://mcp.pagerduty.com/mcp",
            "Incidents, on-call schedules, services and escalations in PagerDuty.",
            []),
    _signin("newrelic", "New Relic", "newrelic.com", "observability", "https://mcp.newrelic.com/mcp/",
            "NRQL queries, entities, alerts and dashboards in New Relic.",
            []),
    _signin("honeycomb", "Honeycomb", "honeycomb.io", "observability", "https://mcp.honeycomb.io/mcp",
            "Query traces and events, BubbleUp and SLOs in Honeycomb.",
            []),
    _signin("grafana", "Grafana Cloud", "grafana.com", "observability", "https://mcp.grafana.com/mcp",
            "Dashboards, Prometheus and Loki queries and alerts in your Grafana Cloud stack.",
            []),
    # Productivity
    _signin("monday", "monday.com", "monday.com", "productivity", "https://mcp.monday.com/mcp",
            "Boards, items, updates and workspaces in monday.com.",
            []),
    _signin("airtable", "Airtable", "airtable.com", "productivity", "https://mcp.airtable.com/mcp",
            "Bases, tables and records in Airtable.",
            []),
    _signin("todoist", "Todoist", "todoist.com", "productivity", "https://ai.todoist.net/mcp",
            "Tasks, projects and due dates in Todoist.",
            []),
    _signin("miro", "Miro", "miro.com", "productivity", "https://mcp.miro.com/",
            "Read and build Miro boards: diagrams, sticky notes and documents.",
            []),
    _signin("attio", "Attio", "attio.com", "productivity", "https://mcp.attio.com/mcp",
            "Companies, people, deals and notes in your Attio CRM.",
            []),
    _signin("granola", "Granola", "granola.ai", "productivity", "https://mcp.granola.ai/mcp",
            "Your meeting notes and transcripts from Granola.", []),
    _signin("fathom", "Fathom", "fathom.video", "productivity", "https://api.fathom.ai/mcp",
            "Meeting recordings, transcripts and summaries from Fathom.",
            []),
    _signin("otter", "Otter.ai", "otter.ai", "productivity", "https://mcp.otter.ai/mcp",
            "Search and read your Otter.ai meeting transcripts.", []),
    # Comms
    _signin("resend", "Resend", "resend.com", "comms", "https://mcp.resend.com/mcp",
            "Send email and manage domains, contacts and broadcasts in Resend.",
            []),
    _signin("calcom", "Cal.com", "cal.com", "comms", "https://mcp.cal.com/mcp",
            "Bookings, event types and availability in Cal.com.",
            []),
    _signin("calendly", "Calendly", "calendly.com", "comms", "https://mcp.calendly.com",
            "Scheduled events, invitees and scheduling links in Calendly.",
            []),
    _signin("intercom", "Intercom", "intercom.com", "comms", "https://mcp.intercom.com/mcp",
            "Conversations, contacts and help articles in Intercom (US workspaces).",
            []),
    # Content
    _signin("gamma", "Gamma", "gamma.app", "content", "https://mcp.gamma.app/mcp",
            "Generate presentations, documents and web pages with Gamma.", []),
    _signin("webflow", "Webflow", "webflow.com", "content", "https://mcp.webflow.com/mcp",
            "Sites, pages and CMS collections in Webflow.",
            []),
    # Image
    _signin("adobe", "Adobe for Creativity", "adobe.com", "image", "https://adobe-creativity.adobe.io/mcp",
            "Photoshop, Firefly, Express, Illustrator, Lightroom and Adobe Stock, from chat.",
            []),
    _signin("recraft", "Recraft", "recraft.ai", "image", "https://mcp.recraft.ai/mcp",
            "Images and vector graphics: generate, edit, vectorise, upscale, remove backgrounds.",
            []),
    _signin("ideogram", "Ideogram", "ideogram.ai", "image", "https://mcp.ideogram.ai/mcp",
            "Images with accurate text, SVG artwork and edits, from your Ideogram credits.",
            []),
    _signin("leonardo", "Leonardo.Ai", "leonardo.ai", "image", "https://mcp.leonardo.ai/v2/mcp",
            "Image and video generation with Leonardo's models, from your credits.",
            []),
    _signin("krea", "Krea", "krea.ai", "image", "https://api.krea.ai/mcp",
            "Image and video generation, enhancement and editing with Krea's models.",
            []),
    _signin("fal", "fal", "fal.ai", "image", "https://mcp.fal.ai/mcp-relay",
            "Run fal's hosted image, video and audio generation models.",
            []),
    _signin("replicate", "Replicate", "replicate.com", "image", "https://mcp.replicate.com/sse",
            "Search and run any model hosted on Replicate.",
            []),
    # Video
    _signin("higgsfield", "Higgsfield", "higgsfield.ai", "video", "https://mcp.higgsfield.ai/mcp",
            "Video and image generation with many top models, from your Higgsfield credits.",
            []),
    _signin("runway", "Runway", "runwayml.com", "video", "https://mcp.runwayml.com/mcp",
            "Video and image generation with Runway's models, from your Runway plan.",
            []),
    _signin("heygen", "HeyGen", "heygen.com", "video", "https://mcp.heygen.com/mcp/v1/",
            "Avatar videos with your own HeyGen avatars and voices.",
            []),
    _signin("descript", "Descript", "descript.com", "video", "https://api.descript.com/v2/mcp",
            "Edit video and podcasts by their transcript, and make clips, in Descript.",
            []),
    # Audio
    _signin("elevenlabs", "ElevenLabs", "elevenlabs.io", "audio", "https://api.elevenlabs.io/v1/mcp",
            "Text to speech, voices, sound effects and transcription from ElevenLabs.",
            []),
    # 3D
    _signin("meshy", "Meshy", "meshy.ai", "3d", "https://mcp.meshy.ai/mcp",
            "Generate textured 3D models from text or images with Meshy.",
            []),
    # Finance
    _signin("paypal", "PayPal", "paypal.com", "finance", "https://mcp.paypal.com/mcp",
            "Invoices, orders, products, disputes and transactions in PayPal.",
            []),
    _signin("square", "Square", "squareup.com", "finance", "https://mcp.squareup.com/sse",
            "Payments, orders, catalogue and customers in your Square account.",
            []),
    # Automation
    _signin("zapier", "Zapier", "zapier.com", "automation", "https://mcp.zapier.com/api/mcp/mcp",
            "Actions in thousands of apps through your Zapier account.",
            []),
    _signin("make", "Make", "make.com", "automation", "https://mcp.make.com",
            "Run your Make scenarios as tools.", []),
    # Maps
    _keyed("google-maps", "Google Maps", "google.com", "maps", "https://mapstools.googleapis.com/mcp",
           "Places, routes and weather from Google Maps, with your Maps API key.",
           ["search_places", "compute_routes", "lookup_weather", "search_along_route"],
           header="X-Goog-Api-Key", optional=False,
           key_url="https://console.cloud.google.com/google/maps-apis/credentials"),
    _free("kiwi", "Kiwi.com", "kiwi.com", "maps", "https://mcp.kiwi.com",
          "Search flights and get booking links from Kiwi.com.", ["search-flight"]),
)


def _check(categories: Sequence[str]) -> str:
    return "category IN (" + ", ".join(f"'{c}'" for c in categories) + ")"


def upgrade() -> None:
    op.drop_constraint("ck_mcp_catalogue_entries_category", "mcp_catalogue_entries", type_="check")
    # Existing rows first, so no row is outside the new check when it is created.
    update = sa.text("UPDATE mcp_catalogue_entries SET category = :category WHERE id = :id")
    for entry_id, category in _RECATEGORISED:
        op.execute(update.bindparams(id=entry_id, category=category))
    op.execute("UPDATE mcp_catalogue_entries SET category = 'productivity' WHERE category = 'work'")
    op.create_check_constraint("ck_mcp_catalogue_entries_category", "mcp_catalogue_entries", _check(CATEGORIES))
    insert = sa.text(
        "INSERT INTO mcp_catalogue_entries (id, kind, display_name, description, logo, url, auth_type, "
        "oauth, tools_hint, web_search, key_header, key_optional, key_url, site, category) VALUES "
        "(:id, 'vendor_remote', :display_name, :description, NULL, :url, :auth_type, CAST(:oauth AS JSONB), "
        "CAST(:tools_hint AS JSONB), :web_search, :key_header, :key_optional, :key_url, :site, :category)"
    )
    for entry in _ENTRIES:
        op.execute(insert.bindparams(**{
            **entry,
            "oauth": json.dumps(entry["oauth"]) if entry["oauth"] is not None else None,
            "tools_hint": json.dumps(entry["tools_hint"]),
        }))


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
    op.drop_constraint("ck_mcp_catalogue_entries_category", "mcp_catalogue_entries", type_="check")
    op.execute("UPDATE mcp_catalogue_entries SET category = 'work' "
               "WHERE category IN ('productivity', 'comms', 'finance', 'content', 'automation', 'maps')")
    op.execute("UPDATE mcp_catalogue_entries SET category = 'dev' WHERE category NOT IN ('search', 'work')")
    op.create_check_constraint("ck_mcp_catalogue_entries_category", "mcp_catalogue_entries",
                               _check(_OLD_CATEGORIES))
