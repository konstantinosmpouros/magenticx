"""The oldest version of the mobile app that still works with this bridge."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

AppPlatform = Literal["android", "ios"]
#: Strictly ``x.y.z``: the app compares the three numbers.
AppVersion = Annotated[
    str, Field(pattern=r"^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$")
]


class OldestAppVersions(BaseModel):
    """What ``engine/product/oldest_app_version.toml`` holds: both platforms, and nothing else."""

    model_config = ConfigDict(extra="forbid")

    android: AppVersion
    ios: AppVersion


class AppReleaseOut(BaseModel):
    """``GET /v1/app/release``: an app older than ``oldest`` must be updated before it goes on."""

    oldest: AppVersion
