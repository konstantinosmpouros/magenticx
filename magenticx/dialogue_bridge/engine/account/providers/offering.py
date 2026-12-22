"""The providers a user can set up (plan 47): the platform's built-in ones, the
admin's endpoints (``LLM_ENDPOINTS``) and the user's own custom servers.

Ids, display names, the side-call order, and how a model spec names its
provider. Nothing here reads a key or a lifecycle row.
"""
from __future__ import annotations

from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserModelServerTable
from core.settings import settings
from engine.account import model_servers

#: The built-in providers, in the order side calls try them (plan 47 §5).
BUILTIN_PROVIDERS: tuple[tuple[str, str], ...] = (
    ("openai", "OpenAI"),
    ("anthropic", "Anthropic"),
    ("google", "Google"),
    ("xai", "xAI"),
)
ENDPOINT_PREFIX = "endpoint:"
#: The built-in providers whose own web search serves Deep Research when the user
#: has no web search MCP server (plan 06): their answers cite each page's URL.
#: The agents' adapters say the same (``ProviderAdapter.native_web_search``); a
#: test there pins the two lists together. Google and xAI are not here: see their
#: adapters for why. Admin endpoints and custom servers never search natively.
NATIVE_WEB_SEARCH_PROVIDERS: frozenset[str] = frozenset(("openai", "anthropic"))

@dataclass(frozen=True)
class ProviderInfo:
    """One provider a user can set up: a built-in one, an admin endpoint, or their own custom server."""

    id: str
    name: str
    kind: str  # "builtin" | "endpoint" | "custom"
    needs_key: bool = True


def offered_providers() -> list[ProviderInfo]:
    """The built-in providers, then the admin's endpoints (``LLM_ENDPOINTS``), in side-call order."""
    providers = [ProviderInfo(id=pid, name=name, kind="builtin") for pid, name in BUILTIN_PROVIDERS]
    providers.extend(
        ProviderInfo(id=f"{ENDPOINT_PREFIX}{e['id']}", name=e["name"], kind="endpoint", needs_key=bool(e["needs_key"]))
        for e in settings.providers.endpoints
    )
    return providers


def provider_info(provider_id: str) -> ProviderInfo | None:
    """The platform provider with that id, or None (an unknown id, a removed endpoint, a custom server)."""
    return next((p for p in offered_providers() if p.id == provider_id), None)


def is_known_provider_id(provider_id: str) -> bool:
    """Whether ``provider_id`` names a platform provider or has a custom server's shape (owner not checked)."""
    return provider_info(provider_id) is not None or model_servers.is_custom_provider_id(provider_id)


def _custom_info(server: UserModelServerTable) -> ProviderInfo:
    return ProviderInfo(id=model_servers.provider_id_of(server.id), name=server.name, kind="custom",
                        needs_key=bool(server.needs_key))


async def _user_offering(
    db: AsyncSession, user_id: str
) -> tuple[list[ProviderInfo], dict[str, UserModelServerTable]]:
    """The providers this user can set up, in side-call order, and their custom servers by provider id."""
    servers = {model_servers.provider_id_of(row.id): row for row in await model_servers.user_servers(db, user_id)}
    return [*offered_providers(), *(_custom_info(row) for row in servers.values())], servers


async def user_offered_providers(db: AsyncSession, user_id: str) -> list[ProviderInfo]:
    """The platform's providers, then this user's own custom servers (oldest first)."""
    return (await _user_offering(db, user_id))[0]


async def user_provider_info(db: AsyncSession, user_id: str, provider_id: str) -> ProviderInfo | None:
    """One provider this user can set up: a platform one, or a custom server of **theirs** (never another user's)."""
    if model_servers.is_custom_provider_id(provider_id):
        row = await model_servers.server_row(db, user_id, model_servers.server_id_of(provider_id))
        return _custom_info(row) if row is not None else None
    return provider_info(provider_id)


def provider_order(provider_id: str) -> int:
    """A provider's place in the side-call order; custom servers and unknown ids last."""
    for index, info in enumerate(offered_providers()):
        if info.id == provider_id:
            return index
    return len(BUILTIN_PROVIDERS) + 10_000


def provider_of_spec(spec: str | None) -> str | None:
    """The provider id of a model spec: ``openai:gpt-6`` → ``openai``,
    ``endpoint:vllm:qwen3`` → ``endpoint:vllm``; None when it names none."""
    if not isinstance(spec, str) or ":" not in spec:
        return None
    head, _, rest = spec.partition(":")
    if head == "endpoint":
        endpoint_id, sep, model = rest.partition(":")
        return f"{ENDPOINT_PREFIX}{endpoint_id}" if endpoint_id and sep and model else None
    return head if head and rest else None


def model_of_spec(spec: str) -> str:
    """The model id part of a spec (what the provider's own list names)."""
    provider = provider_of_spec(spec) or ""
    return spec[len(provider) + 1:] if provider else spec


def secret_purpose(provider_id: str) -> str:
    """The plan 46 store purpose of a provider's key."""
    return f"llm_provider:{provider_id}:api_key"


async def require_offered(db: AsyncSession, user_id: str, provider_id: str) -> ProviderInfo:
    """The provider, if this user can set it up; 404 otherwise (another user's server too)."""
    info = await user_provider_info(db, user_id, provider_id)
    if info is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                            detail={"code": "provider_not_found", "message": "No such provider."})
    return info


async def _server_for(db: AsyncSession, user_id: str, provider_id: str) -> UserModelServerTable | None:
    """The user's own custom server behind ``provider_id`` (None for a platform provider)."""
    if not model_servers.is_custom_provider_id(provider_id):
        return None
    return await model_servers.server_row(db, user_id, model_servers.server_id_of(provider_id))

