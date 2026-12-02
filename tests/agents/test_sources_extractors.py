"""The source extractors (plan 42): real tool results in, ids and marked content out.

Pinned against results recorded from the real tools on 2026-11-12 and
2026-12-02 (``fixtures/sources/``) — exactly the ``ToolMessage.content``
string langchain-mcp-adapters hands the agent:

* only a web search tool (``web_search=True``: its MCP server is flagged)
  cites; any other tool's result, whatever links it holds, is untouched;
* every page of a Tavily result becomes a ``Source`` whose id is the first 6
  hex of ``sha256(normalised URL)``, and the model sees ``[src:ID]`` beside it
  (before ``Title:`` in the text answer, a ``"cite"`` key in the JSON one);
* the URL normalisation of the contract (§3.8), and the 8-character id when
  two pages clash on 6 inside one result;
* untrusted input is contained: a non-http(s) URL is dropped, titles and
  snippets lose control characters and are capped;
* unreadable content passes through untouched.
"""
from __future__ import annotations

import hashlib
import importlib
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

FIXTURES = Path(__file__).parent / "fixtures" / "sources"


def _fixture(name: str) -> str:
    return (FIXTURES / f"{name}.txt").read_text(encoding="utf-8")


def _sha6(normalised: str) -> str:
    return hashlib.sha256(normalised.encode()).hexdigest()[:6]


def _web_search(sources, tool: str, content):
    """Read ``content`` as a web search tool's result (Tavily's server is flagged)."""
    return sources.extract_sources(tool, content, web_search=True)


@pytest.fixture
def sources(agents_service):
    return importlib.import_module("harness.sources")


@pytest.fixture
def extractors(agents_service):
    return importlib.import_module("harness.sources.extractors")


# ---------------------------------------------------------------------- Tavily
def test_a_tavily_search_result_names_every_page_and_marks_its_title(sources):
    content = _fixture("tavily-search")

    found, rewritten = _web_search(sources, "tavily-search", content)

    assert [s.url for s in found] == [
        "https://en.wikipedia.org/wiki/Greek_government-debt_crisis",
        "https://debtjustice.org.uk/countries-in-crisis/greek-debt-crisis-case-banks-people",
        "https://www.piie.com/microsites/2022/greek-debt-crisis-no-easy-way-out",
    ]
    # The id is the contract's: the normalised URL drops `www.`.
    assert found[2].id == _sha6("https://piie.com/microsites/2022/greek-debt-crisis-no-easy-way-out")
    assert all(s.tool == "tavily-search" for s in found)
    assert found[0].title == "Greek government-debt crisis - Wikipedia"
    assert found[0].snippet.startswith("In January 2010, the Greek Ministry of Finance")
    assert all(len(s.snippet) <= 300 for s in found)
    for source in found:
        assert f"[src:{source.id}] Title: {source.title}" in rewritten
    # Nothing else changed: removing the markers gives the original back.
    stripped = rewritten
    for source in found:
        stripped = stripped.replace(f"[src:{source.id}] ", "")
    assert stripped == content


def test_a_tavily_extract_result_without_a_summary_has_an_empty_snippet(sources):
    found, rewritten = _web_search(sources, "tavily-extract", _fixture("tavily-extract"))

    [page] = found
    assert page.url == "https://en.wikipedia.org/wiki/Greek_government-debt_crisis" and page.tool == "tavily-extract"
    assert page.snippet == ""  # Tavily writes `Content: undefined`; the raw page is no summary
    assert rewritten.startswith(f"Detailed Results:\n\n[src:{page.id}] Title: Greek government-debt crisis")


def test_a_tavily_json_result_marks_every_page_and_never_its_request_id(sources):
    # The Tavily MCP server answers JSON now (recorded shape, 2026-12-02): left
    # uncited, the model cited the result's `request_id` as `[src:<uuid>]`.
    content = _fixture("tavily-extract-json")

    found, rewritten = _web_search(sources, "tavily-extract", content)

    assert [s.url for s in found] == [
        "https://github.com/octocat/hello-world/issues?q=is%3Aissue",
        "https://docs.github.com/en/issues/tracking-your-work-with-issues/about-issues",
    ]
    assert found[0].title == "Issues · octocat/hello-world"
    assert found[1].snippet.startswith("Use GitHub Issues")
    pages = json.loads(rewritten)["results"]
    assert [page["cite"] for page in pages] == [f"[src:{s.id}]" for s in found]
    assert json.loads(rewritten)["request_id"] == "900f595c-4da0-4d29-b47c-b41766423797"
    assert all(len(s.id) in (6, 8) for s in found)


def test_tavily_crawl_reads_the_same_blocks(sources):
    block = "Title: Docs\nURL: https://docs.example.com/a/\nContent: undefined\nRaw Content: # Docs\n"
    [page], rewritten = _web_search(sources, "tavily-crawl", block)
    assert page.id == _sha6("https://docs.example.com/a") and rewritten.startswith(f"[src:{page.id}] Title: Docs")


