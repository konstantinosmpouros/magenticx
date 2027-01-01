"""Assembling a deep agent's graph: the main agent's, or one background task's node.

Part of :class:`harness.abstractions.deep_agent.agent.DeepAgent`. The one place
``create_deep_agent`` is called: :meth:`GraphBuildMixin.build_deep_agent`
injects what every deep agent shares — the workspace backend and its
write-deny rules, the built-in tools, the composed system prompt, the platform
middleware and the approval gates — and, when the run is a background task
(plan 41), builds that task's node of the sub-agent tree instead, from the same
pieces.
"""
from collections.abc import Mapping, Sequence
from typing import Any, Optional

from deepagents import create_deep_agent

from core.logging import get_logger
from harness.abstractions.deep_agent.middleware import ensure_planning_and_filesystem
from harness.abstractions.deep_agent.tools import unique_by_name, without_ask_user
from harness.abstractions.subagent_tree import (
    SUBAGENTS_KEY,
    apply_model_overrides,
    validate_subagent_tree,
)
from harness.async_tasks.specs import disable_blocking_general_purpose, resolve_chain, top_level
from harness.commands import command_permissions
from harness.filesystem import workspace_write_deny
from harness.middlewares import (
    SteeringMiddleware,
    build_steering_middleware,
    exclude_stock_summarization,
    find_summarizer,
)
from harness.personalization import build_personalization_prompt
from harness.prompt_engineering import (
    compose_system_prompt,
    compose_task_prompt,
    describe_sections,
    task_sections,
)
from harness.prompt_engineering.prompts.capabilities_prompt import delegating_subagent_prompt

logger = get_logger(__name__)

SubAgentsT = Sequence[Mapping[str, Any]] | None


