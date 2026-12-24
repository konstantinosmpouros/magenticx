"""OpenAI: chat models on the Responses API, reasoning summaries, the SDK client for voice.

**Reasoning summaries.** OpenAI never returns a reasoning model's reasoning:
through the Responses API it comes back only as an encrypted item, which the
next turn sends back unread. Asked with ``reasoning={"summary": ...}``, the
model adds its own short summary of it, in parts — the normalizer turns each
part into a thought in the chat's CoT, beside the tool calls, and Langfuse
shows it instead of "Thinking (redacted)". Only a reasoning model gets it (a
non-reasoning model rejects the parameter); which is which is the catalogue's
``reasoning`` fact. ``REASONING_SUMMARY=off`` asks for none.

**Effort.** ``reasoning={"effort": ...}`` per call; that dict replaces the one
the model was built with, so the summary asked for at build time is carried over.

**Embeddings.** ``OpenAIEmbeddings`` on the caller's key, per request; the
token-length pre-check is off (it would fetch a tokenizer file at runtime), the
bridge caps each text instead.

**Voice.** Dictation (voice mode hears through it) uses the OpenAI SDK directly
(:func:`sdk_client`), one client per request on the caller's key — no shared or
cached client. Speaking goes through the Realtime API (``utils/speech.py``).

OpenAI's own list (``GET /v1/models``) gives only ids, so for OpenAI the
catalogue alone describes a model.

**Web search.** The Responses API's hosted ``web_search`` tool (not the legacy
``web_search_preview``), capped at one call per request (``max_tool_calls``).
Its answer cites each page as a ``url_citation`` annotation (``url``,
``title``, ``start_index``, ``end_index``): Deep Research's search when the user
has no web search MCP server (plan 06).
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from langchain_core.embeddings import Embeddings
from langchain_core.language_models import BaseChatModel
from langchain_openai import ChatOpenAI, OpenAIEmbeddings
from langchain_openai.data._profiles import _PROFILES as OPENAI_PROFILES
from openai import OpenAI
from pydantic import SecretStr

from core.settings import EffortLevel, settings
from harness.models.facts import ModelFacts
from harness.models.providers.base import KeyCheck, ProviderAdapter, get_json, list_items, secret_value

API_BASE = "https://api.openai.com/v1"


def reasoning_summary_kwargs(facts: ModelFacts | None) -> dict[str, Any]:
    """``reasoning={"summary": mode}`` for a reasoning model, else nothing."""
    mode = settings.model_profiles.reasoning_summary
    if mode == "off" or facts is None or facts.reasoning is not True:
        return {}
    return {"reasoning": {"summary": mode}}


def model_ids(payload: Any) -> list[str]:
    """The ids of an OpenAI-shaped ``{"data": [{"id": …}, …]}`` list (also xAI and vLLM)."""
    return sorted({
        str(item["id"]) for item in list_items(payload, "data")
        if isinstance(item, Mapping) and isinstance(item.get("id"), str)
    })


async def check_bearer_key(api_base: str, api_key: SecretStr | None) -> KeyCheck:
    """An OpenAI-shaped key check (OpenAI, xAI): ``GET {api_base}/models`` with a bearer key; the ids it lists."""
    payload = await get_json(f"{api_base}/models", headers={"Authorization": f"Bearer {secret_value(api_key)}"})
    return KeyCheck(valid=True, reason="ok", models=model_ids(payload))


def sdk_client(api_key: SecretStr) -> OpenAI:
    """A plain OpenAI SDK client on ``api_key`` for one request (dictation)."""
    return OpenAI(
        api_key=api_key.get_secret_value(),
        timeout=settings.model_catalog.request_timeout_seconds,
        max_retries=settings.model_catalog.max_retries,
    )


class OpenAIProvider(ProviderAdapter):
    """OpenAI's chat models, keys and reasoning settings."""

    id = "openai"
    name = "OpenAI"
    langchain_profiles = OPENAI_PROFILES

    native_web_search = True

    def native_web_search_tool(self) -> dict[str, Any]:
        """The Responses API's hosted ``web_search`` tool."""
        return {"type": "web_search"}

    def native_search_bind_kwargs(self) -> dict[str, Any]:
        """One hosted tool call per request: one search, as the research budget counts it."""
        return {"max_tool_calls": 1}

    def build(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None, **kwargs: Any) -> BaseChatModel:
        """``ChatOpenAI`` on the Responses API (deepagents' default for OpenAI), with the summary when it reasons."""
        return ChatOpenAI(
            model=model,
            api_key=api_key,
            use_responses_api=True,
            **reasoning_summary_kwargs(facts),
            **self.common_kwargs(facts),
            **kwargs,
        )

    def build_embeddings(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None) -> Embeddings:
        """``OpenAIEmbeddings`` for ``model`` on ``api_key`` (its default dimensions)."""
        return OpenAIEmbeddings(
            model=model,
            api_key=api_key,
            check_embedding_ctx_length=False,
            request_timeout=settings.model_catalog.embed_timeout_seconds,
            max_retries=settings.model_catalog.max_retries,
        )

    async def check_key(self, api_key: SecretStr | None, options: Mapping[str, str] | None = None) -> KeyCheck:
        return await check_bearer_key(API_BASE, api_key)

    def effort_settings(self, model: Any, current: Mapping[str, Any], effort: EffortLevel) -> dict[str, Any]:
        """``reasoning.effort``, keeping whatever else ``reasoning`` carried (the summary)."""
        built = getattr(model, "reasoning", None)
        reasoning = {**(built if isinstance(built, Mapping) else {}), **(current.get("reasoning") or {})}
        return {"reasoning": {**reasoning, "effort": effort}}


__all__ = ["OpenAIProvider", "check_bearer_key", "model_ids", "reasoning_summary_kwargs", "sdk_client"]
