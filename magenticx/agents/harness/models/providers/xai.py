"""xAI: Grok chat models through ``langchain-xai`` (OpenAI-compatible API).

xAI's ``GET /v1/models`` is OpenAI-shaped and gives ids only, so models.dev
describes the models. Effort is ``reasoning_effort``, per call.

**No native web search for Deep Research** (``native_web_search`` stays off):
xAI's ``web_search`` tool is served on its Responses API and SDK, while
``langchain-xai`` calls the chat completions API.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from langchain_core.language_models import BaseChatModel
from langchain_xai import ChatXAI
from langchain_xai.data._profiles import _PROFILES as XAI_PROFILES
from pydantic import SecretStr

from harness.models.facts import ModelFacts
from harness.models.providers.base import KeyCheck, ProviderAdapter
from harness.models.providers.openai import check_bearer_key

API_BASE = "https://api.x.ai/v1"


class XAIProvider(ProviderAdapter):
    """xAI's chat models and keys."""

    id = "xai"
    name = "xAI"
    langchain_profiles = XAI_PROFILES

    def build(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None, **kwargs: Any) -> BaseChatModel:
        return ChatXAI(model=model, xai_api_key=api_key, **self.common_kwargs(facts), **kwargs)

    async def check_key(self, api_key: SecretStr | None, options: Mapping[str, str] | None = None) -> KeyCheck:
        return await check_bearer_key(API_BASE, api_key)


__all__ = ["XAIProvider"]
