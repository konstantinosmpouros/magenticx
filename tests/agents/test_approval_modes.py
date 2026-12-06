"""Approval modes (plan 39 A): which tool calls stop for the person, decided at every call.

Pinned here:

* **the policy table** — every mode × category, the person's "Ask first" gates
  (counted only in "ask for selected tools"), the agent author's gates as their
  starting value, ``execute`` (asks unless Autopilot), the UX tools (never ask)
  and the legacy path (no mode: exactly what was gated before);
* **MCP tools** — their category from the server's hints (display only): in
  "Ask before changes" every MCP tool asks whatever its hints say, in Autopilot
  none does, and a server's trust plays no part in any mode;
* **the mode middleware** — live from Redis, the run's snapshot when Redis has
  nothing or is down, the state written only when the value changed;
* **through a real deepagents agent and checkpointer** — an unselected tool runs
  and a selected one asks; every MCP tool asks in "Ask before changes"; a mode switched in Redis applies from the next model call; a switch
  during an approval pause does not break the resume (the decision is pinned in
  the step's state).
"""
from __future__ import annotations

import asyncio
import importlib
import json
from types import SimpleNamespace

import fakeredis.aioredis
import pytest
from deepagents import create_deep_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from redis.exceptions import ConnectionError as RedisConnectionError

MODES = ("always_ask", "ask_changes", "ask_selected", "autopilot")


@pytest.fixture
def ap(agents_service):
    return importlib.import_module("harness.tools.approval_policy")


def _tool(name, hints=None):
    return SimpleNamespace(name=name, metadata=hints)


def _policy(ap, *, mode=None, approvals=None, author=None, legacy=None, tools=()):
    return ap.build_policy(
        list(tools),
        builtin_names=list(importlib.import_module("harness.tools.builtins").BUILTIN_BY_NAME),
        author_gates=author or {},
        legacy_gated=legacy or {},
        context={"approval_mode": mode} if mode else {},
        approvals=approvals or {},
    )


def _asks(policy, name, ap, mode=None):
    snapshot = policy.start if mode is None else ap.Snapshot(mode=ap.ApprovalMode(mode), gates=policy.start.gates)
    return policy.decide(name, snapshot)[0]


# ---------------------------------------------------------------------------
# The policy table
# ---------------------------------------------------------------------------
def test_each_mode_asks_for_what_it_says(ap):
    policy = _policy(ap)
    # read_file (read), write_file (change), execute, present_artifact (UX)
    table = {
        "always_ask": (True, True, True, False),
        "ask_changes": (False, True, True, False),
        "ask_selected": (False, False, True, False),
        "autopilot": (False, False, False, False),
    }
    for mode, expected in table.items():
        got = tuple(_asks(policy, name, ap, mode) for name in ("read_file", "write_file", "execute", "present_artifact"))
        assert got == expected, mode


def test_ux_tools_never_ask_in_any_mode_even_when_gated(ap):
    ux = ("ask_user", "present_artifact", "write_todos", "render_chart",
          "list_comments", "reply_to_comment", "add_comment", "review_suggestions")
    policy = _policy(ap, approvals={name: True for name in ux}, author={"write_todos": True})
    for mode in MODES:
        assert not any(_asks(policy, name, ap, mode) for name in ux), mode
    # And they are not offered to the approval middleware at all.
    assert not set(ux) & set(policy.interrupt_on([*ux, "read_file"]))


def test_ask_first_gates_count_only_in_ask_for_selected_tools(ap):
    policy = _policy(ap, approvals={"read_file": True, "write_file": False})
    assert _asks(policy, "read_file", ap, "ask_selected")
    # "Ask before changes" is the mode alone: a gated read still runs, an
    # ungated change still asks.
    assert not _asks(policy, "read_file", ap, "ask_changes")
    assert _asks(policy, "write_file", ap, "ask_changes")
    assert not _asks(policy, "read_file", ap, "autopilot")
    assert not _asks(policy, "write_file", ap, "ask_selected")


def test_the_authors_gates_are_the_starting_value_of_ask_first(ap):
    policy = _policy(ap, author={"remember": True, "task": True})
    assert _asks(policy, "remember", ap, "ask_selected")
    # A deprecated gate key from a stored definition still gates its renamed tool.
    assert _asks(policy, "start_async_task", ap, "ask_selected")
    overridden = _policy(ap, author={"remember": True}, approvals={"remember": False})
    assert not _asks(overridden, "remember", ap, "ask_selected")


