"""Images from other sites in the chat, fetched by the bridge through the egress proxy.

The URL is a model's choice, so the fetch is the SSRF-sensitive part. Pinned:

* only https on 443 with no credentials is ever requested, and only through the
  ``mcp_gateway`` client (the proxy refuses private destinations; no proxy, no
  fetch);
* redirects are followed by hand and each hop is checked the same way — one to
  a metadata address or another port stops the fetch;
* only a real PNG / JPEG / GIF / WebP passes (declared type AND bytes); SVG and
  HTML never do, and the body is cut off past the cap;
* images and misses are cached; the route serves them untrusted, to the signed-in
  owner only.
"""
from __future__ import annotations

import base64
import hashlib
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

import core.security.mcp_egress as mcp_egress
import engine.conversations.remote_images as remote_images
from core.auth.session import require_csrf_protection, require_current_user
from core.database import AttachmentTable, BlobTable, ConversationTable, MessageTable, UserTable
from core.settings import settings
from engine.conversations.conversations import _message_to_share_snapshot, clone_branch_to_conversation
from engine.conversations.remote_images import RemoteImage, file_name_for, get_remote_image, is_image, normalise_url
from engine.conversations.share_pdf.scope import conversation_turns
from engine.conversations.sharing import create_conversation_from_share_record
from engine.inference.history import serialise_message_with_images_for_agent
from schema import MessageIn, MessageOut
from utils.validators import validate_userId

PNG = b"\x89PNG\r\n\x1a\n" + b"rest-of-png"
URL = "https://www.docker.com/app/uploads/2025/07/MCP-Gateway-blog-Fig.png"


@pytest.mark.parametrize("raw", [
    "http://www.docker.com/a.png", "https://a.example:8443/x.png", "https://user:pw@a.example/x.png",
    "ftp://a.example/x.png", "javascript:alert(1)", "", "https://" + "a" * 2100 + ".com/x.png",
])
def test_only_https_443_without_credentials_is_accepted(raw):
    assert normalise_url(raw) is None
    assert normalise_url(URL) == URL


@pytest.mark.parametrize("content_type, data, ok", [
    ("image/png", PNG, True),
    ("image/jpeg", b"\xff\xd8\xff\xe0jpeg", True),
    ("image/gif", b"GIF89a....", True),
    ("image/webp", b"RIFF\x00\x00\x00\x00WEBPVP8 ", True),
    ("image/webp", b"RIFF\x00\x00\x00\x00WAVEfmt ", False),
    ("image/png", b"<svg onload=alert(1)>", False),
    ("image/svg+xml", b"<svg/>", False),
    ("text/html", b"<html>", False),
])
def test_only_a_real_raster_image_passes(content_type, data, ok):
    assert is_image(content_type, data) is ok


@pytest.fixture
def net(monkeypatch):
    """The egress proxy's far side, faked: ``routes`` answers by URL, ``calls`` records."""
    calls: list[str] = []
    routes: dict[str, httpx.Response] = {}

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return routes.get(str(request.url), httpx.Response(404))

    monkeypatch.setattr(settings.mcp, "gateway_url", "http://mcp_gateway:4750")
    mcp_egress.set_test_transport(httpx.MockTransport(handle))
    yield SimpleNamespace(calls=calls, routes=routes)
    mcp_egress.set_test_transport(None)


@pytest.fixture(autouse=True)
def no_cache(monkeypatch):
    store: dict[str, object] = {}

    async def get(url):
        return store.get(url)

    async def put(url, image):
        store[url] = image if image is not None else False

    monkeypatch.setattr(remote_images.remote_image_cache, "get", get)
    monkeypatch.setattr(remote_images.remote_image_cache, "put", put)
    return store


async def test_an_image_is_fetched_through_the_proxy_once_then_cached(net):
    net.routes[URL] = httpx.Response(200, headers={"content-type": "image/png"}, content=PNG)
    assert (await get_remote_image(URL)).data == PNG
    assert (await get_remote_image(URL)).content_type == "image/png"
    assert net.calls == [URL]


