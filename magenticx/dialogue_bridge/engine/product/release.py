"""The oldest version of the mobile app that still works, from ``oldest_app_version.toml``.

A file and not a table: a value changes with a release of the bridge, so git
says who changed it and when.
"""
from __future__ import annotations

import tomllib
from pathlib import Path

from schema import AppPlatform, AppReleaseOut, OldestAppVersions

VERSIONS_FILE = Path(__file__).with_name("oldest_app_version.toml")


def load_oldest_versions(path: Path = VERSIONS_FILE) -> OldestAppVersions:
    """The checked file. A wrong one stops the bridge, which leaves the old one serving."""
    try:
        return OldestAppVersions.model_validate(tomllib.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError) as exc:
        raise RuntimeError(f"{path.name} is wrong, refusing to start: {exc}") from exc


#: Read once, when the bridge starts.
OLDEST_VERSIONS = load_oldest_versions()


def app_release(platform: AppPlatform) -> AppReleaseOut:
    """What the app on ``platform`` is told."""
    return AppReleaseOut(oldest=getattr(OLDEST_VERSIONS, platform))
