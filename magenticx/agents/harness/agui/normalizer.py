"""LangGraph stream chunks -> AG-UI events.

A deep agent streams ``["messages", "updates", "custom"]``:

* ``messages`` - token chunks: the reply text, the reasoning summary, and the
  tool calls' arguments as the model writes them (``tool_call_chunks``): on
  the call's card, or as TOOL_DRAFT (live only) for a sub-agent's start and a
  chart, which have no card.
* ``updates``  - settled node outputs: tool calls and results, the plan,
  interrupts, token usage, pulled task notifications, and the user's messages
  read mid-run (steering).
* ``custom``   - what a tool wrote to the stream writer: a running ``execute``
  call's output (TOOL_OUTPUT_DELTA, live only), and an agent command's card
  events (``harness.agui.cards``: WORKFLOW_BUILD, WORKFLOW_DRAFT), whose
  tools get no tool card.

Nothing runs nested in the graph: every sub-agent is a background task (plan
41) streaming on its own thread through a normalizer of its own, so one
normalizer always speaks for one actor — the run's own agent.
"""

import json
import mimetypes
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from core.logging import get_logger
from harness.agui.cards import card_value, is_card_tool, read_card_event
from harness.agui.emitter import AGUIEmitter, Event, encode
from harness.agui.events import PAGE_STARTED_EVENT_TYPE, TOOL_DRAFT_MAX_CHARS
from harness.agui.previews import image_previews
from harness.async_tasks.mail import mail_data_of
from harness.async_tasks.notification import report_of
from harness.conversation_files.page_cards import PageCards
from harness.conversation_files.paths import (
    InvalidPath,
    image_link_filename,
    is_image_link,
    normalise,
    presented_copy,
)
from harness.middlewares.execute_stream import TOOL_OUTPUT_KEY
from harness.middlewares.tool_images import IMAGE_NOTE_KEY
from harness.middlewares.sources import SOURCES_KEY
from harness.middlewares.steering import INTERJECTION_DATA_KEY, INTERJECTION_SOURCE
from harness.middlewares.summarization import COMPACTION_KEY
from harness.middlewares.tool_metrics import TOOL_METRICS_KEY
from harness.middlewares.usage_metrics import METRICS_KEY as USAGE_METRICS_KEY
from harness.middlewares.whole_calls import cut_calls_of
from harness.tools.builtins import LOOK_BACK_TOOL_NAME
from harness.tools.charts import normalize_chart_payload
from harness.tools.on_demand.names import (
    DISCOVER_TOOLS_NAME,
    LOAD_TOOLS_NAME,
    USE_TOOL_NAME,
    StreamedEnvelope,
    real_call,
)

logger = get_logger(__name__)

_MODES = {"messages", "updates", "custom"}

START_ASYNC_TASK_TOOL_NAME = "start_async_task"
MESSAGE_AGENT_TOOL_NAME = "message_agent"
RENDER_CHART_TOOL_NAME = "render_chart"

# ``Launched async subagent. task_id: <id>`` (deepagents 0.7.34), and the result
# of a message that put a finished sub-agent back to work (``async_tasks.talk``).
_LAUNCHED_TASK_ID_RE = re.compile(r"task_id:\s*([A-Za-z0-9_-]+)")

# A task notification deepagents pulls into a running agent's state
# (``add_notification_metadata``): ``lc_source`` + ``lc_data``, or the
# deprecated ``deepagents_notification`` key.
_NOTIFICATION_SOURCE = "async_subagent"
_NOTIFICATION_DATA_KEY = "lc_data"
_NOTIFICATION_LEGACY_KEY = "deepagents_notification"
# Notification status -> settled status the UI shows (``waiting`` is not settled).
_SETTLED_INLINE_STATUS = {"success": "success", "error": "error", "timeout": "error", "cancelled": "cancelled"}

# A streamed call's argument fragments are sent on as one TOOL_CALL_ARGS once
# this much time passed since the last one or this much text is held,
# whichever comes first: one event per token would flood the run's Redis event
# log for a big write_file, while this still reads as live typing.
_ARGS_FLUSH_SECONDS = 0.08
_ARGS_FLUSH_CHARS = 2048

# Tools with an event of their own that take a while to write: their calls are
# shown as they are written (TOOL_DRAFT), each time whole, so less often.
_DRAFT_TOOLS = frozenset({START_ASYNC_TASK_TOOL_NAME, RENDER_CHART_TOOL_NAME})
_DRAFT_FLUSH_SECONDS = 0.15

# The graph node of the agent's own model call (langchain ``create_agent``).
# Only its chunks open tool cards: a model called inside a tool streams on
# ``messages`` too, and its tool calls are never the agent's.
_MODEL_NODE = "model"

# The path in a file tool's streamed arguments, before they parse, and how much
# text may pass without one before its card opens anyway.
_STREAMED_PATH_RE = re.compile(r'"file_path"\s*:\s*("(?:[^"\\]|\\.)*")')
_PATH_WITHIN_CHARS = 1000

# The result a streamed card gets when its call never settled as a tool call
# (the model's arguments could not be read): its card must not stay open.
_UNREADABLE_CALL = "The model's arguments for this call could not be read."


# --------------------------------------------------------------------------
# What one run remembers across its streams
# --------------------------------------------------------------------------
@dataclass
class _RunMemory:
    """Kept per run id across its streams (a /resume builds a fresh normalizer).

    Single worker, same lifecycle as the checkpointer cache.
    """

    launched: set[str] = field(default_factory=set)  # TASK_LAUNCHED sent (a resume replays results)
    # USER_INTERJECTION sent, by (text, queued_at): a later state update can
    # carry the same message again (with its id by then), and a resume replays.
    interjections: set[tuple[str, str | None]] = field(default_factory=set)
    # TASK_MESSAGE sent, by message_id.
    task_messages: set[str] = field(default_factory=set)


_RUNS: dict[str, _RunMemory] = {}


def release_run_memory(thread_id: str) -> None:
    """Forget a finished (or fresh) run."""
    _RUNS.pop(thread_id, None)


# --------------------------------------------------------------------------
# Reading LangChain messages
# --------------------------------------------------------------------------
def _parsed(text: str) -> Any:
    """Streamed arguments JSON as an object, or None when it does not parse."""
    try:
        return json.loads(text)
    except ValueError:
        return None


