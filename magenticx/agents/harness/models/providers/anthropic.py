"""Anthropic: Claude chat models, key checks, and the facts Anthropic's own model list gives.

Anthropic's ``GET /v1/models`` describes each model itself: its input window
(``max_input_tokens``), its output ceiling (``max_tokens``), whether it thinks,
which effort levels it takes, image and PDF input. Those facts are the
``provider`` layer of the catalogue and win over models.dev.

Effort is sent per call as ``effort`` (LangChain maps it to ``output_config.effort``
and turns on adaptive thinking with summarized display).

**Web search.** The server-side ``web_search_20250305`` tool (basic search,
called directly: no dynamic filtering, which would run code execution), with
``max_uses: 1`` so one bound call is one search. Results come back as
``web_search_tool_result`` blocks (``url``, ``title``) and the answer's text
cites them (``web_search_result_location``: ``url``, ``title``,
``cited_text``): Deep Research's search when the user has no web search MCP
server (plan 06).

**Tool input as it is written.** The API holds each argument of a tool back
until it is complete, so a long file would be a silence and then a burst.
:class:`EagerToolsChatAnthropic` asks for it as the model writes it
(``eager_input_streaming``), for every tool of ours and on every call alike:
the tool list is the beginning of the cached prompt, so the field must never
come and go. The API then no longer checks the JSON, which may end cut:
``harness.middlewares.whole_calls`` refuses such a call.

A key scoped to more than one workspace must name one: the user's
``workspace_id`` option (``X-Provider-Options``) is sent as the
``anthropic-workspace-id`` header on the list call and on every chat call.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from langchain_anthropic import ChatAnthropic
from langchain_anthropic.data._profiles import _PROFILES as ANTHROPIC_PROFILES
from langchain_core.language_models import BaseChatModel
from langchain_core.runnables import Runnable
from pydantic import SecretStr

from core.settings import EFFORT_LEVELS, EffortLevel
from harness.models.facts import ModelFacts, clean_layer
from harness.models.providers.base import (
    MAX_LIST_PAGES,
    KeyCheck,
    ProviderAdapter,
    get_json,
    list_items,
    secret_value,
)

API_BASE = "https://api.anthropic.com/v1"
API_VERSION = "2023-06-01"
#: The header that names the workspace a multi-workspace key acts in.
WORKSPACE_HEADER = "anthropic-workspace-id"
#: The one stable part of the 400 for thinking that no longer fits its conversation. It has no code of
#: its own, so Anthropic's documentation says to match exactly this ("Handle the error in code").
_STALE_THINKING = "The block is bound to a different conversation"
_THINKING_CONTROLS_BETA = "thinking-binding-controls-2026-08-01"


def _workspace_headers(options: Mapping[str, str] | None) -> dict[str, str]:
    """The workspace header for the user's ``workspace_id`` option, when one is set."""
    workspace = (options or {}).get("workspace_id")
    return {WORKSPACE_HEADER: workspace} if workspace else {}


def _supported(node: Any) -> bool:
    """Whether a ``ModelInfo`` capability node says ``supported: true``."""
    return isinstance(node, Mapping) and node.get("supported") is True


def _eager(tool: Mapping[str, Any]) -> dict[str, Any]:
    """``tool`` with its input streamed as it is written. Only a tool of ours: a server
    tool (``web_search_…``) has a ``type`` of its own and does not take the field."""
    if tool.get("type", "custom") != "custom":
        return dict(tool)
    return {"eager_input_streaming": True, **tool}


class EagerToolsChatAnthropic(ChatAnthropic):
    """``ChatAnthropic`` whose tools stream their input live (see the module doc).

    Here, where the tools reach the provider, so no agent, sub-agent, MCP tool or
    ready-made dict can be forgotten.
    """

    def bind_tools(self, tools: Sequence[Any], **kwargs: Any) -> Runnable:
        bound = super().bind_tools(tools, **kwargs)
        if "ls_structured_output_format" in kwargs:  # an answer's schema, not a tool anyone watches
            return bound
        return bound.bind(tools=[_eager(tool) for tool in bound.kwargs["tools"]])


