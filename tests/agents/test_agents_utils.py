from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_core.prompts import ChatPromptTemplate
from pydantic import SecretStr

from harness.models.credentials import ProviderCredentials
from harness.models.side_calls import SideCallModel

#: The caller's keys a side call is given (plan 47: never the environment).
KEYS = ProviderCredentials({"openai": "sk-test"})
OPENAI_KEY = SecretStr("sk-test")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
class _FakeAsyncChain:
    def __init__(self, *, result=None, error=None):
        self._result = result
        self._error = error
        self.call_kwargs: dict = {}

    async def ainvoke(self, _user_input, config=None, **kwargs):
        self.call_kwargs = kwargs
        if self._error is not None:
            raise self._error
        return self._result


class _FakeModel:
    """Stands in for the built main model: its structured-output runnable is the fake chain."""

    def __init__(self, chain: _FakeAsyncChain):
        self._chain = chain

    def with_structured_output(self, _schema):
        return self._chain


def _side(chain: _FakeAsyncChain):
    """A factory for ``_side_call_model`` that hands back ``chain`` on a fake main model."""
    return lambda _model, _credentials: SideCallModel(spec="openai:gpt-test", model=_FakeModel(chain))


# ===========================================================================
# title.py
# ===========================================================================
def test_normalize_title_candidates_dedup_truncate_and_filter(agents_service):
    t = agents_service.title
    long_title = "x" * (t.settings.generation.title_max_len + 50)
    raw = [
        "  Sales review  ",
        "",
        "sales review",  # casefold dup
        long_title,
        "Region breakdown",
        "Revenue trend",
        "Profit margins",  # beyond candidate count
    ]
    cleaned = t._normalize_title_candidates(raw)
    assert cleaned[0] == "Sales review"
    assert len(cleaned) == t.settings.generation.title_candidate_count
    assert all(len(item) <= t.settings.generation.title_max_len for item in cleaned)


async def test_generate_title_success(agents_service, monkeypatch):
    t = agents_service.title
    result = agents_service.schemas.ConversationTitle(
        titles=["Quarterly review", "Sales by region", "Revenue trend", "Sales by region"]
    )
    monkeypatch.setattr(t, "_side_call_model", _side(_FakeAsyncChain(result=result)))

    req = agents_service.schemas.TitleRequest(user_input=[{"role": "user", "content": "Summarize sales"}], model="openai:gpt-test")
    out = await t.generate_title(req, KEYS)
    assert out.titles == ["Quarterly review", "Sales by region", "Revenue trend"]


async def test_generate_title_too_few_candidates_raises_502(agents_service, monkeypatch):
    t = agents_service.title
    result = agents_service.schemas.ConversationTitle(titles=["Only one"])
    monkeypatch.setattr(t, "_side_call_model", _side(_FakeAsyncChain(result=result)))

    req = agents_service.schemas.TitleRequest(user_input=[{"role": "user", "content": "hi"}], model="openai:gpt-test")
    with pytest.raises(HTTPException) as exc:
        await t.generate_title(req, KEYS)
    assert exc.value.status_code == 502


async def test_generate_title_provider_error_raises_502(agents_service, monkeypatch):
    t = agents_service.title
    monkeypatch.setattr(t, "_side_call_model", _side(_FakeAsyncChain(error=RuntimeError("model boom"))))

    req = agents_service.schemas.TitleRequest(user_input=[{"role": "user", "content": "hi"}], model="openai:gpt-test")
    with pytest.raises(HTTPException) as exc:
        await t.generate_title(req, KEYS)
    assert exc.value.status_code == 502


# ===========================================================================
# suggestions.py
# ===========================================================================
def test_normalize_suggestions_strips_dedup_and_caps(agents_service):
    s = agents_service.suggestions
    long_one = "y" * (s.settings.generation.suggestion_max_len + 20)
    raw = ["- Try this -", "", "Try this", long_one] + [f"Idea {i}" for i in range(s.settings.generation.suggestion_count)]
    cleaned = s._normalize_suggestions(raw)
    assert cleaned[0] == "Try this"
    assert len(cleaned) == s.settings.generation.suggestion_count
    assert all(len(item) <= s.settings.generation.suggestion_max_len for item in cleaned)


async def test_generate_suggestions_success(agents_service, monkeypatch):
    s = agents_service.suggestions
    full = [f"Suggestion number {i}" for i in range(s.settings.generation.suggestion_count)]
    result = agents_service.schemas.ConversationSuggestions(suggestions=full)
    monkeypatch.setattr(s, "_side_call_model", _side(_FakeAsyncChain(result=result)))

    req = agents_service.schemas.SuggestionsRequest(user_input=[{"role": "user", "content": "ideas"}], model="openai:gpt-test")
    out = await s.generate_suggestions(req, KEYS)
    assert len(out.suggestions) == s.settings.generation.suggestion_count


