"""Testing a user's provider key (plan 47 §3.2, §5): ``POST /providers/{provider_id}/validate``.

The bridge calls it when a key is saved or tested: the key arrives in
``X-Provider-Credentials`` (that one provider), never in a body, URL or log.
The provider's own list call (10 s) answers ``{valid, reason, models}``:
``auth`` for a rejected key (the bridge stores nothing), ``unreachable`` when
the provider could not be asked (the bridge leaves it ``configured``),
``refused`` when it refused the request for a reason it states (with its own
``message``, e.g. an Anthropic key that needs ``X-Provider-Options``'
workspace id). The
model ids are returned unfiltered; the facts the list carries are stored in
the model catalogue as the provider's layer. Internal-caller only.

A user's custom server (``endpoint:custom-<hex>``, plan 47 §3.12) arrives with
its base URL in ``X-Provider-Endpoints``; it is tested through the egress
proxy, and its answer adds ``facts`` (each model's context window and where it
came from). Nothing about a custom server is written to the catalogue.
"""
from fastapi import APIRouter, Depends, HTTPException, Path, Request, status

from core.logging import get_logger
from core.security.internal_trust import require_internal_caller
from harness.models.catalog import custom_validation_facts, record_provider_facts
from harness.models.credentials import bind_credentials, key_missing_error, parse_request_credentials
from harness.models.errors import UnknownProvider
from harness.models.providers import provider_adapter
from harness.models.spec import is_custom_provider_id, is_provider_id
from schema import ProviderValidation

logger = get_logger(__name__)

router = APIRouter()

ProviderId = Path(..., min_length=1, max_length=48)


@router.post(
    "/providers/{provider_id}/validate",
    response_model=ProviderValidation,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def validate_provider_key(request: Request, provider_id: str = ProviderId) -> ProviderValidation:
    """Test the key the header carries for ``provider_id`` with the provider's own model list.

    ``428 provider_key_missing`` without one. An admin endpoint that needs no
    key is sent as ``{"endpoint:<id>": ""}`` and tested without a key.
    """
    credentials = parse_request_credentials(request)
    bind_credentials(credentials)
    if not is_provider_id(provider_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown provider.")
    try:
        adapter = provider_adapter(provider_id, credentials)
    except UnknownProvider as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown provider.") from exc
    key = credentials.get(provider_id)
    if key is None and (adapter.needs_key or provider_id not in credentials):
        raise key_missing_error([provider_id])
    check = await adapter.run_check(key, credentials.options(provider_id))
    custom = is_custom_provider_id(provider_id)
    if check.valid and not custom:
        await record_provider_facts(provider_id, check)
    logger.info("provider_key_validated", "Tested a provider key", provider=provider_id,
                valid=check.valid, reason=check.reason, model_count=len(check.models))
    return ProviderValidation(
        valid=check.valid, reason=check.reason, models=check.models,
        facts=custom_validation_facts(check) if check.valid and custom else {},
        message=check.message if check.reason in ("auth", "refused") else None,
    )
