"""What the conversation PDF draws: Markdown, charts, formulas, and the cards of an answer's work.

The pages are read back with PDFium, so a test sees what a reader sees.
"""
from __future__ import annotations

import json
import re
import time
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pypdfium2 as pdfium
import pytest

from engine.conversations.share_pdf import document
from engine.conversations.share_pdf.chart_data import read_chart, scale_for
from engine.conversations.share_pdf.document import Material, render_conversation_pdf
from engine.conversations.share_pdf.fonts import FontSet
from engine.conversations.share_pdf.formulas import read_formula
from engine.conversations.share_pdf.inline import read_inline, safe_url
from engine.conversations.share_pdf.markdown import ItemList, Table, read_markdown
from engine.conversations.share_pdf.typeset import Look, Typesetter
from engine.conversations.share_pdf.words import Words
from pdf_fonts import pages_of, text_of, use_host_fonts
from schema import UI_LANGUAGES

AT = datetime(2026, 12, 29, 9, 31)
CONVERSATION = SimpleNamespace(title="A title", agent=SimpleNamespace(name="Omni"), agent_name="Omni", updated_at=AT)


@pytest.fixture(autouse=True)
def host_fonts(monkeypatch):
    use_host_fonts(monkeypatch)


def message(content: str = "", events: list | None = None, sender: str = "ai", **more):
    return SimpleNamespace(**{
        "id": "m", "sender": sender, "content": content, "created_at": AT, "raw_events": events, "attachments": [],
        "agent_name": None, "kind": None, "task_notice": None, "command": None, "canvas_edit": None, "page_ask": None,
        "is_error": False, "streaming_status": "completed", **more,
    })


def draw(*messages, **material) -> bytes:
    return render_conversation_pdf(CONVERSATION, list(messages), Material(**material))


def event(kind: str, **value) -> dict:
    return {"type": "CUSTOM", "name": kind, "value": value}


def call(number: int, tool: str, arguments: dict, result: dict | None) -> list[dict]:
    started = [{"type": "TOOL_CALL_START", "toolCallId": str(number), "toolCallName": tool},
               {"type": "TOOL_CALL_ARGS", "toolCallId": str(number), "delta": json.dumps(arguments)}]
    return started if result is None else [
        *started, {"type": "TOOL_CALL_RESULT", "toolCallId": str(number), "content": json.dumps(result)}]


# ---------------------------------------------------------------- Markdown
def test_marks_are_styles_and_never_print():
    page = text_of(draw(message(
        "## Head\n**bold** *slanted* ~~gone~~ `code_x` a_b_c 2 * 3\n\n1. one\n   - [x] done\n2. two\n\n> quoted\n\n```py\nx = 1\n```\n\nH&amp;M<br>next"
    )))
    assert "Head bold slanted gone code_x a_b_c 2 * 3" in page
    for words in ("one", "done", "two", "quoted", "Python", "x = 1", "H&M next"):
        assert words in page
    assert not re.search(r"\*\*|~~|```|## |&amp;|<br>|\[x\]", page)


def test_a_tables_header_is_on_every_page_and_no_row_is_lost():
    rows = "\n".join(f"| row{number} | {'many words ' * 8} | {number} € |" for number in range(90))
    pages = pages_of(draw(message(f"| Name | Notes | Amount |\n|---|---|---|\n{rows}")))
    assert len(pages) > 2 and all("Name Notes Amount" in page for page in pages)
    assert [int(number) for page in pages for number in re.findall(r"row(\d+)", page)] == list(range(90))


def test_lists_keep_their_entries_together_and_loose_ones_apart():
    (tight, _, loose) = read_markdown("- a\n- b\n\ntext\n\n- c\n\n- d").blocks
    assert isinstance(tight, ItemList) and not tight.loose
    assert isinstance(loose, ItemList) and loose.loose and len(loose.items) == 2


def test_a_pipe_in_code_does_not_divide_a_cell():
    (table,) = read_markdown("| a | b |\n|:-|-:|\n| `x|y` | 1 \\| 2 |").blocks
    assert isinstance(table, Table) and table.rows == [["`x|y`", "1 | 2"]] and table.right == {1}


@pytest.mark.parametrize(("url", "safe"), [
    ("https://example.org/a b", None), ("javascript:alert(1)", None), ("data:text/html,x", None), ("file:///etc/passwd", None),
    ("//example.org", None), ("https://", None), ("mailto:a@example.org", "mailto:a@example.org"),
    ("https://example.org/χανιά?q=(1)", "https://example.org/%CF%87%CE%B1%CE%BD%CE%B9%CE%AC?q=(1)"),
])
def test_only_safe_addresses_open(url, safe):
    assert safe_url(url) == safe


