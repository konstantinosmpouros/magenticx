"""Secrets never reach the rag service's logs (plan 46 §4.2 layer 9).

Every service's ``core/logging/redaction.py`` carries the same rules: the
plan's credential field names are redacted whatever their value, and
credentials recognised by their shape are masked inside any logged string.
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
def redaction(rag_service):
    return importlib.import_module("core.logging.redaction")


@pytest.mark.parametrize("field", [
    "api_key", "API-Key", "x-api-key", "tavilyApiKey", "authorization", "x-provider-credentials",
    "authorization_token", "custom_header_value", "variables",
])
def test_credential_field_names_are_redacted(redaction, field):
    assert redaction.sanitize_for_logging({field: "plain-looking-value"}) == {field: "[REDACTED]"}


@pytest.mark.parametrize("key", KEYS)
def test_credential_shapes_are_masked_inside_any_string(redaction, key):
    logged = redaction.sanitize_for_logging({"error": f"embedding call failed: {key} rejected"})
    assert key not in logged["error"] and "[REDACTED]" in logged["error"]


def test_bearer_tokens_are_masked(redaction):
    assert redaction.scrub_secret_values("Authorization: Bearer abc.def.ghi-123") == "Authorization: Bearer [REDACTED]"


@pytest.mark.parametrize("text", ["task-1234567890abcdefghij", "risk-assessment-framework-doc", "the bearer of news"])
def test_ordinary_text_is_left_alone(redaction, text):
    assert redaction.scrub_secret_values(text) == text
