"""Live pages, the bridge's half: the link, the public live route and the ZIP.

The database, the owner checks, Pillow and the ZIP are real; the agents service
is the fake one. Pinned:

* the live route opens with the token alone and only while it is good: a wrong,
  changed, expired or foreign one, a deleted conversation and a path that is
  not in the manifest are all the same 404;
* every status of the route carries the sandbox policy, and none sets a cookie;
* the token is in no log line;
* exact types, ``ETag`` and 304, ranges, large photos made smaller;
* an html file goes out with the page's script in front, and neither the ZIP
  nor the stored file has it;
* a forked conversation still finds the uploads of a page it took along;
* the ZIP is the same tree with the originals, and says what is missing.
"""
from __future__ import annotations

import hashlib
import io
import logging
import re
import time
import uuid
import zipfile

import httpx
import pytest
from PIL import Image

import core.security.live_pages as boundary
import core.security.rate_limit as rate_limit
from core.database import AttachmentTable, BlobTable, ConversationTable, MessageTable
from core.settings import settings
from engine.conversations.live_pages import manifest as manifests
from engine.conversations.live_pages import page_script

VERSION = str(uuid.UUID(int=7))
INDEX = b'<!doctype html><img src="../../input/%CE%A0%CE%B1%CF%81%201.jpg">'
STYLE = b"body{margin:0}"
SCRIPT = b"const a = 1;"


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _photo(size=(2400, 1200)) -> bytes:
    """A JPEG well over the size a photo goes out at unchanged: noise does not compress."""
    out = io.BytesIO()
    Image.effect_noise(size, 90).convert("RGB").save(out, format="JPEG", quality=92)
    return out.getvalue()


PHOTO = _photo()
CLIP = bytes(range(256)) * 8


class Page:
    """A conversation with uploads, and a version of a page that uses them."""

    def __init__(self, session_factory, agents_service):
        self.session_factory, self.agents = session_factory, agents_service
        self.files = {"output/naxos/index.html": INDEX, "output/naxos/site.css": STYLE,
                      "output/naxos/app.js": SCRIPT}
        self.uploads = {"Παρ 1.jpg": PHOTO, "clip.mp4": CLIP}

    async def create(self, user, agent):
        self.user_id = user.id
        self.conversation_id = await self.conversation(user.id, agent)
        self.attachments = {name: await self.upload(self.conversation_id, name, data)
                            for name, data in self.uploads.items()}
        self.register(self.conversation_id)
        return self

    async def conversation(self, user_id, agent) -> str:
        async with self.session_factory() as s:
            row = ConversationTable(user_id=user_id, agent_id=agent.id, agent_name=agent.name, title="t",
                                    is_private=False)
            s.add(row)
            await s.commit()
            return row.id

    async def upload(self, conversation_id, name, data) -> str:
        async with self.session_factory() as s:
            message = MessageTable(conversation_id=conversation_id, sender="user", content="x")
            s.add(message)
            await s.flush()
            row = AttachmentTable(message_id=message.id, file_name=name, mime_type="application/octet-stream",
                                  size_bytes=len(data), workspace_name=name, content_sha256=_sha(data),
                                  blob=BlobTable(data=data))
            s.add(row)
            await s.commit()
            return row.id

    def manifest(self) -> dict:
        return {
            "id": VERSION, "folder": "naxos", "version": 2, "title": "Νάξος <3", "created_at": "2026-12-31T10:00:00Z",
            "files": [{"path": path, "sha256": _sha(data), "size": len(data)} for path, data in self.files.items()],
            "inputs": [{"name": name, "attachment_id": self.attachments[name], "sha256": _sha(data),
                        "size": len(data)} for name, data in self.uploads.items()],
        }

    def register(self, conversation_id, *, without=()):
        """What the agents service answers for this version in that conversation."""
        base = f"/users/{self.user_id}/conversations/{conversation_id}/pages/{VERSION}"
        self.agents.on("GET", base, httpx.Response(200, json=self.manifest()))
        for path, data in self.files.items():
            def reply(request, data=data):
                start = int(request.url.params["offset"])
                length = int(request.url.params.get("length", len(data)))
                return httpx.Response(200, content=data[start:start + length])
            self.agents.on("GET", f"{base}/files/{_sha(data)}",
                           httpx.Response(404) if path in without else reply)

    def token(self, **changes) -> str:
        fields = {"user_id": self.user_id, "conversation_id": self.conversation_id, "version_id": VERSION,
                  "expires_at": int(time.time()) + 3600, **changes}
        return boundary.sign_page_token(boundary.PageGrant(**fields))

    def live(self, path="output/naxos/index.html", **changes) -> str:
        return f"/v1/pages/live/{self.token(**changes)}/{path}"


