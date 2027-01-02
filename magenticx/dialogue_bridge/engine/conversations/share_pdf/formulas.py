"""Formulas: the LaTeX an answer writes between ``$$``, set as shapes and letters.

No LaTeX runs here. This reads the part of it that answers use (fractions,
powers and indices, roots, sums with their limits, Greek, matrices and cases,
brackets that grow, text) and sets it with the document's own fonts. A formula
with anything else in it is not guessed at: ``read_formula`` answers ``None``
and the caller shows its source.
"""
from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from engine.conversations.share_pdf.canvas import Color, Page, Path
from engine.conversations.share_pdf.fonts import FontSet, FontStyle

_MAX_CHARS = 4_000
_MAX_DEPTH = 24
_TOKEN = re.compile(r"\\(?:[A-Za-z]+\*?|.)|\s+|[^\\\s]", re.DOTALL)

_GREEK = {
    name: unicodedata.lookup(f"GREEK SMALL LETTER {name.upper()}")
    for name in ("alpha", "beta", "gamma", "delta", "zeta", "eta", "theta", "iota", "kappa", "mu", "nu", "xi", "omicron",
                 "pi", "rho", "sigma", "tau", "upsilon", "chi", "psi", "omega")
} | {
    name.capitalize(): unicodedata.lookup(f"GREEK CAPITAL LETTER {name.upper()}")
    for name in ("gamma", "delta", "theta", "xi", "pi", "sigma", "upsilon", "phi", "psi", "omega")
} | {
    "epsilon": "ε", "varepsilon": "ε", "phi": "φ", "varphi": "φ", "lambda": "λ", "Lambda": "Λ", "vartheta": "ϑ",
    "varrho": "ϱ", "varsigma": "ς",
}
_LETTERS = _GREEK | {
    "infty": "∞", "partial": "∂", "nabla": "∇", "hbar": "ħ", "ell": "ℓ", "Re": "ℜ", "Im": "ℑ", "aleph": "ℵ", "emptyset": "∅",
    "varnothing": "∅", "forall": "∀", "exists": "∃", "neg": "¬", "lnot": "¬", "angle": "∠", "degree": "°", "circ": "∘",
    "prime": "′", "ldots": "…", "dots": "…", "cdots": "⋯", "vdots": "⋮", "ddots": "⋱", "%": "%", "$": "$", "#": "#",
    "&": "&", "_": "_", "{": "{", "}": "}", "|": "‖", "euro": "€", "top": "⊤", "bot": "⊥", "triangle": "△", "dotsc": "…",
    "dotsb": "⋯", "lbrace": "{", "rbrace": "}", "vert": "|", "Vert": "‖", "langle": "⟨", "rangle": "⟩", "lfloor": "⌊",
    "rfloor": "⌋", "lceil": "⌈", "rceil": "⌉", "checkmark": "✓", "star": "⋆", "ast": "∗", "backslash": "\\",
}
#: Signs set with space on both sides.
_RELATIONS = {
    "times": "×", "cdot": "·", "div": "÷", "pm": "±", "mp": "∓", "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "neq": "≠",
    "ne": "≠", "approx": "≈", "equiv": "≡", "sim": "∼", "simeq": "≃", "cong": "≅", "propto": "∝", "ll": "≪", "gg": "≫",
    "in": "∈", "notin": "∉", "ni": "∋", "subset": "⊂", "subseteq": "⊆", "supset": "⊃", "supseteq": "⊇", "cup": "∪",
    "cap": "∩", "setminus": "∖", "land": "∧", "wedge": "∧", "lor": "∨", "vee": "∨", "oplus": "⊕", "otimes": "⊗", "to": "→",
    "rightarrow": "→", "leftarrow": "←", "gets": "←", "leftrightarrow": "↔", "Rightarrow": "⇒", "Leftarrow": "⇐",
    "implies": "⇒", "iff": "⇔", "Leftrightarrow": "⇔", "mapsto": "↦", "longrightarrow": "⟶", "uparrow": "↑",
    "downarrow": "↓", "perp": "⊥", "parallel": "∥", "mid": "∣", "therefore": "∴", "because": "∵", "bullet": "∙",
    "leqslant": "≤", "geqslant": "≥", "models": "⊨", "vdash": "⊢", "coloneqq": "≔",
}
_BIG = {"sum": "∑", "prod": "∏", "coprod": "∐", "bigcup": "⋃", "bigcap": "⋂", "int": "∫", "iint": "∬", "iiint": "∭", "oint": "∮"}
_SIDE_LIMITS = ("int", "iint", "iiint", "oint")
_FUNCTIONS = (
    "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "lg", "exp",
    "det", "dim", "ker", "deg", "arg", "gcd", "Pr", "hom",
)
_LIMIT_FUNCTIONS = ("lim", "max", "min", "sup", "inf", "limsup", "liminf", "argmax", "argmin")
_SPACES = {",": 0.17, ":": 0.22, ";": 0.28, "!": -0.1, " ": 0.28, "quad": 1.0, "qquad": 2.0, "enspace": 0.5, "thinspace": 0.17}
_IGNORED = ("displaystyle", "textstyle", "scriptstyle", "limits", "nolimits", "nonumber", "notag", "bigl", "bigr", "Bigl", "Bigr",
            "big", "Big", "bigg", "Bigg", "biggl", "biggr", "middle")
