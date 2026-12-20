"""Settings → Providers (plan 47 §5): the user's model providers and the picker list.

Mounted at ``/v1/providers``. Every route is user-scoped (``validate_userId``
binds the path user to the session) and rate-limited per plan §5, each limit an
endpoint parameter after the auth check so nobody else can drain a user's
budget; every write requires the CSRF token. Key writes (save, remove) need
plan 46's fresh-sign-in window (``403 step_up_required``); a test and turning a
provider on or off do not — switching off must never be slowed down.
``PUT /embedding-model`` changes the conversation-search model (same limit as
on / off: a choice, not a key write; no fresh sign-in).
``/models``, ``/embedding-model`` and ``/custom-servers`` are declared before
the ``/{provider}`` routes so the words are never read as provider ids.

``/custom-servers`` (plan 47 §3.12) adds, edits and removes the user's own
OpenAI-compatible servers; their key, test and on/off use the provider routes
with the server's provider id (``endpoint:custom-<16 hex>``). Adding one with
a key, moving one that has a key and removing one need the fresh sign-in
(checked in ``engine.account.custom_servers`` where it depends on the body).
Thin: the logic is in ``engine.account.providers``, ``custom_servers``,
``embedding_model`` and ``engine.agents.model_availability``.
"""
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext, AuthUser, require_csrf_protection, require_session
from core.database import get_db
from core.logging import set_context
from core.security.rate_limit import (
    provider_key_rate_limit,
    provider_read_rate_limit,
    provider_remove_rate_limit,
    provider_test_rate_limit,
    provider_toggle_rate_limit,
)
from engine.account import custom_servers, embedding_model
from engine.account.providers import lifecycle as provider_lifecycle
from engine.account.providers import views as provider_views
from engine.account.step_up import require_secrets_window
from engine.agents import model_availability
from schema import (
    PROVIDER_ID_PATTERN,
    SERVER_ID_PATTERN,
    CustomServerCreate,
    CustomServerModelWrite,
    CustomServerUpdate,
    EmbeddingModelChoiceOut,
    EmbeddingModelChoiceWrite,
    PickerResponse,
    ProviderKeyWrite,
    ProviderOut,
    ProviderPatch,
    ProvidersResponse,
)
from utils.validators import validate_userId

router = APIRouter()

ProviderId = Annotated[str, Path(pattern=PROVIDER_ID_PATTERN, max_length=48)]
ServerId = Annotated[str, Path(pattern=SERVER_ID_PATTERN, max_length=32)]


