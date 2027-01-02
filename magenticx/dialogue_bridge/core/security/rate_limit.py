"""Rate-limit policy for the whole public API, backed by fastapi-redis-sdk.

Two layers, one Redis-counted engine (installed by
``core.cache.integration.install_redis_sdk``):

1. **Global identity budget** — one aggregate fixed-window budget per caller
   across every endpoint (default 300/min). The identity is the authenticated
   user id taken from the *verified* session JWT, so the bucket cannot be
   forged onto someone else; requests with no valid session fall back to a
   per-resolved-client-IP bucket. ``/health`` (container probe),
   ``/v1/internal/*`` (trust-gated service traffic that legitimately bursts)
   and ``/v1/pages/live/*`` (an open page loads up to 200 files, without a
   session; it has a limit of its own) are exempt. This absorbs the old hand-rolled ``UserRateLimitMiddleware``
   with identical semantics.
2. **Strict per-route limits** — ``rate_limit`` dependencies on the
   expensive/abusable paths: auth (brute-force guard, per-IP), inference and
   speech (per-user). These emit ``X-RateLimit-*``/``Retry-After`` headers so
   clients can back off intelligently; the global budget stays header-silent
   so the two families never conflict on one response.

Counters live in Redis → limits survive deploys and hold across replicas.
Everything fails OPEN on a Redis outage (availability-first, same stance as
the logout denylist); the SDK logs and counts degraded decisions separately.
"""
from __future__ import annotations

from fastapi import Request
from redis_fastapi import rate_limit

from core.auth.session import access_token_from_request
from core.auth.tokens import ACCESS_TYPE, TokenError, verify
from core.security.internal_trust import resolve_client_ip
from core.security.live_pages import LIVE_PREFIX, read_page_token
from core.settings import settings


# The global per-identity budget, consumed by the SDK middleware installer.
USER_BUDGET_RATE: tuple[int, int] = (
    settings.rate_limit.user_max_calls,
    settings.rate_limit.user_window_seconds,
)

_EXEMPT_PATHS = frozenset({"/health"})
_EXEMPT_PREFIXES = ("/v1/internal", LIVE_PREFIX)


def exempt_from_budget(request: Request) -> bool:
    """Skip predicate for the global budget: probes, internal service routes, open live pages."""
    path = request.url.path
    return path in _EXEMPT_PATHS or path.startswith(_EXEMPT_PREFIXES)


async def verified_identity(request: Request) -> str:
    """Verified session sub → ``user:<id>``; anything else → ``ip:<resolved>``.

    This is the *same* verification the auth dependency runs (RS256 against
    a public key loaded at boot — no network call on the hot path), so
    the bucket key can't be forged onto another user. The token is read the
    way that dependency reads it (the mobile app's header, then the web's
    cookie), so phones behind one address do not share one budget. Any failure (no token,
    expired, tampered) falls back to the IP bucket; the request then proceeds
    to normal auth, which rejects it there if it is actually invalid.
    """
    token = access_token_from_request(request)
    if token:
        try:
            claims = await verify(token, ACCESS_TYPE)
            return f"user:{claims['sub']}"
        except TokenError:
            # `verify` raises only TokenError for a bad token (the same contract
            # the auth dependency relies on) → key it as unauthenticated.
            pass
    return f"ip:{resolve_client_ip(request) or 'unknown'}"


def ip_identity(request: Request) -> str:
    """Trusted-proxy-resolved client IP — the pre-auth identity (login paths)."""
    return resolve_client_ip(request) or "unknown"


def live_page_identity(request: Request) -> str:
    """The user a live page's token was made for; anything else counts against its IP."""
    grant = read_page_token(request.path_params.get("token") or "")
    return f"user:{grant.user_id}" if grant else f"ip:{ip_identity(request)}"


def user_path_identity(request: Request) -> str:
    """The route's ``{user_id}`` path param (already session-validated by the
    endpoint's auth dependency), with an IP fallback for malformed calls."""
    return request.path_params.get("user_id") or ip_identity(request)


