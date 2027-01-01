"""Live pages, the agents service's half: ``start_page``, ``present_page``, the versions and their routes.

* what a page's own text points to is read as a browser would read it, and
  text that only mentions an address is left alone;
* a page that would not work is refused with each thing to fix, never raised;
* a version names what the page was made of when it was checked; its number is
  its own on its branch; a fork keeps it, with its id, and a reap drops it;
* no file a version names can be garbage collected, not even in a fork whose
  source is gone;
* a changed page shows its card and its next version without either tool, and
  once: across an approval, beside the tools, with several pages.

The versions are SQL (the advisory lock, the foreign keys, the GC probe), so
those tests need Postgres: ``CONVERSATION_FILES_TEST_DSN``, as in
``test_conversation_documents.py``.
"""
from __future__ import annotations

import asyncio
import hashlib
import importlib
import json
import os
import sys
import uuid
from datetime import UTC, datetime
from types import SimpleNamespace

import psycopg
import pytest
import pytest_asyncio
from langchain.agents import create_agent
from langchain.agents.middleware import HumanInTheLoopMiddleware
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from langchain_core.tools import ToolException, tool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode
from langgraph.types import Command, interrupt
from psycopg import conninfo, sql
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

DSN = os.environ.get("CONVERSATION_FILES_TEST_DSN")
ROOT = "/conversation/output/naxos/"
INDEX = "output/naxos/index.html"


@pytest.fixture(scope="module")
def event_loop_policy():
    """psycopg's async mode cannot run on Windows' default Proactor loop."""
    if sys.platform == "win32":
        return asyncio.WindowsSelectorEventLoopPolicy()
    return asyncio.DefaultEventLoopPolicy()


@pytest.fixture
def refs(agents_service):
    return importlib.import_module("harness.tools.live_pages.references")


@pytest.fixture
def check(agents_service):
    """``check_page`` over ``{path in the folder: text}`` and upload names."""
    module = importlib.import_module("harness.tools.live_pages.check")
    pages = importlib.import_module("harness.conversation_files.pages")
    inputs = importlib.import_module("harness.conversation_files.inputs")

    def run(texts, uploads=(), named=(), sizes=None):
        files = [pages.PageFile(f"output/naxos/{path}", "0" * 64, (sizes or {}).get(path, len(text)))
                 for path, text in texts.items()]
        found = {name: inputs.InputFile(name, f"att-{name}", 10, "1" * 64, "") for name in uploads}
        result = module.check_page("naxos", files, {f"output/naxos/{p}": t for p, t in texts.items()}, found, named)
        return [entry.name for entry in result.inputs], result.problems

    return run


# ---------------------------------------------------------------------------
# Reading what a page points to
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(("markup", "addresses"), [
    ('<img src="a.jpg" alt="see https://example.com">', ["a.jpg"]),
    ("<IMG SRC=a.jpg>", ["a.jpg"]),
    ('<img srcset="a.jpg 480w, b,c.jpg 2x , data:image/png;base64,AA== 3x">',
     ["a.jpg", "b,c.jpg", "data:image/png;base64,AA=="]),
    ('<video poster="p.jpg"><source src="v.mp4"></video>', ["p.jpg", "v.mp4"]),
    ('<svg><image href="i.png"/><use xlink:href="#dot"/></svg>', ["i.png", "#dot"]),
    ('<link rel="stylesheet" href="css/site.css"><a href="more.html">x</a>', ["css/site.css", "more.html"]),
    ('<p style="background:url(&quot;bg 1.png&quot;)">', ["bg 1.png"]),
    ("<style>/* url(no.png) */ body{background:URL( 'x.png' )} @import \"y.css\";</style>", ["x.png", "y.css"]),
    ('<!-- <img src="no.png"> --><script>const u = "<img src=no.png>"</script>', []),
    ("<p>Read https://example.com or url(x.png)</p>", []),
    ('<meta http-equiv="refresh" content="0; url=next.html">', ["next.html"]),
    ('<img src="a.jpg', []),  # never closed: a browser drops it too
])
def test_markup_gives_what_a_browser_would_load_or_open(refs, markup, addresses):
    assert refs.references(markup, "markup") == (addresses, [])


def test_css_escapes_are_undone_and_a_namespace_loads_nothing(refs):
    css = '@namespace url(http://www.w3.org/1999/xhtml); a{b:url(my\\ photo.jpg)} c{d:url("\\3b1.png")} /* open'
    assert refs.references(css, "css") == (["my photo.jpg", "α.png"], [])


def test_hostile_text_is_read_in_a_moment(refs):
    for text in ("/*" * 200_000, "url(" + " " * 400_000, "url(" * 200_000, '@import "' * 100_000):
        refs.references(text, "css")
    refs.references("<" * 400_000, "markup")
    assert "line 2 is never closed" in refs.references("<p>\n" + "<!--" * 400_000, "markup")[1][0]


@pytest.mark.parametrize(("address", "state", "path"), [
    ("../../input/Photo%201.jpg", "inside", "input/Photo 1.jpg"),
    ("../../input/%CE%A0%CE%B1%CF%81.jpg?v=1#top", "inside", "input/Παρ.jpg"),
    ("../../input/Παρ.jpg", "inside", "input/Παρ.jpg"),
    ("css/../a.css", "inside", "output/naxos/a.css"),
    ("..\\..\\input\\a.jpg", "inside", "input/a.jpg"),
    ("../../../../etc/passwd", "outside", ""),
    ("/a.css", "outside", ""),
    ("//cdn.example.com/x.js", "external", ""),
    ("HTTPS://example.com", "external", ""),
    ("mailto:a@example.com", "external", ""),
    ("ht\ntps://example.com", "external", ""),  # a browser drops the line break
    ("data:image/png;base64,AA==", "nothing", ""),
    ("#top", "nothing", ""),
    ("", "nothing", ""),
])
def test_an_address_leads_where_a_browser_would_take_it(refs, address, state, path):
    resolved = refs.resolve(INDEX, address)
    assert (resolved.state, resolved.path) == (state, path)


