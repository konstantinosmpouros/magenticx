"""What a deep agent's run can see: its workspace mounts and the assets on them.

Part of :class:`harness.abstractions.deep_agent.agent.DeepAgent`. One place answers
which virtual routes a run mounts — the conversation's files, ``/reference/``,
the skill sources (``/platform_skills/``, ``/skills/``, ``/default_skills/``)
and the ``/memories/AGENTS.md`` index — so the mount, its write-deny rule and
the prompt section describing it all derive from the same answer.
"""
from collections.abc import Mapping
from pathlib import Path
from typing import Optional

from deepagents.backends import CompositeBackend

from harness.conversation_files import ConversationFiles, ConversationFileStore
from harness.filesystem import build_workspace_backend, layout, resolve_branch_thread_id
from harness.memory import get_memory_pool, has_memory_pool


class MountsMixin:
    """The workspace backend of a run and the asset-discovery hooks.

    Mixed into ``DeepAgent``; reads the run's ``context``, ``run_config``,
    ``name`` and ``use_memory`` from the agent. ``load_skills`` and
    ``load_agent_md`` are lifecycle hooks ``ensure_built`` calls.
    """

    # This run's conversation files, built on first use (see `conversation_files`).
    _conversation_files: Optional[ConversationFiles] = None


    # ---------------------------------------------------------------------
    # The conversation's files
    # ---------------------------------------------------------------------
    @property
    def conversation_files(self) -> ConversationFiles:
        """This run's view of its conversation's files (plan 36).

        One instance per run, so the mounts, ``view_image`` and
        ``present_artifact`` share it — the uploads are listed once per run
        however many of them look. ``user_id`` and ``conversation_id`` come
        from ``self.context``, which ``BaseAgent._validate_context_config``
        guarantees. The files are the run's **branch**'s (its checkpoint
        thread; a task's is its orchestrator's), and each write is logged
        under the answer the run belongs to, which is what a later fork cuts
        on.
        """
        if self._conversation_files is None:
            ctx = self.context
            # A task's run_id is its own; the answer it works for is the orchestrator's.
            answer_id = ctx.get("branch_message_id") or ctx.get("run_id")
            self._conversation_files = ConversationFiles(
                user_id=ctx["user_id"],
                conversation_id=ctx["conversation_id"],
                agent_slug=self.name,
                store=ConversationFileStore(
                    get_memory_pool(),
                    branch=resolve_branch_thread_id(ctx, self.run_config),
                    message_id=str(answer_id) if answer_id else None,
                ),
                run_id=ctx.get("run_id"),
                branch_message_id=str(answer_id) if answer_id else None,
            )
        return self._conversation_files


    async def _watch_live_pages(self) -> None:
        """Let the stream open a live page's card when the model starts to change the page.

        The pages are read once per stream, a resumed one included. Not for a
        background task: its stream is not the chat's.
        """
        ctx = self.context or {}
        if not (ctx.get("user_id") and ctx.get("conversation_id") and self.async_task_id is None and has_memory_pool()):
            return
        await self.conversation_files.load_pages()
        self.agui_normalizer.page_cards = self.conversation_files.page_cards


    def _build_composite_backend(self) -> CompositeBackend:
        """This run's ``CompositeBackend``, built by the workspace builder.

        The mount layout (virtual routes → per-(user, agent, conversation)
        roots) and its write-deny ladder live together in
        ``harness.filesystem.workspace`` — co-located because the permissions
        target the mount routes and must stay in sync. The agent only decides
        *policy* here: the resolved ``self.use_memory`` toggle (drops the
        ``/memories/`` mount when off). Permissions are applied in
        ``build_deep_agent`` via ``workspace_write_deny(...)`` (the
        ``WORKSPACE_WRITE_DENY`` ladder plus the rules for the optional
        mounts this run has).

        deepagents 0.7 takes a backend instance only (factories were removed),
        so the builder's factory is called once here, per build — each request
        builds its own agent, so the instance is never shared across runs.
        """
        factory = build_workspace_backend(
            user_id=self.context["user_id"],
            agent_slug=self.name,
            files=self.conversation_files,
            use_memory=self.use_memory,
            reference_dir=self.reference_dir,
            reference_namespace=self.reference_namespace,
            reference_files=self.reference_files,
            default_skills_dir=self.default_skills_dir,
            declared_skills=self.declared_skills,
            platform_skills_dir=self.platform_skills_dir,
            # The shared scratch store is keyed by the branch (plan 41 §3.7): a
            # task run (its own thread) reads its root's ``branch_thread_id``
            # from the context, so the whole tree shares one scratch.
            branch_thread_id=resolve_branch_thread_id(self.context, self.run_config),
        )
        return factory(None)


    # ---------------------------------------------------------------------
    # /reference/
    # ---------------------------------------------------------------------
    @property
    def reference_dir(self) -> Optional[Path]:
        """Folder to mount read-only at ``/reference/``, or ``None`` for no mount.

        A hook for definition-bundled material the agent should be able to read
        on demand. ``None`` by default: an agent written in code has no such
        folder, and its package directory holds source, which must never be
        readable from a run. **Platform** declarative agents override this with
        their own image directory.
        """
        return None


    @property
    def reference_namespace(self) -> tuple[str, ...] | None:
        """Store namespace to mount read-only at ``/reference/``, or ``None``.

        The database-backed twin of :attr:`reference_dir`, for a **user-authored**
        agent: its definition is rows in ``agent_runtime``, not a folder, so the
        mount is a ``StoreBackend`` over ``(user_id, agent_slug)``.

        Exactly one of the two is ever set. Kept as separate hooks rather than
        one polymorphic "source" because they mount different backend classes,
        and collapsing them would hide which agents can still be tampered with
        on disk and which cannot.
        """
        return None


    @property
    def reference_files(self) -> Mapping[str, str] | None:
        """In-memory files to mount read-only at ``/reference/``, or ``None``.

        The third source, for a **trial** of an uncommitted draft (plan 40): its
        definition is neither in the image nor saved, only in the request.
        """
        return None


    @property
    def _has_reference(self) -> bool:
        """Whether this run mounts ``/reference/`` at all, from either source.

        The mount, the write-deny rule and the prompt section all derive from
        this one answer — testing only the directory would leave the prompt
        advertising a route a custom agent's run did not mount, and the deny
        rule pointing at nothing. Same shape as :attr:`_has_default_skills`, for
        the same reason.
        """
        return (
            self.reference_dir is not None
            or self.reference_namespace is not None
            or self.reference_files is not None
        )


    # ---------------------------------------------------------------------
    # Skills and memory (lifecycle hooks)
    # ---------------------------------------------------------------------
    def load_skills(self) -> list[str | tuple[str, str]]:
        """Skill sources the agent should expose at startup, in precedence order.

        ``/skills/`` (tier ②) resolves against this (user, agent)'s
        ``agent_skills`` rows — ONLY the skills the user explicitly enabled for
        the pair. The central registry is never mounted; users browse it in the
        Skills tab.

        When the agent ships with skills of its own (``default_skills_dir``),
        ``/default_skills/`` (tier ①) is appended. **Order matters:** deepagents
        loads sources left to right and later sources win on a name clash, so the
        defaults go last — a user cannot neutralise a skill the agent ships with
        by putting a same-named one in their pool. The mount is also write-denied,
        so "add to, never remove" holds structurally rather than by UI convention.

        Both sources carry an explicit label because deepagents derives one from
        the path otherwise, and a bare ``/skills/`` derives ``Skills`` — rendering
        as the duplicative "**Skills Skills**" its own docs warn about.
        """
        sources: list[str | tuple[str, str]] = []
        if self.platform_skills_dir is not None:
            # First = lowest precedence: the platform's document skills (plan
            # 44) are there for every agent, but an agent's own or a user's
            # skill of the same name wins.
            sources.append(("/platform_skills/", "Platform"))
        sources.append(("/skills/", "Your"))
        if self._has_default_skills:
            sources.append(("/default_skills/", "Built-in"))
        return sources


    @property
    def platform_skills_dir(self) -> Path | None:
        """The platform skills folder this run mounts (plan 44), or ``None``.
        One answer for the mount, the write-deny rule, the skills source and
        the prompt line."""
        return layout.platform_skills_root()

    @property
    def _has_default_skills(self) -> bool:
        """Whether this run mounts ``/default_skills/`` at all.

        Two sources satisfy it — a bundled directory for a platform agent, pool
        names for a user-authored one — so the mount, the write-deny rule and
        the prompt section all derive from this single answer. Testing the
        directory alone would drop a custom agent's whole tier ① and, worse,
        leave the prompt advertising a route the run did not mount.
        """
        return self.default_skills_dir is not None or bool(self.declared_skills)


    @property
    def declared_skills(self) -> tuple[str, ...]:
        """Tier ① skill names resolved from the user's pool, for agents whose
        shipped skills are pool entries rather than a bundled directory.

        Empty by default: an agent defined in code declares its skills in code.
        Declarative agents override it.
        """
        return ()


    @property
    def default_skills_dir(self) -> Optional[Path]:
        """Directory of skills this agent ships with, or ``None`` for none.

        A policy hook, like :attr:`reference_dir`. ``None`` by default: an agent
        defined in code declares its skills in code. A **platform** declarative
        agent resolves it straight out of its global folder; a user-authored one
        has no folder and uses :attr:`declared_skills` instead.
        """
        return None


    def load_agent_md(self) -> list[str]:
        """This (user, agent)'s memory index file.

        Resolved through the CompositeBackend ``/memories/`` route, a view over
        this (user, agent)'s ``agent_memories`` rows that derives the index on
        read; the ``remember`` tool maintains the entries (one summary line per
        memory, pointing at ``entries/``) and deepagents' MemoryMiddleware
        injects it as always-on context.

        Returns ``[]`` when memory is disabled for this run (``self.use_memory``
        False, threaded from the user's preference) so ``create_deep_agent``
        receives no always-on memory file — paired with omitting the
        ``/memories/`` mount in ``_build_composite_backend``.
        """
        if not self.use_memory:
            return []
        return ["/memories/AGENTS.md"]