async def test_a_redirect_is_followed_only_where_the_rules_allow(net):
    net.routes[URL] = httpx.Response(302, headers={"location": "https://cdn.docker.com/fig.png"})
    net.routes["https://cdn.docker.com/fig.png"] = httpx.Response(200, headers={"content-type": "image/png"}, content=PNG)
    assert (await get_remote_image(URL)).data == PNG

    bad = "https://a.example/to-metadata.png"
    net.routes[bad] = httpx.Response(302, headers={"location": "http://169.254.169.254/latest/meta-data"})
    assert await get_remote_image(bad) is None
    assert "http://169.254.169.254/latest/meta-data" not in net.calls


async def test_a_fake_image_or_too_large_a_one_is_refused(net, monkeypatch):
    net.routes["https://a.example/x.png"] = httpx.Response(200, headers={"content-type": "image/png"}, content=b"<html>")
    assert await get_remote_image("https://a.example/x.png") is None
    monkeypatch.setattr(settings.remote_images, "max_bytes", 8)
    net.routes["https://a.example/big.png"] = httpx.Response(200, headers={"content-type": "image/png"}, content=PNG)
    assert await get_remote_image("https://a.example/big.png") is None


async def test_without_a_proxy_nothing_is_fetched(net, monkeypatch):
    monkeypatch.setattr(settings.mcp, "gateway_url", "")
    assert await get_remote_image(URL) is None
    assert net.calls == []


async def test_the_route_serves_the_image_untrusted(app, client, seeded_user, monkeypatch):
    async def fake(url):
        return RemoteImage("image/png", PNG) if url == URL else None

    monkeypatch.setattr("router.conversations.remote_images.get_remote_image", fake)
    resp = await client.get(f"/v1/remote-images/{seeded_user.id}", params={"url": URL})
    assert resp.status_code == 200 and resp.content == PNG
    assert resp.headers["content-type"] == "image/png"
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in resp.headers["content-security-policy"]
    missing = await client.get(f"/v1/remote-images/{seeded_user.id}", params={"url": "https://a.example/none.png"})
    assert missing.status_code == 404


async def test_signed_out_or_another_user_is_refused(app, client, seeded_user, net):
    app.dependency_overrides.pop(validate_userId)
    assert (await client.get(f"/v1/remote-images/{seeded_user.id}", params={"url": URL})).status_code == 401

    async def someone_else():
        return SimpleNamespace(id="someone-else")

    app.dependency_overrides[require_current_user] = someone_else
    assert (await client.get(f"/v1/remote-images/{seeded_user.id}", params={"url": URL})).status_code == 403
    assert net.calls == []


# ---------------------------------------------------------------------------
# Saving an answer's image on the answer (migration 0061)
# ---------------------------------------------------------------------------
# Pinned: the save is bounded to the caller's own assistant answer and to URLs
# its stored text shows; it fetches once and is idempotent; a failed fetch
# stores nothing; the saved row rides in MessageOut with its URL; and it never
# becomes an input of the agent, an upload, or a file of the user's.

ANSWER = f"Here is the diagram:\n\n![MCP gateway]({URL})\n"


async def _answer(session_factory, user, agent, *, content=ANSWER, sender="ai"):
    """A conversation of ``user``'s with a question and one message; returns (conversation id, message id)."""
    async with session_factory() as db:
        conversation = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name=agent.name,
                                         title="t", is_private=False)
        db.add(conversation)
        await db.flush()
        question = MessageTable(conversation_id=conversation.id, sender="user", content="Show me the gateway")
        db.add(question)
        await db.flush()
        message = MessageTable(conversation_id=conversation.id, sender=sender, content=content,
                               parent_message_id=question.id)
        db.add(message)
        await db.commit()
        return conversation.id, message.id


async def _remote_rows(session_factory, message_id):
    async with session_factory() as db:
        return (await db.execute(
            select(AttachmentTable).where(AttachmentTable.message_id == message_id)
        )).scalars().all()


@pytest.fixture
def fetches(monkeypatch):
    """Every fetch the save asks for, answered ``PNG`` for ``URL`` and nothing otherwise."""
    calls: list[str] = []

    async def fake(url):
        calls.append(url)
        return RemoteImage("image/png", PNG) if url in (URL, URL2) else None

    monkeypatch.setattr(remote_images, "get_remote_image", fake)
    return calls


URL2 = "https://www.docker.com/app/uploads/2025/07/second%20fig.webp?size=large"


def _save_path(user_id, conversation_id, message_id):
    return f"/v1/remote-images/{user_id}/messages/{conversation_id}/{message_id}"


