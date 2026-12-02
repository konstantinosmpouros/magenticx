"""The URL rules for user-given MCP and OAuth addresses (plan 46 §8 layer 1, §11).

The table: scheme, ports, userinfo, query strings and fragments, IP literals
in every spelling (dotted, decimal, octal, hex, IPv6, IPv4-mapped), bare
service names, special-use suffixes and metadata names, IDN homographs, and
— through DNS — every private range, CGNAT ``100.64/10``, the metadata
address, ULA, and a name that resolves to one public and one private address.
Plus: the egress client never follows a redirect and refuses a non-443 port.
"""
from __future__ import annotations

import httpx
import pytest

import engine.agents.mcp_url_guard as guard
from core.security import mcp_egress
from core.settings import settings
from engine.agents.mcp_url_guard import McpUrlError, address_is_public, check_url, check_url_static


@pytest.mark.parametrize("url,code", [
    ("http://tools.example.com/mcp", "invalid_url"),
    ("ftp://tools.example.com/mcp", "invalid_url"),
    ("https://tools.example.com:8443/mcp", "address_not_allowed"),
    ("https://tools.example.com:80/mcp", "address_not_allowed"),
    ("https://user:pw@tools.example.com/mcp", "invalid_url"),
    ("https://user@tools.example.com/mcp", "invalid_url"),
    ("https://tools.example.com/mcp?key=sk-123", "invalid_url"),
    ("https://tools.example.com/mcp?", "invalid_url"),
    ("https://tools.example.com/mcp#frag", "invalid_url"),
    ("https://127.0.0.1/mcp", "address_not_allowed"),
    ("https://10.0.0.5/mcp", "address_not_allowed"),
    ("https://169.254.169.254/latest/meta-data", "address_not_allowed"),
    ("https://2130706433/mcp", "address_not_allowed"),           # decimal 127.0.0.1
    ("https://0177.0.0.1/mcp", "address_not_allowed"),           # octal
    ("https://0x7f.0.0.1/mcp", "address_not_allowed"),           # hex
    ("https://0x7f000001/mcp", "address_not_allowed"),
    ("https://[::1]/mcp", "address_not_allowed"),
    ("https://[::ffff:127.0.0.1]/mcp", "address_not_allowed"),   # IPv4-mapped
    ("https://[fd00::1]/mcp", "address_not_allowed"),
    ("https://chat_postgres/mcp", "address_not_allowed"),
    ("https://chat-postgres/mcp", "address_not_allowed"),
    ("https://redis/mcp", "address_not_allowed"),
    ("https://metadata/computeMetadata", "address_not_allowed"),
    ("https://metadata.google.internal/computeMetadata", "address_not_allowed"),
    ("https://dialogue_bridge.internal/x", "address_not_allowed"),
    ("https://printer.local/mcp", "address_not_allowed"),
    ("https://localhost/mcp", "address_not_allowed"),
    ("https://api.localhost/mcp", "address_not_allowed"),
    ("https://router.home.arpa/mcp", "address_not_allowed"),
    ("https://tools.example.123/mcp", "address_not_allowed"),
    ("https://pаypal.com/mcp", "invalid_url"),             # Cyrillic а in a Latin label
    ("https://exa mple.com/mcp", "invalid_url"),
    ("", "invalid_url"),
    ("https://" + "a" * 2100 + ".com/", "invalid_url"),
])
def test_static_rules_refuse(url, code):
    with pytest.raises(McpUrlError) as caught:
        check_url_static(url)
    assert caught.value.code == code
    # The message never echoes the URL (a user may paste a key into it).
    assert "sk-123" not in caught.value.message and "#frag" not in caught.value.message


@pytest.mark.parametrize("url,normalised", [
    ("https://tools.example.com/mcp", "https://tools.example.com/mcp"),
    ("https://Tools.Example.COM/mcp/", "https://tools.example.com/mcp/"),
    ("https://tools.example.com:443/mcp", "https://tools.example.com:443/mcp"),
    ("https://mcp.stripe.com", "https://mcp.stripe.com"),
    ("https://bücher.de/mcp", "https://xn--bcher-kva.de/mcp"),
])
def test_static_rules_accept_and_normalise(url, normalised):
    assert check_url_static(url).url == normalised


