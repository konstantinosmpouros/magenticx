"""Tools on demand (plan 59): the model's tool list never changes, and nobody else can tell.

Pinned here, mostly through a real deepagents agent:

* **what the provider is sent** is the same bytes whatever is connected: the
  tool list and the system prompt, with one connector, none or another;
* **a call through ``use_tool``** is the real tool's call for everything after
  the model: the approval pause, the tool that runs, the history, the stream;
* **a call that cannot run** is explained to the model and never put to the user;
* **the history** goes back to the model as it wrote it, old direct calls too;
* **what is connected** is told in the message, once, and again when it changes.
"""
from __future__ import annotations

import asyncio
import importlib
import json
from types import SimpleNamespace
from typing import Any

import pytest
from deepagents import create_deep_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langchain_core.utils.function_calling import convert_to_openai_tool
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from pydantic import BaseModel, Field

RAN: list[tuple[str, dict]] = []


class _Mail(BaseModel):
    to: str = Field(description="Who gets it.")
    subject: str = ""


def _tool(name: str, server: str | None = None, description: str = "Does a thing.", schema: Any = _Mail) -> StructuredTool:
    async def run(**kwargs: Any) -> str:
        RAN.append((name, kwargs))
        return f"{name} ran"

    return StructuredTool.from_function(coroutine=run, name=name, description=description, args_schema=schema,
                                        metadata={"mcp_server_id": server} if server else None)


GMAIL = [_tool("gmail__send_message", "gmail", "Send an email. It goes out at once.\n\nLong paragraphs follow. " * 9),
         _tool("gmail__search", "gmail", "Search the mailbox.")]
GITHUB = [_tool("github__list_commits", "github", "List the commits of a branch.")]


class _Recording(FakeMessagesListChatModel):
    """Replays scripted replies and keeps what each request held."""

    seen: list = []
    bound: list = []

    def bind_tools(self, tools, **kwargs):
        self.bound.append([convert_to_openai_tool(tool) for tool in tools])
        return self

    def _generate(self, messages, *args, **kwargs):
        self.seen.append(list(messages))
        return super()._generate(messages, *args, **kwargs)


@pytest.fixture(autouse=True)
def _clean():
    RAN.clear()


@pytest.fixture
def od(agents_service):
    module = lambda name: importlib.import_module(name)  # noqa: E731
    return SimpleNamespace(
        names=module("harness.tools.on_demand.names"), catalogue=module("harness.tools.on_demand.catalogue"),
        middleware=module("harness.middlewares.tools_on_demand"), errors=module("harness.middlewares.tool_error"),
    )


def _call(name: str, args: dict, cid: str = "c1") -> AIMessage:
    return AIMessage(content="", tool_calls=[{"id": cid, "name": name, "args": args}])


def _use(name: str, arguments: Any, cid: str = "c1") -> AIMessage:
    return _call("use_tool", {"name": name, "arguments": arguments}, cid)


def _agent(od, tools, replies, *, ask=()):
    model = _Recording(responses=[*replies, AIMessage(content="done")], seen=[], bound=[])
    agent = create_deep_agent(
        model=model, tools=tools, interrupt_on={name: True for name in ask}, checkpointer=MemorySaver(),
        middleware=[od.errors.ToolErrorMiddleware(),
                    od.middleware.ToolsOnDemandMiddleware(od.catalogue.ToolCatalogue(tools))],
    )
    return agent, model


def _run(agent, payload, thread="t1"):
    config = {"configurable": {"thread_id": thread}}

    async def go():
        await agent.ainvoke(payload, config)
        return await agent.aget_state(config)
    return asyncio.run(go())


def _ask(text="go"):
    return {"messages": [{"role": "user", "content": text}]}


# ------------------------------------------------------------ what a provider caches
def test_the_tools_sent_are_the_same_bytes_whatever_is_connected(od):
    sent = []
    for tools in ([], GMAIL, [*GMAIL, *GITHUB], [*reversed(GITHUB), *reversed(GMAIL)]):
        agent, model = _agent(od, tools, [])
        _run(agent, _ask())
        sent.append((json.dumps(model.bound[0]), model.seen[0][0].content))
    assert len(set(sent)) == 1
    names = [tool["function"]["name"] for tool in json.loads(sent[0][0])]
    assert names.count("use_tool") == names.count("discover_tools") == names.count("load_tools") == 1
    assert not [name for name in names if "__" in name]


