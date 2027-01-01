"""What a detached run sends the agents service: its history and its config.

Split out of the run manager so the manager keeps the run's lifecycle and this
module the one question of *what goes on the wire*: which messages (a delta
against the branch's checkpoint, a fork, or the full seed) and the shared
config block every leg of the run carries (the user's preferences, tool
choices, approval mode, personalization, effort, local time, model overrides,
commands and canvas edits).
"""

from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable, MessageTable, UserPreferencesTable
from core.logging import get_logger
from engine.agents import tool_prefs as agent_tool_prefs
from engine.agents.approval_modes import live_policy, run_mode
from engine.agents.command_agents import command_agent_context
from engine.agents.commands import command_context
from engine.agents import connectors
from engine.agents.mcp_access import ask_first_tool_keys, default_ask_first
from engine.agents.mcp_servers import filter_tool_config, installed_server_ids
from engine.agents.model_availability import RunModels
from engine.agents.trial_drafts import TrialAgent, TrialDraft, overlay_approvals, overlay_tools
from engine.automation.workflow_builds import workflow_build_context
# The module, not the name: it loads the run manager, which loads this module.
import engine.conversations.nested as nested
from engine.conversations.manage import may_manage_conversations
from engine.conversations.live_pages.ask import page_ask_context
from engine.documents.canvas_edit import canvas_edit_context
from engine.inference.effort import effort_context
from engine.inference.history import (
    answers_up_to,
    nearest_committed_ai,
    prepare_inference_history,
    serialise_message_with_images_for_agent,
    stacked_user_turn,
    with_interjections,
)
from engine.inference.local_time import local_time_context
from engine.inference.runs.decisions import run_is_interactive
from engine.inference.steering import interjections_by_answer
from engine.notifications.from_agent import may_notify_user

logger = get_logger(__name__)


def _effective_personalization(prefs_row: UserPreferencesTable | None) -> dict[str, Any]:
    """Reduce a preference row to the personalization payload a run should carry.

    Only *effective* data survives: the personality preset when non-default,
    and the custom-instruction text fields only while the user has the feature
    enabled and at least one field filled. Returns ``{}`` when nothing applies
    so the caller can omit the context key entirely — the agents service treats
    an absent key as "no personalization" (and re-validates whatever does
    arrive fail-closed).
    """
    if prefs_row is None:
        return {}
    payload: dict[str, Any] = {}

    personality = (prefs_row.personality or "").strip().lower()
    if personality and personality != "default":
        payload["personality"] = personality

    ci = prefs_row.custom_instructions if isinstance(prefs_row.custom_instructions, dict) else {}
    if ci.get("enabled"):
        fields = {
            key: value.strip()
            for key in ("nickname", "occupation", "traits", "about")
            if isinstance((value := ci.get(key)), str) and value.strip()
        }
        if fields:
            payload["custom_instructions"] = fields

    return payload

@dataclass(frozen=True)
class RunHistory:
    """The messages one run sends on its first leg, and how they relate to the checkpoint.

    ``payload_mode`` is ``delta_resume``, ``delta_fork`` or ``full_seed`` (see
    :func:`plan_run_history`); ``fork_from`` is set only for ``delta_fork``.
    ``own_interjections`` are the steering messages this run itself carries,
    already appended to ``history``.
    """

    thread_id: str
    parent_user_message: MessageTable | None
    fork_from: dict[str, str] | None
    payload_mode: str
    history: list[dict[str, Any]]
    own_interjections: list[MessageTable]


