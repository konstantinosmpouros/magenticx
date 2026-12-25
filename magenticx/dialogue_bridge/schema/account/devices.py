"""The devices an account is signed in on (Settings → Security), bridge → UI and app.

camelCase on this edge. ``id`` names the row, never the session: the session id
stays on the server.
"""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from schema.base import UTCDateTime

#: A device row's id (a UUID).
DEVICE_ID_PATTERN = r"^[0-9a-fA-F-]{36}$"


class DeviceOut(BaseModel):
    """One session: a browser, or the mobile app on a phone. A name nobody told us is null."""

    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    id: str
    kind: Literal["web", "app"]
    device: Optional[str] = None
    system: Optional[str] = None
    browser: Optional[str] = None
    current: bool
    created_at: UTCDateTime = Field(alias="createdAt")
    last_seen_at: UTCDateTime = Field(alias="lastSeenAt")


class DevicesResponse(BaseModel):
    """``GET /v1/auth/sessions``."""

    sessions: list[DeviceOut]
