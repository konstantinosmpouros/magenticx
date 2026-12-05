"""Starter suggestions for a new chat, written by the selected agent's own main model (plan 47 §3.6)."""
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
from schema import ConversationSuggestions, SuggestionsRequest
from utils import make_merge_with_template

logger = get_logger(__name__)

SUGGESTIONS_PROMPT_TEMPLATE = ChatPromptTemplate.from_messages([
    ("system", (
        "You generate short, useful starter suggestions for a chat composer. "
        f"Return exactly {settings.generation.suggestion_count} distinct suggestions as a JSON list in the `suggestions` field. "
        "Use the supplied recent conversation context and selected agent context when available. "
        "Each suggestion must be a direct user prompt, one sentence, practical, and no longer than 16 words. "
        "Avoid numbered prefixes, quotation marks, emojis, markdown, sensitive personal data, and duplicate intent."
    )),
])


_suggestions_prompt_merge = make_merge_with_template(SUGGESTIONS_PROMPT_TEMPLATE)


def _side_call_model(model: str, credentials: ProviderCredentials) -> SideCallModel | None:
    """This request's model for the suggestions call — the conversation's own main model — or ``None`` to skip.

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
            temperature=settings.generation.suggestion_temperature,
            max_tokens=settings.generation.suggestion_max_tokens,
        )
    except ProviderKeyMissing:
        return None
    except (InvalidModelSpec, UnknownProvider) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Unknown model.") from exc


def _normalize_suggestions(raw_suggestions: list[str]) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()

    for raw_suggestion in raw_suggestions or []:
        suggestion = (raw_suggestion or "").strip().strip("-").strip()
        if not suggestion:
            continue
        if len(suggestion) > settings.generation.suggestion_max_len:
            suggestion = suggestion[:settings.generation.suggestion_max_len].rstrip()
        key = suggestion.casefold()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(suggestion)
        if len(cleaned) == settings.generation.suggestion_count:
            break

    return cleaned


async def generate_suggestions(req: SuggestionsRequest, credentials: ProviderCredentials) -> ConversationSuggestions | None:
    """Generate personalized starter suggestions for a new conversation.

    Runs on ``req.model``, the conversation agent's own main model (plan 47
    §3.6), at the lowest effort it lists, with a small output cap and
    ``SIDE_CALL_TIMEOUT_SECONDS`` for the whole call. ``None`` when the call
    carries no key for that model's provider: skipped (the route answers
    204), never failed.
    """
    side = _side_call_model(req.model, credentials)
    if side is None:
        logger.info("suggestions_generation_skipped", "No key for the main model's provider; skipped", model=req.model)
        return None
    logger.info("suggestion_generation_started", "Suggestion generation started", prompt_messages=len(req.user_input),
                model=side.spec, effort=side.effort)
    structured = side.model.with_structured_output(ConversationSuggestions)
    try:
        messages = _suggestions_prompt_merge(req.user_input)
        async with asyncio.timeout(settings.generation.side_call_timeout_seconds):
            # The effort travels with the call (the sequence hands these to its
            # model step), the way a run's EffortMiddleware sends it. Traced to
            # Langfuse when it is on (no session: it precedes the conversation).
            result = await structured.ainvoke(
                messages,
                config=trace_run_config({}, kind="suggestions", name="suggestions"),
                **side.call_settings,
            )
    except Exception as exc:
        provider = auth_failure_provider(exc)
        if provider is not None:
            raise key_invalid_error(provider) from exc
        provider_error_handler.raise_provider_error(
            logger,
            exc,
            event="suggestion_generation_failed",
            message="Failed to generate suggestions",
            public_detail="Suggestion generation is temporarily unavailable. Please try again.",
            provider="model",
            operation="generate_suggestions",
            model=side.spec,
        )

    if result is None:
        # No parsable answer (a refusal, or the output cap reached mid-answer).
        provider_error_handler.raise_invalid_response(
            logger,
            event="suggestion_generation_invalid_payload",
            message="The model returned no structured suggestions",
            public_detail="Suggestion generation returned an invalid response. Please try again.",
            provider="model",
            operation="generate_suggestions",
            model=side.spec,
        )
    suggestions = _normalize_suggestions(result.suggestions)
    if len(suggestions) < settings.generation.suggestion_count:
        logger.warning(
            "suggestion_generation_invalid_candidates",
            "Suggestion model returned too few usable candidates",
            candidate_count=len(suggestions),
            raw_candidate_count=len(result.suggestions or []),
            failure_reason="insufficient_candidates",
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Suggestion generation returned an invalid response. Please try again.",
        )

    logger.info(
        "suggestion_generation_completed",
        "Suggestion generation completed",
        candidate_count=len(suggestions),
        truncated_or_deduped=len(suggestions) != len(result.suggestions or []),
    )
    return ConversationSuggestions(suggestions=suggestions)
