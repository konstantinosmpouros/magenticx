"""A tool call that arrived cut never runs, and Claude's tools stream their input live.

The Anthropic half drives the real ``ChatAnthropic`` with the events its API
streams, through a real agent: what LangChain makes of a cut call is the point.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from anthropic.types import (
    InputJSONDelta,
    Message,
    MessageDeltaUsage,
    RawContentBlockDeltaEvent,
    RawContentBlockStartEvent,
    RawMessageDeltaEvent,
    RawMessageStartEvent,
    TextBlock,
    TextDelta,
    ToolUseBlock,
    Usage,
)
from anthropic.types.raw_message_delta_event import Delta
from langchain.agents import create_agent
from langchain.agents.middleware import HumanInTheLoopMiddleware
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.checkpoint.memory import MemorySaver

from harness.agui.normalizer import AGUIStreamNormalizer
from harness.middlewares import ToolErrorMiddleware, WholeCallsMiddleware
from harness.middlewares.whole_calls import CUT_CALLS_KEY, is_cut_call, mark_cut_calls
from harness.models.providers import provider_adapter
from harness.tools.approval_policy import ApprovalMode, build_policy

RAN: list[tuple[str, str]] = []


@tool
def write_file(file_path: str, content: str = "") -> str:
    """Write a file."""
    RAN.append((file_path, content))
    return "written"


@pytest.fixture(autouse=True)
def _nothing_ran():
    RAN.clear()


# ---------------------------------------------------------------- Claude's stream
def _reply(*blocks, stop):
    """The events of one reply; a block is a text, or ``(id, tool, [argument pieces])``."""
    yield RawMessageStartEvent(type="message_start", message=Message(
        id="msg", type="message", role="assistant", model="claude-opus-5-6", content=[],
        usage=Usage(input_tokens=1, output_tokens=1)))
    for index, block in enumerate(blocks):
        if isinstance(block, str):
            yield RawContentBlockStartEvent(type="content_block_start", index=index,
                                            content_block=TextBlock(type="text", text=""))
            yield RawContentBlockDeltaEvent(type="content_block_delta", index=index,
                                            delta=TextDelta(type="text_delta", text=block))
            continue
        call_id, name, pieces = block
        yield RawContentBlockStartEvent(type="content_block_start", index=index,
                                        content_block=ToolUseBlock(type="tool_use", id=call_id, name=name, input={}))
        for piece in pieces:
            yield RawContentBlockDeltaEvent(type="content_block_delta", index=index,
                                            delta=InputJSONDelta(type="input_json_delta", partial_json=piece))
    yield RawMessageDeltaEvent(type="message_delta", delta=Delta(stop_reason=stop, stop_sequence=None),
                               usage=MessageDeltaUsage(output_tokens=9))


def _claude(monkeypatch, *replies):
    """Our Claude model, answering with ``replies``; and the requests it was sent."""
    model = provider_adapter("anthropic").build("claude-opus-5-6", "x", None, streaming=True)
    sent, left = [], list(replies)

    async def create(self, payload):
        sent.append(payload)
        events = left.pop(0)

        async def stream():
            for event in events:
                yield event

        async def parse():
            return stream()

        return SimpleNamespace(parse=parse)

    monkeypatch.setattr(type(model), "_acreate", create)

    async def aparse(raw):
        return await raw.parse()

    monkeypatch.setattr("langchain_anthropic.chat_models._aparse", aparse)
    return model, sent


async def _run(model, *middleware, checkpointer=None):
    """Run an agent on ``model``; its final state and the AG-UI events of its stream."""
    agent = create_agent(model=model, tools=[write_file], checkpointer=checkpointer,
                         middleware=[ToolErrorMiddleware(), WholeCallsMiddleware(), *middleware])
    normalizer = AGUIStreamNormalizer(thread_id="whole")
    config = {"configurable": {"thread_id": "whole"}}
    frames, state = [], None
    async for mode, chunk in agent.astream({"messages": [HumanMessage("go")]}, config,
                                           stream_mode=["messages", "updates", "values"]):
        if mode == "values":
            state = chunk
        else:
            frames += normalizer.handle_chunk((mode, chunk))
    return state["messages"], [json.loads(frame.decode()[len("data: "):]) for frame in frames]


async def test_a_call_cut_at_the_output_limit_is_refused_and_the_whole_ones_run(monkeypatch):
    model, sent = _claude(
        monkeypatch,
        _reply("Writing.", ("a", "write_file", ['{"file_path": "/a', '.md", "content": "one"}']),
               ("b", "write_file", ['{"file_path": "/b.md", "content": "half a fi']), stop="max_tokens"),
        _reply("Done.", stop="end_turn"),
    )
    messages, events = await _run(model)
    assert RAN == [("/a.md", "one")]
    results = {m.tool_call_id: m for m in messages if isinstance(m, ToolMessage)}
    assert results["a"].status == "success"
    assert results["b"].status == "error" and "did not arrive whole" in results["b"].content
    assert "output limit" in results["b"].content
    # The model was told, and its history is a valid request: every call has its result.
    blocks = [b for m in sent[1]["messages"] if isinstance(m["content"], list) for b in m["content"]]
    assert {b["id"] for b in blocks if b["type"] == "tool_use"} == {"a", "b"}
    assert {b["tool_use_id"]: bool(b.get("is_error")) for b in blocks if b["type"] == "tool_result"} == {"a": False, "b": True}
    [failed] = [e for e in events if e["type"] == "TOOL_CALL_RESULT" and e["toolCallId"] == "b"]
    assert failed["error"] is True


@pytest.mark.parametrize("pieces", [
    ['{"file_path": "/a.md", "content": "one"', ', , "x"}'],  # the model's own mistake: LangChain drops what follows
    ["not json at all"],  # LangChain cannot read it: without us the run would end here
])
async def test_invalid_json_is_refused_whatever_the_stop_reason(monkeypatch, pieces):
    model, sent = _claude(monkeypatch, _reply(("a", "write_file", pieces), stop="tool_use"), _reply("Done.", stop="end_turn"))
    messages, _events = await _run(model)
    assert RAN == [] and len(sent) == 2
    [result] = [m for m in messages if isinstance(m, ToolMessage)]
    assert result.status == "error" and "not valid JSON" in result.content


async def test_nobody_is_asked_to_approve_a_cut_call(monkeypatch):
    model, _sent = _claude(
        monkeypatch, _reply(("a", "write_file", ['{"file_path": "/a.md", "content": "ha']), stop="max_tokens"),
        _reply("Done.", stop="end_turn"),
    )
    policy = build_policy([], builtin_names=["write_file"], author_gates=None, legacy_gated={},
                          context={"approval_mode": ApprovalMode.ALWAYS_ASK.value}, approvals={})
    gate = HumanInTheLoopMiddleware(interrupt_on=policy.interrupt_on(["write_file"]))
    messages, events = await _run(model, gate, checkpointer=MemorySaver())
    assert not [e for e in events if e.get("name") == "HITL_INTERRUPT"]
    assert messages[-1].text == "Done." and RAN == []


# ------------------------------------------------------- what counts as cut
def _message(*calls, reason=None, content="", key="finish_reason", invalid=()):
    return AIMessage(content=content, tool_calls=[{"id": i, "name": "write_file", "args": {}} for i in calls],
                     invalid_tool_calls=[{"id": i, "name": "write_file", "args": "x", "error": None} for i in invalid],
                     response_metadata={key: reason} if reason else {})


def test_without_the_providers_text_the_last_call_of_a_stopped_reply_is_cut():
    assert mark_cut_calls(_message("a", "b", reason="length")) == ["b"]
    assert mark_cut_calls(_message("a", "b", reason="tool_calls")) == []
    assert mark_cut_calls(_message("a", reason="MAX_TOKENS")) == []  # Google sends a call whole


def test_the_openai_text_of_a_call_is_read_too():
    block = {"type": "function_call", "call_id": "a", "name": "write_file", "arguments": '{"file_path": "/a'}
    assert mark_cut_calls(_message("a", content=[block])) == ["a"]
    assert mark_cut_calls(_message("a", content=[{**block, "arguments": '{"file_path": "/a"}'}], reason="length")) == []
    # A raw line break in a string is sloppy, not cut.
    assert mark_cut_calls(_message("a", content=[{**block, "arguments": '{"file_path": "a\nb"}'}])) == []


def test_an_unreadable_call_becomes_a_marked_call_and_the_mark_is_found_in_the_state():
    message = _message("a", invalid=["b"])
    assert mark_cut_calls(message) == ["b"]
    assert [call["id"] for call in message.tool_calls] == ["a", "b"] and not message.invalid_tool_calls
    assert message.response_metadata[CUT_CALLS_KEY] == ["b"]
    state = {"messages": [message, ToolMessage("ok", tool_call_id="a")]}
    assert is_cut_call(state, "b") and not is_cut_call(state, "a") and not is_cut_call({}, "b")


# ------------------------------------------------------- eager_input_streaming
def test_every_tool_of_ours_streams_its_input_and_a_server_tool_is_left_alone():
    adapter = provider_adapter("anthropic")
    model = adapter.build("claude-opus-5-6", "x", None)
    ready = {"name": "mcp__x", "description": "d", "input_schema": {"type": "object", "properties": {}}}
    search = adapter.native_web_search_tool()
    bound = model.bind_tools([write_file, ready, search])
    payload = model._get_request_payload([HumanMessage("hi")], **bound.kwargs)
    assert [t.get("eager_input_streaming") for t in payload["tools"]] == [True, True, None]
    assert payload["tools"][2] == search and "eager_input_streaming" not in ready
    # The same bytes on every call: the tools are the beginning of the cached prompt.
    assert model.bind_tools([write_file, ready, search]).kwargs == bound.kwargs


def test_an_answers_schema_is_not_a_tool_to_watch():
    model = provider_adapter("anthropic").build("claude-sonnet-4-5", "x", None)
    structured = model.with_structured_output({"title": "Answer", "description": "d", "type": "object", "properties": {}},
                                              method="function_calling")
    assert "eager_input_streaming" not in json.dumps(structured.first.kwargs["tools"])
