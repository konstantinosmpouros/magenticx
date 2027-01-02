"""What a data export contains, column by column.

Allowlists, not ``SELECT *``: a column added to any of these tables later is
not exported until someone adds it here, so a future secret can never ship in
an export by accident.
"""
from __future__ import annotations

from core.database import (
    AttachmentTable,
    ConversationGroupTable,
    ConversationGroupWorkflowTable,
    ConversationReportTable,
    ConversationShareTable,
    ConversationTable,
    ConversationTaskTable,
    MessageTable,
    MessageUsageTable,
    ProblemReportTable,
    ScheduledTaskRunTable,
    ScheduledTaskTable,
    ScheduleFireTable,
    ToolUsageTable,
    ConnectorActivityTable,
    UserAgentModelOverrideTable,
    UserAgentToolPrefTable,
    UserMcpServerTable,
    UserPreferencesTable,
    UserTable,
    WorkflowRunEventTable,
    WorkflowRunTable,
    WorkflowScheduleTable,
    WorkflowTriggerTable,
)
from core.database.models import UserIdentityTable, UserSessionTable

# Allowlists, not SELECT *: a column added to any of these tables later is NOT
# exported until someone adds it here — so a future secret can never ship in an
# export by accident.
_PROFILE = (
    UserTable.id, UserTable.username, UserTable.email, UserTable.display_name, UserTable.preferred_name,
    UserTable.full_name, UserTable.department, UserTable.role_title, UserTable.interests,
    UserTable.avatar_url, UserTable.avatar_updated_at, UserTable.created_at, UserTable.last_login_at,
    UserTable.time_zone, UserTable.locale, UserTable.last_client,
)
_PREFERENCES = (
    UserPreferencesTable.suggestions_enabled, UserPreferencesTable.show_message_token_usage,
    UserPreferencesTable.search_past_convs, UserPreferencesTable.use_memory,
    UserPreferencesTable.personality, UserPreferencesTable.custom_instructions,
    UserPreferencesTable.voice_mode_voice,
    UserPreferencesTable.onboarding, UserPreferencesTable.ui_language,
    UserPreferencesTable.auto_archive_months,
    UserPreferencesTable.updated_at,
)
_TOOL_PREFS = (
    UserAgentToolPrefTable.id, UserAgentToolPrefTable.agent_slug, UserAgentToolPrefTable.tool_key,
    UserAgentToolPrefTable.state, UserAgentToolPrefTable.requires_approval,
    UserAgentToolPrefTable.updated_at,
)
# Plan 46: the registry row without anything secret (no header value, no
# token, no OAuth settings): what the server is, where, how it signs in, and
# the names of its tools.
_MCP_SERVERS = (
    UserMcpServerTable.server_id, UserMcpServerTable.kind, UserMcpServerTable.catalogue_id,
    UserMcpServerTable.display_name, UserMcpServerTable.url, UserMcpServerTable.auth_type,
    UserMcpServerTable.auth_header, UserMcpServerTable.enabled, UserMcpServerTable.trusted,
    UserMcpServerTable.web_search,
    UserMcpServerTable.installed_at, UserMcpServerTable.tools_snapshot,
)
_CONVERSATIONS = (
    ConversationTable.id, ConversationTable.agent_id, ConversationTable.agent_name,
    ConversationTable.title, ConversationTable.is_private, ConversationTable.is_archived,
    ConversationTable.archived_at, ConversationTable.group_id, ConversationTable.forked_parent_id,
    ConversationTable.forked_message_id, ConversationTable.nested_parent_id,
    ConversationTable.nested_message_id, ConversationTable.started_by_message_id,
    ConversationTable.scheduled_task_id,
    ConversationTable.active_assistant_message_id,
    ConversationTable.created_at, ConversationTable.updated_at, ConversationTable.last_message_at,
)
# The sidebar's groups: a conversation names its own (`group_id`), the workflows are listed apart.
_CONVERSATION_GROUPS = (
    ConversationGroupTable.id, ConversationGroupTable.name, ConversationGroupTable.position,
    ConversationGroupTable.created_at, ConversationGroupTable.updated_at,
)
_GROUPED_WORKFLOWS = (
    ConversationGroupWorkflowTable.workflow_id, ConversationGroupWorkflowTable.group_id,
    ConversationGroupWorkflowTable.created_at,
)
_MESSAGES = (
    MessageTable.id, MessageTable.conversation_id, MessageTable.parent_message_id,
    MessageTable.sender, MessageTable.content, MessageTable.agent_name, MessageTable.liked,
    MessageTable.reasoning_steps, MessageTable.reasoning_time_seconds,
    MessageTable.input_tokens, MessageTable.output_tokens, MessageTable.cached_input_tokens,
    MessageTable.reasoning_tokens, MessageTable.model_latency_ms, MessageTable.context_tokens,
    MessageTable.context_window, MessageTable.model_name, MessageTable.model_calls,
    MessageTable.tool_calls, MessageTable.compaction, MessageTable.recap, MessageTable.command, MessageTable.effort,
    # Plan 44 4.3: the canvas passage a user message asked the agent to change.
    MessageTable.canvas_edit,
    # The live page a user message was about, and what they picked in it.
    MessageTable.page_ask,
    MessageTable.is_error, MessageTable.error_message, MessageTable.scheduled_task_id,
    MessageTable.created_at,
    # Plan 41: cost, truncation and speed of the answer.
    MessageTable.cost_micros, MessageTable.unpriced_calls, MessageTable.truncated_calls,
    MessageTable.first_token_ms, MessageTable.ttft_ms, MessageTable.ttft_calls, MessageTable.gen_ms,
    MessageTable.gen_output_tokens,
    # Plan 41: a background task's notice row and what it reported.
    MessageTable.kind, MessageTable.task_notice,
)
# Background sub-agent tasks (plan 41): the mirror of each task, without its
# event log (as messages are exported without theirs) — what it was asked,
# by which answer, how it ended and what it spent.
_CONVERSATION_TASKS = (
    ConversationTaskTable.task_id, ConversationTaskTable.conversation_id,
    ConversationTaskTable.parent_task_id, ConversationTaskTable.spawned_by_message_id,
    ConversationTaskTable.depth, ConversationTaskTable.name, ConversationTaskTable.subagent_path,
    ConversationTaskTable.description, ConversationTaskTable.model, ConversationTaskTable.status,
    ConversationTaskTable.result_preview, ConversationTaskTable.error, ConversationTaskTable.usage,
    ConversationTaskTable.started_at, ConversationTaskTable.settled_at,
)
# Where each answer's tokens went (plan 33): main agent vs each sub-agent, by model.
_MESSAGE_USAGE = (
    MessageUsageTable.id, MessageUsageTable.message_id, MessageUsageTable.conversation_id,
    MessageUsageTable.main_agent_name, MessageUsageTable.scope, MessageUsageTable.agent_name,
    MessageUsageTable.model_name, MessageUsageTable.calls, MessageUsageTable.input_tokens,
    MessageUsageTable.cached_input_tokens, MessageUsageTable.output_tokens,
    MessageUsageTable.reasoning_tokens, MessageUsageTable.model_latency_ms,
    MessageUsageTable.cost_micros, MessageUsageTable.unpriced_calls, MessageUsageTable.truncated_calls,
    MessageUsageTable.ttft_ms, MessageUsageTable.ttft_calls, MessageUsageTable.gen_ms,
    MessageUsageTable.gen_output_tokens, MessageUsageTable.created_at,
)
# What each answer's tools took (plan 41) — counts and sizes only; tool
# arguments and output are never stored, so never exported.
_TOOL_USAGE = (
    ToolUsageTable.id, ToolUsageTable.message_id, ToolUsageTable.conversation_id,
    ToolUsageTable.main_agent_name, ToolUsageTable.scope, ToolUsageTable.agent_name,
    ToolUsageTable.tool_name, ToolUsageTable.calls, ToolUsageTable.errors, ToolUsageTable.duration_ms,
    ToolUsageTable.output_chars, ToolUsageTable.created_at,
)
# What the agents did with each connector: the tool and how often, never what it sent or read.
_CONNECTOR_ACTIVITY = (
    ConnectorActivityTable.id, ConnectorActivityTable.conversation_id, ConnectorActivityTable.server_id,
    ConnectorActivityTable.tool, ConnectorActivityTable.calls, ConnectorActivityTable.errors,
    ConnectorActivityTable.created_at,
)
_ATTACHMENTS = (
    AttachmentTable.id, AttachmentTable.message_id, MessageTable.conversation_id,
    AttachmentTable.file_name, AttachmentTable.mime_type, AttachmentTable.size_bytes,
    AttachmentTable.origin, AttachmentTable.title, AttachmentTable.summary,
    # Where a saved remote image (origin "remote_image") was fetched from.
    AttachmentTable.source_url,
    AttachmentTable.created_at, AttachmentTable.blob_id,
)
_REPORTS = (
    ConversationReportTable.id, ConversationReportTable.conversation_id,
    ConversationReportTable.message_id, ConversationReportTable.reason,
    ConversationReportTable.details, ConversationReportTable.status,
    ConversationReportTable.created_at,
)
# Problems with the product they reported. The picture is a file of its own.
_PROBLEM_REPORTS = (
    ProblemReportTable.id, ProblemReportTable.words, ProblemReportTable.source, ProblemReportTable.version,
    ProblemReportTable.device, ProblemReportTable.created_at,
    ProblemReportTable.picture_mime,
)
# Shares are listed so the user knows what they shared — never the link token
# (anyone holding the file could open the conversation) nor the snapshot copy.
_SHARES = (
    ConversationShareTable.id, ConversationShareTable.conversation_id,
    ConversationShareTable.title, ConversationShareTable.is_active,
    ConversationShareTable.revoked_at, ConversationShareTable.expires_at,
    ConversationShareTable.created_at,
)
_TASKS = (
    ScheduledTaskTable.id, ScheduledTaskTable.agent_name, ScheduledTaskTable.agent_slug,
    ScheduledTaskTable.conversation_id, ScheduledTaskTable.title, ScheduledTaskTable.prompt,
    ScheduledTaskTable.target_mode,
    ScheduledTaskTable.schedule_kind, ScheduledTaskTable.schedule_spec,
    ScheduledTaskTable.timezone, ScheduledTaskTable.status, ScheduledTaskTable.next_run_at,
    ScheduledTaskTable.last_run_at, ScheduledTaskTable.last_run_status,
    ScheduledTaskTable.run_count, ScheduledTaskTable.max_runs, ScheduledTaskTable.expires_at,
    ScheduledTaskTable.created_at,
)
# Each task's history: every fire and every "Run now", with the answer it made.
_TASK_RUNS = (
    ScheduledTaskRunTable.id, ScheduledTaskRunTable.task_id, ScheduledTaskRunTable.message_id,
    ScheduledTaskRunTable.by_hand, ScheduledTaskRunTable.outcome, ScheduledTaskRunTable.error,
    ScheduledTaskRunTable.created_at,
)
# The scheduler's firing ledger: when each schedule slot fired and how it went
# (kind is "task" or "workflow"; schedule_id is the task or workflow id).
_SCHEDULE_FIRES = (
    ScheduleFireTable.id, ScheduleFireTable.kind, ScheduleFireTable.schedule_id,
    ScheduleFireTable.scheduled_for, ScheduleFireTable.status, ScheduleFireTable.attempts,
    ScheduleFireTable.claimed_at, ScheduleFireTable.started_at, ScheduleFireTable.finished_at,
    ScheduleFireTable.run_id, ScheduleFireTable.error,
)

