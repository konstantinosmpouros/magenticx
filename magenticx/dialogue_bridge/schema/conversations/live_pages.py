"""Live pages: the link that opens one, and a version's manifest from the agents service.

The manifest decides what the public live route may serve and what goes into
the ZIP, so it is validated here like any other input although it comes from
our own service: every path is in the page's tree, every hash is one.
"""
from datetime import datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from schema.base import UTCDateTime
from utils.zip_stream import check_archive_path

#: A page's files and the uploads it uses, together (the agents service's limit).
MAX_PAGE_FILES = 200


def _tree_path(path: str) -> str:
    check_archive_path(path)
    return path


def _file_name(name: str) -> str:
    if "/" in name:
        raise ValueError("a name, not a path")
    return _tree_path(name)


Sha256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class PageLinkOut(BaseModel):
    """Where a page's version opens, and until when that address works."""

    model_config = ConfigDict(populate_by_name=True)

    url: str
    expires_at: UTCDateTime = Field(serialization_alias="expiresAt")


class PageManifestFile(BaseModel):
    """One of the agent's files, by its path in the page's tree."""

    path: Annotated[str, Field(pattern=r"^output/"), AfterValidator(_tree_path)]
    sha256: Sha256
    size: int = Field(ge=0)


class PageManifestInput(BaseModel):
    """One upload the page uses, at ``input/<name>``."""

    name: Annotated[str, AfterValidator(_file_name)]
    attachment_id: str
    sha256: Sha256
    size: int = Field(ge=0)

    @property
    def path(self) -> str:
        return f"input/{self.name}"


class PageManifest(BaseModel):
    """Everything one version of a page is made of. It never changes."""

    id: str
    folder: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,62}$")
    version: int = Field(ge=1)
    title: str
    files: list[PageManifestFile] = Field(max_length=MAX_PAGE_FILES)
    inputs: list[PageManifestInput] = Field(max_length=MAX_PAGE_FILES)
    created_at: datetime

    @property
    def index_path(self) -> str:
        return f"output/{self.folder}/index.html"
