from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage, ToolMessage


def _norm(agents_service, thread_id="t-1"):
    return agents_service.normalizer.AGUIStreamNormalizer(thread_id=thread_id)


@pytest.fixture(autouse=True)
def _clear_run_memory(agents_service):
    # What a run announced persists per thread_id across normalizer instances
    # (so a HITL resume does not repeat it). Tests share thread_id="t-1", so
    # clear the module-global store around each test to keep them isolated.
    agents_service.normalizer._RUNS.clear()
    yield
    agents_service.normalizer._RUNS.clear()


def _decode(frame):
    """An AG-UI event: as is when already a dict (the normalizer's internals),
    else the JSON data payload of its SSE frame."""
    if isinstance(frame, dict):
        return frame
    if isinstance(frame, (bytes, bytearray)):
        text = frame.decode("utf-8")
    else:
        text = str(frame)
    for line in text.splitlines():
        if line.startswith("data:"):
            return json.loads(line[len("data:"):].lstrip())
    raise AssertionError(f"no data line in frame: {text!r}")


def _payloads(frames):
    return [_decode(f) for f in frames]


def _types(frames):
    return [p.get("type") for p in _payloads(frames)]


def _names(frames):
    """For CUSTOM events, return the 'name' field; else the 'type'."""
    out = []
    for p in _payloads(frames):
        if p.get("type") == "CUSTOM":
            out.append(p.get("name"))
        else:
            out.append(p.get("type"))
    return out


def _custom_value(frame):
    p = _decode(frame)
    assert p.get("type") == "CUSTOM"
    return p["name"], p["value"]


# ----------------------------------------------------------------------------
# envelope unwrapping
# ----------------------------------------------------------------------------
def test_unwrap_two_tuple_messages(agents_service):
    norm = _norm(agents_service)
    mode, payload, meta = norm._unwrap(("messages", AIMessageChunk(content="hi")))
    assert mode == "messages"
    assert isinstance(payload, AIMessageChunk)
    assert meta is None


def test_unwrap_legacy_message_meta_tuple(agents_service):
    norm = _norm(agents_service)
    msg = AIMessageChunk(content="hi")
    chunk = ("messages", (msg, {"k": "v"}))
    mode, payload, meta = norm._unwrap(chunk)
    assert mode == "messages"
    assert payload is msg
    assert meta == {"k": "v"}


def test_unwrap_legacy_message_meta_tuple_non_dict_meta(agents_service):
    norm = _norm(agents_service)
    msg = AIMessageChunk(content="hi")
    chunk = ("messages", (msg, "not-a-dict"))
    mode, payload, meta = norm._unwrap(chunk)
    assert mode == "messages"
    assert payload is msg
    assert meta is None


def test_unwrap_dict_chunk_is_updates(agents_service):
    norm = _norm(agents_service)
    mode, payload, meta = norm._unwrap({"some_node": {}})
    assert mode == "updates"
    assert payload == {"some_node": {}}


def test_unwrap_unknown_chunk(agents_service):
    norm = _norm(agents_service)
    mode, payload, meta = norm._unwrap("just a string")
    assert mode is None
    assert payload == "just a string"


def test_unwrap_metadata_after_payload(agents_service):
    norm = _norm(agents_service)
    chunk = ("updates", {"n": {}}, {"meta": 1})
    mode, payload, meta = norm._unwrap(chunk)
    assert mode == "updates"
    assert meta == {"meta": 1}


def test_handle_chunk_unknown_mode_returns_empty(agents_service):
    norm = _norm(agents_service)
    assert norm.handle_chunk("not a recognized chunk") == []


# ----------------------------------------------------------------------------
# messages mode — AI text deltas
# ----------------------------------------------------------------------------
def test_ai_message_chunk_first_delta_emits_start_then_chunk(agents_service):
    norm = _norm(agents_service)
    out = norm.handle_chunk(("messages", AIMessageChunk(content="Hello")))
    types = _types(out)
    assert types == ["TEXT_MESSAGE_START", "TEXT_MESSAGE_CHUNK"]
    # message_id is the thread_id
    start = _decode(out[0])
    assert start["messageId"] == "t-1"


def test_ai_message_chunk_second_delta_only_chunk(agents_service):
    norm = _norm(agents_service)
    norm.handle_chunk(("messages", AIMessageChunk(content="Hello")))
    out = norm.handle_chunk(("messages", AIMessageChunk(content=" world")))
    assert _types(out) == ["TEXT_MESSAGE_CHUNK"]
    chunk = _decode(out[0])
    assert chunk["delta"] == " world"


def test_ai_message_empty_delta_no_events(agents_service):
    norm = _norm(agents_service)
    out = norm.handle_chunk(("messages", AIMessageChunk(content="")))
    assert out == []


def test_ai_message_list_content_extracts_text(agents_service):
    norm = _norm(agents_service)
    content = [
        {"type": "text", "text": "foo"},
        {"type": "text", "text": "bar"},
        {"type": "image", "url": "ignored"},
        "baz",  # a bare string in a content list is text (Gemini)
    ]
    out = norm.handle_chunk(("messages", AIMessageChunk(content=content)))
    types = _types(out)
    assert types[-1] == "TEXT_MESSAGE_CHUNK"
    assert _decode(out[-1])["delta"] == "foobarbaz"


def test_messages_other_kind_ignored(agents_service):
    norm = _norm(agents_service)
    out = norm.handle_chunk(("messages", HumanMessage(content="user text")))
    assert out == []


