# Path setup
from pathlib import Path
import os
import sys

PACKAGE_ROOT = Path(os.path.abspath(os.path.dirname(__file__)))
sys.path.append(str(PACKAGE_ROOT))

import asyncio
import subprocess  # nosec B404
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi_pagination import add_pagination
from core.settings import settings
from core.auth.signing import get_keyring
from core.http.peers import close_peer_pool, open_peer_pool
from core.vendors.push.factory import build_push_sender
from engine.inference.runs.records import cleanup_orphaned_inference_runs
from engine.automation.scheduled_tasks import scheduler
from engine.account.deletion import run_account_purger
from engine.conversations.auto_archive import run_auto_archive
from engine.conversations.favicons import close_favicon_client
from engine.account.user_secrets import drain_usage_writes, run_user_secrets_maintenance
from engine.agents.mcp_sweep import run_mcp_sweep
from engine.account.providers.daily_check import run_provider_daily_check
from engine.account.session_revocations import run_revocation_sync
from engine.agents.trials import run_trial_sweeper
from engine.conversations.embeddings import run_embedding_sweeper
from engine.conversations.runtime_reaps import drain_runtime_reaps
from engine.notifications.sender import run_notification_sender
from engine.automation.workflow_runs.watchdog import (
    cleanup_orphaned_workflow_runs,
    run_workflow_watchdog,
)
# Importing task_consumers also registers the run-end hook of engine.inference.tasks.wakeups
# (queued composer message, wake-up safety net) with the run manager.
from engine.inference.tasks.consumers import task_consumers
# Importing thumbnail_warmup registers its run-end hook: documents' first pages
# are pre-rendered in the background once a run ends.
from engine.conversations.thumbnail_warmup import cancel_thumbnail_warmups
from core.logging import (
    RequestLoggingMiddleware,
    configure_logging,
    get_logger,
    register_exception_handlers,
    scrub_url_credentials,
)
from core.cache.integration import install_redis_sdk
from core.security.live_pages import LivePageBoundary

from router import (
    account_router,
    commands_router,
    user_agents_router,
    agent_tools_router,
    model_choice_router,
    providers_router,
    mcp_oauth_router,
    mcp_servers_router,
    account_choice_router,
    app_release_router,
    app_sign_in_router,
    auth_router,
    devices_router,
    notifications_router,
    problems_router,
    sign_in_methods_router,
    catalog_router,
    inference_router,
    preferences_router,
    conversation_groups_router,
    conversations_router,
    conversation_tasks_router,
    documents_router,
    document_comments_router,
    document_suggestions_router,
    tasks_router,
    export_router,
    favicons_router,
    remote_images_router,
    live_pages_router,
    messages_router,
    attachments_router,
    shared_conv_router,
    speech_router,
    voice_agent_router,
    search_router,
    skills_router,
    memories_router,
    scheduled_tasks_router,
    usage_router,
    workflows_router,
    workflow_runs_router,
    internal_agent_commands_router,
    internal_conversations_router,
    internal_credentials_router,
    internal_memory_router,
    internal_schedules_router,
)

configure_logging()
logger = get_logger(__name__)


