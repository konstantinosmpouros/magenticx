"""Run a compiled workflow as an AG-UI SSE stream — fresh or resumed.

Two phases, so HTTP errors are real status codes and not frames in a stream
that already said 200:

1. :func:`prepare_run` checks everything that can be refused up front — the
   inputs against the spec (a fresh run), or that the thread is paused on an
   approval (a resume) — and loads the variables the previous run kept.
2. :meth:`PreparedRun.stream` runs the graph and yields frames::

       RUN_STARTED                      (envelope: run-level)
       CUSTOM workflow.run              {workflowId, versionNo, resumed}
       … every node's bracket …         (envelope: that node execution)
       CUSTOM CHECKPOINT_COMMITTED      {thread_id, checkpoint_id}
       RUN_FINISHED  result {status: "completed", output}
     or, paused on an approval: the node's CUSTOM HITL_INTERRUPT, then
       CUSTOM CHECKPOINT_COMMITTED and the stream ends (no RUN_FINISHED — the
       interrupt is that leg's terminal frame, as the bridge expects)
     or
       RUN_ERROR     {message, code}    (node_failed | step_limit | run_failed)

While a node is busy, an SSE comment (``: keep-alive``) goes out every
:data:`KEEPALIVE_SECONDS`, so the bridge's read timeout never fires on a slow
fetch or tool. The graph runs in its own task: when the client disconnects,
Starlette cancels this generator and the ``finally`` cancels the graph task —
a closed connection stops the run.

Carry-over between runs: when a run completes, the current value of every
variable named in the ``keep`` of an ``end`` step that ran in it is saved
(union when several ran); the next fresh run starts with those values (see
:func:`~harness.workflows.state.initial_state`). A failed or paused run saves
nothing, so the previous values stay in place.

Test runs (plan 50 §3.4, ``mode="test"``) run a draft snapshot: they read the
kept variables like any run but **never save them**, and they carry the
workflow's pinned outputs in their config (``workflow_pins``), which only the
node wrapper of a test run honours. A test run entered at a step starts from a
``seed`` state (a forked checkpoint, or upstream data — see
:mod:`harness.workflows.testrun`) instead of the trigger's fresh one.
"""
from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

from langgraph.errors import GraphRecursionError
from langgraph.types import Command

from core.logging import get_logger
from harness.agui.emitter import encode
from harness.observability import trace_run_config
from harness.workflows.compiler import CompiledWorkflow
from harness.workflows.errors import WorkflowNodeError
from harness.workflows.events import WorkflowEmitter, WorkflowEnvelope
from harness.workflows.nodes.agent_step import AGENT_APPROVAL_INTERRUPT_TYPE
from harness.workflows.nodes.approval import APPROVAL_INTERRUPT_TYPE
from harness.workflows.spec import END_KIND, WorkflowSpec
from harness.workflows.state import coerce_inputs, initial_state

logger = get_logger(__name__)

KEEPALIVE_SECONDS = 15.0
KEEPALIVE_FRAME = b": keep-alive\n\n"
#: Producer → stream queue markers.
_CHUNK, _DONE, _FAILED = "chunk", "done", "failed"
#: How long a cancelled graph task is given to unwind.
_CANCEL_GRACE_SECONDS = 5.0


class PersistedStateStore(Protocol):
    """What the runner needs from the store (``WorkflowStore`` satisfies it)."""

    async def load_persisted(self, owner_user_id: str, workflow_id: str) -> dict[str, Any]: ...

    async def save_persisted(self, owner_user_id: str, workflow_id: str, values: dict[str, Any]) -> None: ...


