from __future__ import annotations

import importlib
import itertools
import re
from types import SimpleNamespace

import pytest
from langchain_core.messages import HumanMessage, SystemMessage


def test_normalise_user_input_strips_system_messages(agents_service):
    messages = [
        SystemMessage(content="System"),
        HumanMessage(content="Hello"),
    ]

    normalised = agents_service.prompts.normalise_user_input(messages)

    assert len(normalised) == 1
    assert normalised[0].content == "Hello"


def test_normalise_user_input_rejects_invalid_roles(agents_service):
    with pytest.raises(ValueError, match="Unsupported role"):
        agents_service.prompts.normalise_user_input([{"role": "moderator", "content": "Hello"}])


def test_dict_to_message_preserves_multimodal_content(agents_service):
    message = agents_service.prompts.dict_to_message(
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "Look at this"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,abcd", "detail": "low"}},
            ],
        }
    )

    assert message.content == [
        {"type": "text", "text": "Look at this"},
        {"type": "image_url", "image_url": {"url": "data:image/png;base64,abcd", "detail": "low"}},
    ]


# ---------------------------------------------------------------------------
# The system prompt never names a tool the run lacks
# ---------------------------------------------------------------------------
#: Every flag a section may depend on that decides whether a tool exists.
_TOOL_FLAGS = (
    "use_memory", "has_conversation", "search_past_convs", "sandbox_enabled", "has_subagents",
    "has_ask_user", "has_canvas_comments", "has_user_setup", "has_user_guide", "tools_on_demand",
)
#: The flags that change wording only; flipped too, so no wording branch can
#: smuggle a tool name in.
_WORDING_FLAGS = ("working_method", "is_subagent", "narrate_progress", "has_source_tools", "reads_interjections",
                  "has_platform_skills")
#: Tools every deep agent run has, whatever its flags: deepagents' file tools
#: and to-do list, and `create_skill` (always attached, approval-gated).
_ALWAYS = {"ls", "read_file", "write_file", "edit_file", "glob", "grep", "write_todos", "create_skill"}
_ASYNC = {"start_async_task", "message_agent", "check_subagent", "cancel_async_task", "list_async_tasks"}
#: What every background task has to talk with the agent that started it (plan 56).
_TASK_TALK = {"message_agent"}
_CANVAS = {"list_comments", "reply_to_comment", "add_comment", "review_suggestions"}
#: A backticked identifier, or the first word inside backticks (`read_file /memories/x`).
_BACKTICKED = re.compile(r"`([a-z][a-z_]*)")


def _tools_for(context) -> set[str]:
    """The tools a run with these flags is given — the gates in `harness.tools.registry`
    and `DeepAgent.prompt_context`, restated as the oracle the prompt is held to."""
    tools = set(_ALWAYS)
    if context.sandbox_enabled:
        tools.add("execute")
    if context.use_memory:
        tools |= {"remember", "forget"}
    if context.search_past_convs:
        tools.add("search_past_conversations")
    if context.has_conversation:
        tools |= {"view_image", "present_artifact", "start_page", "present_page", "render_chart"}
    if context.has_ask_user:
        tools.add("ask_user")
    if context.has_subagents:
        tools |= _ASYNC
    if context.has_canvas_comments:
        tools |= _CANVAS
    if context.has_user_setup:
        tools.add("user_setup")
    if context.has_user_guide:
        tools.add("user_guide")
    if context.tools_on_demand:
        tools |= {"discover_tools", "load_tools", "use_tool"}
    return tools


def _named_tools(text: str, known: set[str]) -> set[str]:
    return {name for name in _BACKTICKED.findall(text) if name in known}


def _contexts(pe):
    """Every combination of the tool flags, each with the wording flags all off and all on."""
    for bits in itertools.product((False, True), repeat=len(_TOOL_FLAGS)):
        for wording in (False, True):
            yield pe.PromptContext(
                **dict(zip(_TOOL_FLAGS, bits)), **{flag: wording for flag in _WORDING_FLAGS},
                personalization="",
            )


def test_no_section_names_a_tool_the_run_lacks(agents_service):
    pe = importlib.import_module("harness.prompt_engineering")
    builtins = importlib.import_module("harness.tools.builtins")
    known = set(builtins.BUILTIN_BY_NAME)
    checked = 0
    for context in _contexts(pe):
        expected = _tools_for(context)
        for compose in (pe.compose_system_prompt, pe.compose_task_prompt):
            text = compose("", context)
            is_task = compose is pe.compose_task_prompt and context.is_subagent
            extra = _named_tools(text, known) - (expected | _TASK_TALK if is_task else expected)
            assert not extra, (compose.__name__, context, sorted(extra))
            # deepagents' blocking `task` tool is switched off for every agent.
            assert "`task`" not in text
            checked += 1
    assert checked == 2 ** len(_TOOL_FLAGS) * 2 * 2


def test_a_delegating_sub_agent_is_told_only_about_its_task_tools(agents_service):
    caps = importlib.import_module("harness.prompt_engineering.prompts.capabilities_prompt")
    builtins = importlib.import_module("harness.tools.builtins")
    named = _named_tools(caps.DELEGATING_SUBAGENT_PROMPT, set(builtins.BUILTIN_BY_NAME))
    assert named and named <= _ASYNC | _TASK_TALK


def test_omnis_prompts_name_only_its_sub_agents_and_no_tool_verbs(agents_service):
    # Omni once told the model to call `research(query)` and `write(instructions)`,
    # tools that never existed. Its prompts may name its own sub-agents; the
    # delegation verb and every other tool are the platform's to describe.
    prompts = importlib.import_module("deep_agents.omni_agent.system_prompts")
    omni = importlib.import_module("deep_agents.omni_agent")
    builtins = importlib.import_module("harness.tools.builtins")
    declared = {spec["name"] for spec in omni.OmniAgent.register_subagents(SimpleNamespace(skills_paths=[]))}
    for text in (prompts.OMNI_INSTRUCTIONS, prompts.RESEARCHER_SYSTEM_PROMPT, prompts.WRITER_SYSTEM_PROMPT):
        assert not re.search(r"`\w+\(", text), "a call-style verb"
        assert not _named_tools(text, set(builtins.BUILTIN_BY_NAME))
        backticked = set(_BACKTICKED.findall(text))
        assert backticked <= declared, sorted(backticked - declared)
    assert {"researcher", "writer"} <= set(_BACKTICKED.findall(prompts.OMNI_INSTRUCTIONS))


def test_omnis_researcher_can_search(agents_service):
    # `tools=[]` on a sub-agent spec means "no tools": the researcher could not
    # look anything up. Without the key it inherits the tools Omni's run has.
    omni = importlib.import_module("deep_agents.omni_agent")
    specs = {spec["name"]: spec for spec in omni.OmniAgent.register_subagents(SimpleNamespace(skills_paths=[]))}
    assert "tools" not in specs["researcher"]
