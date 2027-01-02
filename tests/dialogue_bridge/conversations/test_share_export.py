from __future__ import annotations

import base64
import io
import re
import threading
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from PIL import Image, ImageDraw
from sqlalchemy import select
from sqlalchemy.orm import selectinload

import engine.conversations.share_pdf.export as pdf_export
import engine.conversations.share_pdf.present as pdf_present
from core.database import (
    AgentTable, AttachmentTable, BlobTable, ConversationTable, MessageTable, ScheduledTaskTable, UserTable,
    WorkflowScheduleTable,
)
from engine.account.preferences import set_ui_language
from engine.conversations.share_pdf.document import render_conversation_pdf
from engine.conversations.share_pdf.scope import (
    _messages_from_branch_path,
    conversation_pdf_filename,
    select_scoped_messages,
)
from pdf_fonts import pages_of, text_of, use_host_fonts
from schema import WorkflowOut


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


@pytest.fixture(autouse=True)
def host_fonts(monkeypatch):
    use_host_fonts(monkeypatch)


def _msg(
    *,
    sender: str = "ai",
    content: str | None = "Hello",
    created_at: datetime | None = None,
    attachments: list | None = None,
    message_id: str = "m1",
    parent_message_id: str | None = None,
) -> MessageTable:
    message = MessageTable(
        id=message_id,
        conversation_id="conv-1",
        parent_message_id=parent_message_id,
        sender=sender,
        content=content,
    )
    message.created_at = created_at if created_at is not None else utcnow()
    message.attachments = attachments or []
    return message


def _conv(*, title: str | None = "My Conversation", agent_name: str | None = "Test Agent") -> ConversationTable:
    conversation = ConversationTable(
        id="conv-1",
        user_id="user-1",
        agent_id="agent-1",
        agent_name=agent_name,
        title=title,
    )
    conversation.agent = None
    return conversation


def test_messages_from_branch_path_valid_and_invalid():
    root = _msg(sender="user", content="q", message_id="r", parent_message_id=None)
    child = _msg(sender="ai", content="a", message_id="c", parent_message_id="r")
    messages = [root, child]

    assert _messages_from_branch_path(messages, None) == []
    assert _messages_from_branch_path(messages, ["r", "c"]) == [root, child]
    # broken chain (parent mismatch) returns empty
    assert _messages_from_branch_path(messages, ["c", "r"]) == []
    # unknown id returns empty
    assert _messages_from_branch_path(messages, ["missing"]) == []


# ---------------------------------------------------------------------------
# conversation_pdf_filename
# ---------------------------------------------------------------------------


def test_conversation_pdf_filename_modes_and_sanitization():
    conv = _conv(title="Weird/Title: *with* chars!")
    assert conversation_pdf_filename(conv, "full") == "Weird Title with chars!.pdf"
    assert conversation_pdf_filename(conv, "branch") == "Weird Title with chars!-up-to-message.pdf"
    assert conversation_pdf_filename(conv, "message") == "Weird Title with chars!-message.pdf"


def test_conversation_pdf_filename_keeps_the_titles_own_letters():
    assert conversation_pdf_filename(_conv(title="Άνοιγμα μικρής καφετέριας"), "full") == "Άνοιγμα μικρής καφετέριας.pdf"


def test_conversation_pdf_filename_falls_back_to_agent_then_default():
    conv = _conv(title=None, agent_name="AgentX")
    assert conversation_pdf_filename(conv, "full").startswith("AgentX")
    conv_no_names = _conv(title=None, agent_name=None)
    assert conversation_pdf_filename(conv_no_names, "full") == "conversation.pdf"


# ---------------------------------------------------------------------------
# select_scoped_messages (full / branch / message) — needs DB-backed lineage
# ---------------------------------------------------------------------------


