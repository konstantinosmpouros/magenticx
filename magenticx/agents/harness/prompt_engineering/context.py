"""The facts a system prompt is allowed to depend on.

Every platform-owned prompt section is a pure function of this object. That is
the whole point: a section can only describe a mount or a tool that the run
actually has, because the same flags that build the mounts fill this in.

Advertising a capability that is not there is worse than saying nothing — the
agent tries it, gets an error, and then distrusts the rest of its prompt. The
filesystem permission ladder already works this way
(``workspace_write_deny(include_reference=...)`` derives from the same flag as
the mount); this mirrors it for the prompt.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class PromptContext:
    """What this run actually has. Defaults are the empty run: nothing mounted."""

    #: ``/memories/`` is mounted and ``remember`` / ``forget`` are attached.
    use_memory: bool = False
    #: There is a conversation, so the ``/conversation/`` mounts exist along
    #: with the tools that point into them.
    has_conversation: bool = False
    #: ``/reference/`` is mounted — the agent's own definition folder. Only
    #: declarative agents have one; a code-defined agent's package is source.
    has_reference: bool = False
    #: ``/default_skills/`` is mounted (skills the agent ships with).
    has_default_skills: bool = False
    #: ``/platform_skills/`` is mounted (every deep agent's document skills, plan 44).
    has_platform_skills: bool = False
    #: ``user_guide`` is attached: the image has the app's user guide.
    has_user_guide: bool = False
    #: ``user_setup`` is attached: what the user has set up can be looked at.
    has_user_setup: bool = False
    #: Cross-conversation recall is opted in.
    search_past_convs: bool = False
    #: The run can reach tools that hand out source ids (they have an
    #: extractor in ``harness.sources``), so citing them is explained.
    has_source_tools: bool = False
    #: The tool list is fixed and the rest is reached through ``use_tool``
    #: (plan 59): every agent built by ``build_deep_agent``.
    tools_on_demand: bool = False
    #: ``look_back`` is attached: a user's conversation, a sub-agent's run in one included.
    can_look_back: bool = False
    #: The sandbox is enabled, so ``execute`` exists.
    sandbox_enabled: bool = False
    #: This agent has sub-agents, so the "only the orchestrator presents"
    #: rule is worth stating. The rule is platform-wide — the normalizer drops
    #: a sub-agent's ``present_artifact`` for every deep agent — but it only
    #: *applies* to an agent that can delegate, and is noise to one that cannot.
    has_subagents: bool = False
    #: ``ask_user`` is attached: an interactive run with a conversation.
    has_ask_user: bool = False
    #: The run may work on canvas comments (plan 44 v2): the agent the user
    #: talks to, in a conversation. Said before there is any document too, so
    #: that making the first one does not change the prompt.
    has_canvas_comments: bool = False
    #: The working method is stated (``method_prompt``): how to approach a
    #: task, use tools, check the result and stop, plus the one statement of
    #: how the prompt's sources rank. On for every deep agent run; an agent
    #: whose own instructions carry a complete method of their own can switch
    #: it off in ``DeepAgent.prompt_context()``.
    working_method: bool = False
    #: Every deep agent run in a conversation narrates its work between tool
    #: calls (``progress_prompt``): the user follows it live, in the chat or,
    #: for a background task, in its task panel.
    narrate_progress: bool = False
    #: The run is a background sub-agent task. Its goal is the brief it was
    #: given, it cannot ask the user, its text is shown in its task panel and
    #: its last message is the result handed back to its parent, so the method
    #: and the narration sections use their sub-agent wording.
    is_subagent: bool = False
    #: The user can send messages while this run works and the run reads them
    #: at its next step (``harness.middlewares.steering``), so how to treat
    #: one is worth explaining (``steering_prompt``).
    reads_interjections: bool = False
    #: The already-composed personalization block, or "" when inactive. Passed
    #: through rather than rebuilt here — ``harness.personalization`` owns its
    #: wording and hardening.
    personalization: str = ""


__all__ = ["PromptContext"]
