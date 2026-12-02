"""Which tool results hold citable sources, and how to read them (plan 42 §3.8).

**Only web search tools cite.** A tool is a web search tool when its MCP
server is flagged ``web_search`` in the run's access bundle
(``McpServerAccess.web_search``, set by the bridge): a catalogue entry by the
migration that seeds it, a user's custom server by its "Searches the web"
switch.
The caller says which (``web_search=``, from ``BaseAgent.is_web_search_tool``,
per run). No other tool's result is ever cited, whatever links it holds: a
GitHub, Notion or Linear answer, or a file the agent read, is the user's own
data, not a web page the agent looked up.

A web search tool's result is read the way the model would get it: each web
page (URL, title, snippet) gets an id, and the result is rewritten so the model
sees ``[src:ID]`` next to the page. :func:`extract_generic` reads every shape
the servers answer, in order:

* JSON objects carrying a link (``url`` / ``link`` / ``href`` / …) — each gets
  ``"cite": "[src:ID]"`` as its first key. Tavily's MCP server answers this
  way (``{"results": [{"url", "title", "content" | "raw_content"}],
  "request_id": …}``); its ``request_id`` is never a source.
* ``Title: …`` / ``URL: …`` / ``Content: …`` text blocks (Tavily's older
  answer, :func:`extract_tavily`) — each ``Title:`` line becomes
  ``[src:ID] Title: …``.
* markdown links — the marker goes right after the link.

:data:`EXTRACTORS` is the hook for a web search server whose answer those
miss: ``tool name → extractor(content) → (sources, rewritten content)``, one
function here plus a test against a recorded real result of the tool
(``tests/agents/fixtures/sources/``). It is empty today (the generic reader
reads Tavily), and an entry still applies only to a web search tool.

Everything here is pure and total in the caller's eyes: a tool that is not a
web search tool, or a result no reader understands (an upstream format change),
comes back with no sources and its content unchanged, so the answer still works
— uncited. Only the counts are logged, never a URL or snippet.
"""
from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from functools import partial
from types import MappingProxyType
from typing import Any

from pydantic import ValidationError

from core.logging import get_logger
from harness.sources.ids import assign_ids, normalise_url
from harness.sources.model import MAX_SNIPPET_CHARS, Source, clean_url

logger = get_logger(__name__)

#: ``content -> (sources, rewritten content)``; see the module docstring.
Extractor = Callable[[str], tuple[list[Source], str]]

#: Most sources one tool result may contribute. A crawl can list hundreds of
#: pages; past this many the rest stay in the result, uncited.
MAX_SOURCES_PER_RESULT = 50

#: How much of a Tavily ``Content:`` section is read for the snippet. The
#: snippet is cut to 300 characters anyway; this bounds the work on a huge page.
_SNIPPET_SCAN_CHARS = 4 * MAX_SNIPPET_CHARS

_TITLE = "Title:"
_URL = "URL:"
_CONTENT = "Content:"
_RAW_CONTENT = "Raw Content:"
#: What Tavily writes as ``Content:`` when it has no summary (extract, crawl).
_NO_CONTENT = "undefined"


def marker(source_id: str) -> str:
    """The marker that names a source, in a tool result and in the answer."""
    return f"[src:{source_id}]"


@dataclass(frozen=True)
class _Found:
    """A page an extractor saw, before validation and ids."""

    url: str
    title: str
    snippet: str


def _resolve(tool: str, found: list[_Found]) -> list[Source | None]:
    """A :class:`Source` for each page found, or ``None`` where it was dropped.

    A page is dropped when its URL is not a safe ``http(s)`` link, or past the
    first :data:`MAX_SOURCES_PER_RESULT` distinct pages. Ids are assigned over
    the kept pages together, so a clash inside this result is extended to 8.
    """
    cleaned: list[tuple[str, str] | None] = []  # (clean URL, normalised URL)
    distinct: dict[str, None] = {}
    for page in found:
        try:
            url = clean_url(page.url)
            normalised = normalise_url(url)
        except ValueError:
            cleaned.append(None)
            continue
        if normalised not in distinct and len(distinct) >= MAX_SOURCES_PER_RESULT:
            cleaned.append(None)
            continue
        distinct[normalised] = None
        cleaned.append((url, normalised))
    ids = assign_ids(distinct)
    resolved: list[Source | None] = []
    for page, kept in zip(found, cleaned):
        if kept is None:
            resolved.append(None)
            continue
        url, normalised = kept
        try:
            resolved.append(Source(id=ids[normalised], url=url, title=page.title, snippet=page.snippet, tool=tool))
        except ValidationError:
            resolved.append(None)
    dropped = sum(source is None for source in resolved)
    if dropped:
        logger.info("sources_dropped", "Left tool-result pages uncited", tool=tool, dropped=dropped)
    return resolved