@pytest.fixture(autouse=True)
def forget_manifests():
    manifests._manifests.clear()
    yield
    manifests._manifests.clear()


@pytest.fixture
async def page(session_factory, agents_service, seeded_user, seeded_agent):
    return await Page(session_factory, agents_service).create(seeded_user, seeded_agent)


def _is_sandboxed(response) -> bool:
    return (response.headers.get_list("content-security-policy") == [boundary.CONTENT_SECURITY_POLICY]
            and response.headers["x-content-type-options"] == "nosniff"
            and response.headers["referrer-policy"] == "no-referrer"
            and "set-cookie" not in response.headers)


# ---------------------------------------------------------------------------
# The link
# ---------------------------------------------------------------------------
async def test_the_owner_gets_a_link_that_opens_the_page(client, page):
    opened = await client.post(f"/v1/pages/{page.user_id}/{page.conversation_id}/{VERSION}/open")
    body = opened.json()
    assert opened.status_code == 200 and set(body) == {"url", "expiresAt"} and body["expiresAt"].endswith("Z")
    assert body["url"].startswith("/api/v1/pages/live/") and body["url"].endswith("/output/naxos/index.html")

    response = await client.get(body["url"].removeprefix("/api"))
    assert response.status_code == 200 and response.content == page_script.with_page_script(INDEX)
    assert response.headers["content-type"] == "text/html; charset=utf-8"
    # The html carries our script, so it is asked for again each time; the page's own files are kept.
    assert response.headers["cache-control"] == "private, no-cache"
    css = await client.get(body["url"].removeprefix("/api").replace("index.html", "site.css"))
    assert css.headers["cache-control"].startswith("private, max-age=")
    assert _is_sandboxed(response)


async def test_a_link_opened_again_soon_is_the_same(monkeypatch):
    monkeypatch.setattr(boundary.time, "time", lambda: 1_800_000_000 + 60)
    first = boundary.page_grant("u", "c", "v")
    monkeypatch.setattr(boundary.time, "time", lambda: 1_800_000_000 + 600)
    assert boundary.page_grant("u", "c", "v") == first
    assert 7 * 3600 <= first.expires_at - 1_800_000_600 <= 8 * 3600


async def test_no_link_for_what_is_not_there(client, page, seeded_agent, agents_service):
    unknown = str(uuid.UUID(int=8))
    agents_service.on("GET", f"/users/{page.user_id}/conversations/{page.conversation_id}/pages/{unknown}",
                      httpx.Response(404))
    foreign = await page.conversation("someone-else", seeded_agent)
    for conversation_id, version_id in ((page.conversation_id, unknown), (foreign, VERSION)):
        base = f"/v1/pages/{page.user_id}/{conversation_id}/{version_id}"
        assert (await client.post(f"{base}/open")).status_code == 404
        assert (await client.get(f"{base}/zip")).status_code == 404