def _run_alembic_upgrade() -> None:
    """Apply pending migrations to bring the DB to ``head``.

    Spawned as a subprocess so alembic gets a clean Python interpreter free
    of any uvicorn-imported state — calling alembic in-process at module load
    deadlocks (two worker threads stuck on futex_wait_queue) even though the
    exact same command exits cleanly via ``docker exec``. Process isolation
    is the safest fix and matches the standard "migrate before serve"
    deployment pattern. The subprocess inherits the parent's environment so
    DATABASE_URL and friends propagate automatically.
    """
    result = subprocess.run(  # nosec B603 B607
        ["alembic", "-c", str(PACKAGE_ROOT / "alembic.ini"), "upgrade", "head"],
        cwd=str(PACKAGE_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    # NB: the field names must not be `output` / `text` / `input` — those are in
    # the redaction drop-list (they are how user/model *content* is named
    # elsewhere), so the value would be dropped and the event would log with an
    # empty `fields: {}`. That is exactly what happened on the 2026-08-14 deploy:
    # four failed migration attempts, none of which recorded why.
    stdout = scrub_url_credentials(result.stdout.strip()) if result.stdout else ""
    stderr = scrub_url_credentials(result.stderr.strip()) if result.stderr else ""

    if stdout:
        logger.info("alembic_subprocess_stdout", "Alembic subprocess output", alembic_stdout=stdout)
    if result.returncode == 0:
        # Alembic writes its normal progress ("Running upgrade …") to stderr, so
        # on success this is not an error — keep it at info.
        if stderr:
            logger.info("alembic_subprocess_stderr", "Alembic subprocess stderr", alembic_stderr=stderr)
        return

    # Failure: surface the reason at error level, and put the tail in the
    # exception message too, so it appears in the startup traceback even if the
    # log pipeline is what is broken.
    logger.error(
        "alembic_upgrade_failed",
        "Alembic upgrade head failed",
        exit_code=result.returncode,
        alembic_stderr=stderr or "<no stderr captured>",
    )
    tail = " | ".join(stderr.splitlines()[-3:]) if stderr else "no stderr captured"
    raise RuntimeError(
        f"alembic upgrade head failed with exit code {result.returncode}: {tail}"
    )


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("service_startup", "Dialogue bridge startup initiated")
    # Build the session-signing keyring before anything else, so a missing or
    # malformed key file stops the container before migrations run or traffic
    # is served — Swarm then keeps the healthy old task. It reads local files
    # only; an unreachable KMS does not block boot (signing fails closed per
    # request instead, and verification never needs KMS at all).
    get_keyring()
    # The same for the key that signs for Google: a wrong one stops the boot,
    # Google being away does not.
    push_sender = build_push_sender(settings.push, settings.signing)
    # The one pooled agents-service client (plan 52): opened before anything
    # that may call agents (startup sweeps, background loops), so every call
    # reuses warm mTLS connections instead of a handshake per call.
    await open_peer_pool()
    if settings.database.run_migrations_on_startup:
        logger.info("database_migrations_started", "Running alembic upgrade head")
        # asyncio.to_thread keeps the FastAPI event loop responsive while the
        # subprocess runs. Subprocess isolation is the key — the previous
        # in-process attempt deadlocked because alembic's env.py spun up its
        # own asyncio.run inside our worker thread; ``subprocess.run`` is OS-
        # level and shares no state with the parent loop, so to_thread is
        # safe here.
        await asyncio.to_thread(_run_alembic_upgrade)
        logger.info("database_migrations_completed", "Alembic upgrade head completed")
    else:
        # Emergency opt-out — boot without touching the schema. The operator
        # is expected to apply migrations manually before serving real traffic.
        logger.warning(
            "database_migrations_skipped",
            "RUN_MIGRATIONS_ON_STARTUP=false — skipping alembic upgrade head",
        )
    await cleanup_orphaned_inference_runs()
    # Workflow legs that were streaming when the process died (plan 38); runs
    # paused on an approval survive a restart and are left alone.
    await cleanup_orphaned_workflow_runs()
    logger.info("database_schema_ready", "Database schema is ready")
    # Start the scheduled-tasks loop only after the schema is ready and orphaned
    # runs are reaped (a restart-interrupted scheduled run is now 'failed', so the
    # next fire's skip-if-running check sees it correctly).
    scheduler.start()
    # Background sub-agent tasks (plan 41): the tasks:status / tasks:outbox
    # consumers and the reconcile loop. Started after orphaned runs are
    # reaped, so the startup reconcile sees a conversation with no active run
    # as free to wake, and sends the queued messages a restart left behind.
    task_consumers.start()
    # Background embedding sweeper: backfills + keeps message embeddings current
    # off the request path (no-op if EMBEDDINGS_ENABLED is false).
    embedding_stop_event = asyncio.Event()
    embedding_task = asyncio.create_task(run_embedding_sweeper(embedding_stop_event))
    # Account purger (plan 32): deletes accounts whose grace period is over, one
    # at a time, in small batches; resumes any purge a restart interrupted.
    purger_stop_event = asyncio.Event()
    purger_task = asyncio.create_task(run_account_purger(purger_stop_event))
    # Conversations deleted while the agents service could not be reached:
    # their threads and files are reaped now (engine/conversations/runtime_reaps.py). In the
    # background — the agents service may still be starting itself.
    reap_task = asyncio.create_task(drain_runtime_reaps())
    # "Try it" sweeper (plan 40): deletes builder trial chats nobody Reset.
    trial_stop_event = asyncio.Event()
    trial_task = asyncio.create_task(run_trial_sweeper(trial_stop_event))
    # Workflow watchdog (plan 38): fails stalled legs, expires unanswered approvals.
    workflow_stop_event = asyncio.Event()
    workflow_task = asyncio.create_task(run_workflow_watchdog(workflow_stop_event))
    # User secrets (plan 46): prune old use counts daily, and re-wrap data keys
    # onto the current KMS key version when a rotation left rows behind (one
    # indexed EXISTS decides; nothing to do on a normal day).
    secrets_stop_event = asyncio.Event()
    secrets_task = asyncio.create_task(run_user_secrets_maintenance(secrets_stop_event))
    # Per-user MCP servers (plan 46): refresh OAuth tokens before they expire,
    # and re-list each enabled server's tools daily (the rug-pull check).
    mcp_stop_event = asyncio.Event()
    mcp_task = asyncio.create_task(run_mcp_sweep(mcp_stop_event))
    # Model providers (plan 47): re-test every active provider once a day —
    # refresh its model list, mark it broken when the key was revoked.
    provider_stop_event = asyncio.Event()
    provider_task = asyncio.create_task(run_provider_daily_check(provider_stop_event))
    # Logouts: copy the recent ones from Postgres into Redis every minute, so a
    # Redis restart or eviction cannot bring a logged-out session back.
    revocation_stop_event = asyncio.Event()
    revocation_task = asyncio.create_task(run_revocation_sync(revocation_stop_event))
    # Notifications on the phone: sends what the runs and tasks queued.
    notification_stop_event = asyncio.Event()
    notification_task = asyncio.create_task(run_notification_sender(notification_stop_event, push_sender))
    # Auto-archive: once a day, chats left unused longer than their owner chose.
    auto_archive_stop_event = asyncio.Event()
    auto_archive_task = asyncio.create_task(run_auto_archive(auto_archive_stop_event))
    yield
    embedding_stop_event.set()
    purger_stop_event.set()
    trial_stop_event.set()
    workflow_stop_event.set()
    secrets_stop_event.set()
    mcp_stop_event.set()
    provider_stop_event.set()
    revocation_stop_event.set()
    notification_stop_event.set()
    auto_archive_stop_event.set()
    await scheduler.stop()
    await task_consumers.stop()
    for task in (embedding_task, purger_task, reap_task, trial_task, workflow_task, secrets_task, mcp_task,
                 provider_task, revocation_task, notification_task, auto_archive_task):
        try:
            await asyncio.wait_for(task, timeout=10)
        except asyncio.TimeoutError:
            task.cancel()
    await cancel_thumbnail_warmups()
    # Let secret use counts still being written land (plan 46); bounded wait.
    try:
        await asyncio.wait_for(drain_usage_writes(), timeout=5)
    except asyncio.TimeoutError:
        logger.warning("user_secret_usage_drain_timeout", "Some secret use counts were not written before shutdown")
    # Outbound HTTP clients close last, after every loop that may still call
    # out has stopped. Other long-lived outbound clients close here too.
    await close_peer_pool()
    await close_favicon_client()
    logger.info("service_shutdown", "Dialogue bridge shutdown completed")


# The interactive API docs and the OpenAPI schema map every route for anyone
# who can reach the bridge, so they exist only in development and test.
API_DOCS_ENABLED = settings.app.env in {"development", "test"}

# Initialize FastAPI app
app = FastAPI(
    title="Bridge Service",
    description="A service that bridges the gap between various dialogue systems and applications.",
    docs_url="/docs" if API_DOCS_ENABLED else None,
    redoc_url="/redoc" if API_DOCS_ENABLED else None,
    openapi_url="/openapi.json" if API_DOCS_ENABLED else None,
    lifespan=lifespan
)


# Register exception handlers and middlewares
register_exception_handlers(app)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors.allowed_origins),
    allow_credentials=settings.cors.allow_credentials,
    allow_methods=list(settings.cors.allow_methods),
    allow_headers=list(settings.cors.allow_headers),
    expose_headers=list(settings.cors.expose_headers),
    max_age=settings.cors.max_age_seconds,
)
# Redis SDK: pool lifespan (wraps the one above), the global per-identity
# rate-limit budget middleware, and the DI caching layer. Added here so the
# budget sits between request logging (outermost) and CORS — the same slot
# the old UserRateLimitMiddleware occupied.
install_redis_sdk(app)
app.add_middleware(RequestLoggingMiddleware)
# Outermost: whoever answers a live page's request, the response has its sandbox.
app.add_middleware(LivePageBoundary)


