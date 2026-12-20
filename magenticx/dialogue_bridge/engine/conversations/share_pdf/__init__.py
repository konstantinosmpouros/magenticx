"""A conversation as a PDF: the export scope, the page layout and the PDF file itself.

Dependency-light by design (fontTools for the font subsets, nothing else): the
scope and its document blocks (``scope``), the page layout (``document``), the
Markdown subset it draws (``markdown``), the embedded fonts (``fonts``), the
logo (``png``) and the file's objects (``writer``).
"""
