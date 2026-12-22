"""The model provider's own web search as one tool (plan 06): see ``tool.py``.

Not auto-attached (not in ``harness.tools.registry``): only Deep Research binds
it, and only when the user has no web search MCP server.
"""
from harness.tools.native_web_search.tool import (
    MAX_QUERY_CHARS,
    MAX_RESULTS,
    NATIVE_SEARCH_DESCRIPTION,
    NATIVE_SEARCH_TOOL_NAME,
    build_native_search_tool,
    cited_pages,
    search_source,
    searches_made,
)

__all__ = [
    "MAX_QUERY_CHARS",
    "MAX_RESULTS",
    "NATIVE_SEARCH_DESCRIPTION",
    "NATIVE_SEARCH_TOOL_NAME",
    "build_native_search_tool",
    "cited_pages",
    "search_source",
    "searches_made",
]
