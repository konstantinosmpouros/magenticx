"""Plan 42: site icons for the source chips, fetched safely by the bridge."""
from __future__ import annotations

import asyncio
import io
import logging
import time
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image

import engine.conversations.favicons as favicons
from core.auth.session import require_current_user
from engine.conversations.favicons import (
    Favicon, FaviconMemoryCache, close_favicon_client, favicon_memory, get_favicon, normalise_host,
)
from utils.validators import validate_userId


@pytest.mark.parametrize("raw, host", [
    ("www.BankOfGreece.gr", "www.bankofgreece.gr"),
    ("en.wikipedia.org.", "en.wikipedia.org"),
    ("ελλάδα.gr", "xn--hxakic4aa.gr"),
])
def test_a_plain_public_hostname_is_kept(raw, host):
    assert normalise_host(raw) == host


@pytest.mark.parametrize("raw", [
    "127.0.0.1", "10.0.0.5", "localhost", "metadata", "[::1]", "a.example:8080", "user@a.example",
    "a.example/path", "evil.example?x=1", "", "a" * 300 + ".com",
])
def test_anything_else_is_refused(raw):
    assert normalise_host(raw) is None


@pytest.fixture(autouse=True)
async def fresh_process_state():
    """Each test starts with an empty in-process LRU and no shared client."""
    favicon_memory.clear()
    yield
    favicon_memory.clear()
    await close_favicon_client()


@pytest.fixture
def upstream(monkeypatch):
    """The icon service, faked: records each host asked for."""
    calls: list[str] = []
    answers: dict[str, Favicon | None] = {}

    async def fake_fetch(host: str):
        calls.append(host)
        return answers.get(host)

    monkeypatch.setattr(favicons, "_fetch", fake_fetch)
    return SimpleNamespace(calls=calls, answers=answers)


async def test_an_icon_is_fetched_once_then_served_from_the_cache(upstream):
    upstream.answers["imf.org"] = Favicon("image/png", b"\x89PNG")
    assert (await get_favicon("imf.org")).data == b"\x89PNG"
    assert (await get_favicon("IMF.org")).content_type == "image/png"
    assert upstream.calls == ["imf.org"]


async def test_the_www_twin_and_the_next_service_are_tried(monkeypatch):
    asked: list[str] = []

    async def one(url: str):
        asked.append(url)
        return Favicon("image/png", b"x") if url.startswith("https://second/www.") else None

    monkeypatch.setattr(favicons, "_fetch_one", one)
    monkeypatch.setattr(favicons.settings.favicons, "service_urls", "https://first/{host},https://second/{host}")
    assert (await get_favicon("twin.example")).data == b"x"
    assert asked == [
        "https://first/twin.example", "https://first/www.twin.example",
        "https://second/twin.example", "https://second/www.twin.example",
    ]


async def test_a_google_product_gets_its_own_icon_and_falls_back_to_the_site(monkeypatch):
    own = {url: Favicon("image/png", url.encode()) for url in favicons._PRODUCT_ICONS.values()}

    async def one(url: str):
        return own.get(url) or Favicon("image/x-icon", b"G")

    monkeypatch.setattr(favicons, "_fetch_one", one)
    icons = {host: (await get_favicon(host)).data for host in ("gmail.com", "drive.google.com", "calendar.google.com")}
    assert len(set(icons.values())) == 3 and b"G" not in icons.values()
    own.clear()
    assert (await get_favicon("mail.google.com")).data == b"G"


def _png(colour: tuple[int, int, int, int]) -> bytes:
    """A 16x16 PNG of one colour, with a transparent corner like a real icon."""
    image = Image.new("RGBA", (16, 16), colour)
    image.putpixel((0, 0), (0, 0, 0, 0))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


async def test_an_icon_blank_on_white_gives_way_to_the_next_service(monkeypatch):
    white, dark = _png((255, 255, 255, 255)), _png((20, 30, 200, 255))

    async def one(url: str):
        return Favicon("image/png", white if url.startswith("https://first/") else dark)

    monkeypatch.setattr(favicons, "_fetch_one", one)
    monkeypatch.setattr(favicons.settings.favicons, "service_urls", "https://first/{host},https://second/{host}")
    assert (await get_favicon("darkmode.example")).data == dark


async def test_a_blank_on_white_icon_is_kept_when_nothing_better_exists(monkeypatch):
    white = _png((255, 255, 255, 255))

    async def one(url: str):
        return Favicon("image/png", white) if url.startswith("https://first/") else None

    monkeypatch.setattr(favicons, "_fetch_one", one)
    monkeypatch.setattr(favicons.settings.favicons, "service_urls", "https://first/{host},https://second/{host}")
    assert (await get_favicon("onlywhite.example")).data == white