def model_layer(item: Mapping[str, Any]) -> dict[str, Any]:
    """The catalogue layer one Anthropic ``ModelInfo`` describes."""
    capabilities = item.get("capabilities") if isinstance(item.get("capabilities"), Mapping) else {}
    effort = capabilities.get("effort") if isinstance(capabilities.get("effort"), Mapping) else None
    levels = None
    if effort is not None:
        levels = [level for level in EFFORT_LEVELS if _supported(effort.get(level))] if _supported(effort) else []
    inputs = ["text"]
    if _supported(capabilities.get("image_input")):
        inputs.append("image")
    if _supported(capabilities.get("pdf_input")):
        inputs.append("pdf")
    created = str(item.get("created_at") or "")[:10]
    return clean_layer({
        "name": item.get("display_name"),
        "context_window": item.get("max_input_tokens"),
        "max_output": item.get("max_tokens"),
        "reasoning": _supported(capabilities.get("thinking")) if "thinking" in capabilities else None,
        "effort_levels": levels,
        "inputs": inputs if capabilities else None,
        # An unknown release date is sent as the epoch.
        "release_date": created if created and not created.startswith("1970") else None,
    })


class AnthropicProvider(ProviderAdapter):
    """Anthropic's chat models, keys and model facts."""

    id = "anthropic"
    name = "Anthropic"
    langchain_profiles = ANTHROPIC_PROFILES

    native_web_search = True

    def native_web_search_tool(self) -> dict[str, Any]:
        """The server-side basic web search tool, one search per call."""
        return {"type": "web_search_20250305", "name": "web_search", "max_uses": 1}

    def build(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None, **kwargs: Any) -> BaseChatModel:
        return EagerToolsChatAnthropic(model=model, api_key=api_key, **self.common_kwargs(facts), **kwargs)

    def build_with_options(
        self, model: str, api_key: SecretStr | None, facts: ModelFacts | None,
        options: Mapping[str, str] | None, **kwargs: Any,
    ) -> BaseChatModel:
        """The chat model, sending the workspace header on every call when one is set."""
        headers = _workspace_headers(options)
        if headers:
            kwargs["default_headers"] = {**(kwargs.get("default_headers") or {}), **headers}
        return self.build(model, api_key, facts, **kwargs)

    async def check_key(self, api_key: SecretStr | None, options: Mapping[str, str] | None = None) -> KeyCheck:
        headers = {
            "x-api-key": secret_value(api_key),
            "anthropic-version": API_VERSION,
            **_workspace_headers(options),
        }
        models: list[str] = []
        facts: dict[str, dict[str, Any]] = {}
        params: dict[str, str] = {"limit": "1000"}
        for _ in range(MAX_LIST_PAGES):
            payload = await get_json(f"{API_BASE}/models", headers=headers, params=params)
            for item in list_items(payload, "data"):
                if isinstance(item, Mapping) and isinstance(item.get("id"), str):
                    models.append(item["id"])
                    facts[item["id"]] = model_layer(item)
            last = payload.get("last_id")
            if not payload.get("has_more") or not isinstance(last, str):
                break
            params = {"limit": "1000", "after_id": last}
        return KeyCheck(valid=True, reason="ok", models=sorted(set(models)), facts=facts)

    def stale_thinking_settings(self, current: Mapping[str, Any], exc: Exception) -> dict[str, Any] | None:
        """Ask the API to drop the thinking blocks that fail its prefix check.

        ``thinking`` is given whole because a call's own value replaces the
        model's: adaptive is what these models do anyway, and the summary is
        what LangChain asks for beside an effort.
        """
        if _STALE_THINKING not in str(exc):
            return None
        thinking = current.get("thinking") if isinstance(current.get("thinking"), Mapping) else {}
        return {
            "thinking": {"display": "summarized", **thinking, "type": "adaptive",
                         "block_binding": {"prefix_mismatch_behavior": "drop_block"}},
            "betas": [*(current.get("betas") or []), _THINKING_CONTROLS_BETA],
        }

    def effort_settings(self, model: Any, current: Mapping[str, Any], effort: EffortLevel) -> dict[str, Any]:
        return {"effort": effort}


__all__ = ["AnthropicProvider", "model_layer"]
