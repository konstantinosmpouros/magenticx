"""The TrueType faces a conversation PDF is set in, and the glyphs it used from each.

The text is Noto Sans where the image has it, else DejaVu Sans, else Liberation
Sans; code is DejaVu Sans Mono. Every style (bold, italic, code) is a face of
its own. Where a family has no such face the nearest one is drawn slanted or
thickened, and a character a face does not have is taken from the next family
that has it, so a page never loses a letter because of its style.
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from functools import lru_cache
from io import BytesIO
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont, TTLibError

from core.logging import get_logger

logger = get_logger(__name__)

FONTS_ROOT = Path("/usr/share/fonts/truetype")

#: Drawn in place of a letter no face has: a small empty box.
_MISSING = 0x25A1

#: What a PDF reader draws a TrueType font from.
_DRAWN_TABLES = {"GlyphOrder", "head", "hhea", "maxp", "hmtx", "loca", "glyf", "cmap", "post", "name", "OS/2"}

#: Characters that only steer how others are shown: a page has nothing to draw for them.
_UNSEEN = re.compile("[\u00ad\u200c-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff\U0001f3fb-\U0001f3ff\U000e0020-\U000e007f]")
#: Emoji that mean something in a table or a list, as the signs our faces have.
_SIGNS = str.maketrans({
    "✅": "✔", "☑": "✔", "❌": "✘", "❎": "✘", "⭐": "★", "🌟": "★", "➡": "→", "⬅": "←", "⬆": "↑", "⬇": "↓", "❗": "!", "❓": "?",
    "🔴": "●", "🟠": "●", "🟡": "●", "🟢": "●", "🔵": "●", "⚪": "○", "⚫": "●", "➕": "+", "➖": "−", "💡": "•", "🔹": "•", "🔸": "•",
})
_PICTOGRAPHS = re.compile("[\u2600-\u27bf\u2b00-\u2bff\U0001f000-\U0001faff]\u200d?[ \u00a0]?")


@dataclass(frozen=True)
class FontFamily:
    """One family's files under the fonts folder. ``scale`` evens out families that are drawn larger than others."""

    regular: str
    bold: str | None = None
    italic: str | None = None
    bold_italic: str | None = None
    scale: float = 1.0


TEXT_FAMILIES = (
    FontFamily(
        "noto/NotoSans-Regular.ttf", "noto/NotoSans-Bold.ttf", "noto/NotoSans-Italic.ttf", "noto/NotoSans-BoldItalic.ttf",
        scale=0.985,
    ),
    FontFamily(
        "dejavu/DejaVuSans.ttf", "dejavu/DejaVuSans-Bold.ttf", "dejavu/DejaVuSans-Oblique.ttf",
        "dejavu/DejaVuSans-BoldOblique.ttf", scale=0.91,
    ),
    FontFamily(
        "liberation/LiberationSans-Regular.ttf", "liberation/LiberationSans-Bold.ttf",
        "liberation/LiberationSans-Italic.ttf", "liberation/LiberationSans-BoldItalic.ttf", scale=1.02,
    ),
)
CODE_FAMILIES = (
    FontFamily("dejavu/DejaVuSansMono.ttf", "dejavu/DejaVuSansMono-Bold.ttf", scale=0.94),
    FontFamily("liberation/LiberationMono-Regular.ttf", "liberation/LiberationMono-Bold.ttf"),
)


@dataclass(frozen=True)
class FontStyle:
    """What the text asks of its face."""

    bold: bool = False
    italic: bool = False
    code: bool = False


@dataclass(frozen=True)
class _Metrics:
    """What measuring needs of a font file, read once per process: it never changes."""

    units_per_em: int
    advances: dict[int, int]
    ascent: int
    descent: int
    cap_height: int
    italic_angle: float
    fixed_pitch: bool
    box: tuple[int, int, int, int]