@pytest.mark.parametrize(("text", "used"), [
    ('const P = ["Photo 1.jpg"]', True),
    ("const P = ['Photo%201.jpg']", True),
    ('{"file": "My Photo 1.jpg"}', True),       # a space cannot tell where a name begins
    ('{"file": "MyPhoto 1.jpg"}', False),
    ('const P = "photo 1.jpg"', False),         # capital and small letters count
])
def test_an_upload_counts_as_used_when_a_script_names_it(refs, text, used):
    assert refs.mentions("Photo 1.jpg", refs.readings(text)) is used


def test_a_name_is_found_as_scripts_and_html_escape_it(refs):
    assert refs.mentions("Παραλία.jpg", refs.readings('"\\u03a0\\u03b1\\u03c1\\u03b1\\u03bb\\u03af\\u03b1.jpg"'))
    assert refs.mentions("a&b.jpg", refs.readings('<b data-f="a&amp;b.jpg">'))


# ---------------------------------------------------------------------------
# Checking a page
# ---------------------------------------------------------------------------
def test_a_working_page_says_which_uploads_it_uses(check):
    used, problems = check({
        "index.html": '<link rel=stylesheet href="css/site.css"><img src="../../input/Photo%201.jpg">'
                      '<script src="data.js"></script><p>From https://example.com</p>',
        "css/site.css": "body{background:url(../../../input/bg.png)}",
        "data.js": 'const PHOTOS = ["Λιμάνι.jpg"]; // https://example.com',
    }, uploads=["Photo 1.jpg", "bg.png", "Λιμάνι.jpg", "unused.jpg", "sales.xlsx"], named=["input/sales.xlsx"])
    assert problems == []
    assert used == ["Photo 1.jpg", "bg.png", "sales.xlsx", "Λιμάνι.jpg"]


@pytest.mark.parametrize(("markup", "said"), [
    ('<img src="gone.jpg">', "'gone.jpg': that file is not in the page's folder"),
    ('<img src="../../input/IMG_1.jpg">', "the upload is called 'IMG_1.JPG'"),
    ('<img src="../../input/other.jpg">', "the user uploaded no file with that name"),
    ('<a href="../other/index.html">x</a>', "is outside the page"),
    ('<script src="https://cdn.example.com/x.js"></script>', "'https://cdn.example.com/x.js' is on another site"),
    ('<a href="https://example.com">x</a>', "show the address as plain text"),
    ('<script type="module" src="app.js"></script>', "module script"),
    ('<iframe src="x.html"></iframe>', "<iframe>"),
    ('<form action="https://example.com"></form>', "a form cannot send"),
])
def test_what_would_not_work_is_named_with_its_file(check, markup, said):
    _, problems = check({"index.html": markup, "app.js": ""}, uploads=["IMG_1.JPG"])
    assert len(problems) == 1 and problems[0].startswith("index.html: ") and said in problems[0]


def test_a_page_needs_its_index_and_keeps_to_the_limits(check):
    _, problems = check({"page.html": ""}, named=["nope.jpg"])
    assert "index.html is missing" in problems[0] and "no file called 'nope.jpg'" in problems[1]
    _, problems = check({"index.html": "", **{f"{n}.svg": "" for n in range(200)}})
    assert problems == ["The page has 201 files with the uploads it uses; the most is 200."]
    _, problems = check({"index.html": "", "film.mp4": ""}, sizes={"film.mp4": 60 * 1024 * 1024})
    assert problems == ["The page is 60 MB with the uploads it uses; the most is 50 MB."]


# ---------------------------------------------------------------------------
# The tools
# ---------------------------------------------------------------------------
class FakePages:
    """``PageVersionStore`` in memory; ``busy`` first calls of ``record`` find the folder changed.

    ``written`` is for a test to fill: the folders each run wrote to. ``files``
    is the file store behind the pages, needed only to read a version's text."""

    def __init__(self, busy=0, files=None):
        self.module = importlib.import_module("harness.conversation_files.pages")
        self.busy, self.saved, self.written, self.files, self.blobs = busy, [], {}, files, {}

    async def record(self, user_id, conversation_id, folder, *, title, files, inputs, run_id):
        if self.busy:
            self.busy -= 1
            raise self.module.PageChanged(folder)
        latest = await self.latest(user_id, conversation_id, folder)
        if latest and (latest.title, latest.files, latest.inputs) == (title, tuple(files), tuple(inputs)):
            return latest
        if self.files is not None:
            self.blobs |= {entry.sha256: self.files.blobs[(user_id, entry.sha256)] for entry in files}
        self.saved.append(self.module.PageVersion(
            id=str(uuid.UUID(int=len(self.saved) + 1)), conversation_id=conversation_id, folder=folder,
            version=latest.version + 1 if latest else 1, title=title, files=tuple(files), inputs=tuple(inputs),
            created_at=datetime.now(UTC)))
        return self.saved[-1]

    async def latest(self, user_id, conversation_id, folder):
        return next((page for page in reversed(self.saved) if page.folder == folder), None)

    async def latest_titles(self, user_id, conversation_id):
        return {page.folder: page.title for page in self.saved}

    async def folders_written_by(self, user_id, conversation_id, run_id):
        return self.written.get(run_id, set())

    async def read_file(self, user_id, conversation_id, version_id, sha256):
        return self.blobs.get(sha256)

    async def latest_number(self, user_id, conversation_id, folder):
        return max((page.version for page in self.saved if page.folder == folder), default=None)


