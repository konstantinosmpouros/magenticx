"""The manifest of a live page's version, as the bridge reads it to serve the page."""
from datetime import datetime

from pydantic import BaseModel


class PageFileOut(BaseModel):
    """One of the agent's files, by its path in the page's tree (``output/<folder>/…``)."""

    path: str
    sha256: str
    size: int


class PageInputOut(BaseModel):
    """One upload the page uses, shown as ``input/<name>``: the bridge has the file itself."""

    name: str
    attachment_id: str
    sha256: str
    size: int


class PageVersionOut(BaseModel):
    """Everything one version is made of. The page is ``output/<folder>/index.html``."""

    id: str
    folder: str
    version: int
    title: str
    files: list[PageFileOut]
    inputs: list[PageInputOut]
    created_at: datetime