def test_execute_asks_unless_autopilot_whatever_the_gates_say(ap):
    policy = _policy(ap, approvals={"execute": False})
    for mode in ("always_ask", "ask_changes", "ask_selected"):
        assert _asks(policy, "execute", ap, mode), mode
    assert not _asks(policy, "execute", ap, "autopilot")


def test_without_a_mode_the_run_gates_exactly_what_it_did_before(ap):
    policy = _policy(ap, legacy={"write_file": True, "execute": True, "lookup": False})
    assert policy.start.mode is None
    assert _asks(policy, "write_file", ap) and _asks(policy, "execute", ap)
    assert not _asks(policy, "read_file", ap) and not _asks(policy, "lookup", ap)
    # An unknown mode from the wire degrades to the same legacy behaviour.
    assert _policy(ap, mode="bypass_everything").start.mode is None


def test_mcp_tools_take_their_category_from_the_servers_hints(ap):
    tools = [
        _tool("search", {"readOnlyHint": True}),
        _tool("drop_table", {"destructiveHint": True}),
        _tool("create_issue", {"readOnlyHint": False, "destructiveHint": False}),
        _tool("mystery", None),
    ]
    policy = _policy(ap, tools=tools)
    assert [policy.categories[t.name].value for t in tools] == ["read", "destructive", "change", "destructive"]
    # The hints are the server's own claims: in "ask before changes" every MCP
    # tool asks, the read-only one included.
    assert [_asks(policy, t.name, ap, "ask_changes") for t in tools] == [True, True, True, True]


# One read-only MCP tool and one destructive one, each from a server the person
# never marked Trusted (``trusted`` is not even read any more).
_MCP_TOOLS = (
    _tool("search", {"readOnlyHint": True, "mcp_trusted": False}),
    _tool("drop_table", {"destructiveHint": True, "mcp_trusted": False}),
)


def test_autopilot_asks_for_nothing_not_even_execute_or_an_untrusted_servers_tool(ap):
    policy = _policy(ap, tools=_MCP_TOOLS, approvals={"execute": True, "write_file": True, "search": True},
                     author={"drop_table": True})
    for name in ("read_file", "write_file", "edit_file", "execute", "forget", "search", "drop_table"):
        assert not _asks(policy, name, ap, "autopilot"), name


def test_ask_selected_asks_for_the_picked_tools_and_execute_only(ap, monkeypatch):
    monkeypatch.setattr(ap, "get_tool_cache_key", lambda tool: f"srv/{tool.name}")
    policy = _policy(ap, tools=_MCP_TOOLS, approvals={"read_file": True, "srv/search": True,
                                                      "write_file": False, "forget": False})
    asked = {name for name in ("read_file", "write_file", "edit_file", "execute", "forget", "search", "drop_table")
             if _asks(policy, name, ap, "ask_selected")}
    # edit_file keeps its platform default off here: only the author's or the person's gates count.
    assert asked == {"read_file", "search", "execute"}


def test_ask_changes_asks_for_changing_builtins_and_every_mcp_tool(ap):
    policy = _policy(ap, tools=_MCP_TOOLS, approvals={"write_file": False, "search": False})
    for name in ("write_file", "edit_file", "execute", "remember", "forget", "start_async_task",
                 "create_skill", "search", "drop_table"):
        assert _asks(policy, name, ap, "ask_changes"), name
    for name in ("read_file", "ls", "glob", "grep", "view_image", "check_async_task", "search_past_conversations"):
        assert not _asks(policy, name, ap, "ask_changes"), name
    assert policy.decide("search", ap.Snapshot(mode=ap.ApprovalMode.ASK_CHANGES)) == (True, "mcp_tool")


def test_always_ask_asks_for_everything_but_the_ux_tools(ap):
    policy = _policy(ap, tools=_MCP_TOOLS, approvals={"read_file": False, "search": False})
    for name in ("read_file", "ls", "write_file", "execute", "check_async_task", "search", "drop_table"):
        assert _asks(policy, name, ap, "always_ask"), name
    for name in ("ask_user", "present_artifact", "write_todos", "render_chart", "add_comment"):
        assert not _asks(policy, name, ap, "always_ask"), name


