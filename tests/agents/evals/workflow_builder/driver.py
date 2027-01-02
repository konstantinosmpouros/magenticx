"""Drives an ordinary agent (Omni) through one eval case in-process: real agent, real tools, real store.

Import this only with the agents service on ``sys.path`` (``run_eval.py`` puts
it there first). One case is one ``/workflow`` turn, built the way the stream
route builds it (``router/inference.py``):

1. the run context the bridge would send (owner, a fresh conversation and run,
   ``build_workflows``, the model as the ``main`` slot override, the
   ``workflow`` command);
2. the turn's messages: the case's chat turns, then the request rewritten by
   the command (``resolve_invocation`` + ``apply_command``);
3. the agent from the registry, built on the eval's provider credentials, the
   fixture's fake MCP tools attached (listed by ``workflow_options``, never
   called), the fixture's agents and models in place of the bridge's answer, an
   in-memory checkpointer;
4. the compiled graph streamed with ``updates`` + ``custom``: card events are
   collected, an ``ask_user`` interrupt is answered from the case's script, the
   approval of the finished workflow with a yes and that of a step's test with a
   no, and the run resumed (``Command(resume=...)``, as ``/resume`` does), up to
   :data:`MAX_LEGS` legs.

There is no bridge: :class:`EvalBridge` answers for it. Nothing is published and
no step is run, so an eval sends and changes nothing: the user of an eval declines
every test.

The transcript keeps tool **names** and counts (from the final state's
messages), which files of the ``workflows`` skill it opened, how many replies it
wrote and how long, the tokens its model reported, the questions and scripted answers, the card's outcome and the
final draft read back from the store. No prompt, model text or tool result is
kept or logged.
"""
from __future__ import annotations

import asyncio
import time
import uuid
from collections import Counter
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command

from core.logging import get_logger
from evals.workflow_builder.cases import EvalCase, OwnerFixture, answer_for
from evals.workflow_builder.grader import Transcript, Usage
from harness.agui.cards import CARD_EVENT_KEY
from harness.agui.events import WORKFLOW_BUILD_EVENT_TYPE, WORKFLOW_DRAFT_EVENT_TYPE
from harness.commands import AgentFacts, apply_command, resolve_invocation
from harness.models.credentials import ProviderCredentials, credentials_bound
from harness.tools.ask_user import is_ask_user_interrupt, resume_value
from harness.tools.conversations.client import ConversationCallError
from harness.tools.workflow_builder.names import FINISH_TOOL_NAME, TEST_TOOL_NAME
from harness.tools.workflow_builder.options import OwnerCatalog
from harness.tools.workflow_builder.session import WorkflowBuilds
from harness.workflows.store import WorkflowStore
from utils.agents import AGENT_REGISTRY
from utils.mcp_sessions import META_FULL_NAME, META_KEY, META_RULE, META_SERVER, RULE_GUARDED

logger = get_logger(__name__)

#: Any deep agent builds workflows; this is the one people talk to most.
AGENT_SLUG = "omni-agent-v1"
#: A good build asks once or twice, then for the approval; more rounds than this and the case is over.
MAX_LEGS = 8
#: A case that runs longer than this is recorded as ``timeout`` (a build is limited in calls, not in time).
CASE_TIMEOUT_SECONDS = 420.0


@dataclass
class FakeMcpTool:
    """One of the fixture's MCP tools, shaped like a live one for ``attach_tools`` (never called)."""

    name: str
    description: str
    args_schema: dict[str, Any]
    metadata: dict[str, Any] = field(default_factory=dict)


#: The user's words when a test is declined, and the result the agent reads then
#: (LangChain's own text for a declined call).
_NO_TEST = "No test now, go on without it."
_DECLINED = f"User rejected the tool call for `{TEST_TOOL_NAME}` with reason: {_NO_TEST}"
#: Where the skill that teaches workflows is, for the agent.
_SKILL_ROOT = "/platform_skills/workflows/"


class EvalBridge:
    """The bridge's part of a build, as far as an eval needs it."""

    def __init__(self, owner: OwnerFixture) -> None:
        self.tools = {tool.full_name for tool in owner.mcp_tools}

    async def post(self, action: str, body: Mapping[str, Any], **_options: Any) -> dict[str, Any]:
        """A workflow passes its check when its tools have their full names, and is taken as live;
        every test is declined, also one that would not have asked: the agent reads the same either way."""
        if action == "workflow-check":
            return {"needs": [], "issues": [
                {"nodeId": node["id"], "path": f"nodes[{index}].config.tool.name", "severity": "error",
                 "message": f"'{name}' is not a tool of one of the user's connectors."}
                for index, node in enumerate(body["spec"]["nodes"]) if node["kind"] == "tool" and node["config"]["tool"]["source"] == "mcp"
                and (name := node["config"]["tool"]["name"]) not in self.tools]}
        if action == "workflow-publish":
            return {"live": True, "liveVersionNo": 1, "nextRuns": [], "needs": []}
        raise ConversationCallError(_DECLINED, status=409)


