"""What a deep agent's prompt says about its run, and the clock on its input.

Part of :class:`harness.abstractions.deep_agent.agent.DeepAgent`. ``prompt_context``
reads every flag the prompt composer needs from the same place that builds the
thing it names, so no section advertises a mount or tool the run lacks; the
clock rides the run's new user message (``astream``), never the system
prompt, so the cached prompt prefix does not change every minute.
"""
from collections.abc import Mapping, Sequence
from datetime import datetime, timezone
from typing import Any, Optional

from langgraph.types import Command

from core.settings import settings
from harness.filesystem import layout
from harness.middlewares import steering_available
from harness.personalization import build_personalization_prompt
from harness.prompt_engineering import PromptContext
from harness.prompt_engineering.local_time import parse_client, parse_locale, parse_time_zone, stamp_run_input
from harness.sources import has_extractor


class PromptMixin:
    """The run's prompt context and its time-stamped input.

    Mixed into ``DeepAgent`` (before ``BaseAgent``, whose ``astream`` this one
    wraps); reads the run's ``context``, ``tools``, ``use_memory``,
    ``personalization`` and the mount answers from the agent.
    """

    def message_clock(self) -> tuple[str | None, str | None]:
        """The user's time zone and locale for this run's ``<context>`` line.

        From the run context — a task node's comes from the context it
        inherited from its launcher — re-validated fail-closed; ``None`` for
        either when unknown or malformed.
        """
        ctx = self.context or {}
        return parse_time_zone(ctx.get("time_zone")), parse_locale(ctx.get("locale"))

    def message_client(self) -> str | None:
        """The app this run's message was sent from, ``web`` or ``app``; ``None`` when nobody sent it from one."""
        return parse_client((self.context or {}).get("client"))

    async def astream(self, payload: Mapping[str, Any], *, command: Optional[Command] = None) -> Any:
        """Stream the run, with the time on its new user message.

        The clock is not in the system prompt (that would change the cached
        prefix every minute): the run's new user message carries it as a
        ``<context>`` line (``local_time.stamp_run_input``), which the
        checkpoint then keeps with the message, so later turns replay it
        unchanged. Every run with input goes through here — a chat turn, an
        edit/retry fork, a "Try it" trial, a background task's brief or
        follow-up. A HITL resume (``command``) adds no message, so no line.
        """
        if command is None:
            time_zone, locale = self.message_clock()
            messages = payload.get("messages") if isinstance(payload, Mapping) else None
            if isinstance(messages, (list, tuple)):
                payload = {
                    **payload,
                    "messages": stamp_run_input(
                        messages, now=datetime.now(timezone.utc), time_zone=time_zone, locale=locale,
                        client=self.message_client(),
                    ),
                }
        async for frame in super().astream(payload, command=command):
            yield frame


    def prompt_context(
        self,
        *,
        has_subagents: bool = False,
        tools: Sequence[Any] | None = None,
    ) -> PromptContext:
        """What this run has, for the prompt composer to describe.

        Every field is read from the same flag that builds the thing it names,
        so a section can never advertise a mount or tool the run lacks. Override
        to suppress a section for one agent — returning a context with
        ``use_memory=False`` drops the memory block without touching the mount.
        ``tools`` are the tools this prompt's agent really gets (a task node's
        narrowed set); the agent's own when omitted.
        """
        ctx = self.context or {}
        run_tools = self.tools if tools is None else tools
        return PromptContext(
            use_memory=self.use_memory,
            has_subagents=has_subagents,
            has_conversation=bool(ctx.get("conversation_id")),
            # Every deep agent in a conversation narrates its work: the one the
            # user talks to in the chat, a background task in its drill-down
            # (whose last message is still the result for its parent).
            narrate_progress=bool(ctx.get("conversation_id")),
            is_subagent=self.async_task_id is not None,
            # Every deep agent, main or task, works by the same method; its
            # clauses follow the other flags here, so it names only what exists.
            working_method=True,
            # The same gate as the tool's builder (a user, a conversation, an
            # interactive run): the rule never describes a tool the run lacks.
            has_ask_user=(
                bool(ctx.get("user_id") and ctx.get("conversation_id"))
                and self.interactive
                and self.async_task_id is None
            ),
            # The comment tools' own gate (``NativeToolContext.comments_available``).
            has_canvas_comments=(
                bool(ctx.get("user_id") and ctx.get("conversation_id"))
                and self.has_canvas_documents
                and self.async_task_id is None
            ),
            has_reference=self._has_reference,
            has_default_skills=self._has_default_skills,
            has_platform_skills=self.platform_skills_dir is not None,
            has_user_guide=bool(layout.user_guide_pages()),
            # The tool's own gate (``NativeToolContext.conversation_caller``).
            has_user_setup=(
                ctx.get("manage_conversations") is True
                and bool(ctx.get("conversation_id") and ctx.get("run_id"))
                and self.interactive
                and self.async_task_id is None
            ),
            search_past_convs=bool(ctx.get("search_past_convs")),
            # The same check SourcesMiddleware makes: the citing rule is stated
            # only when a web search tool will really hand out source ids.
            has_source_tools=any(
                has_extractor(name, web_search=self.is_web_search_tool(name))
                for name in (getattr(tool, "name", None) for tool in run_tools or ())
            ),
            sandbox_enabled=settings.filesystem.sandbox_execution_active,
            # The steering middleware's own gate; a task node never steers.
            reads_interjections=(
                self.async_task_id is None and steering_available(ctx, interactive=self.interactive)
            ),
            personalization=build_personalization_prompt(self.personalization),
        )
