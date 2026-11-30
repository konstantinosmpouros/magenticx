"""Plan 48 K3 in agents: the wrapped keys reach the code that uses them.

* settings: ``<NAME>_WRAPPED`` wins over the plaintext file/env for the
  agent_runtime AES key (utf8), the launch key (hex) and the redaction key (hex);
* the checkpointer: the key goes to ``EncryptedSerializer`` directly (never via
  ``os.environ``), and blobs written the old way still decrypt;
* the launch token: signed only with the explicit key, the derived key still
  verifies during the cut-over window;
* the one-shot ``kms_wrap_existing`` on the file backend.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import importlib
import os
from types import SimpleNamespace

import pytest
from langgraph.checkpoint.serde.encrypted import EncryptedSerializer
from pydantic import SecretStr

DEV_KEY = bytes(range(32))
KEY_ID = "ocid1.key.oc1..agentruntime"
# What the agent_runtime key looks like today: a 32-character string whose
# UTF-8 bytes are the AES key.
AES_KEY = "Zx9-Qp2_Lm7!Rt4@Wv8#Yb1$Nc6%Hd3^"
_ENV = (
    "KMS_BACKEND", "KMS_DEV_KEY", "KMS_DEV_KEY_FILE",
    "LANGGRAPH_AES_KEY", "LANGGRAPH_AES_KEY_FILE", "LANGGRAPH_AES_KEY_WRAPPED",
    "LANGGRAPH_AES_KEY_KMS_KEY_ID",
    "LOG_REDACTION_SECRET", "LOG_REDACTION_SECRET_FILE", "LOG_REDACTION_SECRET_WRAPPED",
    "LOG_REDACTION_SECRET_KMS_KEY_ID", "SESSION_TOKEN_SECRET", "SESSION_TOKEN_SECRET_FILE",
    "ASYNC_TASKS_LAUNCH_SECRET", "ASYNC_TASKS_LAUNCH_SECRET_FILE",
    "ASYNC_TASKS_LAUNCH_SECRET_WRAPPED", "ASYNC_TASKS_LAUNCH_SECRET_KMS_KEY_ID",
    "ASYNC_TASKS_LAUNCH_ACCEPT_LEGACY",
)


@pytest.fixture
def env(agents_service, monkeypatch):
    """Clean key env on the file KMS backend, plus the modules under test."""
    for name in _ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("KMS_BACKEND", "file")
    monkeypatch.setenv("KMS_DEV_KEY", base64.b64encode(DEV_KEY).decode())
    kms = importlib.import_module("core.security.kms")
    get_key_provider = kms.get_key_provider
    get_key_provider.cache_clear()
    monkeypatch.setattr(kms, "_sleep", lambda _s: None)

    def wrap(plaintext: bytes, purpose: str) -> str:
        return kms.get_key_provider().encrypt(key_id=KEY_ID, plaintext=plaintext, purpose=purpose)

    yield SimpleNamespace(
        kms=kms,
        wrap=wrap,
        settings_module=agents_service.settings_module,
        settings=agents_service.settings_module.settings,
        bootstrap=importlib.import_module("harness.checkpointer.bootstrap"),
        cipher=importlib.import_module("harness.conversation_files.cipher"),
        token=importlib.import_module("harness.async_tasks.token"),
        one_shot=importlib.import_module("core.security.kms_wrap_existing"),
    )
    get_key_provider.cache_clear()


# ---------------------------------------------------------------------------
# Settings: wrapped wins
# ---------------------------------------------------------------------------
def test_wrapped_aes_key_wins_and_round_trips_the_string(env, monkeypatch):
    monkeypatch.setenv("LANGGRAPH_AES_KEY", "a-different-plaintext-key-32chr!")
    monkeypatch.setenv("LANGGRAPH_AES_KEY_WRAPPED", env.wrap(AES_KEY.encode("utf-8"), "agent_runtime_aes_key"))
    monkeypatch.setenv("LANGGRAPH_AES_KEY_KMS_KEY_ID", KEY_ID)
    cfg = env.settings_module.CheckpointerSettings()
    assert cfg.aes_key.get_secret_value() == AES_KEY
    # The key never shows in a repr or a dump.
    assert AES_KEY not in repr(cfg) and AES_KEY not in str(cfg.model_dump())


def test_plaintext_aes_key_path_is_unchanged(env, monkeypatch, tmp_path):
    key_file = tmp_path / "agent_runtime_aes_key"
    key_file.write_text(AES_KEY + "\n")
    monkeypatch.setenv("LANGGRAPH_AES_KEY_FILE", str(key_file))
    assert env.settings_module.CheckpointerSettings().aes_key.get_secret_value() == AES_KEY
    monkeypatch.delenv("LANGGRAPH_AES_KEY_FILE")
    assert env.settings_module.CheckpointerSettings().aes_key.get_secret_value() == ""


def test_aes_key_wrapped_for_another_purpose_stops_boot(env, monkeypatch):
    monkeypatch.setenv("LANGGRAPH_AES_KEY_WRAPPED", env.wrap(AES_KEY.encode("utf-8"), "log_redaction_key"))
    monkeypatch.setenv("LANGGRAPH_AES_KEY_KMS_KEY_ID", KEY_ID)
    with pytest.raises(env.kms.KmsRefusedError):
        env.settings_module.CheckpointerSettings()


def test_wrapped_redaction_key_wins_as_hex(env, monkeypatch):
    raw = bytes(range(50, 82))
    monkeypatch.setenv("LOG_REDACTION_SECRET", "plaintext-redaction-key")
    monkeypatch.setenv("LOG_REDACTION_SECRET_WRAPPED", env.wrap(raw, "log_redaction_key"))
    monkeypatch.setenv("LOG_REDACTION_SECRET_KMS_KEY_ID", KEY_ID)
    assert env.settings_module.LoggingSettings().redaction_secret.get_secret_value() == raw.hex()


def test_redaction_fallback_chain_is_unchanged(env, monkeypatch):
    monkeypatch.setenv("SESSION_TOKEN_SECRET", "session-fallback")
    assert env.settings_module.LoggingSettings().redaction_secret.get_secret_value() == "session-fallback"
    monkeypatch.setenv("LOG_REDACTION_SECRET", "plain-redaction")
    assert env.settings_module.LoggingSettings().redaction_secret.get_secret_value() == "plain-redaction"


def test_wrapped_launch_key_wins_as_hex(env, monkeypatch):
    raw = bytes(range(200, 232))
    monkeypatch.setenv("ASYNC_TASKS_LAUNCH_SECRET", "plaintext-launch")
    monkeypatch.setenv("ASYNC_TASKS_LAUNCH_SECRET_WRAPPED", env.wrap(raw, "async_launch_key"))
    monkeypatch.setenv("ASYNC_TASKS_LAUNCH_SECRET_KMS_KEY_ID", KEY_ID)
    cfg = env.settings_module.AsyncTasksSettings()
    assert cfg.launch_secret.get_secret_value() == raw.hex()
    assert cfg.accept_legacy_launch_key is True


def test_legacy_launch_window_can_be_closed(env, monkeypatch):
    monkeypatch.setenv("ASYNC_TASKS_LAUNCH_ACCEPT_LEGACY", "false")
    assert env.settings_module.AsyncTasksSettings().accept_legacy_launch_key is False


def test_wrapped_key_without_a_provider_stops_boot(env, monkeypatch):
    monkeypatch.setenv("ASYNC_TASKS_LAUNCH_SECRET_WRAPPED", env.wrap(b"k" * 32, "async_launch_key"))
    monkeypatch.setenv("ASYNC_TASKS_LAUNCH_SECRET_KMS_KEY_ID", KEY_ID)
    env.kms.get_key_provider.cache_clear()
    monkeypatch.delenv("KMS_BACKEND")
    with pytest.raises(env.kms.KmsConfigError):
        env.settings_module.AsyncTasksSettings()


# ---------------------------------------------------------------------------
# Checkpointer + conversation files: same key, old blobs still decrypt
# ---------------------------------------------------------------------------
def _old_way_serde(monkeypatch, key: str) -> EncryptedSerializer:
    """How bootstrap built the serializer before plan 48: via the env var."""
    monkeypatch.setenv("LANGGRAPH_AES_KEY", key)
    serde = EncryptedSerializer.from_pycryptodome_aes()
    monkeypatch.delenv("LANGGRAPH_AES_KEY")
    return serde


def test_checkpoint_written_the_old_way_reads_the_new_way(env, monkeypatch):
    checkpoint = {"v": 1, "channel_values": {"messages": ["hello", "world"]}, "n": 42}
    old_blob = _old_way_serde(monkeypatch, AES_KEY).dumps_typed(checkpoint)
    assert old_blob[0].endswith("+aes")

    monkeypatch.setenv("LANGGRAPH_AES_KEY_WRAPPED", env.wrap(AES_KEY.encode("utf-8"), "agent_runtime_aes_key"))
    monkeypatch.setenv("LANGGRAPH_AES_KEY_KMS_KEY_ID", KEY_ID)
    unwrapped = env.settings_module.CheckpointerSettings().aes_key.get_secret_value()
    new_serde = env.bootstrap.build_checkpoint_serde(unwrapped)
    assert new_serde.loads_typed(old_blob) == checkpoint
    # And the other way round: an old reader opens what the new one writes.
    new_blob = new_serde.dumps_typed(checkpoint)
    assert _old_way_serde(monkeypatch, AES_KEY).loads_typed(new_blob) == checkpoint


def test_checkpoint_serde_key_checks(env):
    assert env.bootstrap.build_checkpoint_serde("") is None
    with pytest.raises(ValueError, match="16, 24, or 32"):
        env.bootstrap.build_checkpoint_serde("too-short")


def test_conversation_file_written_the_old_way_reads_with_the_wrapped_key(env, monkeypatch):
    env.settings.checkpointer.aes_key = SecretStr(AES_KEY)
    env.cipher.get_file_cipher.cache_clear()
    name, stored = env.cipher.get_file_cipher().encrypt(b"file bytes")
    assert name != env.cipher.PLAINTEXT

    monkeypatch.setenv("LANGGRAPH_AES_KEY_WRAPPED", env.wrap(AES_KEY.encode("utf-8"), "agent_runtime_aes_key"))
    monkeypatch.setenv("LANGGRAPH_AES_KEY_KMS_KEY_ID", KEY_ID)
    env.settings.checkpointer.aes_key = env.settings_module.CheckpointerSettings().aes_key
    env.cipher.get_file_cipher.cache_clear()
    assert env.cipher.get_file_cipher().decrypt(name, stored) == b"file bytes"


class _FakePool:
    def __init__(self, **_kwargs):
        pass

    @staticmethod
    async def check_connection(_conn):
        return None

    async def open(self):
        return None

    async def wait(self):
        return None


class _FakeSaver:
    def __init__(self, pool, serde=None):
        self.pool = pool
        self.serde = serde


async def test_bootstrap_keeps_the_key_out_of_the_environment(env, monkeypatch):
    monkeypatch.delenv("LANGGRAPH_AES_KEY", raising=False)
    cfg = env.settings.checkpointer
    cfg.aes_key = SecretStr(AES_KEY)
    cfg.setup_on_startup = False

    async def no_database(_conninfo):
        return None

    installed = {}
    monkeypatch.setattr(env.bootstrap, "_ensure_checkpointer_database", no_database)
    monkeypatch.setattr(env.bootstrap, "AsyncConnectionPool", _FakePool)
    monkeypatch.setattr(env.bootstrap, "AsyncPostgresSaver", _FakeSaver)
    monkeypatch.setattr(env.bootstrap, "set_memory_pool", lambda _pool: None)
    monkeypatch.setattr(env.bootstrap, "set_checkpointer", lambda saver: installed.setdefault("saver", saver))

    app = SimpleNamespace(state=SimpleNamespace())
    await env.bootstrap.init_durable_checkpointer(app)

    assert "LANGGRAPH_AES_KEY" not in os.environ
    assert all(AES_KEY not in value for value in os.environ.values())
    serde = installed["saver"].serde
    assert isinstance(serde, EncryptedSerializer)
    old_blob = _old_way_serde(monkeypatch, AES_KEY).dumps_typed({"x": 1})
    assert serde.loads_typed(old_blob) == {"x": 1}


# ---------------------------------------------------------------------------
# Launch token: the cut-over window
# ---------------------------------------------------------------------------
def _mint(token, **overrides):
    claims = dict(
        user_id="u1", conversation_id="c1", root_run_id="r1", branch_thread_id="b1",
        caller_task_id=None, caller_depth=0, caller_path=[], agent_slug="omni",
        definition_version="v1", context=token.InheritedContext(),
    )
    claims.update(overrides)
    return token.mint_launch_token(**claims)


def _derived_signature(settings, body: str) -> str:
    base = settings.proxy.internal_service_secret.get_secret_value().encode("utf-8")
    key = hmac.new(base, b"magenticx/async-task-launch/v1", hashlib.sha256).digest()
    sig = hmac.new(key, body.encode("ascii"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(sig).rstrip(b"=").decode("ascii")


def test_without_an_explicit_key_the_derived_key_signs_and_verifies(env):
    env.settings.async_tasks.launch_secret = SecretStr("")
    token = _mint(env.token)
    body, signature = token.split(".")
    assert signature == _derived_signature(env.settings, body)
    assert env.token.verify_launch_token(token).user_id == "u1"


def test_explicit_key_signs_and_the_legacy_key_verifies_in_the_window(env):
    env.settings.async_tasks.launch_secret = SecretStr("")
    legacy_token = _mint(env.token)

    env.settings.async_tasks.launch_secret = SecretStr(bytes(range(32)).hex())
    env.settings.async_tasks.accept_legacy_launch_key = True
    new_token = _mint(env.token)
    body, signature = new_token.split(".")
    assert signature != _derived_signature(env.settings, body)  # signed with the new key only
    assert env.token.verify_launch_token(new_token).user_id == "u1"
    assert env.token.verify_launch_token(legacy_token).user_id == "u1"

    # Window closed (R2): the legacy token is refused, the new one still works.
    env.settings.async_tasks.accept_legacy_launch_key = False
    with pytest.raises(env.token.LaunchTokenError, match="bad signature"):
        env.token.verify_launch_token(legacy_token)
    assert env.token.verify_launch_token(new_token).user_id == "u1"


def test_a_token_from_another_explicit_key_is_refused(env):
    env.settings.async_tasks.launch_secret = SecretStr("aa" * 32)
    foreign = _mint(env.token)
    env.settings.async_tasks.launch_secret = SecretStr("bb" * 32)
    with pytest.raises(env.token.LaunchTokenError, match="bad signature"):
        env.token.verify_launch_token(foreign)


# ---------------------------------------------------------------------------
# The one-shot wrap (file backend)
# ---------------------------------------------------------------------------
def test_one_shot_wraps_the_plaintext_key(env, monkeypatch, tmp_path, capsys):
    key_file = tmp_path / "agent_runtime_aes_key"
    key_file.write_text(AES_KEY + "\n")
    monkeypatch.setenv("LANGGRAPH_AES_KEY_FILE", str(key_file))
    monkeypatch.setenv("LANGGRAPH_AES_KEY_KMS_KEY_ID", KEY_ID)
    # A stale wrapped value is ignored: the one-shot reads the plaintext path.
    monkeypatch.setenv("LANGGRAPH_AES_KEY_WRAPPED", "c3RhbGU=")

    assert env.one_shot.main() == 0
    out, err = capsys.readouterr()
    assert err == ""
    ciphertext = out.strip()
    assert out == f"{ciphertext}\n" and AES_KEY not in out
    base64.b64decode(ciphertext, validate=True)

    # The output, used as LANGGRAPH_AES_KEY_WRAPPED, boots to the same key.
    monkeypatch.delenv("LANGGRAPH_AES_KEY_FILE")
    monkeypatch.setenv("LANGGRAPH_AES_KEY_WRAPPED", ciphertext)
    assert env.settings_module.CheckpointerSettings().aes_key.get_secret_value() == AES_KEY


@pytest.mark.parametrize(
    ("key", "key_id", "expected"),
    [
        ("", KEY_ID, "No plaintext"),
        ("short", KEY_ID, "16, 24, or 32"),
        (AES_KEY, "", "KMS_KEY_ID"),
    ],
)
def test_one_shot_errors_go_to_stderr(env, monkeypatch, capsys, key, key_id, expected):
    if key:
        monkeypatch.setenv("LANGGRAPH_AES_KEY", key)
    if key_id:
        monkeypatch.setenv("LANGGRAPH_AES_KEY_KMS_KEY_ID", key_id)
    assert env.one_shot.main() == 1
    out, err = capsys.readouterr()
    assert out == ""
    assert expected in err
    assert AES_KEY not in err


def test_one_shot_refuses_a_round_trip_mismatch(env, monkeypatch, capsys):
    class _LyingProvider:
        def encrypt(self, *, key_id, plaintext, purpose):
            return "Y2lwaGVy"

        def decrypt(self, *, key_id, ciphertext_b64, purpose):
            return b"x" * 32

    monkeypatch.setattr(env.one_shot, "get_key_provider", lambda: _LyingProvider())
    monkeypatch.setenv("LANGGRAPH_AES_KEY", AES_KEY)
    monkeypatch.setenv("LANGGRAPH_AES_KEY_KMS_KEY_ID", KEY_ID)
    assert env.one_shot.main() == 1
    out, err = capsys.readouterr()
    assert out == "" and "did not decrypt back" in err


def test_one_shot_reports_kms_refusal(env, monkeypatch, capsys):
    class _RefusingProvider:
        def encrypt(self, *, key_id, plaintext, purpose):
            raise env.kms.KmsRefusedError("OCI KMS encrypt was refused with status 404 (NotAuthorizedOrNotFound).")

    monkeypatch.setattr(env.one_shot, "get_key_provider", lambda: _RefusingProvider())
    monkeypatch.setenv("LANGGRAPH_AES_KEY", AES_KEY)
    monkeypatch.setenv("LANGGRAPH_AES_KEY_KMS_KEY_ID", KEY_ID)
    assert env.one_shot.main() == 1
    out, err = capsys.readouterr()
    assert out == "" and "404" in err and AES_KEY not in err
