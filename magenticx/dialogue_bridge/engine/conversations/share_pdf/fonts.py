"""The Unicode TrueType fonts a conversation PDF embeds, subset to the glyphs it uses."""
from __future__ import annotations

import re
from io import BytesIO
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

from core.logging import get_logger

logger = get_logger(__name__)


class _UnicodeFont:
    """One TrueType font: its cmap and widths, and the codepoints the document used from it."""

    def __init__(self, path: Path, font_number: int = 0, resource_name: str = "F1") -> None:
        self.path = path
        self.font_number = font_number
        self.resource_name = resource_name
        self.ttf = TTFont(str(path), lazy=True, fontNumber=font_number)
        self.units_per_em = int(self.ttf["head"].unitsPerEm)
        self.cmap = self.ttf.getBestCmap() or {}
        self.hmtx = self.ttf["hmtx"].metrics
        self.used_cids: set[int] = set()

    def supports(self, codepoint: int) -> bool:
        return codepoint in self.cmap

    def encode_codepoints(self, codepoints: list[int]) -> str:
        self.used_cids.update(codepoints)
        return b"".join(codepoint.to_bytes(2, "big") for codepoint in codepoints).hex().upper()

    def width_for_cid(self, cid: int) -> int:
        glyph_name = self.cmap.get(cid)
        if not glyph_name:
            return 500
        width, _ = self.hmtx.get(glyph_name, (self.units_per_em // 2, 0))
        return max(0, round((width / self.units_per_em) * 1000))

    def subset_data_and_glyph_ids(self, cids: list[int]) -> tuple[bytes, dict[str, int]]:
        options = Options()
        options.name_IDs = ["*"]
        options.name_legacy = True
        options.name_languages = ["*"]
        subsetter = Subsetter(options=options)
        subsetter.populate(unicodes=cids)
        ttf = TTFont(str(self.path), fontNumber=self.font_number)
        subsetter.subset(ttf)
        output = BytesIO()
        ttf.save(output)
        glyph_ids = {name: index for index, name in enumerate(ttf.getGlyphOrder())}
        return output.getvalue(), glyph_ids

    @property
    def font_name(self) -> str:
        suffix = str(self.font_number) if self.font_number else ""
        return (re.sub(r"[^A-Za-z0-9]", "", self.path.stem) or "MagenticUnicode") + suffix


class _FontRegistry:
    """The fonts found on this machine, in fallback order: each character is drawn with the first that has it."""

    def __init__(self, fonts: list[_UnicodeFont]) -> None:
        if not fonts:
            raise RuntimeError("No Unicode-capable TrueType font found for PDF export.")
        self.fonts = fonts
        self.fallback_codepoint = 0x25A1

    @classmethod
    def load(cls) -> "_FontRegistry":
        candidate_specs: list[tuple[str, int]] = [
            ("/mnt/c/Windows/Fonts/ARIALUNI.TTF", 0),
            ("/mnt/c/Windows/Fonts/Nirmala.ttc", 0),
            ("/mnt/c/Windows/Fonts/segoeui.ttf", 0),
            ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 0),
            ("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", 0),
        ]
        for directory in [
            "/usr/share/fonts/truetype/noto",
            "/usr/share/fonts/opentype/noto",
            "/usr/share/fonts/truetype/dejavu",
            "/usr/share/fonts/truetype/liberation",
        ]:
            candidate_specs.extend((str(path), 0) for path in sorted(Path(directory).glob("*.ttf")))
            candidate_specs.extend((str(path), 0) for path in sorted(Path(directory).glob("*.otf")))

        fonts: list[_UnicodeFont] = []
        seen: set[tuple[str, int]] = set()
        for path_value, font_number in candidate_specs:
            path = Path(path_value)
            key = (str(path), font_number)
            if key in seen or not path.exists():
                continue
            seen.add(key)
            try:
                fonts.append(_UnicodeFont(path, font_number=font_number, resource_name=f"F{len(fonts) + 1}"))
            except Exception as exc:
                logger.debug("font_load_skipped", "Font skipped during PDF export registry load", path=str(path), error=str(exc))
                continue
        return cls(fonts)

    def font_for_codepoint(self, codepoint: int) -> tuple[_UnicodeFont, int]:
        if codepoint <= 0xFFFF:
            for font in self.fonts:
                if font.supports(codepoint):
                    return font, codepoint
        for font in self.fonts:
            if font.supports(self.fallback_codepoint):
                return font, self.fallback_codepoint
        return self.fonts[0], ord("?")

    def encode_runs(self, value: str, size: float) -> list[tuple[_UnicodeFont, str, float]]:
        runs: list[tuple[_UnicodeFont, list[int]]] = []
        for character in value:
            font, codepoint = self.font_for_codepoint(ord(character))
            if runs and runs[-1][0] is font:
                runs[-1][1].append(codepoint)
            else:
                runs.append((font, [codepoint]))
        encoded_runs: list[tuple[_UnicodeFont, str, float]] = []
        for font, codepoints in runs:
            encoded = font.encode_codepoints(codepoints)
            width = sum(font.width_for_cid(codepoint) for codepoint in codepoints) * size / 1000
            encoded_runs.append((font, encoded, width))
        return encoded_runs

    @property
    def used_fonts(self) -> list[_UnicodeFont]:
        return [font for font in self.fonts if font.used_cids]


