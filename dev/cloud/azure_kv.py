"""Prepare the local app to run on Azure Key Vault, and prove the vault does its part.

Reads ``magenticx/.env`` (the ``AZURE_*`` key ids, and the ``ENTRA_*`` values of the sign-in
application, which is also the one the vault trusts; see README.md) and:

1. fetches the public half of the signing key into ``.local/signing_keys/100.pem``
   (the bridge verifies tokens with local public keys and never calls the vault for it);
2. signs a digest in the vault and verifies it locally, as a login will;
3. wraps a fresh value of every key the services unwrap at boot, with the same
   Azure backend they use, unwraps it again, and writes the ciphertexts to
   ``.local/azure.env`` as ``AZURE_<NAME>_WRAPPED`` (names of their own:
   ``magenticx/.env`` already holds the file backend's ``<NAME>_WRAPPED``, and the
   compose override picks these through ``--env-file``);
4. wraps and unwraps once with the key of the per-user secrets, which wraps
   nothing at boot.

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
from core.vendors.keys.base import KeyProvider

HERE = Path(__file__).resolve().parent
LOCAL = HERE / ".local"
ENV_FILE = HERE.parent.parent / "magenticx" / ".env"
KEY_IDS = (
    "AZURE_SIGNING_KEY_ID",
    "AZURE_BRIDGE_KEY_ID",
    "AZURE_AGENT_RUNTIME_KEY_ID",
    "AZURE_LOG_REDACTION_KEY_ID",
    "AZURE_USER_SECRETS_KEY_ID",
)
REQUIRED = ("AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", *KEY_IDS)
#: What each service unwraps at boot: the setting, the key that wraps it, its purpose.
BOOT_KEYS = (
    ("SESSION_TOKEN_SECRET", "AZURE_BRIDGE_KEY_ID", "session_hmac_key"),
    ("ASYNC_TASKS_LAUNCH_SECRET", "AZURE_AGENT_RUNTIME_KEY_ID", "async_launch_key"),
    ("LOG_REDACTION_SECRET", "AZURE_LOG_REDACTION_KEY_ID", "log_redaction_key"),
)
#: The sign-in application's values, under the names the Azure SDK code expects.
FROM_ENTRA = {
    "ENTRA_TENANT_ID": "AZURE_TENANT_ID",
    "ENTRA_CLIENT_ID": "AZURE_CLIENT_ID",
    "ENTRA_CLIENT_SECRET": "AZURE_CLIENT_SECRET",
}


def _load_env() -> None:
    """Put the vault's values from ``magenticx/.env`` into this process's environment."""
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        name, sep, value = line.partition("=")
        name = FROM_ENTRA.get(name.strip(), name.strip())
        if sep and name.startswith("AZURE_"):
            os.environ.setdefault(name, value.strip().strip('"').strip("'"))
    missing = [name for name in REQUIRED if not os.environ.get(name)]
    if missing:
        sys.exit(f"Set these in magenticx/.env first: {', '.join(missing)}")
    for name in KEY_IDS:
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


def _wrap_checked(provider: KeyProvider, key_id: str, purpose: str) -> str:
    """A fresh 32-byte key wrapped by ``key_id``, after proving that it opens again."""
    secret = os.urandom(32)
    wrapped = provider.encrypt(key_id=key_id, plaintext=secret, purpose=purpose)
    if provider.decrypt(key_id=key_id, ciphertext_b64=wrapped, purpose=purpose) != secret:
        sys.exit(f"{key_id.split('/')[-2]} did not give back what it wrapped.")
    return wrapped


def main() -> None:
    _load_env()
    credential = ClientSecretCredential(
        os.environ["AZURE_TENANT_ID"], os.environ["AZURE_CLIENT_ID"], os.environ["AZURE_CLIENT_SECRET"]
    )
    signing_id = os.environ["AZURE_SIGNING_KEY_ID"]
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
    lines = []
    for name, key, purpose in BOOT_KEYS:
        lines.append(f"AZURE_{name}_WRAPPED={_wrap_checked(provider, os.environ[key], purpose)}\n")
        print(f"{name}: wrapped and unwrapped")
    _wrap_checked(provider, os.environ["AZURE_USER_SECRETS_KEY_ID"], "check")
    print("per-user secrets key: wraps and unwraps")
    (LOCAL / "azure.env").write_text("".join(lines), encoding="utf-8")


if __name__ == "__main__":
    main()
