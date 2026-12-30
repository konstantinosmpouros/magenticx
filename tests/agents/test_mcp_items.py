"""What a connector's call is about, read from the service for the approval card (``utils.mcp_items``)."""
from __future__ import annotations

import asyncio
import importlib
import json
from types import SimpleNamespace

import pytest
from langchain.agents.middleware.types import ExtendedModelResponse, ModelResponse
from langchain_core.messages import AIMessage


@pytest.fixture
def items(agents_service):
    return importlib.import_module("utils.mcp_items")


class _Service:
    """A session that answers every reading with one object and keeps what it was asked."""

    def __init__(self, answer, *, error=False):
        self.answer, self.error, self.asked = answer, error, []

    async def call_tool(self, name, arguments):
        self.asked.append((name, arguments))
        if isinstance(self.answer, BaseException):
            raise self.answer
        text = self.answer if isinstance(self.answer, str) else json.dumps(self.answer)
        return SimpleNamespace(isError=self.error, structuredContent=None, content=[SimpleNamespace(text=text)])


def _reader(items, service, server, reads, tool="delete", kind="catalogue"):
    return items.item_reader(service, server_id=server, kind=kind, reads=frozenset(reads), tool=tool)


@pytest.mark.parametrize(("server", "reads", "args", "answer", "expected"), [
    ("outlook", "get-mail-message", {"messageId": "m1"},
     {"subject": "Report", "from": {"emailAddress": {"name": "Maria", "address": "maria@example.com"}},
      "receivedDateTime": "2027-01-02T08:00:00Z", "isDraft": False},
     {"kind": "email", "arg": "messageId", "title": "Report", "from": "Maria <maria@example.com>",
      "when": "2027-01-02T08:00+00:00"}),
    ("outlook", "get-mail-message", {"messageId": "m1"},
     {"subject": "Hello", "toRecipients": [{"emailAddress": {"address": "nikos@example.com"}}], "isDraft": True},
     {"kind": "email", "arg": "messageId", "title": "Hello", "to": "nikos@example.com"}),
    ("outlook", "get-calendar-event", {"eventId": "e1"},
     {"subject": "Team meeting", "start": {"dateTime": "2027-01-08T08:00:00.0000000", "timeZone": "UTC"}},
     {"kind": "event", "arg": "eventId", "title": "Team meeting", "when": "2027-01-08T08:00+00:00"}),
    ("outlook", "get-calendar-event", {"eventId": "e1"},
     {"subject": "Holiday", "start": {"dateTime": "2027-01-08T00:00:00.0000000", "timeZone": "UTC"}, "isAllDay": True},
     {"kind": "event", "arg": "eventId", "title": "Holiday", "when": "2027-01-08"}),
    ("gmail", "get_thread", {"threadId": "t1"},
     {"messages": [{"subject": "Trip", "sender": "maria@example.com", "date": "not a date"}, {"subject": "Re: Trip"}]},
     {"kind": "email", "arg": "threadId", "title": "Trip", "from": "maria@example.com"}),
    ("google-calendar", "get_event", {"eventId": "e1", "calendarId": "c1"},
     {"summary": "Dinner", "start": {"dateTime": "2027-01-08T20:00:00+02:00", "timeZone": "Europe/Athens"}},
     {"kind": "event", "arg": "eventId", "title": "Dinner", "when": "2027-01-08T20:00+02:00"}),
    ("google-drive", "get_file_metadata", {"fileId": "f1"}, {"title": "Budget.xlsx"},
     {"kind": "file", "arg": "fileId", "title": "Budget.xlsx"}),
])
async def test_reads_what_a_call_is_about(items, server, reads, args, answer, expected):
    service = _Service(answer)
    assert await _reader(items, service, server, [reads])(args) == expected
    [(tool, asked)] = service.asked
    assert tool == reads and args.items() <= asked.items()


async def test_an_item_that_cannot_be_read_leaves_the_card_as_it_was(items, monkeypatch):
    args = {"messageId": "m1"}
    for service in (_Service({"error": "gone"}), _Service({"subject": "x"}, error=True), _Service("not json"),
                    _Service(ConnectionError("closed"))):
        assert await _reader(items, service, "outlook", ["get-mail-message"])(args) is None
    unasked = _Service({"subject": "x"})
    assert await _reader(items, unasked, "outlook", ["get-mail-message"])({"body": {}}) is None
    assert unasked.asked == []

    class _Slow(_Service):
        async def call_tool(self, name, arguments):
            await asyncio.sleep(5)

    monkeypatch.setattr(items, "READ_TIMEOUT_SECONDS", 0.01)
    assert await _reader(items, _Slow({}), "outlook", ["get-mail-message"])(args) is None


def test_only_a_connector_s_changing_tools_have_a_reader(items):
    service = _Service({})
    reads = ["get-mail-message"]
    assert _reader(items, service, "outlook", reads) is not None
    assert _reader(items, service, "outlook", reads, tool="get-mail-message") is None  # that read is what is asked
    assert _reader(items, service, "outlook", []) is None  # the user switched it off
    assert _reader(items, service, "outlook", reads, kind="remote") is None  # a server that only took the name
    assert _reader(items, service, "github", reads) is None


async def test_the_approval_names_the_item_only_for_a_call_that_asks(agents_service):
    ap = importlib.import_module("harness.tools.approval_policy")
    read = []

    async def coroutine():
        """Never run here."""

    async def reader(args):
        read.append(args)
        return {"kind": "email", "arg": "messageId", "title": "Report"}

    coroutine.read_item = reader
    tool = SimpleNamespace(name="delete-mail-message", metadata={"mcp_rule": "guarded"}, coroutine=coroutine)
    other = SimpleNamespace(name="mark-read", metadata={}, coroutine=coroutine)
    policy = ap.build_policy([tool, other], builtin_names=[], author_gates={}, legacy_gated={},
                             context={"approval_mode": "autopilot"}, approvals={})
    middleware = ap.ApprovalModeMiddleware(policy, conversation_id=None)
    calls = [{"id": "c1", "name": tool.name, "args": {"messageId": "m1"}}, {"id": "c2", "name": other.name, "args": {}}]
    reply = ModelResponse(result=[AIMessage(content="", tool_calls=calls)])

    async def handler(_request):
        return reply

    answer = await middleware.awrap_model_call(SimpleNamespace(state={}), handler)
    assert isinstance(answer, ExtendedModelResponse) and answer.model_response is reply
    assert read == [{"messageId": "m1"}]
    config = policy.interrupt_on([tool.name, "write_file"])
    text = config[tool.name]["description"](calls[0], answer.command.update, None)
    assert text.startswith("Tool execution requires approval\n\nTool: delete-mail-message\nItem: ")
    assert json.loads(text.rsplit("Item: ", 1)[1])["title"] == "Report"
    assert "Item:" not in config[tool.name]["description"](calls[0], {}, None)
    assert "description" not in config["write_file"]
