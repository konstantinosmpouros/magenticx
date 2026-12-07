"""Unit tests for ``engine.conversations.titles`` and ``engine.conversations.suggestions``.

Both modules post to the agents service through an ``httpx.AsyncClient`` opened
inside the function, so we monkeypatch ``<module>.httpx.AsyncClient`` with a
fake client that returns a controlled JSON response (or raises an httpx error).
Titles selection is randomized, so the few tests that assert a specific picked
title pin ``random.randrange`` to a fixed index.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from core.database import ConversationTable
import engine.conversations.titles as titles_mod
import engine.conversations.suggestions as suggestions_mod
from schema import AttachmentIn, MessageIn
from engine.conversations.suggestions import (
    build_suggestion_context_payload,
    generate_conversation_suggestions,
)
from engine.conversations.titles import (
    _message_to_chain_payload,
    generate_conversation_title,
    resolve_conversation_title,
)


# ---------------------------------------------------------------------------
# Fake httpx plumbing
# ---------------------------------------------------------------------------
class FakeResponse:
    def __init__(self, *, status_code: int = 200, json_data=None, raise_status: bool = False):
        self.status_code = status_code
        self._json_data = json_data
        self._raise_status = raise_status

    def json(self):
        if isinstance(self._json_data, Exception):
            raise self._json_data
        return self._json_data

    def raise_for_status(self):
        if self._raise_status or self.status_code >= 400:
            request = httpx.Request("POST", "http://agents.test/x")
            response = httpx.Response(self.status_code, request=request)
            raise httpx.HTTPStatusError("boom", request=request, response=response)


class FakeClient:
    def __init__(self, handler):
        self._handler = handler

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, url, **kwargs):
        result = self._handler(url, kwargs)
        if isinstance(result, Exception):
            raise result
        return result


def install_fake_client(module, monkeypatch, handler):
    def factory(*args, **kwargs):
        return FakeClient(handler)

    monkeypatch.setattr(module.httpx, "AsyncClient", factory)


#: The conversation agent's main model the side calls run on (plan 47 §3.6).
MODEL = "openai:gpt-test"


def _text_message(content: str | None = "Hello world") -> MessageIn:
    return MessageIn(sender="user", type="text", content=content)


# ---------------------------------------------------------------------------
# titles._message_to_chain_payload
# ---------------------------------------------------------------------------
def test_message_to_chain_payload_plain_text():
    payload = _message_to_chain_payload(_text_message("  Hi there  "))
    assert payload == [{"role": "user", "content": "Hi there"}]


def test_message_to_chain_payload_with_image_attachment():
    img = AttachmentIn(name="pic.png", mime="image/png", dataB64="aGVsbG8=")
    message = MessageIn(sender="user", type="image", content="Look", attachments=[img])
    payload = _message_to_chain_payload(message)
    content = payload[0]["content"]
    assert isinstance(content, list)
    assert content[0] == {"type": "text", "text": "Look"}
    image_part = next(part for part in content if part["type"] == "image_url")
    assert image_part["image_url"]["url"].startswith("data:image/png;base64,")


def test_message_to_chain_payload_with_non_image_attachment_lists_names():
    doc = AttachmentIn(name="report.pdf", mime="application/pdf", dataB64="aGVsbG8=")
    message = MessageIn(sender="user", type="file", content="See doc", attachments=[doc])
    payload = _message_to_chain_payload(message)
    content = payload[0]["content"]
    # text + the attachments summary block
    joined = " ".join(part["text"] for part in content if part["type"] == "text")
    assert "Attachments included:" in joined
    assert "report.pdf" in joined


def test_message_to_chain_payload_empty_content_defaults_to_empty_text():
    message = MessageIn(sender="ai", type="text", content=None)
    payload = _message_to_chain_payload(message)
    assert payload == [{"role": "user", "content": ""}]


# ---------------------------------------------------------------------------
# titles.generate_conversation_title
# ---------------------------------------------------------------------------
async def test_generate_title_picks_from_candidates(monkeypatch):
    install_fake_client(
        titles_mod,
        monkeypatch,
        lambda url, k: FakeResponse(json_data={"titles": ["Alpha", "Beta", "Gamma"]}),
    )
    monkeypatch.setattr(titles_mod.random, "randrange", lambda n: 1)
    title = await generate_conversation_title(_text_message(), user_id="u1", model=MODEL)
    assert title == "Beta"


async def test_generate_title_dedupes_and_truncates(monkeypatch):
    long_title = "x" * 200
    install_fake_client(
        titles_mod,
        monkeypatch,
        lambda url, k: FakeResponse(
            json_data={"titles": ["Same", "same", "Other", long_title]}
        ),
    )
    monkeypatch.setattr(titles_mod.random, "randrange", lambda n: n - 1)
    title = await generate_conversation_title(_text_message(), user_id="u1", model=MODEL)
    # "Same"/"same" collapse to one, so the candidates are [Same, Other, <trunc>]
    assert len(title) == titles_mod.settings.generation.title_max_len


@pytest.mark.parametrize(
    "make_reply",
    [
        lambda: FakeResponse(json_data={"titles": ["only-one"]}),
        lambda: FakeResponse(status_code=500, raise_status=True),
        lambda: httpx.ConnectError("down", request=httpx.Request("POST", "http://agents.test")),
        lambda: FakeResponse(json_data={"unexpected": "shape"}),
    ],
    ids=["insufficient-candidates", "http-error", "request-error", "invalid-payload"],
)
async def test_generate_title_failure_returns_none(monkeypatch, make_reply):
    install_fake_client(titles_mod, monkeypatch, lambda url, k: make_reply())
    assert await generate_conversation_title(_text_message(), user_id="u1", model=MODEL) is None


# ---------------------------------------------------------------------------
# titles.resolve_conversation_title
# ---------------------------------------------------------------------------
async def test_resolve_title_uses_explicit_title():
    title = await resolve_conversation_title(_text_message(), "  My Title  ", "Agent", "a1", user_id="u1", model=MODEL)
    assert title == "My Title"


async def test_resolve_title_uses_generated_when_no_explicit(monkeypatch):
    async def fake_generate(message, **_):
        return "Generated Title"

    monkeypatch.setattr(titles_mod, "generate_conversation_title", fake_generate)
    title = await resolve_conversation_title(_text_message(), None, "Agent", "a1", user_id="u1", model=MODEL)
    assert title == "Generated Title"


async def test_resolve_title_falls_back_to_preview(monkeypatch):
    async def fake_generate(message, **_):
        return None

    monkeypatch.setattr(titles_mod, "generate_conversation_title", fake_generate)
    title = await resolve_conversation_title(
        _text_message("This is the opening user message"), None, "Agent", "a1", user_id="u1", model=MODEL
    )
    assert title  # the _preview of the content
    assert title != "Agent"


async def test_resolve_title_falls_back_to_agent_name(monkeypatch):
    async def fake_generate(message, **_):
        return None

    monkeypatch.setattr(titles_mod, "generate_conversation_title", fake_generate)
    # Empty content -> no preview -> agent name fallback
    empty = MessageIn(sender="ai", type="text", content=None)
    title = await resolve_conversation_title(empty, None, "My Agent", "a1", user_id="u1", model=MODEL)
    assert title == "My Agent"


async def test_resolve_title_falls_back_to_default(monkeypatch):
    async def fake_generate(message, **_):
        return None

    monkeypatch.setattr(titles_mod, "generate_conversation_title", fake_generate)
    empty = MessageIn(sender="ai", type="text", content=None)
    title = await resolve_conversation_title(empty, None, None, None, user_id="u1", model=MODEL)
    assert title == "New conversation"


# ---------------------------------------------------------------------------
# suggestions.build_suggestion_context_payload
# ---------------------------------------------------------------------------
def test_build_suggestion_context_with_agent_and_history():
    payload = build_suggestion_context_payload(
        agent_name="Researcher",
        agent_description="Finds papers",
        recent_conversations=[
            {"title": "Quantum chat", "last_message": "What is entanglement?", "agent_name": "Researcher"},
            {"title": "", "last_message": "", "agent_name": ""},
        ],
    )
    content = payload[0]["content"]
    assert "Selected agent: Researcher" in content
    assert "Selected agent description: Finds papers" in content
    assert "Recent conversation context:" in content
    assert "Quantum chat" in content
    assert "agent=Researcher" in content
    assert "last_message=What is entanglement?" in content
    # second conversation with empty title falls back to "Untitled conversation"
    assert "Untitled conversation" in content


def test_build_suggestion_context_without_history():
    payload = build_suggestion_context_payload(
        agent_name=None, agent_description=None, recent_conversations=[]
    )
    content = payload[0]["content"]
    assert "No recent conversation context is available" in content
    assert "Selected agent:" not in content


# ---------------------------------------------------------------------------
# suggestions.generate_conversation_suggestions
# ---------------------------------------------------------------------------
def _six_suggestions():
    return [f"Suggestion number {i}" for i in range(6)]


async def test_generate_suggestions_success(monkeypatch):
    install_fake_client(
        suggestions_mod,
        monkeypatch,
        lambda url, k: FakeResponse(json_data={"suggestions": _six_suggestions()}),
    )
    result = await generate_conversation_suggestions(
        user_id="u1", model=MODEL, agent_name="A", agent_description="d", recent_conversations=[]
    )
    assert result == _six_suggestions()


async def test_generate_suggestions_dedupes_and_truncates_and_caps_at_10(monkeypatch):
    long = "y" * 200
    raw = [f"unique-{i}" for i in range(12)] + ["dup", "dup", long]
    install_fake_client(
        suggestions_mod,
        monkeypatch,
        lambda url, k: FakeResponse(json_data={"suggestions": raw}),
    )
    result = await generate_conversation_suggestions(
        user_id="u1", model=MODEL, agent_name=None, agent_description=None, recent_conversations=[]
    )
    assert len(result) == 10
    assert len(set(result)) == 10


@pytest.mark.parametrize(
    "make_reply",
    [
        lambda: FakeResponse(json_data={"suggestions": ["a", "b", "c"]}),
        lambda: FakeResponse(status_code=502, raise_status=True),
        lambda: httpx.ConnectTimeout("t", request=httpx.Request("POST", "http://agents.test")),
        lambda: FakeResponse(json_data={"not_suggestions": []}),
    ],
    ids=["insufficient", "http-error", "request-error", "invalid-payload"],
)
async def test_generate_suggestions_failure_returns_empty(monkeypatch, make_reply):
    install_fake_client(suggestions_mod, monkeypatch, lambda url, k: make_reply())
    result = await generate_conversation_suggestions(
        user_id="u1", model=MODEL, agent_name=None, agent_description=None, recent_conversations=[]
    )
    assert result == []


# ---------------------------------------------------------------------------
# titles.branch_messages / branch_excerpt (/rename with no text)
# ---------------------------------------------------------------------------
def _row(id_: str, sender: str, content: str | None, parent: str | None = None, **extra):
    """A message row stand-in: what the branch walk and the excerpt read."""
    return SimpleNamespace(id=id_, sender=sender, content=content, parent_message_id=parent,
                           kind=extra.get("kind"), attachments=extra.get("attachments", []))


def test_branch_messages_follow_parent_links_from_the_leaf():
    rows = [_row("q", "user", "Q"), _row("a1", "ai", "A1", "q"), _row("a2", "ai", "A2", "q"),
            _row("f2", "user", "F2", "a2")]
    assert [m.id for m in titles_mod.branch_messages(rows, "f2")] == ["q", "a2", "f2"]


def test_branch_messages_unknown_leaf_is_404():
    with pytest.raises(HTTPException) as exc:
        titles_mod.branch_messages([_row("q", "user", "Q")], "nope")
    assert exc.value.status_code == 404


def test_branch_excerpt_keeps_the_first_user_message_and_the_last_turns(monkeypatch):
    monkeypatch.setattr(titles_mod.settings.generation, "title_branch_tail_messages", 2)
    rows = [_row(f"m{i}", "user" if i % 2 == 0 else "ai", f"message {i}") for i in range(8)]
    excerpt = titles_mod.branch_excerpt(rows)
    assert excerpt == "User: message 0\n\n[…]\n\nUser: message 6\n\nAssistant: message 7"


def test_branch_excerpt_is_bounded(monkeypatch):
    monkeypatch.setattr(titles_mod.settings.generation, "title_branch_message_max_chars", 100)
    monkeypatch.setattr(titles_mod.settings.generation, "title_branch_max_chars", 500)
    rows = [_row(f"m{i}", "user" if i % 2 == 0 else "ai", "word " * 500) for i in range(10)]
    excerpt = titles_mod.branch_excerpt(rows)
    assert excerpt is not None and len(excerpt) <= 500
    assert excerpt.startswith("User: word")


def test_branch_excerpt_skips_notifications_and_names_files():
    attachment = SimpleNamespace(file_name="plan.pdf")
    rows = [_row("n", "user", "task done", kind="task_notification"),
            _row("q", "user", None, attachments=[attachment]), _row("a", "ai", "")]
    assert titles_mod.branch_excerpt(rows) == "User: (attached: plan.pdf)"
    assert titles_mod.branch_excerpt([_row("a", "ai", "  ")]) is None


# ---------------------------------------------------------------------------
# title_in_background / settle_pending_title
# ---------------------------------------------------------------------------

async def _conversation_titled(session_factory, user, agent, title):
    """A conversation row titled ``title``; returns its id."""
    async with session_factory() as s:
        conv = ConversationTable(user_id=user.id, agent_id=agent.id, title=title)
        s.add(conv)
        await s.commit()
        return conv.id


async def _title_of(session_factory, conversation_id):
    async with session_factory() as s:
        return (await s.get(ConversationTable, conversation_id)).title


async def test_a_background_title_replaces_the_fallback(session_factory, seeded_user, seeded_agent, monkeypatch):
    async def fake_generate(_message, **_):
        return "Onboarding plan"

    monkeypatch.setattr(titles_mod, "generate_conversation_title", fake_generate)
    monkeypatch.setattr(titles_mod, "SessionLocal", session_factory)
    cid = await _conversation_titled(session_factory, seeded_user, seeded_agent, "Help me plan")

    titles_mod.title_in_background(cid, MessageIn(sender="user", content="Help me plan"),
                                   fallback="Help me plan", user_id=seeded_user.id, model="openai:gpt-test")
    await titles_mod.settle_pending_title(cid)

    assert await _title_of(session_factory, cid) == "Onboarding plan"


async def test_a_background_title_never_overwrites_a_rename(session_factory, seeded_user, seeded_agent, monkeypatch):
    async def fake_generate(_message, **_):
        return "Onboarding plan"

    monkeypatch.setattr(titles_mod, "generate_conversation_title", fake_generate)
    monkeypatch.setattr(titles_mod, "SessionLocal", session_factory)
    # The user renamed it before the title came back.
    cid = await _conversation_titled(session_factory, seeded_user, seeded_agent, "My own name")

    titles_mod.title_in_background(cid, MessageIn(sender="user", content="Help me plan"),
                                   fallback="Help me plan", user_id=seeded_user.id, model="openai:gpt-test")
    await titles_mod.settle_pending_title(cid)

    assert await _title_of(session_factory, cid) == "My own name"


async def test_settling_a_title_waits_only_so_long(monkeypatch):
    gate = asyncio.Event()

    async def slow_generate(_message, **_):
        await gate.wait()
        return None

    monkeypatch.setattr(titles_mod, "generate_conversation_title", slow_generate)
    titles_mod.title_in_background("c-slow", MessageIn(sender="user", content="hi"),
                                   fallback="hi", user_id="u", model="openai:gpt-test")

    await titles_mod.settle_pending_title("c-slow", timeout=0.05)  # returns, the write goes on

    assert "c-slow" in titles_mod._pending_titles
    gate.set()
    await titles_mod._pending_titles["c-slow"]