async def test_generate_suggestions_too_few_raises_502(agents_service, monkeypatch):
    s = agents_service.suggestions
    result = agents_service.schemas.ConversationSuggestions(suggestions=["only one"])
    monkeypatch.setattr(s, "_side_call_model", _side(_FakeAsyncChain(result=result)))

    req = agents_service.schemas.SuggestionsRequest(user_input=[{"role": "user", "content": "ideas"}], model="openai:gpt-test")
    with pytest.raises(HTTPException) as exc:
        await s.generate_suggestions(req, KEYS)
    assert exc.value.status_code == 502


async def test_generate_suggestions_provider_error_raises_502(agents_service, monkeypatch):
    s = agents_service.suggestions
    monkeypatch.setattr(s, "_side_call_model", _side(_FakeAsyncChain(error=RuntimeError("boom"))))

    req = agents_service.schemas.SuggestionsRequest(user_input=[{"role": "user", "content": "ideas"}], model="openai:gpt-test")
    with pytest.raises(HTTPException) as exc:
        await s.generate_suggestions(req, KEYS)
    assert exc.value.status_code == 502


# ===========================================================================
# speech.py
# ===========================================================================
def test_normalize_voice_variants(agents_service):
    """An explicit voice is case-folded; anything blank falls back to the constant.

    The fallback is `_FALLBACK_VOICE`, not a setting — the bridge always resolves
    the voice from the user's preference and passes one explicitly, so there is
    no env var to override here.
    """
    sp = agents_service.speech
    assert sp._normalize_voice("Echo") == "echo"
    assert sp._normalize_voice(None) == sp._FALLBACK_VOICE
    assert sp._normalize_voice("   ") == sp._FALLBACK_VOICE
    assert sp._normalize_voice("") == sp._FALLBACK_VOICE


def _patch_speech_client(monkeypatch, sp, response):
    fake_client = SimpleNamespace(
        audio=SimpleNamespace(
            speech=SimpleNamespace(create=lambda **kwargs: response)
        )
    )
    monkeypatch.setattr(sp, "sdk_client", lambda api_key: fake_client)


def test_generate_speech_sync_bytes_content(agents_service, monkeypatch):
    sp = agents_service.speech
    _patch_speech_client(monkeypatch, sp, SimpleNamespace(content=b"audio"))
    assert sp._generate_speech_sync("hello", "alloy", OPENAI_KEY) == b"audio"


def test_generate_speech_sync_non_bytes_content(agents_service, monkeypatch):
    sp = agents_service.speech
    _patch_speech_client(monkeypatch, sp, SimpleNamespace(content=bytearray(b"abc")))
    assert sp._generate_speech_sync("hello", "alloy", OPENAI_KEY) == b"abc"


def test_generate_speech_sync_read_fallback(agents_service, monkeypatch):
    sp = agents_service.speech
    _patch_speech_client(monkeypatch, sp, SimpleNamespace(content=None, read=lambda: b"streamed"))
    assert sp._generate_speech_sync("hello", "alloy", OPENAI_KEY) == b"streamed"


def test_generate_speech_sync_no_audio_raises(agents_service, monkeypatch):
    sp = agents_service.speech
    _patch_speech_client(monkeypatch, sp, SimpleNamespace(content=None))
    with pytest.raises(RuntimeError, match="did not include audio"):
        sp._generate_speech_sync("hello", "alloy", OPENAI_KEY)


async def test_generate_read_aloud_audio_success(agents_service, monkeypatch):
    sp = agents_service.speech

    def fake_sync(text, voice, api_key):
        assert text == "Read me"
        assert voice == "alloy"
        return b"final-audio"

    monkeypatch.setattr(sp, "_generate_speech_sync", fake_sync)
    req = agents_service.schemas.ReadAloudRequest(text="Read me", voice="alloy")
    audio = await sp.generate_read_aloud_audio(req, OPENAI_KEY)
    assert audio == b"final-audio"


async def test_generate_read_aloud_audio_empty_text_raises_400(agents_service):
    sp = agents_service.speech
    req = agents_service.schemas.ReadAloudRequest(text="", voice="alloy")
    with pytest.raises(HTTPException) as exc:
        await sp.generate_read_aloud_audio(req, OPENAI_KEY)
    assert exc.value.status_code == 400


