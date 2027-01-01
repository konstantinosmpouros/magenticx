"""Whether a live page would work where the user opens it, and what it is made of.

Pure and synchronous: the tool hands it the folder's files, the text of those
that have any, and the uploads of the branch; it answers with the uploads the
page uses and the list of what to fix. It reads megabytes of text, so the tool
runs it in a worker thread.

A live page is served from its own files and the user's uploads, and nothing
else: no other site answers it. So each thing that would silently not load is
named here, by file, while the agent can still change it.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Literal
from urllib.parse import unquote

from harness.conversation_files.inputs import InputFile
from harness.conversation_files.pages import PageFile, PageInput
from harness.tools.live_pages.references import mentions, readings, references, resolve

PageFileKind = Literal["page", "style", "script", "image", "video", "audio", "sheet", "document", "other"]

INDEX = "index.html"
MAX_FILES = 200
MAX_TOTAL_BYTES = 50 * 1024 * 1024
#: The largest text file that is read: a page's code and data, not a dataset.
MAX_TEXT_BYTES = 5 * 1024 * 1024
#: Lines of one refusal, and how much of an address each shows.
MAX_PROBLEMS = 30
_SHOWN_CHARS = 120

_EXTENSIONS: dict[PageFileKind, tuple[str, ...]] = {
    "page": ("html", "htm"),
    "style": ("css",),
    "script": ("js", "mjs"),
    "image": ("png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico", "heic", "heif", "tif", "tiff"),
    "video": ("mp4", "m4v", "webm", "mov", "ogv"),
    "audio": ("mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus"),
    "sheet": ("xlsx", "xlsm", "xls", "ods", "csv", "tsv"),
    "document": ("pdf", "docx", "doc", "odt", "rtf", "pptx", "ppt", "odp", "md", "txt"),
}
_KIND_OF = {extension: kind for kind, extensions in _EXTENSIONS.items() for extension in extensions}
#: The files read for what they point to, and those read only for the uploads they name.
_MARKUP = frozenset({"html", "htm", "svg"})
_STYLES = frozenset({"css"})
TEXT_EXTENSIONS = _MARKUP | _STYLES | {"js", "mjs", "json"}


def extension(path: str) -> str:
    return PurePosixPath(path).suffix.lower().lstrip(".")


def file_kind(path: str) -> PageFileKind:
    """What a file is to the user, by its extension."""
    return _KIND_OF.get(extension(path), "other")


@dataclass
class PageCheck:
    """The outcome: ``inputs`` in name order, and ``problems``, empty when the page may be shown."""

    inputs: list[PageInput] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)


def _shown(address: str) -> str:
    address = " ".join(address.split())
    return address if len(address) <= _SHOWN_CHARS else f"{address[:_SHOWN_CHARS]}…"


def _named_uploads(names: Sequence[str], uploads: Mapping[str, InputFile], own: set[str],
                   problems: list[str]) -> set[str]:
    """The uploads the agent listed itself, however it wrote them (a name, or a path that ends in it)."""
    used: set[str] = set()
    for given in names:
        name = given.strip().rsplit("/", 1)[-1]
        found = next((candidate for candidate in (name, unquote(name)) if candidate in uploads), None)
        if found is not None:
            used.add(found)
        elif not any(path.rsplit("/", 1)[-1] == name for path in own):
            problems.append(f"files: the user uploaded no file called '{_shown(name)}'.")
    return used


def _missing(path: str, uploads: Mapping[str, InputFile]) -> str:
    """Why a path inside the page's tree has no file."""
    if not path.startswith("input/"):
        return "that file is not in the page's folder. Write it first, or correct the address."
    name = path[len("input/"):]
    same = next((other for other in uploads if other.casefold() == name.casefold()), None)
    if same is not None:
        return f"the upload is called '{same}': capital and small letters count."
    return "the user uploaded no file with that name. List /conversation/input/ for the exact names."


def check_page(
    folder: str, files: Sequence[PageFile], texts: Mapping[str, str],
    uploads: Mapping[str, InputFile], named: Sequence[str] = (),
) -> PageCheck:
    """Read the page and say which uploads it uses and what has to be fixed.

    ``files`` and ``texts`` are keyed by the page's tree (``output/<folder>/…``),
    ``uploads`` by name. ``texts`` leaves out what is too large to be read.
    """
    root = f"output/{folder}/"
    own = {entry.path for entry in files}
    result = PageCheck()
    problems = result.problems
    if f"{root}{INDEX}" not in own:
        problems.append(f"{INDEX} is missing: the page opens with /conversation/output/{folder}/{INDEX}.")
    used = _named_uploads(named, uploads, own, problems)
    waiting = set(uploads) - used
    for entry in files:
        ending = extension(entry.path)
        if ending not in TEXT_EXTENSIONS:
            continue
        name = entry.path[len(root):]
        text = texts.get(entry.path)
        if text is None:
            problems.append(f"{name}: over {MAX_TEXT_BYTES // 1024 // 1024} MB of text. Keep only what the page shows.")
            continue
        if ending in _MARKUP or ending in _STYLES:
            addresses, refused = references(text, "css" if ending in _STYLES else "markup")
            problems.extend(f"{name}: {problem}." for problem in refused)
            for address in dict.fromkeys(addresses):
                target = resolve(entry.path, address)
                if target.state == "nothing" or target.path in own:
                    continue
                where = f"{name}: '{_shown(address)}'"
                if target.state == "external":
                    problems.append(f"{where} is on another site, which a live page never reaches. Use a file of "
                                    "the page, or show the address as plain text.")
                elif target.state == "inside" and target.path.startswith("input/") and \
                        target.path[len("input/"):] in uploads:
                    used.add(target.path[len("input/"):])
                elif target.state == "inside" and target.path.startswith((root, "input/")):
                    problems.append(f"{where}: {_missing(target.path, uploads)}")
                else:
                    problems.append(f"{where} is outside the page. A page reaches its own folder and "
                                    "../../input/<name> only.")
        written = readings(text)
        used |= {upload for upload in waiting - used if mentions(upload, written)}
    result.inputs = [
        PageInput(name=name, attachment_id=uploads[name].attachment_id, sha256=uploads[name].sha256,
                  size=uploads[name].size)
        for name in sorted(used)
    ]
    count = len(files) + len(result.inputs)
    if count > MAX_FILES:
        problems.append(f"The page has {count} files with the uploads it uses; the most is {MAX_FILES}.")
    total = sum(entry.size for entry in files) + sum(entry.size for entry in result.inputs)
    if total > MAX_TOTAL_BYTES:
        problems.append(f"The page is {total / 1024 / 1024:.0f} MB with the uploads it uses; the most is "
                        f"{MAX_TOTAL_BYTES // 1024 // 1024} MB.")
    return result


__all__ = ["INDEX", "MAX_FILES", "MAX_PROBLEMS", "MAX_TEXT_BYTES", "MAX_TOTAL_BYTES", "TEXT_EXTENSIONS",
           "PageCheck", "check_page", "extension", "file_kind"]
