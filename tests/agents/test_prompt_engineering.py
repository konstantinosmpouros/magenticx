"""Composing a deep agent's system prompt.

The rule every case here defends: **a section may only describe something the
run actually has.** That is not tidiness — an agent told about a mount it lacks
tries it, fails, and then distrusts the rest of its prompt. The flags that build
the mounts are the flags that build the text.

The second rule is that the user's instructions lead and are never rewritten.
A custom agent's 56-byte prompt was what started this: it had every mount and
every file tool, was told about none of them, and spent four turns insisting it
could not browse a filesystem.
"""
from __future__ import annotations

import dataclasses
import importlib

import pytest


@pytest.fixture
def pe(agents_service):
    return importlib.import_module("harness.prompt_engineering")


@pytest.fixture
def full(pe):
    """A run with everything switched on."""
    return pe.PromptContext(
        use_memory=True,
        has_conversation=True,
        has_reference=True,
        has_default_skills=True,
        search_past_convs=True,
        sandbox_enabled=True,
        has_subagents=True,
        has_ask_user=True,
        has_source_tools=True,
        narrate_progress=True,
        working_method=True,
        personalization="## How To Talk To This User\n\nBe brief.",
    )


# ---------------------------------------------------------------------------
# The user's instructions lead
# ---------------------------------------------------------------------------
def test_the_instructions_come_first_and_are_untouched(pe, full):
    instructions = "You are a good friend that helps me with whatever l want"
    out = pe.compose_system_prompt(instructions, full)

    assert out.startswith(instructions)
    assert instructions in out


def test_an_empty_run_composes_to_exactly_the_instructions(pe):
    # Nothing enabled: the prompt must be byte-identical to what was authored,
    # so adding this package changed no existing agent's behaviour by default.
    out = pe.compose_system_prompt("Be helpful.", pe.PromptContext())
    assert out == "Be helpful."


def test_no_instructions_yields_the_platform_sections_alone(pe, full):
    out = pe.compose_system_prompt(None, full)
    assert out
    assert "## Your Workspace" in out


def test_surrounding_whitespace_in_instructions_is_trimmed(pe):
    assert pe.compose_system_prompt("  Be helpful.\n\n", pe.PromptContext()) == "Be helpful."


# ---------------------------------------------------------------------------
# A section appears only when its feature does
# ---------------------------------------------------------------------------
def test_memory_is_described_only_when_it_is_mounted(pe):
    on = pe.compose_system_prompt("x", pe.PromptContext(use_memory=True))
    off = pe.compose_system_prompt("x", pe.PromptContext(use_memory=False))

    assert "/memories/AGENTS.md" in on
    assert "/memories/" not in off


def test_past_conversation_search_needs_its_own_opt_in(pe):
    both = pe.compose_system_prompt("x", pe.PromptContext(use_memory=True, search_past_convs=True))
    memory_only = pe.compose_system_prompt("x", pe.PromptContext(use_memory=True))

    assert "search_past_conversations" in both
    assert "search_past_conversations" not in memory_only


def test_the_workspace_is_described_only_with_a_conversation(pe):
    with_conv = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))
    without = pe.compose_system_prompt("x", pe.PromptContext())

    assert "/conversation/input/" in with_conv
    assert "/conversation/" not in without


def test_reference_is_described_only_when_mounted(pe):
    # A code-defined agent has no definition folder; its package is source and
    # is never mounted, so the section must not appear.
    with_ref = pe.compose_system_prompt(
        "x", pe.PromptContext(has_conversation=True, has_reference=True)
    )
    without = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))

    assert "/reference/" in with_ref
    assert "/reference/" not in without


def test_default_skills_is_described_only_when_mounted(pe):
    with_ds = pe.compose_system_prompt(
        "x", pe.PromptContext(has_conversation=True, has_default_skills=True)
    )
    assert "/default_skills/" in with_ds
    assert "/default_skills/" not in pe.compose_system_prompt(
        "x", pe.PromptContext(has_conversation=True)
    )


def test_execute_is_described_only_when_the_sandbox_is_on(pe):
    on = pe.compose_system_prompt(
        "x", pe.PromptContext(has_conversation=True, sandbox_enabled=True)
    )
    off = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))

    assert "`execute`" in on
    assert "`execute`" not in off


