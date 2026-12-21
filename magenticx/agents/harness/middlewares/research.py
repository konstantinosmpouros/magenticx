"""Deep Research's three middlewares: the ledger, the source policy and the format (plan 06).

They sit around the research agent's tool and model calls, all bound to the
run's :class:`harness.tools.deep_research.session.ResearchSession`:

``ResearchLedgerMiddleware`` — **outside** ``SourcesMiddleware``
    Refuses a search or page read until the plan is started (the guard of
    §3.4: never spend searches the user did not approve), notes the report
    file when ``write_file`` / ``edit_file`` wrote it, and after each search
    adds the sources ``SourcesMiddleware`` stamped on the result to the ledger
    and writes the card's log line ("Searched … · 8 results"). It never reads
    the search terms into a log: those are the user's; only the card shows
    them, to the user who asked.

``ResearchPolicyMiddleware`` — directly **inside** ``SourcesMiddleware``
    Enforces the user's deny / allow lists (§3.7) before any source id is
    minted: a read of a blocked URL is refused before it is sent, and blocked
    hits are dropped from a search result in the shapes the source readers
    know (JSON objects with a link, ``Title:``/``URL:`` blocks). Any other
    shape passes untouched — never "cleaned". It logs counts only.

``ResearchFormatMiddleware``
    Once the clarifying round has fixed the report format, appends that
    template's instructions to the system prompt of every model call, so the
    plan and the report are shaped by it even after a compaction summarised
    the tool result that announced it.
"""
from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware.types import (
    AgentMiddleware,
    ModelCallResult,
    ModelRequest,
    ToolCallRequest,
)
from langchain_core.messages import SystemMessage, ToolMessage
from langgraph.types import Command

from core.logging import get_logger
from harness.middlewares.sources import SOURCES_KEY
from harness.tools.deep_research.session import ResearchSession, call_urls, gathering_kind

logger = get_logger(__name__)

#: How deep the policy walks a JSON search result looking for pages (as the source reader does).
_MAX_JSON_DEPTH = 6
_URL_KEYS = ("url", "link", "href", "source_url", "sourceUrl", "page_url", "pdf_url")
#: deepagents' file tools that change the report (their path argument is ``file_path``).
_WRITE_TOOLS = frozenset({"write_file", "edit_file"})
_TITLE = "Title:"
_URL = "URL:"


def _refusal(request: ToolCallRequest, text: str) -> ToolMessage:
    call = request.tool_call
    return ToolMessage(content=text, tool_call_id=str(call.get("id") or ""), name=call.get("name"), status="error")


def _call(request: ToolCallRequest) -> tuple[str, dict[str, Any]]:
    call = getattr(request, "tool_call", None) or {}
    args = call.get("args")
    return str(call.get("name") or ""), args if isinstance(args, dict) else {}


# ------------------------------------------------------------------ ledger
class ResearchLedgerMiddleware(AgentMiddleware):
    """Gate the gathering calls on the plan and record what they found (module docstring)."""

    def __init__(self, session: ResearchSession) -> None:
        super().__init__()
        self.session = session

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        session = self.session
        name, args = _call(request)
        if name in _WRITE_TOOLS:
            result = await handler(request)
            if isinstance(result, ToolMessage) and result.status != "error":
                session.wrote(args.get("file_path"))
            elif isinstance(result, Command):
                session.wrote(args.get("file_path"))  # a state update is a successful write
            return result
        if name not in session.gathering_tools:
            return await handler(request)
        reason = session.gathering_allowed()
        if reason is not None:
            return _refusal(request, reason)
        # A call the budget will refuse (or a finished research) is not a search that ran.
        counted = not session.finished and session.soft_spent() is None
        if counted and session.stage not in ("searching", "reading"):
            session.emit("reading" if gathering_kind(name) == "read" else "searching")
        result = await handler(request)
        if not counted or not isinstance(result, ToolMessage):
            return result
        stamped = (result.response_metadata or {}).get(SOURCES_KEY) or []
        sources = [source for source in stamped if isinstance(source, dict)]
        new = session.record_sources(sources)
        session.gathered(name, args, results=len(sources), new_sources=new, error=result.status == "error")
        return result


# ------------------------------------------------------------------ policy
def _page_link(node: dict[str, Any]) -> str | None:
    for key in _URL_KEYS:
        value = node.get(key)
        if isinstance(value, str) and value.strip().lower().startswith(("http://", "https://")):
            return value
    return None


def _filter_json(node: Any, blocked: Callable[[str], bool], depth: int, dropped: list[int]) -> Any:
    """``node`` without the page objects (inside lists) whose link is blocked."""
    if depth > _MAX_JSON_DEPTH:
        return node
    if isinstance(node, list):
        kept = []
        for item in node:
            if isinstance(item, dict):
                link = _page_link(item)
                if link is not None and blocked(link):
                    dropped[0] += 1
                    continue
            kept.append(_filter_json(item, blocked, depth + 1, dropped))
        return kept
    if isinstance(node, dict) and _page_link(node) is None:
        return {key: _filter_json(value, blocked, depth + 1, dropped) for key, value in node.items()}
    return node


