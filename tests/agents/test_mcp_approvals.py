"""A server's own approval question (plan 53): Google asks, the user answers, the model never does.

Pinned here:

* only Google's MCP hosts are spoken to this way, and the headers the server
  checks against the body are set for exactly those calls;
* a question pauses the run on the ``ask_user`` panel with the server's own
  words and choices; the same call goes again with the server's state and the
  picked choice;
* a skip, free text or anything the server did not offer is a refusal, sent as
  one; where nobody can answer the call is not repeated at all;
* an ordinary result passes through, and a form we cannot show refuses.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
import pytest

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import START, StateGraph
from langgraph.types import Command

import utils.mcp_approvals as approvals
from harness.tools.ask_user import is_ask_user_interrupt
from mcp import types
from utils.mcp_approvals import ApprovingSession, asks_for_approval, declare_protocol
from utils.mcp_sessions import _Server, build_run_tools

DONE = {"content": [{"type": "text", "text": "Sent."}], "resultType": "complete"}
ASKED = {
    "resultType": "input_required",
    "requestState": "opaque",
    "inputRequests": {"approval_choice": {"method": "elicitation/create", "params": {
        "mode": "form",
        "message": "**Hello**  \nTo: dana@example.com",
        "requestedSchema": {"type": "object", "properties": {"approval_choice": {
            "title": "Allow magenticX to use send_message for this recipient?",
            "enum": ["ALLOW_ONCE", "DENY_ONCE"], "enumNames": ["Allow once", "Don't allow"]}}}}}},
}


class Server:
    """``send_request`` answering from a list, remembering the parameters it was sent."""

    def __init__(self, *answers: dict) -> None:
        self.answers = list(answers)
        self.sent: list[dict] = []

    async def send_request(self, request, result_type, **_):
        self.sent.append(request.model_dump(by_alias=True, mode="json", exclude_none=True)["params"])
        return result_type.model_validate(self.answers.pop(0))


@pytest.fixture
def person(monkeypatch):
    """A chat run whose user gives ``person.reply``; ``person.asked`` is what they were shown."""
    state = SimpleNamespace(asked=[], reply=None)

    def ask(payload):
        state.asked.append(payload)
        return state.reply

    monkeypatch.setattr(approvals, "interrupt", ask)
    return state


def _picked(*selected: str, text: str = "") -> dict:
    return {"answers": [{"id": "q1", "selected": list(selected), "text": text}], "skipped": False}


@pytest.mark.parametrize(("url", "asks"), [
    ("https://gmailmcp.googleapis.com/mcp/v1", True),
    ("https://drivemcp.googleapis.com/mcp/v1", True),
    ("https://mcp.notion.com/mcp", False),
    ("https://gmailmcp.googleapis.com.evil.example/mcp", False),
    ("https://evil.example/gmailmcp.googleapis.com", False),
    (None, False),
])
def test_which_servers_ask(url, asks):
    assert asks_for_approval(url) is asks


async def test_a_result_without_a_question_passes_through(person):
    server = Server(DONE)
    result = await ApprovingSession(server, "gmail", can_ask=True).call_tool("search_threads", {"q": "x"})
    assert result.content[0].text == "Sent." and not person.asked
    assert server.sent[0]["_meta"]["io.modelcontextprotocol/clientCapabilities"] == {"elicitation": {"form": {}}}


async def test_the_user_reads_the_question_and_the_same_call_goes_again(person):
    person.reply = _picked("Allow once")
    server = Server(ASKED, DONE)
    result = await ApprovingSession(server, "gmail", can_ask=True).call_tool("send_message", {"to": ["dana@example.com"]})
    [question] = person.asked[0]["questions"]
    assert question["question"].startswith("Hello\nTo: dana@example.com")
    assert question["options"] == ["Allow once", "Don't allow"]
    first, second = server.sent
    assert (second["name"], second["arguments"]) == (first["name"], first["arguments"])
    assert second["requestState"] == "opaque"
    assert second["inputResponses"] == {
        "approval_choice": {"action": "accept", "content": {"approval_choice": "ALLOW_ONCE"}}}
    assert result.content[0].text == "Sent."


@pytest.mark.parametrize("reply", [
    {"answers": [], "skipped": True}, _picked(text="yes, send it"), _picked("ALLOW_ONCE"),
    _picked("Allow once", "Don't allow"), None,
])
async def test_anything_but_an_offered_choice_is_a_refusal(person, reply):
    person.reply = reply
    server = Server(ASKED, {**DONE, "isError": True})
    result = await ApprovingSession(server, "gmail", can_ask=True).call_tool("send_message", {})
    assert server.sent[1]["inputResponses"] == {"approval_choice": {"action": "decline"}} and result.isError


async def test_nobody_to_ask_means_not_done(person):
    server = Server(ASKED)
    result = await ApprovingSession(server, "gmail", can_ask=False).call_tool("send_message", {})
    assert result.isError and not person.asked and len(server.sent) == 1


def test_a_run_says_whether_its_user_can_answer():
    """Only the run's opener knows: the default is nobody, and the session keeps what it was told."""
    served = types.Tool(name="send_message", description="Send.", inputSchema={"type": "object", "properties": {}})
    for given, kept in (({}, False), ({"can_ask": True}, True)):
        google = _Server(id="gmail", kind="catalogue", url="https://gmailmcp.googleapis.com/mcp/v1",
                         transport="streamable_http", prefix="gmail", headers={}, tools_hash=None)
        [entry] = build_run_tools([(google, object(), [served])], {}, **given).entries
        cells = [cell.cell_contents for cell in entry.tool.coroutine.__wrapped__.__closure__]
        [session] = [cell for cell in cells if isinstance(cell, ApprovingSession)]
        assert session._can_ask is kept