# ---------------------------------------------------------------------------
# The border of the live route
# ---------------------------------------------------------------------------
async def test_everything_the_token_does_not_open_is_the_same_404(client, page, seeded_agent):
    good = page.token()
    body, signature = good.split(".")
    foreign = await page.conversation("someone-else", seeded_agent)
    index = "output/naxos/index.html"
    refused = [
        page.live(expires_at=int(time.time()) - 1),
        page.live(user_id="someone-else"),                       # signed, but not that user's conversation
        page.live(conversation_id=foreign),
        f"/v1/pages/live/{body}.{signature[::-1]}/{index}",
        f"/v1/pages/live/{body[:-2]}AA.{signature}/{index}",
        f"/v1/pages/live/{body}/{index}",
        f"/v1/pages/live/nonsense/{index}",
        f"/v1/pages/live/%CE%A0.x/{index}",
        page.live("output/naxos/other.html"),
        page.live("output/naxos/"),
        page.live("output/naxos/%2e%2e/%2e%2e/input/secret.txt"),
        page.live("%2Fetc%2Fpasswd"),
        page.live("input/clip.MP4"),                             # capital and small letters count
        page.live(""),
    ]
    answers = [await client.get(url) for url in refused]
    assert {(r.status_code, r.text) for r in answers} == {(404, '{"detail":"Not Found"}')}
    assert all(_is_sandboxed(r) for r in answers)


async def test_a_deleted_conversation_closes_its_pages(client, page, session_factory):
    assert (await client.get(page.live())).status_code == 200    # and the manifest is now in memory
    async with session_factory() as s:
        await s.delete(await s.get(ConversationTable, page.conversation_id))
        await s.commit()
    assert (await client.get(page.live())).status_code == 404


async def test_every_status_of_the_route_is_sandboxed(client, page, monkeypatch):
    css = page.live("output/naxos/site.css")
    etag = (await client.get(css)).headers["etag"]
    answers = {
        200: await client.get(css),
        206: await client.get(css, headers={"Range": "bytes=0-3"}),
        304: await client.get(css, headers={"If-None-Match": etag}),
        404: await client.get(page.live("nope")),
        405: await client.post(css),
        416: await client.get(css, headers={"Range": "bytes=9999-"}),
    }
    assert {code: r.status_code for code, r in answers.items()} == {code: code for code in answers}
    assert all(_is_sandboxed(r) for r in answers.values())


async def _through_the_boundary(app, path="/v1/pages/live/t/x", headers=()):
    """What leaves the middleware when ``app`` is behind it, and what ``app`` was given."""
    sent, given = [], {}

    async def inner(scope, receive, send):
        given.update(scope)
        await app(scope, receive, send)

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "GET", "path": path, "headers": list(headers), "query_string": b""}
    error = None
    try:
        await boundary.LivePageBoundary(inner)(scope, None, send)
    except RuntimeError as exc:
        error = exc
    return sent[0], given, error


async def test_the_boundary_holds_whatever_answers_behind_it():
    async def limited(scope, receive, send):
        await send({"type": "http.response.start", "status": 429, "headers": [
            (b"set-cookie", b"a=1"), (b"content-security-policy", b"default-src *")]})

    async def broken(scope, receive, send):
        raise RuntimeError("boom")

    cookies = [(b"cookie", b"session=1"), (b"authorization", b"Bearer x"), (b"accept", b"*/*")]
    start, given, _ = await _through_the_boundary(limited, headers=cookies)
    headers = httpx.Headers(start["headers"])
    assert start["status"] == 429 and "set-cookie" not in headers
    assert headers.get_list("content-security-policy") == [boundary.CONTENT_SECURITY_POLICY]
    assert given["headers"] == [(b"accept", b"*/*")]

    start, _, error = await _through_the_boundary(broken)
    assert start["status"] == 500 and error is not None      # still reported
    assert httpx.Headers(start["headers"])["content-security-policy"] == boundary.CONTENT_SECURITY_POLICY

    start, given, _ = await _through_the_boundary(limited, path="/v1/pages/u/c/v/zip", headers=cookies)
    assert given["headers"] == cookies and (b"set-cookie", b"a=1") in start["headers"]


async def test_the_policy_gives_the_page_no_origin_and_no_network():
    policy = dict(part.strip().partition(" ")[::2] for part in boundary.CONTENT_SECURITY_POLICY.split(";"))
    assert policy["sandbox"] == "allow-scripts allow-forms"
    assert {name for name, value in policy.items() if value == "'none'"} == {
        "default-src", "connect-src", "form-action", "base-uri", "frame-src"}
    assert "http" not in boundary.CONTENT_SECURITY_POLICY and "*" not in boundary.CONTENT_SECURITY_POLICY


