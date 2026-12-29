"""The map of the app in the system prompt (``platform_prompt``).

It is only worth having while it is true, so its names are held to the
interface's own catalogues: a page or a tab renamed there fails here until the
prompt says the new name.
"""
from __future__ import annotations

import importlib
import json
import re
from pathlib import Path

import pytest

_FEATURES = Path(__file__).parents[2] / "magenticx" / "agentic_ui" / "src" / "features"
_LANGUAGES = {"Greek": "el", "German": "de", "Spanish": "es", "French": "fr", "Italian": "it", "Portuguese": "pt"}


def _catalogue(feature: str, language: str) -> dict:
    return json.loads((_FEATURES / feature / "locales" / f"{language}.json").read_text(encoding="utf-8"))


def _names(language: str) -> tuple[str, ...]:
    """The interface's words for ``NAMES_KEYS``, in that order."""
    chat = _catalogue("chat", language)
    areas = _catalogue("automations", language)["areas"]
    kinds = _catalogue("plugins", language)["kinds"]
    sidebar = chat["sidebar"]
    return (
        sidebar["agents"], sidebar["automations"], areas["schedules"], areas["workflows"], sidebar["plugins"],
        kinds["connector"], kinds["skill"], sidebar["artifacts"], chat["accountMenu"]["settings"],
        _catalogue("settings", language)["sections"]["providers"]["title"],
    )


@pytest.fixture
def platform(agents_service):
    return importlib.import_module("harness.prompt_engineering.prompts.platform_prompt")


@pytest.fixture
def text(platform):
    pe = importlib.import_module("harness.prompt_engineering")
    return re.sub(r"\s+", " ", platform.platform_prompt(pe.PromptContext(has_conversation=True)))


def test_the_names_are_the_interfaces_own_in_every_language(platform):
    assert platform.NAMES_KEYS == _names("en")
    assert platform.NAMES == {name: _names(code) for name, code in _LANGUAGES.items()}


def test_the_settings_pages_it_names_exist(text):
    sections = _catalogue("settings", "en")["sections"]
    # Storage and Safety have a page with nothing in it yet, so the agent must not send anybody there.
    for key, section in sections.items():
        assert (section["title"] in text) == (key not in ("storage", "safety")), key


def test_the_agent_page_tabs_it_names_exist(text):
    tabs = _catalogue("agents", "en")["detail"]["tabs"]
    for key in ("tools", "skills", "approvals", "memory", "history"):
        assert tabs[key] in text


def test_one_text_for_both_apps_says_what_the_phone_lacks(text):
    # Never one per app: a swap would throw away the cached prefix when the user picks up the phone.
    assert "**On the website**" in text and "**The mobile app**" in text
    assert "It has no Agents, Automations, Plugins or Artifacts page" in text


def test_only_an_agent_a_user_talks_to_gets_it(platform):
    pe = importlib.import_module("harness.prompt_engineering")
    assert platform.platform_prompt(pe.PromptContext()) == ""
    task = pe.PromptContext(has_conversation=True, is_subagent=True, working_method=True)
    assert "The App the User Is In" not in pe.compose_task_prompt("x", task)
