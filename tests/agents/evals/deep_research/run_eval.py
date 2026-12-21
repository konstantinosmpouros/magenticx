"""Run the Deep Research eval: research every case with ``deep-research-v1``, grade, write the results.

Costs model calls on the owner's key and searches on their web search server:
run it only on purpose (see ``README.md``). Usable as a script
(``python tests/agents/evals/deep_research/run_eval.py``) or a module
(``python -m evals.deep_research.run_eval`` from ``tests/agents``).

* the model comes from ``--model`` / ``RESEARCH_EVAL_MODEL``, its key from
  ``RESEARCH_EVAL_PROVIDER_CREDENTIALS`` (the ``X-Provider-Credentials`` JSON,
  plus the optional ``…_ENDPOINTS`` / ``…_OPTIONS``), held as ``SecretStr``
  and never printed or written;
* the web search server from ``RESEARCH_EVAL_MCP_URL`` (+ the optional
  ``RESEARCH_EVAL_MCP_HEADERS`` JSON, a secret too);
* ``--dry-run`` swaps the model for a scripted one and the server for canned
  pages: free and offline, it proves the harness end to end, not the agent.

No database: the conversation's files and the source ledger stay in memory.
Writes ``results.json`` (summary, grades, transcripts — with each report) and
``summary.md`` into ``--out``. Exit code: 0 when the run completed (1 with
``--fail-on-targets`` when a target is missed), 2 for a configuration error.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import uuid
from contextlib import AsyncExitStack
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
TESTS_AGENTS = HERE.parents[1]
SERVICE_ROOT = HERE.parents[3] / "magenticx" / "agents"
for _path in (SERVICE_ROOT, TESTS_AGENTS):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))
# The service's settings need these to import; the eval serves no route, so neither is used.
os.environ.setdefault("INTERNAL_SERVICE_SECRET", "research-eval-serves-no-route")
os.environ.setdefault("MCP_GATEWAY_URL", "http://mcp-gateway.invalid:4750")

from core.logging import get_logger  # noqa: E402
from evals.deep_research.cases import EvalCase, load_cases, select_cases  # noqa: E402
from evals.deep_research.driver import EvalEnv, keep_sources_in_the_run, run_case  # noqa: E402
from evals.deep_research.fake_model import scripted_model_for  # noqa: E402
from evals.deep_research.grader import (  # noqa: E402
    CaseGrade,
    Transcript,
    aggregate,
    grade_case,
    render_markdown,
)
from evals.deep_research.search import (  # noqa: E402
    canned_search_tool,
    open_search_tools,
    parse_headers,
)
from harness.memory.pool import set_memory_pool  # noqa: E402
from harness.models.catalog import CATALOG, refresh_catalog  # noqa: E402
from harness.models.credentials import InvalidProviderCredentials, ProviderCredentials  # noqa: E402
from harness.models.spec import InvalidModelSpec, parse_spec, provider_of  # noqa: E402

logger = get_logger("deep_research_eval")

ENV_MODEL = "RESEARCH_EVAL_MODEL"
ENV_CREDENTIALS = "RESEARCH_EVAL_PROVIDER_CREDENTIALS"
ENV_ENDPOINTS = "RESEARCH_EVAL_PROVIDER_ENDPOINTS"
ENV_OPTIONS = "RESEARCH_EVAL_PROVIDER_OPTIONS"
ENV_MCP_URL = "RESEARCH_EVAL_MCP_URL"
ENV_MCP_HEADERS = "RESEARCH_EVAL_MCP_HEADERS"

#: The model a dry run names (never built: the scripted model answers).
DRY_RUN_MODEL = "anthropic:claude-sonnet-4-6"
#: Facts for an eval model the catalogue does not offer yet (no models.dev row): enough to be offered.
_FALLBACK_FACTS = {"context_window": 200_000, "max_output": 32_000, "tool_calling": True, "inputs": ["text"]}


class ConfigError(Exception):
    """The run cannot start (a missing or malformed setting). The message never quotes a secret."""


class _NoPool:
    """Stands in for the agent_runtime pool: every route that would query it is denied to this agent.

    The workspace builds its ``/skills/`` and scratch backends with the pool;
    Deep Research's file permissions allow only ``/conversation/output/`` and
    ``/large_tool_results/`` (both the in-memory files), so a query here is a bug.
    """

    def __getattr__(self, name: str) -> Any:
        raise RuntimeError("the Deep Research eval has no database; a denied route was reached")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """The command line (see ``--help``)."""
    parser = argparse.ArgumentParser(
        prog="run_eval.py",
        description="Research the eval cases with deep-research-v1, grade them and write results.json + summary.md. "
                    "Costs model calls and searches unless --dry-run.",
    )
    parser.add_argument("--cases", default="", help="Comma-separated case ids (default: all).")
    parser.add_argument("--depth", action="append", default=[], choices=["quick", "standard", "deep"],
                        help="Only cases of this depth (repeatable).")
    parser.add_argument("--model", default=os.environ.get(ENV_MODEL, ""),
                        help=f"The agent's model spec, provider:model (default ${ENV_MODEL}).")
    parser.add_argument("--dry-run", action="store_true",
                        help="Scripted model and canned pages: exercises the harness for free.")
    parser.add_argument("--concurrency", type=int, default=1, choices=range(1, 5), metavar="1-4",
                        help="Cases researched at once (default 1).")
    parser.add_argument("--timeout", type=float, default=1500.0, help="Seconds before a case is a timeout.")
    parser.add_argument("--out", default="", help="Results folder (default: results/<UTC timestamp> next to this file).")
    parser.add_argument("--no-catalog-refresh", action="store_true",
                        help="Do not fetch models.dev for the model facts (a minimal fallback row is used).")
    parser.add_argument("--fail-on-targets", action="store_true", help="Exit 1 when a target is missed.")
    parser.add_argument("--list", action="store_true", help="List the cases and exit (no model, no network).")
    return parser.parse_args(argv)


def _credentials(dry_run: bool, model_spec: str) -> ProviderCredentials:
    try:
        credentials = ProviderCredentials.from_header(
            os.environ.get(ENV_CREDENTIALS), os.environ.get(ENV_ENDPOINTS), os.environ.get(ENV_OPTIONS))
    except InvalidProviderCredentials as exc:
        raise ConfigError(f"{ENV_CREDENTIALS} (or its endpoints/options) is malformed: {exc}") from None
    if not dry_run and provider_of(model_spec) not in credentials:
        raise ConfigError(f"{ENV_CREDENTIALS} has no key for provider '{provider_of(model_spec)}' (model {model_spec}).")
    return credentials


def _pick_cases(args: argparse.Namespace) -> list[EvalCase]:
    ids = [part.strip() for part in args.cases.split(",") if part.strip()]
    try:
        cases = select_cases(load_cases(), ids or None, args.depth or None)
    except ValueError as exc:
        raise ConfigError(str(exc)) from None
    if not cases:
        raise ConfigError("No case selected.")
    return cases


async def _prepare_catalog(spec: str, refresh: bool) -> None:
    """Make sure the eval's model is offered: models.dev, else a fallback row."""
    if refresh:
        await refresh_catalog()
    facts = CATALOG.facts(spec)
    if spec not in set(CATALOG.stored_specs()) or facts is None or not facts.chat_offered:
        CATALOG.merge_dev({spec: {"name": spec, **_FALLBACK_FACTS}}, datetime.now(UTC))
        logger.info("research_eval_model_fallback", "Model not in the catalogue; using fallback facts", spec=spec)


