"""A problem with the product: what a person sends."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

ProblemSource = Literal["app", "web"]


def _storable(value: str) -> str:
    """Refuse a NUL, which Postgres cannot hold."""
    if "\x00" in value:
        raise ValueError("The text holds a NUL character.")
    return value


def _line(most: int):
    return Annotated[str, Field(max_length=most), AfterValidator(_storable)]


class ProblemPictureIn(BaseModel):
    """One picture, as base64. Its name is part of the contract and is not kept: it may say
    something of its owner. Nor is its type believed: the bytes decide."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(max_length=255)
    mime: Literal["image/png", "image/jpeg", "image/webp"]
    data: str = Field(min_length=1)


class ProblemReportIn(BaseModel):
    """``POST /v1/problems/{user_id}``, from the app and from the agentic UI."""

    model_config = ConfigDict(extra="forbid")

    words: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000), AfterValidator(_storable)
    ]
    source: ProblemSource
    version: _line(40)
    device: _line(200)
    picture: ProblemPictureIn | None = None


class ProblemReportCreated(BaseModel):
    """The report is kept under this id."""

    id: str
