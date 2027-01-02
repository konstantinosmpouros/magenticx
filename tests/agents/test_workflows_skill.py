"""The platform skill ``workflows``: what it teaches must be what the code does.

Pinned here:

* every example is a whole list of ``draft_patch`` operations that the real
  ``apply_ops`` takes and ``validate_strict`` passes, and the scripts in them run;
* each example also runs on the real engine, every way it can go (only what
  leaves the process is faked), and ends with the result its text promises:
  validation cannot see a step that reads one which never ran;
* no example has an issue a build in the chat would be told of, and only the
  pattern for it has an Approval step;
* the limits, the step kinds, the tools and the messages it names are the
  code's own, so a change there fails here instead of misleading an agent;
* it names only files it has, and every step kind is explained;
* it stays small: the agent reads SKILL.md whole, and one more file at a time.
"""
from __future__ import annotations

import contextlib
import importlib
import io
import itertools
import json
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
from langgraph.checkpoint.memory import InMemorySaver

SERVICE = Path(__file__).resolve().parents[2] / "magenticx" / "agents"
SKILL = SERVICE / "harness" / "skill_registry" / "platform_skills" / "workflows"
TEXTS = {path.relative_to(SKILL).as_posix(): path.read_text(encoding="utf-8") for path in sorted(SKILL.rglob("*.md"))}
EXAMPLES = [
    pytest.param(json.loads(block), id=f"{name}-{number}")
    for name, text in TEXTS.items()
    for number, block in enumerate(re.findall(r"^```json\n(.*?)^```$", text, re.DOTALL | re.MULTILINE), 1)
]
#: What each script of an example is given, by its step's id.
SCRIPT_INPUTS = {
    "dates": ({"fired_at": "2027-01-02T23:30:00Z"}, {"today": "2027-01-03", "yesterday": "2027-01-02"}),
    "add": ({"items": [1, 2], "before": None}, {"total": 2}),
    "pick": ({"items": ["GR", "IT"], "pass": 2}, {"item": "IT", "more": False}),
}


def _run_script(code: str, given: dict, folder: Path) -> object:
    """Run a ``code`` step's script as the sandbox does: input.json in, one printed JSON value out."""
    (folder / "input.json").write_text(json.dumps(given), encoding="utf-8")
    printed = io.StringIO()
    with contextlib.redirect_stdout(printed):
        exec(code.replace("/conversation/input/input.json", (folder / "input.json").as_posix()), {})  # our own example
    return json.loads(printed.getvalue())


@pytest.fixture
def wf(agents_service, monkeypatch):
    """The modules the skill speaks of, with the sandbox on so ``code`` steps are allowed."""
    module = importlib.import_module
    filesystem = module("core.settings").settings.filesystem
    monkeypatch.setattr(filesystem, "sandbox_execution_enabled", True)
    monkeypatch.setattr(filesystem, "sandbox_runner_url", "http://sandbox_runner:8090")
    nodes = "harness.workflows.nodes."
    return SimpleNamespace(
        ops=module("harness.tools.workflow_builder.ops"),
        session=module("harness.tools.workflow_builder.session"),
        names=module("harness.tools.workflow_builder.names"),
        strict=module("harness.workflows.strict"),
        spec=module("harness.workflows.spec"),
        rules=module("harness.workflows.rules"),
        context=module("harness.workflows.context"),
        kinds=module("harness.workflows.nodes").NODE_KINDS,
        llm=module(nodes + "llm"), agent=module(nodes + "agent_step"), code=module(nodes + "code_step"),
        fetch=module(nodes + "fetch"), tool=module(nodes + "tool"), loop=module(nodes + "loop"),
        router=module(nodes + "router"), wait=module(nodes + "wait"), schedule=module(nodes + "trigger_schedule"),
        approval=module(nodes + "approval"),
    )


def _build(wf, ops: list[dict]) -> tuple[dict, list]:
    """The draft the operations make, as ``draft_patch`` does it, and its strict issues."""
    draft = json.loads(json.dumps(wf.session.EMPTY_DRAFT))
    parsed = wf.ops.PATCH_OPS.validate_python(ops)
    built, _, _ = wf.ops.apply_ops(draft, parsed, available=set(wf.kinds))
    return built, wf.strict.validate_strict(built, warn_unasked=False)[1]


