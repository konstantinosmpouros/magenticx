"""The Deep Research agent (plan 06): ``/research`` and ``/deep-research`` turn a question into a cited report.

A platform agent the user never picks: it is ``hidden`` (not in the agent
picker) and runs only through its two commands (kind ``agent``), the
composer's "Research" and "Deep research" rows, or a reply to one of its own
answers — the bridge decides that per turn, without changing the
conversation's agent. The command sets the run's mode, and so its budget.

What it has, on purpose, is small:

* **one source of web search, chosen by the server per run** — the MCP tools
  of the user's servers flagged ``web_search`` (search and page reads) when
  they have one; otherwise, when the run's model comes from a provider with a
  web search of its own (``native_search_adapter``: OpenAI, Anthropic), that
  provider's search as one ``web_search`` tool
  (``harness.tools.native_web_search``). When the user's server stops
  answering mid-run, that same provider search takes over
  (``harness.middlewares.search_fallback``). Never the model's choice and
  never a message's. Bound with no approval gate: starting the plan is what
  approves the run's searches (plan 06 §12 Q3);
* **its four card tools** (``harness.tools.deep_research``):
  ``research_clarify``, ``research_plan``, ``research_note``,
  ``research_finish``;
* **three file tools** — ``read_file`` / ``write_file`` / ``edit_file``,
  confined by permission rules to ``/conversation/output/`` (the report, a
  canvas document) plus reading ``/large_tool_results/`` (a long page the
  filesystem middleware offloaded). No ``ls``/``grep``/``execute``, no
  sub-agents, no memory: nothing that acts on the world;
* **a bounded loop** — :class:`BuildBudgetMiddleware` over the run's
  :class:`ResearchSession`, whose limits come from the run's mode
  (``presets``), plus the ledger middleware (``harness.middlewares.research``).

Like the Workflow builder it is built with ``create_agent`` directly, keeping
the platform guarantees (tool errors, metrics, sources, rate-limit retry,
usage, effort) through ``_run_middleware`` and the conversation's summarizer,
so it honours and makes compactions on the thread it shares with the other
agents.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from deepagents import FilesystemPermission
from langchain.agents import create_agent

from core.logging import get_logger
from deep_agents.deep_research.models import MAIN_SLOT, main_spec
from deep_agents.deep_research.system_prompts import DEEP_RESEARCH_INSTRUCTIONS
from harness.abstractions import DeepAgent
from harness.filesystem.middleware import PlatformFilesystemMiddleware
from harness.middlewares.build_budget import BuildBudgetMiddleware
from harness.middlewares.research import ResearchLedgerMiddleware
from harness.middlewares.search_fallback import SearchFallbackMiddleware
from harness.models.errors import ProviderKeyMissing
from harness.models.slots import ModelSlot
from harness.models.providers import native_search_adapter
from harness.models.spec import provider_of
from harness.tools.deep_research.starts import research_start_counter
from harness.tools.deep_research import (
    FILE_TOOL_NAMES,
    ResearchSession,
    build_research_tools,
    research_session_for,
)
from harness.tools.native_web_search import NATIVE_SEARCH_TOOL_NAME, build_native_search_tool, search_source
from utils.mcp_sessions import META_SERVER, META_WEB_SEARCH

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
    description = "Researches a question on the web and writes a cited report (/research and /deep-research)."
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
        # The provider's own search, built once: the run's search, or the fallback of an MCP one.
        self._native_search: Any | None = None

    # -- models -------------------------------------------------------------
    def model_slots(self) -> list[ModelSlot]:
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

    def mcp_search_tools(self) -> list[Any]:
        """The user's web search MCP tools this run has (possibly none)."""
        return [tool for tool in self.tools if super().is_web_search_tool(getattr(tool, "name", None))]

    def native_search_tool(self) -> Any | None:
        """The provider's own ``web_search`` when the run has no MCP search and its model's provider has one."""
        return None if self.mcp_search_tools() else self._provider_search()

    def _provider_search(self) -> Any | None:
        """The ``web_search`` of the run's model provider, whatever else the run has; ``None`` without one."""
        adapter = native_search_adapter(main_spec(self.model_overrides))
        if adapter is None:
            return None
        if self._native_search is None:
            spec = main_spec(self.model_overrides)
            self._native_search = build_native_search_tool(adapter, lambda: self._resolve_model(spec))
        return self._native_search

    def search_tools(self) -> list[Any]:
        """This run's web search tools (the gathering calls the budget counts): MCP first, else the provider's."""
        mcp = self.mcp_search_tools()
        if mcp:
            return mcp
        native = self.native_search_tool()
        return [native] if native is not None else []

    def is_web_search_tool(self, name: object) -> bool:
        """An MCP web search tool, or the provider's ``web_search`` when this run uses it (its pages are cited)."""
        if super().is_web_search_tool(name):
            return True
        return name == NATIVE_SEARCH_TOOL_NAME and self.native_search_tool() is not None

    def search_source(self) -> dict[str, str] | None:
        """What this run searches with, for the card: ``{kind: mcp | native, name}``."""
        servers = [str((getattr(tool, "metadata", None) or {}).get(META_SERVER) or "") for tool in self.mcp_search_tools()]
        if any(servers):
            return search_source(mcp_servers=servers)
        adapter = native_search_adapter(main_spec(self.model_overrides)) if self.native_search_tool() else None
        return search_source(provider_name=adapter.name if adapter else None)

    def search_fallback(self, session: ResearchSession) -> list[SearchFallbackMiddleware]:
        """What takes over when the user's search server stops: the provider's search, if it has one."""
        provider_search = self._provider_search() if self.mcp_search_tools() else None
        if provider_search is None:
            return []
        adapter = native_search_adapter(main_spec(self.model_overrides))
        return [SearchFallbackMiddleware(session, provider_search, adapter.name)]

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
        if not session.search_switched:  # a later leg keeps the source the run moved to
            session.search_source = self.search_source()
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
        # _run_middleware puts before ToolErrorMiddleware); the budget is innermost, as for the builder.
        stack = self._run_middleware([
            files, ResearchLedgerMiddleware(session), self.tool_error_middleware(),
            *self.search_fallback(session),
            summarizer,
            BuildBudgetMiddleware(session),
        ])
        # What a compaction from the context panel runs on this agent's thread (plan 34).
        self.summarizer = summarizer
        search = self.search_tools()
        self.bind_prompt_layout(stack, self.instructions, tools=search)
        count_start = research_start_counter(user_id=session.owner_user_id, agent_slug=self.name,
                                             command=session.command)
        tools = [*build_research_tools(session, files=self.conversation_files, count_start=count_start), *search,
                 *self.look_back_tools()]
        logger.info("deep_research_built", "Deep Research assembled", research_id=session.research_id,
                    search_tools=len(search), search_kind=(session.search_source or {}).get("kind"),
                    can_ask=session.can_ask, mode=session.mode,
                    has_target=session.target_path is not None)
        return create_agent(
            model=model,
            tools=tools,
            system_prompt=self.instructions,
            middleware=stack,
            checkpointer=self.checkpointer,
            name=self.name,
        )


__all__ = ["REPORT_PERMISSIONS", "DeepResearchAgent", "is_search_tool", "report_reader"]
