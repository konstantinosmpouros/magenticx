"""``WorkflowNode`` — the abstract node every kind in the catalogue extends.

A node kind is a class: catalogue metadata (``kind``, ``label``, ``group``,
``description``), a Pydantic ``Config`` (its JSON Schema is the builder's form),
the branch names it can produce, and one coroutine, :meth:`run`. Everything
else — templating, typing the resolved config, counting executions, variable
writes and the AG-UI stream — is done here, by :meth:`__call__`, which is what
the compiler registers as the LangGraph node. Subclasses never emit the
bracket events themselves, so no kind can forget one or get the order wrong.

Every execution streams, in this order (all carrying the run envelope)::

    STEP_STARTED (stepName = node id)
    CUSTOM workflow.node_input   {config: <resolved config>|null, iteration}
    … the node's own events (tool calls, text — via ctx.emitter) …
    CUSTOM workflow.node_output  {output, branch, durationMs, error: null}
    STATE_DELTA                  (JSON Patch of the node's variable writes —
                                  ``[]`` for every kind but ``set``)
    STEP_FINISHED

A failure still closes its bracket — ``node_output`` with ``error`` and
``output: null``, then ``STEP_FINISHED`` (no ``STATE_DELTA``: nothing was
written) — and then fails the run with :class:`WorkflowNodeError`. A node that
pauses on a LangGraph ``interrupt`` (``approval``) emits ``HITL_INTERRUPT`` and
leaves its step open; on resume the same execution (same ``executionId``) is
re-run from the top, as LangGraph re-runs an interrupted node.

Step run settings (``NodeSpec.settings``, plan 50 §3.5) are applied here, around
:meth:`run`, so no kind implements them itself:

* **timeout** — ``run()`` is cancelled after the step's limit (plus the kind's
  :attr:`timeout_grace_seconds`, so a kind that enforces the limit itself
  reports its own error first) and fails with code ``timeout``.
* **retry** — a failed ``run()`` is tried again, up to ``max_attempts`` tries,
  ``backoff_seconds`` apart; each failed try that will be retried streams
  ``workflow.node_retry``, and ``node_output`` carries the ``attempt`` that
  produced it. Rendering and config errors are not retried (they would fail
  the same way), nor is LangGraph control flow (an interrupt is never a
  failure).
* **on_error** — ``stop`` fails the run (above); ``continue`` records the error,
  passes ``null`` on and the run goes on; ``error_path`` records the error and
  takes the step's extra ``error`` branch. Either way the node's record carries
  ``error`` (``{{nodes.<id>.error.message}}``) and ``node_output`` says
  ``handled``.
* **disabled** — the step is not run: its bracket is ``node_input``
  ``{config: null, skipped: true}`` → ``node_output`` ``{skipped: true}`` →
  ``STATE_DELTA []`` → ``STEP_FINISHED``, and its output is the input it
  received (:func:`~harness.workflows.context.received_input`).

Pinned outputs (plan 50 §3.4, R7) are honoured **only in a test run**
(``RunInfo.mode == "test"``): a step with a pin is not run — its bracket is
``node_input`` ``{config: null, pinned: true}`` → ``node_output`` ``{output:
<the pin>, pinned: true}`` → ``STATE_DELTA []`` → ``STEP_FINISHED`` and its
record holds the pin as its output. A live run never loads pins, so it can
never use one. Only kinds that do not branch take a pin (a pin is an output,
not a branch choice: :meth:`WorkflowNode.pinnable`); a turned-off step stays
turned off.
"""
from __future__ import annotations

import asyncio
import time
from abc import ABC, abstractmethod
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, ClassVar

from langchain_core.runnables import RunnableConfig
from langgraph.config import get_stream_writer
from langgraph.errors import GraphBubbleUp, GraphInterrupt
from pydantic import BaseModel, ConfigDict, ValidationError, model_validator

