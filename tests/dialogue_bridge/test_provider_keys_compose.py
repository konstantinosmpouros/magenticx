"""Plan 47: no platform model key in either compose, and no model-provider settings wired in.

Every model call runs on the user's own provider key, sent per request, so the
retired shared OpenAI key must not come back: no ``openai_api_key`` Swarm
secret and no ``OPENAI_API_KEY(_FILE)`` env on agents or rag_service, and the
agents entrypoint no longer needs the secret-to-env shim that existed only for
that key. The optional model settings (``LLM_ENDPOINTS``, ``MODEL_OVERRIDES``)
stay out of the composes by the owner's decision: they are read from the
deploy environment only when set, and an empty value passed by a compose would
replace a built-in default. ``UTILITY_MODELS`` is gone (titles and suggestions
run on the conversation's own main model) and must not come back either.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
LOCAL = REPO_ROOT / "magenticx" / "docker-compose.yaml"
DENIS = REPO_ROOT / "magenticx" / "docker-compose-denis.yaml"
COMPOSES = {"local": LOCAL, "denis": DENIS}
MODEL_KEY_ENV = {"OPENAI_API_KEY", "OPENAI_API_KEY_FILE"}


def _text(path: Path) -> str:
    # A Windows checkout may hold CRLF; the CI one holds LF.
    return path.read_text(encoding="utf-8").replace("\r\n", "\n")


def _top_level(path: Path, section: str) -> str:
    """One top-level section (``services``, ``secrets``) of a compose, as text."""
    match = re.search(rf"^{section}:\n(.*?)(?=^[a-z_]+:|\Z)", _text(path), re.M | re.S)
    return match.group(1) if match else ""


def _services(path: Path) -> dict[str, str]:
    """Each service block of a compose, as text (the bridge venv has no YAML parser)."""
    parts = re.split(r"^  ([a-z_]+):[^\n]*\n", _top_level(path, "services"), flags=re.M)
    return dict(zip(parts[1::2], parts[2::2]))


def _env_names(block: str) -> set[str]:
    return set(re.findall(r"^      - ([A-Z][A-Z0-9_]*)=", block, re.M))


def _list(block: str, key: str) -> set[str]:
    """The ``- item`` entries under ``key:`` of a service block."""
    match = re.search(rf"^    {key}:\n((?:      - [^\n]*\n)+)", block, re.M)
    return set(re.findall(r"^      - (\S+)", match.group(1), re.M)) if match else set()


@pytest.mark.parametrize("compose", sorted(COMPOSES))
@pytest.mark.parametrize("service", ["agents", "rag_service"])
def test_no_platform_openai_key(compose, service):
    block = _services(COMPOSES[compose])[service]
    assert "INTERNAL_SERVICE_SECRET" in block  # the block was really found
    assert not _env_names(block) & MODEL_KEY_ENV
    assert "openai_api_key" not in _list(block, "secrets")


def test_denis_has_no_openai_secret():
    secrets = _top_level(DENIS, "secrets")
    assert "internal_service_secret:" in secrets  # the section was really found
    assert not re.search(r"^  openai_api_key:", secrets, re.M)
    assert "magenticx_openai_api_key" not in _text(DENIS)


def test_denis_agents_entrypoint_has_no_secret_shim():
    block = _services(DENIS)["agents"]
    entrypoint = re.search(r"^    entrypoint: (.*)$", block, re.M)
    assert entrypoint and "entrypoint-tls.sh" in entrypoint.group(1)
    assert "load-secrets-and-exec" not in block


@pytest.mark.parametrize("compose", sorted(COMPOSES))
def test_model_settings_are_not_wired_into_the_compose(compose):
    text = _text(COMPOSES[compose])
    assert "services:" in text  # the file was really read
    for name in ("LLM_ENDPOINTS", "MODEL_OVERRIDES", "UTILITY_MODELS"):
        assert name not in text
