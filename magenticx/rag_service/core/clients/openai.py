"""OpenAI embeddings for Chroma retrieval, built per request on the caller's own key (plan 47).

There is no platform key: the caller (the agents service, on behalf of a user)
sends the user's OpenAI key in ``X-Provider-Credentials`` and ``/retrieve``
builds a client for that one request. The collections were embedded with
``text-embedding-3-large``, and a query must use the model its collection was
built with. Never cached, never read from the environment.
"""
from langchain_openai import OpenAIEmbeddings
from pydantic import SecretStr

#: The model the existing Chroma collections were embedded with.
COLLECTION_EMBEDDING_MODEL = "text-embedding-3-large"
#: One embedding call to OpenAI (a single query).
EMBED_TIMEOUT_SECONDS = 30.0


def embeddings_for(api_key: SecretStr) -> OpenAIEmbeddings:
    """An embeddings client on ``api_key`` for one request."""
    return OpenAIEmbeddings(
        model=COLLECTION_EMBEDDING_MODEL,
        api_key=api_key,
        check_embedding_ctx_length=False,
        request_timeout=EMBED_TIMEOUT_SECONDS,
        max_retries=2,
    )