def _per_user(name: str, scope: str):
    """A per-path-user limit from ``settings.rate_limit.<name>_max_attempts / _window_seconds``."""
    return rate_limit(
        (getattr(settings.rate_limit, f"{name}_max_attempts"), getattr(settings.rate_limit, f"{name}_window_seconds")),
        scope=scope,
        identifier=user_path_identity,
        emit_headers=True,
    )


# --- Named per-route dependencies ------------------------------------------
# Routers declare policy by name; the numbers stay in core/settings.py so every
# limit is env-tunable per environment without a code change.

auth_rate_limit = rate_limit(
    (settings.rate_limit.auth_max_attempts, settings.rate_limit.auth_window_seconds),
    scope="auth",
    identifier=ip_identity,
    emit_headers=True,
)

inference_rate_limit = rate_limit(
    (settings.rate_limit.inference_max_attempts, settings.rate_limit.inference_window_seconds),
    scope="inference",
    identifier=user_path_identity,
    emit_headers=True,
)

speech_rate_limit = rate_limit(
    (settings.rate_limit.speech_max_attempts, settings.rate_limit.speech_window_seconds),
    scope="speech",
    identifier=user_path_identity,
    emit_headers=True,
)

# Paid-API / outward-artifact / storage-growth ceilings. Policy: anything that
# spends money per call (voice turns, suggestions), produces an outward
# artifact (share link), or grows storage unboundedly (message attachments,
# skill uploads, PDF renders) gets its own per-user window on top of the
# aggregate budget.

# Voice mode's turns (transcribe a spoken turn, speak a piece of the answer):
# each a paid OpenAI audio call, many per minute in a conversation.
voice_turn_rate_limit = rate_limit(
    (settings.rate_limit.voice_turn_max_attempts, settings.rate_limit.voice_turn_window_seconds),
    scope="voice-turn",
    identifier=user_path_identity,
    emit_headers=True,
)

export_pdf_rate_limit = rate_limit(
    (settings.rate_limit.export_pdf_max_attempts, settings.rate_limit.export_pdf_window_seconds),
    scope="export-pdf",
    identifier=user_path_identity,
    emit_headers=True,
)

# Lists what the client draws before an export: one before each, so the same
# ceiling in a bucket of its own (shared, an export would count twice).
export_pdf_diagrams_rate_limit = rate_limit(
    (settings.rate_limit.export_pdf_max_attempts, settings.rate_limit.export_pdf_window_seconds),
    scope="export-pdf-diagrams",
    identifier=user_path_identity,
    emit_headers=True,
)

share_create_rate_limit = rate_limit(
    (settings.rate_limit.share_create_max_attempts, settings.rate_limit.share_create_window_seconds),
    scope="share-create",
    identifier=user_path_identity,
    emit_headers=True,
)

skill_upload_rate_limit = rate_limit(
    (settings.rate_limit.skill_upload_max_attempts, settings.rate_limit.skill_upload_window_seconds),
    scope="skill-upload",
    identifier=user_path_identity,
    emit_headers=True,
)

# Search has no {user_id} in its path, so it keys on the verified session
# instead — the same identity the global budget uses, unforgeable either way.
skill_catalogue_search_rate_limit = rate_limit(
    (
        settings.rate_limit.skill_catalogue_search_max_attempts,
        settings.rate_limit.skill_catalogue_search_window_seconds,
    ),
    scope="skill-catalogue-search",
    identifier=verified_identity,
    emit_headers=True,
)

# Opening a catalogue skill (its files, before an Add) keys like search — no
# {user_id} in the path, so the verified session — in a bucket of its own: a
# first open can make the agents service download the skill.
skill_catalogue_detail_rate_limit = rate_limit(
    (
        settings.rate_limit.skill_catalogue_detail_max_attempts,
        settings.rate_limit.skill_catalogue_detail_window_seconds,
    ),
    scope="skill-catalogue-detail",
    identifier=verified_identity,
    emit_headers=True,
)