async def test_the_token_is_in_no_log_line(client, page, caplog):
    token = page.token()
    with caplog.at_level(logging.DEBUG):
        await client.get(f"/v1/pages/live/{token}/output/naxos/index.html")
        await client.get(f"/v1/pages/live/{token}/output/naxos/private-name.html")
    ours = [record for record in caplog.records if record.name != "httpx"]  # the test's own client
    written = "\n".join(f"{record.getMessage()} {record.__dict__}" for record in ours)
    assert ours and token not in written and "private-name" not in written
    assert boundary.loggable_path(f"/v1/pages/live/{token}/a.css") == "/v1/pages/live/[REDACTED]"
    assert boundary.loggable_path("/v1/pages/u/c/v/open") == "/v1/pages/u/c/v/open"


def test_the_live_route_has_a_limit_of_its_own(page_request):
    assert rate_limit.exempt_from_budget(page_request("/v1/pages/live/t/x"))
    assert not rate_limit.exempt_from_budget(page_request("/v1/pages/u/c/v/open"))
    token = boundary.sign_page_token(boundary.page_grant("u1", "c", "v"))
    assert rate_limit.live_page_identity(page_request("/", token=token)) == "user:u1"
    assert rate_limit.live_page_identity(page_request("/", token="forged.x")).startswith("ip:")


@pytest.fixture
def page_request():
    from_client = {"type": "http", "method": "GET", "headers": [], "query_string": b"", "client": ("203.0.113.9", 1)}

    def make(path, **params):
        return rate_limit.Request({**from_client, "path": path, "path_params": params})

    return make


# ---------------------------------------------------------------------------
# What it serves
# ---------------------------------------------------------------------------
async def test_a_large_photo_goes_out_smaller(client, page):
    url = page.live("input/%CE%A0%CE%B1%CF%81%201.jpg")
    response = await client.get(url)
    assert response.status_code == 200 and response.headers["content-type"] == "image/webp"
    assert len(response.content) < len(PHOTO)
    assert Image.open(io.BytesIO(response.content)).size == (1600, 800)
    again = await client.get(url, headers={"If-None-Match": response.headers["etag"]})
    assert again.status_code == 304 and again.content == b""


async def test_a_photo_that_cannot_be_drawn_goes_out_as_it_is(client, session_factory, agents_service, seeded_user,
                                                              seeded_agent):
    page = Page(session_factory, agents_service)
    page.uploads = {"broken.jpg": b"not a photo" * 50_000}
    await page.create(seeded_user, seeded_agent)
    response = await client.get(page.live("input/broken.jpg"))
    assert response.content == page.uploads["broken.jpg"] and response.headers["content-type"] == "image/jpeg"


@pytest.mark.parametrize(("asked", "code", "start", "end"), [
    ("bytes=0-9", 206, 0, 9),
    ("bytes=2000-", 206, 2000, 2047),
    ("bytes=-48", 206, 2000, 2047),
    ("bytes=2000-99999", 206, 2000, 2047),
    ("bytes=0-1,5-6", 200, 0, 2047),
    ("lines=1-2", 200, 0, 2047),
])
async def test_a_player_can_ask_for_a_part(client, page, asked, code, start, end):
    response = await client.get(page.live("input/clip.mp4"), headers={"Range": asked})
    assert response.status_code == code and response.content == CLIP[start:end + 1]
    assert response.headers["content-length"] == str(end - start + 1)
    assert response.headers.get("content-range") == (f"bytes {start}-{end}/2048" if code == 206 else None)
    assert response.headers["content-type"] == "video/mp4" and response.headers["accept-ranges"] == "bytes"


async def test_a_part_of_the_agents_own_file_and_a_head(client, page):
    url = page.live("output/naxos/site.css")
    assert (await client.get(url, headers={"Range": "bytes=5-10"})).content == STYLE[5:11]
    stale = await client.get(url, headers={"Range": "bytes=5-10", "If-Range": '"old"'})
    assert stale.status_code == 200 and stale.content == STYLE
    head = await client.head(url)
    assert head.status_code == 200 and head.headers["content-length"] == str(len(STYLE)) and head.content == b""


