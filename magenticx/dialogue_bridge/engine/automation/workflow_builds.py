"""A workflow built by the agent of the conversation (the built-in group Automations).

The agents service has the tools, the draft and the card; the bridge says which
run may build, which draft the turn continues, and, when a build asks for them,
which of the user's agents and models a step may name. The bridge owns these,
so the agent reads them from here and never from the model.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable, MessageTable
from engine.agents import model_availability
from engine.agents.catalog import get_agent_by_id, get_cached_agents, is_hidden_agent, list_user_agents
from engine.agents.command_agents import newest_on_branch
from engine.conversations.manage import answer_in_progress
from engine.inference.runs.decisions import run_is_interactive
from schema import AgentCallIn, WorkflowAgentOption, WorkflowModelOption, WorkflowOptionsOut

#: The events of a build's card, and where each names its workflow.
CARD_EVENTS = {"WORKFLOW_DRAFT": "workflowId", "WORKFLOW_BUILD": "workflowId"}
#: Most agents / models one answer lists.
MAX_AGENTS = 50
MAX_MODELS = 60
_MAX_DESCRIPTION = 500


def may_build_workflows(run: MessageTable, conversation: ConversationTable, agent: Any) -> bool:
    """Whether this answer's agent may build workflows: a deep agent's, in a chat with the user.

    Not a schedule's run, a private chat, a builder's trial, or an agent that runs behind a command.
    """
    return (
        run_is_interactive(run)
        and not conversation.is_private
        and not conversation.is_trial
        and getattr(agent, "type", "") == "deep agent"
        and not is_hidden_agent(agent)
    )


def workflow_build_context(run: MessageTable, conversation: ConversationTable, agent: Any) -> dict[str, Any]:
    """The run context of an agent that may build, or ``{}``.

    ``workflow_target`` is the newest workflow with a card on this turn's
    branch, whichever agent made it. The agents service checks that it is this
    conversation's own draft.
    """
    if not may_build_workflows(run, conversation, agent):
        return {}
    context: dict[str, Any] = {"build_workflows": True}
    if run.parent_message_id:
        workflow_id = newest_on_branch(conversation.messages, run.parent_message_id, CARD_EVENTS)
        if workflow_id is not None:
            context["workflow_target"] = {"result_id": workflow_id}
    return context


async def require_builder(db: AsyncSession, conversation_id: str, body: AgentCallIn) -> None:
    """``404`` unless ``body.run_id`` is being answered now in this user's
    conversation, ``403`` where its agent may not build workflows."""
    run, conversation = await answer_in_progress(db, body.user_id, conversation_id, body.run_id)
    agent = await get_agent_by_id(run.agent_id) if run.agent_id else None
    if not may_build_workflows(run, conversation, agent):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not available in this conversation.")


async def workflow_options(db: AsyncSession, conversation_id: str, body: AgentCallIn) -> WorkflowOptionsOut:
    """The agents and models the steps of the user's workflow may use."""
    await require_builder(db, conversation_id, body)
    return WorkflowOptionsOut(
        agents=await _owner_agents(db, body.user_id), models=await _owner_models(db, body.user_id)
    )


async def _owner_agents(db: AsyncSession, user_id: str) -> list[WorkflowAgentOption]:
    rows = [*get_cached_agents(), *await list_user_agents(db, user_id)]
    return [
        WorkflowAgentOption(id=a.id, name=a.name, description=(a.description or "")[:_MAX_DESCRIPTION],
                            kind="custom" if a.owner_user_id else "platform")
        for a in rows if not is_hidden_agent(a)
    ][:MAX_AGENTS]


async def _owner_models(db: AsyncSession, user_id: str) -> list[WorkflowModelOption]:
    try:
        choices = await model_availability.builder_model_choices(db, user_id)
    except HTTPException:
        return []  # the catalogue is down: the agent offers the default model only
    # The default first, so the cap can never drop it.
    choices = sorted(choices, key=lambda c: not c.get("default"))
    return [
        WorkflowModelOption(spec=c["id"], name=c["label"], provider=c["provider"], default=bool(c.get("default")))
        for c in choices
    ][:MAX_MODELS]
