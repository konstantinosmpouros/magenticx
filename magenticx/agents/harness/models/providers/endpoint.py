"""OpenAI-compatible endpoints: the admin's (``LLM_ENDPOINTS``) and each user's own custom servers.

**Admin endpoints** (e.g. a vLLM with LMCache inside the stack's network). One
adapter per endpoint in the admin's list; its provider id is ``endpoint:<id>``
and its base URL is read from the list, never from a request. They connect
directly (``egress`` false): the egress proxy would refuse an internal host.

**Custom servers** (plan 47 §3.12). A user's own server is provider
``endpoint:custom-<16 hex>``; its base URL and its models' facts arrive with
the request's credentials (``X-Provider-Endpoints``, resolved by the bridge
from the owner's own rows). Every call to it — the model list, chat,
embeddings, sync or async — goes through the stack's egress proxy
(``core.security.mcp_egress``: ``MCP_GATEWAY_URL``, no environment proxies,
no redirects, http or https on any port), which refuses private, loopback, link-local
and internal addresses. With no proxy configured a custom server cannot be
reached at all (:class:`~harness.models.errors.EndpointEgressUnavailable`),
never directly.

The models and their facts are the endpoint's declaration (the ``override``
layer); vLLM's own ``GET /models`` adds ``max_model_len`` as the window (the
``provider`` layer). An endpoint may need no key: then none is sent, and the
client is given a placeholder so it never falls back to an environment
variable. A model declared ``kind: "embedding"`` is served through the
endpoint's OpenAI-style ``/embeddings``.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import httpx
from langchain_core.embeddings import Embeddings
from langchain_core.language_models import BaseChatModel
from langchain_openai import ChatOpenAI, OpenAIEmbeddings
from pydantic import SecretStr

from core.security.mcp_egress import McpEgressUnavailable, mcp_http_client, mcp_sync_http_client
from core.settings import LlmEndpoint, settings
from harness.models.credentials import CustomEndpoint
from harness.models.errors import EndpointEgressUnavailable
from harness.models.facts import ModelFacts, clean_layer
from harness.models.providers.base import KeyCheck, ListUnreachable, ProviderAdapter, get_json, list_items
from harness.models.spec import ENDPOINT_PREFIX

#: What a keyless endpoint's client is given instead of a key (the OpenAI SDK requires one).
_NO_KEY = SecretStr("no-key")


class EndpointProvider(ProviderAdapter):
    """One OpenAI-compatible endpoint: an admin's (direct) or a user's custom server (through the egress proxy)."""

    def __init__(self, endpoint: LlmEndpoint, *, egress: bool = False) -> None:
        self.endpoint = endpoint
        self.id = f"{ENDPOINT_PREFIX}{endpoint.id}"
        self.name = endpoint.name
        self.needs_key = endpoint.needs_key
        #: Whether every call goes through the egress proxy (a user's custom server).
        self.egress = egress

    @classmethod
    def custom(cls, custom: CustomEndpoint) -> "EndpointProvider":
        """The adapter for a user's custom server, from this call's credentials.

        ``needs_key`` is false here: whether a key is sent is the bridge's
        decision (an empty entry means none), not this service's.
        """
        endpoint_id = custom.provider_id[len(ENDPOINT_PREFIX):]
        definition = LlmEndpoint.model_construct(
            id=endpoint_id, name=endpoint_id, base_url=custom.base_url, needs_key=False, models=dict(custom.models),
        )
        return cls(definition, egress=True)

    def endpoint_layers(self) -> dict[str, dict[str, Any]]:
        """The declared facts for every model this endpoint serves."""
        return {
            model: clean_layer(facts.model_dump(mode="json", exclude_none=True))
            for model, facts in self.endpoint.models.items()
        }

    def _egress_clients(self, timeout: float) -> dict[str, Any]:
        """The SDK's async and sync HTTP clients through the egress proxy (custom servers only)."""
        if not self.egress:
            return {}
        try:
            return {
                "http_async_client": mcp_http_client(timeout=httpx.Timeout(timeout), endpoint=True),
                "http_client": mcp_sync_http_client(timeout=httpx.Timeout(timeout), endpoint=True),
            }
        except McpEgressUnavailable as exc:
            raise EndpointEgressUnavailable(self.id) from exc

    def build(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None, **kwargs: Any) -> BaseChatModel:
        """``ChatOpenAI`` on the endpoint's Chat Completions, reporting token usage when it streams.

        LangChain leaves ``stream_usage`` off for any custom base URL or HTTP
        client, so a streamed call would end with no usage chunk and the usage
        analytics and the context ring would read zero. It is turned on here,
        as the OpenAI adapter gets it by default: the servers this adapter is
        for (vLLM, Ollama, llama.cpp, LM Studio, TGI) accept
        ``stream_options.include_usage``; one that ignores it simply reports
        nothing, as before. A call site may still pass its own ``stream_usage``.
        """
        return ChatOpenAI(
            model=model,
            base_url=self.endpoint.base_url,
            api_key=api_key or _NO_KEY,
            use_responses_api=False,
            **self._egress_clients(settings.model_catalog.request_timeout_seconds),
            **self.common_kwargs(facts),
            **{"stream_usage": True, **kwargs},
        )

    def build_embeddings(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None) -> Embeddings:
        """An OpenAI-style embeddings client on this endpoint (no OpenAI tokenizer: the model is not OpenAI's)."""
        return OpenAIEmbeddings(
            model=model,
            base_url=self.endpoint.base_url,
            api_key=api_key or _NO_KEY,
            check_embedding_ctx_length=False,
            request_timeout=settings.model_catalog.embed_timeout_seconds,
            max_retries=settings.model_catalog.max_retries,
            **self._egress_clients(settings.model_catalog.embed_timeout_seconds),
        )

    async def check_key(self, api_key: SecretStr | None, options: Mapping[str, str] | None = None) -> KeyCheck:
        headers = {"Authorization": f"Bearer {api_key.get_secret_value()}"} if api_key else {}
        client: httpx.AsyncClient | None = None
        if self.egress:
            try:
                client = mcp_http_client(
                    timeout=httpx.Timeout(settings.model_catalog.validate_timeout_seconds), endpoint=True
                )
            except McpEgressUnavailable:
                raise ListUnreachable("no egress proxy for custom servers") from None
        payload = await get_json(f"{self.endpoint.base_url.rstrip('/')}/models", headers=headers, client=client)
        models: list[str] = []
        facts: dict[str, dict[str, Any]] = {}
        for item in list_items(payload, "data"):
            if isinstance(item, Mapping) and isinstance(item.get("id"), str):
                models.append(item["id"])
                facts[item["id"]] = clean_layer({"context_window": item.get("max_model_len")})
        return KeyCheck(valid=True, reason="ok", models=sorted(set(models)), facts=facts)


__all__ = ["EndpointProvider"]
