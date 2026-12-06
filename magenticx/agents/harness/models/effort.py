"""Reasoning effort: how hard a reasoning model thinks before it answers.

The user picks a level per message in the composer; the bridge puts it in the
run context as ``effort`` (absent when they picked none). It is applied **per
model call**, by :class:`EffortMiddleware`, rather than when the model is built,
so one build serves whatever the run asked for and a sub-agent on another
model keeps its own default.

Which levels a model takes is the model catalogue's ``effort_levels``
(``harness.models.catalog``, collected from the provider and models.dev, never
guessed). The picker offers what the agent's main model accepts, so a level
a model does not list means a sub-agent (or task) on another model: it gets
the **nearest level that model lists** (:func:`nearest_effort`), so every
model in the run stays as close as it can to what the user asked for. A model
that takes no effort at all still gets nothing. How a level is spelled is each provider's own business
(``ProviderAdapter.effort_settings``): OpenAI's ``reasoning.effort``,
Anthropic's ``effort``, Gemini's ``thinking_level``, xAI's and an endpoint's
``reasoning_effort``.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from typing import Any, get_args

from langchain.agents.middleware.types import AgentMiddleware, ModelRequest, ModelResponse

from core.settings import EffortLevel
from harness.models.catalog import model_facts
from harness.models.errors import UnknownProvider
from harness.models.factory import model_spec_of
from harness.models.providers import provider_adapter
from harness.models.spec import provider_of


def parse_effort(value: Any) -> EffortLevel | None:
    """The run context's ``effort`` if it is a known level, else ``None`` (fail closed)."""
    if isinstance(value, str) and value in get_args(EffortLevel):
        return value  # type: ignore[return-value]
    return None


# The vocabulary in order, weakest first: what "nearest" is measured along.
_ORDER: tuple[EffortLevel, ...] = get_args(EffortLevel)


def nearest_effort(effort: EffortLevel, levels: tuple[EffortLevel, ...]) -> EffortLevel | None:
    """The level of ``levels`` closest to ``effort``; ``None`` when ``levels`` is empty.

    Exact when listed. Otherwise the nearest in the vocabulary's order, a tie
    going to the lower (cheaper) one — XHigh on a model with high and max runs
    on high, Max on one that stops at xhigh runs on xhigh. ``none`` (reasoning
    off) is only ever the answer to ``none``: Minimal on a model with none and
    low runs on low, while None on a model without it runs on its lowest level.
    """
    if not levels:
        return None
    if effort in levels:
        return effort
    candidates = [level for level in levels if level != "none"] or list(levels)
    at = _ORDER.index(effort)
    return min(candidates, key=lambda level: (abs(_ORDER.index(level) - at), _ORDER.index(level)))


def supported_efforts(spec: str | None) -> tuple[EffortLevel, ...]:
    """The levels a model accepts, weakest first; empty when it takes none or is unknown."""
    facts = model_facts(spec)
    return facts.effort_levels if facts is not None else ()


def default_effort(spec: str | None) -> EffortLevel | None:
    """The level the picker starts on for this model, if it takes any."""
    facts = model_facts(spec)
    return facts.default_effort if facts is not None and facts.effort_levels else None


def effort_model_settings(model: Any, current: Mapping[str, Any], effort: EffortLevel) -> dict[str, Any] | None:
    """The call settings that apply ``effort`` (or the model's nearest level) to ``model``.

    ``None`` sends nothing: a model that takes no effort, or an unknown one.
    """
    spec = model_spec_of(model)
    level = nearest_effort(effort, supported_efforts(spec))
    if level is None:
        return None
    provider = provider_of(spec or "")
    if provider is None:
        return None
    try:
        adapter = provider_adapter(provider)
    except UnknownProvider:
        return None
    return adapter.effort_settings(model, current, level)


class EffortMiddleware(AgentMiddleware):
    """Sends this run's reasoning effort with every model call that accepts it.

    One instance per agent build, which is per request: it holds the run's
    level and nothing else. On the main agent and every sub-agent and task
    node, so a delegated sub-agent thinks as hard as the user asked — or as
    near to it as its own model goes.
    """

    def __init__(self, effort: EffortLevel) -> None:
        super().__init__()
        self.effort = effort

    def _apply(self, request: ModelRequest) -> ModelRequest:
        extra = effort_model_settings(request.model, request.model_settings, self.effort)
        if extra is None:
            return request
        return request.override(model_settings={**request.model_settings, **extra})

    def wrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], ModelResponse],
    ) -> ModelResponse:
        """Apply the effort, then call the model."""
        return handler(self._apply(request))

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        """Apply the effort, then call the model."""
        return await handler(self._apply(request))