def _unique(sources: list[Source | None]) -> list[Source]:
    """The distinct sources, in the order the result first names them."""
    seen: dict[str, Source] = {}
    for source in sources:
        if source is not None and source.id not in seen:
            seen[source.id] = source
    return list(seen.values())


# --------------------------------------------------------------------- Tavily
def _tavily_snippet(lines: list[str]) -> str:
    """The text of a block's ``Content:`` section, or "" when Tavily had none."""
    parts: list[str] = []
    size = 0
    in_content = False
    for line in lines:
        if line.startswith(_RAW_CONTENT):
            break
        if line.startswith(_CONTENT):
            in_content = True
            line = line[len(_CONTENT):]
        if in_content:
            parts.append(line.strip())
            size += len(line)
            if size >= _SNIPPET_SCAN_CHARS:
                break
    text = " ".join(part for part in parts if part)
    return "" if text == _NO_CONTENT else text


def extract_tavily(content: str, *, tool: str) -> tuple[list[Source], str]:
    """Sources of a Tavily text result; each ``Title:`` line gets its marker.

    A block starts at a ``Title:`` line directly followed by a ``URL:`` line —
    both, so a page whose own text holds a line starting ``Title:`` is never
    taken for a block. Line endings are kept as they came.
    """
    lines = content.splitlines(keepends=True)
    starts = [
        index for index in range(len(lines) - 1)
        if lines[index].startswith(_TITLE) and lines[index + 1].startswith(_URL)
    ]
    found: list[_Found] = []
    for position, start in enumerate(starts):
        end = starts[position + 1] if position + 1 < len(starts) else len(lines)
        found.append(_Found(
            url=lines[start + 1][len(_URL):].strip(),
            title=lines[start][len(_TITLE):].strip(),
            snippet=_tavily_snippet(lines[start + 2:end]),
        ))
    resolved = _resolve(tool, found)
    for start, source in zip(starts, resolved):
        if source is not None:
            lines[start] = f"{marker(source.id)} {lines[start]}"
    sources = _unique(resolved)
    return sources, ("".join(lines) if sources else content)


# -------------------------------------------------------------------- generic
#: Keys that hold a page's link, title and summary in the JSON most search
#: servers answer. The first one present wins.
_URL_KEYS = ("url", "link", "href", "source_url", "sourceUrl", "page_url", "pdf_url")
_TITLE_KEYS = ("title", "name", "headline", "page_title")
_SNIPPET_KEYS = ("snippet", "description", "summary", "abstract", "content", "text", "excerpt", "raw_content")
#: How deep the generic reader walks a JSON result looking for pages.
_MAX_JSON_DEPTH = 6
#: A markdown link to a web page: ``[title](https://…)``.
_MARKDOWN_LINK = re.compile(r"\[([^\]\n]{1,300})\]\((https?://[^\s)]{1,2048})\)")


def _first_text(entry: Mapping[str, Any], keys: tuple[str, ...]) -> str:
    """The first non-empty string among ``keys`` in ``entry``, else ""."""
    for key in keys:
        value = entry.get(key)
        if isinstance(value, str) and value.strip():
            return value
    return ""


def _json_pages(node: Any, depth: int, out: list[dict[str, Any]]) -> None:
    """Collect every object that names a web page (an http(s) link), depth-first."""
    if depth > _MAX_JSON_DEPTH:
        return
    if isinstance(node, dict):
        link = _first_text(node, _URL_KEYS)
        if link.startswith(("http://", "https://")):
            out.append(node)
            return
        for value in node.values():
            _json_pages(value, depth + 1, out)
    elif isinstance(node, list):
        for value in node:
            _json_pages(value, depth + 1, out)


def _extract_generic_json(content: str, *, tool: str) -> tuple[list[Source], str]:
    """A JSON result: each object with a link gets ``"cite": "[src:ID]"`` first."""
    data = json.loads(content)
    pages: list[dict[str, Any]] = []
    _json_pages(data, 0, pages)
    if not pages:
        return [], content
    resolved = _resolve(tool, [
        _Found(url=_first_text(page, _URL_KEYS), title=_first_text(page, _TITLE_KEYS),
               snippet=_first_text(page, _SNIPPET_KEYS)[:_SNIPPET_SCAN_CHARS])
        for page in pages
    ])
    by_page = {id(page): source for page, source in zip(pages, resolved)}
    sources = _unique(resolved)
    if not sources:
        return [], content

    def cite(node: Any, depth: int) -> Any:
        if depth > _MAX_JSON_DEPTH:
            return node
        if isinstance(node, dict):
            source = by_page.get(id(node))
            if source is not None:
                return {"cite": marker(source.id), **{key: value for key, value in node.items() if key != "cite"}}
            return {key: cite(value, depth + 1) for key, value in node.items()}
        if isinstance(node, list):
            return [cite(value, depth + 1) for value in node]
        return node

    return sources, json.dumps(cite(data, 0), indent=2, ensure_ascii=False)


