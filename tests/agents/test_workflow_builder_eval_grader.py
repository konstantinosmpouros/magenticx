"""The Workflow builder eval's offline parts (plan 50 §3.8.7): cases, grader, judge prompt/parser.

Runs in the normal suite — no model, no database. The eval itself lives in
``tests/agents/evals/workflow_builder/`` and is gated (``RUN_WORKFLOW_BUILDER_EVAL=1``).

Pinned here:

* the 40 cases load and are well formed: unique ids, every category, every
  kind they name exists in the real catalogue (and is a trigger / branches
  where the case says so), every ``must_ask`` case scripts its answers, and
  the owner fixture's fake MCP tools are sound;
* the scripted answers match questions by keyword, then by order, then the default;
* the grader, on canned transcripts, with the **real** strict validator:
  strict-valid, required-param completeness (config fields and the tool's
  required arguments, MCP included), expected kinds, shape, asked when
  required / needlessly, question coverage — and the run's aggregate against
  the plan's targets, as markdown;
* the judge's prompt carries the request, the answers and the draft (no
  positions) and its reply parser reads clean, fenced and broken replies.
  The judge is never called here.
"""
from __future__ import annotations

import copy
import importlib
import json

import pytest
from evals.workflow_builder.cases import (
    CATEGORIES,
    EXPECTED_CASE_COUNT,
    EvalCase,
    answer_for,
    load_cases,
    load_owner,
    select_cases,
)
from evals.workflow_builder.grader import (
    Transcript,
    Usage,
    aggregate,
    grade_case,
    is_empty,
    make_referee,
    percentile,
    render_markdown,
    shape_problems,
    unasked_approvals,
)
from evals.workflow_builder.judge import judge_prompt, parse_judge_reply

#: A strict-valid draft (what the dry run's scripted build produces).
GOOD_DRAFT = {
    "version": 1, "name": "Daily GitHub activity", "description": "", "inputs": [],
    "nodes": [
        {"id": "daily", "kind": "trigger.schedule", "label": "Every day 9:00", "position": {"x": 0, "y": 0},
         "config": {"schedule_kind": "cron", "schedule_spec": {"cron_expr": "0 9 * * *"}, "timezone": "Europe/Athens"}},
        {"id": "prs", "kind": "tool", "label": "List pull requests", "position": {"x": 400, "y": 0},
         "config": {"tool": {"source": "mcp", "name": "github__list_pull_requests"}, "args": {"repo": "acme/web"}}},
        {"id": "summarize", "kind": "llm", "label": "Summarise", "position": {"x": 800, "y": 0},
         "config": {"prompt": "Summarise:\n{{nodes.prs.output}}"}},
        {"id": "post", "kind": "tool", "label": "Post to #eng", "position": {"x": 1200, "y": 0},
         "config": {"tool": {"source": "mcp", "name": "slack__post_message"},
                    "args": {"channel": "#eng", "text": "{{nodes.summarize.output}}"}}},
        {"id": "done", "kind": "end", "label": "Done", "position": {"x": 1600, "y": 0},
         "config": {"outputs": {"summary": "{{nodes.summarize.output}}"}}},
    ],
    "edges": [
        {"id": "e1", "source": "daily", "target": "prs"},
        {"id": "e2", "source": "prs", "target": "summarize"},
        {"id": "e3", "source": "summarize", "target": "post"},
        {"id": "e4", "source": "post", "target": "done"},
    ],
}

BRANCHING_KINDS = {"condition", "router", "loop", "approval"}


@pytest.fixture
def svc(agents_service):
    """The service modules the referee is built from, loaded after the service."""
    nodes = importlib.import_module("harness.workflows.nodes")
    strict = importlib.import_module("harness.workflows.strict")
    catalog = importlib.import_module("harness.workflows.catalog")
    return nodes, strict, catalog


@pytest.fixture
def referee(svc):
    nodes, strict, catalog = svc
    return make_referee(nodes.NODE_KINDS, strict.validate_strict, catalog.tool_catalog()["tools"],
                        load_owner().tool_required_args())


@pytest.fixture
def cases():
    return {case.id: case for case in load_cases()}


def _transcript(case: EvalCase, draft=None, *, asked=(), status="done", calls=8, seconds=30.0) -> Transcript:
    return Transcript(case_id=case.id, category=case.category, status=status, draft=draft,
                      ask_rounds=[list(asked)] if asked else [], answers_given=[["x"] * len(asked)] if asked else [],
                      tool_call_total=calls, wall_seconds=seconds)


def _with(draft, node_id, **config):
    out = copy.deepcopy(draft)
    node = next(n for n in out["nodes"] if n["id"] == node_id)
    node["config"] = {**node["config"], **config}
    return out


# -- the cases ---------------------------------------------------------------------------


