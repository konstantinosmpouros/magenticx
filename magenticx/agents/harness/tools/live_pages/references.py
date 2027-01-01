"""What a live page's own text points to, read the way a browser would.

The agent never lists what its page uses: ``present_page`` reads the page's
HTML, CSS, SVG and scripts and finds it. Two readings, for two questions:

* **What does the browser load or open?** (:func:`references`) The addresses in
  the places that load something (``src``, ``srcset``, ``poster``, the ``href``
  of links, stylesheets and SVG ``image``/``use``, CSS ``url()`` and
  ``@import``) or that open something. Each must lead to a file of the page or
  to an upload. An address anywhere else (a sentence, a comment, a script's
  string) is only text and is left alone.
* **Which uploads does it use?** (:func:`mentions`) A script puts its photos on
  the page by name, where no attribute shows them, so an upload counts as used
  when its name stands anywhere in the page's text, in any of the ways a name
  is written there.

The HTML reader is the standard library's: it never fails on broken markup.
Nothing here is a security boundary. What a page may do is decided by the
headers it is served with (the bridge's live route); this only tells the agent
early what would not work there.
"""
from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from dataclasses import dataclass
from html import unescape
from html.parser import HTMLParser
from typing import Literal
from urllib.parse import unquote

#: Attributes a browser loads from, by any element that has them.
_LOADED = frozenset({"src", "poster", "background"})
#: ... that hold a list of candidates.
_CANDIDATES = frozenset({"srcset", "imagesrcset"})
#: Elements whose ``href`` loads (link, image, use) or opens (a, area) something.
_HREF = frozenset({"link", "image", "use", "a", "area", "feimage"})
#: Elements the page is served without: a frame, a plugin, a changed base address.
_REFUSED_ELEMENTS = {
    "iframe": "a frame (<iframe>) does not load in a live page",
    "frame": "a frame does not load in a live page",
    "object": "an <object> does not load in a live page",
    "embed": "an <embed> does not load in a live page",
    "base": "a <base> has no effect in a live page: write each address from its own file",
}
#: Schemes that load nothing from elsewhere.
_OWN_SCHEMES = frozenset({"data", "blob", "javascript", "about"})
_SCHEME = re.compile(r"([a-zA-Z][a-zA-Z0-9+.\-]*):")

# Quantifiers are possessive, and no reading runs past the next opening, so a
# file made of openings that never close is still read once, start to end.
_CSS_COMMENT = re.compile(r"/\*.*?(?:\*/|\Z)", re.DOTALL)
_CSS_NAMESPACE = re.compile(r"@namespace\b[^;]*+;?", re.IGNORECASE)
_CSS_STRING = r"\"((?:[^\"\\]|\\.)*+)\"|'((?:[^'\\]|\\.)*+)'"
_CSS_URL = re.compile(rf"url\(\s*+(?:{_CSS_STRING}|((?:[^()\"'\s\\]|\\.)*+))\s*+\)", re.IGNORECASE | re.DOTALL)
_CSS_IMPORT = re.compile(rf"@import\s*+(?:{_CSS_STRING})", re.IGNORECASE | re.DOTALL)
_CSS_ESCAPE = re.compile(r"\\(?:([0-9a-fA-F]{1,6})\s?|(.))", re.DOTALL)
_REFRESH_URL = re.compile(r"url\s*+=\s*+[\"']?([^\"']*+)", re.IGNORECASE)
_JS_ESCAPES = re.compile(r"(?:\\u[0-9a-fA-F]{4})+")

#: How much of a file the HTML reader gets at a time, and the longest unfinished end it completes.
_PIECE = 256 * 1024
_LONGEST_TAIL = 4 * 1024

ReferenceState = Literal["inside", "external", "outside", "nothing"]


@dataclass(frozen=True)
class Resolved:
    """Where an address leads: ``path`` (in the page's tree) only when ``inside``."""

    state: ReferenceState
    path: str = ""


def _css_text(value: str) -> str:
    """A CSS string or address without its escapes (``\\20`` is a space)."""
    def plain(match: re.Match[str]) -> str:
        code, char = match.groups()
        if code is None:
            return "" if char == "\n" else char
        point = int(code, 16)
        return chr(point) if 0 < point <= 0x10FFFF and not 0xD800 <= point <= 0xDFFF else "\ufffd"

    return _CSS_ESCAPE.sub(plain, value)


def css_references(css: str) -> Iterator[str]:
    """The addresses a stylesheet loads: ``url(…)`` and ``@import``."""
    css = _CSS_NAMESPACE.sub("", _CSS_COMMENT.sub(" ", css))
    for pattern in (_CSS_URL, _CSS_IMPORT):
        for match in pattern.finditer(css):
            yield _css_text(next((group for group in match.groups() if group is not None), ""))


def srcset_references(value: str) -> Iterator[str]:
    """The addresses of a ``srcset``, split as the HTML standard does: an
    address ends at a space, so a comma may be inside it (``data:`` has one)."""
    position, end = 0, len(value)
    while position < end:
        while position < end and (value[position].isspace() or value[position] == ","):
            position += 1
        start = position
        while position < end and not value[position].isspace():
            position += 1
        address = value[start:position]
        if address.endswith(","):
            address = address.rstrip(",")
        else:  # its descriptors (2x, 480w), up to the next comma
            comma = value.find(",", position)
            position = end if comma < 0 else comma
        if address:
            yield address