@pytest.mark.parametrize("address,public", [
    ("93.184.216.34", True),
    ("2606:2800:220:1:248:1893:25c8:1946", True),
    ("127.0.0.1", False),
    ("10.1.2.3", False),
    ("172.16.0.1", False),
    ("192.168.1.1", False),
    ("169.254.169.254", False),
    ("100.64.0.1", False),
    ("100.127.255.254", False),
    ("0.0.0.0", False),
    ("224.0.0.1", False),
    ("240.0.0.1", False),
    ("::1", False),
    ("fd00::1", False),
    ("fe80::1", False),
    ("::ffff:10.0.0.1", False),
    ("2002:0a00:0001::1", False),   # 6to4 of 10.0.0.1
    ("not-an-ip", False),
])
def test_address_is_public(address, public):
    assert address_is_public(address) is public


@pytest.mark.parametrize("answers", [
    ["10.0.0.7"],
    ["100.100.1.1"],                  # the tailnet (CGNAT)
    ["169.254.169.254"],
    ["93.184.216.34", "192.168.0.10"],  # one public, one private: refused
    ["fd12::1"],
])
async def test_a_name_resolving_to_a_non_public_address_is_refused(monkeypatch, answers):
    async def resolve(_host):
        return answers

    monkeypatch.setattr(guard, "resolve_host", resolve)
    with pytest.raises(McpUrlError) as caught:
        await check_url("https://rebind.example.com/mcp")
    assert caught.value.code == "address_not_allowed"


async def test_an_unresolvable_host_is_refused(monkeypatch):
    async def resolve(_host):
        raise OSError("nxdomain")

    monkeypatch.setattr(guard, "resolve_host", resolve)
    with pytest.raises(McpUrlError) as caught:
        await check_url("https://nowhere.example.com/mcp")
    assert caught.value.code == "address_not_allowed"


async def test_a_public_name_passes(monkeypatch):
    async def resolve(_host):
        return ["93.184.216.34"]

    monkeypatch.setattr(guard, "resolve_host", resolve)
    assert (await check_url("https://tools.example.com/mcp")).host == "tools.example.com"


# ---------------------------------------------------------------------------
# The egress client
# ---------------------------------------------------------------------------
def test_no_client_without_the_proxy(monkeypatch):
    monkeypatch.setattr(settings.mcp, "gateway_url", "")
    with pytest.raises(mcp_egress.McpEgressUnavailable):
        mcp_egress.mcp_http_client()


def test_the_client_goes_through_the_proxy_and_follows_no_redirect(monkeypatch):
    monkeypatch.setattr(settings.mcp, "gateway_url", "http://mcp_gateway:4750")
    client = mcp_egress.mcp_http_client()
    assert client.follow_redirects is False
    assert client._trust_env is False
    mounts = [str(pattern.pattern) for pattern in client._mounts]
    assert any("all://" in m for m in mounts)  # every scheme through the proxy transport


async def test_redirects_are_returned_not_followed_and_ports_refused(monkeypatch):
    calls: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(302, headers={"Location": "https://169.254.169.254/latest"})

    monkeypatch.setattr(settings.mcp, "gateway_url", "http://mcp_gateway:4750")
    mcp_egress.set_test_transport(httpx.MockTransport(handle))
    try:
        async with mcp_egress.mcp_http_client() as client:
            response = await client.get("https://tools.example.com/mcp")
            assert response.status_code == 302
            with pytest.raises(mcp_egress.McpEgressRefused):
                await client.get("https://tools.example.com:8443/mcp")
            with pytest.raises(mcp_egress.McpEgressRefused):
                await client.get("http://tools.example.com/mcp")
    finally:
        mcp_egress.set_test_transport(None)
    assert calls == ["https://tools.example.com/mcp"]


def test_the_test_transport_is_refused_in_production(monkeypatch):
    monkeypatch.setattr(settings.app, "env", "production")
    with pytest.raises(RuntimeError):
        mcp_egress.set_test_transport(httpx.MockTransport(lambda r: httpx.Response(200)))
