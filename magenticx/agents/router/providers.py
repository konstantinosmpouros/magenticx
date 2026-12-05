"""Testing a user's provider key (plan 47 §3.2, §5): ``POST /providers/{provider_id}/validate``.

The bridge calls it when a key is saved or tested; the key arrives in
``X-Provider-Credentials`` (a custom server's base URL in
``X-Provider-Endpoints``, an Anthropic workspace in ``X-Provider-Options``).
The logic and the answer's meaning are in ``utils.providers``.
Internal-caller only.
"""
from fastapi import APIRouter, Depends, Path, Request, status

from core.security.internal_trust import require_internal_caller
from harness.models.credentials import bind_credentials, parse_request_credentials
from schema import ProviderValidation
from utils.providers import check_provider_key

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

    The credentials are bound for the request (possibly none: a missing key
    is the ``428`` the check itself answers, not the dependency's).
    """
    credentials = parse_request_credentials(request)
    bind_credentials(credentials)
    return await check_provider_key(provider_id, credentials)
