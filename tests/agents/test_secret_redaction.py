"""Secrets never reach the agents service's logs or traces (plan 46 §4.2 layer 9).

The agents receive per-run MCP credentials (the access bundle), so their copy of
``core/logging/redaction.py`` carries the same rules as the bridge's: the
plan's credential field names are redacted whatever their value — and
``is_sensitive_key`` also drives the Langfuse trace mask — and credentials
recognised by their shape are masked inside any logged string.
"""
from __future__ import annotations

import importlib

import pytest

KEYS = (
    "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123",
    "sk-ant-api03-AbCdEfGhIjKlMnOp_qrstuv",
    "AIzaSyA1b2C3d4E5f6G7h8I9j0KlMnOpQrStUv",
    "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
    "xoxb-1234567890-abcdefghijkl",
    "tvly-dev-AbCdEfGhIjKlMnOpQrSt",
)


@pytest.fixture
def redaction(agents_service):
    return importlib.import_module("core.logging.redaction")


@pytest.mark.parametrize("field", [
    "api_key", "API-Key", "x-api-key", "tavilyApiKey", "authorization", "x-provider-credentials",
    "authorization_token", "custom_header_value", "variables",
])
def test_credential_field_names_are_redacted(redaction, field):
    assert redaction.is_sensitive_key(field)
    assert redaction.sanitize_for_logging({field: "plain-looking-value"}) == {field: "[REDACTED]"}


@pytest.mark.parametrize("key", KEYS)
def test_credential_shapes_are_masked_inside_any_string(redaction, key):
    logged = redaction.sanitize_for_logging({"error": f"MCP session failed: {key} rejected"})
    assert key not in logged["error"] and "[REDACTED]" in logged["error"]


def test_bearer_tokens_are_masked(redaction):
    assert redaction.scrub_secret_values("Authorization: Bearer abc.def.ghi-123") == "Authorization: Bearer [REDACTED]"


@pytest.mark.parametrize("text", ["task-1234567890abcdefghij", "risk-assessment-framework-doc", "the bearer of news"])
def test_ordinary_text_is_left_alone(redaction, text):
    assert redaction.scrub_secret_values(text) == text