_ACCENTS = {"hat": "^", "widehat": "^", "tilde": "~", "widetilde": "~", "dot": "˙", "ddot": "¨"}
_BLACKBOARD = dict(zip("RNZQCPE", "ℝℕℤℚℂℙ𝔼", strict=True))
_GRIDS = {"matrix": ("", ""), "pmatrix": ("(", ")"), "bmatrix": ("[", "]"), "vmatrix": ("|", "|"), "Bmatrix": ("{", "}"),
          "Vmatrix": ("‖", "‖"), "cases": ("{", ""), "aligned": ("", ""), "align": ("", ""), "align*": ("", ""),
          "array": ("", ""), "gathered": ("", ""), "split": ("", ""), "equation": ("", ""), "equation*": ("", "")}


class _Unreadable(Exception):
    """The formula holds something this cannot set."""


@dataclass(frozen=True)
class Box:
    """A set piece of a formula; its baseline is where a line of text has its own."""

    width: float
    ascent: float
    descent: float
    draw: Callable[[Page, float, float], None]


class _Setter:
    """Makes boxes, with one document's fonts and one colour."""

    def __init__(self, fonts: FontSet, color: Color) -> None:
        self.fonts = fonts
        self.color = color

    def text(self, text: str, size: float, style: FontStyle = FontStyle(), pad: float = 0.0) -> Box:
        width = self.fonts.width(text, size, style)
        low = any(character in "gjpqyβγζημξρφχψς()[]{},;|∫/" for character in text)
        tall = any(not character.islower() or character in "bdfhijkltβδζθλξφψ" for character in text)
        return Box(width + 2 * pad, size * (0.74 if tall else 0.55), size * (0.22 if low else 0.02),
                   lambda page, x, y: _write(page, x + pad, y, text, size, style, self.color))

    def space(self, width: float) -> Box:
        return Box(width, 0, 0, lambda page, x, y: None)

    def row(self, boxes: Sequence[Box]) -> Box:
        def draw(page: Page, x: float, y: float) -> None:
            for box in boxes:
                box.draw(page, x, y)
                x += box.width

        return Box(sum(box.width for box in boxes), max((box.ascent for box in boxes), default=0.0),
                   max((box.descent for box in boxes), default=0.0), draw)

    def scripts(self, base: Box, above: Box | None, below: Box | None, size: float) -> Box:
        """A power and an index beside their base."""
        up = max(base.ascent - size * 0.32, size * 0.34)
        down = max(base.descent, size * 0.1) + size * 0.14
        if above and below and up - above.descent < below.ascent - down + size * 0.08:
            down = below.ascent + size * 0.08 - up + above.descent
        gap = size * 0.05

        def draw(page: Page, x: float, y: float) -> None:
            base.draw(page, x, y)
            if above:
                above.draw(page, x + base.width + gap, y - up)
            if below:
                below.draw(page, x + base.width + gap, y + down)

        wide = max(box.width if box else 0.0 for box in (above, below))
        return Box(base.width + gap + wide + gap, max(base.ascent, up + above.ascent if above else 0),
                   max(base.descent, down + below.descent if below else 0), draw)

    def limits(self, base: Box, above: Box | None, below: Box | None, size: float) -> Box:
        """Limits over and under their sign."""
        width = max(box.width if box else 0.0 for box in (base, above, below))
        gap = size * 0.14

        def draw(page: Page, x: float, y: float) -> None:
            base.draw(page, x + (width - base.width) / 2, y)
            if above:
                above.draw(page, x + (width - above.width) / 2, y - base.ascent - gap - above.descent)
            if below:
                below.draw(page, x + (width - below.width) / 2, y + base.descent + gap + below.ascent)

        return Box(width, base.ascent + (gap + above.ascent + above.descent if above else 0),
                   base.descent + (gap + below.ascent + below.descent if below else 0), draw)

    def fraction(self, top: Box, bottom: Box, size: float, *, line: bool = True) -> Box:
        axis, gap, side = size * 0.27, size * 0.16, size * 0.1
        width = max(top.width, bottom.width) + 2 * side

        def draw(page: Page, x: float, y: float) -> None:
            top.draw(page, x + (width - top.width) / 2, y - axis - gap - top.descent)
            bottom.draw(page, x + (width - bottom.width) / 2, y - axis + gap + bottom.ascent)
            if line:
                page.rule(x, y - axis - size * 0.03, width, self.color, size * 0.06)

        return Box(width, axis + gap + top.descent + top.ascent, gap - axis + bottom.ascent + bottom.descent, draw)

    def root(self, inner: Box, size: float, degree: Box | None) -> Box:
        over, sign = inner.ascent + size * 0.16, size * 0.52
        before = max(0.0, degree.width - sign * 0.45) if degree else 0.0

        def draw(page: Page, x: float, y: float) -> None:
            start = x + before
            low, top = y + inner.descent + size * 0.02, y - over
            hook = Path().move(start, low - (low - top) * 0.42).line(start + sign * 0.2, low - (low - top) * 0.5)
            hook.line(start + sign * 0.5, low).line(start + sign * 0.9, top).line(start + sign + inner.width + size * 0.08, top)
            page.stroke(hook, self.color, size * 0.065)
            inner.draw(page, start + sign, y)
            if degree:
                degree.draw(page, x, low - (low - top) * 0.55)

        return Box(before + sign + inner.width + size * 0.1, over + size * 0.05, inner.descent + size * 0.05, draw)

    def fenced(self, left: str, inner: Box, right: str, size: float) -> Box:
        """Brackets as tall as what they hold."""
        axis = size * 0.27
        half = max(inner.ascent - axis, inner.descent + axis, size * 0.46) + size * 0.06
        sides = [self._fence(mark, half, size, turned) for mark, turned in ((left, False), (right, True))]

        def draw(page: Page, x: float, y: float) -> None:
            for box in (sides[0], inner, sides[1]):
                box.draw(page, x, y)
                x += box.width

        return Box(sum(box.width for box in (*sides, inner)), half + axis, half - axis, draw)

    def _fence(self, mark: str, half: float, size: float, turned: bool) -> Box:
        if mark in ("", "."):
            return self.space(size * 0.06)
        axis, pen = size * 0.27, size * 0.075
        wide = {"|": 0.24, "‖": 0.36, "{": 0.5, "}": 0.5}.get(mark, 0.36) * size

        def draw(page: Page, x: float, y: float) -> None:
            top, low, middle = y - axis - half, y - axis + half, y - axis

            def at(share: float) -> float:
                """Across the bracket: 0 is its open side, 1 its back, whichever way it is turned."""
                return x + wide * ((0.2 + 0.6 * share) if turned else (0.8 - 0.6 * share))

            path = Path()
            if mark in "()":
                path.move(at(0), top).curve((at(1.25), top + half * 0.6), (at(1.25), low - half * 0.6), (at(0), low))
            elif mark in "{}":
                turn = min(half * 0.4, size * 0.3)
                path.move(at(0), top).curve((at(0.5), top), (at(0.5), top), (at(0.5), top + turn)).line(at(0.5), middle - turn)
                path.curve((at(0.5), middle), (at(0.5), middle), (at(1), middle))
                path.curve((at(0.5), middle), (at(0.5), middle), (at(0.5), middle + turn)).line(at(0.5), low - turn)
                path.curve((at(0.5), low), (at(0.5), low), (at(0), low))
            elif mark in "⟨⟩":
                path.move(at(0), top).line(at(1), middle).line(at(0), low)
            elif mark in "|‖":
                for place in ((0.5,) if mark == "|" else (0.15, 0.85)):
                    path.move(at(place), top).line(at(place), low)
            else:
                path.move(at(0), top) if mark not in "⌊⌋" else path.move(at(1), top)
                path.line(at(1), top).line(at(1), low)
                if mark not in "⌈⌉":
                    path.line(at(0), low)
            page.stroke(path, self.color, pen)

        return Box(wide, half + axis, half - axis, draw)

    def grid(self, rows: list[list[Box]], size: float, *, paired: bool, left: bool) -> Box:
        """Cells in columns. ``paired``: right and left in turns, so that equations meet at their signs."""
        columns = max(len(row) for row in rows)
        widths = [max((row[at].width for row in rows if at < len(row)), default=0.0) for at in range(columns)]
        apart = 0.0 if paired else size * 0.9
        heights = [(max((box.ascent for box in row), default=0.0) or size * 0.7, max((box.descent for box in row), default=0.0))
                   for row in rows]
        between = size * 0.42
        total = sum(up + down for up, down in heights) + between * (len(rows) - 1)
        top = total / 2 + size * 0.27

        def draw(page: Page, x: float, y: float) -> None:
            at = y - top
            for row, (up, down) in zip(rows, heights, strict=True):
                place = x
                for column, box in enumerate(row):
                    share = (1 - column % 2) if paired else 0.0 if left else 0.5
                    box.draw(page, place + (widths[column] - box.width) * share, at + up)
                    place += widths[column] + apart
                at += up + down + between

        return Box(sum(widths) + apart * (columns - 1), top, total - top, draw)

    def over(self, inner: Box, mark: str, size: float) -> Box:
        """A bar, an arrow or an accent over something."""
        y_over = inner.ascent + size * 0.1

        def draw(page: Page, x: float, y: float) -> None:
            inner.draw(page, x, y)
            if mark in ("bar", "vec", "under"):
                line = y + inner.descent + size * 0.1 if mark == "under" else y - y_over
                page.rule(x, line, inner.width, self.color, size * 0.055)
                if mark == "vec":
                    tip = Path().move(x + inner.width - size * 0.14, line - size * 0.09).line(x + inner.width, line + size * 0.03)
                    page.stroke(tip.line(x + inner.width - size * 0.14, line + size * 0.15), self.color, size * 0.055)
                return
            wide = self.fonts.width(mark, size, FontStyle())
            # How high each accent floats in its own glyph, so that all sit just over the letter.
            lift = {"^": 0.4, "~": 0.2}.get(mark, 0.52) * size
            page.text(x + (inner.width - wide) / 2, y - inner.ascent + lift, mark, size, FontStyle(), self.color)

        return Box(inner.width, y_over + size * 0.16, inner.descent + (size * 0.18 if mark == "under" else 0), draw)