async def plan_run_history(
    db: AsyncSession, run: MessageTable, conversation: ConversationTable, *, is_deep_agent: bool
) -> RunHistory:
    """Decide how to feed the agent this turn and build the messages it gets.

    Decide how to feed the agent this turn against its durable
    checkpoint thread (re-derived from the message tree):
      delta_resume — the branch thread already has committed state
        (a `send` continuing the leaf) → send only the new message.
      delta_fork — a fresh branch thread (edit/retry) whose fork
        point is a committed ancestor on the parent branch → send
        the new message + fork_from so the agent seeds the new
        thread from that checkpoint before running.
      full_seed — no committed checkpoint to resume/fork from (new
        conversation, pre-migration branch, shared_continue, or a
        fork target that never committed) → send the full
        reconstructed history, seeding a fresh checkpoint. The next
        turn on this branch is then delta. A nested conversation's
        starts with its parent's branch (engine/conversations/nested.py).
    thread_id is branch-scoped (shared across a branch's runs);
    run.id stays the per-run id (run_id below) the agents-service
    normalizer uses for AG-UI message_id + namespace bindings.
    """
    thread_id = run.checkpoint_thread_id or str(run.id)
    parent_user_message = next(
        (m for m in conversation.messages if m.id == run.parent_message_id), None
    )
    committed_ancestor = nearest_committed_ai(conversation.messages, run.parent_message_id)
    fork_from: dict[str, str] | None = None

    if (
        parent_user_message is not None
        and committed_ancestor is not None
        and committed_ancestor.checkpoint_thread_id == thread_id
    ):
        payload_mode = "delta_resume"
    elif parent_user_message is not None and committed_ancestor is not None:
        payload_mode = "delta_fork"
        fork_from = {
            "thread_id": committed_ancestor.checkpoint_thread_id,
            "checkpoint_id": committed_ancestor.checkpoint_id,
            # The answers up to the fork point: the new branch's
            # conversation files are cut there, like its state.
            "messages": answers_up_to(conversation.messages, committed_ancestor.id),
        }
    else:
        payload_mode = "full_seed"

    # Messages the user sent while answers ran (steering) are not
    # in the branch tree: a rebuilt history puts each in front of
    # the answer that read it, and this run's own — a retry carries
    # the retried answer's — follow its user message.
    if payload_mode == "full_seed":
        history_messages, history = prepare_inference_history(
            logger=logger,
            messages=conversation.messages,
            message_ids=run.streaming_message_path,
            include_input_paths=is_deep_agent,
        )
        answer_ids = [m.id for m in history_messages if m.sender == "ai"]
        interjections = await interjections_by_answer(db, [*answer_ids, run.id])
        history = [
            *await nested.parent_history(db, conversation, include_input_paths=is_deep_agent),
            *with_interjections(history_messages, history, interjections, include_input_paths=is_deep_agent),
        ]
    else:
        interjections = await interjections_by_answer(db, [run.id])
        history = [
            serialise_message_with_images_for_agent(message, include_input_paths=is_deep_agent)
            for message in stacked_user_turn(conversation.messages, parent_user_message)
        ]
    own_interjections = interjections.get(run.id, [])
    history.extend(
        serialise_message_with_images_for_agent(row, include_input_paths=is_deep_agent)
        for row in own_interjections
    )
    return RunHistory(
        thread_id=thread_id,
        parent_user_message=parent_user_message,
        fork_from=fork_from,
        payload_mode=payload_mode,
        history=history,
        own_interjections=own_interjections,
    )