# ----------------------------------------------------------------------------
# messages mode — summarization suppression
#
# deepagents/langchain compresses history via an internal LLM call whose tokens
# stream on the messages channel tagged metadata.lc_source=="summarization". It
# must never render as the assistant's reply (the "SESSION INTENT/SUMMARY/..."
# leak). The normalizer drops any messages-mode chunk carrying that marker.
# ----------------------------------------------------------------------------
def test_summarization_ai_chunk_suppressed(agents_service):
    # The summary's text never surfaces; only the fact that a compaction
    # started does (plan 34), once.
    norm = _norm(agents_service)
    chunk = (
        "messages",
        AIMessageChunk(content="## SESSION INTENT\nSummarize the PDF."),
        {"langgraph_node": "model", "lc_source": "summarization"},
    )
    first = norm.handle_chunk(chunk)
    assert _names(first) == ["CONTEXT_COMPACTION"]
    assert _custom_value(first[0])[1] == {"phase": "started", "trigger": "auto"}
    assert norm.handle_chunk(chunk) == []


def test_summarization_then_real_answer_only_emits_answer(agents_service):
    norm = _norm(agents_service)
    # internal summarization stream — suppressed
    norm.handle_chunk(
        ("messages", AIMessageChunk(content="## SUMMARY\nstuff"), {"lc_source": "summarization"})
    )
    # the real reply that follows — must still render, starting cleanly
    out = norm.handle_chunk(
        ("messages", AIMessageChunk(content="Here is the real answer."), {"langgraph_node": "model"})
    )
    assert _types(out) == ["TEXT_MESSAGE_START", "TEXT_MESSAGE_CHUNK"]
    assert _decode(out[-1])["delta"] == "Here is the real answer."


# ----------------------------------------------------------------------------
# messages mode — ToolMessage results
# ----------------------------------------------------------------------------
def test_tool_message_result_only_if_pending(agents_service):
    norm = _norm(agents_service)
    # tool_call_id not pending => nothing emitted
    tm = ToolMessage(content="result", tool_call_id="tc-1")
    out = norm.handle_chunk(("messages", tm))
    assert out == []


def test_tool_message_result_emits_after_started(agents_service):
    norm = _norm(agents_service)
    # Start a tool through updates first
    ai = AIMessage(
        content="",
        tool_calls=[{"id": "tc-1", "name": "search", "args": {"q": "x"}}],
    )
    start_out = norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    assert _names(start_out) == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]

    tm = ToolMessage(content="the answer", tool_call_id="tc-1")
    out = norm.handle_chunk(("messages", tm))
    assert _types(out) == ["TOOL_CALL_RESULT"]
    res = _decode(out[0])
    assert res["content"] == "the answer"


def test_tool_message_result_deduped_after_finished(agents_service):
    norm = _norm(agents_service)
    ai = AIMessage(content="", tool_calls=[{"id": "tc-1", "name": "search", "args": {}}])
    norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    tm = ToolMessage(content="x", tool_call_id="tc-1")
    norm.handle_chunk(("messages", tm))
    # second time => already finished => no events
    out = norm.handle_chunk(("messages", tm))
    assert out == []


def test_tool_message_no_tool_call_id_ignored(agents_service):
    norm = _norm(agents_service)
    tm = ToolMessage(content="x", tool_call_id="")
    out = norm.handle_chunk(("messages", tm))
    assert out == []


def test_tool_message_ignored_id_discarded(agents_service):
    norm = _norm(agents_service)
    # write_todos marks the id ignored
    ai = AIMessage(
        content="",
        tool_calls=[{"id": "wt-1", "name": "write_todos", "args": {"todos": [{"content": "a", "status": "pending"}]}}],
    )
    norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    assert "wt-1" in norm._silent_tools
    tm = ToolMessage(content="ignored", tool_call_id="wt-1")
    out = norm.handle_chunk(("messages", tm))
    assert out == []
    # discarded from the ignored set
    assert "wt-1" not in norm._silent_tools


# ----------------------------------------------------------------------------
# updates mode — tool calls
# ----------------------------------------------------------------------------
def test_updates_non_dict_payload_returns_empty(agents_service):
    norm = _norm(agents_service)
    out = norm._on_updates(["not", "a", "dict"], None)
    assert out == []


def test_updates_node_value_none_or_non_dict_skipped(agents_service):
    norm = _norm(agents_service)
    out = norm.handle_chunk(("updates", {"node_a": None, "node_b": "string"}))
    assert out == []


def test_updates_normal_tool_emits_start_args(agents_service):
    norm = _norm(agents_service)
    ai = AIMessage(content="", tool_calls=[{"id": "tc-9", "name": "calc", "args": {"a": 1}}])
    out = norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    assert _names(out) == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]
    args = _decode(out[1])
    assert json.loads(args["delta"]) == {"a": 1}
    assert "tc-9" in norm._open_tools
    assert "tc-9" in norm._started_tools


def test_updates_normal_tool_deduped_when_already_started(agents_service):
    norm = _norm(agents_service)
    ai = AIMessage(content="", tool_calls=[{"id": "tc-9", "name": "calc", "args": {}}])
    norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    out = norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    assert out == []


# ----------------------------------------------------------------------------
# updates mode — write_todos / plan snapshot dedup
# ----------------------------------------------------------------------------
def test_updates_write_todos_emits_plan_snapshot(agents_service):
    norm = _norm(agents_service)
    todos = [{"content": "step1", "status": "pending"}]
    ai = AIMessage(content="", tool_calls=[{"id": "wt-1", "name": "write_todos", "args": {"todos": todos}}])
    out = norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    assert _names(out) == ["PLAN_SNAPSHOT"]
    name, value = _custom_value(out[0])
    assert [{"content": i["content"], "status": i["status"]} for i in value["items"]] == todos
    assert "wt-1" in norm._silent_tools


