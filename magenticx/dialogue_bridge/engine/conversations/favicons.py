"""Site icons for the source chips (plan 42).

A search step's sources are shown as small chips with the site's icon — the
icon of the page's browser tab. The icons are fetched here, not in the browser:

* **No SSRF surface.** The bridge never connects to an address taken from a
  search result. It asks fixed https icon services (``FAVICON_SERVICE_URLS``,
  DuckDuckGo then Google) for the hostname's icon; the hostname is validated
  first and never contains an IP literal, a port, credentials or a path. Only
  the hostname reaches them — never the page, the user or the conversation.
* **No tracking.** The browser loads the icon from our own origin, so no third
  party (and no site) learns which pages the user's agent read.
* **Untrusted bytes.** Only small raster images are passed on (no SVG, which
  could carry script), with ``nosniff`` and a sandboxing CSP on the response.

Icons are cached in Redis per hostname (``favicon:v2:{host}``), and a host with
no icon is remembered for a day, so a chip costs at most one upstream call a week.
A small in-process LRU sits in front of Redis (bounded by host count and total
bytes, same TTLs), so the chips of a source list repeated on screen never leave
the process.

A miss asks every (service, host / ``www.`` twin) pair at once on one shared
keep-alive client (``close_favicon_client`` closes it with the app), within the
configured timeout overall, and picks the answer with the same preference as a
one-by-one walk would. The shared client keeps no cookies, so the services
cannot link one lookup to the next. Each served lookup logs ``favicon_lookup``
with where the answer came from — never the hostname, which would tell what
the user's agent read.

Icons are shown on a white logo plate, so an icon that is blank on white (a
site's dark-mode icon: a white mark on a transparent ground, which is what one
service hands out for some sites) is passed over for the next service's; it is
kept only when no service has anything better.
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import re
import time
from collections import OrderedDict
from dataclasses import dataclass
from http.cookiejar import CookieJar, DefaultCookiePolicy

import httpx
import redis.asyncio as aioredis
from PIL import Image, UnidentifiedImageError
from redis.exceptions import RedisError

from core.cache.client import create_redis_client
from core.logging import get_logger
from core.settings import settings

logger = get_logger(__name__)

#: A hostname: dot-separated labels and an alphabetic TLD — so never an IP
#: literal, ``localhost``, a port, credentials or a path.
_HOSTNAME = re.compile(r"^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")

#: The image types passed on. SVG is left out on purpose: it can carry script.
ALLOWED_TYPES = frozenset({
    "image/x-icon", "image/vnd.microsoft.icon", "image/png", "image/jpeg", "image/gif", "image/webp",
})

#: Cached value for a host that has no icon.
_MISS = "-"

#: An icon pixel counts as ink when it is this opaque (0-255) ...
_INK_ALPHA = 64
#: ... and darker than this on every channel, i.e. visible on a white plate.
_INK_MAX_CHANNEL = 235
#: Larger images are not inspected (icons are 16-64 px; bounds the decode work).
_MAX_INSPECT_SIDE = 256


@dataclass(frozen=True)
class Favicon:
    """One site icon, ready to serve."""

    content_type: str
    data: bytes


def normalise_host(raw: str) -> str | None:
    """The hostname to look up, or ``None`` when ``raw`` is not a plain public one.

    Lowercased, and an internationalised name turned into its ASCII form
    before validation.
    """
    host = (raw or "").strip().lower().rstrip(".")
    try:
        host = host.encode("idna").decode("ascii")
    except UnicodeError:
        return None
    return host if _HOSTNAME.match(host) else None


def _key(host: str) -> str:
    # v2: entries cached before blank-on-white icons were skipped are ignored.
    return f"favicon:v2:{host}"


class FaviconCache:
    """``favicon:{host}`` on one lazily created client."""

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

    async def get(self, host: str) -> Favicon | None | bool:
        """The cached icon, ``False`` for a remembered miss, ``None`` when unknown."""
        raw = await (await self._get_client()).get(_key(host))
        if raw is None:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8")
        if raw == _MISS:
            return False
        try:
            entry = json.loads(raw)
            return Favicon(content_type=entry["t"], data=base64.b64decode(entry["b"], validate=True))
        except (ValueError, KeyError, TypeError):
            return None

    async def put(self, host: str, icon: Favicon | None) -> None:
        """Remember the icon (a week) or that there is none (a day)."""
        client = await self._get_client()
        if icon is None:
            await client.set(_key(host), _MISS, ex=settings.favicons.miss_ttl_seconds)
            return
        value = json.dumps({"t": icon.content_type, "b": base64.b64encode(icon.data).decode("ascii")})
        await client.set(_key(host), value, ex=settings.favicons.cache_ttl_seconds)


favicon_cache = FaviconCache()


@dataclass(frozen=True)
class _MemoryEntry:
    value: Favicon | bool  # the icon, or False for a remembered miss
    expires_at: float  # time.monotonic()
    size: int


class FaviconMemoryCache:
    """The in-process LRU in front of Redis: hits and misses, with their TTLs.

    Bounded by host count (``memory_max_hosts``) and by the icons' total bytes
    (``memory_max_bytes``); the least recently used hosts go first. Per process,
    so each bridge replica warms its own — Redis stays the shared cache.
    """

    def __init__(self) -> None:
        self._entries: OrderedDict[str, _MemoryEntry] = OrderedDict()
        self._bytes = 0

    def __len__(self) -> int:
        return len(self._entries)

    def get(self, host: str) -> Favicon | None | bool:
        """The remembered icon, ``False`` for a remembered miss, ``None`` when unknown or expired."""
        entry = self._entries.get(host)
        if entry is None:
            return None
        if entry.expires_at <= time.monotonic():
            self._drop(host)
            return None
        self._entries.move_to_end(host)
        return entry.value

    def put(self, host: str, icon: Favicon | None) -> None:
        """Remember ``icon`` (or that there is none), evicting the oldest past either bound."""
        config = settings.favicons
        self._drop(host)
        size = len(icon.data) if icon is not None else 0
        if config.memory_max_hosts <= 0 or size > config.memory_max_bytes:
            return
        ttl = config.cache_ttl_seconds if icon is not None else config.miss_ttl_seconds
        self._entries[host] = _MemoryEntry(icon if icon is not None else False, time.monotonic() + ttl, size)
        self._bytes += size
        while len(self._entries) > config.memory_max_hosts or self._bytes > config.memory_max_bytes:
            _, evicted = self._entries.popitem(last=False)
            self._bytes -= evicted.size

    def clear(self) -> None:
        """Forget everything (tests, and a settings change)."""
        self._entries.clear()
        self._bytes = 0

    def _drop(self, host: str) -> None:
        entry = self._entries.pop(host, None)
        if entry is not None:
            self._bytes -= entry.size


favicon_memory = FaviconMemoryCache()


class _IconClient:
    """One lazily created ``httpx.AsyncClient`` for the icon services.

    Shared so a lookup reuses warm TLS connections instead of a handshake per
    attempt. It keeps no cookies (a jar whose policy refuses every domain): a
    per-attempt client never carried any, and a shared one must not let a
    service tie one user's lookups to another's.
    """

    def __init__(self) -> None:
        self._client: httpx.AsyncClient | None = None

    def get(self) -> httpx.AsyncClient:
        """The open client, created on first use (or again after a close)."""
        if self._client is None or self._client.is_closed:
            config = settings.favicons
            self._client = httpx.AsyncClient(
                timeout=config.timeout_seconds,
                follow_redirects=True,
                max_redirects=3,
                limits=httpx.Limits(
                    max_connections=config.max_connections,
                    max_keepalive_connections=config.max_connections,
                    keepalive_expiry=60.0,
                ),
                cookies=CookieJar(policy=DefaultCookiePolicy(allowed_domains=[])),
            )
        return self._client

    async def aclose(self) -> None:
        """Close the client's connections; the next lookup opens a new one."""
        client, self._client = self._client, None
        if client is not None:
            await client.aclose()