skill_remote_add_rate_limit = rate_limit(
    (settings.rate_limit.skill_remote_add_max_attempts, settings.rate_limit.skill_remote_add_window_seconds),
    scope="skill-remote-add",
    identifier=user_path_identity,
    emit_headers=True,
)

# Agent-builder import (plan 37) — per user, after auth + CSRF.
agent_import_rate_limit = rate_limit(
    (settings.rate_limit.agent_import_max_attempts, settings.rate_limit.agent_import_window_seconds),
    scope="agent-import",
    identifier=user_path_identity,
    emit_headers=True,
)

# Agent-builder "Try it" (plan 40) — per user, after auth + CSRF. Each call
# starts a run, so the inference bucket's reasoning applies; its own scope so
# trying a draft never eats into the chat's starts.
agent_trial_rate_limit = rate_limit(
    (settings.rate_limit.agent_trial_max_attempts, settings.rate_limit.agent_trial_window_seconds),
    scope="agent-trial",
    identifier=user_path_identity,
    emit_headers=True,
)

# Workflows (plan 38) — per user, after auth (+ CSRF on mutations). Four
# buckets so browsing history never eats into starting runs, and the builder's
# live validation never blocks a save.
workflow_read_rate_limit = rate_limit(
    (settings.rate_limit.workflow_read_max_attempts, settings.rate_limit.workflow_read_window_seconds),
    scope="workflow-read",
    identifier=user_path_identity,
    emit_headers=True,
)

workflow_mutate_rate_limit = rate_limit(
    (settings.rate_limit.workflow_mutate_max_attempts, settings.rate_limit.workflow_mutate_window_seconds),
    scope="workflow-mutate",
    identifier=user_path_identity,
    emit_headers=True,
)

# The builder's node catalog and live validation have no {user_id} in their
# path, so they key on the verified session instead.
workflow_builder_rate_limit = rate_limit(
    (settings.rate_limit.workflow_builder_max_attempts, settings.rate_limit.workflow_builder_window_seconds),
    scope="workflow-builder",
    identifier=verified_identity,
    emit_headers=True,
)

# Starting or resuming a run: each spends model calls on the user's behalf.
workflow_run_rate_limit = rate_limit(
    (settings.rate_limit.workflow_run_max_attempts, settings.rate_limit.workflow_run_window_seconds),
    scope="workflow-run",
    identifier=user_path_identity,
    emit_headers=True,
)

export_token_rate_limit = rate_limit(
    (settings.rate_limit.export_token_max_attempts, settings.rate_limit.export_token_window_seconds),
    scope="export-token",
    identifier=user_path_identity,
    emit_headers=True,
)

# Requesting / cancelling an account deletion (plan 32) — per user, after auth.
account_deletion_rate_limit = rate_limit(
    (settings.rate_limit.account_deletion_max_attempts, settings.rate_limit.account_deletion_window_seconds),
    scope="account-deletion",
    identifier=user_path_identity,
    emit_headers=True,
)

# The composer's slash-command menu (plan 35) — per user, after auth.
commands_rate_limit = rate_limit(
    (settings.rate_limit.commands_max_attempts, settings.rate_limit.commands_window_seconds),
    scope="commands",
    identifier=user_path_identity,
    emit_headers=True,
)

# Edit profile — per user, after auth + CSRF.
profile_update_rate_limit = rate_limit(
    (settings.rate_limit.profile_update_max_attempts, settings.rate_limit.profile_update_window_seconds),
    scope="profile-update",
    identifier=user_path_identity,
    emit_headers=True,
)

message_post_rate_limit = rate_limit(
    (settings.rate_limit.message_post_max_attempts, settings.rate_limit.message_post_window_seconds),
    scope="message-post",
    identifier=user_path_identity,
    emit_headers=True,
)

