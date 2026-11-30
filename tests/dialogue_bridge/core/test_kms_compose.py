"""Plan 48: the Dennis compose must keep every encryption key behind OCI KMS.

Settings can't refuse the dev file backend by environment in agents and
rag_service (``APP_ENV`` is unset there in production), so the compose itself is
the guard: every service that unwraps a key pins ``KMS_BACKEND=oci``, names the
KMS key for each wrapped value, and mounts only its own principal's API key.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE = REPO_ROOT / "magenticx" / "docker-compose-denis.yaml"

# Which principal's API key each service may hold, and the wrapped values it reads.
SERVICES = {
    "dialogue_bridge": ("oci_signer_key", ("SESSION_TOKEN_SECRET", "LOG_REDACTION_SECRET")),
    "agents": ("agents_oci_key", ("ASYNC_TASKS_LAUNCH_SECRET", "LOG_REDACTION_SECRET", "LANGGRAPH_AES_KEY")),
    "rag_service": ("rag_oci_key", ("LOG_REDACTION_SECRET",)),
}
ALL_OCI_KEYS = {"oci_signer_key", "agents_oci_key", "rag_oci_key"}


def _services() -> dict[str, str]:
    """Each top-level service block of the Dennis compose, as text."""
    text = COMPOSE.read_text(encoding="utf-8")
    body = text[text.index("services:\n") : text.index("\nnetworks:\n")]
    # A service header may carry a trailing comment (`  agents: # 8002`).
    parts = re.split(r"\n  ([a-z_]+):[^\n]*\n", body)
    return dict(zip(parts[1::2], parts[2::2]))


@pytest.mark.parametrize("service", sorted(SERVICES))
def test_every_key_unwrapping_service_pins_the_oci_backend(service):
    block = _services()[service]
    assert "- KMS_BACKEND=oci" in block
    assert "KMS_BACKEND=file" not in block
    assert "KMS_DEV_KEY" not in block


@pytest.mark.parametrize("service", sorted(SERVICES))
def test_every_wrapped_value_names_its_kms_key(service):
    block = _services()[service]
    for name in SERVICES[service][1]:
        assert f"- {name}_WRAPPED=" in block
        assert f"- {name}_KMS_KEY_ID=ocid1.key." in block


@pytest.mark.parametrize("service", sorted(SERVICES))
def test_each_service_mounts_only_its_own_principal_key(service):
    block = _services()[service]
    own, _ = SERVICES[service]
    secrets_list = block.split("\n    secrets:\n", 1)[1]
    assert f"      - {own}\n" in secrets_list + "\n"
    for other in ALL_OCI_KEYS - {own}:
        assert f"      - {other}\n" not in secrets_list + "\n"


RETIRED_SECRETS = ("session_token_secret", "parked_token_key", "agent_runtime_aes_key", "log_redaction_secret")
RETIRED_ENV = ("SESSION_TOKEN_SECRET_FILE", "PARKED_TOKEN_KEY", "LANGGRAPH_AES_KEY_FILE", "LOG_REDACTION_SECRET_FILE")


@pytest.mark.parametrize("name", RETIRED_SECRETS)
def test_no_service_mounts_a_retired_plaintext_key(name):
    # Release R2: these keys exist only as KMS ciphertext now. Mounting the old
    # Swarm secret again would bring a plaintext copy back onto Dennis, and the
    # deploy would fail once the secret is deleted from Portainer.
    text = COMPOSE.read_text(encoding="utf-8")
    assert f"      - {name}\n" not in text
    assert f"name: magenticx_{name}\n" not in text


@pytest.mark.parametrize("env", RETIRED_ENV)
def test_no_service_reads_a_retired_plaintext_key(env):
    text = COMPOSE.read_text(encoding="utf-8")
    assert f"- {env}" not in text


def test_the_parked_tokens_use_the_bridge_key():
    block = _services()["dialogue_bridge"]
    assert "- PARKED_TOKEN_KMS_KEY_ID=ocid1.key." in block
