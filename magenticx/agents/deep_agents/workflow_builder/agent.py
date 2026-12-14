"""The Workflow builder agent (plan 50 R10): ``/workflow`` turns a description into a draft.

A platform agent the user never picks: it is ``hidden`` (not in the agent
picker) and runs only through the ``/workflow`` command (kind ``agent``) or a
reply to one of its own answers — the bridge decides that, per turn, without
changing the conversation's agent.

What it has, on purpose, is small:

* **its own tools only** — the nine ``harness.tools.workflow_builder`` tools
  (catalogue, schemas, the owner's tools/agents/models, the draft) and
  ``ask_user``. No sub-agents, no filesystem, no ``execute``, no web tools, no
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
retry, usage, effort) are kept through ``_run_middleware``. Its tools write
nothing outside the owner's own draft, so no approval gate applies; the draft
never runs until the user saves and publishes it.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, List

from langchain.agents import create_agent

from core.logging import get_logger
from deep_agents.workflow_builder.mcp_listing import mcp_tool_listing
from deep_agents.workflow_builder.models import MAIN_SLOT, main_spec
from deep_agents.workflow_builder.system_prompts import WORKFLOW_BUILDER_INSTRUCTIONS
from deep_agents.workflow_builder.tools import builder_session, builder_tools
from harness.abstractions import DeepAgent
from harness.middlewares.build_budget import BuildBudgetMiddleware
from harness.models.errors import ProviderKeyMissing
from harness.models.slots import ModelSlot
from harness.models.spec import provider_of
from harness.tools.ask_user import ASK_USER_TOOL_NAME
from harness.tools.workflow_builder import WorkflowBuildSession

logger = get_logger(__name__)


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
    # Nothing to gate: the tools only change the owner's own draft, which never
    # runs before the user publishes it, and ask_user is itself the pause.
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
        """This run's tools: the builder's own nine and ``ask_user``."""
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
        """``create_agent`` with the builder's tools, its budget and the platform guarantees."""
        spec = main_spec(self.model_overrides)
        if spec is None:
            raise ProviderKeyMissing("default")
        session = builder_session(self.context or {})
        if session is None:
            raise RuntimeError("The Workflow builder needs a user, a conversation and a run.")
        if self._mcp_listing and not session.mcp_tools:
            session.mcp_tools = self._mcp_listing
        model = self._resolve_model(spec)
        stack = self._run_middleware([self.tool_error_middleware(), BuildBudgetMiddleware(session)])
        tools = self.builder_tools(session)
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


__all__ = ["WorkflowBuilderAgent"]
