"""``user_guide``: one page of the app's own guide, read when it is needed.

The pages people read under ``/docs``, copied into the image. Every agent has
the tool and nobody can write to the pages. Their names are in the tool's
description: it is the same for every user, so it stays in the provider's cache.
"""
from __future__ import annotations

import asyncio

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from harness.filesystem import layout

USER_GUIDE_TOOL_NAME = "user_guide"


class _GuideArgs(BaseModel):
    page: str = Field(min_length=1, max_length=200, description="The page, as listed: guide/connectors")


def _page_name(asked: str) -> str:
    """The page as listed, from how the guide links it too (``/docs/guide/approvals#the-four-modes``)."""
    return asked.strip().split("#")[0].strip("/").removeprefix("docs/").removesuffix(".md")


def build_user_guide_tool() -> StructuredTool | None:
    """The tool, or ``None`` where the image was built without the guide."""
    root, pages = layout.user_guide_root(), layout.user_guide_pages()
    if root is None or not pages:
        return None
    listed = ", ".join(pages)

    async def _read(page: str) -> str:
        name = _page_name(page)
        # Only a listed page is opened, so no name can lead out of the guide.
        if name not in pages:
            return f"There is no such page. The pages: {listed}."
        return await asyncio.to_thread((root / f"{name}.md").read_text, encoding="utf-8")

    return StructuredTool.from_function(
        coroutine=_read,
        name=USER_GUIDE_TOOL_NAME,
        description=(
            "Read one page of the user guide of magenticX, the app the user talks to you in: how something is done "
            "there, what it can do and what it cannot. `guide/` is the website, `mobile/` the mobile app. "
            f"The pages: {listed}."
        ),
        args_schema=_GuideArgs,
    )


__all__ = ["USER_GUIDE_TOOL_NAME", "build_user_guide_tool"]
