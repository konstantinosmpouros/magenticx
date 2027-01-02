"""Run the Workflow builder eval: build every case with an ordinary agent, grade, write the results.

Costs model calls on the owner's key: run it only on their go-ahead (plan 50
D9). See ``README.md`` for the environment and the exact commands. Usable as a
script (``python tests/agents/evals/workflow_builder/run_eval.py``) or a module
(``python -m evals.workflow_builder.run_eval`` from ``tests/agents``).

* a throwaway database is created from ``WORKFLOW_EVAL_DATABASE_URL`` (a
  maintenance DSN that may ``CREATE DATABASE``), the workflow tables set up in
  it, and dropped at the end (``--keep-db`` keeps it, ``--use-dsn-database``
  uses the DSN's own database instead);
* the provider credentials come from ``WORKFLOW_EVAL_PROVIDER_CREDENTIALS``
  (the ``X-Provider-Credentials`` JSON, plus the optional ``…_ENDPOINTS`` and
  ``…_OPTIONS``), are held as ``SecretStr`` and never printed or written;
* ``--dry-run`` swaps the model for a scripted one (``fake_model.py``) and
  needs no provider: it proves the harness end to end, not the model;
* ``--judge`` (or ``WORKFLOW_EVAL_JUDGE=1``) adds the 1-5 LLM judge.

Writes ``results.json`` (summary, grades, transcripts) and ``summary.md``
into ``--out``. Exit code: 0 when the run completed (1 with
``--fail-on-targets`` when a target is missed), 2 for a configuration error.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import uuid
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
os.environ.setdefault("INTERNAL_SERVICE_SECRET", "workflow-eval-serves-no-route")
os.environ.setdefault("MCP_GATEWAY_URL", "http://mcp-gateway.invalid:4750")

import psycopg  # noqa: E402
from langgraph.checkpoint.memory import MemorySaver  # noqa: E402
from psycopg import conninfo, sql  # noqa: E402
from psycopg.rows import dict_row  # noqa: E402
from psycopg_pool import AsyncConnectionPool  # noqa: E402

from core.logging import get_logger  # noqa: E402
from evals.workflow_builder.cases import (  # noqa: E402
    EvalCase,
    load_cases,
    load_owner,
    select_cases,
)
from evals.workflow_builder.driver import EvalEnv, run_case  # noqa: E402
from evals.workflow_builder.fake_model import DRY_RUN_SCRIPTS, scripted_model_for  # noqa: E402
from evals.workflow_builder.grader import (  # noqa: E402
    CaseGrade,
    Transcript,
    aggregate,
    grade_case,
    make_referee,
    render_markdown,
)
from evals.workflow_builder.judge import judge_case  # noqa: E402
from harness.checkpointer.store import set_checkpointer  # noqa: E402
from harness.memory.pool import set_memory_pool  # noqa: E402
from harness.models.catalog import CATALOG, refresh_catalog  # noqa: E402
from harness.models.credentials import InvalidProviderCredentials, ProviderCredentials  # noqa: E402
from harness.models.factory import build_chat_model  # noqa: E402
from harness.models.spec import InvalidModelSpec, parse_spec, provider_of  # noqa: E402
from harness.workflows.catalog import tool_catalog  # noqa: E402
from harness.workflows.nodes import NODE_KINDS  # noqa: E402
from harness.workflows.snapshots import WorkflowTestStore  # noqa: E402
from harness.workflows.store import WorkflowStore  # noqa: E402
from harness.workflows.strict import validate_strict  # noqa: E402

logger = get_logger("workflow_builder_eval")

ENV_DSN = "WORKFLOW_EVAL_DATABASE_URL"
ENV_MODEL = "WORKFLOW_EVAL_MODEL"
ENV_CREDENTIALS = "WORKFLOW_EVAL_PROVIDER_CREDENTIALS"
ENV_ENDPOINTS = "WORKFLOW_EVAL_PROVIDER_ENDPOINTS"
ENV_OPTIONS = "WORKFLOW_EVAL_PROVIDER_OPTIONS"
ENV_JUDGE = "WORKFLOW_EVAL_JUDGE"
ENV_JUDGE_MODEL = "WORKFLOW_EVAL_JUDGE_MODEL"

#: The model a dry run names (never built: the scripted model answers).
DRY_RUN_MODEL = "anthropic:claude-sonnet-4-6"
#: Facts for an eval model the catalogue does not offer yet (no models.dev row): enough to be offered.
_FALLBACK_FACTS = {"context_window": 200_000, "max_output": 32_000, "tool_calling": True, "inputs": ["text"]}


class ConfigError(Exception):
    """The run cannot start (a missing or malformed setting). The message never quotes a secret."""


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """The command line (see ``--help``)."""
    parser = argparse.ArgumentParser(
        prog="run_eval.py",
        description="Build the eval cases with an ordinary agent, grade them and write results.json + summary.md. "
                    "Costs model calls on the owner's key unless --dry-run.",
    )
    parser.add_argument("--cases", default="", help="Comma-separated case ids (default: all).")
    parser.add_argument("--category", action="append", default=[], help="Only this category (repeatable).")
    parser.add_argument("--model", default=os.environ.get(ENV_MODEL, ""),
                        help=f"The agent's model spec, provider:model (default ${ENV_MODEL}).")
    parser.add_argument("--judge", action="store_true", default=os.environ.get(ENV_JUDGE) == "1",
                        help=f"Also score each draft 1-5 with an LLM judge (or {ENV_JUDGE}=1).")
    parser.add_argument("--judge-model", default=os.environ.get(ENV_JUDGE_MODEL, ""),
                        help=f"The judge's model spec (default ${ENV_JUDGE_MODEL}, else the agent's).")
    parser.add_argument("--dry-run", action="store_true",
                        help="Scripted model, no provider: exercises the harness on the cases that have a script.")
    parser.add_argument("--concurrency", type=int, default=1, choices=range(1, 5), metavar="1-4",
                        help="Cases built at once (default 1; more can skew build times).")
    parser.add_argument("--timeout", type=float, default=420.0, help="Seconds before a case is a timeout.")
    parser.add_argument("--out", default="", help="Results folder (default: results/<UTC timestamp> next to this file).")
    parser.add_argument("--keep-db", action="store_true", help="Keep the throwaway database (its name is logged).")
    parser.add_argument("--use-dsn-database", action="store_true",
                        help="Use the DSN's own database (tables set up there) instead of a throwaway one.")
    parser.add_argument("--no-catalog-refresh", action="store_true",
                        help="Do not fetch models.dev for the model facts (a minimal fallback row is used).")
    parser.add_argument("--fail-on-targets", action="store_true", help="Exit 1 when a plan target is missed.")
    parser.add_argument("--list", action="store_true", help="List the cases and exit (no database, no model).")
    return parser.parse_args(argv)


def _credentials(dry_run: bool, model_spec: str, judge_spec: str | None) -> ProviderCredentials:
    try:
        credentials = ProviderCredentials.from_header(
            os.environ.get(ENV_CREDENTIALS), os.environ.get(ENV_ENDPOINTS), os.environ.get(ENV_OPTIONS))
    except InvalidProviderCredentials as exc:
        raise ConfigError(f"{ENV_CREDENTIALS} (or its endpoints/options) is malformed: {exc}") from None
    if dry_run:
        return credentials
    for spec in filter(None, (model_spec, judge_spec)):
        provider = provider_of(spec)
        if provider not in credentials:
            raise ConfigError(f"{ENV_CREDENTIALS} has no key for provider '{provider}' (model {spec}).")
    return credentials


def _model_spec(raw: str, what: str) -> str:
    try:
        return parse_spec(raw).spec
    except InvalidModelSpec:
        raise ConfigError(f"The {what} model must be a provider:model spec.") from None


def _pick_cases(args: argparse.Namespace) -> list[EvalCase]:
    ids = [part.strip() for part in args.cases.split(",") if part.strip()]
    try:
        cases = select_cases(load_cases(), ids or None, args.category or None)
    except ValueError as exc:
        raise ConfigError(str(exc)) from None
    if args.dry_run:
        if ids and set(ids) - set(DRY_RUN_SCRIPTS):
            raise ConfigError(f"--dry-run has scripts only for: {', '.join(sorted(DRY_RUN_SCRIPTS))}.")
        cases = [case for case in cases if case.id in DRY_RUN_SCRIPTS]
    if not cases:
        raise ConfigError("No case selected.")
    return cases


async def _prepare_catalog(specs: list[str], refresh: bool) -> None:
    """Make sure the eval's models are offered (the ``llm`` kind needs one): models.dev, else a fallback row."""
    if refresh:
        await refresh_catalog()
    now = datetime.now(UTC)
    stored = set(CATALOG.stored_specs())
    for spec in specs:
        facts = CATALOG.facts(spec)
        # Only stored rows are offered (``CATALOG.all``), whatever LangChain's own layer knows.
        if spec not in stored or facts is None or not facts.chat_offered:
            CATALOG.merge_dev({spec: {"name": spec, **_FALLBACK_FACTS}}, now)
            logger.info("workflow_eval_model_fallback", "Model not in the catalogue; using fallback facts", spec=spec)
    available, reason = NODE_KINDS["llm"].availability()
    if not available:
        raise ConfigError(f"The llm step kind is unavailable: {reason}")


