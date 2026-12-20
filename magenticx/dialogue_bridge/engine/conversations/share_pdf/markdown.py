"""The Markdown subset a conversation PDF renders: blocks, tables, inline cleanup and wrapping."""
from __future__ import annotations

import re
import textwrap
from typing import Optional

from engine.conversations.share_pdf.scope import _NOTICE_MARK


class _MarkdownBlock:
    """One Markdown block (paragraph, heading, list item, quote, code, table, rule) to lay out."""

    def __init__(self, kind: str, text: str, data: Optional[dict] = None) -> None:
        self.kind = kind
        self.text = text
        self.data = data

    @property
    def estimated_lines(self) -> int:
        if self.kind == "table" and self.data:
            return len(self.data.get("rows", [])) + 2
        if self.kind == "hr":
            return 1
        width = 78 if self.kind == "code" else 84
        return max(1, len(_wrap_text(self.text, width)))


def _clean_text(value: str) -> str:
    return re.sub(r"\s+", " ", value.replace("\x00", " ")).strip()


def _is_table_separator(line: str) -> bool:
    s = line.strip()
    if "|" not in s:
        return False
    inner = s.strip("|")
    parts = [p.strip() for p in inner.split("|")]
    return bool(parts) and all(p and re.fullmatch(r":?-{2,}:?", p) for p in parts)


def _split_table_row(line: str) -> list[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [_clean_inline_markdown(cell.strip()) for cell in s.split("|")]


def _markdown_blocks(value: str) -> list[_MarkdownBlock]:
    raw_lines = value.replace("\x00", " ").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    lines = [line.rstrip() for line in raw_lines]
    blocks: list[_MarkdownBlock] = []
    n = len(lines)
    i = 0
    while i < n:
        line = lines[i]
        stripped = line.lstrip()

        if stripped.startswith("```"):
            language = stripped[3:].strip()
            i += 1
            code_lines: list[str] = []
            while i < n and not lines[i].lstrip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            if i < n:
                i += 1
            blocks.append(_MarkdownBlock("code", "\n".join(code_lines), data={"language": language}))
            continue

        if not line.strip():
            blocks.append(_MarkdownBlock("blank", ""))
            i += 1
            continue

        if stripped.startswith(_NOTICE_MARK):
            blocks.append(_MarkdownBlock("notice", stripped[len(_NOTICE_MARK):].strip()))
            i += 1
            continue

        if re.match(r"^\s*([-*_])(?:\s*\1){2,}\s*$", line):
            blocks.append(_MarkdownBlock("hr", ""))
            i += 1
            continue

        if "|" in line and i + 1 < n and _is_table_separator(lines[i + 1]):
            headers = _split_table_row(line)
            i += 2
            rows: list[list[str]] = []
            while i < n and lines[i].strip() and "|" in lines[i]:
                rows.append(_split_table_row(lines[i]))
                i += 1
            blocks.append(_MarkdownBlock("table", "", data={"headers": headers, "rows": rows}))
            continue

        heading = re.match(r"^\s{0,3}(#{1,6})\s+(.+)$", line)
        if heading:
            level = len(heading.group(1))
            blocks.append(
                _MarkdownBlock("heading", _clean_inline_markdown(heading.group(2)), data={"level": level})
            )
            i += 1
            continue

        quote = re.match(r"^\s{0,3}>\s?(.*)$", line)
        if quote:
            quote_lines = [_clean_inline_markdown(quote.group(1))]
            i += 1
            while i < n:
                nxt = re.match(r"^\s{0,3}>\s?(.*)$", lines[i])
                if not nxt:
                    break
                quote_lines.append(_clean_inline_markdown(nxt.group(1)))
                i += 1
            joined = "\n".join(line for line in quote_lines if line.strip())
            blocks.append(_MarkdownBlock("quote", joined or ""))
            continue

        footnote_def = re.match(r"^\s*\[\^([^\]]+)\]:\s*(.+)$", line)
        if footnote_def:
            blocks.append(
                _MarkdownBlock(
                    "footnote",
                    _clean_inline_markdown(footnote_def.group(2)),
                    data={"id": footnote_def.group(1)},
                )
            )
            i += 1
            continue

        bullet = re.match(r"^\s*(?:[-*+]|\d+[.)])\s+(.+)$", line)
        if bullet:
            text = bullet.group(1)
            task_match = re.match(r"^\[([ xX])\]\s+(.+)$", text)
            if task_match:
                blocks.append(
                    _MarkdownBlock(
                        "task",
                        _clean_inline_markdown(task_match.group(2)),
                        data={"done": task_match.group(1).lower() == "x"},
                    )
                )
            else:
                blocks.append(_MarkdownBlock("bullet", _clean_inline_markdown(text)))
            i += 1
            continue

        cleaned = _clean_inline_markdown(line)
        if cleaned:
            blocks.append(_MarkdownBlock("paragraph", cleaned))
        else:
            blocks.append(_MarkdownBlock("blank", ""))
        i += 1

    while blocks and blocks[-1].kind == "blank":
        blocks.pop()
    return blocks


def _clean_inline_markdown(value: str) -> str:
    text = re.sub(r"<!--.*?-->", "", value, flags=re.DOTALL)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"!\[([^\]]*)\]\([^)]+\)", lambda m: m.group(1) or "[image]", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"\[\^[^\]]+\]", "", text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"\1", text)
    text = re.sub(r"__([^_]+)__", r"\1", text)
    text = re.sub(r"\*([^*]+)\*", r"\1", text)
    text = re.sub(r"_([^_]+)_", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    return _clean_text(text)


def _wrap_text(value: str, width: int) -> list[str]:
    paragraphs = value.splitlines() or [value]
    lines: list[str] = []
    for paragraph in paragraphs:
        wrapped = textwrap.wrap(paragraph.strip(), width=width, replace_whitespace=True, drop_whitespace=True)
        lines.extend(wrapped or [""])
    return lines