def test_updates_write_todos_dedup_same_fingerprint(agents_service):
    norm = _norm(agents_service)
    todos = [{"content": "step1", "status": "pending"}]
    ai = AIMessage(content="", tool_calls=[{"id": "wt-1", "name": "write_todos", "args": {"todos": todos}}])
    norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    ai2 = AIMessage(content="", tool_calls=[{"id": "wt-2", "name": "write_todos", "args": {"todos": todos}}])
    out = norm.handle_chunk(("updates", {"agent": {"messages": [ai2]}}))
    # same fingerprint => no plan snapshot re-emitted
    assert out == []


def test_updates_write_todos_non_list_args_ignored(agents_service):
    norm = _norm(agents_service)
    ai = AIMessage(content="", tool_calls=[{"id": "wt-1", "name": "write_todos", "args": {"todos": "not-a-list"}}])
    out = norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    assert out == []
    assert "wt-1" in norm._silent_tools


def test_updates_authoritative_todos_snapshot(agents_service):
    norm = _norm(agents_service)
    todos = [{"content": "do it", "status": "in_progress"}]
    out = norm.handle_chunk(("updates", {"some_node": {"todos": todos}}))
    assert _names(out) == ["PLAN_SNAPSHOT"]
    name, value = _custom_value(out[0])
    assert [{"content": i["content"], "status": i["status"]} for i in value["items"]] == todos


def test_updates_metadata_forwarded_into_plan_snapshot(agents_service):
    norm = _norm(agents_service)
    todos = [{"content": "metafwd", "status": "pending"}]
    # non-HITL updates chunk WITH a metadata dict => meta.update(metadata) runs
    out = norm.handle_chunk(("updates", {"some_node": {"todos": todos}}, {"run_id": "r-42"}))
    assert _names(out) == ["PLAN_SNAPSHOT"]
    name, value = _custom_value(out[0])
    assert value["metadata"] == {"run_id": "r-42"}


def test_updates_authoritative_todos_dedup(agents_service):
    norm = _norm(agents_service)
    todos = [{"content": "do it", "status": "in_progress"}]
    norm.handle_chunk(("updates", {"some_node": {"todos": todos}}))
    out = norm.handle_chunk(("updates", {"some_node": {"todos": todos}}))
    assert out == []


class _FakeAI:
    """Minimal AI-like message; bypasses langchain's strict tool_call validation."""

    type = "ai"

    def __init__(self, content="", tool_calls=None):
        self.content = content
        self.tool_calls = tool_calls or []
        self.additional_kwargs = {}


# ----------------------------------------------------------------------------
# updates mode — final AI content synthesis
# ----------------------------------------------------------------------------
def test_updates_final_ai_content_updates_only(agents_service):
    norm = _norm(agents_service)
    ai = AIMessage(content="final answer", id="m-1")
    out = norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    # no prior messages chunk => synthesize start/content/end
    assert _types(out) == ["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END"]


def test_updates_final_ai_content_after_messages_chunk_only_closes(agents_service):
    norm = _norm(agents_service)
    # first a messages chunk
    norm.handle_chunk(("messages", AIMessageChunk(content="streamed")))
    ai = AIMessage(content="streamed final")
    out = norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    # response already started + saw_messages_chunk => only END
    assert _types(out) == ["TEXT_MESSAGE_END"]


def test_updates_ai_no_content_no_text_events(agents_service):
    norm = _norm(agents_service)
    ai = AIMessage(content="")
    out = norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    assert out == []


def test_updates_tool_message_result_path(agents_service):
    norm = _norm(agents_service)
    ai = AIMessage(content="", tool_calls=[{"id": "tc-5", "name": "lookup", "args": {}}])
    norm.handle_chunk(("updates", {"agent": {"messages": [ai]}}))
    tm = ToolMessage(content="done", tool_call_id="tc-5")
    out = norm.handle_chunk(("updates", {"tools": {"messages": [tm]}}))
    assert _types(out) == ["TOOL_CALL_RESULT"]


def test_updates_non_ai_non_tool_message_skipped(agents_service):
    norm = _norm(agents_service)
    out = norm.handle_chunk(("updates", {"agent": {"messages": [HumanMessage(content="hi")]}}))
    assert out == []


# ----------------------------------------------------------------------------
# updates mode — HITL interrupt priority
# ----------------------------------------------------------------------------
class _FakeInterrupt:
    def __init__(self, id, value):
        self.id = id
        self.value = value


def test_hitl_interrupt_with_object(agents_service):
    norm = _norm(agents_service)
    interrupt = _FakeInterrupt("int-1", {"question": "approve?"})
    out = norm.handle_chunk(("updates", {"__interrupt__": [interrupt]}))
    assert _names(out) == ["HITL_INTERRUPT"]
    name, value = _custom_value(out[0])
    assert value["interrupt"]["id"] == "int-1"
    assert value["interrupt"]["value"] == {"question": "approve?"}


def test_hitl_interrupt_with_metadata(agents_service):
    norm = _norm(agents_service)
    interrupt = _FakeInterrupt("int-2", "val")
    out = norm.handle_chunk(("updates", {"__interrupt__": [interrupt]}, {"run_id": "r-1"}))
    name, value = _custom_value(out[0])
    assert value["metadata"] == {"run_id": "r-1"}