def test_links_are_annotations_and_unsafe_ones_are_words():
    pdf = draw(message("[good](https://example.org/x) [bad](javascript:alert(1)) https://example.org/bare."))
    addresses = [bytes.fromhex(found.decode()) for found in re.findall(rb"/URI <([0-9a-f]+)>", pdf)]
    assert addresses == [b"https://example.org/x", b"https://example.org/bare"]
    assert "good bad https://example.org/bare." in text_of(pdf)


def test_citations_are_numbers_with_their_sources_at_the_end():
    source = SimpleNamespace(id="ab12", title="A guide", url="https://www.example.org/guide")
    pdf = draw(message("Free entry. [src:ab12] Open late. [src:nope]"), sources={"ab12": source})
    page = text_of(pdf)
    assert "src:" not in page and "Sources" in page and "1 A guide example.org" in page
    assert b"/URI <" + source.url.encode().hex().encode() + b">" in pdf


@pytest.mark.parametrize("text", [
    "[[" * 20_000, "*a " * 13_000, "`a``b```c" * 4_000, "[a](" * 9_000, "<!--" * 9_000, "> " * 50_000, "- " * 50_000,
    "|a" * 30_000 + "\n" + "|-" * 30_000, "$$\na\n" * 15_000, "$$" + "{" * 3_000 + "$$", "x" * 120_000,
], ids=range(11))
def test_broken_markdown_costs_no_more_than_its_length(text):
    started = time.monotonic()
    assert draw(message(text)).startswith(b"%PDF")
    assert time.monotonic() - started < 20


def test_a_document_has_a_last_page(monkeypatch):
    monkeypatch.setattr(document, "_MOST_PAGES", 3)
    pages = pages_of(draw(message("A paragraph of words. " * 3_000)))
    assert len(pages) <= 4 and "this document ends here" in pages[-1]


# ---------------------------------------------------------------- lines
def _lines(text: str, width: float) -> list[str]:
    return [line.text for line in Typesetter(FontSet.load()).lines(read_inline(text), Look(), width)]


@pytest.mark.parametrize("unit", ["700 €", "20 %", "4 km", "15 °C", "$ 30"])
def test_a_number_keeps_its_unit_at_every_width(unit):
    for width in range(90, 420, 7):
        assert any(unit in line for line in _lines(f"The whole price for everybody is {unit} and not more than that", width))


def test_no_single_character_stands_alone_at_the_end():
    for width in range(90, 420, 7):
        assert len(_lines("We went from the old harbour up to plan B", width)[-1]) > 1


def test_a_line_that_introduces_something_is_on_its_page():
    for lines in range(20, 60):
        pages = pages_of(draw(message("words\n\n" * lines + "These are the options:\n\n| Option | Price |\n|---|---|\n| one | 2 € |")))
        assert any("the options: Option Price one" in page for page in pages), lines


def test_a_word_wider_than_the_line_is_divided():
    lines = _lines("see " + "verylongword" * 12, 200)
    assert len(lines) > 3 and "".join(lines).replace(" ", "") == "see" + "verylongword" * 12


# ---------------------------------------------------------------- charts and formulas
SERIES = [{"key": "a", "label": "Shop"}, {"key": "b", "label": "Online", "type": "line", "axis": "right"}]
DATA = [{"m": "Jan", "a": 1200, "b": 3}, {"m": "Feb", "a": -400, "b": None}, {"m": "Mar", "a": 900.5, "b": 7}]


@pytest.mark.parametrize("kind", ["bar", "line", "area", "pie", "radar", "radial", "scatter", "composed"])
@pytest.mark.parametrize("more", [{}, {"stacked": True, "show_values": True}, {"horizontal": True, "show_values": True}])
def test_every_kind_of_chart_is_drawn(kind, more):
    data = [{**row, "m": number} for number, row in enumerate(DATA)] if kind == "scatter" else DATA
    chart = event("RENDER_CHART", chart_id="c", type=kind, title="Sales", subtitle="In euro", x_key="m", series=SERIES, data=data, **more)
    page = text_of(draw(message("Look.", [chart])))
    assert "Sales In euro" in page
    assert ("Jan" in page) if kind != "scatter" else ("Shop" in page and "Online" in page)


def test_a_chart_drawn_again_shows_once_and_a_broken_one_not_at_all():
    chart = {"chart_id": "c", "type": "bar", "title": "First", "x_key": "m", "series": SERIES, "data": DATA}
    page = text_of(draw(message("", [
        event("RENDER_CHART", **chart), event("RENDER_CHART", **{**chart, "title": "Second"}),
        event("RENDER_CHART", **{**chart, "chart_id": "d", "title": "Third", "data": "x"}),
    ])))
    assert "Second" in page and "First" not in page and "Third" not in page


