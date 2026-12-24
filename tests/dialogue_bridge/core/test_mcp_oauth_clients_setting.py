"""Our own OAuth apps for the connectors (``MCP_OAUTH_CLIENTS``) reach the bridge
from the environment (local) and from a mounted secret file (Dennis) alike."""
from __future__ import annotations

import pytest
from pydantic import ValidationError

from core.settings import McpSettings

APPS = '{"google":{"client_id":"abc","client_secret":"shh"}}'
READ = {"google": {"client_id": "abc", "client_secret": "shh"}}


@pytest.fixture(autouse=True)
def _unset(monkeypatch):
    monkeypatch.delenv("MCP_OAUTH_CLIENTS", raising=False)
    monkeypatch.delenv("MCP_OAUTH_CLIENTS_FILE", raising=False)


def test_the_apps_are_read_from_the_environment(monkeypatch):
    monkeypatch.setenv("MCP_OAUTH_CLIENTS", APPS)
    assert McpSettings().oauth_clients == READ


def test_the_apps_are_read_from_a_mounted_secret(monkeypatch, tmp_path):
    secret = tmp_path / "mcp_oauth_clients"
    secret.write_text(APPS)
    monkeypatch.setenv("MCP_OAUTH_CLIENTS_FILE", str(secret))
    assert McpSettings().oauth_clients == READ


def test_none_is_none_and_nonsense_stops_the_boot(monkeypatch, tmp_path):
    assert McpSettings().oauth_clients == {}
    secret = tmp_path / "mcp_oauth_clients"
    secret.write_text("'{not json}'")
    monkeypatch.setenv("MCP_OAUTH_CLIENTS_FILE", str(secret))
    with pytest.raises(ValidationError):
        McpSettings()