class _Database:
    """The run's store: a throwaway database (or the DSN's own), set up, and the memory pool wired to it."""

    def __init__(self, dsn: str, *, throwaway: bool, keep: bool) -> None:
        self.dsn, self.throwaway, self.keep = dsn, throwaway, keep
        self.name: str | None = None
        self.pool: AsyncConnectionPool | None = None

    async def __aenter__(self) -> WorkflowStore:
        target = self.dsn
        if self.throwaway:
            self.name = f"workflow_eval_{uuid.uuid4().hex[:10]}"
            async with await psycopg.AsyncConnection.connect(self.dsn, autocommit=True) as admin:
                await admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(self.name)))
            target = conninfo.make_conninfo(self.dsn, dbname=self.name)
        self.pool = AsyncConnectionPool(target, min_size=1, max_size=8, open=False,
                                        kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": None})
        await self.pool.open()
        store = WorkflowStore(self.pool)
        await store.setup()
        # What a step's test reads first. Without them it says "workflows are unavailable", not that the user declined.
        await WorkflowTestStore(self.pool).setup()
        set_checkpointer(MemorySaver())
        set_memory_pool(self.pool)
        return store

    async def __aexit__(self, *_exc: object) -> None:
        set_memory_pool(None)
        set_checkpointer(None)
        if self.pool is not None:
            await self.pool.close()
        if self.throwaway and self.name:
            if self.keep:
                logger.info("workflow_eval_db_kept", "Kept the eval database", database=self.name)
                return
            async with await psycopg.AsyncConnection.connect(self.dsn, autocommit=True) as admin:
                await admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(self.name)))


