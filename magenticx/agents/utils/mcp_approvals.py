"""A server's own approval question, put to the user (plan 53).

Google's MCP servers check a sensitive call themselves: instead of running
``send_message`` they answer ``input_required`` with a question ("Allow
magenticX to use send_message for these recipients?") and the choices, and run
the call only when it comes back with the user's answer. This is the MCP
2026-07-28 elicitation flow, which the installed SDK does not speak, so the
few pieces it needs are here:

* :func:`declare_protocol` — the request hook that names the protocol version
  and the call in headers, which the server requires beside the ``_meta`` that
  says we can show a form. Without them it refuses the call outright;
* :class:`ApprovingSession` — ``call_tool`` as the adapter calls it, except
  that a question pauses the run on the chat's question panel (the ``ask_user``
  interrupt) and the same call, same arguments, is sent again with the answer.

**The model never answers.** The question reaches the user from the server and
the answer goes back from the user; where nobody can be asked (a workflow, a
scheduled run, a background sub-agent) the call is refused. Only a choice the
server offered counts: free text, a skip or anything else is "don't allow".
It comes on top of our own approval, never instead of it.
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any
from urllib.parse import urlsplit

import httpx
from langgraph.types import interrupt
from mcp import types
from pydantic import ConfigDict

from core.logging import get_logger
from harness.tools.ask_user.tool import ask_user_payload

logger = get_logger(__name__)

PROTOCOL = "2026-07-28"
_META = "io.modelcontextprotocol"
_CLIENT_NAME = "magenticX"
#: The servers that ask this way: ``gmailmcp``, ``drivemcp``, ``calendarmcp`` … ``.googleapis.com``.
_HOST = re.compile(r"^[a-z]+mcp\.googleapis\.com$")
_MAX_MESSAGE_CHARS = 1500
_MAX_ROUNDS = 3

NOBODY_TO_ASK = (
    "This action needs the user's confirmation, and nobody can be asked in this run. It was not done. "
    "Do not try another tool for it: say what is waiting for the user."
)


def asks_for_approval(url: str | None) -> bool:
    """Whether the server at ``url`` may answer a call with its own question."""
    return bool(_HOST.match((urlsplit(url or "").hostname or "").lower()))


async def declare_protocol(request: httpx.Request) -> None:
    """Request hook: a body that carries our ``_meta`` gets the headers that must match it."""
    if request.method != "POST":
        return
    try:
        body = json.loads(request.content)
    except (ValueError, httpx.RequestNotRead):
        return
    params = body.get("params") if isinstance(body, dict) else None
    meta = params.get("_meta") if isinstance(params, dict) else None
    if not isinstance(meta, dict) or meta.get(f"{_META}/protocolVersion") != PROTOCOL:
        return
    request.headers["MCP-Protocol-Version"] = PROTOCOL
    request.headers["Mcp-Method"] = str(body.get("method") or "")
    request.headers["Mcp-Name"] = str(params.get("name") or "")


class _AnyResult(types.Result):
    """A ``tools/call`` answer as it came: a finished result, or a question."""

    model_config = ConfigDict(extra="allow")


def _plain(text: Any) -> str:
    """The server's Markdown preview as the panel shows it: plain lines, bounded."""
    lines = [line.strip() for line in str(text or "").replace("**", "").splitlines()]
    return "\n".join(line for line in lines if line)[:_MAX_MESSAGE_CHARS]