def message_kind(msg: Any) -> str:
    """``tool``, ``ai`` or ``other``, by duck typing (chunks and dicts too)."""
    mtype = getattr(msg, "type", None)
    role = getattr(msg, "role", None)
    cls = type(msg).__name__
    if getattr(msg, "tool_call_id", None) is not None or "tool" in (role, mtype) or cls == "ToolMessage":
        return "tool"
    if role == "assistant" or mtype in ("ai", "assistant") or "AIMessage" in cls:
        return "ai"
    return "other"


def _blocks(msg: Any) -> list[dict[str, Any]]:
    """The message's content as LangChain standard blocks (any provider), else its raw list.

    ``content_blocks`` translates by ``response_metadata["model_provider"]``,
    which every integration sets; a provider's translator can raise on a
    malformed block.
    """
    try:
        blocks = msg.content_blocks
    except Exception:
        blocks = getattr(msg, "content", None)
    return [b for b in blocks if isinstance(b, dict)] if isinstance(blocks, list) else []


def message_text(msg: Any) -> str:
    """The reply text of a message (never its reasoning or tool input)."""
    content = getattr(msg, "content", "")
    if isinstance(content, str):
        return content
    return "".join(
        b["text"] for b in _blocks(msg) if b.get("type") == "text" and isinstance(b.get("text"), str)
    )


def tool_calls(msg: Any) -> list[dict[str, Any]]:
    """The message's tool calls as ``{id, name, args}`` (every integration fills ``tool_calls``).

    A ``use_tool`` call reads as the call inside it: the middleware has already
    turned the ones that run, and one that could not is still about that tool.
    """
    calls = []
    for tc in getattr(msg, "tool_calls", None) or []:
        if isinstance(tc, dict) and tc.get("id") and tc.get("name"):
            name, args = real_call(tc["name"], tc.get("args"))
            calls.append({"id": tc["id"], "name": name, "args": args})
    return calls


def reasoning_parts(msg: Any) -> list[tuple[str, str]]:
    """The reasoning text of an AI message (chunk), as ``(part key, text)`` in order.

    Standard ``reasoning`` blocks (OpenAI summaries, Anthropic and Bedrock
    thinking, Gemini thoughts, DeepSeek/xAI/Groq ``reasoning_content``), and
    the raw shapes when the message names no provider. The key tells one part
    from the next: the block's index, else its position.
    """
    parts: list[tuple[str, str]] = []
    for pos, block in enumerate(_blocks(msg)):
        if block.get("type") == "non_standard" and isinstance(block.get("value"), dict):
            block = block["value"]
        index = block.get("index")
        key = str(index) if index is not None else f"#{pos}"
        kind = block.get("type")
        if kind == "reasoning" and isinstance(block.get("summary"), list):  # raw OpenAI Responses
            for part in block["summary"]:
                if isinstance(part, dict) and isinstance(part.get("text"), str) and part["text"]:
                    parts.append((f"{key}:{part.get('index', '')}", part["text"]))
        elif kind == "reasoning" and isinstance(block.get("reasoning"), str) and block["reasoning"]:
            parts.append((key, block["reasoning"]))
        elif kind == "thinking" and isinstance(block.get("thinking"), str) and block["thinking"]:
            parts.append((key, block["thinking"]))
    if not parts:  # the openai translator skips this OpenAI-compatible field
        extra = getattr(msg, "additional_kwargs", None) or {}
        if isinstance(extra.get("reasoning_content"), str) and extra["reasoning_content"]:
            parts.append(("#rc", extra["reasoning_content"]))
    return parts