# ------------------------------------------------------------------ the examples
def test_every_pattern_has_an_example():
    with_examples = {param.id.rsplit("-", 1)[0] for param in EXAMPLES}
    assert with_examples >= {name for name in TEXTS if name.startswith("patterns/")} | {"data.md"}


@pytest.mark.parametrize("ops", EXAMPLES)
def test_every_example_builds_and_may_be_published(wf, ops):
    built, issues = _build(wf, ops)
    assert [issue.message for issue in issues] == []
    assert built["name"] != wf.session.EMPTY_DRAFT["name"]
    assert all(node.get("label") for node in built["nodes"])


def test_only_the_pattern_for_it_waits_for_an_approval():
    asking = {param.id.rsplit("-", 1)[0] for param in EXAMPLES if any(op.get("kind") == "approval" for op in param.values[0])}
    assert asking == {"patterns/approve-send.md"}


@pytest.mark.parametrize("ops", EXAMPLES)
def test_the_scripts_of_the_examples_run(ops, tmp_path):
    for op in ops:
        if op.get("kind") != "code":
            continue
        given, expected = SCRIPT_INPUTS[op["id"]]
        assert set(given) == set(op["config"]["inputs"])
        assert _run_script(op["config"]["code"], given, tmp_path) == expected


def test_a_start_and_one_step_can_already_be_tested(wf):
    """SKILL.md: see a real result before the rest is built. A step test needs only ``validate_spec``."""
    ops = next(param.values[0] for param in EXAMPLES if param.id == "patterns/digest.md-1")
    built, _ = _build(wf, ops[:3])
    assert [node["id"] for node in built["nodes"]] == ["start", "read"]
    assert importlib.import_module("harness.workflows.validator").validate_spec(built)[1] == []


# ------------------------------------------------------------------ the examples on the engine
STATUS = {"ok": True, "status": 200, "body": {"status": {"indicator": "major", "description": "Partial outage"}}}
CALM = {"ok": True, "status": 200, "body": {"status": {"indicator": "none", "description": "All good"}}}
QUAKES = {"ok": True, "status": 200, "body": {"features": [{"place": "here"}]}}
NO_QUAKES = {"ok": True, "status": 200, "body": {"features": []}}
EPISODES = {"ok": True, "status": 200, "body": {"info": {"next": "page 2"}, "results": [{"id": 1}, {"id": 2}]}}
LAST_EPISODES = {"ok": True, "status": 200, "body": {"info": {"next": None}, "results": [{"id": 3}]}}
DOWN = RuntimeError  # a request that gets no answer

