"""The Deep Research agent (plan 06): ``/research`` turns a question into a cited report.

A platform agent the user never picks: it is ``hidden`` (not in the agent
picker) and runs only through the ``/research`` command (kind ``agent``), the
composer's "Deep research" toggle, or a reply to one of its own answers — the
bridge decides that per turn, without changing the conversation's agent.

What it has, on purpose, is small:

* **the user's web search tools only** — the MCP tools of servers flagged
  ``web_search`` (search and page reads), bound with no approval gate:
  starting the plan is what approves the run's searches (plan 06 §12 Q3);
* **its four card tools** (``harness.tools.deep_research``):
  ``research_clarify``, ``research_plan``, ``research_note``,
  ``research_finish``;
* **three file tools** — ``read_file`` / ``write_file`` / ``edit_file``,
  confined by permission rules to ``/conversation/output/`` (the report, a
  canvas document) plus reading ``/large_tool_results/`` (a long page the
  filesystem middleware offloaded). No ``ls``/``grep``/``execute``, no
  sub-agents, no memory: nothing that acts on the world;
* **a bounded loop** — :class:`BuildBudgetMiddleware` over the run's
  :class:`ResearchSession`, whose limits come from the depth the user chose
  (``presets``), plus the ledger, source-policy and format middlewares
  (``harness.middlewares.research``).

Like the Workflow builder it is built with ``create_agent`` directly, keeping
the platform guarantees (tool errors, metrics, sources, rate-limit retry,
usage, effort) through ``_run_middleware`` and the conversation's summarizer,
so it honours and makes compactions on the thread it shares with the other
agents.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, List

from deepagents import FilesystemPermission
from langchain.agents import create_agent

from core.logging import get_logger
from deep_agents.deep_research.models import MAIN_SLOT, main_spec
from deep_agents.deep_research.system_prompts import (
    DEEP_RESEARCH_INSTRUCTIONS,
    PREFER_PRIMARY_HINT,
    TEMPLATE_SECTIONS,
)
from harness.abstractions import DeepAgent
from harness.filesystem.middleware import PlatformFilesystemMiddleware
from harness.middlewares.build_budget import BuildBudgetMiddleware
from harness.middlewares.research import (
    ResearchFormatMiddleware,
    ResearchLedgerMiddleware,
    ResearchPolicyMiddleware,
)
from harness.models.errors import ProviderKeyMissing
from harness.models.slots import ModelSlot
from harness.models.spec import provider_of
from harness.tools.deep_research import (
    FILE_TOOL_NAMES,
    ResearchSession,
    build_research_tools,
    research_session_for,
)
from utils.mcp_sessions import META_WEB_SEARCH

logger = get_logger(__name__)

#: The report's file rules, first match wins: write only the output folder,
#: read it and the offloaded tool results, nothing else at all.
REPORT_PERMISSIONS: list[FilesystemPermission] = [
    FilesystemPermission(operations=["read", "write"], paths=["/conversation/output{,/**}"], mode="allow"),
    FilesystemPermission(operations=["read"], paths=["/large_tool_results{,/**}"], mode="allow"),
    FilesystemPermission(operations=["read", "write"], paths=["/**"], mode="deny"),
]


def is_search_tool(tool: Any) -> bool:
    """Whether a live MCP tool comes from a server flagged web search (``utils.mcp_sessions``)."""
    metadata = getattr(tool, "metadata", None)
    return isinstance(metadata, Mapping) and metadata.get(META_WEB_SEARCH) is True


def report_reader(files: Any) -> Any:
    """``path → text or None`` over the run's conversation files (the session's report reads)."""

    async def read(path: str) -> str | None:
        data = await files.read_bytes(path)
        return data.decode("utf-8", errors="replace") if data is not None else None

    return read


class DeepResearchAgent(DeepAgent):
    """Researches a question and writes a cited report (see the module docstring)."""

    name = "deep-research-v1"
    agent_id = "Deep-Research v1"
    label = "Deep research"
    version = "1.0.0"
    description = "Researches a question on the web and writes a cited report (the /research command)."
    icon = "Telescope"
    hidden = True

    instructions = DEEP_RESEARCH_INSTRUCTIONS
    # No mode-driven gates: starting the plan approves the run's searches, and
    # the two pauses (clarify, plan) are its card tools' own.
    hitl_gates: Mapping[str, bool] = {}

    def __init__(self, *, config: Mapping[str, Any] | None = None) -> None:
        super().__init__(config=config)
        # Research keeps no memory of its own: every run starts from the question.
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
        """Bind the user's web search tools only; every other MCP tool is left out."""
        self._apply_live_tools([tool for tool in live_tools if is_search_tool(tool)])

    def search_tools(self) -> list[Any]:
        """This run's web search tools (the gathering calls the budget counts)."""
        return [tool for tool in self.tools if self.is_web_search_tool(getattr(tool, "name", None))]

    def research_session(self) -> ResearchSession:
        """The run's research session, bound to this run's search tools and files."""
        session = research_session_for(
            self.context or {}, gathering_tools=frozenset(tool.name for tool in self.search_tools()),
        )
        if session is None:
            raise RuntimeError("Deep Research needs a user, a conversation and a run.")
        # Only a run someone watches can pause on questions; a task never asks.
        session.can_ask = bool(self.interactive) and not self.async_task_id
        session.read_report = report_reader(self.conversation_files)
        return session

    # -- build ----------------------------------------------------------------
    def register_subagents(self) -> None:
        return None

    def load_skills(self) -> list[str | tuple[str, str]]:
        return []

    def load_agent_md(self) -> list[str]:
        return []

    def register_agent(self) -> Any:
        """``create_agent`` with the research tools, its middlewares, its budget and the platform guarantees."""
        spec = main_spec(self.model_overrides)
        if spec is None:
            raise ProviderKeyMissing("default")
        session = self.research_session()
        model = self._resolve_model(spec)
        backend = self._build_composite_backend()
        summarizer = self.build_summarization_middleware(model, backend)
        files = PlatformFilesystemMiddleware(
            backend=backend, permissions=REPORT_PERMISSIONS, tools=list(FILE_TOOL_NAMES), grep_max_count=None,
        )
        # Outermost first: the file middleware offloads a long result with its markers;
        # the ledger sees the stamped sources (outside SourcesMiddleware, which
        # _run_middleware puts before ToolErrorMiddleware); the policy filters a result
        # before any id is minted (inside it); the budget is innermost, as for the builder.
        stack = self._run_middleware([
            files, ResearchLedgerMiddleware(session), self.tool_error_middleware(),
            ResearchPolicyMiddleware(session), summarizer,
            ResearchFormatMiddleware(session, TEMPLATE_SECTIONS, PREFER_PRIMARY_HINT),
            BuildBudgetMiddleware(session),
        ])
        # What a compaction from the context panel runs on this agent's thread (plan 34).
        self.summarizer = summarizer
        search = self.search_tools()
        self.bind_prompt_layout(stack, self.instructions, tools=search)
        tools = [*build_research_tools(session, files=self.conversation_files), *search]
        logger.info("deep_research_built", "Deep Research assembled", research_id=session.research_id,
                    search_tools=len(search), can_ask=session.can_ask, depth=session.depth,
                    has_target=session.target_path is not None, policy_neutral=session.policy.neutral)
        return create_agent(
            model=model,
            tools=tools,
            system_prompt=self.instructions,
            middleware=stack,
            checkpointer=self.checkpointer,
            name=self.name,
        )


__all__ = ["REPORT_PERMISSIONS", "DeepResearchAgent", "is_search_tool", "report_reader"]