async def _seed_lineage(session_factory, seeded_user, seeded_agent):
    async with session_factory() as session:
        conversation = ConversationTable(
            user_id=seeded_user.id,
            agent_id=seeded_agent.id,
            agent_name=seeded_agent.name,
            title="Scoped conversation",
            last_message_preview="answer",
        )
        session.add(conversation)
        await session.flush()

        user_msg = MessageTable(
            conversation_id=conversation.id,
            sender="user",
            content="What is up?",
        )
        session.add(user_msg)
        await session.flush()

        ai_msg = MessageTable(
            conversation_id=conversation.id,
            parent_message_id=user_msg.id,
            sender="ai",
            content="Plenty is up.",
            agent_id=seeded_agent.id,
            agent_name=seeded_agent.name,
        )
        session.add(ai_msg)
        await session.commit()
        return {
            "conversation_id": conversation.id,
            "user_message_id": user_msg.id,
            "ai_message_id": ai_msg.id,
        }


async def _load_conversation(session_factory, conversation_id: str) -> ConversationTable:
    async with session_factory() as session:
        q = (
            select(ConversationTable)
            .options(
                selectinload(ConversationTable.agent),
                selectinload(ConversationTable.messages).selectinload(MessageTable.attachments),
            )
            .where(ConversationTable.id == conversation_id)
        )
        return (await session.execute(q)).scalar_one()


async def test_select_scoped_messages_modes(session_factory, seeded_user, seeded_agent):
    ids = await _seed_lineage(session_factory, seeded_user, seeded_agent)
    conv = await _load_conversation(session_factory, ids["conversation_id"])

    full = select_scoped_messages(conv, ids["ai_message_id"], "full")
    assert [m.id for m in full] == [ids["user_message_id"], ids["ai_message_id"]]

    branch = select_scoped_messages(conv, ids["ai_message_id"], "branch")
    assert [m.id for m in branch] == [ids["user_message_id"], ids["ai_message_id"]]

    # message mode keeps the user prompt + AI answer pair
    message = select_scoped_messages(conv, ids["ai_message_id"], "message")
    assert [m.id for m in message] == [ids["user_message_id"], ids["ai_message_id"]]


async def test_select_scoped_messages_message_mode_single(session_factory, seeded_user, seeded_agent):
    async with session_factory() as session:
        conversation = ConversationTable(
            user_id=seeded_user.id,
            agent_id=seeded_agent.id,
            agent_name=seeded_agent.name,
            title="Orphan AI",
        )
        session.add(conversation)
        await session.flush()
        ai_msg = MessageTable(
            conversation_id=conversation.id,
            sender="ai",
            content="standalone answer",
        )
        session.add(ai_msg)
        await session.commit()
        conv_id, ai_id = conversation.id, ai_msg.id

    conv = await _load_conversation(session_factory, conv_id)
    scoped = select_scoped_messages(conv, ai_id, "message")
    assert [m.id for m in scoped] == [ai_id]


# ---------------------------------------------------------------------------
# render_conversation_pdf: the whole document
# ---------------------------------------------------------------------------


def test_the_document_says_who_wrote_what_and_when():
    conversation = _conv(title="Three days in Chania")
    conversation.agent = AgentTable(id="agent-1", name="Omni")
    at = datetime(2026, 12, 29, 9, 31)
    pdf = render_conversation_pdf(conversation, [
        _msg(sender="user", content="Plan a trip", message_id="u", created_at=at),
        _msg(sender="ai", content="Here it **is**.", message_id="a", created_at=at.replace(minute=48)),
    ])
    assert pdf.startswith(b"%PDF-1.7") and pdf.rstrip().endswith(b"%%EOF")
    (page,) = pages_of(pdf)
    for words in ("Three days in Chania", "Conversation with Omni", "December 29, 2026", "2 messages", "You 09:31",
                  "Plan a trip", "Omni 09:48", "Here it is.", "magenticx.com", "1 / 1"):
        assert words in page


@pytest.mark.parametrize("content", ["", None])
def test_a_message_without_text_says_so(content):
    assert "No text" in text_of(render_conversation_pdf(_conv(), [_msg(content=content)]))