_icon_client = _IconClient()


async def close_favicon_client() -> None:
    """Close the shared icon-service client — call from the app's lifespan shutdown."""
    await _icon_client.aclose()


_GOOGLE_ICONS = "https://ssl.gstatic.com/images/branding/product/2x"
#: Google's products, whose sites all answer with the same "G": each one's own icon, from Google.
_PRODUCT_ICONS: dict[str, str] = {
    "gmail.com": f"{_GOOGLE_ICONS}/gmail_2020q4_48dp.png",
    "mail.google.com": f"{_GOOGLE_ICONS}/gmail_2020q4_48dp.png",
    "drive.google.com": f"{_GOOGLE_ICONS}/drive_2020q4_48dp.png",
    "calendar.google.com": f"{_GOOGLE_ICONS}/calendar_2020q4_48dp.png",
}


def _candidates(host: str) -> list[str]:
    """The hosts to ask about: as given, then its ``www.`` twin (icon services
    often know only one of the two)."""
    twin = host[4:] if host.startswith("www.") else f"www.{host}"
    return [host, twin] if _HOSTNAME.match(twin) else [host]


def _blank_on_white(data: bytes) -> bool:
    """Whether an icon would show nothing on the white logo plate.

    True when no pixel is both fairly opaque and darker than near-white (a
    white-on-transparent dark-mode icon). An image that cannot be decoded or is
    unusually large is not judged blank: it is served as before.
    """
    try:
        with Image.open(io.BytesIO(data)) as image:
            if max(image.size) > _MAX_INSPECT_SIDE:
                return False
            pixels = image.convert("RGBA").get_flattened_data()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return False
    return not any(
        alpha >= _INK_ALPHA and min(red, green, blue) <= _INK_MAX_CHANNEL
        for red, green, blue, alpha in pixels
    )