class FakeInputs:
    def __init__(self, *names, down=False):
        self.names, self.down = names, down

    async def files(self):
        module = importlib.import_module("harness.conversation_files.inputs")
        if self.down:
            raise module.InputsUnavailable
        return {name: module.InputFile(name, f"att-{name}", 100, "1" * 64, "") for name in self.names}


@pytest.fixture
def tools(conversation_files):
    """The two tools called as the graph calls them, and the events they wrote."""
    module = importlib.import_module("harness.tools.live_pages.tool")
    cards = importlib.import_module("harness.agui.cards")
    conversation_files.inputs = FakeInputs("Photo 1.jpg")
    pages, events = FakePages(), []

    def writer(payload):
        events.append(cards.read_card_event(payload))

    runtime = SimpleNamespace(stream_writer=writer)
    start = module.build_start_page_tool(files=conversation_files, pages=pages).coroutine
    present = module.build_present_page_tool(files=conversation_files, pages=pages).coroutine

    async def write(path, text):
        assert await conversation_files.create(f"{ROOT}{path}", text.encode()) == "ok"

    return SimpleNamespace(
        start=lambda folder, title="Naxos": start(folder, title, runtime),
        present=lambda folder="naxos", title="Naxos", files=(): present(folder, title, runtime, files),
        write=write, events=events, pages=pages, files=conversation_files)


@pytest.mark.asyncio
async def test_starting_a_page_opens_its_card_and_returns_the_rules(tools):
    rules = await tools.start(" /conversation/output/Naxos Trip/ ")
    assert tools.events == [("PAGE_STARTED", {"folder": "naxos-trip", "title": "Naxos"})]
    assert "/conversation/output/naxos-trip/index.html" in rules and "magenticx:send-to-chat" in rules
    assert "{{" not in rules and "already has" not in rules


@pytest.mark.asyncio
async def test_starting_an_existing_page_says_so(tools):
    await tools.write("index.html", "x")
    rules = await tools.start("naxos")
    assert "already has 1 files" in rules and "edit_file" in rules and "replaces" not in rules
    await tools.present()
    rules = await tools.start("naxos")
    assert "has version 1" in rules and "write_file for a whole new file" in rules
    assert "Never make a second folder" in rules


@pytest.mark.asyncio
async def test_a_page_without_a_usable_name_is_not_started(tools):
    assert "Latin letters" in await tools.start("Νάξος")
    assert "'title' is required" in await tools.start("naxos", "  ")
    assert tools.events == []


@pytest.mark.asyncio
async def test_presenting_a_page_completes_its_card(tools):
    await tools.write("style.css", "")
    await tools.write("index.html", '<link rel="stylesheet" href="style.css"><img src="../../input/Photo%201.jpg">')

    said = await tools.present()

    [(name, value)] = tools.events
    assert name == "PAGE_READY" and "version 1" in said
    assert (value["folder"], value["title"], value["version"]) == ("naxos", "Naxos", 1)
    assert value["versionId"] == str(uuid.UUID(int=1))
    assert [(entry["path"], entry["kind"]) for entry in value["files"]] == [
        (INDEX, "page"), ("output/naxos/style.css", "style")]
    assert value["inputs"] == [{"path": "input/Photo 1.jpg", "size": 100, "kind": "image"}]
    assert value["totalBytes"] == 100 + sum(entry["size"] for entry in value["files"])


@pytest.mark.asyncio
async def test_a_refused_page_lists_what_to_fix_and_has_no_card(tools):
    await tools.write("index.html", '<img src="a.jpg"><img src="https://example.com/b.jpg">')
    said = await tools.present()
    assert "'a.jpg'" in said and "'https://example.com/b.jpg'" in said and "present_page again" in said
    assert tools.events == [] and tools.pages.saved == []


@pytest.mark.asyncio
async def test_what_goes_wrong_is_said_never_raised(tools):
    assert "index.html is missing" in await tools.present()
    await tools.write("index.html", "x")
    tools.pages.busy = 2
    assert "version 1" in await tools.present()          # read again until it holds still
    tools.pages.busy = 9
    assert "still being changed" in await tools.present()
    tools.files.inputs = FakeInputs(down=True)
    assert "uploads cannot be reached" in await tools.present()


@pytest.mark.asyncio
async def test_a_text_file_too_large_to_read_is_refused(tools, monkeypatch):
    module = importlib.import_module("harness.tools.live_pages.storing")
    monkeypatch.setattr(module, "MAX_TEXT_BYTES", 10)
    await tools.write("index.html", "x")
    await tools.write("data.js", "const DATA = []")
    assert "data.js: over" in await tools.present()


@pytest.mark.asyncio
async def test_a_graph_gives_the_tool_its_writer_and_the_event_reaches_the_stream(conversation_files):
    module = importlib.import_module("harness.tools.live_pages.tool")
    cards = importlib.import_module("harness.agui.cards")
    conversation_files.inputs = FakeInputs()
    await conversation_files.create(f"{ROOT}index.html", b"<p>hello</p>")
    graph = StateGraph(MessagesState)
    graph.add_node("tools", ToolNode([
        module.build_start_page_tool(files=conversation_files, pages=FakePages()),
        module.build_present_page_tool(files=conversation_files, pages=FakePages()),
    ]))
    graph.add_edge(START, "tools")
    page = {"folder": "naxos", "title": "Naxos"}

    async def run(name):
        call = AIMessage("", tool_calls=[{"name": name, "args": page, "id": "c1", "type": "tool_call"}])
        return [cards.read_card_event(event) async for event in
                graph.compile().astream({"messages": [call]}, stream_mode="custom")]

    assert await run("start_page") == [("PAGE_STARTED", page)]
    assert [name for name, _ in await run("present_page")] == ["PAGE_READY"]


