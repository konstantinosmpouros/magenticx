"""Environment readers shared by the key backends.

The key package reads its own configuration from the environment instead of
``core.settings``: settings imports this package to unwrap keys at boot, so the
other way round would be an import cycle. Secrets follow the same rule as the
settings resolver: ``<NAME>_FILE`` (a Swarm secret) wins over ``<NAME>``.
"""
from __future__ import annotations

import os
from pathlib import Path

from core.vendors.keys.base import KmsConfigError


def env(name: str) -> str:
    """The variable's value with surrounding whitespace removed, or ``""``."""
    return (os.getenv(name) or "").strip()


#: The ``file`` backend has one key and ignores key ids, so locally none needs naming.
FILE_BACKEND_KEY_ID = "dev"


def key_id(name: str) -> str:
    """The KMS key id in ``name``; unset under ``KMS_BACKEND=file`` means the one dev key.

    Every real backend still needs its key named: an unset id stays ``""`` and the
    caller refuses, so nothing ever falls back to a guessed production key.
    """
    value = env(name)
    if not value and env("KMS_BACKEND").lower() == "file":
        return FILE_BACKEND_KEY_ID
    return value


def env_secret(name: str) -> str:
    """``<NAME>_FILE`` wins over ``<NAME>``, like the settings resolver."""
    file_path = env(f"{name}_FILE")
    if file_path:
        try:
            value = Path(file_path).read_text().strip()
        except OSError as exc:
            raise KmsConfigError(f"{name}_FILE is set but the file could not be read.") from exc
        if value:
            return value
    return env(name)


def positive_float(name: str, default: float) -> float:
    """A timeout in seconds: ``default`` when unset, refused when not a positive number."""
    raw = env(name)
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise KmsConfigError(f"{name} must be a number of seconds.") from exc
    if value <= 0:
        raise KmsConfigError(f"{name} must be positive.")
    return value


def require(values: dict[str, str], backend: str) -> None:
    """Refuse a backend whose required variables are not all set, naming the missing ones."""
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise KmsConfigError(f"KMS_BACKEND={backend} but these are not set: {', '.join(missing)}.")
