"""The AG-UI emitter: every method returns its event as a dict; ``encode`` makes
the SSE frame and ``send`` writes events to a LangGraph stream writer."""
import base64
import json

import pytest


# ----------------------------------------------------------------------
# Helpers
# ----------------------------------------------------------------------
_ENCODE = {}


def _decode(frame: dict | bytes) -> dict:
    """The JSON payload of an event's SSE frame: an event dict goes over the wire
    (``encode``) first, so every test checks what the client receives."""
    if isinstance(frame, dict):
        frame = _ENCODE["encode"](frame)
    assert isinstance(frame, bytes), f"expected bytes, got {type(frame)}"
    text = frame.decode("utf-8")
    data_line = None
    for line in text.splitlines():
        if line.startswith("data:"):
            data_line = line[len("data:"):].lstrip()
            break
    assert data_line is not None, f"no data line in frame: {text!r}"
    return json.loads(data_line)


class _Writer:
    """Captures frames passed to a StreamWriter-style callable."""

    def __init__(self):
        self.frames = []

    def __call__(self, frame):
        self.frames.append(frame)


def _emitter(agents_service):
    _ENCODE["encode"] = agents_service.emitter.encode
    return agents_service.emitter.AGUIEmitter()


def _send(agents_service, writer, events):
    return agents_service.emitter.send(writer, events)


# ----------------------------------------------------------------------
# Run lifecycle
# ----------------------------------------------------------------------
def test_run_start_returns_an_event(agents_service):
    frame = _emitter(agents_service).run_start(thread_id="t1", run_id="r1")
    assert isinstance(frame, dict)
    assert frame["type"] == "RUN_STARTED"
    payload = _decode(frame)
    assert payload["type"] == "RUN_STARTED"
    assert payload["threadId"] == "t1"
    assert payload["runId"] == "r1"
    assert "timestamp" in payload


def test_run_start_with_writer_returns_none(agents_service):
    writer = _Writer()
    result = _send(agents_service, writer, _emitter(agents_service).run_start(thread_id="t1", run_id="r1"))
    assert result is None
    assert len(writer.frames) == 1
    payload = _decode(writer.frames[0])
    assert payload["type"] == "RUN_STARTED"
    assert payload["threadId"] == "t1"


@pytest.mark.parametrize(
    "method, kwargs, expected",
    [
        ("run_end", {"thread_id": "t2", "run_id": "r2"}, {"type": "RUN_FINISHED", "threadId": "t2", "runId": "r2"}),
        ("thinking_start", {}, {"type": "THINKING_START"}),
        ("thinking_end", {}, {"type": "THINKING_END"}),
        ("response_start", {"message_id": "m1"}, {"type": "TEXT_MESSAGE_START", "messageId": "m1"}),
        ("response_chunk", {"message_id": "m1", "delta": "hel"},
         {"type": "TEXT_MESSAGE_CHUNK", "messageId": "m1", "delta": "hel"}),
        ("response_content", {"message_id": "m2", "delta": "full"},
         {"type": "TEXT_MESSAGE_CONTENT", "messageId": "m2", "delta": "full"}),
        ("response_end", {"message_id": "m3"}, {"type": "TEXT_MESSAGE_END", "messageId": "m3"}),
        ("tool_call_start", {"tool_call_id": "tc1", "name": "search"},
         {"type": "TOOL_CALL_START", "toolCallId": "tc1", "toolCallName": "search"}),
        ("tool_call_end", {"tool_call_id": "tc1"}, {"type": "TOOL_CALL_END", "toolCallId": "tc1"}),
    ],
)
def test_each_single_event_method_returns_its_wire_payload(agents_service, method, kwargs, expected):
    payload = _decode(getattr(_emitter(agents_service), method)(**kwargs))
    assert payload.items() >= expected.items()