# example, what the outside answers by step (a list = one per pass), run values, the end's outputs, messages sent
RUNS = {
    "dates": ("data.md-1", {"read": QUAKES}, {}, {"day": "2027-01-02", "earthquakes": [{"place": "here"}]}, 0),
    "two sources": ("data.md-2", {"service": CALM, "holidays": {"body": []}, "write": "Note"}, {}, {"note": "Note"}, 0),
    "digest": ("patterns/digest.md-1", {"read": QUAKES, "write": "Note"}, {}, {"note": "Note"}, 0),
    "digest, nothing": ("patterns/digest.md-1", {"read": NO_QUAKES}, {}, {"note": "No strong earthquakes in the last day."}, 0),
    "watch, first run": ("patterns/watch.md-1", {"read": STATUS}, {}, {"status": "major"}, 0),
    "watch, changed": ("patterns/watch.md-1", {"read": STATUS}, {"kept": {"last_status": "none"}}, {"status": "major"}, 1),
    "watch, the same": ("patterns/watch.md-1", {"read": STATUS}, {"kept": {"last_status": "major"}}, {"status": "major"}, 0),
    "up": ("patterns/watch.md-2", {"read": CALM}, {}, {"up": True}, 0),
    "wrong answer": ("patterns/watch.md-2", {"read": {"ok": False, "status": 503}}, {},
                     {"up": False, "reason": "it answered with status 503"}, 1),
    "no answer": ("patterns/watch.md-2", {"read": DOWN}, {}, {"up": False, "reason": "no answer"}, 1),
    "invoice": ("patterns/route.md-1", {"sort": {"kind": "invoice"}, "invoice": "Facts"}, {"inputs": {"document_text": "x"}},
                {"kind": "invoice", "facts": "Facts"}, 0),
    "contract": ("patterns/route.md-1", {"sort": {"kind": "contract"}, "contract": "Terms"}, {"inputs": {"document_text": "x"}},
                 {"kind": "contract", "facts": "Terms"}, 0),
    "neither": ("patterns/route.md-1", {"sort": {"kind": "other"}}, {"inputs": {"document_text": "x"}},
                {"kind": "other", "facts": None}, 0),
    "loop": ("patterns/loop-items.md-1", {"read": [CALM, CALM, CALM], "write": "All"}, {}, {"overview": "All"}, 0),
    "loop, one fails": ("patterns/loop-items.md-1", {"read": [CALM, DOWN, DOWN, CALM], "write": "Two"}, {}, {"overview": "Two"}, 0),
    "loop, no items": ("patterns/loop-items.md-1", {}, {"inputs": {"countries": []}}, {"overview": "No countries were given."}, 0),
    "pages": ("patterns/pages.md-1", {"read": [EPISODES, LAST_EPISODES]}, {}, {"total": 3, "left_out_from": None}, 0),
    "pages, too many": ("patterns/pages.md-1", {"read": [EPISODES] * 20}, {}, {"total": 40, "left_out_from": "page 2"}, 0),
    "ready at the second look": ("patterns/wait-until.md-1", {"read": [STATUS, CALM]}, {}, {"ready": True}, 0),
    "never ready": ("patterns/wait-until.md-1", {"read": [STATUS] * 10}, {}, {"ready": False, "last_status": "major"}, 0),
    "approved": ("patterns/approve-send.md-1", {"write": {"subject": "S", "body": "B"}},
                 {"inputs": {"notes": "n"}, "answers": [("approve", None)]}, {"sent": True}, 1),
    "rejected": ("patterns/approve-send.md-1", {"write": {"subject": "S", "body": "B"}},
                 {"inputs": {"notes": "n"}, "answers": [("reject", "No")]}, {"sent": False, "why": "No"}, 0),
    "corrected once": ("patterns/approve-send.md-2", {"write": ["One", "Two"]},
                       {"inputs": {"notes": "n"}, "answers": [("reject", "Shorter"), ("approve", None)]}, {"sent": True}, 1),
    "rejected three times": ("patterns/approve-send.md-2", {"write": ["One", "Two", "Three"]},
                             {"inputs": {"notes": "n"}, "answers": [("reject", "No")] * 3}, {"sent": False}, 0),
    "agent step": ("patterns/agent-step.md-1", {"search": "Found", "fields": {"found": True, "items": []}}, {},
                 {"found": True, "items": []}, 0),
    "chained": ("patterns/chain.md-1", {"write": "Short"}, {"source": {"output": {"items": ["a"]}}}, {"short": "Short"}, 0),
    "chained, by hand": ("patterns/chain.md-1", {}, {}, {}, 0),
}


class _Kept:
    """The saved variables of a workflow, as the engine's store gives them to a live run."""

    def __init__(self, values: dict) -> None:
        self.values = values

    async def load_persisted(self, _owner: str, _workflow: str) -> dict:
        return dict(self.values)

    async def save_persisted(self, _owner: str, _workflow: str, values: dict) -> None:
        self.values = values


def _fake_the_outside(wf, monkeypatch, replies: dict, folder: Path) -> list[dict]:
    """Answer for everything that leaves the process; returns the list the sent messages land in."""
    queues = {step: itertools.chain(reply) if isinstance(reply, list) else itertools.repeat(reply)
              for step, reply in replies.items()}
    sent: list[dict] = []
    base = importlib.import_module("harness.workflows.nodes.base")

    def faked(shape):
        async def run(self, state, ctx):
            if self.kind in ("llm", "agent") and ctx.config.context.mode != "none":  # the data it writes about arrives
                entries = wf.context.gather_context(ctx.config.context, state, self.spec, self.id, kinds=wf.kinds)
                assert entries and "{}" not in json.dumps(entries, default=str)
            reply = next(queues[self.id])
            if reply is DOWN:
                raise base.NodeExecutionError("no answer", code="fetch_failed")
            return base.NodeResult(output=shape(ctx, reply))
        return run

    async def send(self, state, ctx):
        sent.append(ctx.config.args)
        return base.NodeResult(output={"result": "sent"})

    async def script(self, state, ctx):
        return base.NodeResult(output={"result": _run_script(ctx.config.code, ctx.config.inputs, folder)})

    async def no_wait(self, state, ctx):
        return base.NodeResult(output={"waitedSeconds": ctx.config.seconds})

    fakes = {
        "fetch": faked(lambda _ctx, reply: reply),
        "llm": faked(lambda ctx, reply: {"data": reply} if ctx.config.output == "json" else {"text": reply}),
        "agent": faked(lambda _ctx, reply: {"text": reply}),
        "tool": send, "code": script, "wait": no_wait,
    }
    for kind, run in fakes.items():
        monkeypatch.setattr(wf.kinds[kind], "run", run)

    pause = base.asyncio.sleep

    async def at_once(_seconds, *_args):
        await pause(0)

    monkeypatch.setattr(base.asyncio, "sleep", at_once)  # the pause before a retry
    return sent