def test_hitl_interrupt_empty_list_payload(agents_service):
    norm = _norm(agents_service)
    # __interrupt__ present but empty list => raw is falsy => interrupt_obj is the [] itself
    out = norm.handle_chunk(("updates", {"__interrupt__": []}))
    assert _names(out) == ["HITL_INTERRUPT"]
    name, value = _custom_value(out[0])
    # [] has no .id and no .value => id None, value falls back to the object ([])
    assert value["interrupt"] == {"id": None, "value": []}


def test_hitl_interrupt_explicit_none(agents_service):
    norm = _norm(agents_service)
    # __interrupt__ explicitly None => interrupt_obj is None => payload stays None
    out = norm.handle_chunk(("updates", {"__interrupt__": None}))
    assert _names(out) == ["HITL_INTERRUPT"]
    name, value = _custom_value(out[0])
    assert value["interrupt"] is None


def test_hitl_interrupt_bare_object_not_list(agents_service):
    norm = _norm(agents_service)
    interrupt = _FakeInterrupt("int-3", "v")
    out = norm.handle_chunk(("updates", {"__interrupt__": interrupt}))
    name, value = _custom_value(out[0])
    assert value["interrupt"]["id"] == "int-3"


# ----------------------------------------------------------------------------
# pure helpers — _extract_text_delta
# ----------------------------------------------------------------------------
@pytest.mark.parametrize(
    "message, expected",
    [
        (AIMessageChunk(content="abc"), "abc"),
        (AIMessageChunk(content=[{"type": "text", "text": "a"}, {"text": "b"}, {"foo": "bar"}]), "ab"),
        (SimpleNamespace(content=12345), ""),
        (SimpleNamespace(), ""),
    ],
    ids=["str", "blocks", "other-type", "no-content"],
)
def test_message_text(agents_service, message, expected):
    assert agents_service.normalizer.message_text(message) == expected


# ----------------------------------------------------------------------------
# pure helpers — _iter_tool_calls
# ----------------------------------------------------------------------------
def test_iter_tool_calls_dict_shape(agents_service):
    ai = AIMessage(content="", tool_calls=[{"id": "a", "name": "n", "args": {"x": 1}}])
    calls = agents_service.normalizer.tool_calls(ai)
    assert calls == [{"id": "a", "name": "n", "args": {"x": 1}}]


def test_iter_tool_calls_none(agents_service):

    class _Msg:
        tool_calls = None
        additional_kwargs = {}

    assert agents_service.normalizer.tool_calls(_Msg()) == []


def test_iter_tool_calls_filters_missing_id_or_name(agents_service):
    ai = _FakeAI(
        tool_calls=[
            {"id": None, "name": "n", "args": {}},
            {"id": "a", "name": None, "args": {}},
            {"id": "b", "name": "ok", "args": {}},
        ],
    )
    calls = agents_service.normalizer.tool_calls(ai)
    assert calls == [{"id": "b", "name": "ok", "args": {}}]


# ----------------------------------------------------------------------------
# pure helpers — _messages_of
# ----------------------------------------------------------------------------
_HUMAN = HumanMessage(content="x")


@pytest.mark.parametrize(
    "value, expected",
    [
        (None, []),
        (SimpleNamespace(value=["m1", "m2"]), ["m1", "m2"]),  # an Overwrite wrapper
        (["a", "b"], ["a", "b"]),
        (_HUMAN, [_HUMAN]),
    ],
    ids=["none", "overwrite", "list", "single-message"],
)
def test_messages_of(agents_service, value, expected):
    assert agents_service.normalizer._messages_of(value) == expected


# ----------------------------------------------------------------------------
# run memory across resume (thread-keyed)
# ----------------------------------------------------------------------------
def _launch(norm, call_id="call-1"):
    """A ``start_async_task`` result naming its task: TASK_LAUNCHED, once per run."""
    result = ToolMessage(content="Launched async subagent. task_id: t-1", tool_call_id=call_id, name="start_async_task")
    return [f for f in norm.handle_chunk(("messages", result)) if _decode(f).get("name") == "TASK_LAUNCHED"]


def test_a_launch_is_announced_once_across_a_resume(agents_service):
    mod = agents_service.normalizer
    assert len(_launch(mod.AGUIStreamNormalizer(thread_id="thread-r"))) == 1
    # A fresh /resume normalizer for the same run replays the result: not again.
    assert _launch(mod.AGUIStreamNormalizer(thread_id="thread-r")) == []


def test_release_run_memory_clears_store(agents_service):
    mod = agents_service.normalizer
    _launch(mod.AGUIStreamNormalizer(thread_id="thread-release-1"))
    mod.release_run_memory("thread-release-1")
    assert len(_launch(mod.AGUIStreamNormalizer(thread_id="thread-release-1"))) == 1


def test_run_memory_is_isolated_per_thread(agents_service):
    mod = agents_service.normalizer
    _launch(mod.AGUIStreamNormalizer(thread_id="thread-A"))
    assert len(_launch(mod.AGUIStreamNormalizer(thread_id="thread-B"))) == 1
    mod.release_run_memory("thread-A")
    mod.release_run_memory("thread-B")


def test_empty_thread_id_does_not_persist(agents_service):
    # Threadless runs never resume, so nothing is persisted under "" (avoids
    # cross-run leakage).
    mod = agents_service.normalizer
    _launch(mod.AGUIStreamNormalizer(thread_id=""))
    assert len(_launch(mod.AGUIStreamNormalizer(thread_id=""))) == 1
    assert "" not in mod._RUNS


