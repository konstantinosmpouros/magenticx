"""The platform skills as the Skills tab shows them (plan 44).

:mod:`.platform` answers *which* platform skills exist; this module describes
each one for a person: its name and description (from the SKILL.md front
matter), the licence its ``LICENSE.txt`` carries, where it came from (the repo
and commit ``SOURCE`` pins, or :data:`_OWN_LABEL` for one of our own), how many files it ships and, on the detail read,
the files themselves (text inline, anything else by path and size). The routes in
``router/skills.py`` serve it read-only — a platform skill is always on for
every deep agent, so there is nothing to add, assign or remove.

Kept apart from :mod:`.platform` on purpose: it reuses the remote sync's
SKILL.md and licence checks (:mod:`.remote.sources`), and the sync itself
imports :mod:`.platform`, so putting these reads there would close a cycle.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

from core.logging import get_logger
from harness.skill_registry.platform import PlatformSkills, platform_skills
from harness.skill_registry.remote.sources import check_skill_md, detect_licence_text
from schema import PlatformSkill, PlatformSkillDetail, SkillFile

logger = get_logger(__name__)

#: The licence file every platform skill ships next to its SKILL.md.
_LICENCE_FILE = "LICENSE.txt"
#: The source shown for a skill we wrote: no repo, commit or link goes with it.
_OWN_LABEL = "mAgenticX"
#: Build leftovers that are not part of a skill, never counted as its files.
_IGNORED_DIRS = frozenset({"__pycache__"})
#: A text file larger than this is listed by path and size, without its text.
_MAX_INLINE_FILE_BYTES = 256 * 1024
#: At most this many files in one detail read; the rest are left out.
_MAX_DETAIL_FILES = 500
#: At most this much file text in one detail read; a file that would go past it
#: is listed by path and size only.
_MAX_DETAIL_CONTENT_BYTES = 2 * 1024 * 1024


class PlatformSkillNotFound(LookupError):
    """No platform skill of that name (or the tier is off)."""


@dataclass(frozen=True)
class _Described:
    """One platform skill read from disk: the public row plus its SKILL.md."""

    row: PlatformSkill
    skill_md: str
    folder: Path


def _source_label(repo: str) -> str:
    """``https://github.com/anthropics/skills`` → ``anthropics/skills``."""
    path = urlsplit(repo).path.strip("/") if repo else ""
    return path or repo


def _upstream_url(repo: str, commit: str, name: str) -> str | None:
    """The skill's folder upstream at the pinned commit, for a GitHub https repo only.

    Anthropic's repo keeps each skill under ``skills/<name>``; any other shape
    gets no link rather than a guessed one.
    """
    parts = urlsplit(repo)
    if parts.scheme != "https" or parts.netloc != "github.com" or not commit:
        return None
    return f"{repo.rstrip('/')}/tree/{commit}/skills/{name}"


def _shipped_files(folder: Path) -> list[tuple[str, Path]]:
    """Every file the skill ships as ``(relative "/" path, path)``, sorted by path.

    Build leftovers are excluded, and so is any file whose resolved location is
    outside the skill folder: a symlink pointing out of the image folder must
    never become a way to read the rest of the disk through the viewer.
    """
    root = folder.resolve()
    shipped: list[tuple[str, Path]] = []
    for path in folder.rglob("*"):
        rel = path.relative_to(folder)
        # is_file() follows links and is False for a dangling or looping one.
        if _IGNORED_DIRS.intersection(rel.parts) or not path.is_file():
            continue
        if not path.resolve().is_relative_to(root):
            logger.warning(
                "platform_skill_file_outside_folder",
                "A platform skill file resolves outside its folder; it is not listed",
                skill=folder.name,
                path=rel.as_posix(),
            )
            continue
        shipped.append((rel.as_posix(), path))
    return sorted(shipped)


def _file_count(folder: Path) -> int:
    """How many files the skill ships — the same files the detail lists."""
    return len(_shipped_files(folder))


def _licence(folder: Path) -> str | None:
    """The licence the skill's own ``LICENSE.txt`` carries, recognised by its wording."""
    licence_file = folder / _LICENCE_FILE
    if not licence_file.is_file():
        return None
    return detect_licence_text(licence_file.read_text(encoding="utf-8", errors="replace"))