@pytest.fixture
def backend(conversation_files, monkeypatch):
    """The /conversation/ mount as ``write_file`` uses it, and the versions it reads."""
    module = importlib.import_module("harness.conversation_files.backend")
    pages = FakePages()
    monkeypatch.setattr(conversation_files.store, "sibling", lambda store_class: pages, raising=False)
    conversation_files.inputs = FakeInputs()

    async def show(folder="naxos"):
        await pages.record("u1", "c1", folder, title="T", files=[], inputs=[], run_id=None)

    return SimpleNamespace(
        write=module.ConversationFilesBackend(conversation_files, "/conversation").awrite, show=show, pages=pages,
        read=conversation_files.read_bytes)


@pytest.mark.asyncio
async def test_a_shown_pages_files_can_be_written_anew(backend):
    for path in ("/output/naxos/index.html", "/output/naxos/js/app.js", "/output/naxos/notes.md",
                 "/output/other/index.html", "/output/other/a.css", "/output/plain/data.csv", "/output/a.txt"):
        assert (await backend.write(path, "old")).error is None

    refused = (await backend.write("/output/naxos/index.html", "new")).error
    assert "Change it with edit_file" in refused and "new path" not in refused

    await backend.show()
    for path in ("/output/naxos/index.html", "/output/naxos/js/app.js"):
        assert (await backend.write(path, "new")).path == path
        assert await backend.read(f"/conversation{path}") == b"new"

    # Anything else is refused as ever: a canvas document, a page not shown, other folders and files.
    for path, said in (("/output/naxos/notes.md", "write to a new path"), ("/output/a.txt", "write to a new path"),
                       ("/output/plain/data.csv", "write to a new path"), ("/output/other/a.css", "edit_file")):
        assert said in (await backend.write(path, "new")).error
        assert await backend.read(f"/conversation{path}") == b"old"
    assert "read-only" in (await backend.write("/input/naxos/x.html", "new")).error


@pytest.mark.asyncio
async def test_a_write_is_refused_when_the_versions_cannot_be_read(backend, monkeypatch):
    await backend.write("/output/naxos/index.html", "old")
    await backend.show()

    async def down(*args):
        raise psycopg.OperationalError("down")

    monkeypatch.setattr(backend.pages, "latest_number", down)
    assert "already exists" in (await backend.write("/output/naxos/index.html", "new")).error
    assert await backend.read(f"{ROOT}index.html") == b"old"


def test_the_tools_come_with_present_artifact_and_have_no_tool_card(agents_service, conversation_files):
    registry = importlib.import_module("harness.tools.registry")
    cards = importlib.import_module("harness.agui.cards")

    def names(files):
        context = registry.NativeToolContext(user_id="u1", agent_slug="omni", conversation_id="c1", files=files,
                                             async_task_id="t1")
        return {tool.name for tool in registry.build_auto_attach_tools(context)}

    with_files = names(conversation_files)
    assert {"present_artifact", "start_page", "present_page"} <= with_files
    assert not {"start_page", "present_page"} & names(None)
    assert cards.is_card_tool("start_page") and cards.is_card_tool("present_page")
    schema = registry.build_present_page_tool(files=conversation_files).tool_call_schema.model_json_schema()
    assert set(schema["properties"]) == {"folder", "title", "files"}  # the runtime is never the model's to give


# ---------------------------------------------------------------------------
# A changed page shows itself
# ---------------------------------------------------------------------------
class Scripted(BaseChatModel):
    """Answers with ``replies`` in turn, a call's arguments streamed in small pieces as a provider sends them."""

    replies: list

    @property
    def _llm_type(self):
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        return ChatResult(generations=[ChatGeneration(message=self.replies.pop(0))])

    async def _astream(self, messages, stop=None, run_manager=None, **kwargs):
        reply = self.replies.pop(0)
        pieces = [{"content": reply.content}] if reply.content else []
        for index, call in enumerate(reply.tool_calls):
            text = json.dumps(call["args"])
            pieces.append({"content": "", "tool_call_chunks": [
                {"index": index, "id": call["id"], "name": call["name"], "args": ""}]})
            pieces += [{"content": "", "tool_call_chunks": [
                {"index": index, "id": None, "name": None, "args": text[at:at + 9]}]} for at in range(0, len(text), 9)]
        for piece in pieces:
            yield ChatGenerationChunk(message=AIMessageChunk(**piece))