# ----------------------------------------------------------------------------
# pure helpers — _msg_kind
# ----------------------------------------------------------------------------
@pytest.mark.parametrize(
    "message, expected",
    [
        (ToolMessage(content="x", tool_call_id="t"), "tool"),
        (AIMessage(content="x"), "ai"),
        (AIMessageChunk(content="x"), "ai"),
        (HumanMessage(content="x"), "other"),
        (SimpleNamespace(role="assistant", tool_call_id=None, type=None), "ai"),
        (SimpleNamespace(role="tool", tool_call_id=None, type="tool"), "tool"),
    ],
    ids=["tool-message", "ai-message", "ai-chunk", "human", "role-assistant", "role-tool"],
)
def test_message_kind(agents_service, message, expected):
    assert agents_service.normalizer.message_kind(message) == expected


# ----------------------------------------------------------------------------
# state helpers
# ----------------------------------------------------------------------------
# ----------------------------------------------------------------------------
# thinking_end transition
# ----------------------------------------------------------------------------
# ----------------------------------------------------------------------------
# ask_user — its interrupt is its only UI
# ----------------------------------------------------------------------------
def _ask_user_call(call_id="ask-1"):
    return AIMessage(
        content="",
        tool_calls=[{"id": call_id, "name": "ask_user", "args": {"questions": [{"question": "Which period?"}]}}],
    )


def test_ask_user_call_emits_no_tool_lifecycle(agents_service):
    norm = _norm(agents_service)
    out = norm.handle_chunk(("updates", {"model": {"messages": [_ask_user_call()]}}))
    assert out == []
    assert "ask-1" in norm._silent_tools
    # Its result (after the resume) is swallowed too, and the id is released.
    result = norm.handle_chunk(("messages", ToolMessage(content="The user answered", tool_call_id="ask-1")))
    assert result == []
    assert "ask-1" not in norm._silent_tools


def test_ask_user_interrupt_still_reaches_the_client_unchanged(agents_service):
    norm = _norm(agents_service)
    norm.handle_chunk(("updates", {"model": {"messages": [_ask_user_call()]}}))
    panel = {
        "type": "ask_user",
        "questions": [{"id": "q1", "question": "Which period?", "options": ["Q3", "Q4"], "multiple": False}],
    }
    out = norm.handle_chunk(("updates", {"__interrupt__": [_FakeInterrupt("int-ask", panel)]}))
    assert _names(out) == ["HITL_INTERRUPT"]
    _, value = _custom_value(out[0])
    assert value["interrupt"] == {"id": "int-ask", "value": panel}


def test_ask_user_result_on_a_fresh_resume_normalizer_is_dropped(agents_service):
    # /resume builds a new normalizer that never saw the call: the result must
    # not surface as an orphan TOOL_CALL_RESULT.
    norm = _norm(agents_service, thread_id="t-resume")
    out = norm.handle_chunk(("messages", ToolMessage(content="The user answered", tool_call_id="ask-1")))
    assert out == []


def test_a_resume_does_not_repeat_the_text_and_usage_of_the_approved_message(agents_service):
    # After an approval, HumanInTheLoopMiddleware.after_model re-emits the AI
    # message the model node streamed before the pause (text and usage
    # included). The fresh /resume normalizer must show only its tool call.
    reply = AIMessage(
        id="ai-1",
        content="I'll start a slow task now.",
        tool_calls=[{"name": "danger", "args": {"target": "x"}, "id": "c1"}],
        usage_metadata={"input_tokens": 5, "output_tokens": 1, "total_tokens": 6},
    )
    norm = _norm(agents_service, thread_id="t-resume")
    frames = norm.handle_chunk(("updates", {"HumanInTheLoopMiddleware.after_model": {"messages": [reply]}}))
    assert _names(frames) == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]


# ----------------------------------------------------------------------------
# streamed tool-call arguments (messages mode: tool_call_chunks)
# ----------------------------------------------------------------------------
class _Clock:
    """A settable ``time.monotonic`` for the coalescing window."""

    def __init__(self):
        self.now = 100.0

    def monotonic(self):
        return self.now


@pytest.fixture
def clock(agents_service, monkeypatch):
    fake = _Clock()
    monkeypatch.setattr(agents_service.normalizer, "time", fake)
    return fake


def _chunk(*parts, node="model"):
    """A "messages" chunk carrying ``tool_call_chunks`` (index, id, name, args)."""
    chunks = [
        {"type": "tool_call_chunk", "index": index, "id": call_id, "name": name, "args": args}
        for index, call_id, name, args in parts
    ]
    return ("messages", (AIMessageChunk(content="", tool_call_chunks=chunks), {"langgraph_node": node}))


def _settle(*calls):
    return ("updates", {"model": {"messages": [AIMessage(content="", tool_calls=list(calls))]}})


def _args_text(frames, call_id):
    return "".join(p["delta"] for p in _payloads(frames) if p["type"] == "TOOL_CALL_ARGS" and p["toolCallId"] == call_id)


