"""Embedding a batch of texts on one user's embedding model and key (``POST /embed``).

The bridge's conversation embeddings (the message sweeper, ``search_past_conversations``)
run on each user's embedding model, which the bridge chooses from one of their
active providers. The client is built for the one request (no shared key, no
environment fallback, no cache), and every failure is mapped to the code the
bridge acts on.
"""
from fastapi import HTTPException, status

from core.error_handling import provider_error_handler
from core.logging import get_logger
from harness.models.catalog import record_embedding_dimensions
from harness.models.credentials import ProviderCredentials, key_missing_error
from harness.models.errors import (
    EmbeddingsUnsupported,
    EndpointEgressUnavailable,
    ProviderKeyMissing,
    UnknownProvider,
    auth_failure_provider,
    key_invalid_error,
)
from harness.models.factory import build_embeddings
from harness.models.spec import InvalidModelSpec, parse_spec
from schema import EmbedRequest, EmbedResponse

logger = get_logger(__name__)


def _unsupported(spec: str) -> HTTPException:
    """``422 embedding_model_unsupported``: the spec is not an embedding model this service can run."""
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail={"code": EmbeddingsUnsupported.code, "message": f"{spec} is not an embedding model."},
    )


async def embed_texts(req: EmbedRequest, credentials: ProviderCredentials) -> EmbedResponse:
    """Embed ``req.texts`` with ``req.model`` on the caller's key; one vector per text, order preserved.

    ``428 provider_key_missing`` without a key for the spec's provider, ``422``
    for a spec that is not an embedding model, ``401 provider_key_invalid``
    when the provider rejects the key, ``503 endpoint_egress_unavailable`` for
    a custom server with no egress proxy, ``502`` / ``503`` for other provider
    failures. The first answer of a model whose dimensions no source stated
    records them in the catalogue.
    """
    try:
        parsed = parse_spec(req.model)
        client = build_embeddings(parsed.spec, credentials)
    except (InvalidModelSpec, UnknownProvider, EmbeddingsUnsupported) as exc:
        raise _unsupported(req.model) from exc
    except ProviderKeyMissing as exc:
        raise key_missing_error([exc.provider]) from exc
    except EndpointEgressUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": EndpointEgressUnavailable.code, "provider": exc.provider,
                    "message": "Custom model servers cannot be reached on this deployment."},
        ) from exc
    spec = parsed.spec

    if not req.texts:
        return EmbedResponse(embeddings=[], model=spec, dimensions=0)

    try:
        vectors = await client.aembed_documents(req.texts)
    except Exception as exc:  # noqa: BLE001 — every provider SDK raises its own types; re-raised typed below
        provider = auth_failure_provider(exc)
        if provider is not None:
            logger.warning("embed_provider_key_invalid", "The provider rejected the user's key for embeddings",
                           provider=provider, model=spec)
            raise key_invalid_error(provider) from exc
        provider_error_handler.raise_provider_error(
            logger,
            exc,
            event="embed_provider_failed",
            message="Embedding request failed",
            public_detail="Embeddings are temporarily unavailable. Please try again.",
            provider=parsed.provider,
            operation="embed",
            model=spec,
        )

    lengths = {len(vector) for vector in vectors}
    if len(vectors) != len(req.texts) or len(lengths) != 1 or 0 in lengths:
        logger.warning("embed_provider_bad_answer", "The provider answered an unexpected embedding shape",
                       model=spec, text_count=len(req.texts), vector_count=len(vectors))
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY,
                            detail="The embedding provider returned an unexpected answer.")
    dimensions = lengths.pop()
    await record_embedding_dimensions(spec, dimensions)
    logger.info("embed_completed", "Embedded text batch", text_count=len(req.texts), model=spec,
                dimensions=dimensions)
    return EmbedResponse(embeddings=vectors, model=spec, dimensions=dimensions)


__all__ = ["embed_texts"]
