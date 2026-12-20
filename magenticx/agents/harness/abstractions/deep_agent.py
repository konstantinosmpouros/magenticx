"""The deep agent base class: identity, run facts, models and the build lifecycle.

:class:`DeepAgent` is one class assembled from focused parts, each in its own
module of this package:

* :mod:`.deep_agent_build`      — ``build_deep_agent``: the main agent's graph, or a
  background task's node of the sub-agent tree (the one ``create_deep_agent`` call);
* :mod:`.deep_agent_mounts`     — the workspace backend and the asset hooks (skills,
  ``/reference/``, the memory index, the conversation's files);
* :mod:`.deep_agent_middleware` — the default stack and every platform guarantee;
* :mod:`.deep_agent_tools`      — built-in tools, the live-tool filter, approval gates;
* :mod:`.deep_agent_prompt`     — the prompt context and the clock on the run's input;
* :mod:`.deep_agent_tasks`      — the run's task identity, launch token and task tools.

This module keeps what ties them together: the class's identity and defaults,
the facts of the run every part reads, the model slots, and the lifecycle
(``ensure_built`` → the hooks → ``register_agent``).
"""
from abc import ABC, abstractmethod
from typing import Any, List, Literal, Mapping, Optional

from langgraph.checkpoint.memory import MemorySaver

from core.logging import get_logger
from core.settings import EffortLevel
from harness.abstractions.base_agent import AgentType, BaseAgent
from harness.abstractions.deep_agent_build import GraphBuildMixin, SubAgentsT
from harness.abstractions.deep_agent_middleware import MiddlewareStackMixin
from harness.abstractions.deep_agent_mounts import MountsMixin
from harness.abstractions.deep_agent_prompt import PromptMixin
from harness.abstractions.deep_agent_tasks import TaskTreeMixin
from harness.abstractions.deep_agent_tools import ToolsMixin
from harness.abstractions.subagent_tree import apply_model_overrides, tree_slots
from harness.agui import AGUIEmitter, AGUIStreamNormalizer
from harness.async_tasks.specs import TaskNode
from harness.conversation_files import ConversationFiles
from harness.middlewares import ConfigurableSummarizationMiddleware, FirstTokenCallback
from harness.models import parse_effort
from harness.models.slots import ModelSlot
from harness.models.spec import provider_of

logger = get_logger(__name__)

STREAMING_MODES = Literal["updates", "messages"]