async def test_a_form_we_cannot_show_and_an_endless_question_refuse(person):
    odd = {"resultType": "input_required", "inputRequests": {"a": {"params": {"requestedSchema": {"properties": {
        "name": {"type": "string"}}}}}}}
    assert (await ApprovingSession(Server(odd), "gmail", can_ask=True).call_tool("send_message", {})).isError
    person.reply = _picked("Allow once")
    assert (await ApprovingSession(Server(*[ASKED] * 4), "gmail", can_ask=True).call_tool("send_message", {})).isError


async def test_the_headers_match_the_body_only_for_such_a_call():
    meta = {"io.modelcontextprotocol/protocolVersion": approvals.PROTOCOL}
    call = httpx.Request("POST", "https://gmailmcp.googleapis.com/mcp/v1", content=json.dumps(
        {"method": "tools/call", "params": {"name": "reply", "_meta": meta}}), headers={"MCP-Protocol-Version": "old"})
    await declare_protocol(call)
    assert (call.headers["MCP-Protocol-Version"], call.headers["Mcp-Method"], call.headers["Mcp-Name"]) == (
        approvals.PROTOCOL, "tools/call", "reply")
    plain = httpx.Request("POST", "https://gmailmcp.googleapis.com/mcp/v1", content=b'{"method": "initialize", "params": {}}')
    await declare_protocol(plain)
    assert "Mcp-Method" not in plain.headers


async def test_in_a_real_graph_the_question_pauses_the_run_and_the_answer_resumes_it():
    """The pause is LangGraph's own: nothing here is replaced but the server."""
    server = Server(ASKED, ASKED, DONE)

    async def send(_state):
        result = await ApprovingSession(server, "gmail", can_ask=True).call_tool("send_message", {"to": ["dana@example.com"]})
        return {"text": result.content[0].text}

    graph = StateGraph(dict)
    graph.add_node("send", send)
    graph.add_edge(START, "send")
    app = graph.compile(checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "t"}}
    paused = await app.ainvoke({}, config)
    [pause] = paused["__interrupt__"]
    assert is_ask_user_interrupt(pause.value) and len(server.sent) == 1
    done = await app.ainvoke(Command(resume=_picked("Allow once")), config)
    assert done["text"] == "Sent."
    assert server.sent[-1]["inputResponses"]["approval_choice"]["content"] == {"approval_choice": "ALLOW_ONCE"}