def test_no_messages_and_no_title_still_make_a_document():
    page = text_of(render_conversation_pdf(_conv(title=None, agent_name=None), []))
    assert "There are no messages to show." in page and "0 messages" in page


def test_a_long_conversation_numbers_its_pages_and_repeats_its_title():
    pages = pages_of(render_conversation_pdf(_conv(title="Long one"), [_msg(content="A paragraph of words. " * 1200)]))
    assert len(pages) > 2
    assert all(f"{number} / {len(pages)}" in page and "Long one" in page for number, page in enumerate(pages, start=1))


def test_text_from_people_never_becomes_part_of_the_file():
    hostile = ") Tj ET endstream endobj << /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >> >> \\ ( \x00\x0e"
    pdf = render_conversation_pdf(_conv(title=hostile), [_msg(content=hostile)])
    assert b"/OpenAction" not in pdf and b"/JavaScript" not in pdf
    assert "app.alert" in text_of(pdf)


# ---------------------------------------------------------------------------
# Endpoint tests
# ---------------------------------------------------------------------------


async def _seed_endpoint_conversation(session_factory, seeded_user, seeded_agent, *, content: str):
    async with session_factory() as session:
        conversation = ConversationTable(
            user_id=seeded_user.id,
            agent_id=seeded_agent.id,
            agent_name=seeded_agent.name,
            title="Endpoint conversation",
            last_message_preview="answer",
        )
        session.add(conversation)
        await session.flush()
        user_msg = MessageTable(
            conversation_id=conversation.id,
            sender="user",
            content="Question for the endpoint",
        )
        session.add(user_msg)
        await session.flush()
        ai_msg = MessageTable(
            conversation_id=conversation.id,
            parent_message_id=user_msg.id,
            sender="ai",
            content=content,
            agent_id=seeded_agent.id,
            agent_name=seeded_agent.name,
        )
        session.add(ai_msg)
        await session.commit()
        return {
            "conversation_id": conversation.id,
            "user_message_id": user_msg.id,
            "ai_message_id": ai_msg.id,
        }


async def test_export_pdf_endpoint_full_mode(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory,
        seeded_user,
        seeded_agent,
        content="# Report\n\nA paragraph with a `table`.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n",
    )
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/{ids['conversation_id']}/share/export-pdf",
        json={"mode": "full", "messageId": ids["ai_message_id"]},
    )
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert response.content.startswith(b"%PDF")
    assert int(response.headers["content-length"]) == len(response.content)
    assert "attachment" in response.headers["content-disposition"]


async def test_export_pdf_renders_off_the_event_loop(client, session_factory, seeded_user, seeded_agent, monkeypatch):
    # A render on the event loop would stall every other user's streams.
    ids = await _seed_endpoint_conversation(session_factory, seeded_user, seeded_agent, content="Body.")
    loop_thread = threading.get_ident()
    render_threads = []
    real_render = pdf_export.render_conversation_pdf

    def render(*args):
        render_threads.append(threading.get_ident())
        return real_render(*args)

    monkeypatch.setattr(pdf_export, "render_conversation_pdf", render)
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/{ids['conversation_id']}/share/export-pdf",
        json={"mode": "full", "messageId": ids["ai_message_id"]},
    )
    assert response.status_code == 200 and response.content.startswith(b"%PDF")
    assert render_threads and render_threads[0] != loop_thread


async def test_export_pdf_endpoint_branch_mode(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent, content="Branch answer body."
    )
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/{ids['conversation_id']}/share/export-pdf",
        json={
            "mode": "branch",
            "messageId": ids["ai_message_id"],
            "branchPath": [ids["user_message_id"], ids["ai_message_id"]],
        },
    )
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert response.content.startswith(b"%PDF")


async def test_export_pdf_endpoint_message_mode(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent, content="Single message answer."
    )
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/{ids['conversation_id']}/share/export-pdf",
        json={"mode": "message", "messageId": ids["ai_message_id"]},
    )
    assert response.status_code == 200
    assert response.content.startswith(b"%PDF")