def test_an_mcp_gate_is_keyed_by_the_tools_cache_key(ap, monkeypatch):
    monkeypatch.setattr(ap, "get_tool_cache_key", lambda tool: f"arxiv/{tool.name}")
    policy = _policy(ap, tools=[_tool("search_papers", {"readOnlyHint": True})],
                     approvals={"arxiv/search_papers": True})
    assert policy.key_of["search_papers"] == "arxiv/search_papers"
    assert _asks(policy, "search_papers", ap, "ask_selected")


# ---------------------------------------------------------------------------
# The mode middleware
# ---------------------------------------------------------------------------
def _middleware(ap, policy, client):
    return ap.ApprovalModeMiddleware(policy, conversation_id="c1", redis_client=client)


def test_the_live_mode_comes_from_redis_and_is_written_only_when_it_changes(ap):
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    policy = _policy(ap, mode="ask_changes", approvals={"read_file": True})
    mw = _middleware(ap, policy, client)

    async def go():
        first = await mw.abefore_model({}, None)
        same = await mw.abefore_model(first, None)
        await client.set(ap.redis_key("c1"), json.dumps({"mode": "autopilot"}))
        switched = await mw.abefore_model(first, None)
        return first, same, switched

    first, same, switched = asyncio.run(go())
    assert first == {ap.SNAPSHOT_KEY: {"mode": "ask_changes", "gates": {"read_file": True}}}
    assert same is None  # nothing changed, nothing written
    # The live value without gates keeps the run's own.
    assert switched == {ap.SNAPSHOT_KEY: {"mode": "autopilot", "gates": {"read_file": True}}}


def test_redis_down_or_garbage_falls_back_to_the_runs_snapshot(ap):
    class _Down:
        async def get(self, key):
            raise RedisConnectionError("down")

    policy = _policy(ap, mode="ask_selected")
    expected = {ap.SNAPSHOT_KEY: {"mode": "ask_selected", "gates": {}}}
    assert asyncio.run(_middleware(ap, policy, _Down()).abefore_model({}, None)) == expected

    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    asyncio.run(client.set(ap.redis_key("c1"), "not json"))
    assert asyncio.run(_middleware(ap, policy, client).abefore_model({}, None)) == expected
    asyncio.run(client.set(ap.redis_key("c1"), json.dumps({"mode": "nonsense"})))
    assert asyncio.run(_middleware(ap, policy, client).abefore_model({}, None)) == expected


# ---------------------------------------------------------------------------
# Through a real deepagents agent and checkpointer
# ---------------------------------------------------------------------------
class _Scripted(FakeMessagesListChatModel):
    """Replays scripted replies."""

    def bind_tools(self, tools, **kwargs):
        return self


RAN: list[str] = []


@tool
def lookup(query: str) -> str:
    """Look something up (reads only)."""
    RAN.append("lookup")
    return f"found {query}"


@tool
def publish(text: str) -> str:
    """Publish text (changes something)."""
    RAN.append("publish")
    return "published"


#: Set by a test: while ``switch_mode`` runs, the live mode in Redis changes.
SWITCH: dict = {}


@tool
async def switch_mode(note: str) -> str:
    """A step during which the person switches the conversation's mode."""
    RAN.append("switch_mode")
    if SWITCH:
        await SWITCH["client"].set(SWITCH["key"], json.dumps({"mode": SWITCH["mode"]}))
    return "ok"


lookup.metadata = {"readOnlyHint": True}
publish.metadata = {"readOnlyHint": False, "destructiveHint": False}
switch_mode.metadata = {"readOnlyHint": True}


def _call(*calls):
    return AIMessage(content="", tool_calls=[{"id": cid, "name": name, "args": args} for cid, name, args in calls])


def _agent(ap, responses, *, mode, client, approvals=None):
    RAN.clear()
    tools = [lookup, publish, switch_mode]
    # "publish" is the person's selected tool, for the runs in "ask for selected tools".
    policy = _policy(ap, mode=mode, tools=tools, approvals={"publish": True} if approvals is None else approvals)
    return create_deep_agent(
        model=_Scripted(responses=responses),
        tools=tools,
        interrupt_on=policy.interrupt_on([t.name for t in tools]),
        middleware=[_middleware(ap, policy, client)],
        checkpointer=MemorySaver(),
    )