def _extract_markdown_links(content: str, *, tool: str) -> tuple[list[Source], str]:
    """Markdown links to web pages: each gets its marker right after it."""
    matches = list(_MARKDOWN_LINK.finditer(content))
    if not matches:
        return [], content
    resolved = _resolve(tool, [_Found(url=match.group(2), title=match.group(1), snippet="") for match in matches])
    sources = _unique(resolved)
    if not sources:
        return [], content
    parts: list[str] = []
    last = 0
    for match, source in zip(matches, resolved):
        parts.append(content[last:match.end()])
        if source is not None:
            parts.append(f" {marker(source.id)}")
        last = match.end()
    parts.append(content[last:])
    return sources, "".join(parts)


def extract_generic(content: str, *, tool: str) -> tuple[list[Source], str]:
    """Sources of a web search tool's answer, whichever shape it comes in.

    The reader for every web search tool without an :data:`EXTRACTORS` entry
    (Tavily included), so a newly flagged search server cites with no code
    here. In order: JSON objects carrying a link (``url`` / ``link`` / …),
    then ``Title:`` / ``URL:`` text blocks, then markdown links. The first
    reading that finds a page wins; none → no sources, content unchanged.
    """
    stripped = content.lstrip()
    if stripped[:1] in ("{", "["):
        try:
            return _extract_generic_json(content, tool=tool)
        except ValueError:
            pass  # Not JSON after all: read it as text.
    sources, rewritten = extract_tavily(content, tool=tool)
    if sources:
        return sources, rewritten
    return _extract_markdown_links(content, tool=tool)


#: web search tool name → its own extractor, for a server whose answer
#: :func:`extract_generic` cannot read. Empty today: the generic reader reads
#: Tavily. An entry never makes a tool cite — only the ``web_search`` flag does.
EXTRACTORS: Mapping[str, Extractor] = MappingProxyType({})


def has_extractor(tool_name: Any, *, web_search: bool = False) -> bool:
    """Whether ``tool_name`` may return citable sources: a web search tool
    (``web_search``, the run's answer for it), read by its own
    :data:`EXTRACTORS` entry or by :func:`extract_generic`. Any other tool
    never cites."""
    return isinstance(tool_name, str) and web_search


def _extractor_for(tool_name: Any, *, web_search: bool) -> Extractor | None:
    """The extractor that reads ``tool_name``'s result, or None when it never cites."""
    if not has_extractor(tool_name, web_search=web_search):
        return None
    return EXTRACTORS.get(tool_name) or partial(extract_generic, tool=tool_name[:100])


def _extract_text(extractor: Extractor, tool_name: str, text: str) -> tuple[list[Source], str]:
    """One extractor run that never raises: unreadable means uncited."""
    try:
        return extractor(text)
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError) as exc:
        # ValueError covers json.JSONDecodeError: an upstream format change.
        logger.warning("sources_extract_failed", "Could not read sources from a tool result",
                       tool=tool_name, error_type=type(exc).__name__)
        return [], text


def extract_sources(tool_name: Any, content: Any, *, web_search: bool = False) -> tuple[list[Source], Any]:
    """The sources in one tool result and the content the model should see.

    ``content`` is a ``ToolMessage.content``: a string, or a list of content
    blocks, whose text blocks are read one by one (anything else in the list
    passes through). Only a web search tool (``web_search``) is read — by its
    own :data:`EXTRACTORS` entry if it has one, else :func:`extract_generic`;
    any other tool, or content of another shape, comes back unchanged with no
    sources.
    """
    extractor = _extractor_for(tool_name, web_search=web_search)
    if extractor is None:
        return [], content
    if isinstance(content, str):
        return _extract_text(extractor, tool_name, content)
    if not isinstance(content, list):
        return [], content
    sources: dict[str, Source] = {}
    blocks: list[Any] = []
    for block in content:
        if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
            found, text = _extract_text(extractor, tool_name, block["text"])
            for source in found:
                sources.setdefault(source.id, source)
            blocks.append({**block, "text": text} if found else block)
        else:
            blocks.append(block)
    if not sources:
        return [], content
    return list(sources.values()), blocks


__all__ = [
    "EXTRACTORS",
    "MAX_SOURCES_PER_RESULT",
    "Extractor",
    "extract_generic",
    "extract_sources",
    "extract_tavily",
    "has_extractor",
    "marker",
]