def test_streamed_args_open_the_card_early_and_end_at_the_settle(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "w1", "write_file", "")))
    assert _types(frames) == ["TOOL_CALL_START"]
    assert _decode(frames[0])["toolCallName"] == "write_file"

    clock.now += 0.1
    first = norm.handle_chunk(_chunk((0, None, None, '{"file_path": "/a.md", ')))
    second = norm.handle_chunk(_chunk((0, None, None, '"content": "Hel')))  # inside the window: held
    clock.now += 0.1
    third = norm.handle_chunk(_chunk((0, None, None, 'lo"}')))
    assert _types(first) == ["TOOL_CALL_ARGS"]
    assert second == []
    assert _types(third) == ["TOOL_CALL_ARGS"]
    assert _decode(third[0])["delta"] == '"content": "Hello"}'

    settled = norm.handle_chunk(_settle({"id": "w1", "name": "write_file", "args": {"file_path": "/a.md", "content": "Hello"}}))
    # The settled call is not sent again: only its END.
    assert _types(settled) == ["TOOL_CALL_END"]
    assert json.loads(_args_text(first + third, "w1")) == {"file_path": "/a.md", "content": "Hello"}

    result = norm.handle_chunk(("messages", ToolMessage(content="Updated file /a.md", tool_call_id="w1")))
    assert _types(result) == ["TOOL_CALL_RESULT"]


def test_streamed_args_flush_on_size(agents_service, clock):
    norm = _norm(agents_service)
    norm.handle_chunk(_chunk((0, "w1", "write_file", "")))
    big = "x" * 2100
    frames = norm.handle_chunk(_chunk((0, None, None, '{"content": "' + big)))
    assert _types(frames) == ["TOOL_CALL_ARGS"]


def test_parallel_streamed_calls_keep_their_own_args(agents_service, clock):
    norm = _norm(agents_service)
    frames = []
    frames += norm.handle_chunk(_chunk((0, "a", "search", ""), (1, "b", "fetch", "")))
    clock.now += 0.1
    frames += norm.handle_chunk(_chunk((0, None, None, '{"q": "ca')))
    frames += norm.handle_chunk(_chunk((1, None, None, '{"url": "https://x"}')))
    clock.now += 0.1
    frames += norm.handle_chunk(_chunk((0, None, None, 'ts"}')))
    frames += norm.handle_chunk(_settle(
        {"id": "a", "name": "search", "args": {"q": "cats"}}, {"id": "b", "name": "fetch", "args": {"url": "https://x"}},
    ))
    starts = [p["toolCallId"] for p in _payloads(frames) if p["type"] == "TOOL_CALL_START"]
    ends = [p["toolCallId"] for p in _payloads(frames) if p["type"] == "TOOL_CALL_END"]
    assert starts == ["a", "b"]
    assert sorted(ends) == ["a", "b"]
    assert json.loads(_args_text(frames, "a")) == {"q": "cats"}
    assert json.loads(_args_text(frames, "b")) == {"url": "https://x"}


def test_a_one_chunk_provider_still_gets_one_card(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "c1", "search", '{"q": "x"}')))
    frames += norm.handle_chunk(_settle({"id": "c1", "name": "search", "args": {"q": "x"}}))
    assert _types(frames) == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]
    assert json.loads(_args_text(frames, "c1")) == {"q": "x"}


def test_a_call_without_streamed_args_gets_its_settled_args(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "c1", "list_async_tasks", "")))
    frames += norm.handle_chunk(_settle({"id": "c1", "name": "list_async_tasks", "args": {}}))
    assert _types(frames) == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]
    assert json.loads(_args_text(frames, "c1")) == {}


def test_streamed_args_that_differ_from_the_settled_ones_are_restarted(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "c1", "search", '{"q": "x"')))  # never closed
    frames += norm.handle_chunk(_settle({"id": "c1", "name": "search", "args": {"q": "x"}}))
    assert _types(frames) == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]
    assert json.loads(_decode(frames[3])["delta"]) == {"q": "x"}


def test_a_streamed_call_that_never_settles_is_closed_as_failed(agents_service, clock):
    norm = _norm(agents_service)
    norm.handle_chunk(_chunk((0, "c1", "search", '{"q": ')))
    frames = norm.handle_chunk(_settle())
    assert _types(frames) == ["TOOL_CALL_END", "TOOL_CALL_RESULT"]
    [result] = [p for p in _payloads(frames) if p["type"] == "TOOL_CALL_RESULT"]
    assert result["error"] is True
    # Its late result (if any) is not a second card.
    assert norm.handle_chunk(("messages", ToolMessage(content="x", tool_call_id="c1"))) == []


def test_special_tools_are_not_streamed_as_cards(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "p1", "write_todos", '{"todos": []}')))
    assert frames == []
    frames = norm.handle_chunk(_settle({"id": "p1", "name": "write_todos", "args": {"todos": [{"content": "a", "status": "pending"}]}}))
    assert "TOOL_CALL_START" not in _types(frames)


def test_a_model_inside_a_tool_opens_no_card(agents_service, clock):
    norm = _norm(agents_service)
    assert norm.handle_chunk(_chunk((0, "x1", "search", '{"q": "x"}'), node="tools")) == []