async def _research_all(cases: list[EvalCase], env: EvalEnv, concurrency: int, timeout: float) -> list[Transcript]:
    gate = asyncio.Semaphore(concurrency)
    done = [0]

    async def one(case: EvalCase) -> Transcript:
        async with gate:
            transcript = await run_case(case, env, timeout=timeout)
        done[0] += 1
        # Progress: ids, statuses and counts only.
        sys.stderr.write(f"[{done[0]}/{len(cases)}] {case.id}: {transcript.status}, "
                         f"{transcript.tool_call_total} calls, {transcript.wall_seconds:.1f}s\n")
        return transcript

    return list(await asyncio.gather(*(one(case) for case in cases)))


def _write(out: Path, meta: dict[str, Any], transcripts: list[Transcript], grades: list[CaseGrade]) -> bool:
    summary = aggregate(grades)
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "meta": meta,
        "summary": summary.model_dump(),
        "grades": [grade.model_dump() for grade in grades],
        "transcripts": [transcript.model_dump() for transcript in transcripts],
    }
    (out / "results.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    title = "Deep Research eval" + (" (DRY RUN: scripted model, canned pages)" if meta["dry_run"] else "")
    (out / "summary.md").write_text(render_markdown(summary, grades, title=title), encoding="utf-8", newline="\n")
    return summary.all_targets_met


async def run(args: argparse.Namespace) -> int:
    """The whole eval (see the module docstring). Returns the process exit code."""
    cases = _pick_cases(args)
    raw_model = args.model or (DRY_RUN_MODEL if args.dry_run else "")
    if not raw_model:
        raise ConfigError(f"Name the agent's model with --model or ${ENV_MODEL}.")
    try:
        model_spec = parse_spec(raw_model).spec
    except InvalidModelSpec:
        raise ConfigError("The model must be a provider:model spec.") from None
    credentials = _credentials(args.dry_run, model_spec)
    mcp_url = os.environ.get(ENV_MCP_URL, "")
    if not args.dry_run and not mcp_url.startswith(("https://", "http://")):
        raise ConfigError(f"Set {ENV_MCP_URL} to your web search MCP server's URL (or use --dry-run).")
    try:
        headers = parse_headers(os.environ.get(ENV_MCP_HEADERS))
    except ValueError as exc:
        raise ConfigError(str(exc)) from None
    await _prepare_catalog(model_spec, refresh=not (args.no_catalog_refresh or args.dry_run))
    keep_sources_in_the_run()
    set_memory_pool(_NoPool())
    started = datetime.now(UTC)
    out = Path(args.out) if args.out else HERE / "results" / started.strftime("%Y%m%dT%H%M%SZ")
    logger.info("research_eval_started", "Deep Research eval started", cases=len(cases), model=model_spec,
                dry_run=args.dry_run, concurrency=args.concurrency)
    async with AsyncExitStack() as stack:
        if args.dry_run:
            tools_for_case = lambda case: [canned_search_tool(case.id)]  # noqa: E731
        else:
            live = await stack.enter_async_context(open_search_tools(mcp_url, headers))
            if not live:
                raise ConfigError(f"The server at {ENV_MCP_URL} lists no tools.")
            tools_for_case = lambda case: live  # noqa: E731
        env = EvalEnv(owner_user_id=f"eval-owner-{uuid.uuid4().hex[:8]}", model_spec=model_spec,
                      credentials=credentials, tools_for_case=tools_for_case,
                      model_for_case=scripted_model_for if args.dry_run else None)
        transcripts = await _research_all(cases, env, args.concurrency, args.timeout)
    set_memory_pool(None)
    grades = [grade_case(case, transcript) for case, transcript in zip(cases, transcripts, strict=True)]
    meta = {"started": started.isoformat(), "finished": datetime.now(UTC).isoformat(), "model": model_spec,
            "dry_run": args.dry_run, "cases": [case.id for case in cases], "concurrency": args.concurrency}
    met = _write(out, meta, transcripts, grades)
    logger.info("research_eval_finished", "Deep Research eval finished", out=str(out), all_targets_met=met)
    sys.stdout.write(f"Results: {out / 'summary.md'} (all targets met: {'yes' if met else 'no'})\n")
    return 1 if args.fail_on_targets and not met else 0


def _list_cases() -> int:
    for case in load_cases():
        sys.stdout.write(f"{case.id:32} {case.depth:9} {case.template}\n")
    return 0


def main(argv: list[str] | None = None) -> int:
    """Entry point: parse, run, map a configuration error to exit code 2."""
    args = parse_args(argv)
    if args.list:
        return _list_cases()
    try:
        return asyncio.run(run(args))
    except ConfigError as exc:
        sys.stderr.write(f"run_eval: {exc}\n")
        return 2


if __name__ == "__main__":
    sys.exit(main())