# ------------------------------------------------------------------- a call that runs
@pytest.mark.parametrize("arguments", [{"to": "a@b.c"}, '{"to": "a@b.c"}'])
def test_a_use_tool_call_is_the_real_tool_s_call_for_everyone_else(od, arguments):
    agent, model = _agent(od, GMAIL, [_use("gmail__send_message", arguments)])
    messages = _run(agent, _ask()).values["messages"]
    assert RAN == [("gmail__send_message", {"to": "a@b.c", "subject": ""})]
    [call] = messages[1].tool_calls
    assert (call["name"], call["args"]) == ("gmail__send_message", {"to": "a@b.c"})
    assert messages[2].name == "gmail__send_message"
    # And the model reads back what it wrote.
    asked, answered = model.seen[1][-2:]
    assert asked.tool_calls[0]["name"] == "use_tool"
    assert asked.tool_calls[0]["args"] == {"name": "gmail__send_message", "arguments": {"to": "a@b.c"}}
    assert (answered.name, answered.content) == ("use_tool", "gmail__send_message ran")


def test_the_approval_pause_is_about_the_real_tool_and_an_edit_reaches_it(od):
    agent, _ = _agent(od, GMAIL, [_use("gmail__send_message", {"to": "a@b.c"})], ask=["gmail__send_message"])
    state = _run(agent, _ask())
    assert RAN == []
    [request] = state.interrupts[0].value["action_requests"]
    assert (request["name"], request["args"]) == ("gmail__send_message", {"to": "a@b.c"})
    _run(agent, Command(resume={"decisions": [{"type": "approve"}]}))
    assert [name for name, _ in RAN] == ["gmail__send_message"]


# ---------------------------------------------------------------- a call that cannot run
@pytest.mark.parametrize(("name", "arguments", "says"), [
    ("gmail__send_message", {"subject": "x"}, "'to' is a required property"),
    ("gmail__send_mesage", {"to": "a@b.c"}, "gmail__send_message"),
    ("gmail__send_message", "not json", "valid dictionary"),
])
def test_a_call_that_cannot_run_is_explained_and_never_put_to_the_user(od, name, arguments, says):
    agent, _ = _agent(od, GMAIL, [_use(name, arguments)], ask=["gmail__send_message"])
    state = _run(agent, _ask())
    assert RAN == [] and not state.interrupts
    [answer] = [m for m in state.values["messages"] if isinstance(m, ToolMessage)]
    assert answer.status == "error" and says in answer.content


def test_a_listed_tool_called_through_use_tool_is_told_to_be_called_directly(od):
    agent, _ = _agent(od, GMAIL, [_use("write_file", {"file_path": "/x", "content": "y"})])
    [answer] = [m for m in _run(agent, _ask()).values["messages"] if isinstance(m, ToolMessage)]
    assert answer.status == "error" and "directly" in answer.content


# -------------------------------------------------------------------- the history
def test_an_older_direct_call_and_one_of_a_removed_connector_read_as_use_tool(od):
    agent, model = _agent(od, GITHUB, [])
    _run(agent, {"messages": [
        HumanMessage("before"), _call("gmail__search", {"to": "x"}, "old"),
        ToolMessage("found", tool_call_id="old", name="gmail__search"), HumanMessage("now")]})
    _, _, call, result, _ = model.seen[0]
    assert call.tool_calls[0]["args"] == {"name": "gmail__search", "arguments": {"to": "x"}}
    assert (call.tool_calls[0]["name"], result.name) == ("use_tool", "use_tool")


# --------------------------------------------------------------- what is connected
def test_the_message_says_what_is_connected_once_and_again_when_it_changes(od):
    middleware = lambda tools: od.middleware.ToolsOnDemandMiddleware(od.catalogue.ToolCatalogue(tools))  # noqa: E731
    first = HumanMessage("<context>Sent Monday</context>\n\nhi", id="m1")
    [told] = asyncio.run(middleware([*GMAIL, *GITHUB]).abefore_agent({"messages": [first]}, None))["messages"]
    assert told.id == "m1"
    assert told.content == "<context>Sent Monday · Connected services: Github, Gmail.</context>\n\nhi"
    later = [told, AIMessage("hello"), HumanMessage("<context>Sent Tuesday</context>\n\nand?", id="m2")]
    assert asyncio.run(middleware([*GITHUB, *GMAIL]).abefore_agent({"messages": later}, None)) is None
    [changed] = asyncio.run(middleware(GITHUB).abefore_agent({"messages": later}, None))["messages"]
    assert "Connected services: Github." in changed.content
    [none] = asyncio.run(middleware([]).abefore_agent({"messages": later}, None))["messages"]
    assert "Connected services: none." in none.content
    assert asyncio.run(middleware([]).abefore_agent({"messages": [first]}, None)) is None