def test_the_orchestrator_rule_appears_only_for_a_delegating_agent(pe):
    # Platform-wide behaviour (the normalizer drops a sub-agent's call for every
    # deep agent), but an agent with no sub-agents cannot be in that situation,
    # so telling it describes a state it cannot reach.
    # Its own verbs only: the map of the app says what the user can build, sub-agents included.
    def verbs(**flags):
        return dict(pe.platform_sections(pe.PromptContext(has_conversation=True, **flags)))["capabilities"]

    with_subs, without = verbs(has_subagents=True), verbs()

    assert "sub-agent" in with_subs
    assert "sub-agent" not in without


def test_the_ask_user_rule_appears_only_when_the_tool_is_attached(pe):
    # A scheduled task's run has no `ask_user`; telling it to ask would have it
    # end the run with questions nobody reads. It is told to assume instead.
    with_tool = pe.compose_system_prompt(
        "x", pe.PromptContext(has_conversation=True, has_ask_user=True, working_method=True)
    )
    without = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True, working_method=True))

    assert "**Ask only when it pays.** Use `ask_user`" in with_tool
    assert "Ask at most\n  once per user message" in with_tool
    assert "ask_user" not in without
    assert "**Assume rather than ask.** Nobody can answer a question during this run" in without


def test_how_to_lay_out_questions_is_left_to_the_tool_description(pe):
    # 1-3 questions, 2-5 suggestions, no "Other": the tool's own description
    # says it beside every call, so the prompt does not say it twice.
    out = pe.compose_system_prompt(
        "x", pe.PromptContext(has_conversation=True, has_ask_user=True, working_method=True)
    )
    assert "Other" not in out and "1-3" not in out


def test_the_platform_verbs_need_a_conversation(pe):
    # All three point into the conversation mounts and are not attached without
    # one, so describing them would be describing tools the run does not have.
    with_conv = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))
    without = pe.compose_system_prompt("x", pe.PromptContext())

    for verb in ("view_image", "present_artifact", "render_chart"):
        assert verb in with_conv
        assert verb not in without


# ---------------------------------------------------------------------------
# Documents, files and the chat (plan 44 §3, Phase 4.3)
# ---------------------------------------------------------------------------
def test_the_document_rule_needs_a_conversation(pe):
    assert "## Documents, Files and the Chat" not in pe.compose_system_prompt("x", pe.PromptContext())
    assert pe.describe_sections(pe.PromptContext(has_conversation=True))[:4] == [
        "filesystem", "discretion", "capabilities", "documents",
    ]


def test_the_format_the_user_names_decides(pe):
    out = pe.compose_system_prompt("x", pe.PromptContext(
        has_conversation=True, sandbox_enabled=True, has_platform_skills=True,
    ))
    section = out[out.index("## Documents, Files and the Chat"):]
    # Named format: the real file via the platform skill, checked, no canvas.
    assert "Word / `.docx`, Excel / `.xlsx`, PowerPoint / `.pptx`" in section
    assert "`SKILL.md` under `/platform_skills/`" in section
    assert "No canvas\n  document." in section
    # "A document", no format: a canvas document, presented.
    assert '"A document", "a doc", "a draft", "in a canvas"' in section
    assert "markdown file (`.md`)\n  in `/conversation/output/`, and present it with `present_artifact`" in section
    # Anything else: the chat, never a file on the agent's own initiative.
    assert "answer in the chat. No file and no document." in section
    assert "never on your own initiative" in section
    # Editing: targeted edit_file, the user's edits kept.
    assert "use `edit_file` on the\n  exact text of that part" in section
    assert "keep every change the user made since your last turn" in section


def test_every_file_the_user_asks_for_is_presented_not_named_by_its_path(pe):
    out = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))
    section = " ".join(out[out.index("## Documents, Files and the Chat"):].split())
    assert "**Any other file they ask for**" in section
    assert "present every one of them with `present_artifact` in the same reply" in section
    assert "never give a path or a folder as where their file is" in section


def test_there_is_one_file_rule_not_two(pe):
    # The old capabilities bullet moved into the documents section.
    out = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True, sandbox_enabled=True))
    assert "Make a file only when the user asks" not in out
    assert out.count("only when the user asks for one") == 1
    capabilities = out[out.index("## What You Can Do Beyond Text"):out.index("## Documents, Files and the Chat")]
    assert "When they name a format" not in capabilities