async def test_export_pdf_endpoint_unknown_message_returns_400(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent, content="Some answer."
    )
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/{ids['conversation_id']}/share/export-pdf",
        json={"mode": "full", "messageId": "does-not-exist"},
    )
    # build_message_lineage rejects an unknown target with a 400
    assert response.status_code == 400


async def test_export_pdf_endpoint_user_message_target_rejected(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent, content="Answer."
    )
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/{ids['conversation_id']}/share/export-pdf",
        json={"mode": "full", "messageId": ids["user_message_id"]},
    )
    # only AI messages are valid scope targets
    assert response.status_code == 400


async def test_export_pdf_endpoint_bad_mode_returns_422(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent, content="Answer."
    )
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/{ids['conversation_id']}/share/export-pdf",
        json={"mode": "sideways", "messageId": ids["ai_message_id"]},
    )
    assert response.status_code == 422


async def test_export_pdf_endpoint_missing_message_id_returns_422(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent, content="Answer."
    )
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/{ids['conversation_id']}/share/export-pdf",
        json={"mode": "full"},
    )
    assert response.status_code == 422


async def test_export_pdf_endpoint_unknown_conversation_returns_404(client, seeded_user):
    response = await client.post(
        f"/v1/conversations/{seeded_user.id}/missing-conversation/share/export-pdf",
        json={"mode": "full", "messageId": "whatever"},
    )
    assert response.status_code == 404


def _png(width: int = 300, height: int = 200, color: str = "navy") -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), color).save(out, format="PNG")
    return out.getvalue()


def _pictures_in(pdf: bytes) -> list[tuple[int, int]]:
    return [(int(width), int(height)) for width, height in re.findall(rb"/Subtype /Image /Width (\d+) /Height (\d+)", pdf)]


DIAGRAM = "flowchart LR\n  A[Αρχή] --> B[Τέλος]"


async def _export(client, user, ids, **more):
    return await client.post(
        f"/v1/conversations/{user.id}/{ids['conversation_id']}/share/export-pdf",
        json={"mode": "full", "messageId": ids["ai_message_id"], **more},
    )


async def _diagrams(client, user, ids) -> list[dict]:
    response = await client.post(
        f"/v1/conversations/{user.id}/{ids['conversation_id']}/share/export-pdf/diagrams",
        json={"mode": "full", "messageId": ids["ai_message_id"]},
    )
    assert response.status_code == 200
    return response.json()["diagrams"]


async def test_the_client_draws_the_diagrams(client, session_factory, seeded_user, seeded_agent):
    nested = DIAGRAM.replace("\n", "\n  ")
    content = f"One:\n\n```mermaid\n{DIAGRAM}\n```\n\n- again\n\n  ```mermaid\n  {nested}\n  ```\n\n```python\nx\n```"
    ids = await _seed_endpoint_conversation(session_factory, seeded_user, seeded_agent, content=content)
    (diagram,) = await _diagrams(client, seeded_user, ids)
    assert diagram["source"] == DIAGRAM

    drawn = await _export(client, seeded_user, ids, diagrams=[{"id": diagram["id"], "data": base64.b64encode(_png()).decode()}])
    assert drawn.status_code == 200
    assert _pictures_in(drawn.content) == [(300, 200)]
    assert "flowchart" not in text_of(drawn.content)

    # A client that sends no picture still gets a PDF: the diagram's text, and a line that says why.
    plain = text_of((await _export(client, seeded_user, ids)).content)
    assert "flowchart LR" in plain and "This diagram could not be drawn" in plain


async def test_the_white_round_a_diagram_is_cut_off(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent, content=f"```mermaid\n{DIAGRAM}\n```"
    )
    (diagram,) = await _diagrams(client, seeded_user, ids)
    page = Image.new("RGB", (400, 300), "white")
    ImageDraw.Draw(page).rectangle((36, 40, 335, 239), outline="#6d5dfc", fill="#eef2ff")
    for drawing, expected in ((page, [(300, 200)]), (Image.new("RGB", (400, 300), "white"), [])):
        out = io.BytesIO()
        drawing.save(out, format="PNG")
        sent = [{"id": diagram["id"], "data": base64.b64encode(out.getvalue()).decode()}]
        assert _pictures_in((await _export(client, seeded_user, ids, diagrams=sent)).content) == expected