def _filter_blocks(text: str, blocked: Callable[[str], bool]) -> tuple[str, int]:
    """``Title:``/``URL:`` text blocks without the blocked ones (the source reader's block rule)."""
    lines = text.splitlines(keepends=True)
    starts = [i for i in range(len(lines) - 1) if lines[i].startswith(_TITLE) and lines[i + 1].startswith(_URL)]
    if not starts:
        return text, 0
    drop: list[tuple[int, int]] = []
    for position, start in enumerate(starts):
        end = starts[position + 1] if position + 1 < len(starts) else len(lines)
        if blocked(lines[start + 1][len(_URL):].strip()):
            drop.append((start, end))
    if not drop:
        return text, 0
    removed = {index for start, end in drop for index in range(start, end)}
    return "".join(line for index, line in enumerate(lines) if index not in removed), len(drop)


def filter_text(text: str, blocked: Callable[[str], bool]) -> tuple[str, int]:
    """One text result without its blocked pages, and how many were dropped (0 = unchanged)."""
    stripped = text.lstrip()
    if stripped[:1] in ("{", "["):
        try:
            data = json.loads(text)
        except ValueError:
            data = None
        if data is not None:
            dropped = [0]
            filtered = _filter_json(data, blocked, 0, dropped)
            if not dropped[0]:
                return text, 0
            return json.dumps(filtered, indent=2, ensure_ascii=False), dropped[0]
    return _filter_blocks(text, blocked)


def filter_content(content: Any, blocked: Callable[[str], bool]) -> tuple[Any, int]:
    """A ``ToolMessage.content`` (a string or content blocks) without its blocked pages."""
    if isinstance(content, str):
        return filter_text(content, blocked)
    if not isinstance(content, list):
        return content, 0
    total = 0
    blocks: list[Any] = []
    for block in content:
        if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
            text, dropped = filter_text(block["text"], blocked)
            total += dropped
            blocks.append({**block, "text": text} if dropped else block)
        else:
            blocks.append(block)
    return (blocks if total else content), total


class ResearchPolicyMiddleware(AgentMiddleware):
    """Enforce the user's deny / allow lists on the gathering calls (module docstring)."""

    def __init__(self, session: ResearchSession) -> None:
        super().__init__()
        self.session = session

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        session = self.session
        policy = session.policy
        name, args = _call(request)
        if policy.neutral or name not in session.gathering_tools:
            return await handler(request)
        refused = [url for url in call_urls(args) if policy.blocks_url(url)]
        if refused:
            session.blocked += len(refused)
            logger.info("research_read_blocked", "A read of a blocked site was refused", urls=len(refused))
            return _refusal(request, (
                "That site is excluded by the user's research settings, so it was not opened. "
                "Use other sources, and do not try to reach it another way."
            ))
        result = await handler(request)
        if not isinstance(result, ToolMessage) or result.status == "error":
            return result
        content, dropped = filter_content(result.content, policy.blocks_url)
        if dropped:
            session.blocked += dropped
            result.content = content
            logger.info("research_results_blocked", "Dropped blocked sites from a search result", dropped=dropped)
        return result


# ------------------------------------------------------------------ format
class ResearchFormatMiddleware(AgentMiddleware):
    """Append the chosen report format to the system prompt (module docstring).

    ``sections`` maps a template key to its instructions (the agent's
    ``templates`` modules); nothing is added before the format is fixed.
    ``primary_hint`` is added with it when the user prefers primary sources.
    """

    def __init__(self, session: ResearchSession, sections: dict[str, str], primary_hint: str = "") -> None:
        super().__init__()
        self.session = session
        self.sections = sections
        self.primary_hint = primary_hint

    def _with_format(self, request: ModelRequest) -> ModelRequest:
        session = self.session
        if not (session.clarified or session.target_path):
            return request
        section = self.sections.get(session.template)
        if not section:
            return request
        if session.policy.prefer_primary and self.primary_hint:
            section = f"{section}\n\n{self.primary_hint}"
        current = request.system_message
        if current is None:
            return request.override(system_message=SystemMessage(content=section))
        if isinstance(current.content, str):
            content: Any = f"{current.content}\n\n{section}"
        else:
            content = [*current.content, {"type": "text", "text": section}]
        return request.override(system_message=SystemMessage(content=content))

    def wrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], ModelCallResult],
    ) -> ModelCallResult:
        return handler(self._with_format(request))

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelCallResult]],
    ) -> ModelCallResult:
        return await handler(self._with_format(request))


__all__ = [
    "ResearchFormatMiddleware",
    "ResearchLedgerMiddleware",
    "ResearchPolicyMiddleware",
    "filter_content",
    "filter_text",
]
