"""Prepare a local bridge to run on Azure Key Vault, and prove the vault does its part.

Reads ``magenticx/.env`` (the ``AZURE_*`` values, see README.md) and:

1. fetches the public half of the signing key into ``.local/signing_keys/100.pem``
   (the bridge verifies tokens with local public keys and never calls the vault for it);
2. signs a digest in the vault and verifies it locally, as a login will;
3. wraps a fresh ``SESSION_TOKEN_SECRET`` with the bridge's own Azure key backend,
   unwraps it again, and writes the ciphertext to ``.local/azure.env`` as
   ``AZURE_SESSION_TOKEN_SECRET_WRAPPED`` (a name of its own: ``magenticx/.env``
   already holds the file backend's ``SESSION_TOKEN_SECRET_WRAPPED``, and the
   compose override picks this one through ``--env-file``).

Nothing secret is printed. Run from the repo root:

    PYTHONPATH=magenticx/dialogue_bridge .venv/dialogue_bridge/Scripts/python dev/cloud/azure_kv.py
"""
from __future__ import annotations

import hashlib
import os
import sys
from pathlib import Path

from azure.core.exceptions import AzureError
from azure.identity import ClientSecretCredential
from azure.keyvault.keys import KeyClient
from azure.keyvault.keys.crypto import CryptographyClient, SignatureAlgorithm
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.asymmetric.utils import Prehashed

# The bridge's own Azure key backend; it reads AZURE_* when built, not on import.
from core.vendors.keys.azure import build_azure_provider

HERE = Path(__file__).resolve().parent
LOCAL = HERE / ".local"
ENV_FILE = HERE.parent.parent / "magenticx" / ".env"
REQUIRED = ("AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_SIGNING_KEY_ID", "AZURE_WRAP_KEY_ID")


def _load_env() -> None:
    """Put the ``AZURE_*`` lines of ``magenticx/.env`` into this process's environment."""
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        name, sep, value = line.partition("=")
        if sep and name.strip().startswith("AZURE_"):
            os.environ.setdefault(name.strip(), value.strip().strip('"').strip("'"))
    missing = [name for name in REQUIRED if not os.environ.get(name)]
    if missing:
        sys.exit(f"Set these in magenticx/.env first: {', '.join(missing)}")
    for name in ("AZURE_SIGNING_KEY_ID", "AZURE_WRAP_KEY_ID"):
        parts = os.environ[name].rstrip("/").split("/")
        if not os.environ[name].startswith("https://") or len(parts) < 6 or parts[-3] != "keys":
            sys.exit(f"{name} must be the versioned key identifier: https://<vault>.vault.azure.net/keys/<name>/<version>")


def _public_key(credential: ClientSecretCredential, key_id: str) -> rsa.RSAPublicKey:
    """The signing key's public half, read from the vault (needs only `get`)."""
    parts = key_id.rstrip("/").split("/")
    vault, name, version = "/".join(parts[:3]), parts[-2], parts[-1]
    jwk = KeyClient(vault, credential).get_key(name, version).key
    numbers = rsa.RSAPublicNumbers(int.from_bytes(jwk.e, "big"), int.from_bytes(jwk.n, "big"))
    return numbers.public_key()


def main() -> None:
    _load_env()
    credential = ClientSecretCredential(
        os.environ["AZURE_TENANT_ID"], os.environ["AZURE_CLIENT_ID"], os.environ["AZURE_CLIENT_SECRET"]
    )
    signing_id, wrap_id = os.environ["AZURE_SIGNING_KEY_ID"], os.environ["AZURE_WRAP_KEY_ID"]
    try:
        public = _public_key(credential, signing_id)
        digest = hashlib.sha256(b"magenticx azure key vault check").digest()
        signature = CryptographyClient(signing_id, credential).sign(SignatureAlgorithm.rs256, digest).signature
    except AzureError as exc:
        sys.exit(f"Key Vault refused the signing key ({type(exc).__name__}): check the key id and the role.")
    try:
        public.verify(signature, digest, padding.PKCS1v15(), Prehashed(hashes.SHA256()))
    except InvalidSignature:
        sys.exit("The vault's signature does not verify with its public key.")
    (LOCAL / "signing_keys").mkdir(parents=True, exist_ok=True)
    pem = public.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    (LOCAL / "signing_keys" / "100.pem").write_bytes(pem)
    print("signing key: signs in the vault, verifies locally, public key saved (kid 100)")

    provider = build_azure_provider()
    secret = os.urandom(32)
    wrapped = provider.encrypt(key_id=wrap_id, plaintext=secret, purpose="session_hmac_key")
    if provider.decrypt(key_id=wrap_id, ciphertext_b64=wrapped, purpose="session_hmac_key") != secret:
        sys.exit("The wrap key did not give back what it wrapped.")
    (LOCAL / "azure.env").write_text(f"AZURE_SESSION_TOKEN_SECRET_WRAPPED={wrapped}\n", encoding="utf-8")
    print("wrap key: wraps and unwraps, AZURE_SESSION_TOKEN_SECRET_WRAPPED saved")


if __name__ == "__main__":
    main()