async def test_only_a_png_of_these_messages_is_used(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent, content=f"```mermaid\n{DIAGRAM}\n```"
    )
    (diagram,) = await _diagrams(client, seeded_user, ids)
    jpeg = io.BytesIO()
    Image.new("RGB", (20, 20)).save(jpeg, format="JPEG")
    for picture in (
        {"id": "0" * 32, "data": base64.b64encode(_png()).decode()},
        {"id": diagram["id"], "data": "not base64!"},
        {"id": diagram["id"], "data": base64.b64encode(jpeg.getvalue()).decode()},
        {"id": diagram["id"], "data": base64.b64encode(_png()[:60]).decode()},
    ):
        response = await _export(client, seeded_user, ids, diagrams=[picture])
        assert response.status_code == 200 and _pictures_in(response.content) == []


@pytest.mark.parametrize("diagrams", [
    [{"id": "x", "data": ""}],
    [{"id": "0" * 32, "data": "A" * (4 * 1024 * 1024 + 8)}],
    [{"id": f"{number:032x}", "data": ""} for number in range(41)],
    [{"id": f"{number:032x}", "data": "A" * (4 * 1024 * 1024)} for number in range(7)],
], ids=["bad id", "one too large", "too many", "too large together"])
async def test_too_many_or_too_large_diagrams_are_refused(client, session_factory, seeded_user, seeded_agent, diagrams):
    ids = await _seed_endpoint_conversation(session_factory, seeded_user, seeded_agent, content="Answer.")
    assert (await _export(client, seeded_user, ids, diagrams=diagrams)).status_code == 422


