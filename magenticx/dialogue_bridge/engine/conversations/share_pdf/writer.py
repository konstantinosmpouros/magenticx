"""Serialising the laid-out pages, fonts and images into the PDF file's objects."""
from __future__ import annotations

from collections.abc import Iterable
from io import BytesIO
from typing import Optional

from engine.conversations.share_pdf.fonts import _FontRegistry, _UnicodeFont
from engine.conversations.share_pdf.png import _PngImage


def _to_unicode_cmap(cids: list[int]) -> bytes:
    lines = [
        "/CIDInit /ProcSet findresource begin",
        "12 dict begin",
        "begincmap",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
        "/CMapName /MagenticXToUnicode def",
        "/CMapType 2 def",
        "1 begincodespacerange",
        "<0000> <FFFF>",
        "endcodespacerange",
    ]
    for index in range(0, len(cids), 100):
        chunk = cids[index:index + 100]
        lines.append(f"{len(chunk)} beginbfchar")
        lines.extend(f"<{cid:04X}> <{cid:04X}>" for cid in chunk)
        lines.append("endbfchar")
    lines.extend(["endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end"])
    return "\n".join(lines).encode("ascii")


def _cid_to_gid_map(font: _UnicodeFont, cids: list[int], glyph_ids: dict[str, int]) -> bytes:
    max_cid = max(cids, default=0)
    mapping = bytearray((max_cid + 1) * 2)
    for cid in cids:
        glyph_name = font.cmap.get(cid)
        gid = glyph_ids.get(glyph_name or "", 0)
        mapping[cid * 2:cid * 2 + 2] = gid.to_bytes(2, "big")
    return bytes(mapping)


def _width_array(font: _UnicodeFont, cids: list[int]) -> str:
    return " ".join(f"{cid} [{font.width_for_cid(cid)}]" for cid in cids)


def _stream_object(data: bytes, extra: bytes = b"") -> bytes:
    return b"<< /Length " + str(len(data)).encode("ascii") + extra + b" >>\nstream\n" + data + b"\nendstream"


def _build_pdf(
    page_streams: Iterable[list[str]],
    registry: _FontRegistry,
    images: list[_PngImage],
) -> bytes:
    pages = list(page_streams)
    used_fonts = registry.used_fonts
    font_resource_parts: list[bytes] = []
    objects: list[bytes] = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
    ]

    pages_object_index = len(objects)
    objects.append(b"")

    for font in used_fonts:
        base_object_id = len(objects) + 1
        type0_id = base_object_id
        cid_id = base_object_id + 1
        descriptor_id = base_object_id + 2
        file_id = base_object_id + 3
        to_unicode_id = base_object_id + 4
        cid_gid_id = base_object_id + 5
        used_cids = sorted(font.used_cids | {0x20, 0x25A1})
        font_data, glyph_ids = font.subset_data_and_glyph_ids(used_cids)
        to_unicode = _to_unicode_cmap(used_cids)
        cid_gid_map = _cid_to_gid_map(font, used_cids, glyph_ids)
        font_name = font.font_name
        font_resource_parts.append(f"/{font.resource_name} {type0_id} 0 R".encode("ascii"))
        objects.extend([
            b"<< /Type /Font /Subtype /Type0 /BaseFont /"
            + font_name.encode("ascii")
            + f" /Encoding /Identity-H /DescendantFonts [{cid_id} 0 R] /ToUnicode {to_unicode_id} 0 R >>".encode("ascii"),
            b"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /"
            + font_name.encode("ascii")
            + b" /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor "
            + f"{descriptor_id} 0 R".encode("ascii")
            + b" /DW 500 /W ["
            + _width_array(font, used_cids).encode("ascii")
            + b"] /CIDToGIDMap "
            + f"{cid_gid_id} 0 R".encode("ascii")
            + b" >>",
            b"<< /Type /FontDescriptor /FontName /"
            + font_name.encode("ascii")
            + b" /Flags 32 /FontBBox [-1000 -300 2000 1200] /ItalicAngle 0 /Ascent 950 /Descent -250 /CapHeight 700 /StemV 80 /FontFile2 "
            + f"{file_id} 0 R".encode("ascii")
            + b" >>",
            _stream_object(font_data),
            _stream_object(to_unicode),
            _stream_object(cid_gid_map),
        ])

    image_resource_parts: list[bytes] = []
    for image in images:
        image_id = len(objects) + 1
        smask_id: Optional[int] = None
        if image.alpha_stream is not None:
            smask_id = image_id + 1

        smask_ref = f" /SMask {smask_id} 0 R".encode("ascii") if smask_id is not None else b""
        image_dict = (
            b"<< /Type /XObject /Subtype /Image /Width "
            + str(image.width).encode("ascii")
            + b" /Height "
            + str(image.height).encode("ascii")
            + b" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode"
            + smask_ref
            + b" /Length "
            + str(len(image.rgb_stream)).encode("ascii")
            + b" >>\nstream\n"
            + image.rgb_stream
            + b"\nendstream"
        )
        objects.append(image_dict)
        image_resource_parts.append(f"/{image.resource_name} {image_id} 0 R".encode("ascii"))

        if image.alpha_stream is not None:
            smask_dict = (
                b"<< /Type /XObject /Subtype /Image /Width "
                + str(image.width).encode("ascii")
                + b" /Height "
                + str(image.height).encode("ascii")
                + b" /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length "
                + str(len(image.alpha_stream)).encode("ascii")
                + b" >>\nstream\n"
                + image.alpha_stream
                + b"\nendstream"
            )
            objects.append(smask_dict)

    page_start_id = len(objects) + 1
    objects[pages_object_index] = (
        b"<< /Type /Pages /Kids ["
        + b" ".join(f"{page_start_id + (index * 2)} 0 R".encode("ascii") for index in range(len(pages)))
        + f"] /Count {len(pages)} >>".encode("ascii")
    )
    font_resources = b"<< " + b" ".join(font_resource_parts) + b" >>"
    xobject_resources = (
        b" /XObject << " + b" ".join(image_resource_parts) + b" >>"
        if image_resource_parts
        else b""
    )

    for index, commands in enumerate(pages):
        page_obj = page_start_id + (index * 2)
        content_obj = page_obj + 1
        objects.append(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font "
            + font_resources
            + xobject_resources
            + f" >> /Contents {content_obj} 0 R >>".encode("ascii")
        )
        stream = "\n".join(commands).encode("ascii")
        objects.append(_stream_object(stream))

    output = BytesIO()
    output.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for number, obj in enumerate(objects, start=1):
        offsets.append(output.tell())
        output.write(f"{number} 0 obj\n".encode("ascii"))
        output.write(obj)
        output.write(b"\nendobj\n")
    xref = output.tell()
    output.write(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    output.write(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        output.write(f"{offset:010d} 00000 n \n".encode("ascii"))
    output.write(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode("ascii")
    )
    return output.getvalue()
