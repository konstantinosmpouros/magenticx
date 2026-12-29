"""Plan 46: the networks around ``mcp_gateway``, the stack's MCP egress proxy.

Every MCP connection (the agents' sessions, the bridge's test and OAuth calls)
must leave through the proxy, which alone refuses internal destinations. The
composes are what make that true, so they are pinned here for both stacks:

* ``mcp_gateway`` is on ``mcp_net`` and ``mcp_egress_net`` and nothing else
  (never ``backend``: a compromised proxy reaches no datastore);
* ``mcp_egress_net`` is the proxy's alone, and ``mcp_net`` has no route out;
* ``mcp_servers``, the platform's own MCP servers, is on ``mcp_net`` alone: it
  sees users' mail, so its one way out is the proxy too;
* ``agents`` and ``dialogue_bridge`` reach it on ``mcp_net`` with
  ``MCP_GATEWAY_URL`` pointing at it;
* the retired Docker MCP Gateway's overlay is gone, and the platform holds no
  MCP server key (no Tavily key or URL: every server is the user's own).

The bridge's test environment has no YAML parser, so the composes are read as
text, the way ``test_kms_compose.py`` reads them.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSES = {
    "local": REPO_ROOT / "magenticx" / "docker-compose.yaml",
    "denis": REPO_ROOT / "magenticx" / "docker-compose-denis.yaml",
}
PROXY_URL = "http://mcp_gateway:4750"


def _text(which: str) -> str:
    """The compose without comment lines, LF line endings."""
    raw = COMPOSES[which].read_text(encoding="utf-8").replace("\r\n", "\n")
    return "\n".join(line for line in raw.splitlines() if not line.lstrip().startswith("#")) + "\n"


def _section(which: str, name: str) -> str:
    """One top-level section (``services:``, ``networks:``, ``secrets:``) as text."""
    text = _text(which)
    match = re.search(rf"(?m)^{name}:\n(.*?)(?=^[a-z]|\Z)", text, re.DOTALL)
    return match.group(1) if match else ""


def _entries(section: str) -> dict[str, str]:
    """``name -> body`` of each two-space-indented key in a section."""
    parts = re.split(r"(?m)^  ([a-z_]+):[^\n]*\n", section)
    return dict(zip(parts[1::2], parts[2::2]))


def _items(block: str, key: str) -> list[str]:
    """The ``- item`` lines directly under ``    <key>:`` in a service block."""
    match = re.search(rf"(?m)^    {key}:[ ]*\n((?:      - [^\n]*\n)+)", block)
    if not match:
        return []
    return [line.strip()[2:].strip() for line in match.group(1).splitlines()]


def _services(which: str) -> dict[str, str]:
    return _entries(_section(which, "services"))


def _networks_of(block: str) -> set[str]:
    return set(_items(block, "networks"))


def _env_of(block: str) -> dict[str, str]:
    return dict(item.split("=", 1) for item in _items(block, "environment") if "=" in item)


@pytest.mark.parametrize("which", sorted(COMPOSES))
def test_the_proxy_is_on_its_two_networks_only(which):
    assert _networks_of(_services(which)["mcp_gateway"]) == {"mcp_net", "mcp_egress_net"}


@pytest.mark.parametrize("which", sorted(COMPOSES))
def test_nothing_else_has_the_proxys_route_out(which):
    on_egress = {name for name, block in _services(which).items() if "mcp_egress_net" in _networks_of(block)}
    assert on_egress == {"mcp_gateway"}


@pytest.mark.parametrize("which", sorted(COMPOSES))
def test_mcp_net_is_internal_and_holds_only_the_proxy_and_its_clients(which):
    assert "internal: true" in _entries(_section(which, "networks"))["mcp_net"]
    members = {name for name, block in _services(which).items() if "mcp_net" in _networks_of(block)}
    assert members == {"agents", "dialogue_bridge", "mcp_gateway", "mcp_servers"}


@pytest.mark.parametrize("which", sorted(COMPOSES))
def test_our_own_servers_have_no_route_out_and_hold_nothing(which):
    block = _services(which)["mcp_servers"]
    assert _networks_of(block) == {"mcp_net"}
    assert re.search(r"(?m)^    read_only: true$", block)
    assert _items(block, "cap_drop") == ["ALL"]
    assert "no-new-privileges:true" in _items(block, "security_opt")
    # Each request brings the user's own token; there is nothing here to steal.
    assert not re.search(r"(?m)^    (secrets|environment|ports):", block)
    assert "source:" not in block and "/opt/" not in block


def test_our_own_servers_go_out_through_the_proxy():
    dockerfile = (REPO_ROOT / "magenticx/mcp_gateway/servers/Dockerfile").read_text(encoding="utf-8")
    assert f"HTTPS_PROXY={PROXY_URL}" in dockerfile and "NODE_USE_ENV_PROXY=1" in dockerfile


@pytest.mark.parametrize("which", sorted(COMPOSES))
@pytest.mark.parametrize("client", ["agents", "dialogue_bridge"])
def test_the_mcp_clients_point_at_the_proxy(which, client):
    assert _env_of(_services(which)[client])["MCP_GATEWAY_URL"] == PROXY_URL


def test_the_proxy_is_hardened_on_dennis():
    block = _services("denis")["mcp_gateway"]
    assert re.search(r"(?m)^    image: ghcr\.io/konstantinosmpouros/magenticx_mcp_gateway:v\d+\.\d+\.\d+$", block)
    assert re.search(r"(?m)^    read_only: true$", block)
    assert _items(block, "cap_drop") == ["ALL"]
    assert "no-new-privileges:true" in _items(block, "security_opt")
    assert re.search(r"(?m)^          memory: \d+M$", block)
    assert "failure_action: rollback" in block
    assert re.search(r"(?m)^    healthcheck:$", block)
    # It holds nothing secret, nothing on disk, and needs no settings.
    assert not re.search(r"(?m)^    (secrets|volumes|environment):", block)


def test_the_retired_gateway_overlay_is_gone():
    assert "mcp_gateway" not in _entries(_section("denis", "networks"))
    for name, block in _services("denis").items():
        assert "mcp_gateway" not in _networks_of(block), name
    for which in COMPOSES:
        assert "8005/sse" not in _text(which)


def test_the_local_mcp_net_is_not_the_old_shared_one():
    # The retired sibling joined an external network literally named `mcp_net`;
    # ours is project-scoped so it never can.
    assert "name:" not in _entries(_section("local", "networks"))["mcp_net"]


@pytest.mark.parametrize("which", sorted(COMPOSES))
def test_the_platform_holds_no_mcp_server_key(which):
    assert "tavily" not in _text(which).lower()
    assert "tavily_api_key" not in _entries(_section(which, "secrets"))
