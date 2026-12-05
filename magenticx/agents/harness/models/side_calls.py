"""The model a side call (a conversation title, starter suggestions) runs on.

A side call runs on the **conversation agent's own main model** — the user's
effective one, override included — which the bridge resolves and sends as the
request's ``model`` (plan 47 §3.6). There is no separate utility model: a
title is written by the model the user chose to talk to, on that provider's
key, and never on another provider.

So that a title stays fast and cheap even on a reasoning model, the call
thinks as little as the model allows — the **lowest effort the catalogue lists
for it** among ``none``, ``minimal`` and ``low`` (none of them listed → no
effort is sent, the provider's default applies) — with a small output cap and
a short timeout (the caller bounds the call by
``settings.generation.side_call_timeout_seconds``). A temperature is sent only
to a model the catalogue does not say refuses one.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from langchain_core.language_models import BaseChatModel

from core.settings import EffortLevel
from harness.models.catalog import model_facts
from harness.models.credentials import ProviderCredentials
from harness.models.effort import effort_model_settings
from harness.models.factory import build_chat_model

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
    spec: str, credentials: ProviderCredentials, *, temperature: float, max_tokens: int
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
    if facts is None or facts.temperature is not False:
        kwargs["temperature"] = temperature
    model = build_chat_model(spec, credentials, **kwargs)
    effort = side_call_effort(spec, credentials)
    settings = effort_model_settings(model, {}, effort) if effort is not None else None
    return SideCallModel(spec=spec, model=model, effort=effort if settings else None, call_settings=dict(settings or {}))


__all__ = ["SIDE_CALL_EFFORTS", "SideCallModel", "build_side_call_model", "side_call_effort"]