async def test_an_answers_image_is_saved_once_and_returned_again(client, session_factory, seeded_user, seeded_agent, fetches):
    conversation_id, message_id = await _answer(session_factory, seeded_user, seeded_agent)
    first = await client.post(_save_path(seeded_user.id, conversation_id, message_id), json={"url": URL})
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["origin"] == "remote_image" and body["source_url"] == URL
    assert body["name"] == "MCP-Gateway-blog-Fig.png" and body["mime"] == "image/png" and body["size"] == len(PNG)
    assert base64.b64decode(body["data"]) == PNG and body["presented"] is False

    again = await client.post(_save_path(seeded_user.id, conversation_id, message_id), json={"url": URL})
    assert again.status_code == 200 and again.json()["id"] == body["id"]
    assert fetches == [URL]
    rows = await _remote_rows(session_factory, message_id)
    assert len(rows) == 1
    assert rows[0].content_sha256 == hashlib.sha256(PNG).hexdigest() and rows[0].workspace_name is None


async def test_a_url_the_answer_does_not_show_is_refused(client, session_factory, seeded_user, seeded_agent, fetches):
    conversation_id, message_id = await _answer(session_factory, seeded_user, seeded_agent)
    resp = await client.post(_save_path(seeded_user.id, conversation_id, message_id),
                             json={"url": "https://a.example/not-in-the-answer.png"})
    assert resp.status_code == 422
    assert fetches == [] and await _remote_rows(session_factory, message_id) == []


async def test_someone_elses_or_a_missing_message_is_not_found(client, session_factory, seeded_user, seeded_agent, fetches):
    async with session_factory() as db:
        other = UserTable(username="someone-else", oidc_subject="oid-someone-else", is_active=True)
        db.add(other)
        await db.commit()
    theirs = await _answer(session_factory, other, seeded_agent)
    mine = await _answer(session_factory, seeded_user, seeded_agent)
    for conversation_id, message_id in (theirs, (mine[0], "no-such-message"), (theirs[0], mine[1])):
        resp = await client.post(_save_path(seeded_user.id, conversation_id, message_id), json={"url": URL})
        assert resp.status_code == 404 and resp.json()["detail"] == "Message not found."
    assert fetches == []


async def test_a_user_message_is_not_an_answer(client, session_factory, seeded_user, seeded_agent, fetches):
    conversation_id, message_id = await _answer(session_factory, seeded_user, seeded_agent, sender="user")
    resp = await client.post(_save_path(seeded_user.id, conversation_id, message_id), json={"url": URL})
    assert resp.status_code == 404
    assert fetches == []


async def test_a_failed_fetch_saves_nothing(client, session_factory, seeded_user, seeded_agent, net):
    conversation_id, message_id = await _answer(session_factory, seeded_user, seeded_agent)
    net.routes[URL] = httpx.Response(200, headers={"content-type": "text/html"}, content=b"<html>")
    resp = await client.post(_save_path(seeded_user.id, conversation_id, message_id), json={"url": URL})
    assert resp.status_code == 404 and resp.json()["detail"] == "No image."
    assert net.calls == [URL]
    assert await _remote_rows(session_factory, message_id) == []


async def test_the_save_needs_csrf_and_a_bounded_url(app, client, session_factory, seeded_user, seeded_agent, fetches):
    conversation_id, message_id = await _answer(session_factory, seeded_user, seeded_agent)
    path = _save_path(seeded_user.id, conversation_id, message_id)
    assert (await client.post(path, json={"url": "https://" + "a" * 2050 + ".png"})).status_code == 422
    assert (await client.post(path, json={"url": URL, "extra": 1})).status_code == 422
    app.dependency_overrides.pop(require_csrf_protection)
    assert (await client.post(path, json={"url": URL})).status_code == 403
    assert fetches == []


async def test_an_answer_keeps_at_most_the_cap(client, session_factory, seeded_user, seeded_agent, fetches, monkeypatch):
    monkeypatch.setattr(settings.remote_images, "per_message_max", 1)
    conversation_id, message_id = await _answer(session_factory, seeded_user, seeded_agent,
                                                content=f"![a]({URL}) and ![b]({URL2})")
    path = _save_path(seeded_user.id, conversation_id, message_id)
    assert (await client.post(path, json={"url": URL})).status_code == 200
    resp = await client.post(path, json={"url": URL2})
    assert resp.status_code == 422 and "at most 1" in resp.json()["detail"]
    assert fetches == [URL]