from core.logging import get_logger
from harness.agui.emitter import send
from harness.workflows.context import received_input
from harness.workflows.errors import NodeExecutionError, TemplateError, WorkflowNodeError
from harness.workflows.events import APPROVAL_INTERRUPT_SOURCE, WorkflowEmitter, WorkflowEnvelope
from harness.workflows.output_shape import JsonSchema, closed_object
from harness.workflows.rules import Rule
from harness.workflows.spec import ERROR_BRANCH, NodeSettings, NodeSpec, WorkflowSpec
from harness.workflows.state import variable_values, variables_patch
from harness.workflows.templating import BASE_ROOTS, Reference, find_references, parse_path, render

logger = get_logger(__name__)

#: Engine-owned state keys a node may write through ``NodeResult.engine_update``.
#: Variables go through ``vars_update``; nothing else is writable.
ENGINE_UPDATE_KEYS = frozenset({"conversations"})

#: ``on_error`` choices by kind family: a step that does not branch may also
#: ``continue``; a branching one may not (with no branch taken, its path would
#: silently end).
ALL_ON_ERROR: tuple[str, ...] = ("stop", "continue", "error_path")
BRANCHING_ON_ERROR: tuple[str, ...] = ("stop", "error_path")
STOP_ONLY: tuple[str, ...] = ("stop",)


class NodeConfig(BaseModel):
    """The base of every node kind's config: unknown keys are refused.

    There are no common fields. A node's result is always in state as
    ``nodes.<id>.output``; variables are written only by ``set`` steps.
    """

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _drop_legacy_assign(cls, data: Any) -> Any:
        # Specs saved before variables were implicit carry an ``assign`` block
        # on any node; it is no longer read (``WorkflowSpec`` drops it too).
        if isinstance(data, dict) and "assign" in data:
            data = {key: value for key, value in data.items() if key != "assign"}
        return data


@dataclass
class NodeResult:
    """What :meth:`WorkflowNode.run` returns.

    ``output`` becomes ``nodes.<id>.output``; ``vars_update`` overwrites the
    variables it names (only ``set`` returns one); ``branch`` picks the
    outgoing edge of a branching kind. ``engine_update`` writes engine-owned
    keys (only :data:`ENGINE_UPDATE_KEYS` — ``llm``'s conversation turn) through
    their own reducers; it is not a variable write, so it is not part of
    ``STATE_DELTA``.
    """

    output: Any = None
    vars_update: dict[str, Any] = field(default_factory=dict)
    branch: str | None = None
    engine_update: dict[str, Any] = field(default_factory=dict)


@dataclass
class RunInfo:
    """Run-wide identity a node may need, read from the LangGraph config.

    ``trigger_kind`` is how the run was started (``manual`` — "Run now" — or
    ``schedule`` — a bridge scheduler fire) and ``fired_at`` when (ISO 8601,
    UTC); the trigger nodes report them. ``fired_at`` is ``None`` when the
    caller did not say. ``mode`` is ``live`` or ``test``; ``pins`` the test
    run's pinned outputs (``{node_id: output}``), always empty in a live run —
    the node wrapper also checks the mode, so a pin can never reach a live run.
    """

    run_id: str
    thread_id: str
    owner_user_id: str
    workflow_id: str
    version_no: int | None
    trigger_kind: str = "manual"
    fired_at: str | None = None
    mode: str = "live"
    pins: Mapping[str, Any] = field(default_factory=dict)
    #: The bridge's resolution of the spec's ``agent`` steps for this owner
    #: (``{agent_id: {slug, kind, name, tool_config, model_overrides}}``).
    agent_steps: Mapping[str, Any] = field(default_factory=dict)
    #: A ``trigger.workflow`` fire's source run (``{workflowId, runId, status,
    #: output}``); ``None`` for every other start.
    trigger_source: Mapping[str, Any] | None = None

    @property
    def is_test(self) -> bool:
        return self.mode == "test"

    @classmethod
    def from_config(cls, config: RunnableConfig | None) -> RunInfo:
        configurable = (config or {}).get("configurable") or {}
        mode = "test" if configurable.get("workflow_mode") == "test" else "live"
        pins = configurable.get("workflow_pins") if mode == "test" else None
        agent_steps = configurable.get("workflow_agent_steps")
        source = configurable.get("workflow_trigger_source")
        return cls(
            run_id=str(configurable.get("workflow_run_id") or ""),
            thread_id=str(configurable.get("thread_id") or ""),
            owner_user_id=str(configurable.get("owner_user_id") or ""),
            workflow_id=str(configurable.get("workflow_id") or ""),
            version_no=configurable.get("version_no"),
            trigger_kind=str(configurable.get("trigger_kind") or "manual"),
            fired_at=configurable.get("fired_at") or None,
            mode=mode,
            pins=pins if isinstance(pins, Mapping) else {},
            agent_steps=agent_steps if isinstance(agent_steps, Mapping) else {},
            trigger_source=source if isinstance(source, Mapping) else None,
        )