@lru_cache(maxsize=32)
def _read_metrics(path: Path) -> _Metrics:
    with TTFont(path, lazy=True) as ttf:
        if "glyf" not in ttf:
            raise TTLibError("not a TrueType outline font")
        per_em = int(ttf["head"].unitsPerEm)
        advances = ttf["hmtx"].metrics

        def thousandths(value: float) -> int:
            return round(value * 1000 / per_em)

        head, hhea, post = ttf["head"], ttf["hhea"], ttf["post"]
        return _Metrics(
            units_per_em=per_em,
            advances={code: thousandths(advances[name][0]) for code, name in (ttf.getBestCmap() or {}).items()},
            ascent=thousandths(hhea.ascent),
            descent=thousandths(hhea.descent),
            cap_height=thousandths(getattr(ttf["OS/2"], "sCapHeight", 0) or per_em * 0.71),
            italic_angle=float(post.italicAngle),
            fixed_pitch=bool(post.isFixedPitch),
            box=(thousandths(head.xMin), thousandths(head.yMin), thousandths(head.xMax), thousandths(head.yMax)),
        )


@dataclass(frozen=True)
class FontProgram:
    """A font's subset, ready to embed: the file and where each character code points in it."""

    data: bytes
    glyph_of_code: bytes


class Face:
    """One font file in one document: its measures, and a code for every character the document used from it."""

    def __init__(self, path: Path, scale: float = 1.0) -> None:
        self.metrics = _read_metrics(path)
        self.path = path
        self.scale = scale
        self.resource = ""
        #: character -> its code in the PDF, numbered as they come (0 is "no glyph").
        self.codes: dict[int, int] = {}

    def has(self, character: int) -> bool:
        return character in self.metrics.advances

    def advance(self, character: int) -> float:
        """The character's width at size 1, in the document's units."""
        return self.metrics.advances[character] * self.scale / 1000

    def encode(self, characters: Iterable[int]) -> str:
        return "".join(f"{self.codes.setdefault(character, len(self.codes) + 1):04X}" for character in characters)

    @property
    def name(self) -> str:
        """The PostScript name, with the six-letter tag that marks a subset."""
        digest = hashlib.sha256(repr(sorted(self.codes)).encode()).digest()
        tag = "".join(chr(65 + byte % 26) for byte in digest[:6])
        return f"{tag}+{re.sub(r'[^A-Za-z0-9-]', '', self.path.stem) or 'Font'}"

    def program(self) -> FontProgram:
        """The file cut to the used glyphs: outlines and measures, none of the tables a PDF reader does not read."""
        options = Options()
        options.layout_features = []
        options.hinting = False
        options.notdef_outline = True
        options.name_IDs = []
        with TTFont(self.path) as ttf:
            for table in set(ttf.keys()) - _DRAWN_TABLES:
                del ttf[table]
            cmap = ttf.getBestCmap() or {}
            subsetter = Subsetter(options)
            subsetter.populate(unicodes=self.codes)
            subsetter.subset(ttf)
            glyphs = {name: index for index, name in enumerate(ttf.getGlyphOrder())}
            out = BytesIO()
            ttf.save(out)
        mapping = bytearray(2 * (len(self.codes) + 1))
        for character, code in self.codes.items():
            mapping[code * 2 : code * 2 + 2] = glyphs.get(cmap[character], 0).to_bytes(2, "big")
        return FontProgram(out.getvalue(), bytes(mapping))


@dataclass(frozen=True)
class Glyph:
    """How one character is drawn in one style: from which face, as which character, and what is done to it."""

    face: Face
    character: int
    slanted: bool = False
    thickened: bool = False


@dataclass(frozen=True)
class GlyphRun:
    """Neighbouring characters drawn the same way, encoded for the page."""

    glyph: Glyph
    encoded: str
    width: float


class _Family:
    """The faces one family has, and the nearest to any style asked of it."""

    def __init__(self, files: FontFamily, root: Path) -> None:
        self.faces: dict[tuple[bool, bool], Face] = {}
        for bold, italic, name in (
            (False, False, files.regular), (True, False, files.bold),
            (False, True, files.italic), (True, True, files.bold_italic),
        ):
            face = _open(root / name, files.scale) if name else None
            if face is not None:
                self.faces[bold, italic] = face

    def glyph(self, character: int, bold: bool, italic: bool) -> Glyph | None:
        """The character in this family, or ``None`` when it has none: the true face first, then an imitated one."""
        for has_bold, has_italic in ((bold, italic), (bold, False), (False, italic), (False, False)):
            face = self.faces.get((has_bold, has_italic))
            if face is not None and face.has(character):
                return Glyph(face, character, slanted=italic and not has_italic, thickened=bold and not has_bold)
        return None