async def test_a_concurrent_save_of_the_same_image_returns_the_first_row(client, session_factory, seeded_user, seeded_agent, monkeypatch):
    conversation_id, message_id = await _answer(session_factory, seeded_user, seeded_agent)
    first_id: list[str] = []

    async def other_tab_wins(url):
        # Another tab's save commits while this one is still fetching.
        async with session_factory() as db:
            row = AttachmentTable(message_id=message_id, file_name="x.png", mime_type="image/png",
                                  size_bytes=len(PNG), origin="remote_image", source_url=url,
                                  blob=BlobTable(data=PNG))
            db.add(row)
            await db.commit()
            first_id.append(row.id)
        return RemoteImage("image/png", PNG)

    monkeypatch.setattr(remote_images, "get_remote_image", other_tab_wins)
    resp = await client.post(_save_path(seeded_user.id, conversation_id, message_id), json={"url": URL})
    assert resp.status_code == 200 and resp.json()["id"] == first_id[0]
    assert len(await _remote_rows(session_factory, message_id)) == 1


async def test_one_saved_copy_per_answer_and_url_is_enforced_by_the_database(session_factory, seeded_user, seeded_agent):
    _, message_id = await _answer(session_factory, seeded_user, seeded_agent)

    def row(origin):
        return AttachmentTable(message_id=message_id, file_name="x.png", mime_type="image/png", origin=origin,
                               source_url=URL, blob=BlobTable(data=PNG))

    async with session_factory() as db:
        db.add_all([row("remote_image"), row("upload")])  # the index covers remote images only
        await db.commit()
    async with session_factory() as db:
        db.add(row("remote_image"))
        with pytest.raises(IntegrityError):
            await db.commit()


@pytest.mark.parametrize("url, mime, name", [
    (URL, "image/png", "MCP-Gateway-blog-Fig.png"),
    (URL2, "image/webp", "second_fig.webp"),
    ("https://a.example/photo.php?id=1", "image/jpeg", "photo.jpg"),
    ("https://a.example/", "image/gif", "image.gif"),
    ("https://a.example/%2E%2E%2F..%2Fetc%2Fpasswd", "image/png", "passwd.png"),
    ("https://a.example/a%5Cb%22%3Cx%3E.gif", "image/gif", "b_x.gif"),
])
def test_a_saved_image_gets_a_harmless_name_with_its_real_extension(url, mime, name):
    assert file_name_for(url, mime) == name


async def test_the_conversation_carries_the_saved_image_with_its_url(client, session_factory, seeded_user, seeded_agent, fetches):
    conversation_id, message_id = await _answer(session_factory, seeded_user, seeded_agent)
    assert (await client.post(_save_path(seeded_user.id, conversation_id, message_id), json={"url": URL})).status_code == 200
    detail = await client.get(f"/v1/conversations/{seeded_user.id}/{conversation_id}")
    assert detail.status_code == 200
    answer = next(m for m in detail.json()["messages"] if m["id"] == message_id)
    assert [(a["origin"], a["source_url"]) for a in answer["attachments"]] == [("remote_image", URL)]
    assert base64.b64decode(answer["attachments"][0]["data"]) == PNG


async def _answer_with_saved_image(session_factory, user, agent):
    """An answer keeping one saved remote image, next to an image the user uploaded on the question."""
    conversation_id, message_id = await _answer(session_factory, user, agent)
    async with session_factory() as db:
        question = (await db.execute(
            select(MessageTable).where(MessageTable.conversation_id == conversation_id, MessageTable.sender == "user")
        )).scalar_one()
        db.add_all([
            AttachmentTable(message_id=message_id, file_name="MCP-Gateway-blog-Fig.png", mime_type="image/png",
                            size_bytes=len(PNG), origin="remote_image", source_url=URL, blob=BlobTable(data=PNG)),
            AttachmentTable(message_id=question.id, file_name="mine.png", mime_type="image/png",
                            size_bytes=len(PNG), origin="upload", workspace_name="mine.png", blob=BlobTable(data=PNG)),
        ])
        await db.commit()
    async with session_factory() as db:
        messages = (await db.execute(
            select(MessageTable).where(MessageTable.conversation_id == conversation_id)
            .options(selectinload(MessageTable.attachments).selectinload(AttachmentTable.blob))
            .order_by(MessageTable.created_at)
        )).scalars().all()
        conversation = await db.get(ConversationTable, conversation_id)
    question, answer = sorted(messages, key=lambda m: m.sender != "user")
    return conversation, question, answer