class RunRefused(Exception):
    """The run cannot start. ``status`` is the HTTP status the router answers;
    ``code`` (when set) the client's key and ``node_ids`` the steps it is about."""

    def __init__(
        self,
        status: int,
        message: str,
        errors: list[str] | None = None,
        *,
        code: str | None = None,
        node_ids: list[str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.message = message
        self.errors = errors or []
        self.code = code
        self.node_ids = node_ids or []

    def detail(self) -> dict[str, Any]:
        """The 4xx body's ``detail``."""
        body: dict[str, Any] = {"message": self.message, "errors": self.errors}
        if self.code is not None:
            body["code"] = self.code
            body["nodeIds"] = self.node_ids
        return body


@dataclass(frozen=True)
class RunTrigger:
    """How a run was started: ``manual`` ("Run now"), ``schedule`` (a bridge
    scheduler fire) or ``workflow`` (another workflow's run finished, plan 50
    R9 — ``source`` is that run: ``{workflowId, runId, status, output}``), and
    when (ISO 8601, UTC; ``None`` = not stated). The trigger node reports them
    in its output."""

    kind: str = "manual"
    fired_at: str | None = None
    source: Mapping[str, Any] | None = None


@dataclass(frozen=True)
class ResumeDecision:
    """A person's answer to an ``approval`` pause."""

    decision: str
    comment: str | None = None


@dataclass
class PreparedRun:
    """A run that passed every up-front check; :meth:`stream` executes it."""

    compiled: CompiledWorkflow
    run_id: str
    thread_id: str
    owner_user_id: str
    workflow_id: str
    version_no: int | None
    stream_input: Any
    resumed: bool
    store: PersistedStateStore | None
    config: dict[str, Any] = field(default_factory=dict)
    mode: str = "live"
    snapshot_id: str | None = None
    start_at: str | None = None
    stop_at: str | None = None

    async def stream(self) -> AsyncIterator[bytes]:
        """Execute the graph and yield its AG-UI frames (see the module docstring)."""
        emitter = WorkflowEmitter(WorkflowEnvelope(run_id=self.run_id))
        graph = self.compiled.graph
        yield encode(emitter.run_start(self.thread_id, self.run_id))
        yield encode(emitter.run_info(
            workflow_id=self.workflow_id, version_no=self.version_no, resumed=self.resumed, mode=self.mode,
            snapshot_id=self.snapshot_id, start_at=self.start_at, stop_at=self.stop_at,
        ))
        log = logger.bind(workflow_id=self.workflow_id, version_no=self.version_no, run_id=self.run_id, mode=self.mode)
        log.info("workflow_run_started", "Workflow run started", resumed=self.resumed)
        queue: asyncio.Queue = asyncio.Queue(maxsize=256)

        async def produce() -> None:
            try:
                async for chunk in graph.astream(self.stream_input, config=self.config, stream_mode="custom"):
                    await queue.put((_CHUNK, chunk))
            except Exception as exc:
                await queue.put((_FAILED, exc))
                return
            await queue.put((_DONE, None))

        task = asyncio.create_task(produce(), name=f"workflow-run-{self.run_id}")
        try:
            while True:
                try:
                    kind, item = await asyncio.wait_for(queue.get(), KEEPALIVE_SECONDS)
                except TimeoutError:
                    yield KEEPALIVE_FRAME
                    continue
                if kind == _FAILED:
                    raise item
                if kind == _DONE:
                    break
                if isinstance(item, bytes):
                    yield item
                elif isinstance(item, str):
                    yield item.encode("utf-8")
            snapshot = await graph.aget_state(self.config)
            checkpoint_id = ((snapshot.config or {}).get("configurable") or {}).get("checkpoint_id")
            yield encode(emitter.checkpoint_committed(thread_id=self.thread_id, checkpoint_id=checkpoint_id))
            if list(snapshot.interrupts or []):
                log.info("workflow_run_paused", "Workflow run paused for approval")
                return
            values = snapshot.values or {}
            await self._persist(values)
            log.info("workflow_run_completed", "Workflow run completed")
            yield encode(emitter.run_finished(
                self.thread_id, self.run_id, {"status": "completed", "output": _final_output(values)}
            ))
        except asyncio.CancelledError:
            log.info("workflow_run_cancelled", "Workflow run cancelled")
            raise
        except WorkflowNodeError as exc:
            log.info("workflow_run_failed", "Workflow run failed in a node", node_id=exc.node_id, error_code=exc.code)
            yield encode(emitter.run_error(str(exc), "node_failed"))
        except GraphRecursionError:
            log.warning("workflow_run_step_limit", "Workflow run hit its step limit")
            yield encode(emitter.run_error("The workflow exceeded its step limit.", "step_limit"))
        except Exception as exc:
            # Anything else is our bug or an infrastructure failure (the
            # checkpointer, the store); the owner sees a generic message and the
            # log has the traceback — never node data.
            log.error("workflow_run_error", "Workflow run failed", exc_info=True, exception_type=type(exc).__name__)
            yield encode(emitter.run_error("The workflow could not complete this run.", "run_failed"))
        finally:
            if not task.done():
                # Client gone (or the stream closed early): stop the graph.
                task.cancel()
                await asyncio.wait({task}, timeout=_CANCEL_GRACE_SECONDS)

    async def _persist(self, values: Mapping[str, Any]) -> None:
        """Save the variables the completed run's ``end`` step(s) keep — never
        for a test run, which must not change what the next live run starts with."""
        if self.mode == "test":
            return
        kept = kept_values(self.compiled.spec, values)
        if kept and self.store is not None:
            await self.store.save_persisted(self.owner_user_id, self.workflow_id, kept)


def kept_values(spec: WorkflowSpec, values: Mapping[str, Any]) -> dict[str, Any]:
    """``{name: current value}`` for every variable kept by an ``end`` step that
    ran in this run (each run has its own thread, so a node record in
    ``nodes`` means it ran in this run). A kept variable never written is
    saved as ``null`` — the next run starts with exactly what this one ended on.
    """
    records = values.get("nodes") or {}
    current = values.get("vars") or {}
    names: dict[str, None] = {}
    for node in spec.nodes:
        if node.kind == END_KIND and node.id in records:
            names.update(dict.fromkeys(node.config.get("keep") or []))
    return {name: current.get(name) for name in names}


def _final_output(values: Mapping[str, Any]) -> Any:
    """The output of the run's last executed node (an ``end`` node's result)."""
    last = (values.get("trace") or {}).get("last")
    if not last:
        return None
    node_id = str(last).split("#", 1)[0]
    return ((values.get("nodes") or {}).get(node_id) or {}).get("output")


#: Interrupt types a resume answers: an Approval step, and an agent step
#: waiting on its agent's approval gate.
_APPROVAL_TYPES = frozenset({APPROVAL_INTERRUPT_TYPE, AGENT_APPROVAL_INTERRUPT_TYPE})


def _pending_approval(snapshot: Any) -> Any | None:
    """The approval interrupt the thread is paused on, if any."""
    for item in list(getattr(snapshot, "interrupts", None) or []):
        value = getattr(item, "value", None)
        if isinstance(value, dict) and value.get("type") in _APPROVAL_TYPES:
            return item
    return None


def _answer(resume: ResumeDecision, pending: Any) -> dict[str, Any]:
    """The value the paused node's ``interrupt`` returns.

    An agent step's answer also names the agent interrupts it answers (from
    the pause it was given for), so the step — re-run from the top on resume —
    can tell this answer from the earlier ones LangGraph replays to it.
    """
    answer: dict[str, Any] = {"decision": resume.decision, "comment": resume.comment}
    value = getattr(pending, "value", None)
    if isinstance(value, dict) and value.get("type") == AGENT_APPROVAL_INTERRUPT_TYPE:
        ids = value.get("agentInterruptIds")
        answer["agentInterruptIds"] = [str(item) for item in ids] if isinstance(ids, list) else []
    return answer


async def prepare_run(
    compiled: CompiledWorkflow,
    *,
    run_id: str,
    thread_id: str,
    owner_user_id: str,
    workflow_id: str,
    version_no: int | None,
    inputs: Mapping[str, Any] | None,
    resume: ResumeDecision | None,
    store: PersistedStateStore | None,
    trigger: RunTrigger | None = None,
    mode: str = "live",
    pins: Mapping[str, Any] | None = None,
    agent_steps: Mapping[str, Any] | None = None,
    snapshot_id: str | None = None,
    start_at: str | None = None,
    stop_at: str | None = None,
    seed: Mapping[str, Any] | None = None,
) -> PreparedRun:
    """Check a run can start and build its graph input. Raises :class:`RunRefused`.

    A fresh run's inputs are the request's, validated against the declared
    inputs; any input the request leaves out takes its default. A scheduled
    fire sends none, so it runs on the defaults alone.

    A test run (``mode="test"``) carries ``pins`` in its config; one entered
    at a step passes its whole first state as ``seed`` (inputs included, built
    and checked by the caller), which is written to the fresh thread as its
    first checkpoint. ``pins`` are dropped for a live run whatever the caller
    passed.
    """
    trigger = trigger or RunTrigger()
    test = mode == "test"
    config: dict[str, Any] = {
        "configurable": {
            "thread_id": thread_id,
            "workflow_run_id": run_id,
            "owner_user_id": owner_user_id,
            "workflow_id": workflow_id,
            "version_no": version_no,
            "trigger_kind": trigger.kind,
            "fired_at": trigger.fired_at,
            "workflow_mode": "test" if test else "live",
            "workflow_pins": dict(pins or {}) if test else {},
            "snapshot_id": snapshot_id,
            # The bridge's resolution of the agent steps for this owner (no keys).
            "workflow_agent_steps": dict(agent_steps or {}),
            "workflow_trigger_source": dict(trigger.source) if trigger.source is not None else None,
        },
        "recursion_limit": compiled.recursion_limit,
    }
    # Langfuse (when on): one session per run, so a run and its resume after an
    # approval sit together; the workflow and how it fired are tags. The llm
    # and tool nodes inherit the handler through the run's config.
    config = dict(trace_run_config(
        config,
        kind="workflow",
        name="workflow",
        session_id=run_id,
        user_id=owner_user_id,
        tags=(f"workflow:{workflow_id}", f"trigger:{trigger.kind}", f"mode:{'test' if test else 'live'}"),
    ))
    if resume is not None:
        snapshot = await compiled.graph.aget_state(config)
        pending = _pending_approval(snapshot)
        if pending is None:
            raise RunRefused(409, "The run is not waiting for an approval.")
        answer = _answer(resume, pending)
        interrupt_id = getattr(pending, "id", None)
        # Keyed by interrupt id, so the answer can only ever reach this pause.
        command = Command(resume={interrupt_id: answer} if interrupt_id else answer)
        stream_input: Any = command
    else:
        # A fresh run needs a fresh thread: on a used one, LangGraph would merge
        # the new input into the old run's state (execution counts included).
        existing = await compiled.graph.aget_state(config)
        if getattr(existing, "values", None) or getattr(existing, "next", None):
            raise RunRefused(409, "This thread already holds a run; start a new run on a new thread.")
    if resume is None and seed is not None:
        stream_input = dict(seed)
    elif resume is None:
        values, errors = coerce_inputs(compiled.spec, inputs or {})
        if errors:
            raise RunRefused(422, "The run inputs are invalid.", errors)
        persisted: dict[str, Any] = {}
        if store is not None and compiled.spec.kept_variables():
            persisted = await store.load_persisted(owner_user_id, workflow_id)
        stream_input = initial_state(compiled.spec, values, persisted)
    return PreparedRun(
        compiled=compiled,
        run_id=run_id,
        thread_id=thread_id,
        owner_user_id=owner_user_id,
        workflow_id=workflow_id,
        version_no=version_no,
        stream_input=stream_input,
        resumed=resume is not None,
        store=store,
        config=config,
        mode="test" if test else "live",
        snapshot_id=snapshot_id,
        start_at=start_at,
        stop_at=stop_at,
    )


__all__ = [
    "PersistedStateStore",
    "PreparedRun",
    "ResumeDecision",
    "RunRefused",
    "RunTrigger",
    "kept_values",
    "prepare_run",
]
