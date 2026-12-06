"""``POST /embed`` DTOs: the bridge embeds a batch of texts on one user's embedding model (plan 47 phase 4).

The model is the user's own (the bridge chooses it from their active
providers) and travels with every call; the key travels in ``X-Provider-Credentials``, never in the body.
"""
from typing import Annotated, List

from pydantic import BaseModel, Field

#: The most texts one call may carry, and the longest text (the bridge sends at most 8 000 chars).
EMBED_MAX_TEXTS = 256
EMBED_MAX_CHARS = 32_000


class EmbedRequest(BaseModel):
    """Bridge → agents: texts to embed with ``model``. ``embeddings[i]`` answers ``texts[i]``."""

    texts: List[Annotated[str, Field(max_length=EMBED_MAX_CHARS)]] = Field(..., max_length=EMBED_MAX_TEXTS)
    model: str = Field(..., min_length=3, max_length=256, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{2,255}$")



class EmbedResponse(BaseModel):
    """One vector per input text, the model spec that made them and their length."""

    embeddings: List[List[float]]
    model: str
    dimensions: int