@pytest.mark.parametrize("name", RUNS)
async def test_every_example_runs_to_the_result_it_promises(wf, monkeypatch, tmp_path, name):
    example, replies, given, outputs, messages = RUNS[name]
    compiler, runner = (importlib.import_module(f"harness.workflows.{part}") for part in ("compiler", "runner"))
    built, _ = _build(wf, next(param.values[0] for param in EXAMPLES if param.id == example))
    for node in built["nodes"]:
        if node["kind"] == "llm":
            node["config"].setdefault("model", "openai:gpt-4o-mini")
    sent = _fake_the_outside(wf, monkeypatch, replies, tmp_path)
    compiled = compiler.compile_workflow(wf.strict.validate_strict(built)[0], checkpointer=InMemorySaver())
    store = _Kept(given.get("kept", {}))

    source = given.get("source")
    trigger = runner.RunTrigger(kind="workflow" if source else "schedule", fired_at="2027-01-02T23:30:00Z", source=source)

    async def leg(number: int, resume) -> dict:
        prepared = await runner.prepare_run(
            compiled, run_id=f"run-{number}", thread_id="t1", owner_user_id="u1", workflow_id="w1", version_no=1,
            inputs=None if resume else given.get("inputs", {}), resume=resume, store=store, trigger=trigger,
        )
        frames = b"".join([frame async for frame in prepared.stream()]).decode("utf-8")
        return [json.loads(line[5:]) for line in frames.splitlines() if line.startswith("data:")][-1]

    last = await leg(0, None)
    for number, (decision, comment) in enumerate(given.get("answers", []), 1):
        last = await leg(number, runner.ResumeDecision(decision, comment))

    assert last["type"] == "RUN_FINISHED", last
    assert last["result"] == {"status": "completed", "output": outputs}
    assert len(sent) == messages
    if example == "patterns/watch.md-1":
        assert store.values == {"last_status": "major"}


# ------------------------------------------------------------------ the facts
def test_the_limits_it_states_are_the_codes(wf):
    def kib(size: int) -> str:
        return f"{size // 1024} KiB"

    steps, data = TEXTS["steps.md"], TEXTS["data.md"]
    assert f"{wf.llm.MAX_PROMPT_CHARS:,} characters" in steps and f"{wf.llm.MAX_PROMPT_CHARS:,} characters" in data
    assert wf.agent.MAX_PROMPT_CHARS == wf.llm.MAX_PROMPT_CHARS
    default_tokens = wf.llm.LlmConfig.model_fields["max_output_tokens"].default
    assert f"reply {default_tokens:,} tokens" in steps and f"up to {wf.llm.MAX_OUTPUT_TOKENS:,}" in steps
    for module in (wf.fetch, wf.tool, wf.llm, wf.agent, wf.code):
        assert f"{module.DEFAULT_TIMEOUT_SECONDS:g} s, up to {module.MAX_TIMEOUT_SECONDS:g}" in steps, module.__name__
    assert wf.fetch.MAX_RESPONSE_BYTES == wf.tool.MAX_RESULT_BYTES == 1024 * 1024
    assert f"inputs up to {kib(wf.code.MAX_INPUT_BYTES)}" in steps
    assert f"| Data added by `context` | {kib(wf.context.MAX_CONTEXT_BYTES)} |" in data
    assert f"| `inputs` of a `code` step | {kib(wf.code.MAX_INPUT_BYTES)} |" in data
    assert f"{wf.rules.MAX_RULES} rules; {wf.router.MAX_CASES} cases" in steps
    assert f"{wf.loop.DEFAULT_MAX_ITERATIONS} passes unless" in steps and f"(up to {wf.loop.MAX_ITERATIONS_CAP})" in steps
    assert f"At most {wf.loop.MAX_ITERATIONS_CAP} passes" in TEXTS["patterns/loop-items.md"]
    assert f"{wf.wait.MAX_WAIT_SECONDS} seconds" in steps
    assert f"every {wf.schedule.MIN_INTERVAL_SECONDS // 60} minutes at most" in steps
    assert f"at most {wf.spec.MAX_NODES} steps" in steps
    assert f"Up to {wf.spec.MAX_ATTEMPTS} tries, up to {wf.spec.MAX_BACKOFF_SECONDS} seconds" in steps
    longest = wf.approval.ApprovalConfig.model_json_schema()["properties"]["message"]["maxLength"]
    assert f"message up to {longest:,} characters" in steps and f"{longest:,} characters" in data