# Every Usage-tab read (plan 33) — per user, after auth.
usage_analytics_rate_limit = rate_limit(
    (settings.rate_limit.usage_analytics_max_attempts, settings.rate_limit.usage_analytics_window_seconds),
    scope="usage-analytics",
    identifier=user_path_identity,
    emit_headers=True,
)

# The Artifacts page's file listing (plan 44) — per user, after auth.
files_list_rate_limit = rate_limit(
    (settings.rate_limit.files_list_max_attempts, settings.rate_limit.files_list_window_seconds),
    scope="files-list",
    identifier=user_path_identity,
    emit_headers=True,
)

# Compacting a conversation, or undoing it (plan 34) — per user, after auth.
compaction_rate_limit = rate_limit(
    (settings.rate_limit.compaction_max_attempts, settings.rate_limit.compaction_window_seconds),
    scope="compaction",
    identifier=user_path_identity,
    emit_headers=True,
)

suggestions_rate_limit = rate_limit(
    (settings.rate_limit.suggestions_max_attempts, settings.rate_limit.suggestions_window_seconds),
    scope="suggestions",
    identifier=user_path_identity,
    emit_headers=True,
)

# ``/rename`` with no text: a title written by the user's main model — per
# user, after auth + CSRF, like the suggestions it shares the model cost with.
title_generate_rate_limit = _per_user("title_generate", "title-generate")
# The recap of an old conversation: a question answered by the user's main model, one call each.
side_question_rate_limit = _per_user("side_question", "side-question")
# Opening a user's MCP sessions ahead of a run (voice mode starting, a
# conversation opening): each opens their stored credentials, so it is bounded.
mcp_warm_rate_limit = _per_user("mcp_warm", "mcp-warm")

# Background tasks (plan 41) — per user, after auth (+ CSRF on mutations).
# Reading the tree is cheap and frequent (every conversation open); stopping a
# task, answering its approval or cancelling the queued message is not.
task_read_rate_limit = rate_limit(
    (settings.rate_limit.task_read_max_attempts, settings.rate_limit.task_read_window_seconds),
    scope="task-read",
    identifier=user_path_identity,
    emit_headers=True,
)

task_mutate_rate_limit = rate_limit(
    (settings.rate_limit.task_mutate_max_attempts, settings.rate_limit.task_mutate_window_seconds),
    scope="task-mutate",
    identifier=user_path_identity,
    emit_headers=True,
)

# A conversation's citation sources (plan 42) — per user, after auth. Each read
# proxies one agents-service call; its own scope so it never eats task reads.
sources_read_rate_limit = rate_limit(
    (settings.rate_limit.sources_read_max_attempts, settings.rate_limit.sources_read_window_seconds),
    scope="sources-read",
    identifier=user_path_identity,
    emit_headers=True,
)

# A conversation's canvas documents (plan 44) — per user, after auth (+ CSRF
# on the save). Reads are frequent (opening, switching, the history); a save
# writes a version, so it gets the tighter window.
document_read_rate_limit = rate_limit(
    (settings.rate_limit.document_read_max_attempts, settings.rate_limit.document_read_window_seconds),
    scope="document-read",
    identifier=user_path_identity,
    emit_headers=True,
)

document_save_rate_limit = rate_limit(
    (settings.rate_limit.document_save_max_attempts, settings.rate_limit.document_save_window_seconds),
    scope="document-save",
    identifier=user_path_identity,
    emit_headers=True,
)

# Plan 44 Phase 4.4 — comment writes on a canvas document, per user, after
# auth + CSRF. Its own bucket so a burst of replies never eats the saves.
document_comment_rate_limit = rate_limit(
    (settings.rate_limit.document_comment_max_attempts, settings.rate_limit.document_comment_window_seconds),
    scope="document-comment",
    identifier=user_path_identity,
    emit_headers=True,
)

# Plan 44 Phase 4.6 — saving or dropping the pending suggestions on a canvas
# document (Suggesting mode), per user, after auth + CSRF. Its own bucket so
# an accept (a version save, then a suggestion write) never doubles up on the
# save bucket; reading the set counts as a document read.
document_suggestion_rate_limit = rate_limit(
    (settings.rate_limit.document_suggestion_max_attempts, settings.rate_limit.document_suggestion_window_seconds),
    scope="document-suggestion",
    identifier=user_path_identity,
    emit_headers=True,
)

