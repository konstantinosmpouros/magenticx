"""The file quota on a user agent's definition (harness.abstractions.user_agents).

Pinned: the user's own reference files are capped at 20, while the generated
prompts (``AGENT.md`` and one per sub-agent) are never counted against that cap,
so a deep tree does not eat the user's allowance; everything stored, prompts
included, is capped at 100.
"""
from __future__ import annotations

import importlib

MODEL = "openai:gpt-5"


def _definition(subagents: int = 0) -> dict:
    return {
        "id": "quota-v1", "slug": "quota", "name": "Quota", "version": "1.0.0", "type": "deep_agent",
        "prompt": "./AGENT.md", "model": {"main": MODEL},
        "subagents": [
            {"name": f"helper-{i}", "description": "Helps.", "prompt": f"./subagents/helper-{i}.md"}
            for i in range(subagents)
        ],
    }


def _files(subagents: int, own: int) -> list:
    schema = importlib.import_module("schema")
    files = [schema.AgentFile(path="AGENT.md", content="You are the main agent.")]
    files += [schema.AgentFile(path=f"subagents/helper-{i}.md", content="You help.") for i in range(subagents)]
    files += [schema.AgentFile(path=f"notes/{i}.md", content="x") for i in range(own)]
    return files


def _file_errors(agents_service, subagents: int, own: int) -> list:
    _, issues = agents_service.user_agents.validate_definition(
        "user-1", _definition(subagents), _files(subagents, own),
        reserved_slugs=frozenset(), known_skills=frozenset(),
    )
    return [i for i in issues if i.path == "files" and i.severity == "error"]


def test_twenty_own_files_fit_beside_many_prompts(agents_service):
    assert _file_errors(agents_service, subagents=10, own=20) == []


def test_a_twenty_first_own_file_is_refused(agents_service):
    [error] = _file_errors(agents_service, subagents=0, own=21)
    assert "21 > 20" in error.message and "prompts are not counted" in error.message


def test_everything_stored_is_capped_at_one_hundred(agents_service):
    errors = _file_errors(agents_service, subagents=90, own=11)
    assert any("prompts included" in e.message for e in errors)
