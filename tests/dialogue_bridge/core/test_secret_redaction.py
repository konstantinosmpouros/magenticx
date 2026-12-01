"""Secrets never reach the bridge's logs (plan 46 §4.2 layer 9).

Two rules on top of the existing token/secret/password field names: the plan's
credential field names (``api_key`` in any spelling, the provider-credentials
header, an MCP custom header value, mcp.json ``variables``) are redacted
whatever their value, and credentials recognised by their shape (``sk-…``,
``sk-ant-…``, ``AIza…``, ``ghp_…``, ``github_pat_…``, ``xox…-``, ``tvly-…``,
``Bearer …``) are masked inside any logged string. The same cases run against
the agents and rag services' copies of the module.
"""
from __future__ import annotations

import pytest

from core.logging.redaction import sanitize_for_logging, scrub_secret_values

KEYS = {
    "openai": "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123",
    "anthropic": "sk-ant-api03-AbCdEfGhIjKlMnOp_qrstuv",
    "google": "AIzaSyA1b2C3d4E5f6G7h8I9j0KlMnOpQrStUv",
    "github": "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "github_pat": "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
    "slack": "xoxb-1234567890-abcdefghijkl",
    "tavily": "tvly-dev-AbCdEfGhIjKlMnOpQrSt",
}


@pytest.mark.parametrize("field", [
    "api_key", "API-Key", "x-api-key", "tavilyApiKey", "openai_api_key", "authorization",
    "Authorization", "x-provider-credentials", "authorization_token", "custom_header_value", "variables",
])
def test_credential_field_names_are_redacted(field):
    assert sanitize_for_logging({field: "plain-looking-value"}) == {field: "[REDACTED]"}


@pytest.mark.parametrize("name", sorted(KEYS))
def test_credential_shapes_are_masked_inside_any_string(name):
    key = KEYS[name]
    logged = sanitize_for_logging({"error": f"upstream said: invalid key {key} (401)"})
    assert key not in logged["error"]
    assert "[REDACTED]" in logged["error"] and logged["error"].startswith("upstream said: invalid key")


def test_bearer_tokens_keep_the_word_and_lose_the_token():
    assert scrub_secret_values("header was Bearer eyJhbGciOi.payload.sig") == "header was Bearer [REDACTED]"
    assert scrub_secret_values("bearer abcdefgh12345") == "bearer [REDACTED]"


def test_a_key_past_the_truncation_point_is_still_masked():
    # Masked before truncating, so no recognisable head of a key is left behind.
    text = "x" * 250 + " " + KEYS["openai"]
    out = sanitize_for_logging({"detail": text})["detail"]
    assert "sk-proj" not in out


def test_nested_values_and_lists_are_covered():
    logged = sanitize_for_logging({"servers": [{"url": "https://mcp.example.com", "note": KEYS["github"]}]})
    assert KEYS["github"] not in repr(logged) and "https://mcp.example.com" in repr(logged)


@pytest.mark.parametrize("text", [
    "task-1234567890abcdefghij", "risk-assessment-framework-doc", "skeleton key", "ask-me-anything",
    "the bearer of news", "xoxo", "AIza short",
])
def test_ordinary_text_is_left_alone(text):
    assert scrub_secret_values(text) == text