class Chat:
    """One conversation whose runs are real agent graphs: only the model and the database are not.

    Every leg of a run (its start, each resume) gets new objects, as in the
    service. What it sent is told as ``start naxos``, ``ready naxos 2`` and
    the names of the tool cards, in order.
    """

    def __init__(self, store):
        self.store, self.pages, self.saver, self.calls = store, FakePages(files=store), InMemorySaver(), 0
        self.run_id, self.events, self.replies = "r0", [], []
        store.sibling = lambda store_class: self.pages

    def files(self, run_id=None):
        package = importlib.import_module("harness.conversation_files")
        found = package.ConversationFiles("u1", "c1", "omni", store=self.store, run_id=run_id or self.run_id)
        found.inputs = FakeInputs("a.jpg", "sales.xlsx")
        return found

    async def write(self, path, text, run_id):
        await self.files().replace(f"/conversation/output/{path}", text.encode())
        self.pages.written.setdefault(run_id, set()).add(path.split("/")[0])

    async def has(self, folder, text="one", files=()):
        """The user was shown this page in an earlier answer."""
        await self.write(f"{folder}/index.html", text, "r0")
        present = importlib.import_module("harness.tools.live_pages.tool").build_present_page_tool(
            files=self.files("r0")).coroutine
        await present(folder, folder.title(), SimpleNamespace(stream_writer=None), files)

    def calling(self, *calls):
        """A model reply that calls tools: ``("edit_file", "naxos/index.html", "two")``."""
        made = []
        for name, *args in calls:
            self.calls += 1
            values = ({"file_path": f"/conversation/output/{args[0]}", "content": args[1]} if name == "edit_file"
                      else {"folder": args[0], "title": args[1]} if args else {})
            made.append({"name": name, "args": values, "id": f"call-{self.calls}", "type": "tool_call"})
        self.replies.append(AIMessage("", tool_calls=made))
        return self

    async def run(self, *, asks=()):
        """A new answer; ends on the model's words."""
        self.run_id, self.events = f"r{int(self.run_id[1:]) + 1}", []
        self.replies.append(AIMessage("Done."))
        return await self._leg({"messages": [HumanMessage("change it")]}, asks)

    async def resume(self, answer, *, asks=()):
        return await self._leg(Command(resume=answer), asks)

    async def _leg(self, given, asks):
        tools = importlib.import_module("harness.tools.live_pages.tool")
        middleware = importlib.import_module("harness.middlewares.live_pages")
        normalizer = importlib.import_module("harness.agui.normalizer").AGUIStreamNormalizer(self.run_id)
        files = self.files()

        @tool
        async def edit_file(file_path: str, content: str) -> str:
            """Change a file."""
            if content == "refuse":
                raise ToolException("String not found in file")
            await self.write(file_path.removeprefix("/conversation/output/"), content, self.run_id)
            return "Successfully replaced 1 instance(s)"

        edit_file.handle_tool_error = True

        @tool
        async def question() -> str:
            """Ask, which pauses inside the tool."""
            return str(interrupt("?"))

        model = Scripted(replies=[])
        model.replies = self.replies  # the list itself: the next leg goes on where this one stopped
        graph = create_agent(
            model, checkpointer=self.saver,
            tools=[edit_file, question, tools.build_start_page_tool(files=files),
                   tools.build_present_page_tool(files=files)],
            middleware=[middleware.LivePagesMiddleware(lambda: files),
                        HumanInTheLoopMiddleware(interrupt_on={name: True for name in asks})])
        await files.load_pages()
        normalizer.page_cards = files.page_cards
        self.graph, self.config = graph, {"configurable": {"thread_id": "c1"}}
        async for chunk in graph.astream(given, self.config, stream_mode=["messages", "updates", "custom"]):
            for frame in normalizer.handle_chunk(chunk):
                event = json.loads(frame.decode().split("data: ", 1)[1])
                if event.get("name") == "PAGE_STARTED":
                    self.events.append(f"start {event['value']['folder']}")
                elif event.get("name") == "PAGE_READY":
                    self.events.append(f"ready {event['value']['folder']} {event['value']['version']}")
                elif event["type"] == "TOOL_CALL_START":
                    self.events.append(event["toolCallName"])
        return self.events

    async def results(self):
        state = await self.graph.aget_state(self.config)
        return [m.content for m in state.values["messages"] if m.type == "tool"]

    async def notes(self):
        state = await self.graph.aget_state(self.config)
        return [m.content for m in state.values["messages"] if m.additional_kwargs.get("lc_source") == "live_page_check"]


APPROVE, REJECT = {"decisions": [{"type": "approve"}]}, {"decisions": [{"type": "reject"}]}


@pytest.fixture
def chat(agents_service, memory_file_store):
    return Chat(memory_file_store)


@pytest.mark.asyncio
async def test_an_edit_alone_opens_the_card_and_shows_the_next_version(chat):
    await chat.has("naxos", '<img src="../../input/a.jpg">', files=["sales.xlsx"])
    sent = await chat.calling(("edit_file", "naxos/index.html", "two")).run()
    # The card is there before the call it tells, and the page follows when the run ends.
    assert sent == ["start naxos", "edit_file", "ready naxos 2"]
    page = chat.pages.saved[-1]
    # The spreadsheet only the agent could name stays; the photo the page dropped does not.
    assert page.title == "Naxos" and [entry.name for entry in page.inputs] == ["sales.xlsx"]
    # The next answer knows nothing of it, and a run that touches no page shows none.
    assert await chat.calling(("edit_file", "notes.txt", "x")).run() == ["edit_file"]
    assert len(chat.pages.saved) == 2 and await chat.notes() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("steps", [
    [("start_page", "naxos", "New"), ("edit_file", "naxos/index.html", "two"), ("present_page", "naxos", "New")],
    [("edit_file", "naxos/index.html", "two"), ("start_page", "naxos", "New"), ("present_page", "naxos", "New")],
    [("edit_file", "naxos/index.html", "two"), ("present_page", "naxos", "New"), ("present_page", "naxos", "New")],
    [("start_page", "naxos", "New"), ("edit_file", "naxos/index.html", "two")],
])
async def test_the_tools_and_the_automatic_way_never_show_a_page_twice(chat, steps):
    await chat.has("naxos")
    for step in steps:
        chat.calling(step)
    sent = await chat.run()
    assert [event for event in sent if event.startswith("ready")] == ["ready naxos 2"]
    # A start only ever comes before the page is ready: the chat folds a repeated one into the open card.
    assert sent[0] == "start naxos" and sent[-1] == "ready naxos 2"
    assert [page.title for page in chat.pages.saved] == ["Naxos", "New"]


