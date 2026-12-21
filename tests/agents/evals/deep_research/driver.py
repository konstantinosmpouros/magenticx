"""Drives ``deep-research-v1`` in process for one eval case, as ``router/inference.py`` would.

Import this only with the agents service on ``sys.path`` (``run_eval.py`` puts
it there first). One case is one ``/research`` turn:

1. the run context the bridge would send (a fresh conversation and run, the
   model as the ``main`` slot override, the ``research`` command, an English
   locale, interactive);
2. the turn's message rewritten by the command (``resolve_invocation`` +
   ``apply_command``);
3. the agent from the registry on the eval's provider credentials, the search
   tools attached, the conversation's files in memory (the report and any
   offloaded page land there), an in-memory checkpointer;
4. the graph streamed with ``updates`` + ``custom``: card events collected;
   each ``ask_user`` pause answered — the case's depth and format on the
   session's fixed questions, **Start** on the plan, the case's script on the
   agent's own questions — and resumed (``Command(resume=...)``, as
   ``/resume`` does), up to :data:`MAX_LEGS` legs.

The transcript keeps outcomes and counts, the questions asked, the report text
and the run's source ledger (URLs and tiers). Nothing is logged but ids,
statuses and counts.
"""
from __future__ import annotations

import asyncio
import time
import uuid
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from langchain_core.messages import AIMessage
from langchain_core.tools import BaseTool
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command

from core.logging import get_logger
from evals.deep_research.cases import EvalCase, answer_for
from evals.deep_research.grader import Transcript
from harness.agui.cards import CARD_EVENT_KEY
from harness.agui.events import RESEARCH_PROGRESS_EVENT_TYPE, RESEARCH_REPORT_EVENT_TYPE
from harness.commands import AgentFacts, apply_command, resolve_invocation
from harness.middlewares.sources import SourcesMiddleware
from harness.models.credentials import ProviderCredentials, credentials_bound
from harness.tools.ask_user import is_ask_user_interrupt, resume_value
from harness.tools.deep_research import labels
from harness.tools.deep_research.session import forget_research_session, research_session_for
from utils.agents import AGENT_REGISTRY

logger = get_logger(__name__)

RESEARCH_SLUG = "deep-research-v1"
#: Clarify, plan, up to two re-plans, and a spare: the session allows 5 ask rounds.
MAX_LEGS = 7
#: A case past this is a ``timeout``: Deep's own hard stop is 15 min × 1.25, plus the model's own time.
CASE_TIMEOUT_SECONDS = 1500.0


class MemoryFiles:
    """The ``ConversationFiles`` calls the report, the file tools and the offloads make, in memory."""

    branch_message_id = None

    def __init__(self, user_id: str, conversation_id: str) -> None:
        self.user_id, self.conversation_id = user_id, conversation_id
        self.files: dict[str, bytes] = {}

    async def entries(self, directory: str) -> list[Any]:
        return []

    async def read_bytes(self, path: str) -> bytes | None:
        return self.files.get(path)

    async def read_many(self, paths: Sequence[str]) -> dict[str, bytes]:
        return {p: self.files[p] for p in paths if p in self.files}

    async def exists(self, path: str) -> bool:
        return path in self.files

    async def create(self, path: str, data: bytes) -> str:
        if path in self.files:
            return "exists"
        self.files[path] = data
        return "ok"

    async def replace(self, path: str, data: bytes) -> str:
        self.files[path] = data
        return "ok"

    async def edit(self, path: str, transform: Callable[[bytes], bytes | None]) -> bool:
        if path not in self.files:
            return False
        updated = transform(self.files[path])
        if updated is not None:
            self.files[path] = updated
        return True


async def _keep_nowhere(self: SourcesMiddleware, sources: Any) -> None:
    """The conversation's source registry is Postgres; an eval run's citations need only its own ledger."""
    return None


def keep_sources_in_the_run() -> None:
    """Turn the conversation source store off for this process (the eval has no database)."""
    SourcesMiddleware._keep = _keep_nowhere  # type: ignore[method-assign]


@dataclass
class EvalEnv:
    """What every case of a run shares."""

    owner_user_id: str
    model_spec: str
    credentials: ProviderCredentials
    #: The search tools for a case (the real server's, shared; or the dry run's canned one).
    tools_for_case: Callable[[EvalCase], list[BaseTool]]
    #: Dry run only: the chat model to use instead of building ``model_spec``.
    model_for_case: Callable[[EvalCase], Any] | None = None


def _interrupt_value(chunk: Any) -> Any:
    interrupts = chunk.get("__interrupt__") if isinstance(chunk, Mapping) else None
    if not interrupts:
        return None
    first = interrupts[0]
    return getattr(first, "value", first)


def _reply(payload: Mapping[str, Any], case: EvalCase, transcript: Transcript, used: set[int]) -> Any:
    """Answer one ``ask_user`` round and record it; returns the resume value."""
    depth_q = labels.depth_question("en")["question"]
    format_q = labels.format_question("en")["question"]
    plan_q = labels.plan_question("en")["question"]
    questions = [q for q in payload.get("questions") or [] if isinstance(q, Mapping)]
    texts = [str(q.get("question") or "") for q in questions]
    if not transcript.ask_rounds:
        transcript.asked_depth_and_format_first = depth_q in texts and format_q in texts
    transcript.ask_rounds.append(texts)
    answers = []
    for question, text in zip(questions, texts, strict=True):
        if text == depth_q:
            answers.append({"id": question["id"], "selected": [labels.depth_label(case.depth)]})
        elif text == format_q:
            answers.append({"id": question["id"], "selected": [labels.format_label(case.template)]})
        elif text == plan_q:
            transcript.plan_confirmed = True
            answers.append({"id": question["id"], "selected": ["Start"]})
        else:
            answers.append({"id": question["id"], "selected": [], "text": answer_for(text, case, used)})
    return resume_value(payload, decision="approve", value={"answers": answers})