def test_a_streamed_call_ends_the_reply_text_before_it(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(("messages", (AIMessageChunk(content="Writing it now."), {"langgraph_node": "model"})))
    frames += norm.handle_chunk(_chunk((0, "w1", "write_file", "")))
    frames += norm.handle_chunk(("updates", {"model": {"messages": [AIMessage(
        content="Writing it now.", tool_calls=[{"id": "w1", "name": "write_file", "args": {}}],
    )]}}))
    assert _types(frames) == [
        "TEXT_MESSAGE_START", "TEXT_MESSAGE_CHUNK", "TEXT_MESSAGE_END",
        "TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END",
    ]


def test_a_written_call_does_not_wait_for_the_ones_after_it(agents_service, clock):
    """Three calls in turn, inside one coalescing window: each goes out whole, END included, when the next begins."""
    norm = _norm(agents_service)
    calls = [(0, "a", "one"), (1, "b", "two"), (2, "c", "three")]
    frames = {}
    for index, call_id, text in calls:
        begin = norm.handle_chunk(_chunk((index, call_id, "write_file", "")))
        norm.handle_chunk(_chunk((index, None, None, '{"content": ')))
        norm.handle_chunk(_chunk((index, None, None, f'"{text}"' + "}")))
        frames[call_id] = begin
    assert _types(frames["a"]) == ["TOOL_CALL_START"]
    for before, call_id in (("a", "b"), ("b", "c")):
        assert _types(frames[call_id]) == ["TOOL_CALL_ARGS", "TOOL_CALL_END", "TOOL_CALL_START"]
        assert [p["toolCallId"] for p in _payloads(frames[call_id])] == [before, before, call_id]
    settled = norm.handle_chunk(_settle(*({"id": i, "name": "write_file", "args": {"content": t}} for _n, i, t in calls)))
    assert [(p["type"], p["toolCallId"]) for p in _payloads(settled)] == [("TOOL_CALL_ARGS", "c"), ("TOOL_CALL_END", "c")]


def test_interleaved_calls_stay_open_until_they_are_whole(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "a", "search", '{"q": "ca')))
    frames += norm.handle_chunk(_chunk((1, "b", "search", '{"q": "do')))
    frames += norm.handle_chunk(_chunk((0, None, None, 'ts"}')))
    frames += norm.handle_chunk(_chunk((2, "c", "search", '{"q": "x"}')))  # a is whole now, b is not
    assert [p["toolCallId"] for p in _payloads(frames) if p["type"] == "TOOL_CALL_END"] == ["a"]
    frames += norm.handle_chunk(_chunk((1, None, None, 'gs"}')))
    frames += norm.handle_chunk(_settle(
        *({"id": i, "name": "search", "args": {"q": q}} for i, q in (("a", "cats"), ("b", "dogs"), ("c", "x")))))
    assert sorted(p["toolCallId"] for p in _payloads(frames) if p["type"] == "TOOL_CALL_END") == ["a", "b", "c"]
    assert [json.loads(_args_text(frames, i))["q"] for i in "abc"] == ["cats", "dogs", "x"]


def test_settled_args_win_over_a_call_that_ended_early(agents_service, clock):
    norm = _norm(agents_service)
    norm.handle_chunk(_chunk((0, "a", "search", '{"q": "x"}')))
    norm.handle_chunk(_chunk((1, "b", "search", "")))
    frames = norm.handle_chunk(_settle({"id": "a", "name": "search", "args": {"q": "y"}}))
    mine = [p for p in _payloads(frames) if p["toolCallId"] == "a"]
    assert [p["type"] for p in mine] == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]
    assert json.loads(mine[1]["delta"]) == {"q": "y"}


@pytest.mark.parametrize("step", [1, 7, 1000])
def test_a_call_inside_use_tool_streams_its_own_arguments(agents_service, clock, step):
    args = {"body": 'a "quoted" } brace \\', "list": [{"x": 1}], "n": None}
    text = json.dumps({"name": "gmail__send", "arguments": args})
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "u", "use_tool", "")))
    for at in range(0, len(text), step):
        clock.now += 0.1
        frames += norm.handle_chunk(_chunk((0, None, None, text[at:at + step])))
    assert step == 1000 or len(_args_text(frames, "u")) > 20  # before the settle
    frames += norm.handle_chunk(_settle({"id": "u", "name": "gmail__send", "args": args}))
    assert [t for t in _types(frames) if t != "TOOL_CALL_ARGS"] == ["TOOL_CALL_START", "TOOL_CALL_END"]
    assert json.loads(_args_text(frames, "u")) == args
    assert _decode(frames[0])["toolCallName"] == "gmail__send"