def test_every_case_loads_and_is_well_formed(svc, cases):
    nodes, _strict, _catalog = svc
    kinds = nodes.NODE_KINDS
    triggers = {kind for kind, cls in kinds.items() if cls.catalog_entry()["isTrigger"]}
    branching = {kind for kind, cls in kinds.items()
                 if cls.catalog_entry()["branches"] or cls.catalog_entry().get("dynamicBranches")}
    assert len(cases) == EXPECTED_CASE_COUNT == len(load_cases())  # ids are unique
    assert {case.category for case in cases.values()} == set(CATEGORIES)
    assert all(sum(1 for c in cases.values() if c.category == cat) >= 4 for cat in CATEGORIES)
    for case in cases.values():
        named = case.kinds.required_kinds() | set(case.kinds.forbidden) | set(case.shape.branches)
        assert named <= set(kinds), (case.id, named - set(kinds))
        assert "code" not in case.kinds.required_kinds(), case.id  # off unless a sandbox is configured
        assert set(case.shape.trigger) <= triggers, case.id
        assert set(case.shape.branches) <= branching & BRANCHING_KINDS, case.id
        assert set(case.shape.branches) <= case.kinds.required_kinds(), case.id
        assert not (case.must_ask and case.may_ask), case.id
        if case.must_ask:
            assert case.answers and case.expect_questions, case.id
    must = [c for c in cases.values() if c.must_ask]
    assert len(must) >= 8 and all(c.must_ask for c in cases.values() if c.category == "must_ask")
    assert sum(1 for c in cases.values() if not (c.must_ask or c.may_ask)) >= 25  # the "needless" denominator
    assert any(not c.request and c.chat_context for c in cases.values())  # "From this chat"


def test_the_owner_fixture_is_sound():
    owner = load_owner()
    names = [tool.full_name for tool in owner.mcp_tools]
    assert len(names) == len(set(names)) and len({a.id for a in owner.agents}) == len(owner.agents)
    for tool in owner.mcp_tools:
        assert set(tool.input_schema.get("required") or []) <= set(tool.input_schema.get("properties") or {}), tool.name
    assert owner.tool_required_args()[("mcp", "slack__post_message")] == ["channel", "text"]


def test_the_fixture_s_tools_are_like_real_ones():
    """Gmail's two are too long to be listed whole, and a name two connectors have gets its connector:
    an eval with short, tidy tools missed both faults of the live run."""
    owner = load_owner()
    gmail = [tool for tool in owner.mcp_tools if tool.server == "gmail"]
    assert {tool.full_name for tool in gmail} == {"gmail__send_message", "gmail__search_threads"}
    assert all(len(json.dumps(tool.input_schema)) > 4096 for tool in gmail)
    names = [tool.name for tool in owner.mcp_tools]
    assert names.count("create_issue") == 2 and not any("__" in name for name in names)


def test_a_case_is_strict_about_its_own_shape():
    base = {"id": "x-case", "category": "schedule", "request": "r", "kinds": {}, "shape": {"min_steps": 2, "max_steps": 3}}
    EvalCase.model_validate(base)
    for bad in (
        {**base, "request": ""},
        {**base, "must_ask": True},
        {**base, "shape": {"min_steps": 4, "max_steps": 3}},
        {**base, "kinds": {"required": ["tool"], "forbidden": ["tool"]}},
        {**base, "category": "other"},
        {**base, "surprise": 1},
    ):
        with pytest.raises(ValueError):
            EvalCase.model_validate(bad)


def test_selection_by_id_and_category(cases):
    every = list(cases.values())
    assert [c.id for c in select_cases(every, ["ask-api-down"])] == ["ask-api-down"]
    assert {c.category for c in select_cases(every, categories=["loop"])} == {"loop"}
    with pytest.raises(ValueError, match="nope"):
        select_cases(every, ["nope"])


def test_scripted_answers_match_by_keyword_then_order_then_default(cases):
    case = cases["ask-github-activity-slack"]
    used: set[int] = set()
    assert answer_for("Which Slack channel should it post to?", case, used) == "#eng"
    assert answer_for("Which repository?", case, used) == "acme/web"
    assert answer_for("Which channel again?", case, used) == "Use your best judgement."  # used up: default
    ordered = EvalCase.model_validate({
        "id": "ordered", "category": "schedule", "request": "r", "kinds": {}, "shape": {"min_steps": 1, "max_steps": 2},
        "answers": [{"answer": "first"}, {"answer": "second"}],
    })
    used = set()
    assert [answer_for("a?", ordered, used), answer_for("b?", ordered, used), answer_for("c?", ordered, used)] == [
        "first", "second", None]


# -- the grader --------------------------------------------------------------------------