@dataclass
class NodeContext:
    """Everything one execution of a node gets besides the state."""

    node_id: str
    execution_id: str
    iteration: int
    parent_execution_id: str | None
    run: RunInfo
    config: Any
    scope: Mapping[str, Any]
    emitter: WorkflowEmitter
    writer: Any
    #: The step's effective time limit (its setting, else the kind's default);
    #: ``None`` for a kind without one. A kind whose transport needs a limit of
    #: its own (an HTTP client, the sandbox) uses this one.
    timeout_seconds: float | None = None
    #: 1-based try of this execution (``retry``).
    attempt: int = 1


class WorkflowNode(ABC):
    """One node of a compiled workflow; one class per kind."""

    kind: ClassVar[str]
    label: ClassVar[str]
    group: ClassVar[str]
    description: ClassVar[str] = ""
    Config: ClassVar[type[NodeConfig]] = NodeConfig
    #: Static branch names; empty for a kind that does not branch.
    branches: ClassVar[tuple[str, ...]] = ()
    #: Branch names come from the config (``router``), not from ``branches``.
    dynamic_branches: ClassVar[bool] = False
    #: The run's entry node. Exactly one per workflow.
    is_trigger: ClassVar[bool] = False
    #: Whether the config's string values are templates rendered before each
    #: execution. A kind whose config is static data (``trigger.schedule``: a
    #: cadence) sets it false, so a literal ``{{`` in a
    #: value is neither checked as a reference nor substituted.
    templated: ClassVar[bool] = True
    #: Top-level config keys that are never templated in a templated kind —
    #: passed to :meth:`run` exactly as written and skipped by the reference
    #: check. ``code``'s script is one: ``{{`` is legitimate Python.
    literal_fields: ClassVar[frozenset[str]] = frozenset()

    # What the step's output looks like: the one declaration the catalogue, the
    # agents that build workflows and the strict validator read. Keep it beside the
    # ``run`` that builds the output.
    #: Every field the output can have, ``name -> JSON Schema`` (``{}`` plus a
    #: description = anything). ``None``: the fields depend on the config, and
    #: :attr:`output_note` says how.
    output_fields: ClassVar[Mapping[str, JsonSchema] | None] = None
    #: The field that carries the step's actual result, when the others describe
    #: it (``fetch``'s ``body``): where a path that skipped it most likely belongs.
    output_payload: ClassVar[str | None] = None
    #: One line on reading the output, for what the fields alone do not say.
    output_note: ClassVar[str] = ""

    # Run settings the kind takes (plan 50 §3.5). The validator refuses any
    # other: a trigger, an ``end``, an ``approval`` (an interrupt must never be
    # retried or cut short), a ``loop`` and a ``join`` take none.
    #: Whether a failed ``run()`` may be tried again.
    supports_retry: ClassVar[bool] = False
    #: The ``on_error`` values the kind accepts.
    on_error_modes: ClassVar[tuple[str, ...]] = STOP_ONLY
    #: Whether the step may be turned off (pass-through). Only kinds that do
    #: not branch: a turned-off step takes no branch.
    supports_disabled: ClassVar[bool] = False
    #: The kind's time limit: default and cap in seconds (``None``: the kind
    #: has no time-limit setting).
    default_timeout_seconds: ClassVar[float | None] = None
    max_timeout_seconds: ClassVar[float | None] = None
    #: Slack over the limit before the engine's hard cap cancels ``run()``, so
    #: a kind enforcing the limit itself reports its own, clearer error first.
    timeout_grace_seconds: ClassVar[float] = 1.0

    def __init__(self, node: NodeSpec, spec: WorkflowSpec) -> None:
        """Bind the kind to one node. Raises ``ValidationError`` on a bad config."""
        self.node = node
        self.spec = spec
        self.config = self.Config.model_validate(node.config)

    @property
    def id(self) -> str:
        return self.node.id

    # ------------------------------------------------------------------
    # Declarations (validator + catalogue)
    # ------------------------------------------------------------------
    def branch_names(self) -> tuple[str, ...]:
        """The branches this node can take. ``router`` derives them from its cases."""
        return self.branches

    @property
    def settings(self) -> NodeSettings:
        """The step's run settings (``NodeSpec.settings``)."""
        return self.node.settings

    def effective_timeout(self) -> float | None:
        """The time limit a run applies: the step's setting, else the kind's default."""
        if self.default_timeout_seconds is None:
            return None
        return self.settings.timeout_seconds or self.default_timeout_seconds

    def max_attempts(self) -> int:
        """Tries per execution: the retry setting when the kind takes it, else one."""
        retry = self.settings.retry
        return retry.max_attempts if self.supports_retry and retry.enabled else 1

    def handled_error_mode(self) -> str | None:
        """``continue`` / ``error_path`` when a failure does not stop the run."""
        mode = self.settings.on_error
        return mode if mode != "stop" and mode in self.on_error_modes else None

    def error_branch(self) -> str | None:
        """``error`` when the step has an error path, else ``None``."""
        return ERROR_BRANCH if self.handled_error_mode() == "error_path" else None

    def outgoing_branches(self) -> tuple[str, ...]:
        """Every branch an edge out of this step may carry: the kind's own plus
        ``error`` (a step that does not otherwise branch keeps its plain edges
        for success)."""
        error = self.error_branch()
        return (*self.branch_names(), error) if error else self.branch_names()

    def settings_issues(self) -> list[tuple[str, str]]:
        """Settings the kind does not take, or out of its bounds: ``(settings path, message)``."""
        settings = self.settings
        name = self.label
        issues: list[tuple[str, str]] = []
        if settings.retry.enabled and not self.supports_retry:
            issues.append(("retry", f"{name} steps can't retry."))
        if settings.on_error not in self.on_error_modes:
            if self.on_error_modes == STOP_ONLY:
                issues.append(("on_error", f"A failing {name} step always stops the run."))
            else:
                allowed = " or ".join(mode.replace("_", " ") for mode in self.on_error_modes)
                issues.append(("on_error", f"On error, a {name} step can only: {allowed}."))
        elif settings.on_error == "error_path" and ERROR_BRANCH in self.branch_names():
            issues.append(("on_error", f"A branch is already named '{ERROR_BRANCH}'; rename it to use an error path."))
        if settings.timeout_seconds is not None:
            if self.max_timeout_seconds is None:
                issues.append(("timeout_seconds", f"{name} steps have no time limit."))
            elif settings.timeout_seconds > self.max_timeout_seconds:
                issues.append(("timeout_seconds", f"Timeout is at most {self.max_timeout_seconds:g} s for {name} steps."))
        if settings.disabled and not self.supports_disabled:
            issues.append(("disabled", f"{name} steps can't be turned off."))
        return issues

    def config_template(self) -> dict[str, Any]:
        """The config as rendered before :meth:`run` — everything but the kind's
        :attr:`literal_fields`."""
        return {key: value for key, value in self.node.config.items() if key not in self.literal_fields}

    def config_literals(self) -> dict[str, Any]:
        """The :attr:`literal_fields` the config sets, as written (never rendered)."""
        return {key: value for key, value in self.node.config.items() if key in self.literal_fields}

    def rules(self) -> list[Rule]:
        """The rules the kind evaluates; each reads a bare path besides the templates."""
        return []

    def template_references(self) -> list[Reference]:
        """Every path the node's templates read. Raises on a malformed one."""
        return find_references(self.config_template(), roots=BASE_ROOTS) if self.templated else []

    def references(self) -> list[Reference]:
        """Every path this node reads before it runs. Raises on a malformed one."""
        return [*self.template_references(), *(parse_path(rule.path, roots=BASE_ROOTS) for rule in self.rules())]

    def extra_reads(self) -> list[str]:
        """Paths the kind reads outside its templates (``llm`` / ``code`` context steps)."""
        return []

    def reads(self) -> list[str]:
        """Declared reads: the paths this node depends on (templates, rules, context)."""
        return sorted({ref.text for ref in self.references()} | set(self.extra_reads()))

    def writes(self) -> list[str]:
        """Declared writes: its own output (``set`` adds the variables it writes)."""
        return [f"nodes.{self.id}.output"]

    def output_schema(self) -> JsonSchema:
        """The shape of this step's output when it runs; ``{}`` when nobody can say.

        A kind whose fields depend on its config (``llm``, ``set``, ``join``)
        overrides this. A turned-off step does not run and passes its input on,
        so the caller must not apply this to one.
        """
        return closed_object(self.output_fields) if self.output_fields is not None else {}

    def history_schema(self) -> JsonSchema:
        """The shape of one entry of ``nodes.<id>.outputs`` (see :meth:`history_entry`)."""
        return self.output_schema()

    def context_schema(self) -> JsonSchema:
        """The shape of what a ``join`` passes on of this output (see :meth:`context_value`)."""
        return self.output_schema()

    def validate_semantics(self) -> list[tuple[str, str]]:
        """Kind-specific checks beyond the config schema: ``(config path, message)``."""
        return []

    @classmethod
    def availability(cls) -> tuple[bool, str | None]:
        """Whether this deployment can run the kind: ``(True, None)`` or
        ``(False, reason)``.

        Read live (settings, not a cached flag), so the catalogue and the
        validator always agree. An unavailable kind stays in the catalogue —
        the builder shows it disabled with the reason — but a spec that uses it
        is refused by the validator, and the kind fails closed at run time.
        """
        return True, None

    @classmethod
    def pinnable(cls) -> bool:
        """Whether a test run may use a pinned output instead of running the
        step: only a kind that does not branch (a pin is an output, never a
        branch choice)."""
        return not cls.branches and not cls.dynamic_branches

    @classmethod
    def config_schema(cls) -> dict[str, Any]:
        """The config's JSON Schema as the builder's form reads it.

        A kind whose choices depend on the deployment (``llm``'s model list)
        overrides this to inject them; the Pydantic model stays the authority
        and :meth:`validate_semantics` re-checks the live values.
        """
        return cls.Config.model_json_schema()

    @classmethod
    def catalog_entry(cls) -> dict[str, Any]:
        """The kind as the builder sees it."""
        available, reason = cls.availability()
        return {
            "kind": cls.kind,
            "label": cls.label,
            "group": cls.group,
            "description": cls.description,
            "branches": list(cls.branches),
            "dynamicBranches": cls.dynamic_branches,
            "isTrigger": cls.is_trigger,
            "available": available,
            "unavailableReason": None if available else reason,
            "configSchema": cls.config_schema(),
            "output": cls.output_entry(),
            "settings": cls.settings_support(),
            "errorBranch": ERROR_BRANCH,
            "pinnable": cls.pinnable(),
        }

    @classmethod
    def output_entry(cls) -> dict[str, Any]:
        """The output's shape as whoever writes a template reads it: its fields
        (``None`` when they depend on the config), the one that carries the
        result, and a note."""
        return {
            "fields": dict(cls.output_fields) if cls.output_fields is not None else None,
            "resultField": cls.output_payload,
            "note": cls.output_note,
        }

    @classmethod
    def settings_support(cls) -> dict[str, Any]:
        """Which run settings the kind takes, as the builder's "When it runs" reads it."""
        timeout = (
            {"default": cls.default_timeout_seconds, "max": cls.max_timeout_seconds}
            if cls.default_timeout_seconds is not None
            else None
        )
        return {
            "retry": cls.supports_retry,
            "onError": list(cls.on_error_modes),
            "timeout": timeout,
            "disabled": cls.supports_disabled,
        }

    # ------------------------------------------------------------------
    # Output views
    # ------------------------------------------------------------------
    @classmethod
    def history_entry(cls, output: Any) -> Any:
        """The copy of an output kept in ``nodes.<id>.outputs``.

        Identity by default. A kind whose output embeds something that grows
        with every execution (``llm``'s ``messages``) drops it here, or the
        history would grow quadratically.
        """
        return output

    def input_view(self, rendered: dict[str, Any]) -> dict[str, Any]:
        """The resolved config as ``workflow.node_input`` carries it.

        That event is stored with the run and shown in the run view, so a kind
        whose rendered config can hold credentials (``fetch``'s headers and
        query) masks them here. Identity by default; :meth:`run` still gets the
        real values.
        """
        return rendered

    def output_view(self, output: Any) -> Any:
        """The output as ``workflow.node_output`` carries it.

        Like :meth:`input_view`: that event is stored with the run and shown,
        so a kind whose output can hold credentials (``fetch``'s response:
        ``set-cookie``, ``access_token`` …) masks them here. The run's state
        keeps the real output, so a later step can still use it. Identity by
        default.
        """
        return output

    @classmethod
    def context_value(cls, output: Any) -> Any:
        """What a later step's context sees of an output (``context.py``).

        Identity by default; ``llm`` passes on only its answer.
        """
        return output

    # ------------------------------------------------------------------
    # Execution
    # ------------------------------------------------------------------
    @abstractmethod
    async def run(self, state: Mapping[str, Any], ctx: NodeContext) -> NodeResult:
        """Do the node's work. ``ctx.config`` is the typed, rendered config."""

    def next_loops(self, loops: list[str], result: NodeResult, execution_id: str) -> list[str]:
        """The active loop stack after this execution. Only ``loop`` changes it."""
        return loops

    def scope_of(self, state: Mapping[str, Any]) -> dict[str, Any]:
        """The template roots for this run's current state."""
        return {
            "input": state.get("input") or {},
            "state": variable_values(state, self.spec),
            "nodes": state.get("nodes") or {},
        }

    async def __call__(self, state: Mapping[str, Any], config: RunnableConfig) -> dict[str, Any]:
        """The LangGraph node: run once (with the step's settings), stream the
        bracket, return the state update."""
        writer = get_stream_writer()
        run = RunInfo.from_config(config)
        iteration = int((state.get("iterations") or {}).get(self.id, 0)) + 1
        execution_id = f"{self.id}#{iteration}"
        trace = state.get("trace") or {}
        loops = list(trace.get("loops") or [])
        parent = loops[-1] if loops else None
        emitter = WorkflowEmitter(
            WorkflowEnvelope(
                run_id=run.run_id,
                node_id=self.id,
                execution_id=execution_id,
                parent_execution_id=parent,
                iteration=iteration,
            )
        )
        started = time.monotonic()
        send(writer, emitter.step_started(self.id))
        if self.settings.disabled:
            return self._skip(state, emitter, writer, started, iteration, execution_id, loops)
        if run.is_test and self.id in run.pins and self.pinnable():
            return self._pinned(state, run.pins[self.id], emitter, writer, started, iteration, execution_id, loops)
        input_sent = False
        attempt = 1
        try:
            scope = self.scope_of(state)
            template = self.config_template()
            rendered = render(template, scope, roots=BASE_ROOTS) if self.templated else template
            rendered = {**rendered, **self.config_literals()}
            send(writer, emitter.node_input(config=self.input_view(rendered), iteration=iteration))
            input_sent = True
            typed = self.Config.model_validate(rendered)
            while True:
                ctx = NodeContext(
                    node_id=self.id,
                    execution_id=execution_id,
                    iteration=iteration,
                    parent_execution_id=parent,
                    run=run,
                    config=typed,
                    scope=scope,
                    emitter=emitter,
                    writer=writer,
                    timeout_seconds=self.effective_timeout(),
                    attempt=attempt,
                )
                try:
                    result = await self._run_capped(state, ctx)
                    break
                except GraphBubbleUp:
                    raise
                except Exception as exc:
                    if attempt >= self.max_attempts():
                        raise
                    error = _describe(exc)
                    delay = self.settings.retry.backoff_seconds
                    send(writer, emitter.node_retry(attempt=attempt, error=error, delay_seconds=delay))
                    logger.info(
                        "workflow_node_retry",
                        "Workflow node failed; trying again",
                        workflow_id=run.workflow_id,
                        node_id=self.id,
                        node_kind=self.kind,
                        execution_id=execution_id,
                        attempt=attempt,
                        error_code=error["code"],
                    )
                    await asyncio.sleep(delay)
                    attempt += 1
            if not set(result.engine_update) <= ENGINE_UPDATE_KEYS:
                raise NodeExecutionError("Wrote an engine key it may not write.", code="internal")
            if self.branch_names() and result.branch not in self.branch_names():
                raise NodeExecutionError(f"Produced an unknown branch '{result.branch}'.", code="branch")
            if result.vars_update and not set(result.vars_update) <= set(self.spec.variables()):
                raise NodeExecutionError("Wrote a name that is not a variable.", code="internal")
            send(writer, emitter.node_output(
                output=self.output_view(result.output),
                branch=result.branch,
                duration_ms=_elapsed_ms(started),
                error=None,
                attempt=attempt,
            ))
            send(writer, emitter.state_delta(variables_patch(result.vars_update)))
            send(writer, emitter.step_finished(self.id))
        except GraphBubbleUp as exc:
            # Not a failure: LangGraph control flow. An interrupt pauses the run
            # here; tell the client what it is waiting for, then let it unwind.
            if isinstance(exc, GraphInterrupt):
                self._emit_interrupts(exc, emitter, run, execution_id, writer)
            raise
        except Exception as exc:
            error = _describe(exc)
            handled = self.handled_error_mode()
            if not input_sent:
                send(writer, emitter.node_input(config=None, iteration=iteration))
            send(writer, emitter.node_output(
                output=None,
                branch=ERROR_BRANCH if handled == "error_path" else None,
                duration_ms=_elapsed_ms(started),
                error=error,
                attempt=attempt,
                handled=handled,
            ))
            send(writer, emitter.step_finished(self.id))
            # Ids and the error code only — never the config or any data.
            logger.warning(
                "workflow_node_failed",
                "Workflow node failed",
                workflow_id=run.workflow_id,
                node_id=self.id,
                node_kind=self.kind,
                execution_id=execution_id,
                error_code=error["code"],
                exception_type=type(exc).__name__,
                attempt=attempt,
                handled=handled,
            )
            if handled is None:
                raise WorkflowNodeError(self.id, error["message"], code=error["code"]) from exc
            # Handled: the run goes on — with ``null`` (continue) or down the
            # ``error`` branch (error path); the error stays in the record.
            failed = NodeResult(output=None, branch=ERROR_BRANCH if handled == "error_path" else None)
            return self._record(state, failed, execution_id, iteration, loops, error=error)

        return self._record(state, result, execution_id, iteration, loops)

    async def _run_capped(self, state: Mapping[str, Any], ctx: NodeContext) -> NodeResult:
        """:meth:`run` under the step's hard time cap (when the kind has one)."""
        limit = ctx.timeout_seconds
        if limit is None:
            return await self.run(state, ctx)
        cap = asyncio.timeout(limit + self.timeout_grace_seconds)
        try:
            async with cap:
                return await self.run(state, ctx)
        except TimeoutError as exc:
            if not cap.expired():
                raise  # the kind's own timeout, already described by it
            raise NodeExecutionError(f"The step did not finish within {limit:g} s.", code="timeout") from exc

    def _skip(
        self,
        state: Mapping[str, Any],
        emitter: WorkflowEmitter,
        writer: Any,
        started: float,
        iteration: int,
        execution_id: str,
        loops: list[str],
    ) -> dict[str, Any]:
        """A turned-off step: not run; its output is the input it received."""
        passed = received_input(state, self.spec, self.id)
        send(writer, emitter.node_input(config=None, iteration=iteration, skipped=True))
        send(writer, emitter.node_output(
            output=passed,
            branch=None,
            duration_ms=_elapsed_ms(started),
            error=None,
            attempt=None,
            skipped=True,
        ))
        send(writer, emitter.state_delta([]))
        send(writer, emitter.step_finished(self.id))
        return self._record(state, NodeResult(output=passed), execution_id, iteration, loops, skipped=True)

    def _pinned(
        self,
        state: Mapping[str, Any],
        output: Any,
        emitter: WorkflowEmitter,
        writer: Any,
        started: float,
        iteration: int,
        execution_id: str,
        loops: list[str],
    ) -> dict[str, Any]:
        """A test run's pinned step: not run; its output is the pin."""
        send(writer, emitter.node_input(config=None, iteration=iteration, pinned=True))
        send(writer, emitter.node_output(
            output=output,
            branch=None,
            duration_ms=_elapsed_ms(started),
            error=None,
            attempt=None,
            pinned=True,
        ))
        send(writer, emitter.state_delta([]))
        send(writer, emitter.step_finished(self.id))
        return self._record(state, NodeResult(output=output), execution_id, iteration, loops, pinned=True)

    def _record(
        self,
        state: Mapping[str, Any],
        result: NodeResult,
        execution_id: str,
        iteration: int,
        loops: list[str],
        *,
        error: dict[str, str] | None = None,
        skipped: bool = False,
        pinned: bool = False,
    ) -> dict[str, Any]:
        """The state update of one finished execution (ran, handled a failure,
        skipped, or a test run's pin)."""
        # Built from the current record: a step sits on one path only (the
        # validator keeps parallel paths disjoint), so nothing else writes this
        # node's record concurrently. ``.get(...) or`` because a checkpoint from
        # before ``outputs`` existed lacks it. Every execution is kept: only a
        # loop runs a step again, and its iteration cap bounds how often.
        previous = (state.get("nodes") or {}).get(self.id) or {}
        outputs = [*(previous.get("outputs") or []), self.history_entry(result.output)]
        record: dict[str, Any] = {
            "output": result.output,
            "outputs": outputs,
            "branch": result.branch,
            "executionId": execution_id,
            "error": error,
            "skipped": skipped,
        }
        if pinned:
            record["pinned"] = True
        return {
            "nodes": {self.id: record},
            "iterations": {self.id: iteration},
            "trace": {"loops": self.next_loops(loops, result, execution_id), "last": execution_id},
            "history": [{"node": self.id, "executionId": execution_id}],
            **result.engine_update,
            **({"vars": dict(result.vars_update)} if result.vars_update else {}),
        }

    def _emit_interrupts(
        self, exc: GraphInterrupt, emitter: WorkflowEmitter, run: RunInfo, execution_id: str, writer: Any
    ) -> None:
        """One ``HITL_INTERRUPT`` per pending interrupt, in the shape agent runs use."""
        interrupts = exc.args[0] if exc.args else ()
        for item in interrupts or ():
            send(writer, emitter.hitl_interrupt(
                thread_id=run.thread_id,
                interrupt={"id": getattr(item, "id", None), "value": getattr(item, "value", item)},
                metadata={
                    "namespace": None,
                    "source": APPROVAL_INTERRUPT_SOURCE,
                    "nodeId": self.id,
                    "executionId": execution_id,
                },
            ))


def _elapsed_ms(started: float) -> int:
    return int((time.monotonic() - started) * 1000)


def _describe(exc: Exception) -> dict[str, str]:
    """A failure as ``{code, message}`` safe to stream to the owner.

    Messages from our own error types are written to be shown; a config that
    no longer validates after templating is described by field location only
    (Pydantic's own text can echo the offending value); anything else is an
    unexpected failure and says only that.
    """
    if isinstance(exc, TemplateError):
        return {"code": "template", "message": str(exc)}
    if isinstance(exc, NodeExecutionError):
        return {"code": exc.code, "message": str(exc)}
    if isinstance(exc, ValidationError):
        first = exc.errors()[0] if exc.errors() else {}
        where = ".".join(str(part) for part in first.get("loc", ())) or "config"
        return {"code": "config", "message": f"Config is invalid after templating at '{where}': {first.get('type', 'invalid')}."}
    return {"code": "internal", "message": "The node failed unexpectedly."}


__all__ = [
    "ALL_ON_ERROR",
    "BRANCHING_ON_ERROR",
    "ENGINE_UPDATE_KEYS",
    "STOP_ONLY",
    "NodeConfig",
    "NodeContext",
    "NodeResult",
    "RunInfo",
    "WorkflowNode",
]
