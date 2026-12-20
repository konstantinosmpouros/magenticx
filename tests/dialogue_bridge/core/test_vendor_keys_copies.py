"""The three services carry the same ``core/vendors/keys`` package, byte for byte.

dialogue_bridge, agents and rag_service each ship their own image, so the key
package is copied rather than shared. A ciphertext wrapped by one service must
open in another (the redaction key is shared by all three), and a fix to one
backend must reach all of them: any drift fails here.
"""
from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SERVICES = ("dialogue_bridge", "agents", "rag_service")


def _package(service: str) -> dict[str, bytes]:
    root = REPO_ROOT / "magenticx" / service / "core" / "vendors" / "keys"
    # Line endings are normalised: git may check a copy out with CRLF.
    return {p.name: p.read_bytes().replace(b"\r\n", b"\n") for p in sorted(root.glob("*.py"))}


def test_every_service_has_the_same_key_package():
    reference = _package("dialogue_bridge")
    assert {"base.py", "factory.py", "file.py", "oci.py", "azure.py", "unwrap.py"} <= set(reference)
    for service in SERVICES[1:]:
        copy = _package(service)
        assert set(copy) == set(reference), f"{service} has different files"
        drifted = [name for name in reference if copy[name] != reference[name]]
        assert not drifted, f"{service}/core/vendors/keys differs from the bridge in {drifted}"
