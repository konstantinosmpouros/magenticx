"""Google (Gemini API): chat models, key checks, and the facts Google's model list gives.

Google's list call (``GET /v1beta/models``) states each model's token limits
and whether it thinks — the ``provider`` layer of the catalogue. The key is
sent in the ``x-goog-api-key`` header, never in the URL, so it cannot end up
in an access log. Effort is Gemini's ``thinking_level``, per call. Gemini's
embedding models (``gemini-embedding-001``…) run through
``GoogleGenerativeAIEmbeddings`` on the caller's key.

**No native web search for Deep Research** (``native_web_search`` stays off).
Grounding with Google Search exists, but on ``generateContent`` — the API
``langchain-google-genai`` calls — a grounding chunk is documented only as a
"URI reference" and a title (its ``domain`` "is not supported in Gemini
API"), not as the page's own URL; the ``url_citation`` annotations with page
URLs belong to the Interactions API, which the package does not use. Without
verifiable page URLs a citation cannot be checked, so research does not use it.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from langchain_core.embeddings import Embeddings
from langchain_core.language_models import BaseChatModel
from langchain_google_genai import ChatGoogleGenerativeAI, GoogleGenerativeAIEmbeddings
from langchain_google_genai.data._profiles import _PROFILES as GOOGLE_PROFILES
from pydantic import SecretStr

from core.settings import EffortLevel, settings
from harness.models.facts import ModelFacts, clean_layer
from harness.models.providers.base import (
    MAX_LIST_PAGES,
    KeyCheck,
    ProviderAdapter,
    get_json,
    list_items,
    secret_value,
)

API_BASE = "https://generativelanguage.googleapis.com/v1beta"


def model_kind(item: Mapping[str, Any]) -> str | None:
    """``embedding`` for a model that only embeds (``embedContent`` without ``generateContent``).

    ``None`` otherwise: whether a generating model is a chat model is left to
    models.dev, which tells chat from image and speech models.
    """
    methods = item.get("supportedGenerationMethods")
    if not isinstance(methods, list):
        return None
    if "embedContent" in methods and "generateContent" not in methods:
        return "embedding"
    return None


def model_layer(item: Mapping[str, Any]) -> dict[str, Any]:
    """The catalogue layer one Gemini ``Model`` describes."""
    thinking = item.get("thinking")
    kind = model_kind(item)
    if kind == "embedding":
        # An embedding model's "input limit" is its text cap, not a chat window.
        return clean_layer({"name": item.get("displayName"), "kind": kind})
    return clean_layer({
        "name": item.get("displayName"),
        "context_window": item.get("inputTokenLimit"),
        "max_output": item.get("outputTokenLimit"),
        "reasoning": thinking if isinstance(thinking, bool) else None,
    })


class GoogleProvider(ProviderAdapter):
    """Google's Gemini chat models, keys and model facts."""

    id = "google"
    name = "Google"
    langchain_profiles = GOOGLE_PROFILES

    def common_kwargs(self, facts: ModelFacts | None) -> dict[str, Any]:
        """As every provider, but LangChain's Gemini class spells the retry count ``retries``."""
        kwargs = super().common_kwargs(facts)
        kwargs["retries"] = kwargs.pop("max_retries")
        return kwargs

    def build(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None, **kwargs: Any) -> BaseChatModel:
        return ChatGoogleGenerativeAI(model=model, google_api_key=api_key, **self.common_kwargs(facts), **kwargs)

    def build_embeddings(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None) -> Embeddings:
        """``GoogleGenerativeAIEmbeddings`` for ``model`` on ``api_key``, bounded in time."""
        return GoogleGenerativeAIEmbeddings(
            model=model,
            google_api_key=api_key,
            # The Gemini Developer API on the user's key, never Vertex AI from the environment.
            vertexai=False,
            client_args={"timeout": settings.model_catalog.embed_timeout_seconds},
        )

    async def check_key(self, api_key: SecretStr | None, options: Mapping[str, str] | None = None) -> KeyCheck:
        headers = {"x-goog-api-key": secret_value(api_key)}
        models: list[str] = []
        facts: dict[str, dict[str, Any]] = {}
        params: dict[str, str] = {"pageSize": "1000"}
        for _ in range(MAX_LIST_PAGES):
            payload = await get_json(f"{API_BASE}/models", headers=headers, params=params)
            for item in list_items(payload, "models"):
                name = item.get("name") if isinstance(item, Mapping) else None
                if isinstance(name, str) and name.startswith("models/"):
                    model_id = name[len("models/"):]
                    models.append(model_id)
                    facts[model_id] = model_layer(item)
            token = payload.get("nextPageToken")
            if not isinstance(token, str) or not token:
                break
            params = {"pageSize": "1000", "pageToken": token}
        return KeyCheck(valid=True, reason="ok", models=sorted(set(models)), facts=facts)

    def effort_settings(self, model: Any, current: Mapping[str, Any], effort: EffortLevel) -> dict[str, Any]:
        return {"thinking_level": effort}


__all__ = ["GoogleProvider", "model_layer"]