def test_use_tool_arguments_written_as_a_string_go_out_whole(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "u", "use_tool", '{"name": "gmail__send", "arguments": "{\\"to\\": 1}"}')))
    frames += norm.handle_chunk(_settle({"id": "u", "name": "gmail__send", "args": {"to": 1}}))
    assert _types(frames) == ["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]
    assert json.loads(_args_text(frames, "u")) == {"to": 1}


# ----------------------------------------------------------------------------
# calls shown while they are written, without a card (TOOL_DRAFT)
# ----------------------------------------------------------------------------
def _drafts(frames, call_id=None):
    return [p["value"] for p in _payloads(frames)
            if p.get("name") == "TOOL_DRAFT" and call_id in (None, p["value"]["toolCallId"])]


def _started(call_id, error=False):
    text = "no such agent" if error else f"Launched async subagent. task_id: task-{call_id}"
    return ("messages", ToolMessage(content=text, tool_call_id=call_id, name="start_async_task",
                                    status="error" if error else "success"))


def test_a_sub_agents_start_is_shown_while_it_is_written(agents_service, clock):
    norm = _norm(agents_service)
    frames = norm.handle_chunk(_chunk((0, "s1", "start_async_task", "")))
    assert _drafts(frames) == [{"toolCallId": "s1", "tool": "start_async_task", "text": ""}]
    assert norm.handle_chunk(_chunk((0, None, None, '{"description": '))) == []  # inside the window
    clock.now += 0.2
    frames = norm.handle_chunk(_chunk((0, None, None, '"Find')))
    assert _drafts(frames)[0]["text"] == '{"description": "Find'  # whole, not a delta
    frames = norm.handle_chunk(_chunk((1, "s2", "start_async_task", "{")))  # the next one begins
    assert [(d["toolCallId"], d["text"]) for d in _drafts(frames)] == [("s2", "{")]
    settled = norm.handle_chunk(_settle(*({"id": i, "name": "start_async_task", "args": {"description": "Find"}} for i in ("s1", "s2"))))
    assert not any(d.get("done") for d in _drafts(settled))
    for call_id in ("s2", "s1"):
        frames = norm.handle_chunk(_started(call_id))
        assert _names(frames) == ["TOOL_DRAFT", "TASK_LAUNCHED"]
        assert _drafts(frames)[0]["toolCallId"] == call_id and _drafts(frames)[0]["done"] is True
    assert norm.finish() == []


def test_a_draft_is_bounded_and_then_silent(agents_service, clock):
    norm = _norm(agents_service)
    frames = []
    for _ in range(60):
        clock.now += 1
        frames += norm.handle_chunk(_chunk((0, "s1" if not frames else None, "start_async_task" if not frames else None, "x" * 100)))
    assert len(_drafts(frames)) == 40 and len(_drafts(frames)[-1]["text"]) == 4000


def test_a_chart_is_drafted_until_it_is_drawn(agents_service, clock):
    norm = _norm(agents_service)
    args = {"type": "bar", "title": "T", "x_key": "m", "series": [{"key": "v"}], "data": [{"m": "a", "v": 1}]}
    frames = norm.handle_chunk(_chunk((0, "c1", "use_tool", json.dumps({"name": "render_chart", "arguments": args}))))
    assert json.loads(_drafts(frames)[0]["text"]) == args
    frames = norm.handle_chunk(_settle({"id": "c1", "name": "render_chart", "args": args}))
    assert _names(frames) == ["TOOL_DRAFT", "RENDER_CHART"] and _drafts(frames)[0]["done"] is True


def test_a_draft_ends_when_its_call_will_not_come(agents_service, clock):
    def begin():
        norm = _norm(agents_service)
        norm.handle_chunk(_chunk((0, "s1", "start_async_task", '{"description": "x"}')))
        return norm

    call = {"id": "s1", "name": "start_async_task", "args": {"description": "x"}}
    assert [d.get("done") for d in _drafts(begin().handle_chunk(_settle()))] == [True]  # never settled
    norm = begin()
    norm.handle_chunk(_settle(call))
    frames = norm.handle_chunk(_started("s1", error=True))  # refused
    assert _names(frames) == ["TOOL_DRAFT", "TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END", "TOOL_CALL_RESULT"]
    norm = begin()
    norm.handle_chunk(_settle(call))
    frames = norm.handle_chunk(("updates", {"__interrupt__": [_FakeInterrupt("i1", {})]}))  # an approval is asked
    assert _names(frames) == ["TOOL_DRAFT", "HITL_INTERRUPT"] and norm.finish() == []
    assert [d["done"] for d in _drafts(begin().finish())] == [True]  # the run ended


def test_a_cut_chart_or_plan_is_not_shown(agents_service, clock):
    norm = _norm(agents_service)
    chart = {"type": "bar", "title": "T", "x_key": "m", "series": [{"key": "v"}], "data": [{"m": "a", "v": 1}]}
    norm.handle_chunk(_chunk((0, "c1", "render_chart", json.dumps(chart)[:-3])))
    reply = AIMessage(content="", tool_calls=[
        {"id": "p1", "name": "write_todos", "args": {"todos": [{"content": "a", "status": "pending"}]}},
        {"id": "c1", "name": "render_chart", "args": chart},
    ], response_metadata={"mx_cut_calls": ["p1", "c1"]})
    frames = norm.handle_chunk(("updates", {"model": {"messages": [reply]}}))
    assert _names(frames) == ["TOOL_DRAFT"] and _drafts(frames)[0]["done"] is True
    assert norm.handle_chunk(("messages", ToolMessage(content="Not run", tool_call_id="c1", status="error"))) == []


# ----------------------------------------------------------------------------
# custom mode: a running execute call's output (TOOL_OUTPUT_DELTA)
# ----------------------------------------------------------------------------
def _output(call_id, text, stream="stdout"):
    return ("custom", {"mx_tool_output": {"tool_call_id": call_id, "stream": stream, "text": text}})


def test_live_tool_output_lands_on_its_open_card(agents_service):
    norm = _norm(agents_service)
    norm.handle_chunk(_settle({"id": "x1", "name": "execute", "args": {"command": "ls"}}))
    frames = norm.handle_chunk(_output("x1", "a.csv\n"))
    assert _names(frames) == ["TOOL_OUTPUT_DELTA"]
    assert _decode(frames[0])["value"] == {"toolCallId": "x1", "stream": "stdout", "text": "a.csv\n"}
    assert _decode(norm.handle_chunk(_output("x1", "boom", "stderr"))[0])["value"]["stream"] == "stderr"


def test_live_tool_output_without_an_open_card_is_dropped(agents_service):
    norm = _norm(agents_service)
    assert norm.handle_chunk(_output("nope", "x")) == []
    norm.handle_chunk(_settle({"id": "x1", "name": "execute", "args": {}}))
    norm.handle_chunk(("messages", ToolMessage(content="done", tool_call_id="x1")))
    assert norm.handle_chunk(_output("x1", "late")) == []  # settled: the result replaced it


def test_other_custom_writes_are_ignored(agents_service):
    norm = _norm(agents_service)
    assert norm.handle_chunk(("custom", {"something": "else"})) == []
    assert norm.handle_chunk(("custom", b"data: {}\n\n")) == []