def _record_card(transcript: Transcript, event: Mapping[str, Any]) -> None:
    """Keep what the card reports: stages, counters, depth and format, and the report tile's outcome."""
    value = event.get("value") if isinstance(event.get("value"), Mapping) else {}
    if event.get("name") == RESEARCH_PROGRESS_EVENT_TYPE:
        stage = str(value.get("stage") or "")
        if stage and (not transcript.stages or transcript.stages[-1] != stage):
            transcript.stages.append(stage)
        transcript.counters = dict(value.get("counters") or transcript.counters)
        transcript.limits = dict(value.get("limits") or transcript.limits)
        transcript.depth = value.get("depth") or transcript.depth
        transcript.template = value.get("template") or transcript.template
        transcript.blocked = int(value.get("blocked") or transcript.blocked)
        transcript.exhausted_by = value.get("exhaustedBy") or transcript.exhausted_by
        if stage == "failed":
            transcript.status = "failed"
    elif event.get("name") == RESEARCH_REPORT_EVENT_TYPE:
        transcript.status = str(value.get("status") or "done")
        transcript.report_path = value.get("documentPath")
        transcript.cited_count = int(value.get("citedCount") or 0)
        transcript.source_count = int(value.get("sourceCount") or 0)
        transcript.open_questions = [str(q) for q in value.get("openQuestions") or []]
        transcript.exhausted_by = value.get("exhaustedBy") or transcript.exhausted_by


async def _research_once(case: EvalCase, env: EvalEnv, transcript: Transcript, run_id: str) -> None:
    conversation_id = f"eval-conv-{uuid.uuid4().hex[:12]}"
    command = {"name": "research", "args": case.question}
    context = {
        "user_id": env.owner_user_id, "conversation_id": conversation_id, "run_id": run_id,
        "model_overrides": {"main": env.model_spec}, "command": command,
        "use_memory": False, "interactive": True, "locale": "en-US",
    }
    definition = AGENT_REGISTRY[RESEARCH_SLUG]
    facts = AgentFacts.for_run(definition.manifest.get("type"), context, web_search=True)
    invocation = resolve_invocation(command, facts, agent_slug=definition.slug)
    messages = apply_command([{"role": "user", "content": case.question}], invocation)
    run_config = {"configurable": {"thread_id": f"eval-thread-{uuid.uuid4().hex[:12]}"}}
    agent = definition.build(config={"context": context, "run_config": run_config})
    if env.model_for_case is not None:
        fake = env.model_for_case(case)
        agent._resolve_model = lambda _spec: fake  # dry run: the scripted model instead of the provider's
    files = MemoryFiles(env.owner_user_id, conversation_id)
    agent._conversation_files = files
    agent.checkpointer = MemorySaver()
    agent.attach_tools(env.tools_for_case(case))
    graph = agent.register_agent()

    used: set[int] = set()
    stream_input: Any = {"messages": messages}
    for _leg in range(MAX_LEGS):
        pending = None
        async for mode, chunk in graph.astream(stream_input, config=run_config, stream_mode=["updates", "custom"]):
            if mode == "custom" and isinstance(chunk, Mapping) and isinstance(chunk.get(CARD_EVENT_KEY), Mapping):
                _record_card(transcript, chunk[CARD_EVENT_KEY])
            elif mode == "updates":
                pending = _interrupt_value(chunk) or pending
        if pending is None or not is_ask_user_interrupt(pending):
            break
        stream_input = Command(resume=_reply(pending, case, transcript, used))

    state = await graph.aget_state(run_config)
    sequence = [str(call.get("name")) for message in (state.values or {}).get("messages") or []
                if isinstance(message, AIMessage) for call in message.tool_calls or []]
    transcript.tool_calls = dict(Counter(sequence))
    transcript.tool_call_total = len(sequence)
    session = research_session_for(context)
    if session is not None:
        transcript.sources = [{"id": s.id, "url": s.url, "tier": s.tier} for s in session.sources.values()]
        if transcript.status == "running":
            transcript.status = session.outcome or "failed"
        transcript.report_path = transcript.report_path or session.document_path
    if transcript.report_path and transcript.report_path in files.files:
        transcript.report = files.files[transcript.report_path].decode("utf-8", errors="replace")


async def run_case(case: EvalCase, env: EvalEnv, *, timeout: float = CASE_TIMEOUT_SECONDS) -> Transcript:
    """Research one case and return its transcript; a harness failure is recorded, never raised."""
    transcript = Transcript(case_id=case.id)
    run_id = f"eval-run-{uuid.uuid4().hex}"
    started = time.monotonic()
    try:
        with credentials_bound(env.credentials):
            await asyncio.wait_for(_research_once(case, env, transcript, run_id), timeout=timeout)
    except TimeoutError:
        transcript.status, transcript.error = "timeout", "TimeoutError"
    except Exception as exc:  # recorded per case: one broken research must not end the run
        transcript.status, transcript.error = "error", type(exc).__name__
        logger.warning("research_eval_case_failed", "An eval case failed in the harness",
                       case_id=case.id, error_type=type(exc).__name__)
    finally:
        forget_research_session(run_id)
    transcript.wall_seconds = round(time.monotonic() - started, 2)
    if transcript.status == "running":
        transcript.status = "failed"
    logger.info("research_eval_case_done", "Eval case researched", case_id=case.id, status=transcript.status,
                tool_calls=transcript.tool_call_total, seconds=transcript.wall_seconds)
    return transcript


__all__ = ["RESEARCH_SLUG", "EvalEnv", "MemoryFiles", "keep_sources_in_the_run", "run_case"]