def _write(page: Page, x: float, y: float, text: str, size: float, style: FontStyle, color: Color) -> None:
    """Write on the page; where the text ends does not matter here."""
    page.text(x, y, text, size, style, color)


class _Reader:
    """Reads the tokens from left to right into boxes."""

    def __init__(self, source: str, setter: _Setter) -> None:
        self.tokens = _TOKEN.findall(source)
        self.at = 0
        self.setter = setter
        self.depth = 0

    # ------------------------------------------------------------ tokens
    def _peek(self) -> str:
        while self.at < len(self.tokens) and self.tokens[self.at].isspace():
            self.at += 1
        return self.tokens[self.at] if self.at < len(self.tokens) else ""

    def _take(self) -> str:
        token = self._peek()
        self.at += 1
        return token

    def _expect(self, token: str) -> None:
        if self._take() != token:
            raise _Unreadable

    def _raw(self) -> str:
        """A group's text as it is written: a name, or words in ``\\text``."""
        self._expect("{")
        text, depth = "", 1
        while self.at < len(self.tokens):
            token = self.tokens[self.at]
            self.at += 1
            depth += {"{": 1, "}": -1}.get(token, 0)
            if not depth:
                return text
            text += token[1] if token in ("\\%", "\\$", "\\&", "\\_", "\\#", "\\ ", "\\,") else token
        raise _Unreadable

    # ------------------------------------------------------------ grammar
    def row(self, size: float, ends: tuple[str, ...] = ("",)) -> Box:
        """Everything up to one of ``ends``, which is left for the caller."""
        self.depth += 1
        if self.depth > _MAX_DEPTH:
            raise _Unreadable
        boxes: list[Box] = []
        while (token := self._peek()) not in ends:
            if not token:
                raise _Unreadable
            boxes.append(self._with_scripts(size, first=not boxes))
        self.depth -= 1
        return self.setter.row(boxes)

    def _with_scripts(self, size: float, *, first: bool) -> Box:
        token = self._peek()
        name = token[1:] if token.startswith("\\") else ""
        base = self.setter.space(0) if token in ("^", "_") else self._atom(size, first=first)
        above = below = None
        primes = 0
        while (mark := self._peek()) and (mark in "^_'" or mark in ("\\limits", "\\nolimits")):
            self._take()
            if mark == "'":
                primes += 1
            elif mark == "^" and above is None:
                above = self._argument(size * 0.7)
            elif mark == "_" and below is None:
                below = self._argument(size * 0.7)
            elif mark in "^_":
                raise _Unreadable
        if primes:
            prime = self.setter.text("′" * primes, size * 0.8)
            above = self.setter.row([prime, above]) if above else prime
        if above is None and below is None:
            return base
        stacked = (name in _BIG and name not in _SIDE_LIMITS) or name in _LIMIT_FUNCTIONS or name in ("underbrace", "overbrace")
        made = (self.setter.limits if stacked else self.setter.scripts)(base, above, below, size)
        return self.setter.row([made, self.setter.space(size * 0.12)]) if stacked else made

    def _argument(self, size: float) -> Box:
        """A group, or the one thing that stands for it."""
        if self._peek() == "{":
            self._take()
            inner = self.row(size, ("}",))
            self._expect("}")
            return inner
        return self._atom(size, first=True)

    def _atom(self, size: float, *, first: bool = False) -> Box:
        token = self._take()
        if not token:
            raise _Unreadable
        if token == "{":
            inner = self.row(size, ("}",))
            self._expect("}")
            return inner
        if token.startswith("\\") and len(token) > 1:
            return self._command(token[1:], size, first=first)
        if token in "=<>+-*":
            return self._sign({"-": "−", "*": "∗"}.get(token, token), size, first=first and token in "+-")
        if token in ("}", "&", "^", "_", "~") or ord(token) < 32:
            if token == "~":
                return self.setter.space(size * 0.28)
            raise _Unreadable
        if token.isdigit():
            while self.at < len(self.tokens) and (self.tokens[self.at].isdigit() or (
                    self.tokens[self.at] in ".," and self.at + 1 < len(self.tokens) and self.tokens[self.at + 1].isdigit())):
                token += self.tokens[self.at]
                self.at += 1
        if token in ",;":
            return self.setter.row([self.setter.text(token, size), self.setter.space(size * 0.17)])
        return self.setter.text(token, size, FontStyle(italic=token.isalpha() and token.isascii()))

    def _sign(self, sign: str, size: float, *, first: bool = False) -> Box:
        return self.setter.text(sign, size, pad=0.0 if first else size * (0.2 if sign not in "·/" else 0.12))

    def _command(self, name: str, size: float, *, first: bool) -> Box:
        setter = self.setter
        if name in _LETTERS:
            return setter.text(_LETTERS[name], size)
        if name in _RELATIONS:
            return self._sign(_RELATIONS[name], size, first=first and name in ("pm", "mp"))
        if name in _SPACES:
            return setter.space(_SPACES[name] * size)
        if name in _IGNORED:
            return setter.space(0)
        if name in _BIG:
            drawn = size * 1.55
            sign = setter.text(_BIG[name], drawn)
            shift = drawn * 0.12
            return Box(sign.width + size * 0.06, drawn * 0.72, drawn * 0.2,
                       lambda page, x, y: sign.draw(page, x, y + shift * 0.3))
        if name in _FUNCTIONS or name in _LIMIT_FUNCTIONS:
            after = self._peek()
            return setter.row([setter.text(name, size), setter.space(0 if after in ("(", "^", "_", "\\left") else size * 0.17)])
        match name:
            case "frac" | "dfrac" | "tfrac" | "cfrac":
                inner = size * (0.94 if self.depth < 3 and name != "tfrac" else 0.78)
                return setter.row([setter.fraction(self._argument(inner), self._argument(inner), size), setter.space(size * 0.08)])
            case "binom" | "dbinom":
                top, bottom = self._argument(size * 0.85), self._argument(size * 0.85)
                return setter.fenced("(", setter.fraction(top, bottom, size, line=False), ")", size)
            case "sqrt":
                degree = None
                if self._peek() == "[":
                    self._take()
                    degree = self.row(size * 0.6, ("]",))
                    self._take()
                return setter.root(self._argument(size), size, degree)
            case "left":
                left = self._fence_mark()
                inner = self.row(size, ("\\right",))
                self._take()
                return setter.fenced(left, inner, self._fence_mark(), size)
            case "text" | "mathrm" | "operatorname" | "textrm" | "operatorname*" | "mbox" | "mathsf":
                return setter.text(" ".join(self._raw().split(" ")), size)
            case "mathbf" | "textbf" | "boldsymbol" | "bm":
                return self._bold(size)
            case "mathbb":
                letters = self._raw()
                return setter.text("".join(_BLACKBOARD.get(letter, letter) for letter in letters), size)
            case "mathcal" | "mathscr" | "mathit" | "textit":
                return setter.text(self._raw(), size, FontStyle(italic=True))
            case "bar" | "overline":
                return setter.over(self._argument(size), "bar", size)
            case "vec" | "overrightarrow":
                return setter.over(self._argument(size), "vec", size)
            case "underline":
                return setter.over(self._argument(size), "under", size)
            case "boxed" | "underbrace" | "overbrace":
                return self._argument(size)
            case "begin":
                return self._grid(size)
        if name in _ACCENTS:
            return setter.over(self._argument(size), _ACCENTS[name], size)
        raise _Unreadable

    def _bold(self, size: float) -> Box:
        text = self._raw().strip()
        text = _LETTERS.get(text[1:], text) if text.startswith("\\") else text
        if "\\" in text:
            raise _Unreadable
        return self.setter.text(text, size, FontStyle(bold=True))

    def _fence_mark(self) -> str:
        token = self._take()
        mark = _LETTERS.get(token[1:], token[1:]) if token.startswith("\\") else token
        if mark not in (".", *"()[]{}|‖⟨⟩⌊⌋⌈⌉"):
            raise _Unreadable
        return mark

    def _grid(self, size: float) -> Box:
        name = self._raw()
        if name not in _GRIDS:
            raise _Unreadable
        if name == "array":
            self._raw()
        rows: list[list[Box]] = [[]]
        while True:
            rows[-1].append(self.row(size, ("&", "\\\\", "\\end")))
            end = self._take()
            if end == "\\\\":
                rows.append([])
            elif end == "\\end":
                break
        if self._raw() != name:
            raise _Unreadable
        # A last line break opens no row.
        if len(rows) > 1 and len(rows[-1]) == 1 and not rows[-1][0].width:
            rows.pop()
        left, right = _GRIDS[name]
        grid = self.setter.grid(rows, size, paired="align" in name or name == "split", left=name == "cases")
        return self.setter.fenced(left, grid, right, size) if left or right else grid


def read_formula(source: str, size: float, color: Color, fonts: FontSet) -> Box | None:
    """The formula set at ``size``, or ``None`` when it holds what this cannot set."""
    if not source.strip() or len(source) > _MAX_CHARS:
        return None
    reader = _Reader(source.replace("\x0f", ""), _Setter(fonts, color))
    try:
        if "\\\\" in reader.tokens and "\\begin" not in reader.tokens:
            reader = _Reader(f"\\begin{{gathered}}{source}\\end{{gathered}}", reader.setter)
        return reader.row(size)
    except _Unreadable:
        return None


__all__ = ["Box", "read_formula"]
