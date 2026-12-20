"""Which key service this process uses: ``KMS_BACKEND`` picks the vendor.

``oci`` (Oracle Cloud Vault), ``azure`` (Azure Key Vault / Managed HSM) or
``file`` (a local dev key). Everything else in the service asks this module for
"the key provider" and never names a vendor, so moving to another cloud is a new
backend module plus configuration — not a change to the code that uses keys.
"""
from __future__ import annotations

from functools import lru_cache

from core.vendors.keys import azure, config, file, oci
from core.vendors.keys.base import KeyProvider, KmsConfigError

#: Every backend ``KMS_BACKEND`` may name, and how to build it from the environment.
BACKENDS = {
    "oci": oci.build_oci_provider,
    "azure": azure.build_azure_provider,
    "file": file.build_file_provider,
}


@lru_cache(maxsize=1)
def get_key_provider() -> KeyProvider:
    """The process-wide provider, built from the environment on first use.

    An ``lru_cache``: tests reset it with ``get_key_provider.cache_clear()``. Two
    threads racing the very first call could each build a client, which is
    harmless (both are equal and only one is kept); in practice settings unwrap
    their keys at import, before any worker thread exists. A configuration error
    raises and is not cached, so a fixed environment is picked up on the next call.
    """
    backend = config.env("KMS_BACKEND").lower()
    if not backend:
        raise KmsConfigError("No key provider is configured (KMS_BACKEND is not set).")
    build = BACKENDS.get(backend)
    if build is None:
        raise KmsConfigError(f"KMS_BACKEND must be one of: {', '.join(BACKENDS)}.")
    return build()