class GraphBuildMixin:
    """``build_deep_agent`` and the background task node it may build instead.

    Mixed into ``DeepAgent``; uses every other part of it — the mounts, the
    middleware stack, the tools and approvals, the prompt context and the task
    identity — and the run's ``context``, ``tools``, ``hitl_gates``,
    ``model_overrides``, ``checkpointer`` and ``async_task_node``.
    """

    def build_deep_agent(
        self,
        *,
        model: Any,
        system_prompt: Any = None,
        subagents: SubAgentsT = None,
        interrupt_on: dict[str, Any] | None = None,
        middleware: Optional[list[Any]] = None,
    ) -> Any:
        """Assemble the runnable with the fixed, plug-and-play filesystem wiring
        injected from the base — memory, skills, the per-(user, agent,
        conversation) CompositeBackend, and its permission ladder. These are
        identical for every deep agent; only the on-disk roots vary, computed
        per (user, agent, conversation) at tool-call time. Concrete agents call
        this from ``register_agent()`` and supply only what differs: model,
        system prompt, sub-agents, and HITL gating. Agent-specific tools come
        from ``self.tools`` (populate them via ``attach_tools()``).

        Middleware is per-implementation: ``middleware`` defaults to
        ``default_middleware(model, backend)``; pass an explicit list (or
        override ``default_middleware``) to customise the stack. deepagents
        always auto-injects its own stock ``SummarizationMiddleware``, so we
        drop it here — our tuned summarizer in the stack becomes the only one
        (and if the stack carries none, the agent simply runs without
        auto-compaction).
        """
        # The user's per-slot choices (plan 47 §3.5), then the main model on
        # the run's keys: its window, reasoning summary and spec ride the
        # instance (``build_chat_model``), so nothing below resolves a string.
        model, subagents = apply_model_overrides(model, subagents, self.model_overrides)
        backend = self._build_composite_backend()

        # Selection already happened in _filter_live_tools; builtins are appended
        # here and are structurally out of reach of any user disable.
        resolved_tools = unique_by_name([*self.tools, *self._builtin_tools()])

        # `is not None` and not truthiness: a spec that deliberately declares no
        # gates passes `{}` and must stay empty rather than falling back to the
        # class attribute. The layer order itself lives in harness.tools.gates.
        own_gates = interrupt_on if interrupt_on is not None else self.hitl_gates

        # Derived from the same flag as the mount, so a rule can never point at a
        # route this run didn't mount. A slash command can only add rules here
        # (read-only), never lift one.
        permissions = workspace_write_deny(
            include_reference=self._has_reference,
            include_default_skills=self._has_default_skills,
            include_platform_skills=self.platform_skills_dir is not None,
        ) + command_permissions(self.command_spec)

        # A background task's run (plan 41) builds its node of the tree, from
        # the same backend, tools, gates and rules as the main agent's.
        if self.async_task_node is not None:
            return self._build_task_node(
                model=model,
                subagents=subagents,
                backend=backend,
                tools=resolved_tools,
                own_gates=own_gates,
                permissions=permissions,
            )

        # Fails the build loudly on a tree no task run could rebuild.
        validate_subagent_tree(subagents or [])
        model = self._resolve_model(model)
        delegates = self._has_task_identity()
        stack = middleware if middleware is not None else self.default_middleware(model, backend)
        stack = self._run_middleware(stack)  # guarantee on the main agent
        # Steering (SSE plan, phase 5): a message the user sends while this run
        # works is read at its next step. The main agent only — a background
        # task never reads the user's composer — and only an interactive run.
        steering = build_steering_middleware(self.context, interactive=self.interactive)
        if steering is not None and not any(isinstance(m, SteeringMiddleware) for m in stack):
            stack.append(steering)
        # First, so their look at a finished reply comes after every other one's and
        # sending the model back skips none of them.
        stack[:0] = [self.live_pages_middleware(), self.workflow_builds_middleware()]
        self.summarizer = find_summarizer(stack)
        exclude_stock_summarization(model)

        # The agent's own instructions lead; the platform sections are appended
        # by the composer, which owns their order. Every section is empty when
        # its feature is off, so an agent with nothing enabled composes to
        # exactly the instructions it was given.
        prompt_context = self.prompt_context(has_subagents=bool(subagents) and delegates)
        self.bind_prompt_layout(stack, system_prompt, build_personalization_prompt(self.personalization), resolved_tools)
        system_prompt = compose_system_prompt(system_prompt, prompt_context)
        logger.info(
            "deep_agent_prompt_composed",
            "Composed the system prompt from the agent's instructions",
            agent_slug=self.name,
            sections=describe_sections(prompt_context),
            personality=self.personalization.personality,
            has_custom_instructions=self.personalization.has_custom_instructions,
        )

        # The approval modes (plan 39 A): every tool reaches deepagents' approval
        # middleware with a per-call rule, and the mode is pinned into the state
        # before each model call. Today's merged map stays the fallback for a run
        # that got no mode.
        interrupt_on = self._approval_wiring(resolved_tools, own_gates, stack)
        stack = ensure_planning_and_filesystem(stack, backend, permissions)

        # Every sub-agent, the general-purpose one included, is a background
        # task (plan 41): its task tools are the only way to delegate.
        # deepagents' own blocking general-purpose sub-agent (and its `task`
        # tool) is switched off for the model in every case.
        if delegates:
            launch_token = self._launch_token()
            stack.append(self._task_middleware(
                top_level(subagents, self.skills_paths),
                parent_path=(),
                launch_token=launch_token,
            ))
            stack.append(self._talk_middleware(launch_token, has_children=True))
        disable_blocking_general_purpose(model)
        stack = self._put_on_demand(stack, resolved_tools)

        return create_deep_agent(
            model=model,
            name=self.name,
            tools=resolved_tools,
            # Ours alone. deepagents 0.6.x appended its base prompt here, and the
            # build kept it through 0.7; the working method (``method_prompt``)
            # now owns what it said, and it contradicted the narration section
            # ("don't say 'I'll now do X'") and repeated the ask and progress rules.
            system_prompt=system_prompt,
            subagents=None,
            interrupt_on=interrupt_on,
            middleware=stack,
            # Fixed filesystem — same mounts + permissions for every deep agent.
            memory=self.agent_md_paths,
            skills=self.skills_paths,
            backend=backend,
            # The rules ride our filesystem middleware (in ``stack`` and every
            # task node's): deepagents 0.7 would refuse them on its own one
            # while sandbox execution is on (harness.filesystem.middleware).
            context_schema=self.context,
            checkpointer=self.checkpointer,
            store=None,
        )


    def _build_task_node(
        self,
        *,
        model: Any,
        subagents: SubAgentsT,
        backend: Any,
        tools: Sequence[Any],
        own_gates: Mapping[str, Any] | None,
        permissions: list[Any],
    ) -> Any:
        """The graph of one background task: its node of the sub-agent tree.

        Resolved down the tree: the model defaults to the one above it, the
        tools to the ones above it (never ``ask_user``; a spec can only narrow
        them), the gates are the run's re-resolved for its tools with its own
        on top. It
        is then built as a deep agent of its own — planning, our filesystem
        with the write-deny rules, our summarizer, the platform middleware —
        on the same workspace backend as the agent, and, when it has children,
        with its own task tools whose ``graph_id`` paths continue its own.
        """
        node = self.async_task_node
        if node is None:
            raise RuntimeError("_build_task_node needs async_task_node")
        validate_subagent_tree(subagents or [])
        chain = resolve_chain(subagents, self.skills_paths, node.path)
        node_model = model
        node_tools: list[Any] = without_ask_user(tools)
        for level in chain:
            node_model = level.get("model") or node_model
            node_tools = without_ask_user(level["tools"]) if "tools" in level else node_tools
        node_tools = unique_by_name([*node_tools, *self.look_back_tools()])
        # This node's model on the task run's keys (fetched from the bridge for its owner).
        node_model = self._resolve_model(node_model)
        spec = chain[-1]
        gates = self._subagent_gates(node_tools, spec.get("interrupt_on"), own_gates)
        children = [child for child in (spec.get(SUBAGENTS_KEY) or []) if isinstance(child, Mapping)]
        system_prompt = str(spec.get("system_prompt") or "")
        stack: list[Any] = [
            self.tool_error_middleware(),
            self.build_summarization_middleware(node_model, backend),
            *(spec.get("middleware") or []),
        ]
        launch_token = self._launch_token()
        # Every task can talk with the agent that started it, with or without sub-agents.
        stack.append(self._talk_middleware(launch_token, has_children=bool(children)))
        if children:
            stack.append(self._task_middleware(children, parent_path=node.path, launch_token=launch_token))
            system_prompt = delegating_subagent_prompt(system_prompt)
        # The task's own platform sections: the working method in its sub-agent
        # wording, how to work with the shared files and how to narrate for its
        # task panel (its last message stays the result handed back to its parent).
        prompt_context = self.prompt_context(has_subagents=bool(children))
        own_instructions = system_prompt
        system_prompt = compose_task_prompt(system_prompt, prompt_context)
        stack = self._run_middleware(ensure_planning_and_filesystem(stack, backend, permissions))
        self.bind_prompt_layout(stack, own_instructions, tools=node_tools)
        # The same live approval mode as the main agent: a background task follows
        # the conversation's mode from its next model call.
        gates = self._approval_wiring(node_tools, {**(own_gates or {}), **(spec.get("interrupt_on") or {})},
                                      stack, legacy=gates)
        self.summarizer = find_summarizer(stack)
        stack = self._put_on_demand(stack, node_tools)
        exclude_stock_summarization(node_model)
        disable_blocking_general_purpose(node_model)
        logger.info(
            "async_task_node_built",
            "Built a background task's node of the sub-agent tree",
            agent_slug=self.name,
            task_id=node.task_id,
            depth=node.depth,
            has_children=bool(children),
            tool_count=len(node_tools),
            sections=[name for name, _ in task_sections(prompt_context)],
        )
        return create_deep_agent(
            model=node_model,
            name=self.name,
            tools=node_tools,
            system_prompt=system_prompt,
            subagents=None,
            interrupt_on=gates,
            middleware=stack,
            memory=None,
            skills=list(spec["skills"]) if spec.get("skills") else None,
            backend=backend,
            context_schema=self.context,
            checkpointer=self.checkpointer,
            store=None,
        )