def _approval_reply(pending: Any) -> Any:
    """The resume value of an approval, or None when it is not one: yes to the workflow, no to a test."""
    requests = pending.get("action_requests") if isinstance(pending, Mapping) else None
    if not requests:
        return None
    return {"decisions": [
        {"type": "approve"} if request["name"] == FINISH_TOOL_NAME else {"type": "reject", "message": _NO_TEST}
        for request in requests
    ]}


@dataclass
class EvalEnv:
    """What every case of a run shares."""

    owner_user_id: str
    model_spec: str
    credentials: ProviderCredentials
    owner: OwnerFixture
    store: WorkflowStore
    #: Dry run only: the chat model to use instead of building ``model_spec`` (per case).
    model_for_case: Callable[[str], Any] | None = None

    async def owned(self) -> OwnerCatalog:
        """What the bridge would answer about the owner's agents and models."""
        specs = list(dict.fromkeys([self.model_spec, *self.owner.models]))
        return OwnerCatalog.model_validate({
            "agents": [agent.model_dump() for agent in self.owner.agents],
            "models": [{"spec": spec, "name": spec, "provider": spec.split(":", 1)[0],
                        "default": spec == self.model_spec} for spec in specs],
        })

    def mcp_tools(self) -> list[FakeMcpTool]:
        """The fixture's MCP tools as a run has them: with the server's own name, and the
        connector's before it only when two connectors have that name."""
        served = Counter(tool.name for tool in self.owner.mcp_tools)
        return [
            FakeMcpTool(name=tool.name if served[tool.name] == 1 else tool.full_name, description=tool.description,
                        args_schema=dict(tool.input_schema),
                        metadata={META_KEY: f"{tool.server}/{tool.name}", META_FULL_NAME: tool.full_name,
                                  META_SERVER: tool.server, **({META_RULE: RULE_GUARDED} if tool.always_asks else {})})
            for tool in self.owner.mcp_tools
        ]


def _payload_messages(case: EvalCase) -> list[dict[str, Any]]:
    turns = [{"role": turn.role, "content": turn.content} for turn in case.chat_context]
    return [*turns, {"role": "user", "content": case.request}]


def _tool_calls(messages: list[Any]) -> tuple[list[str], int]:
    """Tool names in call order and the count of distinct calls (by id), from the run's messages."""
    sequence: list[str] = []
    seen: set[str] = set()
    for message in messages:
        if not isinstance(message, AIMessage):
            continue
        for call in message.tool_calls or []:
            call_id = str(call.get("id") or uuid.uuid4())
            if call_id in seen:
                continue
            seen.add(call_id)
            sequence.append(str(call.get("name")))
    return sequence, len(seen)


def _skill_files(messages: list[Any]) -> list[str]:
    """The files of the workflows skill the agent opened, in order, each once."""
    paths = [str(value) for message in messages if isinstance(message, AIMessage) for call in message.tool_calls or []
             if call["name"] == "read_file" for value in call["args"].values()]
    return list(dict.fromkeys(path.split(_SKILL_ROOT, 1)[1] for path in paths if _SKILL_ROOT in path))


def _usage(messages: list[Any]) -> Usage | None:
    """The tokens of the agent's model calls, or None when the model reports none. ``cached`` are part of ``input``."""
    reported = [message.usage_metadata for message in messages if isinstance(message, AIMessage) and message.usage_metadata]
    if not reported:
        return None
    return Usage(
        input=sum(usage.get("input_tokens") or 0 for usage in reported),
        output=sum(usage.get("output_tokens") or 0 for usage in reported),
        cached=sum((usage.get("input_token_details") or {}).get("cache_read") or 0 for usage in reported),
    )


def _interrupt_value(chunk: Any) -> Any:
    interrupts = chunk.get("__interrupt__") if isinstance(chunk, Mapping) else None
    if not interrupts:
        return None
    first = interrupts[0]
    return getattr(first, "value", first)


def _scripted_reply(payload: Mapping[str, Any], case: EvalCase, used: set[int]) -> tuple[list[str], list[str | None], Any]:
    """The questions, the answers given, and the resume value for one ``ask_user`` round."""
    questions = [q for q in payload.get("questions") or [] if isinstance(q, Mapping)]
    texts = [str(q.get("question") or "") for q in questions]
    given = [answer_for(text, case, used) for text in texts]
    answers = [{"id": q["id"], "selected": [], "text": answer} for q, answer in zip(questions, given, strict=False) if answer]
    decision = "approve" if answers else "reject"
    return texts, given, resume_value(payload, decision=decision, value={"answers": answers})