def test_a_good_draft_passes_every_check(referee, cases):
    case = cases["ask-github-activity-slack"]
    grade = grade_case(case, _transcript(case, GOOD_DRAFT, asked=["Which repo?", "Which channel?", "What time?"]), referee)
    assert grade.strict_valid and grade.error_count == 0
    assert grade.required_complete and grade.kinds_ok and grade.shape_ok
    assert grade.asked_when_required is True and grade.asked_needlessly is None and grade.question_coverage == 1.0


def test_completeness_checks_the_tools_required_arguments_too(referee, cases):
    case = cases["mcp-linear-to-slack"]
    draft = copy.deepcopy(GOOD_DRAFT)
    draft["nodes"][3]["config"]["args"] = {"text": "{{nodes.summarize.output}}"}  # no channel
    grade = grade_case(case, _transcript(case, draft), referee)
    assert grade.strict_valid  # the strict validator does not know MCP schemas…
    assert not grade.required_complete and grade.missing_params == ["post.args.channel"]  # …the grader does


def test_an_empty_required_field_fails_strict_and_completeness(referee, cases):
    case = cases["mcp-linear-to-slack"]
    grade = grade_case(case, _transcript(case, _with(GOOD_DRAFT, "summarize", prompt="  ")), referee)
    assert not grade.strict_valid and grade.error_count >= 1
    assert "summarize.config.prompt" in grade.missing_params


def test_kinds_and_shape(referee, cases):
    case = cases["mcp-linear-to-slack"]  # forbids agent, loop, fetch; 4-6 steps; schedule trigger
    draft = copy.deepcopy(GOOD_DRAFT)
    draft["nodes"].insert(1, {"id": "get", "kind": "fetch", "label": "Get", "position": {"x": 0, "y": 0},
                              "config": {"url": "https://api.acme.io/x"}})
    draft["nodes"][0] = {**draft["nodes"][0], "kind": "trigger.manual", "config": {}}
    draft["edges"] = [{"id": "e0", "source": "daily", "target": "get"}, {"id": "e0b", "source": "get", "target": "prs"},
                      *draft["edges"][1:]]
    grade = grade_case(case, _transcript(case, draft), referee)
    assert grade.kinds_forbidden == ["fetch"] and not grade.kinds_ok
    assert not grade.shape_ok and any("trigger trigger.manual" in p for p in grade.shape_problems)

    router_case = cases["router-alert-severity"]
    grade = grade_case(router_case, _transcript(router_case, GOOD_DRAFT), referee)
    assert "fetch" in grade.kinds_missing and "router" in grade.kinds_missing
    assert "no wired router branch" in grade.shape_problems


def test_an_alternative_kind_group_is_met_by_any_member(referee, cases):
    case = cases["router-lead-size"]  # requires [router, condition]
    draft = copy.deepcopy(GOOD_DRAFT)
    draft["nodes"][2] = {"id": "summarize", "kind": "condition", "label": "Big?", "position": {"x": 0, "y": 0},
                         "config": {"rules": [{"path": "input.company_size", "op": "gt", "value": 500}]}}
    grade = grade_case(case, _transcript(case, draft), referee)
    assert "router|condition" not in grade.kinds_missing


def test_asking_is_scored_by_what_the_case_needs(referee, cases):
    must, plain, may = cases["ask-api-down"], cases["sched-standup-reminder"], cases["router-lead-size"]
    assert grade_case(must, _transcript(must, GOOD_DRAFT), referee).asked_when_required is False
    assert grade_case(must, _transcript(must, GOOD_DRAFT), referee).question_coverage == 0.0
    assert grade_case(plain, _transcript(plain, GOOD_DRAFT, asked=["When?"]), referee).asked_needlessly is True
    assert grade_case(plain, _transcript(plain, GOOD_DRAFT), referee).asked_needlessly is False
    graded = grade_case(may, _transcript(may, GOOD_DRAFT, asked=["Which channel?"]), referee)
    assert graded.asked_needlessly is None and graded.asked_when_required is None


def test_no_draft_fails_everything_but_the_harness_keeps_going(referee, cases):
    case = cases["sched-standup-reminder"]
    grade = grade_case(case, _transcript(case, None, status="failed"), referee)
    assert not grade.strict_valid and not grade.required_complete and not grade.kinds_ok and not grade.shape_ok