async def build_request_config(
    db: AsyncSession,
    *,
    run: MessageTable,
    conversation: ConversationTable,
    user_id: str,
    agent: Any,
    trial_draft: TrialDraft | None,
    run_models: RunModels,
    parent_user_message: MessageTable | None,
    thread_id: str,
    fork_from: dict[str, str] | None,
) -> dict[str, Any]:
    """The shared config block forwarded to the run's /stream call and every /resume leg.

    Reads the user's preferences, tool choices and approval mode for this run
    and publishes the live approval policy the agent re-reads before each step.
    """
    # Per-user prefs, loaded once and threaded into the run context.
    # `search_past_convs` (opt-in) gates the deep agent's
    # cross-conversation `search_past_conversations` tool; `use_memory`
    # (on by default) gates its persistent memory (the /memories/
    # AGENTS.md + entries mount and the `remember` tool). Both default
    # to the no-row stance.
    prefs_row = (
        await db.execute(
            select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id)
        )
    ).scalar_one_or_none()
    search_past_convs = bool(prefs_row.search_past_convs) if prefs_row else False
    use_memory = bool(prefs_row.use_memory) if prefs_row else True
    if isinstance(agent, TrialAgent):
        # A never-created draft writes no memory under a slug that
        # has no agent yet (plan 40). A trial of a saved agent keeps
        # the user's setting: it is that agent's real memory.
        use_memory = False
    # Personalization (personality preset + custom instructions) from
    # the same row — only *effective* data is threaded: the preset
    # when non-default, the custom-instruction fields only while the
    # user has them enabled and non-empty. A run with no effective
    # personalization carries no `personalization` key at all, so
    # its agent prompt is byte-identical to the pre-feature one. The
    # agents service re-validates the payload fail-closed on its side.
    personalization = _effective_personalization(prefs_row)
    # The user's time zone and locale (a scheduled task's own zone
    # wins), so the agent states the date in the user's local time.
    # The time itself is the agents service's clock, never the browser's.
    local_time = await local_time_context(db, str(user_id), run.scheduled_task_id)
    if isinstance(agent, TrialAgent):
        # No saved rows belong to a draft that was never created.
        tool_config = {"enabled": [], "disabled": [], "approvals": {}}
    else:
        tool_config = await agent_tool_prefs.read_config(db, str(user_id), agent.slug)
    if trial_draft is not None:
        # The builder's MCP tool picks, for this run only (the
        # start kept only the user's own servers' tools).
        tool_config = overlay_tools(tool_config, trial_draft.tools)
    # Plan 39 B3: a gateway tool the user switched on reaches
    # the agent only while its server is in their Plugins
    # library. Declared tools come from the spec, not
    # `enabled`, so an agent-declared server still loads (Q6).
    tool_config = filter_tool_config(
        tool_config, await installed_server_ids(db, str(user_id))
    )
    # Plan 53: what a connector's own page leaves on is on for every agent,
    # except the tools this agent gave up.
    tool_config = connectors.switch_on(tool_config, await connectors.connector_tool_keys(db, str(user_id)))
    # Plan 46: "Ask first" is on by default for the tools of a
    # server the user added; an explicit choice wins.
    tool_config = default_ask_first(tool_config, await ask_first_tool_keys(db, str(user_id)))
    if trial_draft is not None:
        # The draft's Approvals choices, for this run only.
        tool_config = overlay_approvals(tool_config, trial_draft.approvals)
    # Plan 39: the mode this run starts in (a scheduled task's own,
    # else the conversation's, else the person's last), and the live
    # value the agent re-reads before every step — written now, so it
    # matches the run that is working.
    approval_mode = await run_mode(db, conversation, run.scheduled_task_id)
    # Plan 50 R10: a hidden (command) agent's run gets the command it
    # answers and the result its answer continues.
    agent_command = command_agent_context(
        agent, messages=conversation.messages, user_message_id=run.parent_message_id
    )
    allowed_tools = list(conversation.allowed_tools or [])
    await live_policy.publish(str(run.conversation_id), approval_mode,
                              tool_config.get("approvals") or {}, allowed=allowed_tools)

    # Shared config block forwarded to both the initial /stream call
    # and any /resume legs. thread_id keys the durable saver (branch-
    # scoped); run_id is the per-run identity for the AG-UI layer.
    base_request_config: dict[str, Any] = {
        "run_config": {
            "configurable": {"thread_id": thread_id},
        },
        "context": {
            "user_id": str(user_id),
            "conversation_id": str(run.conversation_id),
            "run_id": str(run.id),
            "search_past_convs": search_past_convs,
            "use_memory": use_memory,
            # Someone is watching this run and can answer it. A
            # scheduled task's run has nobody to resume a pause,
            # so its agent never gets `ask_user`.
            "interactive": run_is_interactive(run),
            # The agent may start conversations and tidy the user's (plan 57).
            **({"manage_conversations": True} if may_manage_conversations(run, conversation, agent) else {}),
            # The agent may send its user's phones a notification while it works.
            **({"notify_user": True} if may_notify_user(conversation, agent) else {}),
            # The agent may build workflows, and the draft this turn continues.
            **workflow_build_context(run, conversation, agent),
            # Which tool calls ask first (plan 39); the agent prefers
            # the live value in Redis, this is its fallback.
            "approval_mode": approval_mode,
            # What the user allowed for this chat; naming the list, even empty,
            # is what lets an approval offer it. A trial has nowhere to take a
            # tool back, so it never does.
            **({} if conversation.is_trial else {"chat_allowed_tools": allowed_tools}),
            # The user's per-agent tool choices, from chat_db,
            # decoded once by the agent's abstraction layer. They
            # ride the run config rather than being materialised on
            # the agents volume, exactly like the two above.
            "tool_config": tool_config,
            # Whose agent this is: absent/None for a platform agent,
            # the owner's id for a user-authored one. The agents
            # service resolves the definition from the global
            # registry or that user's workspace accordingly — the DB
            # is the authority, so a user can never shadow a
            # platform agent by naming theirs the same.
            **(
                {"agent_owner_id": str(agent.owner_user_id)}
                if getattr(agent, "owner_user_id", None)
                else {}
            ),
            **({"personalization": personalization} if personalization else {}),
            # The slash command this turn runs (plan 35). It rides the
            # shared block, so the /resume legs of a paused run keep
            # it too — a paused /code-review must stay read-only.
            **command_context(parent_user_message),
            # The reasoning effort the user picked for this turn,
            # only when they picked one: without it the key is
            # absent and the config is what it was before. Same
            # shared block, so retry and resume legs keep it. A
            # retry handed to another agent carries its own on
            # the answer row, which wins.
            **effort_context(parent_user_message, answer=run),
            # The user's IANA time zone and locale (engine/inference/
            # local_time.py), each only when known: the agent's
            # ``<context>`` line on the new message reads the clock in that zone.
            **local_time,
            # The user's own model per slot (plan 47 §3.5); a trial
            # runs its draft as written. Absent = the defaults.
            **(
                {"model_overrides": dict(run_models.overrides)}
                if run_models.overrides and trial_draft is None
                else {}
            ),
            # Ask agent on a canvas selection (plan 44 4.3): the
            # passage and the instruction, only on the turn whose
            # user message carries one. Same shared block, so the
            # resume legs and a retry keep it.
            **canvas_edit_context(parent_user_message),
            # A message from a live page's ask bar: the page and what was
            # picked in it, in the same way.
            **page_ask_context(parent_user_message),
            # An agent command's agent (plan 50 R10): the owner's
            # catalogue and the draft a follow-up continues.
            **agent_command,
        },
    }
    if fork_from is not None:
        # Consumed by /stream only (idempotent seed before the run);
        # /resume ignores it.
        base_request_config["fork_from"] = fork_from
    return base_request_config
