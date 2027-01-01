"""Which live pages one answer shows as being built, and which as ready.

A page's card is drawn from two events, ``PAGE_STARTED`` and ``PAGE_READY``
(``harness.agui.events``), and three places send them: the stream, the moment
the model starts to change a page the user has (``harness.agui.normalizer``),
the page tools, and the end of the run
(``harness.middlewares.live_pages``). They share this one record per run, so a
change opens one card however it is announced, and a version is shown once.

The record outlives its objects. An approval or a question ends the process's
part of a run and another one goes on with new objects, so the middleware keeps
a :meth:`PageCards.snapshot` in the graph's state and every part
:meth:`~PageCards.adopt`\\ s the newest. A snapshot is whole and numbered: tool
calls that ran side by side can be saved in any order and the last one wins.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from harness.conversation_files.paths import InvalidPath, normalise, output_folder

#: The tools that change a file whose path the model writes.
WRITE_TOOLS = frozenset({"write_file", "edit_file"})


@dataclass
class PageCards:
    """One run's page cards (see the module doc). ``run_id`` tells its snapshots from an earlier answer's."""

    run_id: str | None = None
    #: The pages the user has a version of on this branch: folder → its latest title.
    titles: dict[str, str] = field(default_factory=dict)
    #: The cards still being built: folder → the title on the card.
    building: dict[str, str] = field(default_factory=dict)
    #: The version each page's last card in this answer shows: folder → version id.
    shown: dict[str, str] = field(default_factory=dict)
    #: The pages whose list of things to fix the agent was given at the run's end.
    told: set[str] = field(default_factory=set)
    _step: int = 0

    def watches(self, tool: str | None) -> bool:
        """Whether a call of ``tool`` may change a page the user has."""
        return tool in WRITE_TOOLS and bool(self.titles)

    def page_of(self, tool: str | None, path: Any) -> str | None:
        """The folder of the page the user has that a call of ``tool`` changes, or None."""
        if not self.watches(tool) or not isinstance(path, str):
            return None
        try:
            folder = output_folder(normalise(f"/{path}"))  # the tools take a path without its first slash too
        except InvalidPath:
            return None  # the write is refused too
        return folder if folder in self.titles else None

    def change(self, tool: str | None, path: Any) -> dict[str, str] | None:
        """The ``PAGE_STARTED`` value for a call that is about to change a file, or None:
        no page the user has, or its card is open already."""
        folder = self.page_of(tool, path)
        if folder is None or folder in self.building:
            return None
        return self.start(folder, self.titles[folder])

    def start(self, folder: str, title: str) -> dict[str, str]:
        """Open the page's card, or rename the open one; returns the event's value."""
        self.building[folder] = title
        self._step += 1
        return {"folder": folder, "title": title}

    def finish(self, folder: str, title: str, version_id: str) -> bool:
        """The page is at this version. Whether that must be sent: not when its
        last card here shows this very version and none is being built."""
        news = self.building.pop(folder, None) is not None or self.shown.get(folder) != version_id
        self.shown[folder], self.titles[folder] = version_id, title
        self._step += 1
        return news

    def tell(self, folder: str) -> bool:
        """Whether the agent may still be given this page's list: once in a run."""
        if folder in self.told:
            return False
        self.told.add(folder)
        self._step += 1
        return True

    def snapshot(self) -> dict[str, Any]:
        """What another process needs to go on with this run (plain JSON)."""
        return {"run": self.run_id, "step": self._step, "building": dict(self.building),
                "shown": dict(self.shown), "told": sorted(self.told)}

    def adopt(self, saved: Mapping[str, Any] | None) -> None:
        """Take over a snapshot of this same run when it is newer than what is known here."""
        if not saved or not self.run_id or saved.get("run") != self.run_id or saved["step"] <= self._step:
            return
        self._step = saved["step"]
        self.building, self.shown, self.told = dict(saved["building"]), dict(saved["shown"]), set(saved["told"])


def newest(before: Mapping[str, Any] | None, after: Mapping[str, Any] | None) -> Mapping[str, Any] | None:
    """The reducer of the saved snapshot: another run's replaces, within one the latest step wins."""
    if not before or not after:
        return after or before
    return before if before["run"] == after["run"] and before["step"] > after["step"] else after


__all__ = ["WRITE_TOOLS", "PageCards", "newest"]