async def _fetch(host: str) -> Favicon | None:
    """The first icon any service has for ``host`` or its ``www.`` twin that is
    visible on white; a blank-on-white one only when nothing better exists.

    Every (service, candidate) pair is asked at once — at most services × 2
    requests, and the shared pool caps all lookups together — and the answers
    are read in preference order (service order, host before twin), so the
    choice is the one-by-one walk's. A preferred answer returns as soon as it
    and those before it are in; the rest are cancelled. The configured timeout
    bounds the whole lookup (a product with an icon of its own asks for that first): an attempt not back by then counts as no icon.
    """
    services = [url.strip() for url in settings.favicons.service_urls.split(",") if url.strip()]
    attempts = [
        [asyncio.create_task(_fetch_one(service.format(host=candidate))) for candidate in _candidates(host)]
        for service in services
    ]
    if host in _PRODUCT_ICONS:
        attempts.insert(0, [asyncio.create_task(_fetch_one(_PRODUCT_ICONS[host]))])
    loop = asyncio.get_running_loop()
    deadline = loop.time() + settings.favicons.timeout_seconds
    fallback: Favicon | None = None
    try:
        for service_attempts in attempts:
            for attempt in service_attempts:
                icon = await _settle(attempt, deadline - loop.time())
                if icon is None:
                    continue
                if not _blank_on_white(icon.data):
                    return icon
                fallback = fallback or icon
                break  # this service's answer is blank; its www. twin gets the same icon
        return fallback
    finally:
        pending = [attempt for row in attempts for attempt in row if not attempt.done()]
        for attempt in pending:
            attempt.cancel()
        await asyncio.gather(*pending, return_exceptions=True)


async def _settle(attempt: asyncio.Task, remaining: float) -> Favicon | None:
    """``attempt``'s icon once it is in, or ``None`` if it is not by the deadline or failed."""
    if not attempt.done():
        if remaining <= 0:
            return None
        done, _ = await asyncio.wait({attempt}, timeout=remaining)
        if not done:
            return None
    if attempt.cancelled():
        return None
    exc = attempt.exception()
    if exc is not None:
        logger.info("favicon_fetch_failed", "Could not fetch a site icon", error_type=type(exc).__name__)
        return None
    return attempt.result()


async def _fetch_one(url: str) -> Favicon | None:
    """One icon service's answer for one host; ``None`` when it has none usable.

    Redirects are followed (a service may hand off to its own CDN): the URL is
    one of ours, never a search result's.
    """
    limit = settings.favicons.max_bytes
    try:
        async with _icon_client.get().stream("GET", url, headers={"Accept": "image/*"}) as response:
            if response.status_code != 200:
                return None
            content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
            if content_type not in ALLOWED_TYPES:
                return None
            data = bytearray()
            async for chunk in response.aiter_bytes():
                data.extend(chunk)
                if len(data) > limit:
                    return None
    except httpx.HTTPError as exc:
        logger.info("favicon_fetch_failed", "Could not fetch a site icon", error_type=type(exc).__name__)
        return None
    return Favicon(content_type=content_type, data=bytes(data)) if data else None


async def get_favicon(raw_host: str) -> Favicon | None:
    """The icon for ``raw_host``, from the cache or the icon service; ``None`` for none.

    Fail-open: Redis being down only means the icon is fetched again; the icon
    service being down means the chip shows its fallback initial.
    """
    host = normalise_host(raw_host)
    if host is None or not settings.favicons.enabled:
        return None
    remembered = favicon_memory.get(host)
    if remembered is not None:
        _log_lookup("memory", remembered)
        return remembered or None
    try:
        cached = await favicon_cache.get(host)
    except RedisError:
        cached = None
    if cached is not None:
        favicon_memory.put(host, cached or None)
        _log_lookup("redis", cached)
        return cached or None
    started = time.perf_counter()
    icon = await _fetch(host)
    fetch_ms = int((time.perf_counter() - started) * 1000)
    favicon_memory.put(host, icon)
    try:
        await favicon_cache.put(host, icon)
    except RedisError:
        logger.info("favicon_cache_failed", "Could not cache a site icon")
    _log_lookup("fetch" if icon is not None else "miss", icon, fetch_ms=fetch_ms)
    return icon


def _log_lookup(source: str, answer: Favicon | None | bool, *, fetch_ms: int | None = None) -> None:
    """One ``favicon_lookup`` event per served lookup — never the hostname.

    ``source`` is ``memory`` / ``redis`` (a cached icon or remembered miss),
    ``fetch`` (fetched, found) or ``miss`` (fetched, none); ``found`` tells a
    cached miss from a cached icon.
    """
    logger.info(
        "favicon_lookup", "Site icon lookup served",
        source=source, found=isinstance(answer, Favicon), fetch_ms=fetch_ms,
    )


__all__ = [
    "ALLOWED_TYPES", "Favicon", "FaviconCache", "FaviconMemoryCache", "close_favicon_client", "favicon_cache",
    "favicon_memory", "get_favicon", "normalise_host",
]
