"""Export my data (plan 27) — the bridge side, end to end over a real archive.

Every test that streams an export collects the bytes the client would receive,
opens them with the standard library's ``zipfile``, and asserts on what is (and
is not) inside. The agents service is played by an ``httpx.MockTransport`` that
speaks the framed protocol, so no network is involved.

What these pin is the contract the user relies on:

* the archive holds their data and only their data — no tokens, no share-link
  secrets, no raw event logs, nothing from another user;
* a text-only export carries no attachment bytes;
* each conversation's citation sources are in it, revalidated, and an agents
  service that cannot give them leaves them out without failing the export;
* a download cut short is not a valid zip, and gives the cooldown back;
* the cooldown, the token and the concurrency limit cannot be walked around.
"""
from __future__ import annotations

import asyncio
import io
import json
import zipfile
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import select

from engine.account.data_export import archive as export_archive
from engine.account.data_export import limits as export_limits
from engine.account.data_export import queries as export_queries
from engine.account.data_export import stream as export_stream
from engine.account.data_export import tokens as export_tokens
from engine.account.data_export import upstream as export_upstream
from engine.conversations.attachments import generate_docx_preview_token
from core.database import (
    AttachmentTable,
    BlobTable,
    ConversationGroupTable,
    ConversationGroupWorkflowTable,
    ConversationShareTable,
    MessageTable,
    ProblemReportTable,
    ScheduledTaskRunTable,
    ScheduledTaskTable,
    UserMcpServerTable,
    UserTable,
)
from core.database.models import UserIdentityTable
from core.settings import ExportSettings, settings

BLOB_BYTES = bytes(range(256)) * 9000  # ~2.3 MB, so it spans several slices


@pytest.fixture(autouse=True)
def _export_env(monkeypatch, session_factory):
    """Point the module at the test database, switch exports on, small pages."""
    for export_module in (export_limits, export_queries, export_archive, export_stream):
        monkeypatch.setattr(export_module, "SessionLocal", session_factory)
    monkeypatch.setattr(settings.export, "enabled", True)
    monkeypatch.setattr(settings.export, "page_rows", 2)          # force real paging
    monkeypatch.setattr(settings.export, "chunk_bytes", 1024 * 1024)
    export_limits.SLOTS._leases.clear()


#: A conversation's citation source, as the agents service lists it (plan 42).
SOURCE = {"id": "3fa2c1", "url": "https://example.com/a", "title": "A page", "snippet": "Some text",
          "tool": "tavily-search"}


def _agents_handler(frames, sources=None):
    """The export stream for the export route; ``sources`` (default: one
    :data:`SOURCE`) for every conversation's sources route."""
    lines = "".join(json.dumps(f) + "\n" for f in frames).encode()

    def handle(request):
        if request.url.path.endswith("/sources"):
            return httpx.Response(200, json={"sources": [SOURCE] if sources is None else sources})
        return httpx.Response(200, content=lines)

    return handle


AGENT_FRAMES = [
    {"op": "open", "path": "agents/agents.ndjson", "encoding": "utf-8"},
    {"op": "data", "text": json.dumps({"slug": "my-bot", "spec": {"name": "My Bot"}}) + "\n"},
    {"op": "close"},
    {"op": "open", "path": "skills/notes/SKILL.md", "encoding": "utf-8"},
    {"op": "data", "text": "---\nname: notes\n---\nBody."},
    {"op": "close"},
    {"op": "open", "path": "skills/notes/logo.png", "encoding": "base64"},
    {"op": "data", "text": "iVBORw0KGgo="},
    {"op": "close"},
    {"op": "end", "counts": {"agents": 1, "skills": 1}},
]


@pytest.fixture()
def agents_upstream(monkeypatch):
    """Serve ``frames`` (or a raw handler) as the agents service's export stream."""
    real = httpx.AsyncClient

    def install(frames=None, handler=None):
        transport = httpx.MockTransport(handler or _agents_handler(frames or AGENT_FRAMES))
        monkeypatch.setattr(export_upstream.httpx, "AsyncClient",
                            lambda *a, **k: real(transport=transport, timeout=k.get("timeout")))

    install()
    return install