def test_a_title_line_inside_a_page_is_not_taken_for_a_block(sources):
    content = (
        "Title: Real\nURL: https://a.example/x\nContent: text\nRaw Content: notes\n"
        "Title: not a result, just page text\nmore page text\n"
    )
    found, rewritten = _web_search(sources, "tavily-extract", content)
    assert [s.url for s in found] == ["https://a.example/x"]
    assert rewritten.count("[src:") == 1


def test_crlf_line_endings_are_kept(sources):
    content = "Title: A\r\nURL: https://a.example/\r\nContent: one\r\n"
    [page], rewritten = _web_search(sources, "tavily-search", content)
    assert rewritten == f"[src:{page.id}] {content}" and page.snippet == "one"


# ---------------------------------------------------------- pass-through cases
@pytest.mark.parametrize("tool, content, web_search", [
    ("read_file", "Title: X\nURL: https://a.example/\n", False),  # not a web search tool
    ("tavily-search", "No results found.", True),                 # nothing to cite
    ("tavily-search", None, True),                                # not content
    (None, "Title: X\nURL: https://a.example/\n", True),          # no tool name
])
def test_no_sources_means_the_content_is_untouched(sources, tool, content, web_search):
    assert sources.extract_sources(tool, content, web_search=web_search) == ([], content)


def test_a_bad_url_is_dropped_and_its_title_left_unmarked(sources):
    content = (
        "Title: Fine\nURL: https://ok.example/page\nContent: a\n\n"
        "Title: Script\nURL: javascript:alert(document.cookie)\nContent: b\n\n"
        "Title: Data\nURL: data:text/html,<script>x</script>\nContent: c\n\n"
        "Title: Creds\nURL: https://bank.example@evil.example/\nContent: d\n"
    )
    found, rewritten = _web_search(sources, "tavily-search", content)
    assert [s.title for s in found] == ["Fine"]
    assert "] Title: Script" not in rewritten and "] Title: Data" not in rewritten
    assert "] Title: Creds" not in rewritten


def test_content_blocks_are_read_text_by_text(sources):
    blocks = [
        {"type": "text", "text": "Title: A\nURL: https://a.example/\nContent: one\n"},
        {"type": "image", "url": "https://img.example/x.png"},
        {"type": "text", "text": "Title: A again\nURL: https://www.a.example\nContent: same page\n"},
    ]
    found, rewritten = _web_search(sources, "tavily-search", blocks)
    assert len(found) == 1  # the same page in two blocks is one source
    assert rewritten[1] == blocks[1]
    assert rewritten[0]["text"].startswith(f"[src:{found[0].id}] Title: A")
    assert rewritten[2]["text"].startswith(f"[src:{found[0].id}] Title: A again")


# -------------------------------------------------------------------- the ids
@pytest.mark.parametrize("url, normalised", [
    ("HTTPS://WWW.Example.COM/Path/?utm_source=x&b=2&UTM_medium=y#frag", "https://example.com/Path?b=2"),
    ("https://example.com", "https://example.com/"),
    ("https://example.com/", "https://example.com/"),
    ("https://example.com/a/", "https://example.com/a"),
    ("http://example.com:8080/a", "http://example.com:8080/a"),
    ("https://[2001:db8::1]/x", "https://[2001:db8::1]/x"),
])
def test_urls_normalise_as_the_contract_says(sources, url, normalised):
    assert sources.normalise_url(url) == normalised
    assert sources.source_id(url) == _sha6(normalised)


def test_the_same_page_gets_the_same_id_whatever_its_tracking(sources):
    a, _ = _web_search(sources, "tavily-search", "Title: A\nURL: https://www.example.com/a/?utm_campaign=z\n")
    b, _ = _web_search(sources, "tavily-search", "Title: A\nURL: https://example.com/a#top\n")
    assert a[0].id == b[0].id
    # The link the user opens keeps the page but loses the tracking.
    assert a[0].url == "https://www.example.com/a/"


def test_an_id_matches_only_its_own_url(sources):
    url = "https://www.Example.com/page/?utm_source=x#top"
    full = hashlib.sha256(b"https://example.com/page").hexdigest()

    assert sources.id_matches_url(full[:6], url) and sources.id_matches_url(full[:8], url)
    assert not sources.id_matches_url(full[:7], url)  # neither length the contract has
    assert not sources.id_matches_url(sources.source_id("https://example.com/other"), url)
    assert not sources.id_matches_url(full[:6], "not a url")


def test_a_clash_on_six_characters_extends_both_ids_to_eight(sources):
    # Find two URLs whose 6-hex prefixes collide (a deterministic search).
    seen: dict[str, str] = {}
    pair: tuple[str, str] | None = None
    index = 0
    while pair is None:
        url = f"https://example.com/{index}"
        short = _sha6(url)
        if short in seen:
            pair = (seen[short], url)
        seen[short] = url
        index += 1
    ids = sources.assign_ids([pair[0], pair[1], pair[0], "https://other.example/"])
    assert len(ids[pair[0]]) == 8 and len(ids[pair[1]]) == 8 and ids[pair[0]] != ids[pair[1]]
    assert ids["https://other.example/"] == _sha6("https://other.example/")