# Plan 44 Phase 4.5 — per user, after auth. An export runs pandoc / LibreOffice
# in the sandbox box, so the tightest window; an Office PDF preview runs it
# only on a cache miss, so a roomier one.
document_export_rate_limit = rate_limit(
    (settings.rate_limit.document_export_max_attempts, settings.rate_limit.document_export_window_seconds),
    scope="document-export",
    identifier=user_path_identity,
    emit_headers=True,
)

office_preview_rate_limit = rate_limit(
    (settings.rate_limit.office_preview_max_attempts, settings.rate_limit.office_preview_window_seconds),
    scope="office-preview",
    identifier=user_path_identity,
    emit_headers=True,
)

# Artifacts-page thumbnails — per user, after auth. Its own bucket: a grid of
# photos decoding on the server must never eat the file listing's budget.
thumbnail_rate_limit = rate_limit(
    (settings.rate_limit.thumbnail_max_attempts, settings.rate_limit.thumbnail_window_seconds),
    scope="attachment-thumbnail",
    identifier=user_path_identity,
    emit_headers=True,
)

# Site icons for the source chips (plan 42) — per user, after auth. An answer
# can show dozens at once, so a roomier budget; most are served from Redis.
favicon_rate_limit = rate_limit(
    (settings.rate_limit.favicon_max_attempts, settings.rate_limit.favicon_window_seconds),
    scope="favicon",
    identifier=user_path_identity,
    emit_headers=True,
)

# Remote images in answers — per user, after auth. Fewer than icons: each miss
# is a real fetch through the egress proxy.
remote_image_rate_limit = rate_limit(
    (settings.rate_limit.remote_image_max_attempts, settings.rate_limit.remote_image_window_seconds),
    scope="remote_image",
    identifier=user_path_identity,
    emit_headers=True,
)

refresh_rate_limit = rate_limit(
    (settings.rate_limit.refresh_max_attempts, settings.rate_limit.refresh_window_seconds),
    scope="auth-refresh",
    identifier=ip_identity,
    emit_headers=True,
)


# Opening a live stream (a run, a conversation channel, a task drill-down —
# SSE): a per-user connect budget, so a reconnect storm is capped.
stream_connect_rate_limit = rate_limit(
    (settings.rate_limit.stream_connect_max_attempts, settings.rate_limit.stream_connect_window_seconds),
    scope="stream-connect",
    identifier=user_path_identity,
    emit_headers=True,
)