async def _seed(session_factory, user, agent):
    """One conversation with three messages (one carrying an attachment), a share
    and — belonging to someone else — a conversation that must never appear."""
    async with session_factory() as session:
        from_db = await session.get(UserTable, user.id)
        other = UserTable(username="someone-else", oidc_subject="oid-other", is_active=True)
        session.add(other)
        await session.flush()
        conv = export_queries.ConversationTable(user_id=from_db.id, agent_id=agent.id, title="Mine")
        foreign = export_queries.ConversationTable(user_id=other.id, agent_id=agent.id, title="NOT MINE")
        session.add_all([conv, foreign])
        await session.flush()
        msgs = [MessageTable(conversation_id=conv.id, sender="user" if i % 2 == 0 else "ai",
                             content=f"message {i}", raw_events=[{"secret": "internal-event-log"}])
                for i in range(3)]
        session.add_all(msgs)
        session.add(MessageTable(conversation_id=foreign.id, sender="user", content="FOREIGN MESSAGE"))
        await session.flush()
        blob = BlobTable(data=BLOB_BYTES)
        session.add(blob)
        await session.flush()
        session.add(AttachmentTable(message_id=msgs[0].id, file_name="../../report.pdf",
                                    mime_type="application/pdf", size_bytes=len(BLOB_BYTES), blob_id=blob.id))
        session.add(ConversationShareTable(token="SHARE-TOKEN-SECRET", conversation_id=conv.id,
                                           owner_user_id=from_db.id, snapshot_json={"copy": "SNAPSHOT"}))
        # The MCP servers installed on the Plugins page (plan 39 B3) — the other
        # user's must not appear.
        session.add_all([UserMcpServerTable(user_id=from_db.id, server_id="tavily"),
                         UserMcpServerTable(user_id=from_db.id, server_id="arxiv"),
                         UserMcpServerTable(user_id=other.id, server_id="foreign-server")])
        await session.commit()
        return conv.id


async def _collect(user_id, include_attachments=True):
    claim = await export_limits.claim_export(user_id)
    assert claim is not None
    assert export_limits.SLOTS.try_acquire(user_id)
    out = bytearray()
    async for chunk in export_stream.stream_export(user_id, include_attachments=include_attachments, claim=claim):
        out += chunk
    return bytes(out)