def test_a_scale_is_round_and_holds_its_values():
    for values in ([0.0], [5.0, 5.0], [-3.0, 8.0], [0.00012, 0.0007], [1e9, 3.2e9]):
        scale = scale_for(values)
        assert scale.low <= min(values) and max(values) <= scale.high * (1 + 1e-9)
        assert 2 <= len(scale.ticks()) <= 12
    assert read_chart({"type": "bar", "x_key": "m", "series": SERIES, "data": [{"m": "x", "a": float("nan")}]}) is None


def test_a_chart_of_enormous_numbers_still_draws():
    data = [{"m": "x", "a": 1.7e308, "b": -1.7e308}, {"m": "y", "a": 5e-324, "b": 10**400}]
    for kind in ("bar", "line", "pie", "composed"):
        chart = event("RENDER_CHART", chart_id="c", type=kind, title="Sales", x_key="m", series=SERIES, data=data, stacked=True)
        assert draw(message("Look.", [chart])).startswith(b"%PDF")


def test_formulas_are_drawn_or_shown_as_written():
    fonts = FontSet.load()
    for source in (r"x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}", r"\sum_{i=1}^{n} i^2", r"\begin{cases} 1 & x \ge 0 \\ 0 & \text{else} \end{cases}",
                   r"\left( \alpha + \hat{\beta}' \right)", r"\int_0^\infty e^{-x}\,dx", r"a \\ b"):
        box = read_formula(source, 15, (0, 0, 0), fonts)
        assert box is not None and box.width > 0
    for source in (r"\input{/etc/passwd}", r"\frac{a}", "{", "a^b^c", r"\begin{tikzpicture}\end{tikzpicture}", "{" * 200 + "}" * 200):
        assert read_formula(source, 15, (0, 0, 0), fonts) is None
    page = text_of(draw(message("$$\\mystery{x}$$")))
    assert "\\mystery{x}" in page and "LaTeX" in page


# ---------------------------------------------------------------- the cards of the work
def test_the_cards_say_what_was_made_and_no_tool_id_or_path():
    graph = {"nodes": [{"id": "n1", "kind": "trigger.schedule", "label": "Morning", "uses": {"cron": "0 8 * * 1-5"}},
                       {"id": "n2", "kind": "agent", "label": "Collect news"}, {"id": "n3", "kind": "tool", "label": "Send mail"}]}
    draft = {"buildId": "wf-1", "workflowId": "w-7", "name": "Morning news", "steps": 2, "status": "finished"}
    events = [
        event("HITL_INTERRUPT", interrupt={"id": "ask", "value": {"type": "ask_user", "questions": [
            {"id": "q", "question": "Which days?"}, {"id": "r", "question": "Anything else?"}]}}),
        event("BRIDGE_HITL_RESOLVED", interrupt_id="ask", answers=[{"id": "q", "selected": ["Weekdays"], "text": "early"}]),
        event("TASK_LAUNCHED", task_id="t-9", name="web-researcher", description="Find the papers"),
        event("USER_INTERJECTION", text="Add sports"),
        event("WORKFLOW_BUILD", buildId="wf-1", stage="building", graph=graph),
        event("WORKFLOW_DRAFT", **draft, approval="waiting"),
        event("WORKFLOW_DRAFT", **draft, approval="approved", live=True),
        *call(1, "create_schedule", {"title": "Weekly note", "when": {"cron": "30 17 * * 5"}},
              {"status": "created", "id": "sch-3", "title": "Weekly note", "state": "paused"}),
        *call(2, "create_schedule", {"title": "Failed one", "when": {"cron": "* * * * *"}}, {"status": "error"}),
        event("RESEARCH_PROGRESS", documentPath="/conversation/output/r.md", mode="deep", stage="reading"),
        event("RESEARCH_REPORT", documentPath="/conversation/output/r.md", title="The press today", sourceCount=18, citedCount=17, status="done"),
        event("PAGE_STARTED", folder="/conversation/output/p", title="Board"),
        event("PAGE_READY", folder="/conversation/output/p", title="Board", version=2, versionId="v-4"),
        event("CONTEXT_COMPACTION", phase="done"),
        *call(3, "start_conversation", {"title": "Chania news"}, {"status": "started", "conversation_id": "c-5", "title": "Chania news"}),
    ]
    page = text_of(draw(message("Done.", events)))
    for words in ("Which days? Weekdays, early", "Anything else? no answer", "Web researcher Find the papers", "Add sports",
                  "Morning news", "Every weekday at 08:00", "2 steps", "Collect news", "Send mail", "Weekly note",
                  "Every Friday at 17:30", "The press today", "18 sources", "Board", "Version 2", "Chania news"):
        assert words.lower() in page.lower(), words
    assert page.count("Morning news") == 1 and "Failed one" not in page
    # How they stood then may not be so now, and nothing here says how they stand.
    assert not re.search(r"\bOn\b|Paused|Active|Next run", page)
    for hidden in ("create_schedule", "wf-1", "sch-3", "/conversation", "0 8 * *", "trigger.", "t-9", "v-4"):
        assert hidden not in page


