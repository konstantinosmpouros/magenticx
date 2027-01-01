"""The Workflow builder agent (plan 50 R10): ``/workflow`` turns a description into a draft.

A platform agent the user never picks: it is ``hidden`` (not in the agent
picker) and runs only through the ``/workflow`` command (kind ``agent``) or a
reply to one of its own answers — the bridge decides that, per turn, without
changing the conversation's agent.

What it has, on purpose, is small:

* **its own tools only** — the thirteen ``harness.tools.workflow_builder``
  tools (catalogue, schemas, the owner's tools/agents/models/workflows, the
  draft) and ``ask_user``, plus ``look_back``, for a conversation that was compacted. No sub-agents, no filesystem, no ``execute``, no web tools, no
  memory, and none of the user's MCP tools as callables: their listing is
  captured for ``workflow_tools`` and never bound.
* **a bounded loop** — :class:`harness.middlewares.build_budget.BuildBudgetMiddleware`
  holds it to 60 tool calls, 2 ask rounds, 4 minutes of work and 40k output
  tokens; ``draft_validate`` / ``draft_finish`` hold it to 6 fix rounds. A
  first answer with no draft and no question asked becomes ``ask_user``
  (what it should do, how it starts, where results go): it never just
  answers a vague request in prose and stops.
* **the user's model** (plan 50 D4) — one slot, ``main`` ("Workflow builder"),
  with no default of its own: the bridge fills it with the user's default
  chat model (the first model of their first active provider) unless they
  chose one for this agent in Settings (a per-slot override, as for every
  agent).

It is built with LangChain's ``create_agent`` directly rather than
``build_deep_agent``, which always adds the filesystem, the planner and the
approval wiring; the platform guarantees (tool errors, metrics, rate-limit
retry, usage, effort) are kept through ``_run_middleware``. So is **the
summarizer** every deep agent runs: the builder answers inside a conversation
whose history (one checkpoint thread) it shares with the other agents, so it
must honour a compaction they made, compact a long history itself at the same
threshold, and be compactable from the context panel — offloading to the same
per-conversation disk as theirs. Its tools write
nothing but a draft, which never runs until the user publishes it. Reading the
owner's workflows (``workflow_list`` / ``workflow_read``) needs nothing more;
**changing one the user saved does**: ``workflow_open`` is behind LangChain's
``HumanInTheLoopMiddleware`` with a fixed gate (approve or reject), not the
chat's approval mode — the user approves it even on Autopilot, because it hands
the builder a workflow the user already owns. The approval holds for **that
workflow in that conversation** (kept in memory, ``harness.tools.workflow_builder.grants``):
the gate asks again for any other workflow, conversation or user, and after a
restart. A workflow this builder made in the conversation is its own work and
needs none. Every write also checks it again (``WorkflowBuildSession.may_change``). The gate pauses
in ``after_model`` and is listed before the budget middleware, so the budget's
clock is stopped for the wait (``BuildBudgetMiddleware``).
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, List

from langchain.agents import create_agent
from langchain.agents.middleware import HumanInTheLoopMiddleware

from core.logging import get_logger
from deep_agents.workflow_builder.mcp_listing import mcp_tool_listing
from deep_agents.workflow_builder.models import MAIN_SLOT, main_spec
from deep_agents.workflow_builder.system_prompts import WORKFLOW_BUILDER_INSTRUCTIONS
from deep_agents.workflow_builder.tools import builder_session, builder_tools
from harness.abstractions import DeepAgent
from harness.middlewares.build_budget import BuildBudgetMiddleware
from harness.middlewares.whole_calls import is_cut_call
from harness.models.errors import ProviderKeyMissing
from harness.models.slots import ModelSlot
from harness.models.spec import provider_of
from harness.tools.ask_user import ASK_USER_TOOL_NAME
from harness.tools.workflow_builder import OPEN_TOOL_NAME, WorkflowBuildSession

logger = get_logger(__name__)

def open_gate(session: WorkflowBuildSession) -> dict[str, Any]:
    """The builder's one gate: ``workflow_open`` asks the user, and the answer is yes or no
    (no edited arguments: the user approves the workflow the call names, nothing else).

    It asks **unless the user already allowed that workflow in this conversation** (an earlier
    approval, kept in memory by ``session.is_granted``). The workflow comes from the call's
    ``workflow_id`` and nothing else; ``workflow_open`` still refuses a name that is not the
    workflow's, and a malformed call is asked about (fail closed). A call that arrived cut is
    not: it never runs (``harness.middlewares.whole_calls``).
    """

    def needs_approval(request: Any) -> bool:
        try:
            if is_cut_call(getattr(request, "state", None), request.tool_call.get("id")):
                return False
            return not session.is_granted((request.tool_call.get("args") or {}).get("workflow_id"))
        except Exception:  # anything unexpected asks the user
            return True

    return {OPEN_TOOL_NAME: {"allowed_decisions": ["approve", "reject"], "when": needs_approval}}


class WorkflowBuilderAgent(DeepAgent):
    """Builds a workflow draft from a description (see the module docstring)."""

    name = "workflow-builder-v1"
    agent_id = "Workflow-Builder v1"
    label = "Workflow builder"
    version = "1.0.0"
    description = "Builds a workflow draft from a description (the /workflow command)."
    icon = "Workflow"
    hidden = True

    instructions = WORKFLOW_BUILDER_INSTRUCTIONS
    # Not the mode-driven gates of build_deep_agent: the builder's one gate is
    # fixed (open_gate, wired in register_agent), and ask_user is itself the pause.
    hitl_gates: Mapping[str, bool] = {}

    def __init__(self, *, config: Mapping[str, Any] | None = None) -> None:
        super().__init__(config=config)
        self._mcp_listing: list[dict[str, Any]] = []
        # The builder keeps no memory of its own: its knowledge is the catalogue.
        self.use_memory = False

    # -- models -------------------------------------------------------------
    def model_slots(self) -> List[ModelSlot]:
        """One slot, ``main``, with no default: the bridge fills it with the user's default model."""
        return [MAIN_SLOT]

    def required_providers(self) -> set[str]:
        spec = main_spec(self.model_overrides)
        provider = provider_of(spec) if spec else None
        return {provider} if provider else set()

    # -- tools ----------------------------------------------------------------
    def attach_tools(self, live_tools: Sequence[Any]) -> None:
        """Capture the owner's MCP tools as a listing for ``workflow_tools``; bind none of them."""
        self._mcp_listing = mcp_tool_listing(live_tools)
        session = builder_session(self.context or {})
        if session is not None:
            session.mcp_tools = self._mcp_listing

    def builder_tools(self, session: WorkflowBuildSession) -> list[Any]:
        """This run's tools: the builder's own and ``ask_user``."""
        return builder_tools(
            session, context=self.context or {}, agent_slug=self.name,
            interactive=self.interactive, async_task_id=self.async_task_id,
        )

    # -- build ----------------------------------------------------------------
    def register_subagents(self) -> None:
        return None

    def load_skills(self) -> list[str | tuple[str, str]]:
        return []

    def load_agent_md(self) -> list[str]:
        return []

    def register_agent(self) -> Any:
        """``create_agent`` with the builder's tools, its gate, its budget and the platform guarantees."""
        spec = main_spec(self.model_overrides)
        if spec is None:
            raise ProviderKeyMissing("default")
        session = builder_session(self.context or {})
        if session is None:
            raise RuntimeError("The Workflow builder needs a user, a conversation and a run.")
        if self._mcp_listing and not session.mcp_tools:
            session.mcp_tools = self._mcp_listing
        model = self._resolve_model(spec)
        summarizer = self.build_summarization_middleware(model, self._build_composite_backend())
        # The gate before the budget: after_model hooks run in reverse order, so the
        # budget sees the gated call (and stops its clock) before the gate pauses.
        stack = self._run_middleware([
            self.tool_error_middleware(), summarizer,
            HumanInTheLoopMiddleware(interrupt_on=open_gate(session)), BuildBudgetMiddleware(session),
        ])
        # What a compaction from the context panel runs on this agent's thread (plan 34).
        self.summarizer = summarizer
        self.bind_prompt_layout(stack, self.instructions)
        tools = [*self.builder_tools(session), *self.look_back_tools()]
        # Only a run that can ask must ask before ending empty (the budget middleware's guard).
        session.can_ask = any(getattr(tool, "name", None) == ASK_USER_TOOL_NAME for tool in tools)
        logger.info("workflow_builder_built", "Workflow builder assembled", build_id=session.build_id,
                    mcp_tools=len(session.mcp_tools), has_target=session.target_workflow_id is not None)
        return create_agent(
            model=model,
            tools=tools,
            system_prompt=self.instructions,
            middleware=stack,
            checkpointer=self.checkpointer,
            name=self.name,
        )


__all__ = ["WorkflowBuilderAgent", "open_gate"]
