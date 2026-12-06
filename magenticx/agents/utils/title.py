"""Conversation titles: candidates written by the conversation agent's own main model (plan 47 §3.6).

The first title of a new conversation, and ``/rename`` with no text (a title
for the branch on screen, from an excerpt the bridge builds). The bridge
sends the effective main model and only its provider's key.
"""
from fastapi import HTTPException, status
from langchain_core.prompts import ChatPromptTemplate

from core.settings import settings
from core.logging import get_logger
from harness.models.credentials import ProviderCredentials
from harness.models.side_calls import SideCallKind, SideCallModel, invoke_side_call, side_call_model_or_none
from utils import make_merge_with_template
from schema import TitleRequest, ConversationTitle

logger = get_logger(__name__)

TITLE_PROMPT_TEMPLATE = ChatPromptTemplate.from_messages([
    ("system", (
        "You write concise, human-readable chat titles suitable for a sidebar list. "
        f"Return exactly {settings.generation.title_candidate_count} distinct title options as a JSON list in the `titles` field, "
        "for the provided first user message or, when you are given a conversation excerpt, for what that conversation is about. "
        "Each title should capture the main intent in 3 to 5 words. "
        "Avoid quotation marks, emojis, numbered prefixes, and trailing punctuation. "
        "Use common phrases that a user would understand at a glance."
    )),
])


_title_prompt_merge = make_merge_with_template(TITLE_PROMPT_TEMPLATE)

#: How this side call names itself in its trace, logs and public errors.
_KIND = SideCallKind(
    trace="title", operation="generate_title", event="title_generation",
    noun="Title", what="conversation title", outputs="titles",
)


def _side_call_model(model: str, credentials: ProviderCredentials) -> SideCallModel | None:
    """This request's model for the title call (the conversation's own main model), or ``None`` to skip."""
    return side_call_model_or_none(
        model,
        credentials,
        temperature=settings.generation.title_temperature,
        max_tokens=settings.generation.title_max_tokens,
    )


def _normalize_title_candidates(raw_titles: list[str]) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()

    for raw_title in raw_titles or []:
        title = (raw_title or "").strip()
        if not title:
            continue
        if len(title) > settings.generation.title_max_len:
            title = title[:settings.generation.title_max_len].rstrip()
        key = title.casefold()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(title)
        if len(cleaned) == settings.generation.title_candidate_count:
            break

    return cleaned


async def generate_title(req: TitleRequest, credentials: ProviderCredentials) -> ConversationTitle | None:
    """Generate multiple short, descriptive title options for a new conversation.

    Runs on ``req.model``, the conversation agent's own main model (plan 47
    §3.6), at the lowest effort it lists, with a small output cap and
    ``SIDE_CALL_TIMEOUT_SECONDS`` for the whole call. ``None`` when the call
    carries no key for that model's provider: skipped (the route answers
    204), never failed.
    """
    side = _side_call_model(req.model, credentials)
    if side is None:
        logger.info("title_generation_skipped", "No key for the main model's provider; skipped", model=req.model)
        return None
    logger.info("title_generation_started", "Title generation started", prompt_messages=len(req.user_input),
                model=side.spec, effort=side.effort)
    result = await invoke_side_call(side, ConversationTitle, _title_prompt_merge, req.user_input, _KIND, logger)
    titles = _normalize_title_candidates(result.titles)
    if len(titles) < settings.generation.title_min_candidates:
        logger.warning(
            "title_generation_invalid_candidates",
            "Title model returned too few usable title candidates",
            candidate_count=len(titles),
            raw_candidate_count=len(result.titles or []),
            failure_reason="insufficient_candidates",
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Title generation returned an invalid response. Please try again.",
        )
    logger.info(
        "title_generation_completed",
        "Title generation completed",
        candidate_count=len(titles),
        truncated_or_deduped=len(titles) != len(result.titles or []),
    )
    return ConversationTitle(titles=titles)
