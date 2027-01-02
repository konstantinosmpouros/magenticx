"""Styled spans set into lines by their measured width.

Words are kept whole where they fit, and some stay together: a number with the
unit after it ("700 €", "20 %", "4 km"), and the last word of a paragraph with
the one before it when it would stand alone as a single character. A word wider
than the line (an address, a long identifier) is divided.
"""
from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field, replace
from typing import Protocol

from engine.conversations.share_pdf.canvas import INK, INK_SOFT, Color, Page, Path
from engine.conversations.share_pdf.fonts import FontSet, FontStyle
from engine.conversations.share_pdf.inline import Span

_UNDERLINE: Color = (181, 181, 188)
_CODE_FILL: Color = (238, 238, 241)
#: What an inline code span keeps free on each side for its background.
_CODE_PADDING = 3.0

_PIECES = re.compile(r"\n|[ \t\u200b]+|[^ \t\n\u200b]+")
#: Scripts written without spaces: a line may end after any of their characters.
_UNSPACED = re.compile(r"[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]")
_UNIT = re.compile(
    r"(?:[€$£¥₹₺₽%‰°]|°[CF]|[kmcdμµnMGTP]?(?:m|g|l|L|s|W|Wh|B|Hz|V|A|J|N|Pa|bit)[²³23]?|km/h|m/s|kcal|cal|min|sec|h|d|px|pt|t"
    r"|ha|ppm|EUR|USD|GBP|CHF|euros?|Euros?|am|pm|a\.m|p\.m|Std|Min|Uhr|ευρώ|χλμ|χμ|μ|εκ|χιλ|τ\.μ|γρ|κιλά|κιλό|λ|λεπ|λεπτά|ώ|ώρες|δευτ"
    r"|π\.μ|μ\.μ|εκατ|δισ|τοις)[.,;:!?)\]»”…·]*"
)
_BEFORE_NUMBER = re.compile(r"[(\[«“]?[€$£¥§#№]")


@dataclass(frozen=True)
class Look:
    """How a block's plain text is set; its spans add their own styles."""

    size: float = 14.2
    leading: float = 22.4
    color: Color = INK
    bold: bool = False
    italic: bool = False


class Inset(Protocol):
    """Something drawn inside a line like a word: a formula."""

    width: float
    ascent: float
    descent: float

    def draw(self, page: Page, x: float, baseline: float) -> None: ...


@dataclass(frozen=True)
class Fragment:
    """A piece of one line in one style."""

    text: str
    width: float
    style: FontStyle = FontStyle()
    size: float = 0.0
    color: Color = INK
    rise: float = 0.0
    link: str | None = None
    strike: bool = False
    inset: Inset | None = None

    def continues(self, other: Fragment) -> bool:
        """Whether ``other`` after it can be drawn as one with it."""
        return self.inset is None and other.inset is None and replace(other, text=self.text, width=self.width) == self


@dataclass
class Line:
    """One set line: what is in it from left to right."""

    fragments: list[Fragment] = field(default_factory=list)

    @property
    def width(self) -> float:
        return sum(fragment.width for fragment in self.fragments)

    @property
    def text(self) -> str:
        return "".join(fragment.text for fragment in self.fragments)

    def reach(self) -> tuple[float, float]:
        """How far its formulas go over and under the baseline."""
        insets = [fragment.inset for fragment in self.fragments if fragment.inset is not None]
        return max((one.ascent for one in insets), default=0.0), max((one.descent for one in insets), default=0.0)

    def draw(self, page: Page, x: float, baseline: float) -> None:
        for fragment in self.fragments:
            _draw_fragment(page, fragment, x, baseline)
            x += fragment.width


def _draw_fragment(page: Page, fragment: Fragment, x: float, baseline: float) -> None:
    if fragment.inset is not None:
        fragment.inset.draw(page, x, baseline)
        return
    size = fragment.size
    start = x
    if fragment.style.code:
        page.fill(Path().rectangle(x, baseline - size * 0.98, fragment.width, size * 1.36, 4), _CODE_FILL)
        start += _CODE_PADDING
    page.text(start, baseline - fragment.rise, fragment.text, size, fragment.style, fragment.color)
    if fragment.link:
        page.rule(x, baseline + 2.6, fragment.width, _UNDERLINE)
        page.link(x, baseline - size, fragment.width, size * 1.35, fragment.link)
    if fragment.strike:
        page.rule(x, baseline - size * 0.3, fragment.width, fragment.color, 0.9)