# Workflow runs (plan 38). The thread id is the engine's internal handle, not
# the user's data.
_WORKFLOW_RUNS = (
    WorkflowRunTable.id, WorkflowRunTable.workflow_id, WorkflowRunTable.workflow_name,
    WorkflowRunTable.version_no, WorkflowRunTable.trigger_kind, WorkflowRunTable.status,
    WorkflowRunTable.inputs, WorkflowRunTable.error, WorkflowRunTable.event_count,
    WorkflowRunTable.started_at, WorkflowRunTable.finished_at, WorkflowRunTable.created_at,
    WorkflowRunTable.triggered_by_run_id,
)
# Workflow schedules (plan 38 §3.9): the bridge's copy of each workflow's
# trigger.schedule node, with its run state.
_WORKFLOW_SCHEDULES = (
    WorkflowScheduleTable.workflow_id, WorkflowScheduleTable.node_id,
    WorkflowScheduleTable.schedule_kind, WorkflowScheduleTable.schedule_spec,
    WorkflowScheduleTable.timezone, WorkflowScheduleTable.inputs, WorkflowScheduleTable.status,
    WorkflowScheduleTable.next_run_at, WorkflowScheduleTable.last_run_at,
    WorkflowScheduleTable.last_run_id, WorkflowScheduleTable.last_run_status,
    WorkflowScheduleTable.run_count, WorkflowScheduleTable.missed, WorkflowScheduleTable.created_at,
    WorkflowScheduleTable.updated_at,
)
# Workflow triggers (plan 50 R9): the bridge's copy of each workflow's
# trigger.workflow node.
_WORKFLOW_TRIGGERS = (
    WorkflowTriggerTable.workflow_id, WorkflowTriggerTable.node_id, WorkflowTriggerTable.source_workflow_id,
    WorkflowTriggerTable.on, WorkflowTriggerTable.enabled, WorkflowTriggerTable.created_at,
    WorkflowTriggerTable.updated_at,
)
_WORKFLOW_RUN_EVENTS = (
    WorkflowRunEventTable.run_id, WorkflowRunEventTable.seq, WorkflowRunEventTable.type,
    WorkflowRunEventTable.node_id, WorkflowRunEventTable.execution_id,
    WorkflowRunEventTable.parent_execution_id, WorkflowRunEventTable.payload,
    WorkflowRunEventTable.created_at,
)

#: The other sign-in methods linked to the account: which IdP, its email, when
#: linked and last used. The issuer and subject are the IdP's identifiers for
#: the person, not secrets, but they mean nothing to them and stay out.
_SIGN_IN_METHODS = (
    UserIdentityTable.id, UserIdentityTable.provider, UserIdentityTable.email,
    UserIdentityTable.created_at, UserIdentityTable.last_used_at,
)

#: The devices the account is signed in on. The session id stays out.
_DEVICES = (
    UserSessionTable.id, UserSessionTable.kind, UserSessionTable.device, UserSessionTable.system,
    UserSessionTable.browser, UserSessionTable.created_at, UserSessionTable.last_seen_at,
)

#: The per-agent model choices (plan 47): which model the user runs each slot on.
_MODEL_OVERRIDES = (
    UserAgentModelOverrideTable.agent_slug, UserAgentModelOverrideTable.slot,
    UserAgentModelOverrideTable.model_spec, UserAgentModelOverrideTable.updated_at,
)