@router.get("/{user_id}", response_model=ProvidersResponse)
async def get_providers(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_read_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> ProvidersResponse:
    """Every provider the platform offers with your state; the key hint and dates after a fresh sign-in."""
    set_context(user_id=user_id)
    return await provider_views.list_providers(db, user_id, ctx.id)


@router.get("/{user_id}/models", response_model=PickerResponse)
async def get_provider_models(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> PickerResponse:
    """The picker list: the offered models of your active providers, grouped, newest first."""
    set_context(user_id=user_id)
    return await model_availability.picker(db, user_id)


@router.get("/{user_id}/embedding-model", response_model=EmbeddingModelChoiceOut)
async def get_embedding_model(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> EmbeddingModelChoiceOut:
    """Your embedding model for conversation search (chosen for you), whether it can run, and the options."""
    set_context(user_id=user_id)
    return await embedding_model.embedding_choice(db, user_id)


@router.put("/{user_id}/embedding-model", response_model=EmbeddingModelChoiceOut,
            dependencies=[Depends(require_csrf_protection)])
async def put_embedding_model(
    user_id: str,
    body: EmbeddingModelChoiceWrite,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_toggle_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> EmbeddingModelChoiceOut:
    """Pick the embedding model for conversation search among the offered ones; a change re-indexes everything.

    The same model again is a no-op; another one queues every message for
    re-embedding with it, on the key of its provider, in the background.
    """
    set_context(user_id=user_id)
    return await embedding_model.choose(db, user_id, body.spec)


@router.post("/{user_id}/custom-servers", response_model=ProviderOut, status_code=status.HTTP_201_CREATED,
             dependencies=[Depends(require_csrf_protection)])
async def post_custom_server(
    user_id: str,
    body: CustomServerCreate,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_key_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> ProviderOut:
    """Add your own OpenAI-compatible server (name, https base URL, optional key); it is tested at once."""
    set_context(user_id=user_id)
    return await custom_servers.create_server(db, user_id, body, ctx.id)


@router.patch("/{user_id}/custom-servers/{server_id}", response_model=ProviderOut,
              dependencies=[Depends(require_csrf_protection)])
async def patch_custom_server(
    user_id: str,
    server_id: ServerId,
    body: CustomServerUpdate,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_toggle_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> ProviderOut:
    """Rename a custom server or move it to another URL (which switches it off and tests it again)."""
    set_context(user_id=user_id)
    return await custom_servers.update_server(db, user_id, server_id, body, ctx.id)


@router.patch("/{user_id}/custom-servers/{server_id}/models", response_model=ProviderOut,
              dependencies=[Depends(require_csrf_protection)])
async def patch_custom_server_model(
    user_id: str,
    server_id: ServerId,
    body: CustomServerModelWrite,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_toggle_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> ProviderOut:
    """Set (or clear) the context window of one of the server's models that nothing describes."""
    set_context(user_id=user_id)
    return await custom_servers.set_model_context(db, user_id, server_id, body, ctx.id)


@router.delete("/{user_id}/custom-servers/{server_id}", status_code=status.HTTP_204_NO_CONTENT,
               dependencies=[Depends(require_csrf_protection)])
async def delete_custom_server(
    user_id: str,
    server_id: ServerId,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_remove_rate_limit),
    _ctx: AuthContext = Depends(require_secrets_window),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Remove a custom server and its key: its models stop working at once."""
    set_context(user_id=user_id)
    await custom_servers.delete_server(db, user_id, server_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/{user_id}/{provider_id}/key", response_model=ProviderOut,
            dependencies=[Depends(require_csrf_protection)])
async def put_provider_key(
    user_id: str,
    provider_id: ProviderId,
    body: ProviderKeyWrite,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_key_rate_limit),
    ctx: AuthContext = Depends(require_secrets_window),
    db: AsyncSession = Depends(get_db),
) -> ProviderOut:
    """Save (or replace) a key: sealed, tested at once and turned on; a rejected key stores nothing.

    A provider that turns on while the user has no embedding model gets its
    default one chosen (OpenAI, Google), so conversation search just works.
    """
    set_context(user_id=user_id)
    saved = await provider_lifecycle.save_key(db, user_id, provider_id, body.apiKey.get_secret_value(), ctx.id,
                                     workspace_id=body.workspaceId)
    await embedding_model.auto_choose(db, user_id, provider_id)
    return saved


@router.post("/{user_id}/{provider_id}/test", response_model=ProviderOut,
             dependencies=[Depends(require_csrf_protection)])
async def post_provider_test(
    user_id: str,
    provider_id: ProviderId,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_test_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> ProviderOut:
    """Re-run the test call with the saved key; updates the state and the model list."""
    set_context(user_id=user_id)
    return await provider_lifecycle.retest_provider(db, user_id, provider_id, ctx.id)


@router.patch("/{user_id}/{provider_id}", response_model=ProviderOut,
              dependencies=[Depends(require_csrf_protection)])
async def patch_provider(
    user_id: str,
    provider_id: ProviderId,
    body: ProviderPatch,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_toggle_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> ProviderOut:
    """Turn a provider on (needs a passed test) or off (immediate); on may choose the embedding model."""
    set_context(user_id=user_id)
    toggled = await provider_lifecycle.set_enabled(db, user_id, provider_id, body.enabled, ctx.id)
    if body.enabled:
        await embedding_model.auto_choose(db, user_id, provider_id)
    return toggled


@router.delete("/{user_id}/{provider_id}", status_code=status.HTTP_204_NO_CONTENT,
               dependencies=[Depends(require_csrf_protection)])
async def delete_provider(
    user_id: str,
    provider_id: ProviderId,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(provider_remove_rate_limit),
    _ctx: AuthContext = Depends(require_secrets_window),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Remove the key and the provider: its models stop working at once.

    When it held the embedding model, conversation search moves to the next
    provider that offers one (``engine.account.embedding_model``).
    """
    set_context(user_id=user_id)
    await embedding_model.remove_provider(db, user_id, provider_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