async def test_the_agent_is_never_sent_a_saved_remote_image(session_factory, seeded_user, seeded_agent):
    _, question, answer = await _answer_with_saved_image(session_factory, seeded_user, seeded_agent)
    for include_input_paths in (False, True):
        sent_answer = serialise_message_with_images_for_agent(answer, include_input_paths=include_input_paths)
        assert sent_answer == {"role": "ai", "content": ANSWER.strip()}
        sent_question = serialise_message_with_images_for_agent(question, include_input_paths=include_input_paths)
        assert [part["type"] for part in sent_question["content"]] == ["text", "image_url"]  # the upload still goes


async def test_shares_forks_and_the_pdf_treat_it_as_the_answers_picture(session_factory, seeded_user, seeded_agent):
    conversation, question, answer = await _answer_with_saved_image(session_factory, seeded_user, seeded_agent)

    # The share snapshot carries it with its URL, and the public view's MessageOut reads it.
    snapshot = [_message_to_share_snapshot(m) for m in (question, answer)]
    shared = snapshot[1]["attachments"]
    assert [(a["origin"], a["source_url"]) for a in shared] == [("remote_image", URL)]
    assert MessageOut.model_validate(snapshot[1]).attachments[0].source_url == URL

    # Continuing the share keeps it a remote image: never an upload with an input name.
    snapshot[1]["parentMessageId"] = snapshot[0]["id"]
    snapshot.append({**snapshot[1], "id": "dup", "parentMessageId": snapshot[1]["id"],
                     "content": "no image here"})  # its copy does not show the URL: dropped
    share = SimpleNamespace(snapshot_json={"shareMode": "full", "title": "t", "agent": {"id": seeded_agent.id},
                                           "messages": snapshot}, title="t")
    async with session_factory() as db:
        imported, _ = await create_conversation_from_share_record(
            db=db, share=share, current_user=seeded_user,
            first_message=MessageIn(sender="user", type="text", content="go on"))
        await db.commit()
        imported_id = imported.id
    async with session_factory() as db:
        rows = (await db.execute(
            select(AttachmentTable).join(MessageTable).where(MessageTable.conversation_id == imported_id)
        )).scalars().all()
    by_origin = {r.origin: r for r in rows}
    assert sorted(r.origin for r in rows) == ["remote_image", "upload"]
    assert by_origin["remote_image"].source_url == URL and by_origin["remote_image"].workspace_name is None

    # A fork keeps the URL.
    async with session_factory() as db:
        source = await db.get(ConversationTable, conversation.id)
        branch = (await db.execute(
            select(MessageTable).where(MessageTable.id.in_([question.id, answer.id]))
            .options(selectinload(MessageTable.attachments).selectinload(AttachmentTable.blob))
        )).scalars().all()
        branch = sorted(branch, key=lambda m: m.sender != "user")
        forked = await clone_branch_to_conversation(db=db, source_conv=source, branch=branch,
                                                    forked_message_id=answer.id)
        await db.commit()
        forked_id = forked.id
    async with session_factory() as db:
        copied = (await db.execute(
            select(AttachmentTable).join(MessageTable)
            .where(MessageTable.conversation_id == forked_id, AttachmentTable.origin == "remote_image")
        )).scalar_one()
    assert copied.source_url == URL

    # The PDF lists the question's upload; the answer's picture is drawn where the text names it.
    turns = conversation_turns([question, answer])
    assert [a.file_name for a in turns[0].files] == ["mine.png"] and turns[1].files == []
    assert list(turns[1].remote_pictures) == [URL]


async def test_it_is_not_a_file_of_the_users(client, session_factory, seeded_user, seeded_agent):
    await _answer_with_saved_image(session_factory, seeded_user, seeded_agent)
    files = await client.get(f"/v1/attachments/files/{seeded_user.id}")
    assert files.status_code == 200
    assert [item["fileName"] for item in files.json()["items"]] == ["mine.png"]
    images = await client.get(f"/v1/attachments/images/{seeded_user.id}")
    assert images.status_code == 200
    assert [item["fileName"] for item in images.json()["items"]] == ["mine.png"]
