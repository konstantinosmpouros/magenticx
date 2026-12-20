"""Which HSM signs session tokens: ``SESSION_SIGNING_BACKEND`` picks the vendor.

Returns the signer plus, for the ``file`` backend only, the public key derived
from the private one (an HSM backend's public keys are files read by the
keyring). Nothing here calls the network: the bridge must boot, and existing
sessions must verify, even while the HSM is unreachable.
"""
from __future__ import annotations

from cryptography.hazmat.primitives.asymmetric import rsa

from core.settings import SigningSettings
from core.vendors.signing import azure, file, oci
from core.vendors.signing.base import Signer, SigningConfigError


def build_signer(cfg: SigningSettings) -> tuple[Signer, rsa.RSAPublicKey | None]:
    """The configured signer, and the derived public key when the key is local."""
    if cfg.backend == "file":
        signer, public_key = file.build_file_signer(cfg)
        return signer, public_key
    if cfg.backend == "oci":
        return oci.build_oci_signer(cfg), None
    if cfg.backend == "azure":
        return azure.build_azure_signer(cfg), None
    raise SigningConfigError(f"Unknown SESSION_SIGNING_BACKEND {cfg.backend!r}.")