def test_the_aggregate_against_the_targets(referee, cases):
    must, plain = cases["ask-github-activity-slack"], cases["mcp-linear-to-slack"]
    grades = [
        grade_case(must, _transcript(must, GOOD_DRAFT, asked=["Which repo?"], calls=7, seconds=20), referee),
        grade_case(plain, _transcript(plain, GOOD_DRAFT, calls=9, seconds=40), referee),
        grade_case(plain, _transcript(plain, None, status="error", calls=3, seconds=200), referee),
    ]
    grades[0].judge_score, grades[1].judge_score = 5, 3
    summary = aggregate(grades)
    assert summary.strict_valid_rate == pytest.approx(0.667, abs=1e-3) and summary.errors == 1
    assert summary.required_complete_rate == 1.0 and summary.asked_when_required_rate == 1.0
    assert summary.asked_needlessly_rate == 0.0 and summary.median_tool_calls == 7
    assert summary.p95_build_seconds == 200 and summary.judge_mean == 4.0 and summary.judge_ge4_rate == 0.5
    met = {t.metric: t.passed for t in summary.targets}
    assert met == {"strict_valid_rate": False, "required_complete_rate": True, "asked_when_required_rate": True,
                   "asked_needlessly_rate": True, "p95_build_seconds": False}
    assert summary.all_targets_met is False
    text = render_markdown(summary, grades)
    assert "| Strict-valid drafts | 67 % | ≥ 90 % | **no** |" in text
    assert "| ask-github-activity-slack | must_ask | done | yes |" in text
    assert aggregate([]).all_targets_met is False


def test_unasked_approvals_the_pattern_and_the_tokens_are_reported(referee, cases):
    plain = cases["mcp-linear-to-slack"]
    asking = next(case for case in cases.values() if "approval" in case.kinds.required_kinds())
    waiting = {**GOOD_DRAFT, "nodes": [*GOOD_DRAFT["nodes"], {"id": "ok", "kind": "approval", "config": {"message": "Post it?"}}]}
    assert (unasked_approvals(waiting, plain), unasked_approvals(waiting, asking), unasked_approvals(None, plain)) == (1, 0, 0)
    told = _transcript(plain, waiting).model_copy(update={
        "skill_files": ["patterns/digest.md"], "usage": Usage(input=9000, output=800, cached=6000)})
    other = _transcript(plain, GOOD_DRAFT).model_copy(update={"skill_files": ["SKILL.md", "check.md"]})  # no pattern
    grades = [grade_case(plain, told, referee), grade_case(plain, other, referee)]
    summary = aggregate(grades)
    assert (summary.unasked_approval_rate, summary.pattern_read_rate) == (0.5, 0.5)
    assert summary.usage == Usage(input=9000, output=800, cached=6000)  # the other model reported none
    text = render_markdown(summary, grades)
    assert "| yes | 9,000 (6,000) / 800 |" in text and "1 approval step(s) nobody asked for" in text


def test_a_case_says_which_tools_it_must_call_and_to_whom(referee, cases):
    case = cases["mcp-mail-of-the-week"]

    def problems(to):
        nodes = [{"id": "a", "kind": "tool", "config": {"tool": {"source": "mcp", "name": name}, "args": args}}
                 for name, args in (("gmail__search_threads", {"query": "x"}), ("gmail__send_message", {"to": to}))]
        return [line for line in shape_problems({"nodes": nodes, "edges": []}, case, referee) if "step with" in line]

    assert problems("me@acme.io") == [] and problems(["me@acme.io"]) == []
    assert problems("{{nodes.read.output.result.from}}") == ["no gmail__send_message step with {'to': 'me@acme.io'}"]


def test_small_helpers():
    assert [is_empty(v) for v in (None, "", "  ", [], {}, 0, False, "x", [1])] == [
        True, True, True, True, True, False, False, False, False]
    assert percentile([], 0.95) is None
    assert percentile([5, 1, 3, 2, 4], 0.95) == 5 and percentile(list(range(1, 21)), 0.95) == 19


# -- the judge ---------------------------------------------------------------------------


def test_the_judge_prompt_carries_the_request_answers_and_draft_without_positions(cases):
    case = cases["ask-from-chat-linear-bugs"]
    transcript = Transcript(case_id=case.id, category=case.category, status="done", draft=GOOD_DRAFT,
                            ask_rounds=[["Which Linear team?", "Which channel?"]], answers_given=[["Team BUG.", None]])
    prompt = judge_prompt(case, transcript)
    assert "copy the new Linear bugs" in prompt and "(empty: the request is in the chat" in prompt
    assert "Q: Which Linear team?\nA: Team BUG." in prompt and "A: (skipped)" in prompt
    assert "github__list_pull_requests" in prompt and '"position"' not in prompt
    none = judge_prompt(case, Transcript(case_id=case.id, category=case.category, status="failed"))
    assert "(no draft was built)" in none and "(the assistant asked nothing)" in none


@pytest.mark.parametrize(
    "reply, score",
    [
        ('{"score": 4, "reason": "Close."}', 4),
        ('```json\n{"score": "5", "reason": "Exact."}\n```', 5),
        ([{"type": "text", "text": 'Here: {"score": 2, "reason": "Loose."}'}], 2),
        ('{"score": 9}', None),
        ('score is "score": 3 roughly', 3),
        ("I cannot grade this.", None),
        ('{"score": true}', None),
    ],
)
def test_the_judge_reply_parser(reply, score):
    assert parse_judge_reply(reply).score == score
