"""The model a side call (a conversation title, starter suggestions, the recap of an old one) runs on.

A side call runs on the **conversation agent's own main model** — the user's
effective one, override included — which the bridge resolves and sends as the
request's ``model`` (plan 47 §3.6): a title is written by the model the user
chose to talk to, on that provider's key, and never on another provider.

So that a title stays fast and cheap even on a reasoning model, the call
thinks as little as the model allows — the **lowest effort the catalogue lists
for it** among ``none``, ``minimal`` and ``low`` (none of them listed → no
effort is sent, the provider's default applies) — with a small output cap and
a short timeout (the caller bounds the call by
``settings.generation.side_call_timeout_seconds``). A temperature is sent only
to a model the catalogue does not say refuses one.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, TypeVar

from fastapi import HTTPException, status
from langchain_core.language_models import BaseChatModel
from pydantic import BaseModel

from core.error_handling import provider_error_handler
from core.settings import EffortLevel, settings
from harness.models.catalog import model_facts
from harness.models.credentials import ProviderCredentials
from harness.models.effort import effort_model_settings
from harness.models.errors import ProviderKeyMissing, UnknownProvider, auth_failure_provider, key_invalid_error
from harness.models.factory import build_chat_model
from harness.models.spec import InvalidModelSpec
from harness.observability import trace_run_config

OutputT = TypeVar("OutputT", bound=BaseModel)

#: The efforts a side call may think at, weakest first; anything stronger is never asked for.
SIDE_CALL_EFFORTS: tuple[EffortLevel, ...] = ("none", "minimal", "low")


@dataclass(frozen=True)
class SideCallModel:
    """A built side-call model and the per-call settings (its effort) to invoke it with."""

    spec: str
    model: BaseChatModel
    effort: EffortLevel | None = None
    call_settings: dict[str, Any] = field(default_factory=dict)


def side_call_effort(spec: str, credentials: ProviderCredentials | None = None) -> EffortLevel | None:
    """The lowest effort the catalogue lists for ``spec`` (``none``, else ``minimal``, else ``low``), or ``None``."""
    facts = model_facts(spec, credentials)
    listed = facts.effort_levels if facts is not None else ()
    return next((level for level in SIDE_CALL_EFFORTS if level in listed), None)


def build_side_call_model(
    spec: str, credentials: ProviderCredentials, *, temperature: float | None = None, max_tokens: int
) -> SideCallModel:
    """``spec``'s chat model on the caller's key, set up for a short side call.

    Raises what :func:`build_chat_model` raises (a malformed spec, an unknown
    provider, :class:`~harness.models.errors.ProviderKeyMissing`). The effort
    is returned as call settings (``call_settings``) because providers take it
    per call (Anthropic's ``effort``, Gemini's ``thinking_level``), the way a
    run's :class:`~harness.models.effort.EffortMiddleware` sends it.
    """
    facts = model_facts(spec, credentials)
    kwargs: dict[str, Any] = {"max_tokens": max_tokens}
    if temperature is not None and (facts is None or facts.temperature is not False):
        kwargs["temperature"] = temperature
    model = build_chat_model(spec, credentials, **kwargs)
    effort = side_call_effort(spec, credentials)
    settings = effort_model_settings(model, {}, effort) if effort is not None else None
    return SideCallModel(spec=spec, model=model, effort=effort if settings else None, call_settings=dict(settings or {}))


def side_call_model_or_none(
    spec: str, credentials: ProviderCredentials, *, temperature: float | None = None, max_tokens: int
) -> SideCallModel | None:
    """:func:`build_side_call_model` for a route: ``None`` (skip) without a key, 422 for an unknown model.

    Built per request: a module-level chain would serve every user on one key.
    The bridge sends only the main model's provider key, and only when that
    provider is active, so no key means the call is skipped, never failed; a
    spec that is malformed or names no known provider is the caller's mistake.
    """
    try:
        return build_side_call_model(spec, credentials, temperature=temperature, max_tokens=max_tokens)
    except ProviderKeyMissing:
        return None
    except (InvalidModelSpec, UnknownProvider) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Unknown model.") from exc


@dataclass(frozen=True)
class SideCallKind:
    """How one kind of side call names itself in its trace, its log events and its public errors."""

    #: The Langfuse trace kind and name (``title``).
    trace: str
    #: The ``operation`` field of its provider-error logs (``generate_title``).
    operation: str
    #: The prefix of its log events (``title_generation`` → ``title_generation_failed``).
    event: str
    #: How the public error starts (``Title`` → "Title generation is temporarily unavailable…").
    noun: str
    #: What failed, in the log message ("Failed to generate conversation title").
    what: str
    #: What the structured answer holds, in the log message ("no structured titles").
    outputs: str


async def invoke_side_call(
    side: SideCallModel,
    schema: type[OutputT],
    prompt: Callable[[Any], Any],
    user_input: Any,
    kind: SideCallKind,
    logger: Any,
) -> OutputT:
    """``prompt(user_input)`` as one structured side call on ``side``: bounded by
    ``SIDE_CALL_TIMEOUT_SECONDS``, traced, its errors typed.

    A key the provider refused → 401 ``provider_key_invalid`` (the bridge marks
    the provider broken); any other provider failure or no parsable answer (a
    refusal, the output cap reached mid-answer) → the provider error handler's
    safe 5xx, never the provider's text.
    """
    structured = side.model.with_structured_output(schema)
    try:
        messages = prompt(user_input)
        async with asyncio.timeout(settings.generation.side_call_timeout_seconds):
            # The effort travels with the call (the sequence hands these to its
            # model step), the way a run's EffortMiddleware sends it. Traced to
            # Langfuse when it is on (no session: it precedes the conversation).
            result = await structured.ainvoke(
                messages,
                config=trace_run_config({}, kind=kind.trace, name=kind.trace),
                **side.call_settings,
            )
    except Exception as exc:
        provider = auth_failure_provider(exc)
        if provider is not None:
            raise key_invalid_error(provider) from exc
        provider_error_handler.raise_provider_error(
            logger,
            exc,
            event=f"{kind.event}_failed",
            message=f"Failed to generate {kind.what}",
            public_detail=f"{kind.noun} generation is temporarily unavailable. Please try again.",
            provider="model",
            operation=kind.operation,
            model=side.spec,
        )
    if result is None:
        provider_error_handler.raise_invalid_response(
            logger,
            event=f"{kind.event}_invalid_payload",
            message=f"The model returned no structured {kind.outputs}",
            public_detail=f"{kind.noun} generation returned an invalid response. Please try again.",
            provider="model",
            operation=kind.operation,
            model=side.spec,
        )
    return result


__all__ = [
    "SIDE_CALL_EFFORTS",
    "SideCallKind",
    "SideCallModel",
    "build_side_call_model",
    "invoke_side_call",
    "side_call_effort",
    "side_call_model_or_none",
]
