"""Side calls beside a conversation: its title, the composer's starter suggestions and its recap.

They run on the conversation agent's own main model (plan 47 §3.6): the
bridge resolves the user's effective main model, sends it as ``model`` and
only that provider's key in ``X-Provider-Credentials`` (428 without any). The
call thinks at the lowest effort the model lists. No key for the model's
provider → ``204``, the side call is skipped; an unknown model → 422.
"""
from fastapi import APIRouter, Depends, Request, Response, status

from core.http.disconnect import while_connected
from core.security.internal_trust import require_internal_caller
from core.logging import get_logger
from harness.models.credentials import ProviderCredentials, require_provider_credentials
from schema import (
    ConversationSuggestions,
    ConversationTitle,
    SideAnswer,
    SideQuestionRequest,
    SuggestionsRequest,
    TitleRequest,
)
from utils import answer_side_question, generate_suggestions, generate_title

logger = get_logger(__name__)

router = APIRouter()


@router.post(
    "/titles/generate",
    response_model=ConversationTitle,
    status_code=status.HTTP_200_OK,
    responses={204: {"description": "No key for the main model's provider; skipped"}},
    dependencies=[Depends(require_internal_caller)],
)
async def generate_conversation_title(
    req: TitleRequest,
    credentials: ProviderCredentials = Depends(require_provider_credentials),
) -> ConversationTitle | Response:
    """Generate a short, descriptive title for a new conversation (204 when skipped)."""
    logger.info("title_request_received", "Conversation title request received", prompt_messages=len(req.user_input))
    result = await generate_title(req, credentials)
    return result if result is not None else Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/suggestions/generate",
    response_model=ConversationSuggestions,
    status_code=status.HTTP_200_OK,
    responses={204: {"description": "No key for the main model's provider; skipped"}},
    dependencies=[Depends(require_internal_caller)],
)
async def generate_conversation_suggestions(
    req: SuggestionsRequest,
    credentials: ProviderCredentials = Depends(require_provider_credentials),
) -> ConversationSuggestions | Response:
    """Generate personalized starter suggestions for a new conversation (204 when skipped)."""
    logger.info("suggestion_request_received", "Conversation suggestion request received", prompt_messages=len(req.user_input))
    result = await generate_suggestions(req, credentials)
    return result if result is not None else Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/side-questions/answer",
    response_model=SideAnswer,
    status_code=status.HTTP_200_OK,
    responses={204: {"description": "No key for the main model's provider; skipped"}},
    dependencies=[Depends(require_internal_caller)],
)
async def answer_conversation_side_question(
    req: SideQuestionRequest,
    request: Request,
    credentials: ProviderCredentials = Depends(require_provider_credentials),
) -> SideAnswer | Response:
    """Answer a question the bridge asks about a conversation (its recap) from its text alone: no tools, nothing saved (204 when skipped).

    A caller that hangs up stops the model call.
    """
    result = await while_connected(request, answer_side_question(req, credentials))
    return result if result is not None else Response(status_code=status.HTTP_204_NO_CONTENT)
