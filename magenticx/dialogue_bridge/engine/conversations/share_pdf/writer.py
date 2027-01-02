"""The PDF file itself: its objects, fonts, pictures, pages and the table that finds them.

PDF 1.7 as strict readers want it: every stream compressed with its length,
embedded font subsets with their widths and a map back to text (so the document
can be searched and copied), one resource dictionary shared by all pages. Text
that came from people only ever enters as hex strings, so nothing in it can end
a string early or become an object.
"""
from __future__ import annotations

import zlib
from collections.abc import Sequence
from datetime import datetime
from io import BytesIO

from engine.conversations.share_pdf.canvas import PAGE_HEIGHT, PAGE_WIDTH, PT_PER_PX, Link, Page
from engine.conversations.share_pdf.fonts import Face, FontSet
from engine.conversations.share_pdf.pictures import Picture

_TO_UNICODE = """/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
{mappings}
endcmap
CMapName currentdict /CMap defineresource pop
end
end"""


class _Objects:
    """The file's objects as they are numbered; one may be reserved first and filled later."""

    def __init__(self) -> None:
        self._bodies: list[bytes] = []

    def reserve(self) -> int:
        self._bodies.append(b"")
        return len(self._bodies)

    def fill(self, number: int, body: str) -> None:
        self._bodies[number - 1] = body.encode("ascii")

    def add(self, body: str) -> int:
        number = self.reserve()
        self.fill(number, body)
        return number

    def add_stream(self, data: bytes, entries: str = "", *, encoded: bool = False) -> int:
        """A stream, compressed here unless ``encoded`` (its ``entries`` then name its filter)."""
        if not encoded:
            data, entries = zlib.compress(data, 9), f"{entries} /Filter /FlateDecode"
        number = self.reserve()
        head = f"<< {entries.strip()} /Length {len(data)} >>\nstream\n".encode("ascii")
        self._bodies[number - 1] = head + data + b"\nendstream"
        return number

    def file(self, root: int, info: int) -> bytes:
        out = BytesIO()
        out.write(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
        offsets = []
        for number, body in enumerate(self._bodies, start=1):
            offsets.append(out.tell())
            out.write(f"{number} 0 obj\n".encode("ascii") + body + b"\nendobj\n")
        table = out.tell()
        out.write(f"xref\n0 {len(offsets) + 1}\n0000000000 65535 f \n".encode("ascii"))
        for offset in offsets:
            out.write(f"{offset:010d} 00000 n \n".encode("ascii"))
        out.write(
            f"trailer\n<< /Size {len(offsets) + 1} /Root {root} 0 R /Info {info} 0 R >>\n"
            f"startxref\n{table}\n%%EOF\n".encode("ascii")
        )
        return out.getvalue()


def _text_string(value: str) -> str:
    return f"<{(b'\xfe\xff' + value.encode('utf-16-be', 'ignore')).hex()}>"


def _to_unicode(face: Face) -> bytes:
    lines = [f"<{code:04X}> <{chr(character).encode('utf-16-be').hex()}>" for character, code in face.codes.items()]
    blocks = [lines[at : at + 100] for at in range(0, len(lines), 100)]
    mappings = "\n".join("\n".join([f"{len(block)} beginbfchar", *block, "endbfchar"]) for block in blocks)
    return _TO_UNICODE.format(mappings=mappings).encode("ascii")


def _add_font(objects: _Objects, face: Face) -> int:
    program, metrics, name = face.program(), face.metrics, face.name
    file = objects.add_stream(program.data, f"/Length1 {len(program.data)}")
    # Symbolic (the codes are our own), plus fixed pitch and italic where the face is.
    flags = 4 | (1 if metrics.fixed_pitch else 0) | (64 if metrics.italic_angle else 0)
    descriptor = objects.add(
        f"<< /Type /FontDescriptor /FontName /{name} /Flags {flags} /FontBBox [{' '.join(map(str, metrics.box))}]"
        f" /ItalicAngle {metrics.italic_angle:g} /Ascent {metrics.ascent} /Descent {metrics.descent}"
        f" /CapHeight {metrics.cap_height} /StemV {140 if 'Bold' in face.path.stem else 88} /FontFile2 {file} 0 R >>"
    )
    widths = " ".join(str(metrics.advances[character]) for character in face.codes)
    glyphs = objects.add_stream(program.glyph_of_code)
    descendant = objects.add(
        f"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{name}"
        " /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >>"
        f" /FontDescriptor {descriptor} 0 R /DW 600 /W [1 [{widths}]] /CIDToGIDMap {glyphs} 0 R >>"
    )
    unicode_map = objects.add_stream(_to_unicode(face))
    return objects.add(
        f"<< /Type /Font /Subtype /Type0 /BaseFont /{name} /Encoding /Identity-H"
        f" /DescendantFonts [{descendant} 0 R] /ToUnicode {unicode_map} 0 R >>"
    )


def _add_picture(objects: _Objects, picture: Picture) -> int:
    size = f"/Type /XObject /Subtype /Image /Width {picture.pixel_width} /Height {picture.pixel_height}"
    return objects.add_stream(
        picture.data, f"{size} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /{picture.encoding}",
        encoded=True,
    )


def _add_link(objects: _Objects, link: Link) -> int:
    left, bottom, right, top = (value * PT_PER_PX for value in link.box)
    return objects.add(
        f"<< /Type /Annot /Subtype /Link /Rect [{left:.2f} {bottom:.2f} {right:.2f} {top:.2f}] /Border [0 0 0]"
        f" /A << /Type /Action /S /URI /URI <{link.url.encode('ascii').hex()}> >> >>"
    )


def build_pdf(pages: Sequence[Page], fonts: FontSet, *, title: str, language: str, created: datetime) -> bytes:
    """The finished file. ``created`` is in UTC."""
    objects = _Objects()
    root, tree = objects.reserve(), objects.reserve()
    faces = " ".join(f"/{face.resource} {_add_font(objects, face)} 0 R" for face in fonts.used_faces())
    pictures = {picture.name: picture for page in pages for picture in page.pictures}
    images = " ".join(f"/{name} {_add_picture(objects, picture)} 0 R" for name, picture in pictures.items())
    opacities = {name: value for page in pages for name, value in page.opacities.items()}
    alphas = " ".join(
        f"/{name} << /Type /ExtGState /ca {opacity:g} /CA {opacity:g} >>"
        for name, opacity in opacities.items()
    )
    resources = objects.add(f"<< /Font << {faces} >> /XObject << {images} >> /ExtGState << {alphas} >> >>")

    kids = []
    for page in pages:
        content = objects.add_stream(page.content())
        links = " ".join(f"{_add_link(objects, link)} 0 R" for link in page.links)
        kids.append(objects.add(
            f"<< /Type /Page /Parent {tree} 0 R /MediaBox [0 0 {PAGE_WIDTH * PT_PER_PX:.2f} {PAGE_HEIGHT * PT_PER_PX:.2f}]"
            f" /Resources {resources} 0 R /Contents {content} 0 R{f' /Annots [{links}]' if links else ''} >>"
        ))
    objects.fill(tree, f"<< /Type /Pages /Kids [{' '.join(f'{kid} 0 R' for kid in kids)}] /Count {len(kids)} >>")
    objects.fill(
        root,
        f"<< /Type /Catalog /Pages {tree} 0 R /Lang ({language}) /ViewerPreferences << /DisplayDocTitle true >> >>",
    )
    info = objects.add(
        f"<< /Title {_text_string(title)} /Creator (magenticX) /Producer (magenticX)"
        f" /CreationDate (D:{created:%Y%m%d%H%M%S}Z) >>"
    )
    return objects.file(root, info)


__all__ = ["build_pdf"]