def test_what_it_says_about_settings_is_what_each_kind_takes(wf):
    retrying = {kind for kind, cls in wf.kinds.items() if cls.supports_retry}
    assert retrying == {"fetch", "llm", "code", "tool"}
    assert "for `fetch`, `llm`, `code` and reading `tool` steps" in TEXTS["steps.md"]
    assert wf.agent.DEFAULT_APPROVAL_MODE == "ask_changes"
    assert wf.llm.LlmConfig.model_fields["memory"].default == "continue"
    assert wf.context.StepContext().mode == "previous"


def test_every_kind_is_explained_and_none_is_made_up(wf):
    for kind in wf.kinds:
        assert f"`{kind}`" in TEXTS["steps.md"], kind
    used = {op["kind"] for param in EXAMPLES for op in param.values[0] if op["op"] == "add_node"}
    assert used <= set(wf.kinds)


def test_the_tools_it_names_exist(wf):
    named = set(re.findall(r"`((?:build_)?workflow(?:_\w+)?|draft_\w+)`", "\n".join(TEXTS.values())))
    assert {"build_workflow", "draft_patch", "workflow_finish", "workflow_test_step"} <= named
    assert named <= set(wf.names.WORKFLOW_TOOL_NAMES)


def test_the_messages_it_explains_are_messages_of_the_engine():
    """Each message of the table is text the engine, or the backend that runs it, still writes."""
    services = (SERVICE / "harness" / "workflows", SERVICE.parent / "dialogue_bridge" / "engine" / "automation")
    source = "\n".join(path.read_text(encoding="utf-8") for root in services for path in root.rglob("*.py"))
    table = TEXTS["failures.md"].split("## By message")[1].split("## It did not fail")[0]
    cells = [line.split("|")[1] for line in table.splitlines() if line.startswith("| `")]
    messages = [message for cell in cells for message in re.findall(r"`([^`]+)`", cell)]
    assert len(messages) > 15
    missing = [message for message in messages if message.split(" at '")[0] not in source]
    assert missing == []


# ------------------------------------------------------------------ the files
def test_it_names_only_files_it_has_and_lists_them_all():
    for name, text in TEXTS.items():
        for target in re.findall(r"`((?:patterns/)?[a-z-]+\.md)`", text):
            assert target in TEXTS or f"patterns/{target}" in TEXTS, (name, target)
    # With the full path: ``build_workflow`` brings this text, so the reader has not opened the folder.
    listed = set(re.findall(r"`/platform_skills/workflows/([\w/-]+\.md)`", TEXTS["SKILL.md"]))
    assert listed == set(TEXTS) - {"SKILL.md"}


def test_it_is_small_plain_text_with_no_secret_and_no_tool_of_a_service():
    assert len(TEXTS["SKILL.md"]) < 10_000
    assert all(len(text) < 7_000 for text in TEXTS.values() if text is not TEXTS["SKILL.md"])
    for path in SKILL.rglob("*"):
        assert path.is_dir() or b"\r" not in path.read_bytes(), path
    tools = [op["config"]["tool"]["name"] for param in EXAMPLES for op in param.values[0] if op.get("kind") == "tool"]
    assert tools and all(name.startswith("REPLACE_") for name in tools)
