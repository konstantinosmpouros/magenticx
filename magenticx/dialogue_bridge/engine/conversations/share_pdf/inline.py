"""The inline half of the Markdown a conversation PDF draws: a paragraph's text as styled spans.

Emphasis, code, strikethrough, links, pictures, formulas and citation numbers,
by CommonMark's rules where they matter (a ``*`` between spaces is a star, an
underscore inside a word an underscore). One pass over the text and one over
what it found, so broken or hostile Markdown costs no more than its length;
whatever does not parse stays the text it was.
"""
from __future__ import annotations

import html
import re
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from urllib.parse import quote, urlsplit

#: Round a citation's numbers while the text is parsed. Control characters are
#: taken out of every message first, so only the export itself can write one.
CITATION_MARK = "\x0f"

#: Longer paragraphs are shown as they are written: no person wrote them, and nobody reads them for their style.
_MAX_STYLED_CHARS = 40_000
_MAX_URL_CHARS = 2_000
_SAFE_SCHEMES = ("http", "https", "mailto")

_TOKEN = re.compile(
    r"""(?P<escape>\\[!-/:-@\[-`{-~])
      | (?P<code>`+)
      | (?P<cite>\x0f[\d,]{1,200}\x0f)
      | (?P<math>\$\$)
      | (?P<auto><(?:https?://|mailto:)[^\s<>]{1,2000}>)
      | (?P<comment><!--)
      | (?P<tag></?[a-zA-Z][a-zA-Z0-9-]{0,20}(?:\s[^<>]{0,500})?/?>)
      | (?P<url>https?://[^\s<>"'`|\\^{}\[\]]{1,2000})
      | (?P<entity>&(?:\#\d{1,7}|\#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});)
      | (?P<footnote>\[\^[^\]\s]{1,60}\])
      | (?P<open>!?\[)
      | (?P<close>\])
      | (?P<delimiter>\*+|_+|~+)
      | (?P<line>(?:\x20{2,}|\\)?\n)""",
    re.VERBOSE,
)
_TARGET = re.compile(
    r"\(\s{0,10}(?:<([^<>\n]{0,2000})>|([^\s()<>]{0,2000}(?:\([^\s()]{0,500}\)[^\s()<>]{0,2000}){0,5}))"
    r"(?:\s{1,10}(?:\"[^\"]{0,500}\"|'[^']{0,500}'|\([^()]{0,500}\)))?\s{0,10}\)"
)
_REFERENCE = re.compile(r"\[([^\[\]]{0,200})\]")
_PUNCTUATION = re.compile(r"[^\w\s]")


@dataclass(frozen=True)
class Span:
    """A piece of text in one style. ``formula``: the text is LaTeX. ``picture``: an address, the text its description."""

    text: str
    bold: bool = False
    italic: bool = False
    strike: bool = False
    code: bool = False
    raised: bool = False
    lowered: bool = False
    formula: bool = False
    link: str | None = None
    picture: str | None = None


def safe_url(raw: str) -> str | None:
    """An address a reader may open from the document, in plain ASCII; ``None`` for any but http(s) and mail."""
    url = raw.strip()
    if not url or len(url) > _MAX_URL_CHARS or re.search(r"[\x00-\x20\x7f]", url):
        return None
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    if parts.scheme.lower() not in _SAFE_SCHEMES or not (parts.netloc or (parts.scheme == "mailto" and parts.path)):
        return None
    return quote(url, safe="%:/?#[]@!$&'()*+,;=-._~")


@dataclass
class _Mark:
    """A run of ``*``, ``_`` or ``~`` that may open or close a style."""

    place: int
    character: str
    length: int
    opens: bool
    closes: bool