@pytest.mark.asyncio
async def test_the_first_change_that_worked_says_the_page_shows_itself(chat):
    await chat.has("naxos")
    for path, text in (("notes.txt", "x"), ("naxos/index.html", "refuse"), ("naxos/index.html", "two"),
                       ("naxos/index.html", "three")):
        chat.calling(("edit_file", path, text))
    await chat.run()
    done, by_itself = "Successfully replaced 1 instance(s)", "shows the new version by itself when you finish"
    plain, refused, told, again = await chat.results()
    assert (plain, refused, again) == (done, "String not found in file", done)
    assert told.startswith(done) and by_itself in told  # the chat knows a success by its first words


@pytest.mark.asyncio
async def test_changing_again_after_presenting_and_two_pages_in_one_run(chat):
    await chat.has("naxos")
    await chat.has("paros")
    chat.calling(("edit_file", "naxos/index.html", "two")).calling(("present_page", "naxos", "Naxos"))
    chat.calling(("edit_file", "paros/index.html", "two"), ("edit_file", "naxos/index.html", "three"))
    assert await chat.run() == [
        "start naxos", "edit_file", "ready naxos 2",
        "start paros", "edit_file", "start naxos", "edit_file", "ready naxos 3", "ready paros 2"]


@pytest.mark.asyncio
async def test_a_run_that_waits_for_approval_goes_on_with_the_same_card(chat):
    await chat.has("naxos")
    chat.calling(("edit_file", "naxos/index.html", "two")).calling(("edit_file", "naxos/app.js", "x"))
    assert await chat.run(asks=["edit_file"]) == ["start naxos", "edit_file"]
    await chat.resume(APPROVE, asks=["edit_file"])
    sent = await chat.resume(APPROVE, asks=["edit_file"])
    assert [event for event in sent if event != "edit_file"] == ["start naxos", "ready naxos 2"]


@pytest.mark.asyncio
async def test_a_change_the_user_turns_down_leaves_the_page_as_it_was(chat):
    await chat.has("naxos")
    await chat.calling(("edit_file", "naxos/index.html", "two")).run(asks=["edit_file"])
    sent = await chat.resume(REJECT, asks=["edit_file"])
    assert [event for event in sent if event != "edit_file"] == ["start naxos", "ready naxos 1"]
    assert len(chat.pages.saved) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(("waits", "answer"), [("edit_file", APPROVE), ("question", "yes")])
async def test_presenting_beside_a_call_that_waits_is_sent_once(chat, waits, answer):
    await chat.has("naxos")
    beside = ("edit_file", "notes.txt", "x") if waits == "edit_file" else ("question",)
    chat.calling(("start_page", "naxos", "Naxos"))
    await chat.write("naxos/index.html", "two", "r1")
    await chat.calling(("present_page", "naxos", "Naxos"), beside).run(asks=["edit_file"])
    sent = await chat.resume(answer, asks=["edit_file"])
    assert [event for event in sent if event.startswith("ready")] == ["ready naxos 2"]
    assert len(chat.pages.saved) == 2


@pytest.mark.asyncio
async def test_a_page_that_would_not_work_is_told_once_and_shown_when_it_is_fixed(chat):
    await chat.has("naxos")
    chat.calling(("edit_file", "naxos/index.html", '<img src="gone.jpg">'))
    chat.replies.append(AIMessage("I changed it."))
    sent = await chat.calling(("edit_file", "naxos/index.html", "two")).run()
    assert sent == ["start naxos", "edit_file", "edit_file", "ready naxos 2"]
    [note] = await chat.notes()
    assert "/conversation/output/naxos/" in note and "'gone.jpg'" in note

    chat.calling(("edit_file", "naxos/index.html", '<img src="gone.jpg">'))
    chat.replies.append(AIMessage("I changed it."))
    assert await chat.run() == ["start naxos", "edit_file"]  # asked once more, then it ends
    assert chat.replies == [] and len(chat.pages.saved) == 2 and len(await chat.notes()) == 2


@pytest.mark.asyncio
async def test_a_new_page_is_shown_when_it_was_started_and_works(chat):
    chat.calling(("edit_file", "plain/index.html", "x"), ("start_page", "naxos", "Naxos"), ("start_page", "empty", "E"))
    sent = await chat.calling(("edit_file", "naxos/index.html", "one")).run()
    # A folder nobody started is no page, and one with nothing in it has nothing to show or to fix.
    assert [event for event in sent if event != "edit_file"] == ["start naxos", "start empty", "ready naxos 1"]
    assert await chat.notes() == []


@pytest.mark.asyncio
async def test_a_page_sub_agents_still_write_is_left_alone(chat):
    ending = importlib.import_module("harness.tools.live_pages.ending")
    await chat.has("naxos")
    await chat.write("naxos/index.html", '<img src="gone.jpg">', "task-1")
    files = chat.files("r1")
    files.page_cards.start("naxos", "Naxos")
    assert await ending.finish_pages(files, None, others_working=True) is None
    assert "gone.jpg" in await ending.finish_pages(files, None, others_working=False)


# ---------------------------------------------------------------------------
# The routes
# ---------------------------------------------------------------------------
PAGE_URL = f"/users/u1/conversations/c1/pages/{uuid.UUID(int=1)}"