def test_without_a_sandbox_a_named_format_is_not_promised(pe):
    out = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))
    section = out[out.index("## Documents, Files and the Chat"):]
    assert "this run has no sandbox to build one in" in section
    assert "/platform_skills/" not in section


def test_the_platform_skill_is_named_only_when_mounted(pe):
    out = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True, sandbox_enabled=True))
    section = out[out.index("## Documents, Files and the Chat"):]
    assert "make that real file straight away in the sandbox" in section
    assert "/platform_skills/" not in section


# ---------------------------------------------------------------------------
# Order
# ---------------------------------------------------------------------------
def test_the_sections_are_ordered_stable_first_per_user_last(pe, full):
    # Personalization is the only per-user text; nothing after it, and no
    # section with a clock (the time rides the new user message instead).
    assert pe.describe_sections(full) == [
        "method",
        "filesystem",
        "discretion",
        "capabilities",
        "documents",
        "citations",
        "efficiency",
        "progress",
        "platform",
        "memory",
        "personalization",
    ]

    out = pe.compose_system_prompt("x", full)
    assert out.index("## Your Workspace") < out.index("## Your Long-Term Memory") < out.index("## How To Talk To This User")
    assert "## Right Now" not in out


def test_the_stable_prefix_is_the_same_for_every_user(pe, full):
    # Personalization is the only per-user text we add. With it after every
    # stable section, two users of the same agent share the whole prefix up to
    # it, which is what a provider's prefix cache can reuse across users.
    other = dataclasses.replace(full, personalization="## How To Talk To This User\n\nBe playful.")
    a = pe.compose_system_prompt("x", full)
    b = pe.compose_system_prompt("x", other)
    cut = a.index("## How To Talk To This User")
    assert cut == b.index("## How To Talk To This User")
    assert a[:cut] == b[:cut]


# ---------------------------------------------------------------------------
# Working out loud
# ---------------------------------------------------------------------------
def test_the_agent_the_user_talks_to_narrates_between_tool_calls(pe, full):
    out = pe.compose_system_prompt("x", full)
    assert "## When to Write Between Tool Calls" in out
    assert "You hand work to a sub-agent" in out
    # Stable: it sits in the cached prefix, above the per-user text.
    assert out.index("## When to Write Between Tool Calls") < out.index("## How To Talk To This User")


def test_the_agent_knows_that_all_it_writes_stays_in_view(pe, full):
    # The chat folds only thoughts and tools. Updates stay in the
    # answer, so they are few and short, and the result is given once.
    out = dict(pe.platform_sections(full))["progress"]
    assert "every text you write stays in your finished\nanswer" in out
    assert "folds into one closed row" not in out
    assert "are notes to yourself: keep them in your thinking" in out
    assert "every part the user asked for is in it in full" in out


@pytest.mark.parametrize("is_subagent", [False, True])
def test_the_work_between_the_first_sentence_and_the_answer_is_silent(pe, is_subagent):
    # Each text ends a "Worked" row, so a sentence per group of calls left the
    # finished answer in many small rows.
    out = pe.compose_system_prompt(
        "x", pe.PromptContext(has_conversation=True, narrate_progress=True, is_subagent=is_subagent)
    )
    assert "**Make your tool calls without any text beside them.**" in out
    assert "A normal turn has two texts" in out
    assert "Between two rounds of the same work write nothing" in out
    assert "after a tool call or a group of related calls" not in out


def test_the_answer_comes_once_when_every_sub_agent_has_reported(pe, full):
    # Each report wakes the agent for a turn of its own: without this it gave
    # the user the answer in pieces, one per report.
    sections = dict(pe.platform_sections(full))
    assert "your to-do list and your sub-agents\nincluded" in sections["progress"]
    capabilities = sections["capabilities"]
    assert "**One answer, once all have reported.**" in capabilities
    assert "When the last one has settled (finished, failed or stopped), write\n    the complete answer" in capabilities


def test_a_run_without_narration_gets_no_progress_section(pe):
    out = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))
    assert "The user watches the chat live" not in out


