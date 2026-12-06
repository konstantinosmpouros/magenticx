"""Testing a user's provider key with the provider's own model list (``POST /providers/{id}/validate``).

The key arrives in ``X-Provider-Credentials`` (that one provider), never in a
body, URL or log. The answer is ``{valid, reason, models}``: ``auth`` for a
rejected key, ``unreachable`` when the provider could not be asked,
``refused`` when it refused the request for a reason it states (with its own
``message``). The facts the list carries are stored in the model catalogue as
the provider's layer — except for a user's custom server
(``endpoint:custom-<hex>``, plan 47 §3.12), which is tested through the egress
proxy and whose answer adds ``facts`` (each model's context window and where
it came from) without anything being written to the catalogue.
"""
from fastapi import HTTPException, status

from core.logging import get_logger
from harness.models.catalog import custom_validation_facts, record_provider_facts
from harness.models.credentials import ProviderCredentials, key_missing_error
from harness.models.errors import UnknownProvider
from harness.models.providers import provider_adapter
from harness.models.spec import is_custom_provider_id, is_provider_id
from schema import ProviderValidation

logger = get_logger(__name__)


async def check_provider_key(provider_id: str, credentials: ProviderCredentials) -> ProviderValidation:
    """Test the key ``credentials`` carry for ``provider_id``.

    ``404`` for a provider this deployment does not have, ``428
    provider_key_missing`` without a key. An admin endpoint that needs no key
    is sent as ``{"endpoint:<id>": ""}`` and tested without one.
    """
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


__all__ = ["check_provider_key"]