async def _build_all(cases: list[EvalCase], env: EvalEnv, concurrency: int, timeout: float) -> list[Transcript]:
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


async def _judge_all(cases: list[EvalCase], transcripts: list[Transcript], grades: list[CaseGrade],
                     spec: str, credentials: ProviderCredentials) -> None:
    model = build_chat_model(spec, credentials)
    for case, transcript, grade in zip(cases, transcripts, grades, strict=True):
        result = await judge_case(model, case, transcript)
        grade.judge_score, grade.judge_reason = result.score, result.reason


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
    title = "Workflow builder eval" + (" (DRY RUN: scripted model)" if meta["dry_run"] else "")
    (out / "summary.md").write_text(render_markdown(summary, grades, title=title), encoding="utf-8", newline="\n")
    return summary.all_targets_met


async def run(args: argparse.Namespace) -> int:
    """The whole eval (see the module docstring). Returns the process exit code."""
    cases = _pick_cases(args)
    raw_model = args.model or (DRY_RUN_MODEL if args.dry_run else "")
    if not raw_model:
        raise ConfigError(f"Name the agent's model with --model or ${ENV_MODEL}.")
    if args.dry_run and args.judge:
        raise ConfigError("The judge needs a real model: drop --judge for a dry run.")
    model_spec = _model_spec(raw_model, "agent")
    judge_spec = _model_spec(args.judge_model or model_spec, "judge") if args.judge else None
    credentials = _credentials(args.dry_run, model_spec, judge_spec)
    dsn = os.environ.get(ENV_DSN, "")
    if not dsn:
        raise ConfigError(f"Set {ENV_DSN} to a Postgres DSN (a maintenance database that may CREATE DATABASE).")
    owner = load_owner()
    await _prepare_catalog(list(dict.fromkeys([model_spec, *owner.models])), refresh=not (args.no_catalog_refresh or args.dry_run))
    referee = make_referee(NODE_KINDS, validate_strict, tool_catalog()["tools"], owner.tool_required_args())
    started = datetime.now(UTC)
    out = Path(args.out) if args.out else HERE / "results" / started.strftime("%Y%m%dT%H%M%SZ")
    logger.info("workflow_eval_started", "Workflow builder eval started", cases=len(cases), model=model_spec,
                dry_run=args.dry_run, judge=bool(judge_spec), concurrency=args.concurrency)
    async with _Database(dsn, throwaway=not args.use_dsn_database, keep=args.keep_db) as store:
        env = EvalEnv(owner_user_id=f"eval-owner-{uuid.uuid4().hex[:8]}", model_spec=model_spec,
                      credentials=credentials, owner=owner, store=store,
                      model_for_case=scripted_model_for if args.dry_run else None)
        transcripts = await _build_all(cases, env, args.concurrency, args.timeout)
    grades = [grade_case(case, transcript, referee) for case, transcript in zip(cases, transcripts, strict=True)]
    if judge_spec:
        await _judge_all(cases, transcripts, grades, judge_spec, credentials)
    meta = {"started": started.isoformat(), "finished": datetime.now(UTC).isoformat(), "model": model_spec,
            "judge_model": judge_spec, "dry_run": args.dry_run, "cases": [case.id for case in cases],
            "concurrency": args.concurrency}
    met = _write(out, meta, transcripts, grades)
    logger.info("workflow_eval_finished", "Workflow builder eval finished", out=str(out), all_targets_met=met)
    sys.stdout.write(f"Results: {out / 'summary.md'} (all targets met: {'yes' if met else 'no'})\n")
    return 1 if args.fail_on_targets and not met else 0


def _list_cases() -> int:
    for case in load_cases():
        flag = "must ask" if case.must_ask else ("may ask" if case.may_ask else "")
        sys.stdout.write(f"{case.id:34} {case.category:15} {flag}\n")
    return 0


def main(argv: list[str] | None = None) -> int:
    """Entry point: parse, run, map a configuration error to exit code 2."""
    args = parse_args(argv)
    if sys.platform == "win32":
        # psycopg's async driver needs the selector event loop on Windows.
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    if args.list:
        return _list_cases()
    try:
        return asyncio.run(run(args))
    except ConfigError as exc:
        sys.stderr.write(f"run_eval: {exc}\n")
        return 2


if __name__ == "__main__":
    sys.exit(main())
