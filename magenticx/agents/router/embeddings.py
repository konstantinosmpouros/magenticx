"""``POST /embed``: embed a batch of texts on one user's embedding model and key.

The bridge sends the model spec in the body and that provider's key in
``X-Provider-Credentials``. The logic and every answer it gives are in
``utils.embeddings``. Internal-caller only.
"""
from fastapi import APIRouter, Depends, status

from core.security.internal_trust import require_internal_caller
from harness.models.credentials import ProviderCredentials, require_provider_credentials
from schema import EmbedRequest, EmbedResponse
from utils.embeddings import embed_texts

router = APIRouter()


@router.post(
    "/embed",
    response_model=EmbedResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def embed(
    req: EmbedRequest,
    credentials: ProviderCredentials = Depends(require_provider_credentials),
) -> EmbedResponse:
    """Embed ``req.texts`` with ``req.model``; one vector per text, order preserved."""
    return await embed_texts(req, credentials)