# ---------------------------------------------------------------------------
# The archive
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_a_full_export_holds_the_users_data_and_nothing_else(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    await _seed(session_factory, seeded_user, seeded_agent)
    archive = await _collect(seeded_user.id)

    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        assert zf.testzip() is None
        names = zf.namelist()
        manifest = json.loads(zf.read("manifest.json"))
        messages = [json.loads(l) for l in zf.read("conversations/messages.ndjson").splitlines()]
        attachments = [json.loads(l) for l in zf.read("conversations/attachments.ndjson").splitlines()]
        servers = [json.loads(l) for l in zf.read("account/mcp_servers.ndjson").splitlines()]
        everything = b"".join(zf.read(n) for n in names)

        assert names[-1] == "manifest.json"                       # written last
        assert {"README.md", "account/profile.json", "account/preferences.json",
                "conversations/conversations.ndjson", "conversations/shares.ndjson",
                "conversations/message_usage.ndjson", "conversations/tool_usage.ndjson", "conversations/connector_activity.ndjson",
                "conversations/sources.ndjson", "agents/agents.ndjson", "skills/notes/SKILL.md", "skills/notes/logo.png"} <= set(names)
        assert sorted(m["content"] for m in messages) == ["message 0", "message 1", "message 2"]
        assert len({m["id"] for m in messages}) == 3                  # none skipped, none twice
        # The attachment's bytes, intact, at a path that cannot escape the folder.
        [att] = attachments
        assert att["archive_path"].startswith(f"attachments/{att['id']}/") and ".." not in att["archive_path"]
        assert zf.read(att["archive_path"]) == BLOB_BYTES
        assert zf.read("skills/notes/logo.png") == bytes.fromhex("89504e470d0a1a0a")
        assert manifest["complete"] is True and manifest["records"]["conversations/messages.ndjson"] == 3
        assert [s["server_id"] for s in servers] == ["arxiv", "tavily"]
        assert all(s["installed_at"] for s in servers) and manifest["records"]["account/mcp_servers.ndjson"] == 2

    # Never in an export: share-link tokens and snapshots, raw event logs, and
    # anything belonging to another user.
    for forbidden in (b"SHARE-TOKEN-SECRET", b"SNAPSHOT", b"internal-event-log", b"NOT MINE", b"FOREIGN MESSAGE",
                      b"foreign-server"):
        assert forbidden not in everything, forbidden
    # Text entries are deflated; attachment bytes are stored as-is.
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        info = {i.filename: i for i in zf.infolist()}
        assert info["conversations/messages.ndjson"].compress_type == zipfile.ZIP_DEFLATED
        assert info[att["archive_path"]].compress_type == zipfile.ZIP_STORED


@pytest.mark.asyncio
async def test_a_text_only_export_carries_no_attachment_bytes(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    await _seed(session_factory, seeded_user, seeded_agent)
    archive = await _collect(seeded_user.id, include_attachments=False)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        assert not [n for n in zf.namelist() if n.startswith("attachments/")]
        [att] = [json.loads(l) for l in zf.read("conversations/attachments.ndjson").splitlines()]
        assert att["archive_path"] is None and att["file_name"] == "../../report.pdf"
        assert BLOB_BYTES[:1000] not in b"".join(zf.read(n) for n in zf.namelist())


@pytest.mark.asyncio
async def test_the_sidebars_groups_are_exported_with_what_is_in_them(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    conversation_id = await _seed(session_factory, seeded_user, seeded_agent)
    async with session_factory() as session:
        group = ConversationGroupTable(user_id=seeded_user.id, name="Work")
        session.add(group)
        await session.flush()
        session.add(ConversationGroupWorkflowTable(workflow_id="wf-1", user_id=seeded_user.id, group_id=group.id))
        (await session.get(export_queries.ConversationTable, conversation_id)).group_id = group.id
        await session.commit()
    archive = await _collect(seeded_user.id, include_attachments=False)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        [groups], [workflows], [conversations] = (
            [json.loads(line) for line in zf.read(name).splitlines()]
            for name in ("conversations/groups.ndjson", "workflows/groups.ndjson", "conversations/conversations.ndjson")
        )
    assert (groups["id"], groups["name"]) == (group.id, "Work")
    assert (workflows["workflow_id"], workflows["group_id"]) == ("wf-1", group.id)
    assert conversations["group_id"] == group.id


@pytest.mark.asyncio
async def test_a_schedules_runs_are_exported_with_the_chat_it_made(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    conversation_id = await _seed(session_factory, seeded_user, seeded_agent)
    async with session_factory() as session:
        task = ScheduledTaskTable(user_id=seeded_user.id, prompt="go", schedule_kind="interval", schedule_spec={})
        session.add(task)
        await session.flush()
        session.add(ScheduledTaskRunTable(
            task_id=task.id, user_id=seeded_user.id, by_hand=True, outcome="failed", error="The agent is gone."))
        (await session.get(export_queries.ConversationTable, conversation_id)).scheduled_task_id = task.id
        await session.commit()
    archive = await _collect(seeded_user.id, include_attachments=False)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        runs = [json.loads(line) for line in zf.read("scheduled_task_runs.ndjson").splitlines()]
        [conversation] = [json.loads(line) for line in zf.read("conversations/conversations.ndjson").splitlines()]
    assert [(run["task_id"], run["by_hand"], run["error"]) for run in runs] == [(task.id, True, "The agent is gone.")]
    assert conversation["scheduled_task_id"] == task.id


@pytest.mark.asyncio
@pytest.mark.parametrize("with_files", [True, False])
async def test_problem_reports_are_exported_with_their_pictures(
    session_factory, seeded_user, seeded_agent, agents_upstream, with_files
):
    await _seed(session_factory, seeded_user, seeded_agent)
    async with session_factory() as session:
        other = (await session.scalars(select(UserTable).where(UserTable.id != seeded_user.id))).one()
        about = {"source": "app", "version": "0.7.0", "device": "Pixel 8", "created_at": datetime(2027, 1, 2)}
        pictured = ProblemReportTable(user_id=seeded_user.id, words="It is slow", picture=b"WEBP-BYTES",
                                      picture_mime="image/webp", **about)
        session.add_all([pictured, ProblemReportTable(user_id=seeded_user.id, words="Typo", **about),
                         ProblemReportTable(user_id=other.id, words="NOT MINE", **about)])
        await session.commit()
    archive = await _collect(seeded_user.id, include_attachments=with_files)
    path = f"account/problem_reports/{pictured.id}.webp"
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        rows = {r["words"]: r for r in map(json.loads, zf.read("account/problem_reports.ndjson").splitlines())}
        assert (path in zf.namelist()) == with_files
        assert not with_files or zf.read(path) == b"WEBP-BYTES"
    assert set(rows) == {"It is slow", "Typo"}
    assert rows["Typo"]["archive_path"] is None
    assert rows["It is slow"]["archive_path"] == (path if with_files else None)
    assert "picture" not in rows["It is slow"]


@pytest.mark.asyncio
async def test_the_profile_carries_the_users_time_zone_and_locale(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    await _seed(session_factory, seeded_user, seeded_agent)
    async with session_factory() as session:
        user = await session.get(UserTable, seeded_user.id)
        user.time_zone, user.locale = "Europe/Athens", "el-GR"
        await session.commit()
    archive = await _collect(seeded_user.id, include_attachments=False)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        profile = json.loads(zf.read("account/profile.json"))
    assert (profile["time_zone"], profile["locale"]) == ("Europe/Athens", "el-GR")


@pytest.mark.asyncio
async def test_linked_sign_in_methods_are_exported_without_their_idp_identifiers(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    await _seed(session_factory, seeded_user, seeded_agent)
    async with session_factory() as session:
        session.add(UserIdentityTable(user_id=seeded_user.id, provider="keycloak", issuer="https://kc.example/r",
                                      subject="kc-sub-secretish", email="me@kc.example"))
        await session.commit()
    archive = await _collect(seeded_user.id, include_attachments=False)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        rows = [json.loads(line) for line in zf.read("account/sign_in_methods.ndjson").splitlines()]
    assert [(r["provider"], r["email"]) for r in rows] == [("keycloak", "me@kc.example")]
    assert "subject" not in rows[0] and "issuer" not in rows[0]


@pytest.mark.asyncio
async def test_without_the_agents_service_the_export_says_so(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    agents_upstream(handler=lambda request: httpx.Response(503))
    archive = await _collect(seeded_user.id)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        manifest = json.loads(zf.read("manifest.json"))
    assert manifest["complete"] is False
    assert manifest["missing"] and "agents" in manifest["missing"][0]


@pytest.mark.asyncio
async def test_each_conversations_sources_are_exported_with_its_id(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    conv_id = await _seed(session_factory, seeded_user, seeded_agent)
    seen: list[str] = []
    bad = {**SOURCE, "id": "abcdef", "url": "javascript:alert(1)"}

    def handle(request):
        if request.url.path.endswith("/sources"):
            seen.append(request.url.path)
            return httpx.Response(200, json={"sources": [SOURCE, bad]})
        return _agents_handler(AGENT_FRAMES)(request)

    agents_upstream(handler=handle)
    archive = await _collect(seeded_user.id)

    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        rows = [json.loads(line) for line in zf.read("conversations/sources.ndjson").splitlines()]
        manifest = json.loads(zf.read("manifest.json"))
    # Only the user's own conversation is asked for; the bad source is dropped.
    assert seen == [f"/users/{seeded_user.id}/conversations/{conv_id}/sources"]
    assert rows == [{"conversation_id": conv_id, **SOURCE}]
    assert manifest["records"]["conversations/sources.ndjson"] == 1 and manifest["complete"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize("reply", [httpx.Response(503), httpx.Response(200, content=b"not json"),
                                   httpx.Response(200, json={"sources": "nope"})])
async def test_sources_the_agents_service_cannot_give_leave_the_rest_of_the_export(
    session_factory, seeded_user, seeded_agent, agents_upstream, reply
):
    await _seed(session_factory, seeded_user, seeded_agent)

    def handle(request):
        if request.url.path.endswith("/sources"):
            return reply
        return _agents_handler(AGENT_FRAMES)(request)

    agents_upstream(handler=handle)
    archive = await _collect(seeded_user.id)

    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        manifest = json.loads(zf.read("manifest.json"))
        assert zf.read("conversations/sources.ndjson") == b""
        assert "agents/agents.ndjson" in zf.namelist()           # the rest is all there
    assert manifest["missing"] == ["citation sources (the agents service was unavailable)"]
    assert manifest["complete"] is False


@pytest.mark.asyncio
async def test_upstream_cannot_write_outside_agents_and_skills(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    agents_upstream([{"op": "open", "path": "../outside.txt", "encoding": "utf-8"}])
    archive = await _collect(seeded_user.id)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        assert not [n for n in zf.namelist() if "outside" in n]
        assert json.loads(zf.read("manifest.json"))["complete"] is False


@pytest.mark.asyncio
async def test_a_cut_upstream_stream_aborts_and_gives_the_cooldown_back(
    session_factory, seeded_user, seeded_agent, agents_upstream
):
    """Once a file from the agents service is half-written it cannot be rolled
    back, so the export is aborted: no central directory, so not a valid zip —
    and the user's cooldown is restored so they can simply try again."""
    agents_upstream([{"op": "open", "path": "agents/agents.ndjson", "encoding": "utf-8"},
                     {"op": "data", "text": "partial"}])        # no close, no end
    claim = await export_limits.claim_export(seeded_user.id)
    assert export_limits.SLOTS.try_acquire(seeded_user.id)
    out = bytearray()
    with pytest.raises(export_archive.ExportAborted):
        async for chunk in export_stream.stream_export(seeded_user.id, include_attachments=True, claim=claim):
            out += chunk
    with pytest.raises(zipfile.BadZipFile):
        zipfile.ZipFile(io.BytesIO(bytes(out)))
    assert await export_limits.claim_export(seeded_user.id) is not None    # cooldown given back
    assert export_limits.SLOTS.try_acquire(seeded_user.id)                  # slot released


# ---------------------------------------------------------------------------
# Cooldown, slots, token
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_the_cooldown_admits_one_export_per_window(seeded_user):
    first = await export_limits.claim_export(seeded_user.id)
    assert first is not None
    assert await export_limits.claim_export(seeded_user.id) is None
    status = await export_limits.export_status(seeded_user.id)
    assert status["enabled"] is True and status["availableAt"] is not None


@pytest.mark.asyncio
async def test_two_racing_claims_cannot_both_win(seeded_user):
    results = await asyncio.gather(*(export_limits.claim_export(seeded_user.id) for _ in range(5)))
    assert sum(1 for r in results if r is not None) == 1


@pytest.mark.asyncio
async def test_an_expired_cooldown_frees_the_slot(session_factory, seeded_user):
    async with session_factory() as session:
        user = await session.get(UserTable, seeded_user.id)
        user.last_export_at = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(
            minutes=settings.export.cooldown_minutes + 1
        )
        await session.commit()
    assert await export_limits.claim_export(seeded_user.id) is not None


def test_exports_are_on_by_default():
    """DATA_EXPORT_ENABLED is only a kill switch; neither compose sets it."""
    assert ExportSettings.model_fields["enabled"].default is True


def test_the_cooldown_defaults_to_one_week_and_is_bounded():
    """One export per user per week; a zero or absurd window is refused at boot."""
    assert ExportSettings.model_fields["cooldown_minutes"].default == 7 * 24 * 60
    for bad in (0, 30 * 24 * 60 + 1):
        with pytest.raises(ValidationError):
            ExportSettings.model_validate({"EXPORT_COOLDOWN_MINUTES": bad})


def test_slots_bound_concurrency_and_one_per_user(monkeypatch):
    monkeypatch.setattr(settings.export, "max_concurrent", 2)
    slots = export_limits._ExportSlots()
    assert slots.try_acquire("a") and not slots.try_acquire("a")       # one per user
    assert slots.try_acquire("b") and not slots.try_acquire("c")       # two in total
    slots.release("a")
    assert slots.try_acquire("c")


def test_a_lease_whose_stream_never_ran_expires_a_stall_timeout_later():
    slots = export_limits._ExportSlots()
    assert slots.try_acquire("a")
    slots._leases["a"] -= settings.export.stall_seconds + 120           # an abandoned lease
    assert slots.try_acquire("a")


def test_a_moving_export_keeps_its_lease():
    slots = export_limits._ExportSlots()
    assert slots.try_acquire("a")
    slots._leases["a"] -= settings.export.stall_seconds + 120
    slots.touch("a")                                                     # data just flowed
    assert not slots.try_acquire("a")


@pytest.mark.asyncio
async def test_an_export_is_paced_only_when_ahead_of_its_cap(monkeypatch):
    slept: list[float] = []

    async def fake_sleep(seconds):
        slept.append(seconds)

    monkeypatch.setattr(export_limits.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(settings.export, "max_bytes_per_second", 10 * 1024 * 1024)
    now = export_limits.time.monotonic()
    await export_limits._pace(10 * 1024 * 1024, now)        # 10 MiB in no time: owes ~1 s
    await export_limits._pace(10 * 1024 * 1024, now - 5)    # already slower than the cap
    assert len(slept) == 1 and 0.9 < slept[0] <= 1.0


async def _body(closed: list[bool]):
    try:
        yield b"one"
        yield b"two"
    finally:
        closed.append(True)


@pytest.mark.asyncio
async def test_a_client_that_stops_reading_is_cut_off_and_the_stream_closed(monkeypatch):
    monkeypatch.setattr(settings.export, "stall_seconds", 0.05)
    closed: list[bool] = []
    sent: list[dict] = []

    async def send(message):
        sent.append(message)
        if message["type"] == "http.response.body":
            await asyncio.Event().wait()                                 # the client never reads

    response = export_stream.StallGuardedStreamingResponse(_body(closed), media_type="application/zip")
    await asyncio.wait_for(response.stream_response(send), timeout=2)

    assert closed == [True]                                              # finally ran: slot + cooldown freed
    assert not any(m.get("more_body") is False for m in sent)            # never presented as complete


@pytest.mark.asyncio
async def test_a_reading_client_gets_the_whole_stream(monkeypatch):
    monkeypatch.setattr(settings.export, "stall_seconds", 1)
    closed: list[bool] = []
    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    response = export_stream.StallGuardedStreamingResponse(_body(closed), media_type="application/zip")
    await response.stream_response(send)

    assert [m.get("body") for m in sent[1:]] == [b"one", b"two", b""]
    assert sent[-1]["more_body"] is False and closed == [True]


def test_the_download_token_is_bound_to_user_kind_and_time():
    token = export_tokens.mint_export_token("u1", True, now=1000)
    assert export_tokens.verify_export_token(token, "u1", now=1001) is True
    assert export_tokens.verify_export_token(export_tokens.mint_export_token("u1", False, now=1000), "u1", now=1001) is False
    assert export_tokens.verify_export_token(token, "someone-else", now=1001) is None
    assert export_tokens.verify_export_token(token, "u1", now=1000 + settings.export.token_ttl_seconds + 1) is None
    assert export_tokens.verify_export_token(token[:-2] + "AA", "u1", now=1001) is None
    assert export_tokens.verify_export_token("not-a-token", "u1") is None


def test_a_docx_preview_token_is_not_an_export_token():
    """Both are signed with the same key; the purpose tag keeps them apart."""
    docx = generate_docx_preview_token("blob-1", "application/pdf", settings.session.token_secret.get_secret_value())
    assert export_tokens.verify_export_token(docx, "blob-1") is None


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_routes_refuse_while_exports_are_off(client, seeded_user, monkeypatch):
    monkeypatch.setattr(settings.export, "enabled", False)
    status_ = await client.get(f"/v1/export/{seeded_user.id}/status")
    assert status_.status_code == 200 and status_.json()["enabled"] is False
    token = await client.post(f"/v1/export/{seeded_user.id}/token", json={"includeAttachments": True})
    assert token.status_code == 503


@pytest.mark.asyncio
async def test_a_token_is_refused_during_the_cooldown(client, seeded_user):
    assert (await client.post(f"/v1/export/{seeded_user.id}/token", json={})).status_code == 200
    await export_limits.claim_export(seeded_user.id)
    refused = await client.post(f"/v1/export/{seeded_user.id}/token", json={})
    assert refused.status_code == 429 and int(refused.headers["Retry-After"]) > 0


@pytest.mark.asyncio
async def test_a_bad_download_token_is_refused_and_costs_no_cooldown(client, seeded_user):
    bad = await client.get(f"/v1/export/{seeded_user.id}/download", params={"token": "x" * 40})
    assert bad.status_code == 403
    assert (await export_limits.export_status(seeded_user.id))["availableAt"] is None


@pytest.mark.asyncio
async def test_the_download_streams_a_zip_with_no_proxy_buffering(
    client, session_factory, seeded_user, seeded_agent, agents_upstream
):
    await _seed(session_factory, seeded_user, seeded_agent)
    token = (await client.post(f"/v1/export/{seeded_user.id}/token", json={"includeAttachments": False})).json()["token"]
    response = await client.get(f"/v1/export/{seeded_user.id}/download", params={"token": token})
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    assert response.headers["x-accel-buffering"] == "no"
    assert "attachment" in response.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(response.content)) as zf:
        assert "manifest.json" in zf.namelist()
    # The same token cannot start a second export inside the cooldown.
    again = await client.get(f"/v1/export/{seeded_user.id}/download", params={"token": token})
    assert again.status_code == 429


@pytest.mark.asyncio
async def test_stored_secrets_are_listed_but_never_their_values(
    session_factory, seeded_user, seeded_agent, agents_upstream, secrets_io, secrets_env
):
    """Plan 46: what each key is for, its hint, dates and use counts — never the key or its ciphertext."""
    await _seed(session_factory, seeded_user, seeded_agent)
    value = "sk-live-THE-ACTUAL-KEY-0001"
    meta = await secrets_io.put(user_id=seeded_user.id, purpose="llm_provider:openai:api_key", value=value)
    await secrets_io.put(user_id=seeded_user.id, purpose="mcp_server:r-notion:oauth_access_token",
                         value="oauth-access-token-value", hint=False)
    await secrets_io.read(seeded_user.id, "llm_provider:openai:api_key")
    async with session_factory() as session:
        other = UserTable(username="secret-neighbour", oidc_subject="oid-neighbour", is_active=True)
        session.add(other)
        await session.commit()
        other_id = other.id
    await secrets_io.put(user_id=other_id, purpose="llm_provider:openai:api_key", value="NEIGHBOUR-KEY-000000")
    row = await secrets_io.row(meta.id)

    archive = await _collect(seeded_user.id, include_attachments=False)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        secrets_rows = [json.loads(l) for l in zf.read("account/secrets.ndjson").splitlines()]
        manifest = json.loads(zf.read("manifest.json"))
        everything = b"".join(zf.read(n) for n in zf.namelist())

    assert sorted(r["purpose"] for r in secrets_rows) == ["llm_provider:openai:api_key",
                                                          "mcp_server:r-notion:oauth_access_token"]
    key_row = next(r for r in secrets_rows if r["purpose"] == "llm_provider:openai:api_key")
    assert key_row["hint"] == "0001" and key_row["daily_uses"][0]["uses"] == 1 and key_row["created_at"]
    assert manifest["records"]["account/secrets.ndjson"] == 2
    for forbidden in (value.encode(), b"oauth-access-token-value", b"NEIGHBOUR-KEY", row.wrapped_dek,
                      row.value_ciphertext, b"wrapped_dek", b"value_ciphertext"):
        assert forbidden not in everything, forbidden