def _open(path: Path, scale: float) -> Face | None:
    if not path.is_file():
        return None
    try:
        return Face(path, scale)
    except (OSError, TTLibError, KeyError, ValueError) as exc:
        logger.warning("pdf_font_skipped", "A font of the PDF export could not be read",
                       font=path.name, error_type=type(exc).__name__)
        return None


@dataclass
class FontSet:
    """The fonts of one document, in the order each character is looked for."""

    text: list[_Family]
    code: list[_Family]
    _glyphs: dict[tuple[FontStyle, str], Glyph] = field(default_factory=dict)
    _widths: dict[FontStyle, dict[str, float]] = field(default_factory=dict)

    def __post_init__(self) -> None:
        for number, face in enumerate(self._all_faces(), start=1):
            face.resource = f"F{number}"

    @classmethod
    def load(cls) -> FontSet:
        """The installed families. Raises when there is none: a PDF without letters is not one."""
        fonts = cls(
            text=[family for files in TEXT_FAMILIES if (family := _Family(files, FONTS_ROOT)).faces],
            code=[family for files in CODE_FAMILIES if (family := _Family(files, FONTS_ROOT)).faces],
        )
        if not fonts.text:
            raise RuntimeError("No TrueType font found for the PDF export.")
        return fonts

    def glyph(self, character: str, style: FontStyle) -> Glyph:
        key = (style, character)
        glyph = self._glyphs.get(key)
        if glyph is None:
            glyph = self._glyphs[key] = self._find(ord(character), style)
        return glyph

    def printable(self, text: str) -> str:
        """The text as the page can show it: letters and their accents joined, emoji as a sign we have or left out."""
        if text.isascii():
            return text
        text = _UNSEEN.sub("", unicodedata.normalize("NFC", text)).translate(_SIGNS)
        return _PICTOGRAPHS.sub(lambda match: match.group() if self._has(ord(match.group()[0])) else "", text)

    def _has(self, character: int) -> bool:
        return any(face.has(character) for face in self._all_faces())

    def _find(self, character: int, style: FontStyle) -> Glyph:
        families = (*self.code, *self.text) if style.code else (*self.text, *self.code)
        for wanted in (character, _MISSING, ord("?")):
            for family in families:
                glyph = family.glyph(wanted, style.bold, style.italic)
                if glyph is not None:
                    return glyph
        raise RuntimeError("The fonts of the PDF export have no usable glyph.")

    def width(self, text: str, size: float, style: FontStyle) -> float:
        """How wide the text is at ``size``."""
        widths = self._widths.setdefault(style, {})
        total = 0.0
        for character in text:
            width = widths.get(character)
            if width is None:
                glyph = self.glyph(character, style)
                width = widths[character] = glyph.face.advance(glyph.character)
            total += width
        return total * size

    def runs(self, text: str, size: float, style: FontStyle) -> Iterator[GlyphRun]:
        """The text as runs of one face each, every character marked as used."""
        pending: list[Glyph] = []
        for character in text:
            glyph = self.glyph(character, style)
            if pending and not _same_drawing(pending[0], glyph):
                yield _run(pending, size)
                pending = []
            pending.append(glyph)
        if pending:
            yield _run(pending, size)

    def ascent(self, style: FontStyle) -> float:
        """How high this style's main face reaches over the baseline, at size 1."""
        face = self.glyph("x", style).face
        return face.metrics.ascent * face.scale / 1000

    def descent(self, style: FontStyle) -> float:
        """How far this style's main face reaches under the baseline, at size 1 (positive)."""
        face = self.glyph("x", style).face
        return -face.metrics.descent * face.scale / 1000

    def used_faces(self) -> list[Face]:
        """The faces the document drew with, each under the name the pages call it by."""
        return [face for face in self._all_faces() if face.codes]

    def _all_faces(self) -> Iterator[Face]:
        for family in (*self.text, *self.code):
            yield from family.faces.values()


def _same_drawing(one: Glyph, other: Glyph) -> bool:
    return (one.face, one.slanted, one.thickened) == (other.face, other.slanted, other.thickened)


def _run(glyphs: list[Glyph], size: float) -> GlyphRun:
    first = glyphs[0]
    characters = [glyph.character for glyph in glyphs]
    return GlyphRun(first, first.face.encode(characters), sum(map(first.face.advance, characters)) * size)


__all__ = ["Face", "FontFamily", "FontSet", "FontStyle", "Glyph", "GlyphRun"]