@pytest.mark.asyncio
async def test_the_routes_give_a_manifest_and_its_files_only(client, internal_headers, monkeypatch, agents_service):
    pages = importlib.import_module("harness.conversation_files.pages")
    digest = hashlib.sha256(b"hello").hexdigest()

    class Store:
        async def get(self, user_id, conversation_id, version_id):
            if (user_id, conversation_id, version_id) != ("u1", "c1", uuid.UUID(int=1)):
                return None
            return pages.PageVersion(
                id=str(version_id), conversation_id="c1", folder="naxos", version=2, title="Naxos",
                files=(pages.PageFile(INDEX, digest, 5),),
                inputs=(pages.PageInput("a.jpg", "att-1", "1" * 64, 9),), created_at=datetime.now(UTC))

        async def read_file(self, user_id, conversation_id, version_id, sha256):
            return b"hello" if sha256 == digest else None

    monkeypatch.setattr(importlib.import_module("utils.live_pages"), "_store", Store)

    body = (await client.get(PAGE_URL, headers=internal_headers)).json()
    assert body["files"] == [{"path": INDEX, "sha256": digest, "size": 5}]
    assert body["inputs"] == [{"name": "a.jpg", "attachment_id": "att-1", "sha256": "1" * 64, "size": 9}]
    assert (await client.get(f"{PAGE_URL}/files/{digest}", headers=internal_headers)).content == b"hello"
    part = await client.get(f"{PAGE_URL}/files/{digest}", params={"offset": 1, "length": 3}, headers=internal_headers)
    assert part.content == b"ell"

    async def status_of(url):
        return (await client.get(url, headers=internal_headers)).status_code

    assert await status_of(f"{PAGE_URL}/files/{'0' * 64}") == 404
    assert await status_of(f"{PAGE_URL}/files/..%2Fsecret") in (404, 422)
    assert await status_of(PAGE_URL.replace("/c1/", "/c2/")) == 404
    assert await status_of("/users/u1/conversations/c1/pages/not-a-version") == 422
    assert (await client.get(PAGE_URL)).status_code == 403
    assert (await client.get(f"{PAGE_URL}/files/{digest}")).status_code == 403


# ---------------------------------------------------------------------------
# Postgres
# ---------------------------------------------------------------------------
@pytest_asyncio.fixture
async def pg_pool(agents_service):
    if not DSN:
        pytest.skip("CONVERSATION_FILES_TEST_DSN is not set")
    database = f"live_pages_test_{uuid.uuid4().hex[:8]}"
    async with await psycopg.AsyncConnection.connect(DSN, autocommit=True) as admin:
        await admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    pool = AsyncConnectionPool(conninfo.make_conninfo(DSN, dbname=database), min_size=1, max_size=4, open=False,
                               kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": None})
    await pool.open()
    try:
        yield pool
    finally:
        await pool.close()
        async with await psycopg.AsyncConnection.connect(DSN, autocommit=True) as admin:
            await admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(database)))


@pytest_asyncio.fixture
async def on_branch(pg_pool):
    """``on_branch("b1", message)``: a page store of that branch, writing for that answer."""
    module = importlib.import_module("harness.conversation_files.pages")
    cipher = importlib.import_module("harness.conversation_files.cipher").FileCipher(None)

    def store(branch=None, message=None):
        return module.PageVersionStore(pg_pool, cipher, branch=branch, message_id=message)

    await store().setup()
    await store().setup()  # idempotent: every boot runs it
    return store


async def _present(store, text, *, title="Naxos", conversation="c1"):
    """Write index.html and record the page as it is."""
    module = importlib.import_module("harness.conversation_files.pages")
    await store.replace("u1", conversation, f"{ROOT}index.html", text, agent_slug="omni")
    return await _record(store, module, title=title, conversation=conversation)


async def _record(store, module, *, title="Naxos", conversation="c1"):
    entries = await store.list_files("u1", conversation, ROOT)
    files = [module.PageFile(module.tree_path(e.path), e.sha256, e.size) for e in entries]
    inputs = [module.PageInput("a.jpg", "att-1", "1" * 64, 9)]
    return await store.record("u1", conversation, "naxos", title=title, files=files, inputs=inputs, run_id="r1")


async def _read(store, page, conversation="c1"):
    return await store.read_file("u1", conversation, uuid.UUID(page.id), page.files[0].sha256)


async def _count(pool, table):
    async with pool.connection() as conn:
        return (await (await conn.execute(f"SELECT count(*) AS n FROM {table}")).fetchone())["n"]


@pytest.mark.asyncio
async def test_a_changed_page_is_the_next_version_and_the_old_one_stays(on_branch):
    store = on_branch("b1", "m1")
    first = await _present(store, b"one")
    again = await _present(store, b"one")
    second = await _present(store, b"two")

    assert (first.version, again.id, second.version) == (1, first.id, 2)
    assert await store.get("u1", "c1", uuid.UUID(first.id)) == first
    assert (await _read(store, first), await _read(store, second)) == (b"one", b"two")
    assert await store.get("u2", "c1", uuid.UUID(first.id)) is None
    assert await store.read_file("u1", "c1", uuid.UUID(second.id), first.files[0].sha256) is None


@pytest.mark.asyncio
async def test_two_presents_at_once_never_share_a_number(on_branch):
    module = importlib.import_module("harness.conversation_files.pages")
    store = on_branch("b1", "m1")
    await store.replace("u1", "c1", f"{ROOT}index.html", b"x", agent_slug="omni")
    saved = await asyncio.gather(*(_record(store, module, title=f"T{n}") for n in range(4)))
    assert sorted(page.version for page in saved) == [1, 2, 3, 4]