def _describe(platform: PlatformSkills, name: str) -> _Described | None:
    """Read one platform skill, or ``None`` when its SKILL.md would not load.

    A SKILL.md the agent would skip is not shown as a skill the agent has — the
    same check the remote sync applies before admitting anything.
    """
    folder = platform.root / name
    raw = (folder / "SKILL.md").read_bytes()
    check = check_skill_md(raw, name)
    if check.refusal is not None:
        logger.warning(
            "platform_skill_unreadable",
            "A platform skill's SKILL.md would not load; it is not listed",
            skill=name,
            reason=check.refusal,
        )
        return None
    own = name in platform.own
    repo, commit = ("", "") if own else (platform.repo, platform.commit)
    row = PlatformSkill(
        name=check.name,
        description=check.description,
        licence=_licence(folder),
        source_label=_OWN_LABEL if own else _source_label(repo),
        source_repo=repo,
        source_commit=commit,
        upstream_url=_upstream_url(repo, commit, name),
        file_count=_file_count(folder),
    )
    return _Described(row=row, skill_md=raw.decode("utf-8"), folder=folder)


def _describe_all(platform: PlatformSkills) -> tuple[_Described, ...]:
    """Every readable platform skill, by name."""
    return _describe_cached(platform.root, platform.repo, platform.commit, platform.names, platform.own)


@lru_cache(maxsize=4)
def _describe_cached(
    root: Path, repo: str, commit: str, names: frozenset[str], own: frozenset[str],
) -> tuple[_Described, ...]:
    """The folder ships with the image and never changes while the process runs,
    so one read is enough. Keyed on the hashable parts of :class:`PlatformSkills`
    (its ``upstream`` map is a dict, so the object itself cannot be a key)."""
    platform = PlatformSkills(root=root, repo=repo, commit=commit, names=names, own=own)
    described = (_describe(platform, name) for name in sorted(names))
    return tuple(item for item in described if item is not None)


def _read_text(path: Path) -> str | None:
    """A file's text when it is UTF-8 and within the per-file limit, else ``None``.

    Reads at most one byte past the limit, so a file that grew since it was
    sized still cannot make the read unbounded.
    """
    with path.open("rb") as handle:
        raw = handle.read(_MAX_INLINE_FILE_BYTES + 1)
    if len(raw) > _MAX_INLINE_FILE_BYTES:
        return None
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return None


@lru_cache(maxsize=8)
def _detail_files(folder: Path) -> tuple[SkillFile, ...]:
    """The skill's file tree for the read-only viewer, capped.

    At most :data:`_MAX_DETAIL_FILES` entries and :data:`_MAX_DETAIL_CONTENT_BYTES`
    of text in all. A text file within both limits carries its text; anything
    else — binary, over :data:`_MAX_INLINE_FILE_BYTES`, or past the content cap —
    carries its path and size with no content and ``base64`` as its encoding,
    the viewer's "bytes not shipped" placeholder. Cached like the rows: the
    folder ships with the image and never changes while the process runs.
    """
    files: list[SkillFile] = []
    budget = _MAX_DETAIL_CONTENT_BYTES
    for rel, path in _shipped_files(folder)[:_MAX_DETAIL_FILES]:
        try:
            size = path.stat().st_size
            text = _read_text(path) if size <= min(_MAX_INLINE_FILE_BYTES, budget) else None
        except OSError as exc:
            logger.warning(
                "platform_skill_file_unreadable",
                "A platform skill file could not be read; it is not listed",
                skill=folder.name,
                path=rel,
                error=type(exc).__name__,
            )
            continue
        if text is None:
            files.append(SkillFile(path=rel, content="", encoding="base64", size=size))
            continue
        size = len(text.encode("utf-8"))
        if size > budget:
            files.append(SkillFile(path=rel, content="", encoding="base64", size=size))
            continue
        budget -= size
        files.append(SkillFile(path=rel, content=text, encoding="utf-8", size=size))
    return tuple(files)


def list_platform_skills() -> list[PlatformSkill]:
    """The platform skills every deep agent gets; empty when the tier is off."""
    platform = platform_skills()
    if platform is None:
        return []
    return [item.row for item in _describe_all(platform)]


def get_platform_skill(name: str) -> PlatformSkillDetail:
    """One platform skill with its full SKILL.md text and its file tree, for the
    read-only viewer.

    Looked up among the skills listed, never by joining ``name`` onto a path,
    and every file is checked to resolve inside that skill's folder, so nothing
    outside the platform folder can be read through it.
    """
    platform = platform_skills()
    if platform is not None:
        for item in _describe_all(platform):
            if item.row.name == name:
                return PlatformSkillDetail(
                    **item.row.model_dump(),
                    content=item.skill_md,
                    files=list(_detail_files(item.folder)),
                )
    raise PlatformSkillNotFound(f"No platform skill named {name!r}.")


__all__ = ["PlatformSkillNotFound", "get_platform_skill", "list_platform_skills"]