# ----------------------------------------------------------------------
# Thinking
# ----------------------------------------------------------------------
def test_thought_is_one_complete_thinking_text_message(agents_service):
    events = [_decode(e) for e in _emitter(agents_service).thought(content="pondering")]
    assert [e["type"] for e in events] == [
        "THINKING_TEXT_MESSAGE_START", "THINKING_TEXT_MESSAGE_CONTENT", "THINKING_TEXT_MESSAGE_END",
    ]
    assert events[1]["delta"] == "pondering"


def test_thought_with_writer(agents_service):
    writer = _Writer()
    assert _send(agents_service, writer, _emitter(agents_service).thought(content="x")) is None
    assert len(writer.frames) == 3
    assert _decode(writer.frames[1])["delta"] == "x"


# ----------------------------------------------------------------------
# Tool calls
# ----------------------------------------------------------------------
def test_tool_call_args_with_dict(agents_service):
    payload = _decode(
        _emitter(agents_service).tool_call_args(tool_call_id="tc1", args={"q": "cats"})
    )
    assert payload["type"] == "TOOL_CALL_ARGS"
    assert payload["toolCallId"] == "tc1"
    # The delta is the arguments' own JSON (no name wrapper): every delta of a
    # call concatenates into that document.
    assert json.loads(payload["delta"]) == {"q": "cats"}


def test_tool_call_args_with_none_uses_empty_dict(agents_service):
    payload = _decode(_emitter(agents_service).tool_call_args(tool_call_id="tc1", args=None))
    assert json.loads(payload["delta"]) == {}


def test_tool_call_args_delta_is_sent_as_written(agents_service):
    payload = _decode(_emitter(agents_service).tool_call_args_delta(tool_call_id="tc1", delta='{"q": "ca'))
    assert payload["type"] == "TOOL_CALL_ARGS"
    assert payload["delta"] == '{"q": "ca'


def test_tool_call_result_str_output(agents_service):
    payload = _decode(
        _emitter(agents_service).tool_call_result(tool_call_id="tc1", output="done")
    )
    assert payload["type"] == "TOOL_CALL_RESULT"
    assert payload["toolCallId"] == "tc1"
    assert payload["content"] == "done"
    # message_id falls back to tool_call_id when no thread_id is given
    assert payload["messageId"] == "tc1"


def test_tool_call_result_dict_output_is_json_serialized(agents_service):
    payload = _decode(
        _emitter(agents_service).tool_call_result(tool_call_id="tc1", output={"answer": 42})
    )
    assert json.loads(payload["content"]) == {"answer": 42}


def test_tool_call_result_carries_an_mcp_tool_s_images_beside_its_text(agents_service):
    """The images an MCP tool returned (its artifact) ride as thumbnails in an
    extra ``images`` field; the text stays the content, and no original bytes go."""
    raw = base64.b64encode(b"not really a png").decode()
    payload = _decode(
        _emitter(agents_service).tool_call_result(
            tool_call_id="tc1", output="Here is the chart.",
            artifact=[{"type": "image", "data": raw, "mimeType": "image/png"}],
        )
    )
    assert payload["content"] == "Here is the chart."
    assert payload["images"] == [{"type": "image", "mime_type": "image/png", "omitted": True, "bytes": 16}]
    assert raw not in json.dumps(payload)


def test_tool_call_result_without_images_has_no_images_field(agents_service):
    payload = _decode(_emitter(agents_service).tool_call_result(tool_call_id="tc1", output="ok", artifact=None))
    assert "images" not in payload


def test_tool_call_result_with_thread_id_overrides_message_id(agents_service):
    payload = _decode(
        _emitter(agents_service).tool_call_result(tool_call_id="tc1", output="ok", thread_id="thread-X")
    )
    assert payload["messageId"] == "thread-X"
    assert payload["toolCallId"] == "tc1"


