# Agents Tests

This folder holds tests for the `agents` backend.

## The `agents_service` fixture

Every test that needs the service asks for `agents_service`, which returns a
`SimpleNamespace` of the service's already-imported modules (`main`, the
routers, `utils.*`, `harness.*`, `core.settings`, …). Patch endpoint
dependencies on the **router** module that looks them up, not on `main`.

Two things about it are worth knowing before you add a test:

**The service is imported once per session, not once per test.** Importing it
costs ~1s — `main` pulls in langchain/langgraph/deepagents, and `utils.agents`
runs the full agent discovery at import time (`AGENT_REGISTRY =
_build_registry()`). Paying that per test made this suite take ~7 minutes to run
a few hundred millisecond-long assertions; the whole suite (~2,500 tests) now
runs in about 35s split over four processes.

**Because the modules are shared, isolation is explicit.** `agents_service` resets
any global a test scribbled on, around every test:

- the whole `settings` tree is snapshotted and restored in place, so writing
  `settings.filesystem.global_root = tmp_path` (as `skills_fs` does) cannot
  leak into the next test;
- the service's process-global caches are cleared — the module-level ones listed
  in `_DICT_CACHES` in `conftest.py`, plus every `functools.lru_cache` in the
  service, which are found automatically;
- the shared Redis client (steering doorbell, live approval mode, task streams)
  is a fresh fakeredis (`_offline_redis`), so no test reaches `REDIS_URL`. The
  real `redis:6379` does not resolve off the compose network, and each failed
  lookup cost ~3s per agent step: the end-to-end async-task tests took 10-36s
  each before this guard.

So: **if you add a new module-level cache to the service, add it to
`_DICT_CACHES`; if you add a module that opens the shared Redis client, add it
to `_REDIS_CLIENT_MODULES`.** `lru_cache`-based ones need nothing. Prefer `monkeypatch` for
patching anyway — it is undone for you and needs no registration.

## Evals

`evals/` holds two graded question sets that spend real model calls, gated and
never in CI: [deep_research](evals/deep_research/README.md) and
[workflow_builder](evals/workflow_builder/README.md).

The suite is order-independent; it is checked under shuffled orderings. If you
introduce a test that only passes in file order, that is a bug in the test.