@dataclass
class _Word:
    """Fragments no line may end between, and the space after them."""

    fragments: list[Fragment] = field(default_factory=list)
    space: Fragment | None = None
    ends_line: bool = False

    @property
    def width(self) -> float:
        return sum(fragment.width for fragment in self.fragments)

    @property
    def text(self) -> str:
        return "".join(fragment.text for fragment in self.fragments)


class Typesetter:
    """Sets spans into lines with one document's fonts."""

    def __init__(self, fonts: FontSet, formula: FormulaReader | None = None) -> None:
        self.fonts = fonts
        self.formula = formula

    def lines(self, spans: Iterable[Span], look: Look, width: float) -> list[Line]:
        """The spans as lines no wider than ``width``."""
        lines: list[Line] = [Line()]
        free = width
        pending: Fragment | None = None
        for word in self._kept_together(list(self._words(spans, look)), width):
            gap = pending.width if pending else 0.0
            if word.width > free - gap and lines[-1].fragments:
                lines.append(Line())
                free, gap, pending = width, 0.0, None
            pieces = [word.fragments] if word.width <= width else self._divided(word.fragments, width)
            for number, piece in enumerate(pieces):
                if number:
                    lines.append(Line())
                    free = width
                elif pending:
                    _append(lines[-1], pending)
                    free -= pending.width
                for fragment in piece:
                    _append(lines[-1], fragment)
                    free -= fragment.width
            pending = word.space
            if word.ends_line:
                lines.append(Line())
                free, pending = width, None
        while len(lines) > 1 and not lines[-1].fragments:
            lines.pop()
        return lines

    def lines_of(self, text: str, look: Look, width: float) -> list[Line]:
        """Plain words as lines."""
        return self.lines([Span(_one_spaced(text))], look, width)

    def one_line(self, text: str, look: Look, width: float) -> Line:
        """A text on one line, cut with an ellipsis where it does not fit."""
        text = _one_spaced(self.fonts.printable(text))
        style = FontStyle(bold=look.bold, italic=look.italic)
        whole = self.fonts.width(text, look.size, style)
        if whole > width:
            low, high = 0, len(text)
            while low < high:
                middle = (low + high + 1) // 2
                fits = self.fonts.width(f"{text[:middle].rstrip()}…", look.size, style) <= width
                low, high = (middle, high) if fits else (low, middle - 1)
            text = f"{text[:low].rstrip()}…"
            whole = self.fonts.width(text, look.size, style)
        return Line([Fragment(text, whole, style, look.size, look.color)])

    # ---------------------------------------------------------------- spans to words
    def _words(self, spans: Iterable[Span], look: Look) -> Iterator[_Word]:
        word = _Word()
        for span in spans:
            for text, fragment in self._fragments(span, look):
                if text == "\n":
                    word.ends_line = True
                elif fragment is not None and text.strip(" \t\u200b"):
                    if word.space or word.ends_line:
                        yield word
                        word = _Word()
                    word.fragments.append(fragment)
                elif fragment is not None and word.fragments and not word.space:
                    word.space = fragment
                if word.ends_line:
                    yield word
                    word = _Word()
        if word.fragments:
            yield word

    def _fragments(self, span: Span, look: Look) -> Iterator[tuple[str, Fragment | None]]:
        if span.formula and self.formula is not None:
            inset = self.formula(span.text, look.size, look.color)
            if inset is not None:
                yield "x", Fragment("", inset.width, inset=inset)
                return
            span = replace(span, formula=False, code=True)
        span = replace(span, text=self.fonts.printable(span.text))
        style = FontStyle(look.bold or span.bold, look.italic or span.italic, span.code)
        small = span.raised or span.lowered
        size = look.size * (0.68 if small else 0.93 if span.code else 1.0)
        base = Fragment(
            "", 0.0, style, size, INK_SOFT if span.raised else look.color,
            rise=look.size * (0.38 if span.raised else -0.14 if span.lowered else 0.0), link=span.link, strike=span.strike,
        )
        if span.code:
            # Inline code is one thing with one background; only its own spaces may end a line.
            for part in re.findall(r"\S+|\s+", span.text) or [""]:
                text = part if not part.isspace() else " "
                extra = 2 * _CODE_PADDING if text != " " else 0.0
                made = replace(base, text=text, width=self.fonts.width(text, size, style) + extra)
                yield text, made if text != " " else replace(made, style=FontStyle(), width=size * 0.3)
            return
        for piece in _PIECES.findall(span.text):
            if piece == "\n":
                yield "\n", None
            elif piece[0] in " \t\u200b":
                space = "" if piece.strip(" \t") else " "
                yield " ", replace(base, text=space, width=self.fonts.width(space, size, style))
            else:
                for part in _breakable(piece):
                    yield part, replace(base, text=part, width=self.fonts.width(part, size, style))
                    if part is not piece and _UNSPACED.match(part[-1]):
                        yield " ", replace(base, text="", width=0.0)

    def _kept_together(self, words: list[_Word], width: float) -> Iterator[_Word]:
        """The words, those that must share a line joined into one."""
        at = 0
        while at < len(words):
            word = words[at]
            while at + 1 < len(words) and _belongs_to(word, words[at + 1], last=at + 2 == len(words)):
                after = words[at + 1]
                if word.width + word.space.width + after.width > width:
                    break
                word = _Word([*word.fragments, word.space, *after.fragments], after.space, after.ends_line)
                at += 1
            yield word
            at += 1

    def _divided(self, fragments: list[Fragment], width: float) -> list[list[Fragment]]:
        """A word wider than the line, cut where it is full; never so that one character is left over."""
        rows: list[list[Fragment]] = [[]]
        free = width
        for fragment in fragments:
            if fragment.inset is not None or not fragment.text:
                if fragment.width > free and rows[-1]:
                    rows.append([])
                    free = width
                rows[-1].append(fragment)
                free -= fragment.width
                continue
            padding = 2 * _CODE_PADDING if fragment.style.code else 0.0
            text = fragment.text
            while text:
                count, used = self._fitting(text, fragment, free - padding)
                if count < len(text) and len(text) - count < 2 and count > 2:
                    count -= 1
                    used = self.fonts.width(text[:count], fragment.size, fragment.style)
                if count == 0 and rows[-1]:
                    rows.append([])
                    free = width
                    continue
                count = max(count, 1)
                used = used or self.fonts.width(text[:count], fragment.size, fragment.style)
                rows[-1].append(replace(fragment, text=text[:count], width=used + padding))
                text, free = text[count:], free - used - padding
                if text:
                    rows.append([])
                    free = width
        return rows

    def _fitting(self, text: str, fragment: Fragment, width: float) -> tuple[int, float]:
        """How many characters fit, and how wide they are; an address ends after a slash or a mark when it can."""
        used, count, good = 0.0, 0, (0, 0.0)
        for character in text:
            advance = self.fonts.width(character, fragment.size, fragment.style)
            if used + advance > width:
                break
            used, count = used + advance, count + 1
            if character in "/-_.,&?=:;" and count > 4:
                good = (count, used)
        if count == len(text):
            return count, used
        return good if good[0] > count * 0.6 else (count, used)