async def test_generate_read_aloud_audio_provider_error_raises_502(agents_service, monkeypatch):
    sp = agents_service.speech

    def boom(text, voice, api_key):
        raise RuntimeError("openai down")

    monkeypatch.setattr(sp, "_generate_speech_sync", boom)
    req = agents_service.schemas.ReadAloudRequest(text="Read me")
    with pytest.raises(HTTPException) as exc:
        await sp.generate_read_aloud_audio(req, OPENAI_KEY)
    assert exc.value.status_code == 502


async def test_generate_read_aloud_audio_empty_audio_raises_502(agents_service, monkeypatch):
    sp = agents_service.speech

    def empty(text, voice, api_key):
        return b""

    monkeypatch.setattr(sp, "_generate_speech_sync", empty)
    req = agents_service.schemas.ReadAloudRequest(text="Read me")
    with pytest.raises(HTTPException) as exc:
        await sp.generate_read_aloud_audio(req, OPENAI_KEY)
    assert exc.value.status_code == 502


# ===========================================================================
# prompts.py  (missing branches only; basics live in test_prompt_guards.py)
# ===========================================================================
def test_normalize_content_none_returns_empty(agents_service):
    p = agents_service.prompts
    assert p._normalize_content(None) == ""


def test_normalize_content_str_passthrough(agents_service):
    p = agents_service.prompts
    assert p._normalize_content("hello") == "hello"


def test_normalize_content_list_validates_parts(agents_service):
    p = agents_service.prompts
    out = p._normalize_content(
        [
            {"type": "text", "text": "hi"},
            {"type": "image_url", "image_url": "http://img"},
        ]
    )
    assert out == [
        {"type": "text", "text": "hi"},
        {"type": "image_url", "image_url": "http://img"},
    ]


def test_normalize_content_rejects_non_mapping_part(agents_service):
    p = agents_service.prompts
    with pytest.raises(TypeError, match="must be a dict"):
        p._normalize_content(["not-a-dict"])


def test_normalize_content_rejects_unsupported_part_type(agents_service):
    p = agents_service.prompts
    with pytest.raises(ValueError, match="Unsupported content part type"):
        p._normalize_content([{"type": "video", "src": "x"}])


def test_normalize_content_wraps_validation_error(agents_service):
    p = agents_service.prompts
    with pytest.raises(ValueError, match="Invalid content part"):
        p._normalize_content([{"type": "text"}])


def test_normalize_content_rejects_wrong_top_type(agents_service):
    p = agents_service.prompts
    with pytest.raises(TypeError, match="content must be"):
        p._normalize_content(123)


def test_dict_to_message_ai_and_system_roles(agents_service):
    p = agents_service.prompts
    ai = p.dict_to_message({"role": "assistant", "content": "answer"})
    sysm = p.dict_to_message({"role": "system", "content": "rules"})
    assert isinstance(ai, AIMessage)
    assert isinstance(sysm, SystemMessage)


def test_normalise_user_input_from_chat_prompt_template(agents_service):
    p = agents_service.prompts
    template = ChatPromptTemplate.from_messages(
        [("system", "ignored"), ("human", "Hello {name}")]
    )
    msgs = p.normalise_user_input(template, template_kwargs={"name": "Sam"})
    assert len(msgs) == 1
    assert isinstance(msgs[0], HumanMessage)
    assert "Sam" in msgs[0].content


def test_normalise_user_input_rejects_non_sequence(agents_service):
    p = agents_service.prompts
    with pytest.raises(TypeError, match="must be ChatPromptTemplate"):
        p.normalise_user_input(42)


def test_normalise_user_input_empty_returns_empty(agents_service):
    p = agents_service.prompts
    assert p.normalise_user_input([]) == []


def test_normalise_user_input_from_dicts(agents_service):
    p = agents_service.prompts
    msgs = p.normalise_user_input(
        [{"role": "system", "content": "drop me"}, {"role": "user", "content": "keep"}]
    )
    assert len(msgs) == 1
    assert msgs[0].content == "keep"


def test_normalise_user_input_rejects_bad_element_type(agents_service):
    p = agents_service.prompts
    with pytest.raises(TypeError, match="got element type"):
        p.normalise_user_input([12345])


def test_make_merge_with_template_prepends_system(agents_service):
    p = agents_service.prompts
    template = ChatPromptTemplate.from_messages([("system", "You are helpful.")])
    merge = p.make_merge_with_template(template)
    merged = merge([HumanMessage(content="Question?")])
    assert isinstance(merged[0], SystemMessage)
    assert merged[0].content == "You are helpful."
    assert merged[-1].content == "Question?"
