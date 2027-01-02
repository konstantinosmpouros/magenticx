"""One page to draw on: text, lines, boxes, curves, pictures and links.

Measured in CSS pixels from the page's top left corner, like the design it
follows (A4 at 96 px to the inch); the page's own matrix turns that into the
PDF's points from the bottom.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from math import cos, pi, radians, sin, tan

from engine.conversations.share_pdf.fonts import FontSet, FontStyle
from engine.conversations.share_pdf.pictures import Picture

PT_PER_PX = 0.75
PAGE_WIDTH = 793.7
PAGE_HEIGHT = 1122.52

Color = tuple[int, int, int]
Point = tuple[float, float]

INK: Color = (17, 17, 20)
INK_SOFT: Color = (108, 108, 116)
INK_FAINT: Color = (139, 139, 147)
RULE: Color = (230, 230, 234)
OUTLINE: Color = (220, 220, 225)
PANEL: Color = (243, 243, 245)
CODE_PANEL: Color = (247, 247, 249)
WHITE: Color = (255, 255, 255)

#: How far a circle's curve reaches, for four Bézier arcs.
_ARC = 0.5523
#: How much an imitated italic leans.
_SLANT = tan(radians(11))


@dataclass(frozen=True)
class Link:
    """A place on the page that opens an address: left, bottom, right, top, measured from the page's bottom."""

    box: tuple[float, float, float, float]
    url: str


def _rgb(color: Color) -> str:
    return " ".join(f"{part / 255:.3f}".rstrip("0").rstrip(".") for part in color)


class Path:
    """A shape of lines and curves, in page pixels from the top left."""

    def __init__(self) -> None:
        self.steps: list[str] = []
        self._at: Point = (0.0, 0.0)

    def _step(self, operator: str, *points: Point) -> Path:
        self.steps.append(" ".join(f"{x:.2f} {PAGE_HEIGHT - y:.2f}" for x, y in points) + f" {operator}")
        self._at = points[-1]
        return self

    def move(self, x: float, y: float) -> Path:
        return self._step("m", (x, y))

    def line(self, x: float, y: float) -> Path:
        return self._step("l", (x, y))

    def curve(self, first: Point, second: Point, end: Point) -> Path:
        return self._step("c", first, second, end)

    def close(self) -> Path:
        self.steps.append("h")
        return self

    def polyline(self, points: Sequence[Point]) -> Path:
        self.move(*points[0])
        for point in points[1:]:
            self.line(*point)
        return self

    def rectangle(self, x: float, y: float, width: float, height: float, radii: float | Sequence[float] = 0) -> Path:
        """A box; ``radii`` rounds its corners, clockwise from the top left."""
        corners = [radii] * 4 if isinstance(radii, (int, float)) else list(radii)
        most = max(0.0, min(width, height) / 2)
        a, b, c, d = (min(corner, most) for corner in corners)
        right, bottom, k = x + width, y + height, 1 - _ARC
        self.move(x + a, y).line(right - b, y)
        if b:
            self.curve((right - b * k, y), (right, y + b * k), (right, y + b))
        self.line(right, bottom - c)
        if c:
            self.curve((right, bottom - c * k), (right - c * k, bottom), (right - c, bottom))
        self.line(x + d, bottom)
        if d:
            self.curve((x + d * k, bottom), (x, bottom - d * k), (x, bottom - d))
        self.line(x, y + a)
        if a:
            self.curve((x, y + a * k), (x + a * k, y), (x + a, y))
        return self.close()

    def circle(self, x: float, y: float, radius: float) -> Path:
        return self.rectangle(x - radius, y - radius, radius * 2, radius * 2, radius)

    def arc(self, x: float, y: float, radius: float, start: float, end: float, *, joined: bool = False) -> Path:
        """Along a circle, angles in radians clockwise from the top. ``joined`` draws a line to its start first."""
        pieces = max(1, int(abs(end - start) / (pi / 2)) + 1)
        step = (end - start) / pieces
        reach = 4 / 3 * tan(step / 4) * radius

        def at(angle: float) -> Point:
            return x + radius * sin(angle), y - radius * cos(angle)

        (self.line if joined else self.move)(*at(start))
        for piece in range(pieces):
            one, two = start + piece * step, start + (piece + 1) * step
            (x1, y1), (x2, y2) = at(one), at(two)
            self.curve(
                (x1 + reach * cos(one), y1 + reach * sin(one)), (x2 - reach * cos(two), y2 - reach * sin(two)), (x2, y2)
            )
        return self

    def ring(self, x: float, y: float, inner: float, outer: float, start: float, end: float) -> Path:
        """A slice of a ring; of a whole disc when ``inner`` is 0."""
        self.arc(x, y, outer, start, end)
        if inner > 0:
            self.arc(x, y, inner, end, start, joined=True)
        else:
            self.line(x, y)
        return self.close()


