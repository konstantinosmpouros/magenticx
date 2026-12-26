"""Which key signs: ``SESSION_SIGNING_BACKEND`` picks the vendor.

``build_signer`` returns the session signer plus, for the ``file`` backend only,
the public key derived from the private one (an HSM backend's public keys are
files read by the keyring). ``build_hsm_signer`` signs with any other key of the
same HSM, as the same principal. Nothing here calls the network: the bridge must
boot, and existing sessions must verify, even while the HSM is unreachable.
"""
from __future__ import annotations

from cryptography.hazmat.primitives.asymmetric import rsa

from core.settings import SigningSettings
from core.vendors.signing import azure, file, oci
from core.vendors.signing.base import Signer, SigningConfigError


def build_hsm_signer(cfg: SigningSettings, *, key_id: str, key_version: str) -> Signer:
    """The signer of one key version in the configured HSM (on Azure the version names the key too)."""
    if cfg.backend == "oci":
        return oci.build_oci_signer(cfg, key_id=key_id, key_version=key_version)
    if cfg.backend == "azure":
        return azure.build_azure_signer(cfg, key_version=key_version)
    raise SigningConfigError(f"SESSION_SIGNING_BACKEND {cfg.backend!r} is no HSM.")


def build_signer(cfg: SigningSettings) -> tuple[Signer, rsa.RSAPublicKey | None]:
    """The configured session signer, and the derived public key when the key is local."""
    if cfg.backend == "file":
        return file.build_file_signer(cfg.private_key, name="SESSION_SIGNING_PRIVATE_KEY")
    return build_hsm_signer(cfg, key_id=cfg.oci_key_id or "", key_version=cfg.key_versions[cfg.active_kid]), None