def _run(agent, payload, config):
    async def go():
        async for _ in agent.astream(payload, config, stream_mode=["updates"]):
            pass
        return await agent.aget_state(config)
    return asyncio.run(go())


def _paused_on(state):
    """The names of the calls the run is waiting on, or []."""
    for interrupt in state.interrupts:
        return [request["name"] for request in interrupt.value["action_requests"]]
    return []


def test_every_mcp_tool_asks_in_ask_before_changes_even_a_read(ap):
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    agent = _agent(ap, [_call(("c1", "lookup", {"query": "x"}), ("c2", "publish", {"text": "y"})),
                        AIMessage(content="done")], mode="ask_changes", client=client, approvals={})
    config = {"configurable": {"thread_id": "t0"}}

    state = _run(agent, {"messages": [{"role": "user", "content": "go"}]}, config)

    assert RAN == []
    assert sorted(_paused_on(state)) == ["lookup", "publish"]


def test_an_unselected_tool_runs_and_a_selected_one_asks_in_ask_for_selected_tools(ap):
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    agent = _agent(ap, [_call(("c1", "lookup", {"query": "x"})), _call(("c2", "publish", {"text": "y"})),
                        AIMessage(content="done")], mode="ask_selected", client=client)
    config = {"configurable": {"thread_id": "t1"}}

    state = _run(agent, {"messages": [{"role": "user", "content": "go"}]}, config)

    assert RAN == ["lookup"]
    assert _paused_on(state) == ["publish"]
    _run(agent, Command(resume={"decisions": [{"type": "approve"}]}), config)
    assert RAN == ["lookup", "publish"]


def test_a_mode_switched_mid_run_applies_from_the_next_model_call(ap):
    """Autopilot lets the first step's change run; the person then switches to
    "Always ask" while the agent works, and the next step's read asks."""
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    asyncio.run(client.set(ap.redis_key("c1"), json.dumps({"mode": "autopilot"})))
    SWITCH.update(client=client, key=ap.redis_key("c1"), mode="always_ask")
    agent = _agent(ap, [_call(("c1", "publish", {"text": "a"}), ("c2", "switch_mode", {"note": "now"})),
                        _call(("c3", "lookup", {"query": "b"})), AIMessage(content="done")],
                   mode="ask_selected", client=client)

    state = _run(agent, {"messages": [{"role": "user", "content": "go"}]}, {"configurable": {"thread_id": "t2"}})

    assert sorted(RAN) == ["publish", "switch_mode"]  # Autopilot: the change did not ask
    assert _paused_on(state) == ["lookup"]  # the live "Always ask" applies from the next call


@pytest.mark.parametrize("switch_to, expected_ran", [
    ("autopilot", ["publish", "lookup"]),    # would ask for nothing now
    ("always_ask", ["publish", "lookup"]),   # would ask for both now
])
def test_a_switch_during_the_pause_does_not_break_the_resume(ap, switch_to, expected_ran):
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    agent = _agent(ap, [_call(("c1", "publish", {"text": "a"}), ("c2", "lookup", {"query": "b"})),
                        AIMessage(content="done")], mode="ask_selected", client=client)
    config = {"configurable": {"thread_id": f"pause-{switch_to}"}}

    state = _run(agent, {"messages": [{"role": "user", "content": "go"}]}, config)
    assert _paused_on(state) == ["publish"]  # one gated call, one decision expected

    asyncio.run(client.set(ap.redis_key("c1"), json.dumps({"mode": switch_to})))
    final = _run(agent, Command(resume={"decisions": [{"type": "approve"}]}), config)

    assert sorted(RAN) == sorted(expected_ran)
    assert _paused_on(final) == []


def test_a_rejected_call_stays_rejected_after_a_switch_to_autopilot(ap):
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    agent = _agent(ap, [_call(("c1", "publish", {"text": "a"})), AIMessage(content="done")],
                   mode="ask_selected", client=client)
    config = {"configurable": {"thread_id": "reject"}}

    assert _paused_on(_run(agent, {"messages": [{"role": "user", "content": "go"}]}, config)) == ["publish"]
    asyncio.run(client.set(ap.redis_key("c1"), json.dumps({"mode": "autopilot"})))
    _run(agent, Command(resume={"decisions": [{"type": "reject", "message": "no"}]}), config)

    assert "publish" not in RAN