@dataclass
class Page:
    """One page's drawing, in the order it is painted."""

    fonts: FontSet
    steps: list[str] = field(default_factory=list)
    links: list[Link] = field(default_factory=list)
    pictures: list[Picture] = field(default_factory=list)
    opacities: dict[str, float] = field(default_factory=dict)

    def content(self) -> bytes:
        """The page's stream; everything under one matrix from pixels to points."""
        return "\n".join([f"{PT_PER_PX} 0 0 {PT_PER_PX} 0 0 cm", *self.steps]).encode("ascii")

    def text(self, x: float, baseline: float, text: str, size: float, style: FontStyle = FontStyle(),
             color: Color = INK) -> float:
        """Write on a baseline; returns where it ends."""
        for run in self.fonts.runs(text, size, style):
            drawn = size * run.glyph.face.scale
            lean = f"{_SLANT:.3f}" if run.glyph.slanted else "0"
            # A missing bold is the same letters with a thin line round them.
            thick = f"{drawn * 0.032:.2f} w {_rgb(color)} RG 2 Tr" if run.glyph.thickened else "0 Tr"
            self.steps.append(
                f"BT {thick} /{run.glyph.face.resource} {drawn:.2f} Tf {_rgb(color)} rg"
                f" 1 0 {lean} 1 {x:.2f} {PAGE_HEIGHT - baseline:.2f} Tm <{run.encoded}> Tj ET"
            )
            x += run.width
        return x

    def turned_text(self, x: float, y: float, text: str, size: float, angle: float, color: Color = INK) -> None:
        """Write along a line that climbs ``angle`` radians, starting at a point."""
        for run in self.fonts.runs(text, size, FontStyle()):
            across, up = cos(angle), sin(angle)
            self.steps.append(
                f"BT 0 Tr /{run.glyph.face.resource} {size * run.glyph.face.scale:.2f} Tf {_rgb(color)} rg"
                f" {across:.4f} {up:.4f} {-up:.4f} {across:.4f} {x:.2f} {PAGE_HEIGHT - y:.2f} Tm <{run.encoded}> Tj ET"
            )
            x, y = x + run.width * across, y - run.width * up

    def fill(self, path: Path, color: Color, opacity: float = 1.0) -> None:
        self._paint(f"{_rgb(color)} rg", path, "f", opacity)

    def stroke(self, path: Path, color: Color, width: float = 1.0, *, dash: str = "", round_ends: bool = False) -> None:
        caps = "1 J 1 j" if round_ends else "0 J 0 j"
        self.steps.append(f"q {_rgb(color)} RG {width:.2f} w {caps} [{dash}] 0 d {' '.join(path.steps)} S Q")

    def _paint(self, color: str, path: Path, operator: str, opacity: float) -> None:
        state = ""
        if opacity < 1:
            name = f"G{round(opacity * 100)}"
            self.opacities[name] = opacity
            state = f"/{name} gs "
        self.steps.append(f"q {state}{color} {' '.join(path.steps)} {operator} Q")

    def box(self, x: float, y: float, width: float, height: float, *, fill: Color | None = None,
            outline: Color | None = None, radii: float | Sequence[float] = 0) -> None:
        """A filled and / or outlined box; the outline lies inside it."""
        if fill is not None:
            self.fill(Path().rectangle(x, y, width, height, radii), fill)
        if outline is not None:
            self.stroke(Path().rectangle(x + 0.5, y + 0.5, width - 1, height - 1, radii), outline)

    def rule(self, x: float, y: float, width: float, color: Color = RULE, thickness: float = 1.0) -> None:
        self.fill(Path().rectangle(x, y, width, thickness), color)

    def picture(self, picture: Picture, x: float, y: float, width: float, height: float, *, radius: float = 0) -> None:
        self.pictures.append(picture)
        clip = f"{' '.join(Path().rectangle(x, y, width, height, radius).steps)} W n " if radius else ""
        self.steps.append(
            f"q {clip}{width:.2f} 0 0 {height:.2f} {x:.2f} {PAGE_HEIGHT - y - height:.2f} cm /{picture.name} Do Q"
        )

    def link(self, x: float, y: float, width: float, height: float, url: str) -> None:
        self.links.append(Link((x, PAGE_HEIGHT - y - height, x + width, PAGE_HEIGHT - y), url))

    def logo(self, x: float, y: float, size: float) -> None:
        """The magenticX mark on its dark tile (``brand/logo-on-light.svg``, the large cut), as shapes."""
        unit = size / 80

        def at(px: float, py: float) -> Point:
            return x + px * unit, y + py * unit

        self.fill(Path().rectangle(x, y, size, size, 18.4 * unit), (10, 10, 12))
        arch = Path().move(*at(14, 41)).arc(*at(40, 41), 26 * unit, -pi / 2, pi / 2, joined=True)
        arch.line(*at(66, 57)).curve(at(66, 58.66), at(64.66, 60), at(63, 60))
        arch.line(*at(54, 60)).curve(at(52.34, 60), at(51, 58.66), at(51, 57)).line(*at(51, 41))
        arch.arc(*at(40, 41), 11 * unit, pi / 2, -pi / 2, joined=True)
        arch.line(*at(29, 57)).curve(at(29, 58.66), at(27.66, 60), at(26, 60))
        arch.line(*at(17, 60)).curve(at(15.34, 60), at(14, 58.66), at(14, 57)).close()
        self.fill(arch, WHITE)
        self.fill(Path().circle(*at(40, 56.9), 8.1 * unit), WHITE)



__all__ = [
    "CODE_PANEL", "INK", "INK_FAINT", "INK_SOFT", "OUTLINE", "PAGE_HEIGHT", "PAGE_WIDTH", "PANEL", "PT_PER_PX",
    "RULE", "WHITE", "Color", "Link", "Page", "Path", "Point",
]
