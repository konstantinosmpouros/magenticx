"""Reasoning effort: how hard a reasoning model thinks before it answers.

The user picks a level per message in the composer; the bridge puts it in the
run context as ``effort`` (absent when they picked none). It is applied **per
model call**, by :class:`EffortMiddleware`, rather than when the model is built,
so one build serves whatever the run asked for and a sub-agent on another
model keeps its own default.

Which levels a model takes is the model catalogue's ``effort_levels``
(``harness.models.catalog``, collected from the provider and models.dev, never
guessed); only a model that lists the level gets it. A level is never
"rounded" to a neighbour: the picker only offers what the agent's main model
accepts, so a mismatch means a sub-agent on another model, which keeps its
own default. How a level is spelled is each provider's own business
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


def supported_efforts(spec: str | None) -> tuple[EffortLevel, ...]:
    """The levels a model accepts, weakest first; empty when it takes none or is unknown."""
    facts = model_facts(spec)
    return facts.effort_levels if facts is not None else ()


def default_effort(spec: str | None) -> EffortLevel | None:
    """The level the picker starts on for this model, if it takes any."""
    facts = model_facts(spec)
    return facts.default_effort if facts is not None and facts.effort_levels else None


def effort_model_settings(model: Any, current: Mapping[str, Any], effort: EffortLevel) -> dict[str, Any] | None:
    """The call settings that apply ``effort`` to ``model``, or ``None`` to send nothing."""
    spec = model_spec_of(model)
    if effort not in supported_efforts(spec):
        return None
    provider = provider_of(spec or "")
    if provider is None:
        return None
    try:
        adapter = provider_adapter(provider)
    except UnknownProvider:
        return None
    return adapter.effort_settings(model, current, effort)


class EffortMiddleware(AgentMiddleware):
    """Sends this run's reasoning effort with every model call that accepts it.

    One instance per agent build, which is per request: it holds the run's
    level and nothing else. On the main agent and every sub-agent and task
    node, so a delegated sub-agent thinks as hard as the user asked.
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