# ---------------------------------------------------------------------------
# A page tells the app when its code breaks
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(("written", "sent"), [
    (b"", b"[T]"),
    (b"<p>x", b"[T]<p>x"),
    (b"<!doctype html><p>x", b"<!doctype html>[T]<p>x"),
    (b"\xef\xbb\xbf<!DOCTYPE html>\n<!-- <head> -->\n<html data-a='>'>\n<HEAD x>\n<title>",
     b"\xef\xbb\xbf<!DOCTYPE html>\n<!-- <head> -->\n<html data-a='>'>\n<HEAD x>[T]\n<title>"),
    (b"<header>x", b"[T]<header>x"),
    (b"<script defer src='a.js'></script><SCRIPT SRC=b.js></SCRIPT>",
     b"[T]<script crossorigin=anonymous defer src='a.js'></script><SCRIPT crossorigin=anonymous SRC=b.js></SCRIPT>"),
    # Left alone: one that says it itself, one with no file, and what only looks like a tag.
    (b"<script src=a.js crossorigin></script><script data-src=a>'<script src=b>'</script>",
     b"[T]<script src=a.js crossorigin></script><script data-src=a>'<script src=b>'</script>"),
    (b"<!-- <script src=a> --><title><script src=a></title><p title='<script src=a>'>",
     b"<!-- <script src=a> -->[T]<title><script src=a></title><p title='<script src=a>'>"),
    (b"<!doctype <script src=a.js></script>", b"<!doctype <script src=a.js>[T]</script>"),
])
def test_the_report_goes_first_and_nothing_else_moves(written, sent):
    out = page_script.with_page_script(written)
    assert out.replace(page_script._TAG, b"[T]") == sent
    assert out.count(b"\n") == written.count(b"\n")     # a line in the browser is the line in the file


def test_hostile_html_is_read_in_a_moment():
    started = time.monotonic()
    for text in (b"<!--" * 500_000, b"<a b='" * 300_001, b"<script src=a>" * 100_000, b"<a " * 500_000):
        assert page_script._TAG in page_script.with_page_script(text)
    assert time.monotonic() - started < 5


async def test_an_html_file_is_sent_whole_with_the_headers_of_what_is_sent(client, page):
    page.files["output/naxos/index.html"] = b'<!doctype html><script src="app.js"></script>'
    page.register(page.conversation_id)
    url = page.live()
    response = await client.get(url, headers={"Range": "bytes=0-9"})
    assert response.status_code == 200 and "accept-ranges" not in response.headers
    assert response.content == page_script.with_page_script(page.files["output/naxos/index.html"])
    assert b'<script crossorigin=anonymous src="app.js">' in response.content
    assert response.headers["content-length"] == str(len(response.content)) and _is_sandboxed(response)
    # Another script of ours is another answer for the same stored file.
    assert page_script.PAGE_SCRIPT_ID in response.headers["etag"]
    assert (await client.get(url, headers={"If-None-Match": response.headers["etag"]})).status_code == 304
    head = await client.head(url)
    assert head.content == b"" and head.headers["content-length"] == response.headers["content-length"]


async def test_the_pages_scripts_may_be_asked_for_openly_and_nothing_else_is_new(client, page):
    script = await client.get(page.live("output/naxos/app.js"))
    assert script.content == SCRIPT and script.headers["access-control-allow-origin"] == "*"
    for path in ("output/naxos/index.html", "output/naxos/site.css", "input/clip.mp4"):
        assert "access-control-allow-origin" not in (await client.get(page.live(path))).headers


async def test_an_html_file_the_user_uploaded_goes_out_as_it_is(client, session_factory, agents_service, seeded_user,
                                                                seeded_agent):
    page = Page(session_factory, agents_service)
    page.uploads = {"old.html": b"<p>theirs"}
    await page.create(seeded_user, seeded_agent)
    assert (await client.get(page.live("input/old.html"))).content == b"<p>theirs"


