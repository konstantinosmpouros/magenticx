"""The PDF page layout: the palette, the page frame and every block a conversation export draws.

:func:`render_conversation_pdf` is the entry point; :class:`_PdfDocument`
lays text, Markdown blocks, tables and the logo out on letter pages, then
hands the page streams to :mod:`engine.conversations.share_pdf.writer`.
"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Optional

from core.database import ConversationTable, MessageTable
from engine.conversations.share_pdf.fonts import _FontRegistry
from engine.conversations.share_pdf.markdown import (
    _clean_text,
    _markdown_blocks,
    _MarkdownBlock,
    _wrap_text,
)
from engine.conversations.share_pdf.png import _load_logo, _PngImage
from engine.conversations.share_pdf.scope import PdfExportMode, _Turn, conversation_turns
from engine.conversations.share_pdf.writer import _build_pdf
from schema import ConversationSource
from utils.citations import number_citations

_INK = (24, 24, 28)
_INK_SOFT = (84, 84, 92)
_INK_FAINT = (140, 140, 148)
_RULE = (224, 224, 230)
_PAGE_BG = (255, 255, 255)
_CODE_BG = (245, 245, 247)
_CODE_INK = (38, 38, 44)
_DARK_MAGENTA = (122, 31, 92)

def render_conversation_pdf(
    conversation: ConversationTable,
    messages: list[MessageTable],
    mode: PdfExportMode,
    sources: Mapping[str, ConversationSource] | None = None,
) -> bytes:
    """Render the scoped messages as a PDF. Citation markers become numbered
    references, listed under "Sources" at the end (plan 42); without ``sources``
    every marker is dropped rather than printed raw."""
    title = conversation.title or conversation.agent_name or "Conversation"
    exported_at = datetime.now(timezone.utc).strftime("%b %d, %Y · %H:%M UTC")
    writer = _PdfDocument(title=title, exported_at=exported_at)
    writer.add_title(title)
    writer.add_meta_row("Agent", conversation.agent.name if conversation.agent else conversation.agent_name or "Unknown")
    writer.add_meta_row("Exported", exported_at)
    writer.add_rule()

    turns = conversation_turns(messages)
    if not turns:
        writer.add_paragraph("No messages were available for this export.", size=11, color=_INK_SOFT)
    texts, cited = number_citations([turn.content for turn in turns], sources or {})
    for index, (turn, text) in enumerate(zip(turns, texts), start=1):
        writer.add_message(index, turn, content=text)
    if cited:
        writer.add_rule()
        writer.add_paragraph("Sources", size=11, color=_DARK_MAGENTA)
        for source in cited:
            writer.add_paragraph(f"[{source.number}] {source.title} — {source.url}", size=9.5, color=_INK_SOFT)

    return writer.to_bytes()


class _PdfDocument:
    """One PDF being laid out: letter pages with a logo, timestamp and page number, filled top to bottom."""

    page_width = 612
    page_height = 792
    margin_x = 56
    margin_bottom = 60
    header_band = 56
    content_top = page_height - 78
    leading = 14

    def __init__(self, title: str, exported_at: str) -> None:
        self.title = title
        self.exported_at = exported_at
        self.fonts = _FontRegistry.load()
        self.logo = _load_logo()
        self.pages: list[list[str]] = []
        self.current: list[str] = []
        self.y = 0
        self._page_count = 0
        self._new_page()

    def _new_page(self) -> None:
        if self.current:
            self.pages.append(self.current)
        self.current = []
        self._page_count += 1
        self.y = self.content_top

        self._draw_rect(0, 0, self.page_width, self.page_height, _PAGE_BG)

        if self.logo is not None:
            logo_h = 26.0
            logo_w = logo_h * (self.logo.width / self.logo.height)
            self._draw_image(self.logo, self.margin_x, self.page_height - 42, logo_w, logo_h)

        ts_w = self._measure_text(self.exported_at, 8.5)
        self._text(
            self.exported_at,
            self.page_width - self.margin_x - ts_w,
            self.page_height - 30,
            8.5,
            color=_INK_FAINT,
        )

        footer_rule_y = 42
        self._draw_rect(
            self.margin_x,
            footer_rule_y,
            self.page_width - (self.margin_x * 2),
            0.4,
            _RULE,
        )

        page_label = str(self._page_count)
        page_label_w = self._measure_text(page_label, 8.5)
        self._text(
            page_label,
            (self.page_width - page_label_w) / 2,
            26,
            8.5,
            color=_INK_FAINT,
        )

    def _ensure_space(self, needed: float) -> None:
        if self.y - needed < self.margin_bottom:
            self._new_page()

    def _draw_rect(self, x: float, y: float, width: float, height: float, color: tuple[int, int, int]) -> None:
        r, g, b = (value / 255 for value in color)
        self.current.append(f"{r:.3f} {g:.3f} {b:.3f} rg {x:.2f} {y:.2f} {width:.2f} {height:.2f} re f")

    def _draw_image(self, image: "_PngImage", x: float, y: float, width: float, height: float) -> None:
        self.current.append(
            f"q {width:.2f} 0 0 {height:.2f} {x:.2f} {y:.2f} cm /{image.resource_name} Do Q"
        )

    def _measure_text(self, value: str, size: float) -> float:
        width = 0.0
        for character in value:
            font, codepoint = self.fonts.font_for_codepoint(ord(character))
            width += font.width_for_cid(codepoint) * size / 1000
        return width

    def _text(
        self,
        value: str,
        x: float,
        y: float,
        size: float,
        *,
        color: tuple[int, int, int] = _INK,
        bold: bool = False,
    ) -> None:
        r, g, b = (component / 255 for component in color)
        cursor_x = x
        for font, encoded, width in self.fonts.encode_runs(value, size):
            self.current.append(
                f"BT /{font.resource_name} {size:.2f} Tf {r:.3f} {g:.3f} {b:.3f} rg {cursor_x:.2f} {y:.2f} Td <{encoded}> Tj ET"
            )
            cursor_x += width

    def add_title(self, title: str) -> None:
        lines = _wrap_text(_clean_text(title), 50)
        for line in lines[:3]:
            self._ensure_space(26)
            self._text(line, self.margin_x, self.y, 22, color=_INK, bold=True)
            self.y -= 26
        self.y -= 4

    def add_meta_row(self, label: str, value: str) -> None:
        self._ensure_space(18)
        self._text(label.upper(), self.margin_x, self.y, 8, color=_DARK_MAGENTA)
        self._text(_clean_text(value), self.margin_x + 80, self.y, 10, color=_INK_SOFT)
        self.y -= 17

    def add_rule(self) -> None:
        self._ensure_space(18)
        self._draw_rect(self.margin_x, self.y - 4, self.page_width - (self.margin_x * 2), 0.6, _RULE)
        self.y -= 24

    def add_paragraph(self, value: str, *, size: float = 10, color: tuple[int, int, int] = _INK) -> None:
        for line in _wrap_text(_clean_text(value), 86):
            self._ensure_space(self.leading)
            self._text(line, self.margin_x, self.y, size, color=color)
            self.y -= self.leading

    def add_message(self, index: int, message: _Turn, *, content: str | None = None) -> None:
        is_ai = message.sender == "ai"
        sender = "Assistant" if is_ai else "You"
        role_color = _DARK_MAGENTA if is_ai else _INK
        created = message.created_at.strftime("%b %d, %Y · %H:%M") if message.created_at else ""

        blocks = _markdown_blocks(message.content if content is None else content)
        attachments = message.attachments
        if attachments:
            attachment_names = ", ".join(_clean_text(item.file_name) for item in attachments)
            blocks.append(_MarkdownBlock("paragraph", f"Attachments: {attachment_names}"))

        # Keep the header with the message's first lines, not with all of it: a
        # long message reserving its whole height left the page before it empty
        # (the first page, under the title, when the first prompt was long).
        first_lines = sum(block.estimated_lines for block in blocks[:3]) if blocks else 1
        self._ensure_space(38 + min(first_lines, 4) * self.leading)

        role_label = sender.upper()
        self._text(role_label, self.margin_x, self.y, 9.5, color=role_color)
        cursor_x = self.margin_x + self._measure_text(role_label, 9.5)
        if created:
            separator = "   ·   "
            self._text(separator, cursor_x, self.y, 9.5, color=_INK_FAINT)
            cursor_x += self._measure_text(separator, 9.5)
            self._text(created, cursor_x, self.y, 9.5, color=_INK_FAINT)
        self.y -= 12

        self._draw_rect(
            self.margin_x,
            self.y + 4,
            self.page_width - (self.margin_x * 2),
            0.4,
            _RULE,
        )
        self.y -= 10

        if not blocks:
            blocks = [_MarkdownBlock("paragraph", "(No text content)")]
        for block in blocks:
            self._render_markdown_block(block)
        self.y -= 14

    def _render_markdown_block(self, block: "_MarkdownBlock") -> None:
        if block.kind == "blank":
            self.y -= 6
            return
        if block.kind == "notice":
            # A background task's end between an answer's parts: quiet, like
            # the chat's marker, never read as part of the answer's text.
            self._ensure_space(self.leading + 10)
            self.y -= 2
            self._text(block.text, self.margin_x, self.y, 8.5, color=_INK_FAINT)
            self.y -= self.leading + 2
            return
        if block.kind == "heading":
            level = (block.data or {}).get("level", 1)
            size = {1: 14, 2: 13, 3: 12}.get(level, 11)
            line_step = size + 5
            for line in _wrap_text(block.text, 70):
                self._ensure_space(line_step + 4)
                self._text(line, self.margin_x, self.y, size, color=_INK, bold=True)
                self.y -= line_step
            self.y -= 4
            return
        if block.kind == "hr":
            self._ensure_space(16)
            self.y -= 4
            self._draw_rect(
                self.margin_x + 60,
                self.y,
                self.page_width - (self.margin_x + 60) * 2,
                0.5,
                _RULE,
            )
            self.y -= 12
            return
        if block.kind == "code":
            language = (block.data or {}).get("language", "")
            lines = _wrap_text(block.text, 78) or [""]
            line_h = 13
            padding_top = 9
            padding_bottom = 8
            tag_height = 12 if language else 0
            block_height = padding_top + (len(lines) * line_h) + padding_bottom
            self._ensure_space(block_height + tag_height + 6)

            if language:
                self._text(
                    language.upper(),
                    self.margin_x + 14,
                    self.y,
                    7.5,
                    color=_DARK_MAGENTA,
                )
                self.y -= tag_height

            block_top = self.y + 6
            block_left = self.margin_x
            block_width = self.page_width - (self.margin_x * 2)
            self._draw_rect(block_left, block_top - block_height, block_width, block_height, _CODE_BG)
            self._draw_rect(block_left, block_top - block_height, 2.0, block_height, _DARK_MAGENTA)

            text_y = block_top - padding_top - 9
            for line in lines:
                self._text(line, block_left + 14, text_y, 9, color=_CODE_INK)
                text_y -= line_h
            self.y = block_top - block_height - 8
            return
        if block.kind == "quote":
            wrapped = _wrap_text(block.text, 80)
            text_x = self.margin_x + 16
            for line in wrapped:
                self._ensure_space(self.leading)
                self._draw_rect(self.margin_x + 4, self.y - 2, 2, self.leading, _DARK_MAGENTA)
                self._text(line, text_x, self.y, 10, color=_INK_SOFT)
                self.y -= self.leading
            self.y -= 4
            return
        if block.kind == "table" and block.data:
            self._render_table(block.data.get("headers", []), block.data.get("rows", []))
            return
        if block.kind == "task":
            done = bool((block.data or {}).get("done"))
            marker = "✓" if done else "□"
            marker_color = _DARK_MAGENTA if done else _INK_FAINT
            text_color = _INK if done else _INK_SOFT
            wrapped = _wrap_text(block.text, 78)
            indent = self._measure_text("X  ", 10)
            for line_index, line in enumerate(wrapped):
                self._ensure_space(self.leading)
                if line_index == 0:
                    self._text(marker, self.margin_x + 4, self.y, 10, color=marker_color)
                self._text(line, self.margin_x + 4 + indent, self.y, 10, color=text_color)
                self.y -= self.leading
            return
        if block.kind == "footnote":
            fid = (block.data or {}).get("id", "")
            label = f"[{fid}] " if fid else ""
            wrapped = _wrap_text(label + block.text, 92)
            for line in wrapped:
                self._ensure_space(self.leading - 2)
                self._text(line, self.margin_x + 4, self.y, 9, color=_INK_SOFT)
                self.y -= self.leading - 2
            self.y -= 2
            return
        if block.kind == "bullet":
            wrapped = _wrap_text(block.text, 80)
            bullet_prefix = "•  "
            prefix_w = self._measure_text(bullet_prefix, 10)
            for line_index, line in enumerate(wrapped):
                self._ensure_space(self.leading)
                if line_index == 0:
                    self._text("•", self.margin_x + 4, self.y, 10, color=_DARK_MAGENTA)
                    self._text(line, self.margin_x + 4 + prefix_w, self.y, 10, color=_INK)
                else:
                    self._text(line, self.margin_x + 4 + prefix_w, self.y, 10, color=_INK)
                self.y -= self.leading
            return
        for line in _wrap_text(block.text, 86):
            self._ensure_space(self.leading)
            self._text(line, self.margin_x, self.y, 10, color=_INK)
            self.y -= self.leading

    def _render_table(self, headers: list[str], rows: list[list[str]]) -> None:
        if not headers and not rows:
            return
        col_count = max(len(headers), max((len(row) for row in rows), default=0))
        if col_count == 0:
            return
        table_width = self.page_width - (self.margin_x * 2)
        col_width = table_width / col_count
        chars_per_col = max(5, int(col_width / 5.5))
        line_h = 13
        pad_top = 11
        pad_bottom = 5

        def draw_row(cells: list[str], size: float, color: tuple[int, int, int], bg: Optional[tuple[int, int, int]] = None) -> None:
            wrapped_cells = []
            for col_index in range(col_count):
                cell = cells[col_index] if col_index < len(cells) else ""
                wrapped_cells.append(_wrap_text(cell, chars_per_col) or [""])
            n_lines = max((len(w) for w in wrapped_cells), default=1)
            row_h = pad_top + (n_lines - 1) * line_h + pad_bottom
            self._ensure_space(row_h + 2)
            top_y = self.y
            if bg is not None:
                self._draw_rect(self.margin_x, top_y - row_h, table_width, row_h, bg)
            for col_index, cell_lines in enumerate(wrapped_cells):
                cx = self.margin_x + col_index * col_width + 6
                cy = top_y - pad_top
                for cell_line in cell_lines:
                    self._text(cell_line, cx, cy, size, color=color)
                    cy -= line_h
            self.y = top_y - row_h

        if headers:
            draw_row(headers, 9.5, _DARK_MAGENTA, bg=(250, 240, 247))
            self._draw_rect(self.margin_x, self.y, table_width, 0.6, _DARK_MAGENTA)
            self.y -= 1

        for row_index, row in enumerate(rows):
            draw_row(row, 10, _INK)
            if row_index < len(rows) - 1:
                self._draw_rect(self.margin_x, self.y, table_width, 0.3, _RULE)
                self.y -= 1

        self._draw_rect(self.margin_x, self.y, table_width, 0.4, _RULE)
        self.y -= 14

    def to_bytes(self) -> bytes:
        if self.current:
            self.pages.append(self.current)
            self.current = []
        images = [self.logo] if self.logo is not None else []
        return _build_pdf(self.pages, self.fonts, images)