# ----------------------------------------------------------------------
# Plan snapshot (custom event)
# ----------------------------------------------------------------------
def test_plan_snapshot_with_plan_items(agents_service):
    ev = agents_service.agui_events
    items = [
        ev.PlanItem(content="a", status="pending"),
        ev.PlanItem(content="b", status="completed"),
    ]
    frame = _emitter(agents_service).plan_snapshot(items, metadata={"plan": "main"})
    payload = _decode(frame)
    assert payload["type"] == "CUSTOM"
    assert payload["name"] == "PLAN_SNAPSHOT"
    value = payload["value"]
    assert value["metadata"] == {"plan": "main"}
    assert isinstance(value["updated_at"], int)
    assert [i["content"] for i in value["items"]] == ["a", "b"]


def test_plan_snapshot_with_dict_items_and_no_metadata(agents_service):
    frame = _emitter(agents_service).plan_snapshot(
        [{"content": "c", "status": "in_progress"}]
    )
    payload = _decode(frame)
    assert payload["value"]["metadata"] is None
    assert payload["value"]["items"][0]["status"] == "in_progress"


# ----------------------------------------------------------------------
# HITL interrupt (custom event)
# ----------------------------------------------------------------------
def test_hitl_interrupt_returns_an_event(agents_service):
    frame = _emitter(agents_service).hitl_interrupt(
        thread_id="thread-1",
        interrupt={"q": "approve?"},
        metadata={"node": "review"},
    )
    payload = _decode(frame)
    assert payload["type"] == "CUSTOM"
    assert payload["name"] == "HITL_INTERRUPT"
    assert payload["value"]["thread_id"] == "thread-1"
    assert payload["value"]["interrupt"] == {"q": "approve?"}
    assert payload["value"]["metadata"] == {"node": "review"}


def test_hitl_interrupt_metadata_defaults_to_empty_dict(agents_service):
    frame = _emitter(agents_service).hitl_interrupt(thread_id="t", interrupt="x")
    payload = _decode(frame)
    assert payload["value"]["metadata"] == {}


# ----------------------------------------------------------------------
# namespace and wire encoding
# ----------------------------------------------------------------------
def test_namespace_injected_into_payload(agents_service):
    frame = _emitter(agents_service).run_start(thread_id="t1", run_id="r1", namespace="ns-1")
    payload = _decode(frame)
    assert payload["namespace"] == "ns-1"
    assert payload["type"] == "RUN_STARTED"


def test_namespace_injected_for_custom_event(agents_service):
    frame = _emitter(agents_service).task_settled_inline(task_id="t", name="n", status="success", namespace="ns-2")
    payload = _decode(frame)
    assert payload["namespace"] == "ns-2"


def test_namespace_default_none_not_injected_as_value(agents_service):
    # When no namespace is passed the field is still there, null.
    frame = _emitter(agents_service).run_start(thread_id="t", run_id="r")
    payload = _decode(frame)
    assert payload.get("namespace", "MISSING") is None


def test_namespace_survives_encoding(agents_service):
    event = _emitter(agents_service).thinking_start(namespace="ns")
    frame = agents_service.emitter.encode(event)
    assert isinstance(frame, bytes) and frame.startswith(b"data: ") and frame.endswith(b"\n\n")
    assert _decode(frame)["namespace"] == "ns"


def test_encode_keeps_non_ascii_text(agents_service):
    frame = agents_service.emitter.encode(_emitter(agents_service).response_content(message_id="m", delta="Καλημέρα"))
    assert "Καλημέρα".encode() in frame


def test_is_agui_events_tells_emitter_events_from_other_values(agents_service):
    is_events = agents_service.emitter.is_agui_events
    emitter = _emitter(agents_service)
    assert is_events(emitter.thinking_start())
    assert is_events(emitter.thought("x"))
    assert not is_events([])
    assert not is_events({"agent": {"messages": []}})  # an "updates" payload
    assert not is_events({"type": "NOT_AN_EVENT"})
    assert not is_events([emitter.thinking_start(), {"agent": {}}])
    assert not is_events(b"data: {}\n\n")