def test_the_script_is_fixed_text_that_ends_where_its_tag_does():
    text = page_script._TAG.decode()
    assert "\n" not in text and text.isascii() and len(re.findall(r"</?script", text)) == 2
    assert "magenticx:page-error" in text and "magenticx:page-picked" in text
    assert "//" not in re.sub(r"\\/\\/", "", text)  # a comment would swallow the rest of the one line


async def test_a_fork_finds_the_uploads_under_their_new_ids(client, page, seeded_agent, session_factory):
    fork = await page.conversation(page.user_id, seeded_agent)
    for name, data in page.uploads.items():
        await page.upload(fork, name, data)
    page.register(fork)
    async with session_factory() as s:       # the conversation it was forked from goes away
        await s.delete(await s.get(ConversationTable, page.conversation_id))
        await s.commit()
    assert (await client.get(page.live("input/clip.mp4", conversation_id=fork))).content == CLIP


async def test_an_upload_of_someone_else_is_never_served(client, page, seeded_agent):
    foreign = await page.conversation("someone-else", seeded_agent)
    page.uploads["theirs.mp4"] = b"private"
    page.attachments["theirs.mp4"] = await page.upload(foreign, "theirs.mp4", b"private")
    page.register(page.conversation_id)
    assert (await client.get(page.live("input/theirs.mp4"))).status_code == 404


async def test_an_agents_service_that_is_away_is_a_503(client, page, agents_service):
    def down(request):
        raise httpx.ConnectError("down", request=request)

    agents_service.on("GET", f"/users/{page.user_id}/conversations/{page.conversation_id}/pages/{VERSION}", down)
    response = await client.get(page.live())
    assert response.status_code == 503 and _is_sandboxed(response)


# ---------------------------------------------------------------------------
# The ZIP
# ---------------------------------------------------------------------------
async def test_the_zip_is_the_same_tree_with_the_originals(client, page):
    response = await client.get(f"/v1/pages/{page.user_id}/{page.conversation_id}/{VERSION}/zip")
    assert response.status_code == 200 and response.headers["content-type"] == "application/zip"
    assert 'filename="naxos.zip"' in response.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert archive.testzip() is None
        assert archive.namelist() == ["Open page.html", "output/naxos/index.html", "output/naxos/site.css",
                                      "output/naxos/app.js", "input/Παρ 1.jpg", "input/clip.mp4"]
        assert archive.read("input/Παρ 1.jpg") == PHOTO
        assert archive.read("output/naxos/index.html") == INDEX
        first = archive.read("Open page.html").decode()
    assert 'url=output/naxos/index.html"' in first and "Νάξος &lt;3" in first


async def test_the_zip_says_what_is_missing(client, page, session_factory):
    page.register(page.conversation_id, without=["output/naxos/site.css"])
    async with session_factory() as s:
        await s.delete(await s.get(AttachmentTable, page.attachments["clip.mp4"]))
        await s.commit()
    response = await client.get(f"/v1/pages/{page.user_id}/{page.conversation_id}/{VERSION}/zip")
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert archive.namelist() == ["Open page.html", "output/naxos/index.html", "output/naxos/app.js",
                                      "input/Παρ 1.jpg", "Missing files.txt"]
        note = archive.read("Missing files.txt").decode()
    assert "output/naxos/site.css" in note and "input/clip.mp4" in note


async def test_a_manifest_that_leaves_the_tree_is_refused(client, page, agents_service):
    for path in ("output/../../etc/passwd", "/output/x", "input/a.jpg"):
        manifests._manifests.clear()
        bad = page.manifest()
        bad["files"][0]["path"] = path
        agents_service.on("GET", f"/users/{page.user_id}/conversations/{page.conversation_id}/pages/{VERSION}",
                          httpx.Response(200, json=bad))
        assert (await client.get(page.live())).status_code == 502


def test_the_limits_are_settings():
    limits = settings.rate_limit
    assert (limits.page_open_max_attempts, limits.page_live_max_attempts, limits.page_zip_max_attempts) == (120, 1200, 10)