def test_an_older_workflow_card_says_when_it_runs_in_its_first_steps_words():
    graph = {"nodes": [{"id": "s", "kind": "trigger.schedule", "label": "Every Friday at 17:00"}]}
    page = text_of(draw(message("", [event("WORKFLOW_BUILD", buildId="b", graph=graph),
                                     event("WORKFLOW_DRAFT", buildId="b", workflowId="w", name="Summary", steps=5, live=True)])))
    assert "Every Friday at 17:00" in page and "5 steps" in page


def test_the_cards_stand_between_the_words_only_when_the_events_are_the_same_answer():
    events = [{"type": "TEXT_MESSAGE_START"}, {"type": "TEXT_MESSAGE_CONTENT", "delta": "Before."},
              event("PAGE_READY", folder="/p", title="Board", version=1),
              {"type": "TEXT_MESSAGE_START"}, {"type": "TEXT_MESSAGE_CONTENT", "delta": "After."}]
    page = text_of(draw(message("Before.\n\nAfter.", events)))
    assert page.index("Before.") < page.index("Board") < page.index("After.")
    page = text_of(draw(message("Edited.", events)))
    assert "Before." not in page and page.index("Edited.") < page.index("Board")


def test_stopped_and_failed_answers_say_so():
    assert "Stopped" in text_of(draw(message("Half", streaming_status="cancelled")))
    assert "Failed" in text_of(draw(message("", is_error=True, streaming_status="failed")))


def test_a_malformed_event_never_costs_the_document():
    strange = [None, 5, {}, {"type": "CUSTOM"}, {"type": "CUSTOM", "name": "RENDER_CHART", "value": [1]},
               *(event(kind, **value) for kind in ("RENDER_CHART", "PRESENT_ARTIFACT", "WORKFLOW_BUILD", "WORKFLOW_DRAFT", "RESEARCH_REPORT",
                 "PAGE_READY", "TASK_LAUNCHED", "TASK_SETTLED_INLINE", "HITL_INTERRUPT", "BRIDGE_HITL_RESOLVED", "USER_INTERJECTION")
                 for value in ({}, {"title": 5, "name": [], "path": 3, "interrupt": "x", "graph": {"nodes": ["x", {}]}, "text": None})),
               *call(1, "create_schedule", {"when": {"cron": 5, "once": "soon", "every_minutes": "x"}}, {"status": "created", "next_runs": [3]})]
    assert "Fine." in text_of(draw(message("Fine.", strange)))


# ---------------------------------------------------------------- languages
@pytest.mark.parametrize("language", UI_LANGUAGES)
def test_every_language_has_every_word(language):
    words, english = Words(language, ZoneInfo("Europe/Athens")), Words("en")
    assert words._words.keys() == english._words.keys()
    assert len(words._words["months"]) == 12 and len(words._words["weekdays"]) == 7
    holders = re.compile(r"\{(\w+)\}")
    for key, value in english._words.items():
        if isinstance(value, str):
            assert sorted(holders.findall(words._words[key])) == sorted(holders.findall(value)), key
    assert words.cron("0 9 1,15 * *") and "2026" in words.date(AT)


def test_a_schedule_is_told_in_words():
    words = Words("en")
    assert words.cron("*/15 * * * *") == "Every 15 minutes"
    assert words.cron("0 */2 * * *") == "Every 2 hours"
    assert words.cron("0 9 * * *") == "Every day at 09:00"
    assert words.cron("0 9,18 * * 6,0") == "Every weekend at 09:00 and 18:00"
    assert words.cron("0 9 1,22 * *") == "Monthly on the 1st and 22nd at 09:00"
    assert words.cron("0 9 1 * 1") == words.cron("nonsense") == "At set times"


def test_the_file_opens_with_its_title():
    opened = pdfium.PdfDocument(draw(message("Γεια"), words=Words("el")))
    assert opened.get_metadata_dict()["Title"] == "A title"
