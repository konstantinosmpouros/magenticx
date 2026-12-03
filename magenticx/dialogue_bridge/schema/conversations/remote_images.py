"""Remote-image DTOs: the request that saves a picture from another site on the
answer that shows it (``POST /v1/remote-images/{user_id}/messages/{cid}/{mid}``).

The response is the saved row as an ordinary :class:`AttachmentOut`
(``origin = "remote_image"``, ``source_url`` set), so the chat handles it like
any other attachment of the message.
"""
from pydantic import BaseModel, ConfigDict, Field, field_validator

#: Longest URL accepted, in characters and in UTF-8 bytes (the column is
#: ``String(2048)`` and the URL is part of a unique btree index, whose entries
#: Postgres caps at about 2.7 KB).
REMOTE_IMAGE_URL_MAX = 2048


class RemoteImageSaveIn(BaseModel):
    """The image URL to save on the message, exactly as the answer's Markdown wrote it.

    Only its shape is checked here; the engine checks that the answer really
    names it and that the egress rules allow it (https on 443, no credentials).
    """

    model_config = ConfigDict(extra="forbid")

    url: str = Field(..., min_length=8, max_length=REMOTE_IMAGE_URL_MAX)

    @field_validator("url")
    @classmethod
    def _bounded_url(cls, value: str) -> str:
        """Trimmed, and no longer than the column in bytes either (a non-ASCII URL
        can be within the character limit and past the index's)."""
        value = value.strip()
        if len(value) < 8 or len(value.encode("utf-8")) > REMOTE_IMAGE_URL_MAX:
            raise ValueError("The image URL is empty or too long.")
        return value
