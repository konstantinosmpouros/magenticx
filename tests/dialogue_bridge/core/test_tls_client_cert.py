"""The bridge's internal TLS presents its client certificate (mTLS to agents).

Pinned with a real handshake against a local server that requires a client
certificate, as agents does on Dennis (``--ssl-cert-reqs CERT_REQUIRED``):
asserting what the helper returns was not enough. httpx 0.28 silently dropped
a ``cert=`` tuple next to a ``verify`` path, the helper still returned the
pair, and every bridge -> agents call failed in production with "Server
disconnected without sending a response".
"""
from __future__ import annotations

import asyncio
import datetime as dt
import ipaddress
import ssl

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from pydantic import SecretStr

import core.security.tls as tls
from core.settings import settings


def _name(common_name: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])


def _issue(subject: str, issuer_key, issuer_name: x509.Name, *, ca: bool = False, usage=None):
    """A key and a certificate for `subject`, signed by the issuer (self-signed when it is its own)."""
    key = ec.generate_private_key(ec.SECP256R1())
    now = dt.datetime.now(dt.timezone.utc)
    builder = (
        x509.CertificateBuilder()
        .subject_name(_name(subject))
        .issuer_name(issuer_name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
    )
    if ca:
        builder = builder.add_extension(
            x509.KeyUsage(
                digital_signature=True, content_commitment=False, key_encipherment=False, data_encipherment=False,
                key_agreement=False, key_cert_sign=True, crl_sign=True, encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
    else:
        builder = builder.add_extension(
            x509.SubjectAlternativeName([x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
            critical=False,
        ).add_extension(x509.ExtendedKeyUsage([usage]), critical=False)
    cert = builder.sign(issuer_key or key, hashes.SHA256())
    return key, cert


def _write(path, key, cert):
    path.with_suffix(".crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    if key is not None:
        path.with_suffix(".key").write_bytes(
            key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
        )


@pytest.fixture
def pki(tmp_path):
    """An internal CA, a server certificate for localhost and a client certificate, on disk."""
    ca_key, ca_cert = _issue("test-internal-ca", None, _name("test-internal-ca"), ca=True)
    server_key, server_cert = _issue("agents", ca_key, ca_cert.subject, usage=ExtendedKeyUsageOID.SERVER_AUTH)
    client_key, client_cert = _issue("dialogue_bridge", ca_key, ca_cert.subject, usage=ExtendedKeyUsageOID.CLIENT_AUTH)
    _write(tmp_path / "ca", None, ca_cert)
    _write(tmp_path / "server", server_key, server_cert)
    _write(tmp_path / "client", client_key, client_cert)
    return tmp_path


@pytest.fixture
async def mtls_server(pki):
    """A local HTTPS server that, like agents, refuses a caller without a CA-signed client certificate."""
    ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH, cafile=str(pki / "ca.crt"))
    ctx.load_cert_chain(str(pki / "server.crt"), str(pki / "server.key"))
    ctx.verify_mode = ssl.CERT_REQUIRED

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        try:
            await reader.readuntil(b"\r\n\r\n")
            writer.write(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok")
            await writer.drain()
        except (ssl.SSLError, ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0, ssl=ctx)
    port = server.sockets[0].getsockname()[1]
    yield f"https://localhost:{port}/health"
    server.close()
    await server.wait_closed()


def _configure(monkeypatch, pki, *, client_cert: bool):
    monkeypatch.setattr(settings.tls, "ca_cert_path", str(pki / "ca.crt"))
    monkeypatch.setattr(settings.tls, "client_cert_path", SecretStr(str(pki / "client.crt")) if client_cert else None)
    monkeypatch.setattr(settings.tls, "client_key_path", SecretStr(str(pki / "client.key")) if client_cert else None)
    tls._internal_ssl_context.cache_clear()


@pytest.fixture(autouse=True)
def _fresh_context():
    tls._internal_ssl_context.cache_clear()
    yield
    tls._internal_ssl_context.cache_clear()


async def test_an_internal_call_presents_the_client_certificate(monkeypatch, pki, mtls_server):
    _configure(monkeypatch, pki, client_cert=True)
    async with httpx.AsyncClient(verify=tls.get_httpx_verify(), timeout=5) as client:
        response = await client.get(mtls_server)
    assert (response.status_code, response.text) == (200, "ok")


async def test_without_a_client_certificate_the_server_hangs_up(monkeypatch, pki, mtls_server):
    """The server really enforces it: the passing test above is the certificate's doing."""
    _configure(monkeypatch, pki, client_cert=False)
    with pytest.raises(httpx.TransportError):
        async with httpx.AsyncClient(verify=tls.get_httpx_verify(), timeout=5) as client:
            await client.get(mtls_server)


def test_local_dev_uses_system_trust_and_no_certificate(monkeypatch):
    monkeypatch.setattr(settings.tls, "ca_cert_path", None)
    assert tls.get_httpx_verify() is True


def test_the_context_is_built_once(monkeypatch, pki):
    _configure(monkeypatch, pki, client_cert=True)
    first = tls.get_httpx_verify()
    assert isinstance(first, ssl.SSLContext)
    assert tls.get_httpx_verify() is first