@pytest.mark.asyncio
async def test_a_file_changed_after_the_check_is_not_stored(on_branch):
    module = importlib.import_module("harness.conversation_files.pages")
    store = on_branch("b1", "m1")
    await store.replace("u1", "c1", f"{ROOT}index.html", b"x", agent_slug="omni")
    with pytest.raises(module.PageChanged):
        await store.record("u1", "c1", "naxos", title="T", files=[module.PageFile(INDEX, "0" * 64, 1)], inputs=[],
                           run_id=None)


@pytest.mark.asyncio
async def test_a_shown_page_is_rewritten_and_its_first_version_keeps_its_files(on_branch):
    """As a run resumed after an approval does it: every object new, only the database remembers."""
    files = importlib.import_module("harness.conversation_files.files")
    backend = importlib.import_module("harness.conversation_files.backend")
    module = importlib.import_module("harness.conversation_files.pages")

    def mount(branch="b1", message="m2"):
        run = files.ConversationFiles("u1", "c1", "omni", store=on_branch(branch, message))
        return backend.ConversationFilesBackend(run, "/conversation")

    assert (await mount().awrite("/output/naxos/index.html", "one")).error is None
    assert "edit_file" in (await mount().awrite("/output/naxos/index.html", "two")).error

    store = on_branch("b1", "m2")
    assert await store.latest_number("u1", "c1", "naxos") is None
    first = await _record(store, module)
    assert (await mount().awrite("/output/naxos/index.html", "two")).error is None
    second = await _record(store, module)

    assert (first.version, second.version, await store.latest_number("u1", "c1", "naxos")) == (1, 2, 2)
    assert (await _read(store, first), await _read(store, second)) == (b"one", b"two")
    assert await store.latest("u1", "c1", "naxos") == second
    assert await store.latest_titles("u1", "c1") == {"naxos": "Naxos"}
    # Another branch, and another user, have no version of it.
    assert await on_branch("b7", "m9").latest_titles("u1", "c1") == {} == await store.latest_titles("u2", "c1")
    assert await on_branch("b7", "m9").latest_number("u1", "c1", "naxos") is None
    assert await store.latest_number("u2", "c1", "naxos") is None


@pytest.mark.asyncio
async def test_the_folders_a_run_was_the_last_to_write(on_branch):
    store = on_branch("b1", "m1")
    for path, run in (("naxos/index.html", "r1"), ("naxos/a.css", "r2"), ("paros/js/a.js", "r1"), ("a.txt", "r1")):
        await store.replace("u1", "c1", f"/conversation/output/{path}", b"x", agent_slug="omni", run_id=run)
    await store.edit("u1", "c1", "/conversation/output/paros/js/a.js", lambda data: b"y", agent_slug="omni", run_id="r3")
    assert await store.folders_written_by("u1", "c1", "r1") == {"naxos"}
    assert await store.folders_written_by("u1", "c1", "r3") == {"paros"}
    assert await on_branch("b2").folders_written_by("u1", "c1", "r1") == set()


@pytest.mark.asyncio
async def test_a_branch_gets_the_pages_up_to_the_fork_point(on_branch):
    first = await _present(on_branch("b1", "m1"), b"one")
    await _present(on_branch("b1", "m2"), b"two")

    fork = on_branch("b2", "m3")
    await fork.copy_branch("u1", "c1", "b1", ["m1"])

    assert (await _present(fork, b"other")).version == 2  # its own second version, after the shared first
    assert (await fork.get("u1", "c1", uuid.UUID(first.id))).version == 1


@pytest.mark.asyncio
async def test_a_forked_conversation_keeps_every_version_when_its_source_is_deleted(on_branch, pg_pool):
    source = on_branch("b1", "m1")
    first, second = await _present(source, b"one"), await _present(source, b"two")
    await source.copy_conversation("u1", "c1", "c2", source_branch="b1", messages=["m1"])

    # The write log of the fork has only the latest write of index.html.
    await source.delete_conversation("u1", "c1")

    assert await source.get("u1", "c1", uuid.UUID(first.id)) is None
    fork = on_branch("b9", "n1")
    assert await fork.list_files("u1", "c2", ROOT)  # first touch: the branch takes them over
    for page, text in ((first, b"one"), (second, b"two")):
        assert await _read(fork, page, "c2") == text  # by the id on the copied answer's card
    grown = on_branch("b10", "n2")
    await grown.copy_branch("u1", "c2", "b9", ["n1"])
    assert (await _present(grown, b"three", conversation="c2")).version == 3

    await fork.delete_conversation("u1", "c2")
    for table in ("conversation_page_versions", "conversation_page_blobs", "conversation_file_blobs"):
        assert await _count(pg_pool, table) == 0


@pytest.mark.asyncio
async def test_the_export_lists_a_version_once_however_many_branches_have_it(on_branch):
    page = await _present(on_branch("b1", "m1"), b"one")
    await on_branch("b2", "m2").copy_branch("u1", "c1", "b1", ["m1"])
    store = on_branch()
    listed = await store.page_of_versions("u1", ("", uuid.UUID(int=0)), 10)
    assert [entry.id for entry in listed] == [page.id]
    assert await store.page_of_versions("u1", ("c1", uuid.UUID(page.id)), 10) == []


@pytest.mark.asyncio
async def test_a_purge_takes_the_users_pages(on_branch, pg_pool):
    await _present(on_branch("b1", "m1"), b"one")
    counts = await on_branch().purge_user("u1")
    assert counts["conversation_page_versions"] == 1
    assert await _count(pg_pool, "conversation_file_blobs") == 0