def _merge_parts(parts: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Join consecutive pieces of the same part."""
    merged: list[tuple[str, str]] = []
    for key, text in parts:
        if merged and merged[-1][0] == key:
            merged[-1] = (key, merged[-1][1] + text)
        else:
            merged.append((key, text))
    return merged


def reasoning_text(msg: Any) -> str:
    """All of a message's thoughts as one text, a blank line between them."""
    return "\n\n".join(text for _key, part in _merge_parts(reasoning_parts(msg)) if (text := part.strip()))


def _messages_of(value: Any) -> list[Any]:
    """A node update's ``messages``: a list, an ``Overwrite(value=[...])`` or one message."""
    if value is None:
        return []
    inner = getattr(value, "value", None)
    if isinstance(inner, list):
        return inner
    return value if isinstance(value, list) else [value]


@dataclass
class _Reply:
    """The reply text of the current model call."""

    started: bool = False  # TEXT_MESSAGE_START sent
    streamed: bool = False  # chunks came over "messages": the final message must not repeat them
    ended: bool = False  # TEXT_MESSAGE_END sent early: a tool call began streaming after the text


@dataclass
class _Call:
    """A tool call with the metadata of the update it came in."""

    id: str
    name: str
    args: dict[str, Any] | None
    meta: dict[str, Any]


@dataclass
class _StreamedCall:
    """A tool call whose arguments stream over "messages", by its chunk index.

    The card opens (TOOL_CALL_START) once the call's id and name are known;
    fragments are held in ``pending`` and sent on coalesced. ``text`` is every
    fragment so far, checked against the settled arguments at the end. For a call
    written inside ``use_tool``, both are the inner tool's own arguments.
    """

    id: str | None = None
    name: str | None = None
    started: bool = False  # TOOL_CALL_START sent
    ended: bool = False  # TOOL_CALL_END sent: the next call began and this one's text was complete
    skipped: bool = False  # never a streamed card: a special tool, or a call already shown
    drafted: bool = False  # shown as TOOL_DRAFT instead of a card
    envelope: StreamedEnvelope | None = None  # written inside ``use_tool``
    text: str = ""
    pending: str = ""
    flushed_at: float = 0.0


@dataclass
class _Draft:
    """A call shown as TOOL_DRAFT, until its tool's own event or the news that none will come."""

    tool: str
    text: str = ""
    sent: str | None = None  # the text of the last event; None before the first
    sent_at: float = 0.0


@dataclass
class _Thought:
    """The current reasoning-summary part, streamed as it arrives.

    One part is one thought step in the UI: THINKING_TEXT_MESSAGE_START when
    its first visible text arrives, a CONTENT event per streamed piece, END
    when the next part (or the reply, or the settle) begins.
    """

    part: str | None = None
    sent: bool = False  # this part's THINKING_TEXT_MESSAGE_START is out, its END not yet
    streamed: bool = False  # this model call's parts came over "messages"
    open: bool = False  # THINKING_START sent, THINKING_END not yet


class AGUIStreamNormalizer:
    """Turns one stream of a deep agent run into AG-UI SSE frames.

    Every tool call gets a tool card: TOOL_CALL_START, its arguments as
    TOOL_CALL_ARGS deltas (streamed while the model writes them, else whole at
    the settle), TOOL_CALL_END once they are complete, then TOOL_CALL_RESULT.
    The exceptions:

    ====================  ===================================================
    ``write_todos``       PLAN_SNAPSHOT (deduplicated)
    ``present_artifact``  PRESENT_ARTIFACT card
    ``render_chart``      RENDER_CHART inline chart
    ``ask_user``          nothing: its interrupt is the HITL event
    ``start_async_task``  TASK_LAUNCHED on its result (a failed launch: an
                          errored tool card)
    ``message_agent``     its card, and TASK_LAUNCHED (``update``) when it put
                          a finished sub-agent back to work
    ====================  ===================================================

    A sub-agent's start and a chart are also shown while they are written
    (TOOL_DRAFT, live only), since nothing else would say that they are coming.

    An interrupt is sent as HITL_INTERRUPT alone. A task notification pulled
    into the run becomes TASK_SETTLED_INLINE, never user text.
    """

    def __init__(self, thread_id: str) -> None:
        self.emitter = AGUIEmitter()
        self.thread_id = thread_id  # the run id: every AG-UI message_id
        # The live pages this run's answer shows; None where they have no cards
        # (a background task, a run without a conversation).
        self.page_cards: PageCards | None = None
        self._run = _RUNS.setdefault(thread_id, _RunMemory()) if thread_id else _RunMemory()

        self._reply = _Reply()  # the current model call's reply text
        self._thought = _Thought()  # the current model call's reasoning
        self._last_plan: str | None = None

        # Tool calls.
        self._open_tools: set[str] = set()  # start/args sent, result awaited
        self._started_tools: set[str] = set()
        self._ended_tools: set[str] = set()  # TOOL_CALL_END sent: the arguments are complete
        self._streamed: dict[Any, _StreamedCall] = {}  # the current model call's streaming calls, by index
        self._drafts: dict[str, _Draft] = {}  # calls shown as TOOL_DRAFT, their last event not yet sent
        self._cut: frozenset[str] = frozenset()  # the settling reply's calls that arrived cut and will not run
        self._finished_tools: set[str] = set()
        self._silent_tools: set[str] = set()  # their ToolMessage is never a tool card

        # Tools with an event of their own instead of a tool card.
        self._special_tools = {
            "write_todos": self._plan_call,
            "present_artifact": self._present_artifact_call,
            "ask_user": self._ask_user_call,
            RENDER_CHART_TOOL_NAME: self._render_chart_call,
            START_ASYNC_TASK_TOOL_NAME: self._async_task_call,
        }

        # Background tasks.
        self._async_calls: dict[str, dict[str, Any]] = {}  # start call -> what its result needs
        self._agent_messages: dict[str, str] = {}  # message_agent call -> its message
        self._settled_inline: set[tuple[str, str, str]] = set()  # (task, run, status) sent

        # Automatic compaction: open from the summary call to the reply after it.
        self._compaction_open = False
        self._compactions = 0
        self._compaction_usage_ids: set[str] = set()

    # ------------------------------------------------------------------ API
    def handle_chunk(self, chunk: Any) -> list[bytes]:
        """One raw stream chunk -> 0..N AG-UI SSE frames."""
        mode, payload, metadata = self._unwrap(chunk)
        if mode == "messages":
            events = self._on_message(payload, metadata)
        elif mode == "updates":
            events = self._on_updates(payload, metadata)
        elif mode == "custom":
            events = self._on_custom(payload)
        else:
            events = []
        return [encode(event) for event in events]

    def finish(self) -> list[bytes]:
        """The stream is over: the last event of every draft whose call never came."""
        out: list[Event] = []
        self._close_drafts(out)
        return [encode(event) for event in out]

    def seed_pending_tasks(self, messages: Any) -> None:
        """Before a /resume stream: re-learn the task calls still awaiting a result.

        A gated ``start_async_task`` / ``message_agent`` was announced on the
        previous stream, so without this its launch would lose what it asked for
        once the approval lets it run.
        """
        answered = {
            str(msg.tool_call_id) for msg in _messages_of(messages)
            if message_kind(msg) == "tool" and getattr(msg, "tool_call_id", None)
        }
        for msg in _messages_of(messages):
            if message_kind(msg) != "ai":
                continue
            for tc in tool_calls(msg):
                call_id, name = str(tc["id"]), tc["name"]
                args = tc["args"] if isinstance(tc["args"], dict) else {}
                if call_id in answered:
                    continue
                if name == START_ASYNC_TASK_TOOL_NAME:
                    self._async_calls.setdefault(call_id, self._async_call(args))
                    self._silent_tools.add(call_id)
                elif name == MESSAGE_AGENT_TOOL_NAME:
                    self._agent_messages[call_id] = str(args.get("message") or "")

    # ------------------------------------------------------------- envelope
    @staticmethod
    def _unwrap(chunk: Any) -> tuple[str | None, Any, dict[str, Any] | None]:
        """``(mode, payload, metadata)``; a "messages" payload is ``(msg, metadata)``."""
        if isinstance(chunk, dict):
            return "updates", chunk, None
        if not isinstance(chunk, (tuple, list)):
            return None, chunk, None
        for idx, item in enumerate(chunk):
            if isinstance(item, str) and item in _MODES:
                payload = chunk[idx + 1] if idx + 1 < len(chunk) else chunk
                after = chunk[idx + 2] if idx + 2 < len(chunk) else None
                metadata = after if isinstance(after, dict) else None
                if item == "messages" and isinstance(payload, tuple) and len(payload) == 2 and metadata is None:
                    payload, meta = payload
                    metadata = meta if isinstance(meta, dict) else None
                return item, payload, metadata
        return None, chunk, None

    # -------------------------------------------------------- messages mode
    def _on_message(self, msg: Any, metadata: dict[str, Any] | None) -> list[Event]:
        """A token chunk: reasoning (streamed per part) and reply text; or a tool result."""
        if isinstance(metadata, dict) and metadata.get("lc_source") == "summarization":
            # A compaction's internal summary call: never the reply.
            return self._on_summary_call(msg)
        out: list[Event] = []
        kind = message_kind(msg)
        if kind == "tool":
            self._on_tool_result(out, msg)
        elif kind == "ai":
            for part_key, text in reasoning_parts(msg):
                self._buffer_thought(out, part_key, text)
            delta = message_text(msg)
            if delta:
                self._flush_thought(out)  # the reply starts: the reasoning is complete
                if self._reply.ended:  # text again after a streamed tool call: a new text message
                    self._reply = _Reply(streamed=True)
                self._open_reply(out)
                self._add(out, self.emitter.response_chunk(message_id=self.thread_id, delta=delta))
                self._reply.streamed = True
            node = metadata.get("langgraph_node") if isinstance(metadata, dict) else None
            if node is None or node == _MODEL_NODE:
                self._on_tool_call_chunks(out, msg)
        return out

    # ---------------------------------------------------------- custom mode
    def _on_custom(self, payload: Any) -> list[Event]:
        """What a tool wrote to the stream writer: a running ``execute`` call's
        output (``harness.middlewares.execute_stream``), already coalesced and
        capped by the backend, as TOOL_OUTPUT_DELTA on its open card; or a card
        event (``harness.agui.cards``), validated against its registered model,
        as its CUSTOM event. Anything else written there is not ours and is
        dropped, as before this mode was streamed."""
        card = read_card_event(payload)
        if card is not None:
            return [self.emitter.custom(card[0], card[1])]
        piece = payload.get(TOOL_OUTPUT_KEY) if isinstance(payload, Mapping) else None
        if not isinstance(piece, Mapping):
            return []
        call_id, stream, text = piece.get("tool_call_id"), piece.get("stream"), piece.get("text")
        if not (isinstance(call_id, str) and isinstance(text, str) and text) or stream not in ("stdout", "stderr"):
            return []
        if call_id not in self._open_tools or call_id in self._finished_tools:
            return []  # no card to show it on (a hidden call, or one already settled)
        return [self.emitter.tool_output_delta(tool_call_id=call_id, stream=stream, text=text)]

    # --------------------------------------------------------- updates mode
    def _on_updates(self, payload: Any, metadata: dict[str, Any] | None) -> list[Event]:
        out: list[Event] = []
        if not isinstance(payload, dict):
            return out
        meta = dict(metadata or {})

        if "__interrupt__" in payload:  # the interrupt alone
            self._close_drafts(out)  # an approval may take hours: nothing is being written meanwhile
            raw = payload["__interrupt__"]
            interrupt = raw[0] if isinstance(raw, (tuple, list)) and raw else raw
            value = None if interrupt is None else {
                "id": getattr(interrupt, "id", None), "value": getattr(interrupt, "value", interrupt),
            }
            self._add(out, self.emitter.hitl_interrupt(thread_id=self.thread_id, interrupt=value, metadata=meta))
            return out

        for node, update in payload.items():
            if not isinstance(update, dict):
                continue
            if isinstance(update.get("todos"), list):
                self._plan(out, update["todos"], meta)
            for msg in _messages_of(update.get("messages")):
                kind = message_kind(msg)
                if kind == "tool":
                    self._on_tool_result(out, msg)
                elif kind == "ai":
                    self._on_model_reply(out, msg, node, meta)
                elif not (self._on_interjection(out, msg) or self._on_task_message(out, msg)):
                    self._on_task_notification(out, msg, node, update)
        return out

    def _on_model_reply(self, out: list[Event], msg: Any, node: Any, meta: dict[str, Any]) -> None:
        """A settled model call: reasoning, then text, usage and tool calls.

        A middleware node (``Name.hook``) re-emits a message the model node
        already sent (HITL after_model on a resume, compaction): only its tool
        calls can be new.
        """
        reemitted = isinstance(node, str) and "." in node
        self._cut = cut_calls_of(msg)
        if not reemitted:
            self._settle_thoughts(out, msg)
            text = message_text(msg)
            if text and not self._reply.ended:
                self._open_reply(out)
                if not self._reply.streamed:  # updates-only stream: the text comes from here
                    self._add(out, self.emitter.response_content(message_id=self.thread_id, delta=text))
                self._add(out, self.emitter.response_end(message_id=self.thread_id))
            self._reply = _Reply()  # the model call is over: its text message too
            self._usage(out, msg)
            self._settle_streamed_calls(out, msg)
        for tc in tool_calls(msg):
            if not reemitted:
                self._open_page_card(out, tc["name"], tc["args"].get("file_path") if isinstance(tc["args"], dict) else None)
            self._on_tool_call(out, tc, meta)

    # ----------------------------------------------------------- reply text
    def _open_reply(self, out: list[Event]) -> None:
        """TEXT_MESSAGE_START once per model call (ending the thinking before it)."""
        if not self._reply.started:
            self._close_thinking(out)
            self._add(out, self.emitter.response_start(message_id=self.thread_id))
            self._reply.started = True

    # -------------------------------------------------------------- thoughts
    def _buffer_thought(self, out: list[Event], key: str, text: str) -> None:
        """A streamed piece of a summary part, sent on at once; a new part ends the one before.

        Held back only until the part has visible text, so a part that never
        says anything opens no step. (Holding whole parts made the reasoning
        appear as one block after a pause — the lag users saw.)
        """
        thought = self._thought
        if thought.part is not None and thought.part != key:
            self._flush_thought(out)
        thought.part, thought.streamed = key, True
        if not thought.sent:
            text = text.lstrip()
            if not text:
                return
            if not thought.open:
                thought.open = True
                self._add(out, self.emitter.thinking_start())
            self._add(out, self.emitter.thought_start())
            thought.sent = True
        self._add(out, self.emitter.thought_delta(text))

    def _flush_thought(self, out: list[Event]) -> None:
        """End the part being streamed (the UI shows each part as one step)."""
        thought = self._thought
        if thought.sent:
            self._add(out, self.emitter.thought_end())
        thought.part, thought.sent = None, False

    def _send_thought(self, out: list[Event], text: str) -> None:
        """One thought: THINKING_START once per thinking phase, then the thought as a
        start/content/end text message (the UI shows each as a step)."""
        if not self._thought.open:
            self._thought.open = True
            self._add(out, self.emitter.thinking_start())
        out.extend(self.emitter.thought(text))

    def _close_thinking(self, out: list[Event]) -> None:
        """The reply starts: the thinking phase before it ends (a thought still open first)."""
        self._flush_thought(out)
        if self._thought.open:
            self._thought.open = False
            self._add(out, self.emitter.thinking_end())

    def _settle_thoughts(self, out: list[Event], msg: Any) -> None:
        """The model call settled: the part still held, or (updates-only) every part of it."""
        if self._thought.streamed:
            self._flush_thought(out)
        else:
            for _key, text in _merge_parts(reasoning_parts(msg)):
                if text.strip():
                    self._send_thought(out, text.strip())
        self._thought.streamed = False

    # --------------------------------------------------- streamed tool calls
    def _on_tool_call_chunks(self, out: list[Event], msg: Any) -> None:
        """A chunk's ``tool_call_chunks``: open each call's card as soon as its id and
        name are known, then send its argument fragments on, coalesced.

        Fragments are keyed by the chunk ``index`` (one per parallel call; a
        provider that gives none is one call). A provider that sends the whole
        call in one chunk opens the card here and its arguments go out at the
        settle. Special tools keep their own event and get no card; two of them
        are drafted meanwhile (``_DRAFT_TOOLS``).
        """
        for chunk in getattr(msg, "tool_call_chunks", None) or []:
            if not isinstance(chunk, dict):
                continue
            key = chunk.get("index")
            if key is None:  # no index: a new id is a new call, a bare fragment the last one's
                key = f"id:{chunk['id']}" if chunk.get("id") else next(reversed(self._streamed), None)
            if key not in self._streamed:
                self._end_written_calls(out)
            call = self._streamed.setdefault(key, _StreamedCall())
            if call.skipped:
                continue
            if chunk.get("id") and call.id is None:
                call.id = str(chunk["id"])
            if chunk.get("name") and call.name is None:
                call.name = str(chunk["name"])
            fragment = chunk.get("args")
            if isinstance(fragment, Mapping):  # a provider that hands over parsed args
                fragment = json.dumps(fragment, ensure_ascii=False)
            fragment = fragment if isinstance(fragment, str) else ""
            if call.name == USE_TOOL_NAME and call.envelope is None:
                # What came before the name was known is the envelope's too.
                call.envelope, fragment = StreamedEnvelope(), call.text + fragment
                call.text = call.pending = ""
            if call.envelope is not None:  # the card is the tool's inside it, with its own arguments
                fragment = call.envelope.feed(fragment)
                call.name = call.envelope.name or call.name
            call.text += fragment
            call.pending += fragment
            if call.drafted:
                self._draft(out, call)
                continue
            if not call.started:
                if call.id is None or call.name in (None, USE_TOOL_NAME):
                    continue  # the fragments wait in ``pending`` until the card can open
                if call.name in _DRAFT_TOOLS and call.id not in self._started_tools:
                    call.drafted = True
                    self._draft(out, call)
                    continue
                if call.name in self._special_tools or is_card_tool(call.name) or call.id in self._started_tools:
                    call.skipped = True
                    continue
                if self.page_cards is not None and self.page_cards.watches(call.name):
                    # A change of a live page belongs to the page's card, which
                    # must be there first: wait for the path, the first argument.
                    path = _STREAMED_PATH_RE.search(call.text[:_PATH_WITHIN_CHARS])
                    if path is None and len(call.text) < _PATH_WITHIN_CHARS:
                        continue
                    self._open_page_card(out, call.name, _parsed(path.group(1)) if path else None)
                self._open_streamed_card(out, call)
            now = time.monotonic()
            if call.pending and (len(call.pending) >= _ARGS_FLUSH_CHARS or now - call.flushed_at >= _ARGS_FLUSH_SECONDS):
                self._flush_streamed_args(out, call, now)

    def _end_written_calls(self, out: list[Event]) -> None:
        """The next call begins: the ones before it are written, so they wait for nobody.

        What is held of each goes out, and its TOOL_CALL_END when its text is a
        whole JSON object (nothing can follow it). Text that is not yet whole, as
        from a provider that interleaves its calls, stays open. The settled
        arguments still win: a call whose settled ones differ is restarted then.
        """
        now = time.monotonic()
        for call in self._streamed.values():
            if call.drafted:
                self._draft(out, call, at_once=True)
            elif call.started and not call.ended:
                self._flush_streamed_args(out, call, now)
                if isinstance(_parsed(call.text), dict):
                    self._add(out, self.emitter.tool_call_end(tool_call_id=call.id))
                    self._ended_tools.add(call.id)
                    call.ended = True

    # ------------------------------------------------------ drafts (TOOL_DRAFT)
    def _draft(self, out: list[Event], call: _StreamedCall, *, at_once: bool = False) -> None:
        """Show a drafted call as far as it is written, at most once per ``_DRAFT_FLUSH_SECONDS``."""
        draft = self._drafts.setdefault(call.id, _Draft(call.name))
        draft.text = call.text[:TOOL_DRAFT_MAX_CHARS]
        now = time.monotonic()
        due = at_once or draft.sent is None or now - draft.sent_at >= _DRAFT_FLUSH_SECONDS
        if due and draft.text != draft.sent:
            self._add(out, self.emitter.tool_draft(tool_call_id=call.id, tool=draft.tool, text=draft.text))
            draft.sent, draft.sent_at = draft.text, now

    def _close_draft(self, out: list[Event], call_id: str) -> None:
        """The draft's last event (``done``): the tool's own event is next, or none will come."""
        draft = self._drafts.pop(call_id, None)
        if draft is not None:
            self._add(out, self.emitter.tool_draft(tool_call_id=call_id, tool=draft.tool, text=draft.text, done=True))

    def _close_drafts(self, out: list[Event]) -> None:
        for call_id in list(self._drafts):
            self._close_draft(out, call_id)

    def _end_text(self, out: list[Event]) -> None:
        """A call begins: the reasoning part and any reply text before it end."""
        self._flush_thought(out)
        if self._reply.started and not self._reply.ended:
            self._add(out, self.emitter.response_end(message_id=self.thread_id))
            self._reply.ended = True

    def _open_page_card(self, out: list[Event], tool: str, path: Any) -> None:
        """PAGE_STARTED when a call changes a live page the user has and its card is not open.

        Sent here and not when the tool runs: a page's file can take a minute to
        write out. A call that is then refused leaves the card to the end of the
        run, which shows the page as it is (``harness.tools.live_pages.ending``).
        """
        started = self.page_cards.change(tool, path) if self.page_cards is not None else None
        value = card_value(PAGE_STARTED_EVENT_TYPE, started) if started else None
        if value is not None:
            self._end_text(out)
            self._add(out, self.emitter.custom(PAGE_STARTED_EVENT_TYPE, value))

    def _open_streamed_card(self, out: list[Event], call: _StreamedCall) -> None:
        """TOOL_CALL_START for a streaming call."""
        self._end_text(out)
        self._add(out, self.emitter.tool_call_start(tool_call_id=call.id, name=call.name))
        self._started_tools.add(call.id)
        self._open_tools.add(call.id)
        call.started = True
        call.flushed_at = time.monotonic()

    def _flush_streamed_args(self, out: list[Event], call: _StreamedCall, now: float) -> None:
        """Send the held fragments of a streaming call as one TOOL_CALL_ARGS."""
        if call.pending:
            self._add(out, self.emitter.tool_call_args_delta(tool_call_id=call.id, delta=call.pending))
            call.pending = ""
        call.flushed_at = now

    def _settle_streamed_calls(self, out: list[Event], msg: Any) -> None:
        """The model call settled: the rest of each streamed call's arguments, then its END.

        The settled call is not sent again (``_on_tool_call`` skips a started
        id). When the streamed text is not the settled arguments (nothing
        streamed for a call without arguments, or a provider that repaired
        them), the settled ones win: nothing streamed gets them as one delta,
        anything else is restarted (a repeated START resets the card's
        arguments in the UI) with them whole, also when its END is out already
        (``_end_written_calls``). A streamed card whose call never
        settled is closed as failed.
        """
        settled = {str(tc["id"]): tc for tc in tool_calls(msg)}
        for call in self._streamed.values():
            if call.drafted:
                if call.id in settled:
                    self._draft(out, call, at_once=True)
                else:
                    self._close_draft(out, call.id)
            if not call.started:
                continue
            final = settled.get(call.id)
            if final is None:
                if not call.ended:
                    self._add(out, self.emitter.tool_call_end(tool_call_id=call.id))
                self._add(out, self.emitter.tool_call_result(
                    tool_call_id=call.id, thread_id=self.thread_id, output=_UNREADABLE_CALL, error=True,
                ))
                self._ended_tools.add(call.id)
                self._open_tools.discard(call.id)
                self._finished_tools.add(call.id)
                logger.warning("streamed_tool_call_unsettled", "A streamed tool call did not settle", tool_call_id=call.id)
                continue
            self._flush_streamed_args(out, call, time.monotonic())
            args = final["args"] if isinstance(final["args"], dict) else {}
            if not call.text.strip():
                self._add(out, self.emitter.tool_call_args(tool_call_id=call.id, args=args))
            elif _parsed(call.text) != args:
                self._add(out, self.emitter.tool_call_start(tool_call_id=call.id, name=call.name))
                self._add(out, self.emitter.tool_call_args(tool_call_id=call.id, args=args))
            elif call.ended:
                continue
            self._add(out, self.emitter.tool_call_end(tool_call_id=call.id))
            self._ended_tools.add(call.id)
        self._streamed = {}

    # ------------------------------------------------------------ tool calls
    def _on_tool_call(self, out: list[Event], tc: dict[str, Any], meta: dict[str, Any]) -> None:
        """A tool call: a tool card, or the special tool's own event (its result is then no card)."""
        call = _Call(tc["id"], tc["name"], tc["args"] if isinstance(tc["args"], dict) else None, meta)
        if call.name == MESSAGE_AGENT_TOOL_NAME:
            self._agent_messages[call.id] = str((call.args or {}).get("message") or "")
        special = self._special_tools.get(call.name)
        if special is not None:
            # Half a plan, file card or chart is never shown; a sub-agent's start
            # goes on to its result, which says that it failed.
            if call.id in self._cut and call.name != START_ASYNC_TASK_TOOL_NAME:
                self._close_draft(out, call.id)
            else:
                special(out, call)
            self._silent_tools.add(call.id)
        elif is_card_tool(call.name):
            self._silent_tools.add(call.id)  # its card speaks for it
        elif call.id not in self._started_tools:
            self._tool_card_open(out, call.id, call.name, tc["args"])
            self._open_tools.add(call.id)

    def _plan_call(self, out: list[Event], call: _Call) -> None:
        if call.args is not None and isinstance(call.args.get("todos"), list):
            self._plan(out, call.args["todos"], call.meta)

    def _present_artifact_call(self, out: list[Event], call: _Call) -> None:
        """A finished file handed to the user."""
        if call.args is None:
            return
        path, title = str(call.args.get("path", "")).strip(), str(call.args.get("title", "")).strip()
        if not (path and title):
            return
        if is_image_link(path):
            # An image link: the card names it like the attachment the bridge
            # stores when it fetches the image at finalize.
            filename = image_link_filename(path)
        else:
            # A tool image is presented as its copy in output/ (the tool writes it).
            try:
                path = presented_copy(normalise(path))
            except InvalidPath:
                pass  # the tool refuses it too; the card keeps the path as given
            filename = path.rstrip("/").rsplit("/", 1)[-1]
        self._add(out, self.emitter.present_artifact(
            artifact_id=call.id, path=path, filename=filename, title=title,
            summary=str(call.args.get("summary") or "").strip() or None,
            mime=mimetypes.guess_type(filename)[0],
        ))

    def _ask_user_call(self, out: list[Event], call: _Call) -> None:
        """Nothing: its interrupt (the questions) is the event, its result comes on /resume."""

    def _render_chart_call(self, out: list[Event], call: _Call) -> None:
        """A chart the agent drew, normalized here (bounded, coerced, only the
        plotted fields): a renderable chart or nothing."""
        self._close_draft(out, call.id)
        if call.args is None:
            return
        payload = normalize_chart_payload(call.args)
        if payload is not None:
            self._add(out, self.emitter.render_chart(chart_id=call.id, **payload))

    def _async_task_call(self, out: list[Event], call: _Call) -> None:
        """A background task's start: its result becomes the event."""
        self._async_calls.setdefault(call.id, self._async_call(call.args or {}))

    def _tool_card_open(self, out: list[Event], call_id: str, name: str, args: Any) -> None:
        """A card for a call whose arguments came whole: START, ARGS and END (they are complete)."""
        self._add(out, self.emitter.tool_call_start(tool_call_id=call_id, name=name))
        self._add(out, self.emitter.tool_call_args(tool_call_id=call_id, args=args))
        self._add(out, self.emitter.tool_call_end(tool_call_id=call_id))
        self._started_tools.add(call_id)
        self._ended_tools.add(call_id)

    def _tool_card_close(self, out: list[Event], call_id: str, msg: Any, *, error: bool) -> None:
        """The result of a tool card (its END too, if the arguments never ended), then
        its TOOL_USAGE and SOURCES.

        A result that carries valid sources (plan 42) is not sent as text: the
        card shows its pages from the SOURCES event, and the page contents — the
        model's reading, not the user's — never leave the agents service. A
        malformed stamp sends the result as before, so the card is never empty.
        """
        sources = None if error else self._sources_event(msg, call_id)
        artifact = None if error else getattr(msg, "artifact", None)
        output = getattr(msg, "content", "")
        # An MCP tool's images reach the model as image blocks in its content
        # (utils.mcp_sessions) and the card as the thumbnails in its artifact:
        # the stream gets the text alone, so neither copy is sent twice — and
        # without the note written for the model about saved images.
        if isinstance(output, list) and image_previews(artifact):
            note = (getattr(msg, "response_metadata", None) or {}).get(IMAGE_NOTE_KEY)
            output = "\n\n".join(
                block["text"] for block in output
                if isinstance(block, dict) and block.get("type") == "text"
                and isinstance(block.get("text"), str) and block["text"] != note
            )
        # What the agent reads of its own tools is for the agent: the chat gets
        # what was looked at (``discover_tools``' artifact), never a definition,
        # and of the earlier conversation the quotes (``look_back``'s artifact).
        if not error and getattr(msg, "name", None) in (DISCOVER_TOOLS_NAME, LOAD_TOOLS_NAME, LOOK_BACK_TOOL_NAME):
            output = json.dumps(artifact, ensure_ascii=False) if isinstance(artifact, dict) else ""
        self._add(out, self.emitter.tool_call_result(
            tool_call_id=call_id, thread_id=self.thread_id,
            output="" if sources is not None else output, error=error, artifact=artifact,
        ))
        if call_id not in self._ended_tools:
            self._add(out, self.emitter.tool_call_end(tool_call_id=call_id))
            self._ended_tools.add(call_id)
        self._tool_usage(out, msg, call_id)
        if sources is not None:
            self._add(out, sources)
        self._open_tools.discard(call_id)
        self._finished_tools.add(call_id)

    def _tool_usage(self, out: list[Event], msg: Any, call_id: str) -> None:
        """TOOL_USAGE from the stamp ``ToolMetricsMiddleware`` put on the result, when
        there is one. Telemetry never breaks the stream: a malformed stamp is logged and dropped."""
        stamp = (getattr(msg, "response_metadata", None) or {}).get(TOOL_METRICS_KEY)
        if not isinstance(stamp, dict):
            return
        try:
            self._add(out, self.emitter.tool_usage(
                tool_call_id=call_id, tool_name=stamp.get("tool_name") or getattr(msg, "name", None) or "tool",
                duration_ms=stamp.get("duration_ms"), status=stamp.get("status"),
                output_chars=stamp.get("output_chars"), mcp_key=stamp.get("mcp_key"),
            ))
        except ValidationError:
            logger.warning("tool_usage_skipped", "Malformed tool metrics on a tool result", tool_call_id=call_id)

    def _sources_event(self, msg: Any, call_id: str) -> Event | None:
        """The SOURCES event for the stamp ``SourcesMiddleware`` put on the result,
        or None. Citations never break the stream: a malformed stamp is logged
        (counts only, never a URL) and dropped."""
        stamp = (getattr(msg, "response_metadata", None) or {}).get(SOURCES_KEY)
        if not stamp:
            return None
        if not isinstance(stamp, list):
            logger.warning("sources_event_skipped", "Malformed sources stamp on a tool result", tool_call_id=call_id)
            return None
        try:
            return self.emitter.sources(tool_call_id=call_id, sources=stamp)
        except ValidationError:
            logger.warning("sources_event_skipped", "Malformed sources stamp on a tool result",
                           tool_call_id=call_id, sources=len(stamp))
            return None

    def _on_tool_result(self, out: list[Event], msg: Any) -> None:
        call_id = getattr(msg, "tool_call_id", None)
        if not call_id:
            return
        error = getattr(msg, "status", None) == "error"
        name = getattr(msg, "name", None)
        if call_id in self._async_calls or name == START_ASYNC_TASK_TOOL_NAME:
            self._on_async_task_result(out, msg, str(call_id))
            return
        if call_id in self._silent_tools:
            self._silent_tools.discard(call_id)
        elif call_id in self._open_tools and call_id not in self._finished_tools:
            self._tool_card_close(out, call_id, msg, error=error)
        if name == MESSAGE_AGENT_TOOL_NAME and not error:
            self._on_agent_continued(out, msg, str(call_id))

    # --------------------------------------------------------- background tasks
    @staticmethod
    def _async_call(args: Mapping[str, Any]) -> dict[str, Any]:
        """What a start call's result event needs from its arguments."""
        return {
            "name": str(args.get("subagent_type") or ""), "description": str(args.get("description") or ""),
            "args": dict(args),
        }

    def _on_agent_continued(self, out: list[Event], msg: Any, call_id: str) -> None:
        """TASK_LAUNCHED (``update``) once, when a message put a finished sub-agent
        back to work: its card shows it running again. The name comes from the tree."""
        match = _LAUNCHED_TASK_ID_RE.search(message_text(msg))
        if match is None or call_id in self._run.launched:
            return
        self._run.launched.add(call_id)
        self._add(out, self.emitter.task_launched(
            task_id=match.group(1), name="", description=self._agent_messages.pop(call_id, ""), action="update",
        ))

    def _on_async_task_result(self, out: list[Event], msg: Any, call_id: str) -> None:
        """TASK_LAUNCHED once per run; a launch without a task id is an errored tool card."""
        self._close_draft(out, call_id)
        call = self._async_calls.pop(call_id, None) or self._async_call({})
        self._silent_tools.discard(call_id)
        if call_id in self._run.launched:
            return
        self._run.launched.add(call_id)
        error = getattr(msg, "status", None) == "error"
        match = None if error else _LAUNCHED_TASK_ID_RE.search(message_text(msg))
        if match:
            self._add(out, self.emitter.task_launched(
                task_id=match.group(1), name=call["name"], description=call["description"], action="start",
            ))
            return
        self._tool_card_open(out, call_id, START_ASYNC_TASK_TOOL_NAME, call["args"])
        self._tool_card_close(out, call_id, msg, error=True)

    def _on_interjection(self, out: list[Event], msg: Any) -> bool:
        """USER_INTERJECTION for a message the user sent while the run worked.

        ``SteeringMiddleware`` adds it to the state before a model call, marked
        with ``lc_source``; any other human message is not one. Returns whether
        ``msg`` was one, so it is never read as a task notification too.
        """
        kwargs = msg.get("additional_kwargs") if isinstance(msg, Mapping) else getattr(msg, "additional_kwargs", None)
        if not isinstance(kwargs, Mapping) or kwargs.get("lc_source") != INTERJECTION_SOURCE:
            return False
        content = msg.get("content") if isinstance(msg, Mapping) else getattr(msg, "content", None)
        text = content if isinstance(content, str) else message_text(msg)
        if not text:
            return True
        data = kwargs.get(INTERJECTION_DATA_KEY)
        queued_at = data.get("queued_at") if isinstance(data, Mapping) else None
        key = (text, queued_at if isinstance(queued_at, str) else None)
        if key in self._run.interjections:
            return True
        self._run.interjections.add(key)
        self._add(out, self.emitter.user_interjection(
            text=text, queued_at=queued_at if isinstance(queued_at, str) else None,
        ))
        return True

    def _on_task_message(self, out: list[Event], msg: Any) -> bool:
        """TASK_MESSAGE for a message from an agent one step away.

        ``TaskTalkMiddleware`` adds it before a model call. Returns whether
        ``msg`` was one.
        """
        data = mail_data_of(msg)
        if data is None:
            return False
        key = str(data.get("message_id"))
        if key not in self._run.task_messages:
            self._run.task_messages.add(key)
            try:
                self._add(out, self.emitter.task_message(dict(data)))
            except ValidationError:
                logger.warning("task_message_event_skipped", "Malformed message between agents in a run", message_id=key)
        return True

    def _on_task_notification(self, out: list[Event], msg: Any, node: Any, update: Mapping[str, Any]) -> None:
        """TASK_SETTLED_INLINE for a settled task's outcome pulled into the run.

        ``before_agent`` also re-labels the run's own input (a superseded
        wake-up): only an outcome the same update records at the event's run counts.
        """
        kwargs = msg.get("additional_kwargs") if isinstance(msg, Mapping) else getattr(msg, "additional_kwargs", None)
        if not isinstance(kwargs, Mapping):
            return
        event = kwargs.get(_NOTIFICATION_DATA_KEY) if kwargs.get("lc_source") == _NOTIFICATION_SOURCE else None
        if not isinstance(event, Mapping):
            event = kwargs.get(_NOTIFICATION_LEGACY_KEY)
        if not isinstance(event, Mapping):
            return
        status = _SETTLED_INLINE_STATUS.get(str(event.get("status") or ""))
        task_id, run_id = str(event.get("task_id") or ""), str(event.get("run_id") or "")
        if status is None or not task_id:
            return
        if isinstance(node, str) and node.endswith(".before_agent"):
            records = update.get("async_tasks")
            record = records.get(task_id) if isinstance(records, Mapping) else None
            if not isinstance(record, Mapping) or str(record.get("run_id") or "") != run_id:
                return
        if (task_id, run_id, status) in self._settled_inline:
            return
        self._settled_inline.add((task_id, run_id, status))
        self._add(out, self.emitter.task_settled_inline(
            task_id=task_id, name=str(event.get("agent_name") or ""), status=status,
            text=report_of(msg.get("content") if isinstance(msg, Mapping) else getattr(msg, "content", None)),
        ))

    # ------------------------------------------------- plan, usage, compaction
    def _plan(self, out: list[Event], todos: list[Any], meta: dict[str, Any]) -> None:
        fingerprint = json.dumps(todos, ensure_ascii=False, sort_keys=True)
        if fingerprint != self._last_plan:
            self._last_plan = fingerprint
            self._add(out, self.emitter.plan_snapshot(todos, metadata=meta))

    def _usage(self, out: list[Event], msg: Any) -> None:
        """TOKEN_USAGE per settled model call, with the metrics stamped on it; and a
        compaction's result, from the reply that followed it."""
        usage = getattr(msg, "usage_metadata", None)
        response_metadata = getattr(msg, "response_metadata", None) or {}
        compaction = response_metadata.get(COMPACTION_KEY)
        if isinstance(compaction, dict):
            self._add(out, self._compaction_done(compaction, usage, response_metadata))
        if not (isinstance(usage, dict) and usage):
            return
        # Stamped on the reply by UsageMetricsMiddleware (a deep agent's custom
        # channel is not streamed, so the metrics ride the message).
        metrics = response_metadata.get(USAGE_METRICS_KEY)
        self._add(out, self.emitter.token_usage(
            usage, message_id=getattr(msg, "id", None), metrics=metrics if isinstance(metrics, dict) else None,
        ))

    def _on_summary_call(self, msg: Any) -> list[Event]:
        """A compaction's summary call: that it started and its cost (once)."""
        out: list[Event] = []
        if not self._compaction_open:
            self._compaction_open = True
            self._compactions += 1
            self._add(out, self.emitter.context_compaction("started"))
        usage = getattr(msg, "usage_metadata", None)
        if isinstance(usage, dict) and usage:
            call_id = getattr(msg, "id", None) or f"compaction-{self.thread_id}-{self._compactions}"
            if call_id not in self._compaction_usage_ids:
                self._compaction_usage_ids.add(call_id)
                self._add(out, self.emitter.token_usage(usage, message_id=call_id, purpose="compaction"))
        return out

    def _compaction_done(self, stamp: dict[str, Any], usage: Any, response_metadata: dict[str, Any]) -> Event:
        """The reply's prompt is the context after; the summarizer's estimate of what it freed gives before."""
        self._compaction_open = False
        after = usage.get("input_tokens") if isinstance(usage, dict) else None
        after = after if isinstance(after, int) else None
        freed = stamp.get("freed") if isinstance(stamp.get("freed"), int) else None
        metrics = response_metadata.get(USAGE_METRICS_KEY)
        window = metrics.get("context_window") if isinstance(metrics, dict) else None
        return self.emitter.context_compaction("done", details={
            "tokens_after": after,
            "freed": freed,
            "tokens_before": after + freed if after is not None and freed is not None else None,
            "window": window if isinstance(window, int) else None,
            "summarized_messages": stamp.get("summarized_messages"),
            "kept_messages": stamp.get("kept_messages"),
        })

    @staticmethod
    def _add(out: list[Event], event: Event) -> None:
        out.append(event)

