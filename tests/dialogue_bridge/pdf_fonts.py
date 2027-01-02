"""The conversation PDF's fonts on a test host, and its pages read back as text.

The image installs Noto Sans and DejaVu under ``/usr/share/fonts``; a host may
have neither, so the tests fall back to a font it has. Everything after the
choice of the file (measures, subsets, the PDF itself) is the real code.
"""
from __future__ import annotations

from pathlib import Path

import pypdfium2 as pdfium
import pytest

from engine.conversations.share_pdf import fonts

_HOST_FONTS = (
    ("C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/segoeuib.ttf"),
    ("C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/arialbd.ttf"),
)


def use_host_fonts(monkeypatch: pytest.MonkeyPatch) -> None:
    """Make ``FontSet.load`` work here; skip the test on a host without any font it can use."""
    if any((fonts.FONTS_ROOT / family.regular).is_file() for family in fonts.TEXT_FAMILIES):
        return
    for regular, bold in _HOST_FONTS:
        if Path(regular).is_file():
            monkeypatch.setattr(fonts, "TEXT_FAMILIES", (fonts.FontFamily(regular, bold),))
            return
    pytest.skip("No TrueType font on this host for the PDF.")


def pages_of(pdf: bytes) -> list[str]:
    """Each page's text, lines joined by a space."""
    document = pdfium.PdfDocument(pdf)
    return [" ".join(page.get_textpage().get_text_range().split()) for page in document]


def text_of(pdf: bytes) -> str:
    return " ".join(pages_of(pdf))
