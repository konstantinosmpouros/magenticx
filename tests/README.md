# Tests

This repository keeps tests in an outer-layer `tests/` tree, grouped by service.

Current structure:

- `tests/dialogue_bridge`: one folder per bridge domain (`account`, `agents`, `conversations`, `documents`, `inference`, `automation`, `core`); `core` also pins the compose files
- `tests/integration`: multi-route bridge flows, run with the bridge suite
- `tests/agents`
- `tests/rag_service`
- `tests/agentic_ui`: Vitest suites plus static contract tests in pytest ([README](agentic_ui/README.md))

Why this layout:

- keeps service folders focused on runtime code
- gives one obvious place for all test code
- still preserves separation by service

## Setup

One Python 3.12 virtual environment per service, as CI does, so the services' pins cannot mask each other (on Windows the interpreter is `.venv/<service>/Scripts/python`):

```bash
python -m venv .venv/dialogue_bridge
.venv/dialogue_bridge/bin/python -m pip install -r tests/requirements.txt -r magenticx/dialogue_bridge/requirements.txt
```

The same for `agents` and `rag_service`.

## Run

From the repository root, each suite with its own environment:

```bash
.venv/dialogue_bridge/bin/python -m pytest tests/dialogue_bridge tests/integration -q
.venv/agents/bin/python -m pytest tests/agents -q
.venv/rag_service/bin/python -m pytest tests/rag_service -q
```

A single file:

```bash
.venv/dialogue_bridge/bin/python -m pytest tests/dialogue_bridge/conversations/test_conversations.py -q
```

The frontend, from `magenticx/agentic_ui`:

```bash
npm run typecheck && npm run lint:ceiling && npm run test
```

## Notes

- `pytest.ini` stays at the repository root because it is project-level test runner configuration.
- The `dialogue_bridge` tests use an isolated async SQLite database and dependency overrides for auth/CSRF so they can validate API behavior without booting the full production stack.
- Each service's `conftest.py` drops the other services' modules on import, since they share names such as `main`, `core` and `utils`.
- `tests/integration` covers multi-route backend flows using deterministic service doubles.
- `pytest.ini` fails any single test that runs longer than 60 s.
