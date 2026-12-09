"""Per-service Postgres roles: the composes keep the bridge and agents off ``admin``.

The one-shot ``setup`` job (``magenticx/setup/``, step ``10_db_roles``) gives ``bridge_app``
``chat_db`` and ``agents_app`` ``agent_runtime``; the composes decide who
connects as whom, so they are pinned here:

* both stacks run ``setup`` with the admin password and the two role passwords;
* locally, the bridge and agents connect as their own role and wait for the job;
* on Dennis, the two role passwords are external Swarm secrets.

Read as text, like ``test_mcp_compose.py`` (no YAML parser in the bridge's env).
"""
from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
LOCAL = REPO_ROOT / "magenticx" / "docker-compose.yaml"
DENIS = REPO_ROOT / "magenticx" / "docker-compose-denis.yaml"


def _service(path: Path, name: str) -> str:
    """One top-level service block, comment lines dropped."""
    lines = path.read_text(encoding="utf-8").replace("\r\n", "\n").splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith(f"  {name}:"))
    block = [lines[start]]
    for line in lines[start + 1:]:
        # The next top-level key (2-space indent) or section (no indent) ends it.
        if line.strip() and not line.startswith("    ") and not line.lstrip().startswith("#"):
            break
        block.append(line)
    return "\n".join(line for line in block if not line.lstrip().startswith("#"))


def test_local_bridge_and_agents_use_their_own_roles() -> None:
    bridge = _service(LOCAL, "dialogue_bridge")
    agents = _service(LOCAL, "agents")
    assert "postgresql+asyncpg://bridge_app:" in bridge and "/chat_db" in bridge
    assert "postgresql://agents_app:" in agents and "/agent_runtime" in agents
    for block in (bridge, agents):
        assert "admin:" not in block
        assert "setup:\n        condition: service_completed_successfully" in block


def test_local_setup_job_has_every_password() -> None:
    job = _service(LOCAL, "setup")
    for var in ("POSTGRES_PASSWORD=", "BRIDGE_DB_PASSWORD=", "AGENTS_DB_PASSWORD=", "PGUSER=admin"):
        assert var in job
    assert 'restart: "no"' in job


def test_denis_setup_job_reads_secrets_over_verified_tls() -> None:
    job = _service(DENIS, "setup")
    assert "ghcr.io/konstantinosmpouros/magenticx_setup:v" in job
    for line in (
        "PGSSLMODE=verify-full",
        "POSTGRES_PASSWORD_FILE=/run/secrets/postgres_password",
        "BRIDGE_DB_PASSWORD_FILE=/run/secrets/bridge_db_password",
        "AGENTS_DB_PASSWORD_FILE=/run/secrets/agents_db_password",
        "condition: on-failure",
    ):
        assert line in job
    secrets = DENIS.read_text(encoding="utf-8").replace("\r\n", "\n")
    assert "name: magenticx_bridge_db_password" in secrets
    assert "name: magenticx_agents_db_password" in secrets


def test_denis_bridge_and_agents_use_their_own_roles_never_admin() -> None:
    bridge = _service(DENIS, "dialogue_bridge")
    agents = _service(DENIS, "agents")
    assert "postgresql+asyncpg://bridge_app@chat_postgres:5432/chat_db" in bridge
    assert "DATABASE_PASSWORD_FILE=/run/secrets/bridge_db_password" in bridge
    assert "postgresql://agents_app@chat_postgres:5432/agent_runtime" in agents
    assert "AGENT_RUNTIME_DATABASE_PASSWORD_FILE=/run/secrets/agents_db_password" in agents
    # The admin password stays with chat_postgres and the setup job only.
    for block in (bridge, agents):
        assert "admin@" not in block
        assert "postgres_password" not in block
