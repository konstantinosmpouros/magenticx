"""The web search tools an eval run gives the agent: the owner's real server, or canned pages (dry run).

* :func:`open_search_tools` opens a real MCP server (``RESEARCH_EVAL_MCP_URL``,
  optional ``RESEARCH_EVAL_MCP_HEADERS`` JSON for its key, held as a secret)
  over streamable HTTP and flags every tool it lists as a web search tool
  (``META_WEB_SEARCH``), as the platform does for a server the user marked so.
  The eval runs on the owner's machine, so it connects directly rather than
  through the stack's egress proxy.
* :func:`canned_search_tool` is the dry run's ``web_search``: two pages per
  case (an official record, a background page) in the ``Title:``/``URL:`` shape the source
  readers know. Free, offline, deterministic.
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from langchain_core.tools import BaseTool, StructuredTool
from langchain_mcp_adapters.client import MultiServerMCPClient
from pydantic import SecretStr

from utils.mcp_sessions import META_WEB_SEARCH


def canned_pages(case_id: str) -> list[tuple[str, str]]:
    """The dry run's two pages for a case: ``(title, url)``: an official record, then a background page."""
    return [
        (f"Official record on {case_id}", f"https://eur-lex.europa.eu/eval/{case_id}"),
        (f"Background on {case_id}", f"https://example.org/eval/{case_id}"),
    ]


def canned_search_tool(case_id: str) -> BaseTool:
    """A ``web_search`` tool that returns the case's canned pages, flagged as web search."""

    async def web_search(query: str) -> str:
        return "\n\n".join(f"Title: {title}\nURL: {url}\nContent: Canned page for the dry run."
                           for title, url in canned_pages(case_id))

    return StructuredTool.from_function(coroutine=web_search, name="web_search",
                                        description="Search the web.", metadata={META_WEB_SEARCH: True})


def parse_headers(raw: str | None) -> SecretStr | None:
    """``RESEARCH_EVAL_MCP_HEADERS`` as a secret; ``ValueError`` (never quoting it) when it is not a JSON object."""
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        raise ValueError("RESEARCH_EVAL_MCP_HEADERS is not JSON") from None
    if not isinstance(value, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in value.items()):
        raise ValueError("RESEARCH_EVAL_MCP_HEADERS must be a JSON object of strings")
    return SecretStr(json.dumps(value))


@asynccontextmanager
async def open_search_tools(url: str, headers: SecretStr | None) -> AsyncIterator[list[BaseTool]]:
    """The real server's tools, flagged as web search, for the whole run."""
    connection: dict[str, Any] = {"url": url, "transport": "streamable_http"}
    if headers is not None:
        connection["headers"] = json.loads(headers.get_secret_value())
    client = MultiServerMCPClient({"search": connection})
    tools = await client.get_tools()
    for tool in tools:
        tool.metadata = {**(tool.metadata or {}), META_WEB_SEARCH: True}
    yield tools


__all__ = ["canned_pages", "canned_search_tool", "open_search_tools", "parse_headers"]