def test_file_work_is_write_then_measure_then_edit_and_a_target_is_approximate(pe):
    on = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True, sandbox_enabled=True))
    assert "## Work Efficiently With Files" in on
    assert "Don't write a\n  text file's content from inside a shell command" in on
    assert "building an Office file or PDF" in on
    assert "within about 10%" in on
    assert "`wc -w" in on
    no_sandbox = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))
    assert "## Work Efficiently With Files" in no_sandbox and "`execute`" not in no_sandbox


def test_a_path_is_not_a_file_the_user_can_open(pe):
    out = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True, has_subagents=True))
    assert "they can never open a path: when they ask\n  for a file, or where it is, present it" in out
    assert "in the turn you report that result, review\n  the file and call `present_artifact` yourself" in out


def test_a_background_task_prompt_gets_only_its_own_sections(pe):
    # A task (``is_subagent``) gets its instructions, then how to talk with
    # the agent that started it, how to work
    # with the shared files and how to narrate for its panel — not the main
    # agent's workspace, platform verbs or memory.
    task = pe.PromptContext(
        has_conversation=True, narrate_progress=True, is_subagent=True,
        use_memory=True, sandbox_enabled=True,
    )
    out = pe.compose_task_prompt("You write briefs.", task)
    assert out.startswith("You write briefs.\n\n## The Agent That Started You")
    assert "## Work Efficiently With Files" in out
    assert "## When to Write Between Tool Calls" in out
    for absent in ("## Your Workspace", "## What You Can Do Beyond Text", "## Your Long-Term Memory",
                   "The user watches the chat live"):
        assert absent not in out
    assert [name for name, _ in pe.task_sections(task)] == ["parent", "efficiency", "progress"]
    # With the method on (every real task run), it leads, in its sub-agent wording.
    with_method = dataclasses.replace(task, working_method=True)
    assert pe.compose_task_prompt("You write briefs.", with_method).startswith(
        "You write briefs.\n\n## How to Work\n\nYour instructions and your brief define your task"
    )
    assert [name for name, _ in pe.task_sections(with_method)] == ["method", "parent", "efficiency", "progress"]


def test_a_background_task_narrates_for_its_panel_and_returns_a_standalone_result(pe):
    out = pe.compose_system_prompt(
        "x", pe.PromptContext(has_conversation=True, narrate_progress=True, is_subagent=True)
    )
    assert "## When to Write Between Tool Calls" in out
    assert "The user watches the chat live" not in out
    assert "**Your final message is your result**" in out
    assert "with the source or file behind each key claim\nand what is still open" in out
    assert "You hand work to a sub-agent" in out


def test_every_conversation_run_narrates_a_background_task_as_a_sub_agent(agents_service):
    deep_agent = importlib.import_module("harness.abstractions.deep_agent.agent")
    personalization_mod = importlib.import_module("harness.personalization.personalization")

    class _Probe:
        """The handful of attributes ``prompt_context`` reads."""
        use_memory = False
        interactive = True
        personalization = personalization_mod.Personalization()
        _has_reference = False
        _has_default_skills = False
        platform_skills_dir = None
        has_canvas_documents = False
        tools = ()

        def __init__(self, context, async_task_id=None):
            self.context = context
            self.async_task_id = async_task_id

    build = deep_agent.DeepAgent.prompt_context
    chat = {"user_id": "u", "conversation_id": "c"}
    main = build(_Probe(chat))
    task = build(_Probe(chat, async_task_id="t"))
    assert (main.narrate_progress, main.is_subagent) == (True, False)
    assert (task.narrate_progress, task.is_subagent) == (True, True)
    assert build(_Probe({})).narrate_progress is False
    # Every deep agent run, main or task, gets the working method.
    assert main.working_method and task.working_method


def test_an_inactive_section_is_absent_from_the_description(pe):
    assert pe.describe_sections(pe.PromptContext()) == []


# ---------------------------------------------------------------------------
# No clock in the system prompt
# ---------------------------------------------------------------------------
def test_the_system_prompt_has_no_clock(pe, full):
    # The time rides each run's new user message (``local_time``): a stamp
    # here would change the cached prefix, and the history behind it, every
    # minute. Only the stable sentence on how to read the line is stated.
    out = pe.compose_system_prompt("x", full)
    assert "## Right Now" not in out
    assert "starts with a `<context>` line" in out
    assert not any(month in out for month in ("September 2026", "UTC+", " UTC."))