# Add pagination
add_pagination(app)


@app.get("/health", include_in_schema=False)
async def health():
    # `version` is the release tag CD baked into the image (APP_VERSION). The
    # deploy job polls it through the public /api/health to confirm a rollout
    # actually went live. Not sensitive: the same tags are published in
    # docker-compose-denis.yaml on the public repo.
    return {"status": "ok", "version": settings.app.version}


# Include API routers
app.include_router(
    auth_router,
    prefix="/v1/auth",
    tags=["Auth"]
)
app.include_router(
    account_choice_router,
    prefix="/v1/auth",
    tags=["Auth"],
)
app.include_router(
    sign_in_methods_router,
    prefix="/v1/auth",
    tags=["Auth"],
)
app.include_router(
    devices_router,
    prefix="/v1/auth",
    tags=["Auth"],
)
app.include_router(
    notifications_router,
    prefix="/v1/notifications",
    tags=["Notifications"],
)
app.include_router(
    app_release_router,
    prefix="/v1/app",
    tags=["Product"],
)
app.include_router(
    problems_router,
    prefix="/v1/problems",
    tags=["Product"],
)
app.include_router(
    app_sign_in_router,
    prefix="/v1/auth/app",
    tags=["Auth"],
)
app.include_router(
    inference_router,
    prefix="/v1/inference",
    tags=["Inference"],
)
app.include_router(
    speech_router,
    prefix="/v1/speech",
    tags=["Speech"],
)
app.include_router(
    voice_agent_router,
    prefix="/v1/voice",
    tags=["Voice"],
)
app.include_router(
    catalog_router,
    prefix="/v1/catalog",
    tags=["Catalog"]
)
app.include_router(
    # Registered before the tools router so the literal "custom" path segment is
    # matched ahead of the `{agent_id}` parameter.
    user_agents_router,
    prefix="/v1/agents",
    tags=["Custom Agents"],
)
app.include_router(
    agent_tools_router,
    prefix="/v1/agents",
    tags=["Agent Tools"],
)
# Plan 47: an agent's model slots and the user's per-slot choice (also the
# composer's effort fields), and Settings → Providers.
app.include_router(
    model_choice_router,
    prefix="/v1/agents",
    tags=["Agent Models"],
)
app.include_router(
    providers_router,
    prefix="/v1/providers",
    tags=["Providers"],
)
# Plugins → MCP servers (plan 39 B3, plan 46 Part D): the user's MCP servers,
# and the two public OAuth routes (the callback and our client metadata).
app.include_router(
    mcp_servers_router,
    prefix="/v1/plugins",
    tags=["Plugins"],
)
app.include_router(
    mcp_oauth_router,
    prefix="/v1/plugins",
    tags=["Plugins"],
)
app.include_router(
    preferences_router,
    prefix="/v1/preferences",
    tags=["Preferences"]
)
app.include_router(
    conversations_router,
    prefix="/v1/conversations",
    tags=["Conversations"],
)
app.include_router(
    conversation_groups_router,
    prefix="/v1/conversation-groups",
    tags=["Conversation groups"],
)
# Plan 41: a conversation's task tree, queued message and channel stream (SSE). Its
# paths are three segments deep, so they never shadow /{user_id}/{conversation_id}.
app.include_router(
    conversation_tasks_router,
    prefix="/v1/conversations",
    tags=["Tasks"],
)
# Plan 44: a conversation's canvas documents. Three segments and more, like
# the task routes, so they never shadow /{user_id}/{conversation_id}.
app.include_router(
    documents_router,
    prefix="/v1/conversations",
    tags=["Documents"],
)
# Plan 44 Phase 4.4: comments on a canvas document, beside the document routes.
app.include_router(
    document_comments_router,
    prefix="/v1/conversations",
    tags=["Documents"],
)
# Plan 44 Phase 4.6: the user's pending suggestions on a canvas document.
app.include_router(
    document_suggestions_router,
    prefix="/v1/conversations",
    tags=["Documents"],
)
app.include_router(
    tasks_router,
    prefix="/v1/tasks",
    tags=["Tasks"],
)
app.include_router(
    messages_router,
    prefix="/v1/messages",
    tags=["Messages"],
)
app.include_router(
    attachments_router,
    prefix="/v1/attachments",
    tags=["Attachments"],
)
# An agent's live pages: open one, load its files (the one route here without a
# session: core/security/live_pages.py), download it.
app.include_router(
    live_pages_router,
    prefix="/v1/pages",
    tags=["Live pages"],
)
app.include_router(
    shared_conv_router,
    prefix="/v1/shared-conversations",
    tags=["Shared Conversations"],
)
app.include_router(
    search_router,
    prefix="/v1/search",
    tags=["Search"],
)
app.include_router(
    export_router,
    prefix="/v1/export",
    tags=["Export"],
)
app.include_router(
    account_router,
    prefix="/v1/account",
    tags=["Account"],
)
app.include_router(
    commands_router,
    prefix="/v1/commands",
    tags=["Commands"],
)
app.include_router(
    skills_router,
    prefix="/v1/skills",
    tags=["Skills"],
)
app.include_router(
    memories_router,
    prefix="/v1/memories",
    tags=["Memories"],
)
app.include_router(
    scheduled_tasks_router,
    prefix="/v1/scheduled-tasks",
    tags=["Scheduled Tasks"],
)
app.include_router(
    usage_router,
    prefix="/v1/usage",
    tags=["Usage"],
)
app.include_router(
    workflows_router,
    prefix="/v1/workflows",
    tags=["Workflows"],
)
app.include_router(
    workflow_runs_router,
    prefix="/v1/workflow-runs",
    tags=["Workflow Runs"],
)
app.include_router(
    favicons_router,
    prefix="/v1/favicons",
    tags=["Favicons"],
)
app.include_router(
    remote_images_router,
    prefix="/v1/remote-images",
    tags=["Remote images"],
)
# Service-to-service only. Guarded by require_internal_caller AND denied at the
# nginx edge (/api/v1/internal/) — reachable only by the agents service on the
# backend network. Backs the agent's search_past_conversations tool.
app.include_router(
    internal_memory_router,
    prefix="/v1/internal",
    tags=["Internal"],
)
app.include_router(
    internal_conversations_router,
    prefix="/v1/internal",
    tags=["Internal"],
)
app.include_router(
    internal_schedules_router,
    prefix="/v1/internal",
    tags=["Internal"],
)
# Plan 06: an agent counting its command's real start (a research's plan started).
app.include_router(
    internal_agent_commands_router,
    prefix="/v1/internal",
    tags=["Internal"],
)
# Plan 46 §4.6: a live background task's or workflow run's MCP access bundle.
app.include_router(
    internal_credentials_router,
    prefix="/v1/internal",
    tags=["Internal"],
)

