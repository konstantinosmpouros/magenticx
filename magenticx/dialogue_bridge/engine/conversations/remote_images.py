"""Images from other sites, shown in the chat through our own origin.

An agent's answer can embed an image by URL (``![diagram](https://…)``) — a
search tool hands it image links, a page it read has a picture. The browser
may load images from this origin only (``img-src 'self' data: blob:``): an
image fetched from another site tells that site who is reading, and when. So
the chat asks the bridge, and the bridge fetches the image instead:

* **Through the egress proxy, never directly.** The URL is chosen by a model,
  so this is a server-side request to an address someone else picked (SSRF).
  The request goes through ``mcp_gateway`` (Smokescreen), which refuses every
  non-public destination at connect time, on the same client the MCP calls
  use (``core.security.mcp_egress``): https on port 443 only, no credentials in
  the URL, no proxy settings from the environment. Redirects are followed by
  hand, at most ``MAX_REDIRECTS``, each one checked the same way.
* **Only a real raster image.** The declared type must be PNG, JPEG, GIF or
  WebP *and* the bytes must start like one (no SVG: it can carry script), and
  the body is cut off past ``REMOTE_IMAGE_MAX_BYTES``.
* **Nothing about the user leaves.** The request carries no cookie, referrer or
  user data: only the URL the answer named.

Images are cached in Redis by the URL's hash (``remote_image:{sha256}``), a
miss too, so a chat that shows the same picture again costs no new fetch; an
image too large for the cache is fetched again when asked (the browser keeps
its own copy a day).

**Saved on the answer** (:func:`save_remote_image`, migration 0061). The chat
asks once per image to keep it: the bridge fetches it as above and stores it on
that answer as an attachment with ``origin = "remote_image"`` and the URL in
``source_url``, so a reload shows the saved copy and asks nothing. Bounded to
what the answer itself shows: the message must be the caller's own assistant
answer, and the URL must appear in its stored text — the route can fetch only
images the agent wrote, never an address a client makes up. One row per
(answer, URL) (a unique partial index; a second tab's concurrent save returns
the first one's row), at most ``REMOTE_IMAGE_PER_MESSAGE_MAX`` per answer. The
saved copy is a picture of the answer, never a file of the user's: it is not
sent to the agents service, not an upload, and not listed as a file.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
from dataclasses import dataclass
from urllib.parse import unquote, urlsplit

import httpx
import redis.asyncio as aioredis
from fastapi import HTTPException, status
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from core.cache.client import create_redis_client
from core.database import AttachmentTable, BlobTable, ConversationTable, MessageTable
from core.logging import get_logger, set_context
from core.security.mcp_egress import McpEgressRefused, McpEgressUnavailable, check_mcp_url, mcp_http_client
from core.settings import settings
from schema import AttachmentOut

logger = get_logger(__name__)

#: Redirects followed by hand (each checked like the first request).
MAX_REDIRECTS = 3

#: Longest URL accepted.
MAX_URL_LENGTH = 2048

#: The declared types passed on, each with how its bytes must start.
_SIGNATURES: dict[str, tuple[bytes, ...]] = {
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/gif": (b"GIF87a", b"GIF89a"),
    "image/webp": (b"RIFF",),
}

_MISS = "-"


@dataclass(frozen=True)
class RemoteImage:
    """One fetched image, ready to serve."""

    content_type: str
    data: bytes


def is_image(content_type: str, data: bytes) -> bool:
    """The bytes really are the declared raster type (WebP: ``RIFF....WEBP``)."""
    signatures = _SIGNATURES.get(content_type)
    if not signatures or not any(data.startswith(sig) for sig in signatures):
        return False
    return content_type != "image/webp" or data[8:12] == b"WEBP"


def _key(url: str) -> str:
    return "remote_image:" + hashlib.sha256(url.encode("utf-8")).hexdigest()


class RemoteImageCache:
    """``remote_image:{sha256(url)}`` on one lazily created client."""

    def __init__(self) -> None:
        self._client: aioredis.Redis | None = None
        self._guard = asyncio.Lock()

    async def _get_client(self) -> aioredis.Redis:
        if self._client is not None:
            return self._client
        async with self._guard:
            if self._client is None:
                self._client = create_redis_client()
        return self._client

    async def get(self, url: str) -> RemoteImage | None | bool:
        """The cached image, ``False`` for a remembered miss, ``None`` when unknown."""
        raw = await (await self._get_client()).get(_key(url))
        if raw is None:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8")
        if raw == _MISS:
            return False
        try:
            entry = json.loads(raw)
            return RemoteImage(content_type=entry["t"], data=base64.b64decode(entry["b"], validate=True))
        except (ValueError, KeyError, TypeError):
            return None

    async def put(self, url: str, image: RemoteImage | None) -> None:
        """Remember the image, or that there is none; an image too large for the cache is skipped."""
        client = await self._get_client()
        cfg = settings.remote_images
        if image is None:
            await client.set(_key(url), _MISS, ex=cfg.miss_ttl_seconds)
        elif len(image.data) <= cfg.cache_max_bytes:
            value = json.dumps({"t": image.content_type, "b": base64.b64encode(image.data).decode("ascii")})
            await client.set(_key(url), value, ex=cfg.cache_ttl_seconds)


remote_image_cache = RemoteImageCache()


def normalise_url(raw: str) -> str | None:
    """``raw`` as a URL the bridge may fetch through the proxy, or ``None``."""
    url = (raw or "").strip()
    if not url or len(url) > MAX_URL_LENGTH:
        return None
    try:
        return str(check_mcp_url(url))
    except McpEgressRefused:
        return None


async def _fetch(url: str) -> RemoteImage | None:
    """The image at ``url`` through the egress proxy; ``None`` when there is no usable one."""
    cfg = settings.remote_images
    headers = {"Accept": "image/png,image/jpeg,image/gif,image/webp", "User-Agent": cfg.user_agent}
    try:
        async with mcp_http_client(timeout=httpx.Timeout(cfg.timeout_seconds)) as client:
            for _ in range(MAX_REDIRECTS + 1):
                async with client.stream("GET", url, headers=headers) as response:
                    if response.is_redirect:
                        location = response.headers.get("location", "")
                        target = normalise_url(str(response.url.join(location))) if location else None
                        if target is None:
                            return None
                        url = target
                        continue
                    if response.status_code != 200:
                        return None
                    content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
                    if content_type not in _SIGNATURES:
                        return None
                    data = bytearray()
                    async for chunk in response.aiter_bytes():
                        data.extend(chunk)
                        if len(data) > cfg.max_bytes:
                            return None
                    return RemoteImage(content_type, bytes(data)) if is_image(content_type, bytes(data)) else None
    except McpEgressUnavailable:
        logger.info("remote_image_unavailable", "No egress proxy: remote images are not fetched")
    except httpx.HTTPError as exc:  # McpEgressRefused included: a redirect the rules refuse
        logger.info("remote_image_fetch_failed", "Could not fetch a remote image", error_type=type(exc).__name__)
    return None


async def get_remote_image(raw_url: str) -> RemoteImage | None:
    """The image at ``raw_url``, from the cache or fetched; ``None`` when there is none.

    Fail-open: Redis being down only means the image is fetched again; a site
    that is down or refuses means the chat shows the link chip instead.
    """
    url = normalise_url(raw_url)
    if url is None or not settings.remote_images.enabled:
        return None
    try:
        cached = await remote_image_cache.get(url)
    except RedisError:
        cached = None
    if cached is False:
        return None
    if isinstance(cached, RemoteImage):
        return cached
    image = await _fetch(url)
    try:
        await remote_image_cache.put(url, image)
    except RedisError:
        logger.info("remote_image_cache_failed", "Could not cache a remote image")
    return image


# ---------------------------------------------------------------------------
# Saving an answer's image on the answer
# ---------------------------------------------------------------------------
#: ``attachments.origin`` of a saved copy of an answer's remote image.
REMOTE_IMAGE_ORIGIN = "remote_image"

#: The file extension a saved image gets, by its (checked) type.
_EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}

#: Anything but a plain file-name character becomes ``_``.
_UNSAFE_NAME = re.compile(r"[^A-Za-z0-9_-]+")
_NAME_STEM_MAX = 100


def file_name_for(url: str, content_type: str) -> str:
    """A harmless display name for a saved image: the URL's last path segment,
    reduced to plain characters, with the extension of the type it really is
    (``image.<ext>`` when nothing usable is left)."""
    # Decoded first, then split: an encoded "%2F" is a separator too.
    segment = unquote(urlsplit(url).path).replace("\\", "/").rsplit("/", 1)[-1]
    stem = segment.rsplit(".", 1)[0] if "." in segment else segment
    stem = _UNSAFE_NAME.sub("_", stem).strip("_-")[:_NAME_STEM_MAX]
    return f"{stem or 'image'}.{_EXTENSIONS[content_type]}"


def _not_found() -> HTTPException:
    # The same answer for "no such message", "not yours" and "not an answer":
    # the route never confirms that someone else's ids exist.
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found.")


async def _answer_text(db: AsyncSession, user_id: str, conversation_id: str, message_id: str) -> str:
    """The stored text of the caller's own assistant answer, or 404.

    Scoped through the conversation to its owner (trials excluded, as on every
    conversation route); a user message or a task notice is not an answer.
    """
    row = (
        await db.execute(
            select(MessageTable.sender, MessageTable.content)
            .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
            .where(
                MessageTable.id == message_id,
                MessageTable.conversation_id == conversation_id,
                ConversationTable.user_id == user_id,
                ConversationTable.is_trial.is_(False),
            )
        )
    ).one_or_none()
    if row is None or row.sender != "ai":
        raise _not_found()
    return row.content or ""


async def _saved_image(db: AsyncSession, message_id: str, url: str) -> AttachmentTable | None:
    """The saved copy of ``url`` on the answer, with its bytes (MessageOut inlines them)."""
    result = await db.execute(
        select(AttachmentTable)
        .options(selectinload(AttachmentTable.blob))
        .where(
            AttachmentTable.message_id == message_id,
            AttachmentTable.origin == REMOTE_IMAGE_ORIGIN,
            AttachmentTable.source_url == url,
        )
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def _saved_count(db: AsyncSession, message_id: str) -> int:
    """How many remote images the answer already keeps."""
    result = await db.execute(
        select(func.count())
        .select_from(AttachmentTable)
        .where(AttachmentTable.message_id == message_id, AttachmentTable.origin == REMOTE_IMAGE_ORIGIN)
    )
    return int(result.scalar_one())


def _too_many() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=f"An answer keeps at most {settings.remote_images.per_message_max} images.",
    )


async def save_remote_image(
    db: AsyncSession, *, user_id: str, conversation_id: str, message_id: str, url: str
) -> AttachmentOut:
    """Keep the image at ``url`` on the answer that shows it; idempotent.

    * 404 when the message is not the caller's own assistant answer;
    * 422 when the answer's stored text does not contain ``url`` (the route
      fetches only images the agent wrote), or the answer already keeps
      ``REMOTE_IMAGE_PER_MESSAGE_MAX`` images;
    * the saved row when there is one — no fetch;
    * else :func:`get_remote_image` (proxy, checks, cache); ``None`` → 404
      ``No image.`` and nothing is stored;
    * else blob + attachment in one transaction. The answer's row is locked
      for the re-check and insert (Postgres), and the unique partial index
      backs it: a concurrent save of the same URL ends with the first row.
    """
    set_context(user_id=user_id, conversation_id=conversation_id, message_id=message_id)
    text = await _answer_text(db, user_id, conversation_id, message_id)
    if url not in text:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="The answer does not show this image."
        )
    saved = await _saved_image(db, message_id, url)
    if saved is not None:
        return AttachmentOut.model_validate(saved)
    if await _saved_count(db, message_id) >= settings.remote_images.per_message_max:
        raise _too_many()
    # End the read transaction before the fetch: it can take seconds, and no
    # pooled connection should sit idle in a transaction meanwhile.
    await db.rollback()

    image = await get_remote_image(url)
    if image is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No image.")

    try:
        # Serialise saves on this answer (a no-op on SQLite): the cap and the
        # "already saved" check below then see every committed row.
        locked = await db.execute(
            select(MessageTable.id).where(MessageTable.id == message_id).with_for_update()
        )
        if locked.scalar_one_or_none() is None:  # the answer was deleted during the fetch
            raise _not_found()
        if await _saved_image(db, message_id, url) is None:
            if await _saved_count(db, message_id) >= settings.remote_images.per_message_max:
                raise _too_many()
            db.add(AttachmentTable(
                message_id=message_id,
                file_name=file_name_for(url, image.content_type),
                mime_type=image.content_type,
                size_bytes=len(image.data),
                origin=REMOTE_IMAGE_ORIGIN,
                source_url=url,
                # From the bytes actually stored, like every other attachment.
                content_sha256=hashlib.sha256(image.data).hexdigest(),
                presented=False,
                blob=BlobTable(data=image.data),
            ))
            await db.commit()
            logger.info(
                "remote_image_saved",
                "Saved an answer's remote image on the answer",
                content_type=image.content_type,
                size_bytes=len(image.data),
            )
    except IntegrityError:
        # Another tab saved the same image between our check and our insert.
        await db.rollback()
    saved = await _saved_image(db, message_id, url)
    if saved is None:
        raise _not_found()
    out = AttachmentOut.model_validate(saved)
    # End the read; it also releases the answer's row lock when this call found
    # the image already saved under it (nothing was committed then).
    await db.rollback()
    return out


__all__ = [
    "MAX_REDIRECTS",
    "MAX_URL_LENGTH",
    "REMOTE_IMAGE_ORIGIN",
    "RemoteImage",
    "file_name_for",
    "get_remote_image",
    "is_image",
    "normalise_url",
    "remote_image_cache",
    "save_remote_image",
]