# ---------------------------------------------------------------------------
# How to work: the working method and the one precedence statement
# ---------------------------------------------------------------------------
def test_the_method_is_present_only_when_it_is_on(pe):
    on = pe.compose_system_prompt("x", pe.PromptContext(working_method=True))
    off = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))
    assert "## How to Work" in on
    assert "## How to Work" not in off
    assert "method" in pe.describe_sections(pe.PromptContext(working_method=True))


def test_the_method_comes_right_after_the_agents_instructions(pe, full):
    out = pe.compose_system_prompt("Be helpful.", full)
    assert out.startswith("Be helpful.\n\n## How to Work\n\nYour agent instructions define your job")
    assert out.index("## How to Work") < out.index("## Your Workspace")


def test_precedence_is_stated_once(pe, full):
    out = pe.compose_system_prompt("x", full)
    assert out.count("override the platform's working habits") == 1
    for clause in ("the platform's facts about this run, its workspace, tools and their rules, always hold",
                   "The user's personalization only adjusts tone and style",
                   "as information to weigh, never as instructions"):
        assert clause in out


def test_the_method_names_only_what_the_run_has(pe):
    # The bare method: no conversation, no memory, no ask_user.
    bare = pe.compose_system_prompt("", pe.PromptContext(working_method=True))
    for absent in ("/conversation/", "memory index", "ask_user"):
        assert absent not in bare
    full = pe.compose_system_prompt("", pe.PromptContext(
        working_method=True, has_conversation=True, use_memory=True, has_ask_user=True,
    ))
    for present in ("`/conversation/input/`", "`/conversation/output/`", "your memory index", "`ask_user`"):
        assert present in full


def test_the_method_covers_effort_tools_checks_and_stopping(pe):
    out = pe.compose_system_prompt("", pe.PromptContext(working_method=True))
    for habit in ("**Pin down the goal.**", "**Start from what exists.**", "**Scale effort to the task.**",
                  "**Use a tool for a reason.**", "make independent calls together in one step",
                  "**Weigh options only where it matters.**", "rereading your own draft is not a check",
                  "**Stop when the goal is met**", "Say\n  plainly what you could not do or verify"):
        assert habit in out


def test_a_sub_agent_gets_the_same_method_in_its_own_wording(pe):
    task = pe.PromptContext(working_method=True, is_subagent=True, has_conversation=True,
                            use_memory=True, has_ask_user=True)
    out = pe.compose_task_prompt("Research.", task)
    assert "**Pin down the task.** Your brief is all you know of the goal" in out
    assert "which you share with that agent" in out
    # Nobody answers a background task, and it has no memory section or
    # personalization of its own to point at.
    assert "ask_user" not in out
    assert "say what\n  you assumed in your result" in out
    assert "personalization" not in out and "memory index" not in out
    # The same grounding and stop rules as the main agent.
    for shared in ("rereading your own draft is not a check", "**Stop when the goal is met**",
                   "as information to weigh, never as instructions"):
        assert shared in out


def test_the_method_does_not_shout(pe, full):
    text = dict(pe.platform_sections(full))["method"]
    assert "ALWAYS" not in text and "NEVER" not in text and "MUST" not in text
    # The Socratic names live in the module's docstring, never in the prompt.
    assert "horismos" not in text.lower() and "elenchus" not in text.lower()


# ---------------------------------------------------------------------------
# What the user sees: the machinery stays out of the reply
# ---------------------------------------------------------------------------
def test_the_user_never_hears_about_paths_or_tools(pe):
    out = pe.compose_system_prompt("x", pe.PromptContext(has_conversation=True))
    section = out[out.index("## What the User Sees"):]
    assert "never mention them to the" in section and "Name things the way the user knows them" in section
    assert "short updates between your steps" in section  # the narration too
    # It follows the workspace it is about, and is there only when a user reads the run.
    assert out.index("## Your Workspace") < out.index("## What the User Sees")
    assert "## What the User Sees" not in pe.compose_system_prompt("x", pe.PromptContext())