async def test_a_host_without_an_icon_is_remembered(upstream):
    assert await get_favicon("noicon.example") is None
    assert await get_favicon("noicon.example") is None
    assert upstream.calls == ["noicon.example"]


async def test_a_refused_host_never_reaches_the_service(upstream):
    assert await get_favicon("169.254.169.254") is None
    assert upstream.calls == []


async def test_the_route_serves_the_icon_untrusted(app, client, seeded_user, upstream):
    upstream.answers["ecb.europa.eu"] = Favicon("image/x-icon", b"ICO")
    resp = await client.get(f"/v1/favicons/{seeded_user.id}", params={"host": "ecb.europa.eu"})
    assert resp.status_code == 200 and resp.content == b"ICO"
    assert resp.headers["content-type"] == "image/x-icon"
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in resp.headers["content-security-policy"]


async def test_no_icon_is_a_404(app, client, seeded_user, upstream):
    resp = await client.get(f"/v1/favicons/{seeded_user.id}", params={"host": "none.example"})
    assert resp.status_code == 404


async def test_signed_out_or_another_user_is_refused(app, client, seeded_user, upstream):
    app.dependency_overrides.pop(validate_userId)
    assert (await client.get(f"/v1/favicons/{seeded_user.id}", params={"host": "a.example"})).status_code == 401

    async def someone_else():
        return SimpleNamespace(id="someone-else")

    app.dependency_overrides[require_current_user] = someone_else
    assert (await client.get(f"/v1/favicons/{seeded_user.id}", params={"host": "a.example"})).status_code == 403
    assert upstream.calls == []


# --- Concurrent fetch, in-process LRU, shared client, logging -------------------------------------

def _two_services(monkeypatch):
    monkeypatch.setattr(favicons.settings.favicons, "service_urls", "https://first/{host},https://second/{host}")


async def test_all_attempts_run_at_once_and_the_preferred_answer_wins(monkeypatch):
    """The first service's host answer wins even when it is the slowest; all four run together."""
    _two_services(monkeypatch)
    started: list[str] = []
    delays = {
        "https://first/pref.example": 0.2, "https://first/www.pref.example": 0.01,
        "https://second/pref.example": 0.01, "https://second/www.pref.example": 0.01,
    }

    async def one(url: str):
        started.append(url)
        await asyncio.sleep(delays[url])
        return Favicon("image/png", url.encode())

    monkeypatch.setattr(favicons, "_fetch_one", one)
    began = time.perf_counter()
    icon = await get_favicon("pref.example")
    assert icon.data == b"https://first/pref.example"
    assert sorted(started) == sorted(delays)
    assert time.perf_counter() - began < 0.35  # concurrent, not 0.23 s one after another and more


async def test_a_blank_answer_skips_its_own_twin_and_takes_the_next_service(monkeypatch):
    _two_services(monkeypatch)
    white, dark, other = _png((255, 255, 255, 255)), _png((20, 30, 200, 255)), _png((200, 20, 20, 255))
    answers = {
        "https://first/blank.example": white, "https://first/www.blank.example": other,
        "https://second/blank.example": None, "https://second/www.blank.example": dark,
    }

    async def one(url: str):
        data = answers[url]
        return Favicon("image/png", data) if data else None

    monkeypatch.setattr(favicons, "_fetch_one", one)
    assert (await get_favicon("blank.example")).data == dark


async def test_the_timeout_bounds_the_whole_lookup(monkeypatch):
    """A service still busy at the deadline counts as no icon; the next one's answer is used."""
    _two_services(monkeypatch)
    monkeypatch.setattr(favicons.settings.favicons, "timeout_seconds", 0.2)

    async def one(url: str):
        if url.startswith("https://first/"):
            await asyncio.sleep(5)
        return Favicon("image/png", b"second")

    monkeypatch.setattr(favicons, "_fetch_one", one)
    began = time.perf_counter()
    assert (await get_favicon("slow.example")).data == b"second"
    assert time.perf_counter() - began < 1


async def test_a_failing_attempt_is_no_icon(monkeypatch):
    _two_services(monkeypatch)

    async def one(url: str):
        if url.startswith("https://first/"):
            raise RuntimeError("boom")
        return Favicon("image/png", b"ok")

    monkeypatch.setattr(favicons, "_fetch_one", one)
    assert (await get_favicon("flaky.example")).data == b"ok"


async def test_a_memory_hit_never_reaches_redis(upstream, monkeypatch):
    upstream.answers["mem.example"] = Favicon("image/png", b"M")
    assert (await get_favicon("mem.example")).data == b"M"

    async def no_redis(host):
        raise AssertionError("Redis was asked")

    monkeypatch.setattr(favicons.favicon_cache, "get", no_redis)
    assert (await get_favicon("mem.example")).data == b"M"
    assert upstream.calls.count("mem.example") == 1


