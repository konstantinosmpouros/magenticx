"""Vendor SDKs are imported only inside ``core/vendors/<capability>/<vendor>.py``.

This is what makes moving between providers (Oracle, Azure, Microsoft Entra,
any OpenID Connect IdP) a configuration change: the rest of each service talks
to the capability (``keys``, ``signing``, ``identity``) and never to a vendor.
A new ``import oci`` / ``azure`` / ``msal`` anywhere else fails here.
"""
from __future__ import annotations

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SERVICES = ("dialogue_bridge", "agents", "rag_service")
#: SDK top-level package → the vendor module name allowed to import it.
VENDOR_SDKS = {"oci": "oci", "azure": "azure", "msal": "entra"}
_SKIP_DIRS = {"__pycache__", ".venv", "node_modules", "migrations"}


def _imported_roots(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    roots: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            roots.add(node.module.split(".")[0])
    return roots


def _allowed(service_root: Path, path: Path, sdk: str) -> bool:
    parts = path.relative_to(service_root).parts
    # core/vendors/<capability>/<vendor>.py
    return len(parts) == 4 and parts[:2] == ("core", "vendors") and path.stem == VENDOR_SDKS[sdk]


def test_vendor_sdks_are_imported_only_by_their_vendor_module():
    offenders: list[str] = []
    for service in SERVICES:
        root = REPO_ROOT / "magenticx" / service
        for path in root.rglob("*.py"):
            if _SKIP_DIRS & set(path.relative_to(root).parts):
                continue
            for sdk in VENDOR_SDKS.keys() & _imported_roots(path):
                if not _allowed(root, path, sdk):
                    offenders.append(f"{service}/{path.relative_to(root).as_posix()} imports {sdk}")
    assert not offenders, "\n".join(offenders)