async def test_the_document_speaks_the_readers_language_on_their_clock(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(session_factory, seeded_user, seeded_agent, content="Έτοιμο.")
    async with session_factory() as db:
        await set_ui_language(db, seeded_user.id, "el")
        (await db.get(UserTable, seeded_user.id)).time_zone = "Europe/Athens"
        (await db.get(MessageTable, ids["ai_message_id"])).created_at = datetime(2026, 12, 29, 22, 30)
        await db.commit()
    pdf = (await _export(client, seeded_user, ids)).content
    page = text_of(pdf)
    assert "Εσείς" in page and "2 μηνύματα" in page
    assert "30 Δεκεμβρίου 2026" in page and "00:30" in page
    assert b"/Lang (el)" in pdf


async def test_pictures_are_shown_and_private_files_are_not(client, session_factory, seeded_user, seeded_agent):
    ids = await _seed_endpoint_conversation(
        session_factory, seeded_user, seeded_agent,
        content="Look: ![a map](https://example.org/map.png)\n\n![x](https://example.org/unsaved.png)",
    )
    async with session_factory() as db:
        for name, mime, data, more in (
            ("map.png", "image/png", _png(40, 30), {"origin": "remote_image", "source_url": "https://example.org/map.png"}),
            ("chart.png", "image/png", _png(50, 20), {"origin": "generated", "presented": True, "title": "The chart"}),
            ("secret.png", "image/png", _png(60, 60), {"origin": "generated", "presented": False}),
            ("broken.png", "image/png", b"\x89PNG\r\n\x1a\nno", {"origin": "upload"}),
            ("plan.docx", "application/msword", b"x" * 2048, {"origin": "generated", "presented": True}),
        ):
            db.add(AttachmentTable(message_id=ids["ai_message_id"], file_name=name, mime_type=mime, size_bytes=len(data),
                                   blob=BlobTable(data=data), **more))
        await db.commit()
    pdf = (await _export(client, seeded_user, ids)).content
    page = text_of(pdf)
    assert sorted(_pictures_in(pdf)) == [(40, 30), (50, 20)]
    assert "The chart" in page and "broken.png" in page and "plan.docx" in page and "2 KB" in page
    assert "secret" not in page and "[Picture: x]" in page


def _made_events() -> list[dict]:
    """An answer that turned on three workflows and made two schedules, all running when it ended."""
    events = [
        {"type": "CUSTOM", "name": name, "value": {"buildId": workflow, **value}}
        for workflow, title, kind in (("w-paused", "Weather", "trigger.schedule"), ("w-on", "Invoices", "trigger.manual"),
                                      ("w-gone", "Old one", "trigger.schedule"))
        for name, value in (
            ("WORKFLOW_BUILD", {"graph": {"nodes": [{"id": "s", "kind": kind, "label": "Start"}]}}),
            ("WORKFLOW_DRAFT", {"workflowId": workflow, "name": title, "steps": 2, "live": True, "approval": "approved"}),
        )
    ]
    for schedule in ("s-moved", "s-gone"):
        events += [
            {"type": "TOOL_CALL_START", "toolCallId": schedule, "toolCallName": "create_schedule"},
            {"type": "TOOL_CALL_ARGS", "toolCallId": schedule, "delta": '{"when": {"cron": "0 8 * * *"}}'},
            {"type": "TOOL_CALL_RESULT", "toolCallId": schedule, "content": (
                f'{{"status": "created", "id": "{schedule}", "title": "{schedule}", "state": "active", '
                '"next_runs": ["Friday 2027-01-01 08:00"]}')},
        ]
    return events


async def _seed_present(session_factory, user, agent) -> dict:
    ids = await _seed_endpoint_conversation(session_factory, user, agent, content="Done.")
    async with session_factory() as db:
        (await db.get(MessageTable, ids["ai_message_id"])).raw_events = _made_events()
        db.add(WorkflowScheduleTable(
            workflow_id="w-paused", user_id=user.id, node_id="s", schedule_kind="cron",
            schedule_spec={"cron_expr": "0 17 * * 5"}, timezone="Europe/Athens", status="paused",
            next_run_at=datetime(2027, 1, 8, 15, 0)))
        db.add(ScheduledTaskTable(
            id="s-moved", user_id=user.id, prompt="x", schedule_kind="cron", schedule_spec={"cron_expr": "30 17 * * 1"},
            timezone="Europe/Athens", status="active", next_run_at=datetime(2027, 1, 4, 15, 30)))
        await db.commit()
    return ids


async def test_workflows_and_schedules_are_shown_as_they_stand_now(
    client, session_factory, seeded_user, seeded_agent, monkeypatch
):
    ids = await _seed_present(session_factory, seeded_user, seeded_agent)
    asked = []

    async def listed(user_id):
        asked.append(user_id)
        return [WorkflowOut(id=workflow, name="x", liveVersionNo=1) for workflow in ("w-paused", "w-on", "another")]

    monkeypatch.setattr(pdf_present, "list_workflows", listed)
    page = text_of((await _export(client, seeded_user, ids)).content)
    assert asked == [seeded_user.id]
    assert re.search(r"Weather Paused Workflow · Every Friday at 17:00 · 2 steps", page)
    assert re.search(r"Invoices On Workflow · Runs when you start it", page)
    assert re.search(r"Old one Workflow · Start", page)
    assert re.search(r"s-moved Active Schedule · Every Monday at 17:30 · Next run: January 4, 17:30", page)
    assert re.search(r"s-gone Schedule · Every day at 08:00", page)
    assert page.count("Next run") == 1


async def test_a_state_that_cannot_be_read_is_not_said(client, session_factory, seeded_user, seeded_agent, monkeypatch):
    ids = await _seed_present(session_factory, seeded_user, seeded_agent)

    async def unreachable(user_id):
        raise HTTPException(status_code=503, detail="down")

    monkeypatch.setattr(pdf_present, "list_workflows", unreachable)
    response = await _export(client, seeded_user, ids)
    assert response.status_code == 200
    page = text_of(response.content)
    assert "Weather Workflow" in page and "Invoices Workflow" in page and "s-moved Active" in page