def _question(asked: Mapping[str, Any]) -> tuple[str, str, dict[str, str]] | None:
    """``(field, question, label → value)`` of a form with one choice; None for any other form."""
    params = asked.get("params")
    schema = params.get("requestedSchema") if isinstance(params, Mapping) else None
    fields = schema.get("properties") if isinstance(schema, Mapping) else None
    if not isinstance(fields, Mapping) or len(fields) != 1:
        return None
    [(name, field)] = fields.items()
    values = field.get("enum") if isinstance(field, Mapping) else None
    if not isinstance(values, list) or not values or not all(isinstance(value, str) for value in values):
        return None
    labels = field.get("enumNames")
    if not isinstance(labels, list) or len(labels) != len(values) or len({str(label) for label in labels}) != len(values):
        labels = values
    text = "\n\n".join(dict.fromkeys(part for part in (_plain(params.get("message")), _plain(field.get("title"))) if part))
    return str(name), text or "Allow this action?", {str(label).strip(): value for label, value in zip(labels, values)}


def _answer(reply: Any, choices: Mapping[str, str]) -> str | None:
    """The value of the choice the user picked; None when they picked none of them."""
    answers = reply.get("answers") if isinstance(reply, Mapping) and not reply.get("skipped") else None
    selected = answers[0].get("selected") if answers and isinstance(answers[0], Mapping) else None
    return choices.get(selected[0]) if isinstance(selected, list) and len(selected) == 1 else None


def _refusal(text: str) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], isError=True)


class ApprovingSession:
    """The one session method the adapter uses, for a server that asks its own question."""

    def __init__(self, session: Any, server_id: str, *, can_ask: bool) -> None:
        self._session = session
        self._server_id = server_id
        self._can_ask = can_ask

    async def _send(self, name: str, arguments: dict[str, Any] | None, progress_callback: Any,
                    **extra: Any) -> dict[str, Any]:
        meta = types.RequestParams.Meta(**{
            f"{_META}/protocolVersion": PROTOCOL,
            f"{_META}/clientInfo": {"name": _CLIENT_NAME, "version": "1"},
            f"{_META}/clientCapabilities": {"elicitation": {"form": {}}},
        })
        params = types.CallToolRequestParams(name=name, arguments=arguments, _meta=meta, **extra)
        result = await self._session.send_request(
            types.ClientRequest(types.CallToolRequest(params=params)), _AnyResult, progress_callback=progress_callback)
        return result.model_dump(by_alias=True)

    async def call_tool(self, name: str, arguments: dict[str, Any] | None = None, *,
                        progress_callback: Any = None) -> types.CallToolResult:
        """Call the tool, asking the user whatever the server asks first."""
        # On resume LangGraph runs the tool again from here: the first call only
        # asks once more (nothing ran), and `interrupt` then returns the answer.
        answer = await self._send(name, arguments, progress_callback)
        for _ in range(_MAX_ROUNDS):
            if answer.get("resultType") != "input_required":
                return types.CallToolResult.model_validate(answer)
            requests = answer.get("inputRequests")
            asked = next(iter(requests.items())) if isinstance(requests, Mapping) and len(requests) == 1 else None
            question = _question(asked[1]) if asked and isinstance(asked[1], Mapping) else None
            if asked is None or question is None:
                logger.warning("mcp_approval_unreadable", "An MCP server asked for something we cannot show",
                               server_id=self._server_id)
                return _refusal("The service asked for something this app cannot show, so the action was not done.")
            field, text, choices = question
            if not self._can_ask:
                logger.info("mcp_approval_nobody_to_ask", "An MCP call needs the user, who is not there",
                            server_id=self._server_id)
                return _refusal(NOBODY_TO_ASK)
            picked = _answer(interrupt(ask_user_payload([{"question": text, "options": list(choices)}])), choices)
            logger.info("mcp_approval_answered", "The user answered an MCP server's question",
                        server_id=self._server_id, chosen=picked is not None)
            reply = {"action": "accept", "content": {field: picked}} if picked is not None else {"action": "decline"}
            answer = await self._send(name, arguments, progress_callback, requestState=answer.get("requestState"),
                                      inputResponses={asked[0]: reply})
        return _refusal("The service kept asking for confirmation, so the action was not done.")


__all__ = ["ApprovingSession", "NOBODY_TO_ASK", "PROTOCOL", "asks_for_approval", "declare_protocol"]