async def test_a_remembered_miss_is_served_from_memory(upstream, monkeypatch):
    assert await get_favicon("gone.example") is None

    async def no_redis(host):
        raise AssertionError("Redis was asked")

    monkeypatch.setattr(favicons.favicon_cache, "get", no_redis)
    assert await get_favicon("gone.example") is None
    assert upstream.calls == ["gone.example"]


async def test_a_redis_hit_warms_the_memory(upstream):
    icon = Favicon("image/png", b"R")
    await favicons.favicon_cache.put("warm.example", icon)
    assert (await get_favicon("warm.example")).data == b"R"
    assert favicon_memory.get("warm.example") == icon
    assert upstream.calls == []


def test_the_memory_evicts_the_least_recently_used_host(monkeypatch):
    monkeypatch.setattr(favicons.settings.favicons, "memory_max_hosts", 2)
    memory = FaviconMemoryCache()
    memory.put("a.example", Favicon("image/png", b"a"))
    memory.put("b.example", None)
    memory.get("a.example")  # a is now the most recently used
    memory.put("c.example", Favicon("image/png", b"c"))
    assert len(memory) == 2
    assert memory.get("b.example") is None
    assert memory.get("a.example").data == b"a" and memory.get("c.example").data == b"c"


def test_the_memory_is_bounded_by_total_bytes(monkeypatch):
    monkeypatch.setattr(favicons.settings.favicons, "memory_max_bytes", 10)
    memory = FaviconMemoryCache()
    memory.put("a.example", Favicon("image/png", b"123456"))
    memory.put("b.example", Favicon("image/png", b"abcdef"))
    assert memory.get("a.example") is None and memory.get("b.example").data == b"abcdef"
    memory.put("huge.example", Favicon("image/png", b"x" * 11))  # larger than the whole budget: not kept
    assert memory.get("huge.example") is None and memory.get("b.example") is not None


def test_a_memory_entry_expires_with_its_ttl(monkeypatch):
    monkeypatch.setattr(favicons.settings.favicons, "miss_ttl_seconds", 60)
    now = [1000.0]
    monkeypatch.setattr(favicons.time, "monotonic", lambda: now[0])
    memory = FaviconMemoryCache()
    memory.put("ttl.example", None)
    assert memory.get("ttl.example") is False
    now[0] += 61
    assert memory.get("ttl.example") is None and len(memory) == 0


async def test_the_shared_client_is_reused_and_closed():
    client = favicons._icon_client.get()
    assert favicons._icon_client.get() is client
    await close_favicon_client()
    assert client.is_closed
    assert favicons._icon_client.get() is not client
    await close_favicon_client()
    await close_favicon_client()  # closing twice is harmless


def test_the_shared_client_keeps_no_cookies():
    client = favicons._icon_client.get()
    response = httpx.Response(
        200, headers={"set-cookie": "NID=tracker; Domain=.google.com; Path=/"},
        request=httpx.Request("GET", "https://www.google.com/s2/favicons?domain=a.example"),
    )
    client.cookies.extract_cookies(response)
    assert len(client.cookies.jar) == 0


async def test_fetch_one_streams_through_the_shared_client(monkeypatch):
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if request.url.path.endswith("big.ico"):
            return httpx.Response(200, headers={"content-type": "image/png"}, content=b"x" * 64)
        if request.url.path.endswith("svg.ico"):
            return httpx.Response(200, headers={"content-type": "image/svg+xml"}, content=b"<svg/>")
        return httpx.Response(200, headers={"content-type": "image/png"}, content=b"PNG")

    monkeypatch.setattr(favicons.settings.favicons, "max_bytes", 32)
    favicons._icon_client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    assert (await favicons._fetch_one("https://icons.test/ok.ico")).data == b"PNG"
    assert await favicons._fetch_one("https://icons.test/big.ico") is None
    assert await favicons._fetch_one("https://icons.test/svg.ico") is None
    assert len(seen) == 3


async def test_each_lookup_logs_its_source_never_the_hostname(upstream, caplog):
    upstream.answers["secret-research.example"] = Favicon("image/png", b"S")
    with caplog.at_level(logging.INFO, logger=favicons.__name__):
        await get_favicon("secret-research.example")
        await get_favicon("secret-research.example")
        await get_favicon("nothing-here.example")
    lookups = [r for r in caplog.records if getattr(r, "event", None) == "favicon_lookup"]
    assert [(r.event_data["source"], r.event_data["found"]) for r in lookups] == [
        ("fetch", True), ("memory", True), ("miss", False),
    ]
    assert isinstance(lookups[0].event_data["fetch_ms"], int)
    assert "fetch_ms" not in lookups[1].event_data
    for record in caplog.records:
        text = f"{record.getMessage()} {getattr(record, 'event_data', '')}"
        assert "secret-research" not in text and "nothing-here" not in text
