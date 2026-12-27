"""What every side call about a conversation needs first: the agent's main model and the key to run it.

A side call (a title for the branch, the answer to a ``/btw`` question) runs
beside the conversation, on the model the user already chose for its agent,
and never on another provider (plan 47 §3.6).
"""
from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable
from engine.account.providers import access as provider_access
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import offering as provider_offering
from engine.agents import model_availability


async def main_model_access(
    db: AsyncSession, user_id: str, conversation: ConversationTable, *, kind: str
) -> tuple[str, provider_delivery.ProviderKeys]:
    """The conversation agent's effective main model for this user, and only its provider's key.

    ``409 provider_inactive`` / ``provider_key_invalid`` or ``428
    provider_key_missing`` when that provider cannot be used (the shape the
    composer's provider banner reads), ``422 model_unavailable`` without a model.
    """
    agent = conversation.agent
    model = await model_availability.main_model_spec(db, user_id, agent) if agent is not None else None
    provider_id = provider_offering.provider_of_spec(model)
    if not model or provider_id is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": "model_unavailable",
                                    "message": "This conversation's agent has no model to answer with."})
    try:
        credentials = await provider_delivery.credentials_for(user_id, [provider_id], kind=kind, specs=[model])
    except provider_access.ProviderAccessError as exc:
        raise exc.to_http(agent_id=conversation.agent_id) from exc
    return model, credentials


def key_refused(conversation: ConversationTable, provider_id: str) -> HTTPException:
    """The ``409 provider_key_invalid`` for a key the provider refused during a side call."""
    return provider_access.ProviderAccessError(provider_access.CODE_INVALID, [provider_id]).to_http(
        agent_id=conversation.agent_id)