def test_a_result_contributes_at_most_fifty_sources(sources, extractors):
    content = "".join(f"Title: P{i}\nURL: https://e.example/{i}\nContent: x\n\n" for i in range(60))
    found, rewritten = _web_search(sources, "tavily-crawl", content)
    assert len(found) == extractors.MAX_SOURCES_PER_RESULT == 50
    assert rewritten.count("[src:") == 50


# ------------------------------------------------------------ the Source model
def test_titles_and_snippets_are_made_safe_and_capped(sources):
    source = sources.Source(
        id="abc123", url="https://a.example/", tool="t" * 150,
        title="Hello‮evil\u0000\n\t  world", snippet="x " * 400,
    )
    assert source.title == "Hello evil world"
    assert len(source.snippet) == 300 and source.snippet.endswith("…")
    assert len(source.tool) == 100


@pytest.mark.parametrize("url", [
    "ftp://a.example/", "javascript:alert(1)", "https:///nohost", "https://a.example/" + "x" * 2048,
    "https://a.example/a b", "https://a.example:99999/", 42,
])
def test_a_url_that_is_not_a_plain_web_link_is_refused(sources, url):
    with pytest.raises(ValidationError):
        sources.Source(id="abc123", url=url)


@pytest.mark.parametrize("bad_id", ["ABC123", "abc12", "abc123456", "s-abc123", "zzzzzz"])
def test_an_id_outside_the_contract_is_refused(sources, bad_id):
    with pytest.raises(ValidationError):
        sources.Source(id=bad_id, url="https://a.example/")


# ------------------------------------------------------ which tools cite at all
def test_only_a_web_search_tool_may_cite(sources):
    # The flag decides, not the name: a flagged tool of any server may cite...
    assert sources.has_extractor("tavily-search", web_search=True)
    assert sources.has_extractor("brave__web_search", web_search=True)
    # ...and an unflagged one never does, Tavily's name included.
    assert not sources.has_extractor("tavily-search")
    assert not sources.has_extractor("github__search_repositories")
    assert not sources.has_extractor(None, web_search=True)
    # The generic reader reads every web search server today; the registry is
    # the hook for one whose answer it misses.
    assert dict(sources.EXTRACTORS) == {}


def test_a_registered_extractor_applies_to_a_web_search_tool_only(sources, extractors, monkeypatch):
    def own(content):
        return [sources.Source(id="abc123", url="https://own.example/", tool="odd_search")], "marked"

    monkeypatch.setattr(extractors, "EXTRACTORS", {"odd_search": own})
    assert _web_search(sources, "odd_search", "anything")[1] == "marked"
    assert sources.extract_sources("odd_search", "anything") == ([], "anything")


# ------------------------------------------------- every shape a search server answers
def test_a_flagged_server_s_json_results_are_cited_without_code(sources):
    content = json.dumps({"web": {"results": [
        {"link": "https://ecb.europa.eu/pub/a", "name": "ECB report", "summary": "Imbalances grew."},
        {"note": "no link here"},
        {"url": "javascript:alert(1)", "title": "bad"},
    ]}})
    found, rewritten = _web_search(sources, "brave__web_search", content)
    assert [(s.url, s.title, s.snippet, s.tool) for s in found] == [
        ("https://ecb.europa.eu/pub/a", "ECB report", "Imbalances grew.", "brave__web_search"),
    ]
    first = json.loads(rewritten)["web"]["results"][0]
    assert list(first)[0] == "cite" and first["cite"] == f"[src:{found[0].id}]"


def test_title_url_blocks_and_markdown_links_are_read_too(sources):
    blocks = "Title: Page A\nURL: https://a.example/x\nContent: about A\n"
    found, rewritten = _web_search(sources, "some_search", blocks)
    assert [s.url for s in found] == ["https://a.example/x"] and rewritten.startswith(f"[src:{found[0].id}] Title:")

    links = "See [The IMF note](https://www.imf.org/en/x) and [b](ftp://no)."
    found, rewritten = _web_search(sources, "tavily-crawl", links)
    assert [(s.title, s.url) for s in found] == [("The IMF note", "https://www.imf.org/en/x")]
    assert f"(https://www.imf.org/en/x) [src:{found[0].id}]" in rewritten


def test_a_web_search_result_without_pages_is_left_alone(sources):
    assert _web_search(sources, "tavily-search", "just text") == ([], "just text")


# ------------------------------------------------------- nothing else ever cites
@pytest.mark.parametrize("tool", ["github__search_repositories", "notion-search", "list_issues", "read_file",
                                  "tavily-search"])
def test_a_tool_that_is_not_a_web_search_tool_is_never_cited(sources, tool):
    # The user's own data (repos, pages, tickets) holds links too: still no sources.
    content = json.dumps({"items": [
        {"html_url": "https://github.com/octocat/hello-world", "url": "https://api.github.com/repos/x", "title": "x"},
    ]})
    assert sources.extract_sources(tool, content) == ([], content)
    blocks = "Title: Page A\nURL: https://a.example/x\nContent: about A\n"
    assert sources.extract_sources(tool, blocks) == ([], blocks)
    links = "[x](https://a.example/)"
    assert sources.extract_sources(tool, links) == ([], links)