# Plugins → MCP servers (plan 46 §6): per user, except the two public OAuth
# routes (the provider's redirect and our client metadata document), which
# carry no session to key on and are counted per client IP.
mcp_read_rate_limit = rate_limit(
    (settings.rate_limit.mcp_read_max_attempts, settings.rate_limit.mcp_read_window_seconds),
    scope="mcp-read",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_add_rate_limit = rate_limit(
    (settings.rate_limit.mcp_add_max_attempts, settings.rate_limit.mcp_add_window_seconds),
    scope="mcp-add",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_update_rate_limit = rate_limit(
    (settings.rate_limit.mcp_update_max_attempts, settings.rate_limit.mcp_update_window_seconds),
    scope="mcp-update",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_remove_rate_limit = rate_limit(
    (settings.rate_limit.mcp_remove_max_attempts, settings.rate_limit.mcp_remove_window_seconds),
    scope="mcp-remove",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_test_rate_limit = rate_limit(
    (settings.rate_limit.mcp_test_max_attempts, settings.rate_limit.mcp_test_window_seconds),
    scope="mcp-test",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_test_hourly_rate_limit = rate_limit(
    (settings.rate_limit.mcp_test_hourly_max_attempts, 3600),
    scope="mcp-test-hour",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_preview_rate_limit = rate_limit(
    (settings.rate_limit.mcp_preview_max_attempts, settings.rate_limit.mcp_preview_window_seconds),
    scope="mcp-preview",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_apply_rate_limit = rate_limit(
    (settings.rate_limit.mcp_apply_max_attempts, settings.rate_limit.mcp_apply_window_seconds),
    scope="mcp-apply",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_oauth_start_rate_limit = rate_limit(
    (settings.rate_limit.mcp_oauth_start_max_attempts, settings.rate_limit.mcp_oauth_start_window_seconds),
    scope="mcp-oauth-start",
    identifier=user_path_identity,
    emit_headers=True,
)

mcp_oauth_callback_rate_limit = rate_limit(
    (settings.rate_limit.mcp_oauth_callback_max_attempts, settings.rate_limit.mcp_oauth_callback_window_seconds),
    scope="mcp-oauth-callback",
    identifier=ip_identity,
    emit_headers=True,
)

mcp_client_metadata_rate_limit = rate_limit(
    (settings.rate_limit.mcp_client_metadata_max_attempts, settings.rate_limit.mcp_client_metadata_window_seconds),
    scope="mcp-client-metadata",
    identifier=ip_identity,
    emit_headers=True,
)


# Settings → Providers and the per-agent model choice (plan 47 §5): per
# user, each limit an endpoint parameter after the auth (and CSRF) checks.
provider_read_rate_limit = _per_user("provider_read", "provider-read")
provider_key_rate_limit = _per_user("provider_key", "provider-key")
provider_test_rate_limit = _per_user("provider_test", "provider-test")
provider_toggle_rate_limit = _per_user("provider_toggle", "provider-toggle")
provider_remove_rate_limit = _per_user("provider_remove", "provider-remove")
model_slots_read_rate_limit = _per_user("model_slots_read", "model-slots-read")
model_slots_write_rate_limit = _per_user("model_slots_write", "model-slots-write")

# The "Get started" checklist: per user, read on every app load, written once
# per finished lesson.
onboarding_read_rate_limit = _per_user("onboarding_read", "onboarding-read")
onboarding_write_rate_limit = _per_user("onboarding_write", "onboarding-write")

# The interface language (plan 54): read once per app load, written when the
# user picks one.
ui_language_read_rate_limit = _per_user("ui_language_read", "ui-language-read")
ui_language_write_rate_limit = _per_user("ui_language_write", "ui-language-write")

# The sidebar's groups: read with the conversation list, written by a drag or a menu.
conversation_groups_read_rate_limit = _per_user("conversation_groups_read", "conversation-groups-read")
conversation_groups_write_rate_limit = _per_user("conversation_groups_write", "conversation-groups-write")

# Notifications: the switch, and the address the app gives its phone.
notifications_read_rate_limit = _per_user("notifications_read", "notifications-read")
notifications_write_rate_limit = _per_user("notifications_write", "notifications-write")
# A few requests for each chat that is opened or says something new on the screen.
notifications_seen_rate_limit = _per_user("notifications_seen", "notifications-seen")

# The mobile app asks whether it is too old, signed in or not.
app_release_rate_limit = rate_limit(
    (settings.rate_limit.app_release_max_attempts, settings.rate_limit.app_release_window_seconds),
    scope="app-release",
    identifier=ip_identity,
    emit_headers=True,
)
# Reporting a problem with the product.
problem_report_rate_limit = _per_user("problem_report", "problem-report")

# Live pages: opening one and its ZIP, per user after auth; the files an open
# page loads have no session, so they key on the token. That one is silent: its
# responses go to the page, which has no use for the headers.
page_open_rate_limit = _per_user("page_open", "page-open")
page_zip_rate_limit = _per_user("page_zip", "page-zip")
page_live_rate_limit = rate_limit(
    (settings.rate_limit.page_live_max_attempts, settings.rate_limit.page_live_window_seconds),
    scope="page-live",
    identifier=live_page_identity,
    emit_headers=False,
)