class FormulaReader(Protocol):
    """Reads LaTeX into something a line can hold; ``None`` when it cannot be drawn."""

    def __call__(self, source: str, size: float, color: Color) -> Inset | None: ...


def _one_spaced(text: str) -> str:
    """The text on one line with single spaces; those that hold words together stay as they are."""
    return re.sub(r"[^\S\u00a0]+", " ", text).strip()


def _breakable(piece: str) -> list[str]:
    """A word, divided into characters where its script lets a line end anywhere."""
    if not _UNSPACED.search(piece):
        return [piece]
    return re.findall(r"[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef][、。，．！？）」』】]*|[^\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]+", piece)


def _belongs_to(word: _Word, after: _Word, *, last: bool) -> bool:
    """Whether a line may not end between two words."""
    if word.space is None or word.ends_line:
        return False
    text, following = word.text, after.text
    if not text or not following:
        return False
    if last and len(following) < 3 and len(re.sub(r"\W", "", following)) < 2:
        return True
    if text[-1].isdigit():
        return _UNIT.fullmatch(following) is not None or bool(re.fullmatch(r"\d{3}(?:[.,]\d+)?", following) and re.search(r"(?:^|\D)\d{1,3}$", text))
    return bool(_BEFORE_NUMBER.fullmatch(text)) and following[0].isdigit()


def _append(line: Line, fragment: Fragment) -> None:
    last = line.fragments[-1] if line.fragments else None
    if last is not None and not last.style.code and last.continues(fragment):
        line.fragments[-1] = replace(last, text=last.text + fragment.text, width=last.width + fragment.width)
    else:
        line.fragments.append(fragment)


__all__ = ["FormulaReader", "Fragment", "Inset", "Line", "Look", "Typesetter"]
