"""The mobile app asks whether it is too old to go on. Mounted at ``/v1/app``.

Open to everyone: an app too old to sign in must still hear that it is too old.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response

from core.security.rate_limit import app_release_rate_limit
from engine.product.release import app_release
from schema import AppPlatform, AppReleaseOut

router = APIRouter()


@router.get("/release", response_model=AppReleaseOut, dependencies=[Depends(app_release_rate_limit)])
async def get_app_release(response: Response, platform: AppPlatform = Query(...)) -> AppReleaseOut:
    """The oldest version of the app on this platform that still works."""
    response.headers["Cache-Control"] = "public, max-age=3600"
    return app_release(platform)