async def _build_once(case: EvalCase, env: EvalEnv, transcript: Transcript, run_id: str) -> None:
    conversation_id = f"eval-conv-{uuid.uuid4().hex[:12]}"
    command = {"name": "workflow", "args": case.request}
    context = {
        "user_id": env.owner_user_id,
        "conversation_id": conversation_id,
        "run_id": run_id,
        "build_workflows": True,
        "model_overrides": {"main": env.model_spec},
        "command": command,
        "use_memory": False,
    }
    definition = AGENT_REGISTRY[AGENT_SLUG]
    invocation = resolve_invocation(command, AgentFacts.for_run(definition.manifest.get("type"), context),
                                    agent_slug=definition.slug)
    messages = apply_command(_payload_messages(case), invocation)
    run_config = {"configurable": {"thread_id": f"eval-thread-{uuid.uuid4().hex[:12]}"}}
    agent = definition.build(config={"context": context, "run_config": run_config})
    if env.model_for_case is not None:
        fake = env.model_for_case(case.id)
        agent._resolve_model = lambda _spec: fake  # dry run: the scripted model instead of the provider's
    agent.checkpointer = MemorySaver()
    agent.attach_tools(env.mcp_tools())
    builds = agent.workflow_builds
    builds.store, builds.options.owned, builds.options.caller = env.store, env.owned, EvalBridge(env.owner)
    agent.agent = agent.register_agent()
    graph = agent.compiled

    used: set[int] = set()
    stream_input: Any = {"messages": messages}
    for _leg in range(MAX_LEGS):
        pending = None
        async for mode, chunk in graph.astream(stream_input, config=agent.run_config, stream_mode=["updates", "custom"]):
            if mode == "custom" and isinstance(chunk, Mapping) and isinstance(chunk.get(CARD_EVENT_KEY), Mapping):
                _record_card(transcript, chunk[CARD_EVENT_KEY])
            elif mode == "updates":
                pending = _interrupt_value(chunk) or pending
        approved = _approval_reply(pending)
        if approved is not None:
            stream_input = Command(resume=approved)
            continue
        if pending is None or not is_ask_user_interrupt(pending):
            break
        texts, given, resume = _scripted_reply(pending, case, used)
        transcript.ask_rounds.append(texts)
        transcript.answers_given.append(given)
        stream_input = Command(resume=resume)

    state = await graph.aget_state(agent.run_config)
    messages = list((state.values or {}).get("messages") or [])
    sequence, total = _tool_calls(messages)
    transcript.skill_files, transcript.usage = _skill_files(messages), _usage(messages)
    replies = [message.text for message in messages if isinstance(message, AIMessage) and not message.tool_calls and message.text]
    transcript.replies, transcript.reply_chars = len(replies), sum(map(len, replies))
    transcript.tool_sequence = sequence
    transcript.tool_calls = dict(Counter(sequence))
    transcript.tool_call_total = total
    transcript.workflow_id = transcript.workflow_id or builds.build.workflow_id
    if transcript.status == "running":
        transcript.status = builds.build.outcome or "answered"
    if transcript.workflow_id:
        row = await env.store.get(env.owner_user_id, transcript.workflow_id)
        transcript.draft = WorkflowBuilds.draft_of(row) if row is not None else None


def _record_card(transcript: Transcript, event: Mapping[str, Any]) -> None:
    """Keep what the card reports: stages, and the draft tile's outcome (never its configs)."""
    value = event.get("value") if isinstance(event.get("value"), Mapping) else {}
    if event.get("name") == WORKFLOW_BUILD_EVENT_TYPE:
        stage = str(value.get("stage") or "")
        if stage and (not transcript.stages or transcript.stages[-1] != stage):
            transcript.stages.append(stage)
        if stage == "failed" and transcript.status == "running":
            transcript.status = "failed"
    elif event.get("name") == WORKFLOW_DRAFT_EVENT_TYPE:
        transcript.status = str(value.get("status") or "done")
        transcript.workflow_id = value.get("workflowId")
        transcript.card_issue_count = len(value.get("issues") or [])
        transcript.assumptions = [str(a) for a in value.get("assumptions") or []]
        transcript.summary = str(value.get("summary") or "")


async def run_case(case: EvalCase, env: EvalEnv, *, timeout: float = CASE_TIMEOUT_SECONDS) -> Transcript:
    """Build one case and return its transcript; a harness failure is recorded, never raised."""
    transcript = Transcript(case_id=case.id, category=case.category, status="running")
    run_id = f"eval-run-{uuid.uuid4().hex}"
    started = time.monotonic()
    try:
        with credentials_bound(env.credentials):
            await asyncio.wait_for(_build_once(case, env, transcript, run_id), timeout=timeout)
    except TimeoutError:
        transcript.status, transcript.error = "timeout", "TimeoutError"
    except Exception as exc:  # recorded per case: one broken build must not end the run
        transcript.status, transcript.error = "error", type(exc).__name__
        logger.warning("workflow_eval_case_failed", "An eval case failed in the harness",
                       case_id=case.id, error_type=type(exc).__name__)
    transcript.wall_seconds = round(time.monotonic() - started, 2)
    if transcript.status == "running":
        transcript.status = "failed"
    logger.info("workflow_eval_case_done", "Eval case built", case_id=case.id, status=transcript.status,
                tool_calls=transcript.tool_call_total, ask_rounds=len(transcript.ask_rounds),
                seconds=transcript.wall_seconds)
    return transcript


__all__ = ["AGENT_SLUG", "EvalBridge", "EvalEnv", "FakeMcpTool", "run_case"]
