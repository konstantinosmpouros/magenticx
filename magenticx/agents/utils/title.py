"""Conversation titles: candidates written by the conversation agent's own main model (plan 47 §3.6).

The first title of a new conversation, and ``/rename`` with no text (a title
for the branch on screen, from an excerpt the bridge builds). No separate
utility model: the bridge sends the effective main model and only its
provider's key.
"""
import asyncio

from fastapi import HTTPException, status
from langchain_core.prompts import ChatPromptTemplate

from core.settings import settings
from core.error_handling import provider_error_handler
from core.logging import get_logger
from harness.models.credentials import ProviderCredentials
from harness.models.errors import ProviderKeyMissing, UnknownProvider, auth_failure_provider, key_invalid_error
from harness.models.side_calls import SideCallModel, build_side_call_model
from harness.models.spec import InvalidModelSpec
from harness.observability import trace_run_config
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


def _side_call_model(model: str, credentials: ProviderCredentials) -> SideCallModel | None:
    """This request's model for the title call — the conversation's own main model — or ``None`` to skip.

    Built per request (plan 47 §3.7): a module-level chain would serve every
    user on one key. ``None`` when the call carries no key for the model's
    provider (the bridge sends only that one, and only when it is active);
    a spec that is malformed or names no known provider is the caller's
    mistake → 422.
    """
    try:
        return build_side_call_model(
            model,
            credentials,
            temperature=settings.generation.title_temperature,
            max_tokens=settings.generation.title_max_tokens,
        )
    except ProviderKeyMissing:
        return None
    except (InvalidModelSpec, UnknownProvider) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Unknown model.") from exc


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
    structured = side.model.with_structured_output(ConversationTitle)
    try:
        messages = _title_prompt_merge(req.user_input)
        async with asyncio.timeout(settings.generation.side_call_timeout_seconds):
            # The effort travels with the call (the sequence hands these to its
            # model step), the way a run's EffortMiddleware sends it. Traced to
            # Langfuse when it is on (no session: it precedes the conversation).
            result = await structured.ainvoke(
                messages,
                config=trace_run_config({}, kind="title", name="title"),
                **side.call_settings,
            )
    except Exception as exc:
        provider = auth_failure_provider(exc)
        if provider is not None:
            raise key_invalid_error(provider) from exc
        provider_error_handler.raise_provider_error(
            logger,
            exc,
            event="title_generation_failed",
            message="Failed to generate conversation title",
            public_detail="Title generation is temporarily unavailable. Please try again.",
            provider="model",
            operation="generate_title",
            model=side.spec,
        )

    if result is None:
        # No parsable answer (a refusal, or the output cap reached mid-answer).
        provider_error_handler.raise_invalid_response(
            logger,
            event="title_generation_invalid_payload",
            message="The model returned no structured titles",
            public_detail="Title generation returned an invalid response. Please try again.",
            provider="model",
            operation="generate_title",
            model=side.spec,
        )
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