class _MarkupReader(HTMLParser):
    """Collects the addresses and the refusals of one HTML or SVG file."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.addresses: list[str] = []
        self.problems: list[str] = []
        self._in_style = False
        self._style: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _REFUSED_ELEMENTS:
            self.problems.append(_REFUSED_ELEMENTS[tag])
            return
        self._in_style = tag == "style"
        values = {name: value for name, value in reversed(attrs) if value is not None}  # the first one counts
        for name, value in values.items():
            if name in _LOADED or (name in ("href", "xlink:href") and tag in _HREF):
                self.addresses.append(value)
            elif name in _CANDIDATES:
                self.addresses.extend(srcset_references(value))
            elif name == "style":
                self.addresses.extend(css_references(value))
            elif name in ("action", "formaction") and resolve("", value).state == "external":
                self.problems.append("a form cannot send anything anywhere: handle its button in a script")
        if tag == "script" and values.get("type", "").strip().lower() in ("module", "importmap"):
            self.problems.append('a module script (type="module") does not run in a live page: use a plain <script>')
        if tag == "meta" and values.get("http-equiv", "").strip().lower() == "refresh":
            target = _REFRESH_URL.search(values.get("content", ""))
            if target:
                self.addresses.append(target.group(1))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        self._in_style = False

    def handle_endtag(self, tag: str) -> None:
        if tag == "style":
            self._in_style = False

    def handle_data(self, data: str) -> None:
        if self._in_style:
            self._style.append(data)

    def read(self, text: str) -> None:
        """Read the whole file, in pieces.

        What an opening that never closes leaves behind is not handed to
        ``close()`` when it is long: that reads it again from every opening in
        it, which takes hours on a file made of them. A browser would swallow
        that part of the page, so it is something to fix.
        """
        for start in range(0, len(text), _PIECE):
            self.feed(text[start:start + _PIECE])
        if len(self.rawdata) > _LONGEST_TAIL:
            line, _ = self.getpos()
            self.problems.append(f"a tag, a comment or a script that starts on line {line} is never closed")
        else:
            self.close()
        self.addresses.extend(css_references("".join(self._style)))


def references(text: str, kind: Literal["markup", "css"]) -> tuple[list[str], list[str]]:
    """The addresses one file loads or opens, and what it holds that cannot work at all."""
    if kind == "css":
        return list(css_references(text)), []
    reader = _MarkupReader()
    reader.read(text)
    return reader.addresses, list(dict.fromkeys(reader.problems))


def resolve(file_path: str, address: str) -> Resolved:
    """Where ``address``, written in the file at ``file_path``, leads.

    Paths are in the page's tree (``output/naxos/index.html``). Percent
    encoding is undone, a query or a fragment dropped, and ``..`` followed; an
    address that climbs out of the tree, or starts at the site's root, is
    ``outside``.
    """
    address = re.sub(r"[\t\r\n]", "", address).strip(" \f\x00")
    if not address or address.startswith("#"):
        return Resolved("nothing")
    scheme = _SCHEME.match(address)
    if scheme:
        return Resolved("nothing" if scheme.group(1).lower() in _OWN_SCHEMES else "external")
    # A browser reads a backslash as a slash.
    path = re.split(r"[?#]", address, maxsplit=1)[0].replace("\\", "/")
    if path.startswith("//"):
        return Resolved("external")
    if not path:
        return Resolved("nothing")
    if path.startswith("/"):
        return Resolved("outside")
    segments = file_path.split("/")[:-1]
    for segment in unicodedata.normalize("NFC", unquote(path)).split("/"):
        if segment == "..":
            if not segments:
                return Resolved("outside")
            segments.pop()
        elif segment not in ("", "."):
            segments.append(segment)
    return Resolved("inside", "/".join(segments))


def readings(text: str) -> tuple[str, ...]:
    """A file's text in each way a name can be written in it: as it is, percent
    encoded, with HTML entities, and with a script's ``\\u0395`` escapes."""
    def plain(match: re.Match[str]) -> str:
        units = bytes.fromhex(match.group().replace("\\u", ""))
        return units.decode("utf-16-be", errors="replace")

    found = dict.fromkeys((text, unquote(text), unescape(text), _JS_ESCAPES.sub(plain, text)))
    return tuple(found)


def mentions(name: str, texts: tuple[str, ...]) -> bool:
    """Whether a file name stands in one of the ``readings`` on its own, not as
    the end of a longer one (``a.jpg`` is not in ``data.jpg``)."""
    if not any(name in text for text in texts):
        return False
    whole = re.compile(rf"(?<![\w.\-]){re.escape(name)}(?![\w\-])")
    return any(whole.search(text) for text in texts)


__all__ = ["Resolved", "css_references", "mentions", "readings", "references", "resolve", "srcset_references"]