@dataclass
class _Reader:
    """One paragraph being read: its pieces, and the ranges of pieces each style covers."""

    source: str
    references: Mapping[str, str]
    pieces: list[Span] = field(default_factory=list)
    marks: list[_Mark] = field(default_factory=list)
    ranges: list[tuple[int, int, str]] = field(default_factory=list)
    links: list[tuple[int, int, str]] = field(default_factory=list)
    #: Open brackets: the piece each is, and how many marks stood before it.
    brackets: list[tuple[int, int]] = field(default_factory=list)
    tags: list[tuple[str, int]] = field(default_factory=list)

    def read(self) -> list[Span]:
        at = 0
        while (token := _TOKEN.search(self.source, at)) is not None:
            if token.start() > at:
                self._text(self.source[at : token.start()])
            at = self._token(token)
        self._text(self.source[at:])
        self._pair_marks(0)
        return self._styled()

    def _text(self, text: str) -> None:
        if text:
            self.pieces.append(Span(text))

    def _token(self, token: re.Match[str]) -> int:
        """Take in one token; returns where reading goes on."""
        kind, text, end = str(token.lastgroup), token.group(), token.end()
        match kind:
            case "escape":
                self._text(text[1])
            case "code" | "math":
                return self._fenced(text, end, formula=kind == "math")
            case "cite":
                self.pieces.append(Span(text.strip(CITATION_MARK).replace(",", ", "), raised=True))
            case "footnote":
                self.pieces.append(Span(text[2:-1], raised=True))
            case "auto":
                self.pieces.append(Span(text[1:-1].removeprefix("mailto:"), link=safe_url(text[1:-1])))
            case "comment":
                closing = self.source.find("-->", end)
                if closing < 0:
                    self._text(text)
                else:
                    return closing + 3
            case "tag":
                self._tag(text)
            case "url":
                return self._bare_url(token)
            case "entity":
                self._text(html.unescape(text).replace("\x00", ""))
            case "open":
                self.brackets.append((len(self.pieces), len(self.marks)))
                self._text(text)
            case "close":
                return self._close_bracket(end)
            case "delimiter":
                self._mark(token)
            case _:
                self._text(" " if text == "\n" else "\n")
        return end

    def _fenced(self, fence: str, end: int, *, formula: bool) -> int:
        """Inline code or a formula up to the same fence; without one, the fence is text."""
        closing = re.compile(r"\$\$" if formula else rf"(?<!`){fence}(?!`)").search(self.source, end)
        if closing is None:
            self._text(fence)
            return end
        inner = self.source[end : closing.start()].replace("\n", " ")
        if formula:
            self.pieces.append(Span(inner.strip(), formula=True))
        else:
            padded = len(inner) > 2 and inner[0] == inner[-1] == " " and bool(inner.strip())
            self.pieces.append(Span(inner[1:-1] if padded else inner, code=True))
        return closing.end()

    def _tag(self, text: str) -> None:
        """HTML is not drawn; only a line break and the few tags that are a style mean something."""
        name = re.sub(r"[^a-z0-9]", "", text.lower().split()[0])
        if name == "br":
            self._text("\n")
            return
        style = {"b": "bold", "strong": "bold", "i": "italic", "em": "italic", "s": "strike", "del": "strike",
                 "sup": "raised", "sub": "lowered", "code": "code", "kbd": "code"}.get(name)
        if style is None:
            return
        if not text.startswith("</"):
            self.tags.append((name, len(self.pieces)))
        elif self.tags and self.tags[-1][0] == name:
            self.ranges.append((self.tags.pop()[1], len(self.pieces), style))

    def _bare_url(self, token: re.Match[str]) -> int:
        """An address written as it is, without the punctuation that ends its sentence."""
        text = token.group().rstrip(".,;:!?*_~")
        while text.endswith(")") and text.count(")") > text.count("("):
            text = text[:-1].rstrip(".,;:!?*_~")
        self.pieces.append(Span(text, link=safe_url(text)))
        return token.start() + len(text)

    def _close_bracket(self, end: int) -> int:
        if not self.brackets:
            self._text("]")
            return end
        place, marks_before = self.brackets.pop()
        target = _TARGET.match(self.source, end)
        if target is not None:
            address, end = target.group(1) or target.group(2) or "", target.end()
        else:
            reference = _REFERENCE.match(self.source, end)
            known = self._known(reference.group(1) if reference else "", place)
            if known is None:
                self._text("]")
                return end
            address, end = known, reference.end() if reference else end
        self._link(place, marks_before, html.unescape(address))
        return end

    def _known(self, label: str, place: int) -> str | None:
        """The address of ``[words][label]`` or ``[label]``, from the document's own list of them."""
        if not self.references or len(self.pieces) - place > 50:
            return None
        label = label or "".join(piece.text for piece in self.pieces[place + 1 :])
        return self.references.get(" ".join(label.lower().split()))

    def _link(self, place: int, marks_before: int, address: str) -> None:
        picture = self.pieces[place].text == "!["
        self._pair_marks(marks_before)
        if picture:
            words = "".join(piece.text for piece in self.pieces[place + 1 :]).strip()
            del self.pieces[place:]
            self.ranges = [one for one in self.ranges if one[1] <= place]
            self.pieces.append(Span(words, picture=address))
            return
        self.pieces[place] = Span("")
        # A link holds no other link: the brackets round it are only brackets.
        self.brackets.clear()
        url = safe_url(address)
        if url:
            self.links.append((place, len(self.pieces), url))

    def _mark(self, token: re.Match[str]) -> None:
        text = token.group()
        before = self.source[token.start() - 1] if token.start() else " "
        after = self.source[token.end()] if token.end() < len(self.source) else " "
        tight_after = not after.isspace() and (
            not _PUNCTUATION.match(after) or before.isspace() or bool(_PUNCTUATION.match(before))
        )
        tight_before = not before.isspace() and (
            not _PUNCTUATION.match(before) or after.isspace() or bool(_PUNCTUATION.match(after))
        )
        opens, closes = tight_after, tight_before
        if text[0] == "_":
            opens = tight_after and (not tight_before or bool(_PUNCTUATION.match(before)))
            closes = tight_before and (not tight_after or bool(_PUNCTUATION.match(after)))
        if text[0] != "~" or len(text) == 2:
            self.marks.append(_Mark(len(self.pieces), text[0], len(text), opens, closes))
        self._text(text)

    def _pair_marks(self, first: int) -> None:
        """Pair the marks from ``first`` on, each closing one with the nearest that can open it."""
        openers: dict[str, list[_Mark]] = {"*": [], "_": [], "~": []}
        for mark in self.marks[first:]:
            waiting = openers[mark.character]
            while mark.closes and mark.length and waiting:
                opener = waiting[-1]
                # Any other mark opened inside this pair can no longer be closed.
                used = 2 if min(opener.length, mark.length) >= 2 else 1
                style = "strike" if mark.character == "~" else "bold" if used == 2 else "italic"
                self.ranges.append((opener.place, mark.place, style))
                for one in (opener, mark):
                    one.length -= used
                    self.pieces[one.place] = Span(one.character * one.length)
                for others in openers.values():
                    while others and others[-1].place > opener.place:
                        others.pop()
                if not opener.length:
                    waiting.pop()
            if mark.opens and mark.length:
                waiting.append(mark)
        del self.marks[first:]

    def _styled(self) -> list[Span]:
        """The pieces with the styles and links that cover them, neighbours of one style joined."""
        changes: dict[int, list[tuple[str, int]]] = {}
        for start, end, style in self.ranges:
            changes.setdefault(start, []).append((style, 1))
            changes.setdefault(end, []).append((style, -1))
        link_at: dict[int, str | None] = {}
        for start, end, url in self.links:
            link_at[start] = url
            link_at.setdefault(end, None)
        active = dict.fromkeys(("bold", "italic", "strike", "raised", "lowered", "code"), 0)
        link: str | None = None
        spans: list[Span] = []
        for place, piece in enumerate(self.pieces):
            for style, change in changes.get(place, ()):
                active[style] += change
            link = link_at.get(place, link)
            if not piece.text and piece.picture is None:
                continue
            styles = {style: True for style, depth in active.items() if depth > 0}
            span = replace(piece, **styles, link=piece.link or link)
            if spans and not span.formula and span.picture is None and replace(spans[-1], text=span.text) == span:
                span = replace(span, text=spans.pop().text + span.text)
            spans.append(span)
        return spans


def read_inline(source: str, references: Mapping[str, str] | None = None) -> list[Span]:
    """A paragraph's spans. ``references`` are the document's ``[label]: address`` lines."""
    if len(source) > _MAX_STYLED_CHARS:
        return [Span(source.replace(CITATION_MARK, " ").replace("\n", " "))]
    return _Reader(source, references or {}).read()


def plain_text(source: str) -> str:
    """A paragraph's words without any of their styles."""
    return "".join(span.text for span in read_inline(source) if not span.raised)


__all__ = ["CITATION_MARK", "Span", "plain_text", "read_inline", "safe_url"]