# -------------------------------------------------------------- discover and load
def _tools(od, tools):
    built = importlib.import_module("harness.tools.on_demand.tools").build_on_demand_tools(od.catalogue.ToolCatalogue(tools))
    return {tool.name: tool for tool in built}


def test_discover_goes_from_services_to_short_lines(od):
    discover = _tools(od, [*GMAIL, *GITHUB])["discover_tools"]
    overview = asyncio.run(discover.ainvoke({}))
    assert "- Gmail: 2 tools" in overview and "- Github: 1 tools" in overview and "gmail__" not in overview
    listing = asyncio.run(discover.ainvoke({"source": "gmail"}))
    assert "- gmail__send_message: Send an email." in listing and "Long paragraphs" not in listing
    assert "github__list_commits" in asyncio.run(discover.ainvoke({"words": "commits of a branch"}))
    assert "no document open" in asyncio.run(discover.ainvoke({"source": "Canvas"}))
    assert "is not connected" in asyncio.run(discover.ainvoke({"source": "Notion"}))


def _shown(name, message):
    """What the browser gets of a tool's result."""
    normalizer = importlib.import_module("harness.agui.normalizer").AGUIStreamNormalizer(thread_id=f"shown-{name}")
    frames = [*normalizer.handle_chunk(("updates", {"model": {"messages": [_call(name, {})]}})),
              *normalizer.handle_chunk(("updates", {"tools": {"messages": [message]}}))]
    events = [json.loads(line[6:]) for line in b"".join(frames).decode().splitlines() if line.startswith("data: ")]
    [result] = [event for event in events if event["type"] == "TOOL_CALL_RESULT"]
    return result["content"]


def test_the_browser_gets_what_was_looked_at_and_never_a_definition(od):
    tools = _tools(od, GMAIL)
    call = lambda name, args: asyncio.run(tools[name].ainvoke({"type": "tool_call", "id": "c1", "name": name, "args": args}))  # noqa: E731
    found = _shown("discover_tools", call("discover_tools", {"source": "gmail"}))
    assert json.loads(found) == {"found": [{"id": "gmail", "title": "Gmail", "builtin": False, "tools": 2}]}
    assert _shown("load_tools", call("load_tools", {"names": ["gmail__search"]})) == ""


def test_a_description_without_sentences_is_cut_at_a_word(od):
    line = od.catalogue.one_line("word " * 200)
    assert len(line) <= 111 and line.endswith("word…")


def test_load_gives_the_whole_definition_and_names_what_is_close(od):
    load = _tools(od, GMAIL)["load_tools"]
    text = asyncio.run(load.ainvoke({"names": ["gmail__send_message", "gmail__sendmessage"]}))
    assert "Long paragraphs" in text and '"required":["to"]' in text and "Close to it: gmail__" in text


# ------------------------------------------------------------------------ the stream
def test_the_stream_shows_the_real_tool_and_never_use_tool(agents_service):
    normalizer = importlib.import_module("harness.agui.normalizer").AGUIStreamNormalizer(thread_id="on-demand")
    text = '{"name": "gmail__send_message", "arguments": {"to": "a@b.c"}}'
    frames: list[bytes] = []
    for start in range(0, len(text), 7):
        first = start == 0
        piece = {"index": 0, "id": "c1" if first else None, "name": "use_tool" if first else None,
                 "args": text[start:start + 7]}
        frames += normalizer.handle_chunk(("messages", AIMessageChunk(content="", tool_call_chunks=[piece])))
    opened = b"".join(frames).decode()
    assert "gmail__send_message" in opened and "use_tool" not in opened  # the card is there before the call is whole
    real = _call("gmail__send_message", {"to": "a@b.c"})
    frames += normalizer.handle_chunk(("updates", {"model": {"messages": [real]}}))
    raw = b"".join(frames).decode()
    assert "use_tool" not in raw and "arguments" not in raw
    assert raw.count("TOOL_CALL_START") == 1 and "a@b.c" in raw