class DeepAgent(
    GraphBuildMixin,
    MountsMixin,
    MiddlewareStackMixin,
    ToolsMixin,
    PromptMixin,
    TaskTreeMixin,
    BaseAgent,
    ABC,
):
    """
    Blueprint for deep/autonomous agents.

    Extends ``BaseAgent`` with a structured build lifecycle and a fixed set of
    virtual mounts.  Subclasses only need to implement ``register_agent()``;
    every other hook has a sensible default so the constructor never needs to be
    touched.

    Build lifecycle (invoked automatically by ``astream()`` on first run):

        load_skills()        → self.skills_paths   (virtual routes: /platform_skills/, /skills/, /default_skills/)
        load_agent_md()      → self.agent_md_paths  (per-(user,agent): ["/memories/AGENTS.md"])
        register_subagents() → self.sub_agents       (nested agents, if any)
        register_agent()  ★  → self.agent            (the final runnable)

    Assets are **virtual mount routes**, not paths on the subclass's package —
    ``harness.filesystem.workspace`` maps them to this (user, agent,
    conversation)'s tree:

        /memories/AGENTS.md      — per-(user, agent) memory index (→ self.agent_md_paths)
        /platform_skills/        — the platform's document skills (plan 44)
        /skills/                 — skills the user enabled       (→ self.skills_paths)
        /default_skills/         — skills the agent ships with   (when declared)

    Each skill source holds ``<name>/SKILL.md`` folders (frontmatter +
    instructions), the convention ``create_deep_agent(skills=[...])`` expects.

    ``register_agent()`` calls ``self.build_deep_agent(...)``, which hands
    these routes, the workspace backend, its write-deny rules and the
    checkpointer to ``create_deep_agent`` — never ``create_deep_agent``
    directly.

    Checkpointing:
        ``self.checkpointer`` is bound in ``ensure_built()``: the process-wide
        durable saver when the run has a ``thread_id`` (so a HITL resume or a
        later turn picks up the thread), else an ephemeral ``MemorySaver`` that
        lives only as long as this agent object (one per request).
    """

    # Default streaming mode: token chunks, settled node outputs, and what a
    # tool writes to the stream writer (``custom``: an ``execute`` call's live
    # output, ``harness.middlewares.execute_stream``). Every sub-agent is a
    # background task streaming on its own thread (plan 41), so nothing runs
    # nested in this graph and no subgraph is streamed.
    stream_mode: List[STREAMING_MODES] = ["messages", "updates", "custom"]

    _log_domain: str = "deep_agent"

    # Every concrete DeepAgent IS a deep agent; the bridge persists this in
    # agents.type and the UI shows the skill panel only for it.
    type: AgentType = "deep agent"

    # Concrete subclasses set this to their system prompt (passed to
    # create_deep_agent(system_prompt=...)). Skills come from the user's pool.
    instructions: str = ""

    # The agent's own approval gates (tool name → ask before each call), the
    # code twin of a YAML spec's ``hitl:`` — used when ``register_agent()``
    # passes no ``interrupt_on=``. Empty by default, like ``spec.hitl``: an
    # agent that declares none still gets the platform's baseline and locked
    # gates (``harness.tools.gates``). Declared on the class, as Omni does, so
    # the Agents tab can read the gates without building the agent. Read-only
    # everywhere, so the shared empty default is never mutated.
    hitl_gates: Mapping[str, bool] = {}

    # The main agent's own summarizer once built (None when its stack carries
    # none) — what a manual compaction of this agent's thread runs (plan 34).
    summarizer: Optional[ConfigurableSummarizationMiddleware] = None

    # A background task's node of the tree (plan 41), set per instance by the
    # task runner; the class default keeps an ordinary run's build unchanged.
    async_task_node: Optional[TaskNode] = None


    def __init__(self, *, config: Optional[Mapping[str, Any]] = None) -> None:
        super().__init__(config=config)

        # This run's conversation files, built on first use (see
        # `conversation_files`) and shared by the mounts and the file tools.
        self._conversation_files: Optional[ConversationFiles] = None

        # Agent components — populated during ensure_built()
        # Skill *sources* for create_deep_agent(skills=[...]): a virtual route, or a
        # (route, label) tuple. Labels render as "**<label> Skills**" in the prompt.
        self.skills_paths: list[str | tuple[str, str]] = []
        self.agent_md_paths: list[str] = []     # /memories/AGENTS.md — for create_deep_agent(memory=[...])
        # Bound lazily in ensure_built() so a HITL resume picks up the paused
        # checkpoint instead of a fresh saver.
        self.checkpointer: MemorySaver | None = None
        self.sub_agents: SubAgentsT = None
        self.agent: Any = None
        # Set by the async task runner (plan 41): build this node of the
        # sub-agent tree instead of the main agent. None for an ordinary run.
        self.async_task_node: Optional[TaskNode] = None

        # AGUI: the normalizer keys message_id on the per-run id (run_id),
        # falling back to the LangGraph thread_id.
        self.agui_emitter: AGUIEmitter = AGUIEmitter()
        self.agui_normalizer: AGUIStreamNormalizer = AGUIStreamNormalizer(
            thread_id=self.context.get("run_id")
            or self.run_config.get("configurable", {}).get("thread_id", "")
        )


    @property
    def compiled(self) -> Any:
        """The runnable assembled by ``register_agent()``. ``None`` until built."""
        return self.agent


    def reset_build(self) -> None:
        """Forget the assembled agent; ``ensure_built`` reassembles it with the
        current tools on the same checkpointer."""
        self.agent = None


    def _stream_config(self) -> Mapping[str, Any]:
        """``run_config`` plus the first-token callback: the only thing that sees
        a model call's streamed chunks, so ``UsageMetricsMiddleware`` can report
        time to first token."""
        return self._config_with_callback(FirstTokenCallback())


    # ---------------------------------------------------------------------
    # The run's facts, read by every part of the agent
    # ---------------------------------------------------------------------
    @property
    def async_task_id(self) -> Optional[str]:
        """The background task this run is (plan 41), or ``None`` for a chat turn.

        The runner puts it in the run context (``async_task_id``, the marker
        ``ask_user`` also checks); a task run never gets ``ask_user``."""
        value = (self.context or {}).get("async_task_id")
        return value if isinstance(value, str) and value.strip() else None


    @property
    def effort(self) -> EffortLevel | None:
        """The reasoning effort the user picked for this run, or ``None``.

        Read from the run context (``effort``, set by the bridge from the user
        message; a task run gets it from its launcher). An unknown value is
        ignored, so a malformed context can never reach the provider."""
        return parse_effort((self.context or {}).get("effort"))


    @property
    def interactive(self) -> bool:
        """Whether someone is there to answer this run (``ask_user``'s gate).

        Absent means a chat turn: the bridge sends ``False`` only for a run with
        no one watching it (a scheduled task)."""
        return bool((self.context or {}).get("interactive", True))


    # ---------------------------------------------------------------------
    # Models (plan 47): slots, overrides, built on the run's keys
    # ---------------------------------------------------------------------
    @classmethod
    def main_model_spec(cls) -> str | None:
        """The ``provider:model`` this agent's main model is, without building it.

        Answers the composer's "how hard may it think" question (the efforts
        that model accepts). ``None`` when the class cannot say; a code-defined
        agent overrides it, a YAML agent's spec states it."""
        return None


    def default_main_model(self) -> str | None:
        """This agent's main model spec as declared (before any override); a YAML agent's spec states it."""
        return type(self).main_model_spec()


    def model_slots(self) -> List[ModelSlot]:
        """``main`` and every sub-agent of the tree, with the model each declares (or inherits).

        Reads the tree from ``register_subagents()`` without building the agent:
        the model fields of a sub-agent never depend on the run's tools.
        """
        return tree_slots(self.default_main_model(), self.register_subagents())


    def required_providers(self) -> set[str]:
        """The providers of every model the tree runs, the user's overrides applied —
        a sub-agent that declares no model follows the (possibly overridden) one above it."""
        main, tree = apply_model_overrides(self.default_main_model(), self.register_subagents(), self.model_overrides)
        if not isinstance(main, str) or not main:
            return set()
        return {
            provider for slot in tree_slots(main, tree)
            if (provider := provider_of(slot.default_spec)) is not None
        }


    def _resolve_model(self, model: Any) -> Any:
        """A spec becomes its chat model on this run's keys; an instance (tests) passes through."""
        return self.chat_model(model) if isinstance(model, str) else model


    # ---------------------------------------------------------------------
    # Lifecycle hooks (load_skills / load_agent_md: deep_agent_mounts)
    # ---------------------------------------------------------------------
    def register_subagents(self) -> SubAgentsT:
        """Override to instantiate nested sub-agents."""
        return None


    @abstractmethod
    def register_agent(self) -> Any:
        """
        Build and return the main agent runnable.

        All lifecycle state is populated before this is called:
            self.skills_paths    — paths for create_deep_agent(skills=[...])
            self.agent_md_paths  — paths for create_deep_agent(memory=[...])
            self.checkpointer    — the thread's durable saver (MemorySaver without a thread)
            self.sub_agents      — nested agents (or None)
            self.tools           — this run's selected tools (native and MCP)

        Call ``self.build_deep_agent(...)`` rather than ``create_deep_agent``
        directly — it injects the workspace backend, its permission ladder, the
        builtins, the composed system prompt and the approval gates, none of
        which a subclass should assemble by hand.
        """
        return None


    # ---------------------------------------------------------------------
    # Build (used by ``astream`` and the HITL resume endpoint)
    # ---------------------------------------------------------------------
    async def ensure_built(self) -> None:
        """Rehydrate the per-thread checkpointer, then run the lifecycle hooks in
        order and assemble the agent.

        Idempotent: safe to call multiple times — once ``self.agent`` exists it
        returns immediately. The HITL ``/resume`` endpoint invokes this directly
        so it can read ``self.compiled.get_state(...)`` before issuing the resume
        command; ``astream`` calls it too, sharing the same build path.
        """
        if self.checkpointer is None:
            # Durable saver when this run has a thread; None otherwise, and the
            # ephemeral MemorySaver below takes over.
            self.checkpointer = self._durable_checkpointer()
        if self.agent is not None:
            return
        logger.info("deep_agent_build_started", "Deep agent build started", agent_slug=self.name)
        self.has_canvas_documents = await self._probe_canvas_documents()
        if self.checkpointer is None:
            self.checkpointer = MemorySaver()
        self.skills_paths   = self.load_skills()
        self.agent_md_paths = self.load_agent_md()
        self.sub_agents     = self.register_subagents()
        self.agent          = self.register_agent()
        logger.info(
            "deep_agent_build_completed",
            "Deep agent build completed",
            agent_slug=self.name,
            skills_count=len(self.skills_paths),
            agent_md_count=len(self.agent_md_paths),
            has_subagents=self.sub_agents is not None,
        )
