from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from harness.sources.extractors import MAX_SOURCES_PER_RESULT
from harness.sources.model import Source


# Custom event names/constants for AG-UI
HITL_INTERRUPT_EVENT_TYPE = "HITL_INTERRUPT"
PLAN_SNAPSHOT_EVENT_TYPE = "PLAN_SNAPSHOT"
TOKEN_USAGE_EVENT_TYPE = "TOKEN_USAGE"  # nosec B105
TOOL_USAGE_EVENT_TYPE = "TOOL_USAGE"
#: The citable pages one tool call returned (plan 42).
SOURCES_EVENT_TYPE = "SOURCES"
CHECKPOINT_COMMITTED_EVENT_TYPE = "CHECKPOINT_COMMITTED"
PRESENT_ARTIFACT_EVENT_TYPE = "PRESENT_ARTIFACT"
RENDER_CHART_EVENT_TYPE = "RENDER_CHART"
CONTEXT_COMPACTION_EVENT_TYPE = "CONTEXT_COMPACTION"
# Async sub-agents (plan 41 §14.4), inside a run's own stream.
TASK_LAUNCHED_EVENT_TYPE = "TASK_LAUNCHED"
TASK_SETTLED_INLINE_EVENT_TYPE = "TASK_SETTLED_INLINE"
#: A follow-up instruction a background task received (its own event stream only).
TASK_INPUT_EVENT_TYPE = "TASK_INPUT"
#: A message between a task and the agent that started it (plan 56).
TASK_MESSAGE_EVENT_TYPE = "TASK_MESSAGE"
#: A message the user sent while the run worked, read at its next model call.
USER_INTERJECTION_EVENT_TYPE = "USER_INTERJECTION"
#: A piece of a running ``execute`` call's output — live only, never stored.
TOOL_OUTPUT_DELTA_EVENT_TYPE = "TOOL_OUTPUT_DELTA"
#: A call the model is writing of a tool that has an event of its own — live only, never stored.
TOOL_DRAFT_EVENT_TYPE = "TOOL_DRAFT"
#: How much of such a call's arguments is shown while they are written.
TOOL_DRAFT_MAX_CHARS = 4000
#: Card events (plan 50 §3.8): what an agent command's agent shows as one live
#: card in its answer, written by its tools (``harness.agui.cards``). Stored and
#: replayed like every other CUSTOM event.
WORKFLOW_BUILD_EVENT_TYPE = "WORKFLOW_BUILD"
WORKFLOW_DRAFT_EVENT_TYPE = "WORKFLOW_DRAFT"
#: Deep Research's card (plan 06 §3.6): its progress, and the report it closed.
RESEARCH_PROGRESS_EVENT_TYPE = "RESEARCH_PROGRESS"
RESEARCH_REPORT_EVENT_TYPE = "RESEARCH_REPORT"
#: A live page's card: the agent started one, and one of its versions is ready.
PAGE_STARTED_EVENT_TYPE = "PAGE_STARTED"
PAGE_READY_EVENT_TYPE = "PAGE_READY"


# ------------------------------------------------------------------
# HITL Interrupt Event
# ------------------------------------------------------------------
class HITLInterruptEvent(BaseModel):
    """Human-in-the-loop interrupt payload streamed to AG-UI."""
    thread_id: str
    interrupt: Any
    metadata: Optional[Dict[str, Any]] = None


# ------------------------------------------------------------------
# Planning Snapshot Event
# ------------------------------------------------------------------
class PlanItem(BaseModel):
    """Single planning step in a snapshot."""
    content: str
    status: Literal["pending", "in_progress", "completed"]
    metadata: Optional[Dict[str, Any]] = None

class PlanSnapshot(BaseModel):
    """Immutable snapshot of the current plan state."""
    items: List[PlanItem]
    updated_at: Optional[int] = None
    metadata: Optional[Dict[str, Any]] = None


# ------------------------------------------------------------------
# Async sub-agent task events (plan 41)
# ------------------------------------------------------------------
class TaskLaunchedEvent(BaseModel):
    """This run started a background task: ``start_async_task`` returned its id.

    The UI folds it into the "Started task" reference block, linked to the
    task's node in the conversation's task tree. It carries no status: the
    task outlives this run, and its life arrives on the conversation channel.

    ``name`` is the ``subagent_type`` the model asked for and ``description``
    the task it was given — both read off the launching tool call's args.
    ``action`` is ``"update"`` when a message put a finished task back to work:
    the same live card, running again — the name then comes from the tree.
    """
    task_id: str
    name: str
    description: str
    action: Literal["start", "update"] = "start"


class TaskSettledInlineEvent(BaseModel):
    """A task's result was pulled into this busy run instead of waking it.

    deepagents' pull path adds a notification message to the running agent's
    state before its next model call; this event is how the run's timeline
    shows that moment ("Received report from Researcher"). Only settled outcomes
    are announced — a task that paused for approval is not finished.
    ``text`` is the report, of a task that succeeded and wrote one.
    """
    task_id: str
    name: str
    status: Literal["success", "error", "cancelled"]
    text: Optional[str] = None


class TaskMessageEvent(BaseModel):
    """A message reached this run from the agent on the other side of a
    background task (plan 56): its parent, or one of its sub-agents.

    ``task_id`` and ``name`` are always the sub-agent's, ``sender`` says which
    of the two wrote ``text``, and ``needs_reply`` that the sub-agent cannot
    finish without one.
    """
    message_id: str
    task_id: str
    name: str
    sender: Literal["parent", "subagent"]
    text: str
    needs_reply: bool = False


# ------------------------------------------------------------------
# Steering (SSE plan, phase 5)
# ------------------------------------------------------------------
class UserInterjectionEvent(BaseModel):
    """The user's message entered this run between two steps.

    ``harness.middlewares.steering`` adds it to the agent's state before a
    model call; this event is how the run's timeline shows the message at the
    point the agent read it, and — kept in the run's events — after a reload.
    """
    text: str
    #: When the user sent it (ISO 8601), so the timeline can tell how late it was read.
    queued_at: Optional[str] = None


# ------------------------------------------------------------------
# Live tool output
# ------------------------------------------------------------------
class ToolOutputDeltaEvent(BaseModel):
    """A piece of a running tool call's output (today ``execute``'s), for the
    user to watch it work. The model never reads it — it gets the call's one
    final result — and the bridge relays it live but never stores it, since
    the ``TOOL_CALL_RESULT`` that follows replaces it. ``toolCallId`` matches the
    card's ``TOOL_CALL_START`` (camelCase like the AG-UI events).
    """

    model_config = ConfigDict(populate_by_name=True)

    tool_call_id: str = Field(alias="toolCallId")
    stream: Literal["stdout", "stderr"]
    text: str


class ToolDraftEvent(BaseModel):
    """A call as far as the model has written it, for the tools that show an event of
    their own instead of a tool card (``start_async_task``, ``render_chart``): without
    it, starting three sub-agents is a silence until all three are written.

    ``text`` is the arguments' JSON **so far, whole** (not a delta; cut at
    ``TOOL_DRAFT_MAX_CHARS``, so usually not valid JSON yet): each event
    replaces the one before of the same ``tool_call_id``. ``done`` is on the last one:
    the tool's own event follows, or the call will not come. Live only: the
    bridge relays it and never stores it.
    """

    model_config = ConfigDict(populate_by_name=True)

    tool_call_id: str = Field(alias="toolCallId", min_length=1)
    tool: str = Field(min_length=1, max_length=64)
    text: str = Field(max_length=TOOL_DRAFT_MAX_CHARS)
    done: Optional[Literal[True]] = None


# ------------------------------------------------------------------
# Token usage event
# ------------------------------------------------------------------
class TokenUsageEvent(BaseModel):
    """Per-AI-message token usage, pulled from ``AIMessage.usage_metadata``.

    Emitted once per settled AI message (a chat run's agent, or a background
    task's in its own event stream). The bridge sums these across the whole run — message_id lets it dedupe defensively.

    The second group comes from ``UsageMetricsMiddleware``: the model that made
    the call, how long it took, and how full its context window was
    (``context_tokens`` of ``context_window``). Absent for a reply that did not
    pass through the middleware.
    """
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    total_tokens: Optional[int] = None
    input_token_details: Optional[Dict[str, Any]] = None
    output_token_details: Optional[Dict[str, Any]] = None
    message_id: Optional[str] = None
    model: Optional[str] = None
    latency_ms: Optional[int] = None
    context_window: Optional[int] = None
    context_tokens: Optional[int] = None
    # What fills ``context_tokens``, by part — ``[{"part", "tokens"}]`` adding up to
    # it (``harness.middlewares.context_breakdown``).
    context_breakdown: Optional[List[Dict[str, Any]]] = None
    context_percent: Optional[float] = None
    compaction_percent: Optional[float] = None
    # Why the provider ended the call; ``truncated`` when it stopped at the
    # output-token ceiling (the reply is cut off, though nothing failed).
    finish_reason: Optional[str] = None
    truncated: Optional[bool] = None
    # ms from the call's start to its first streamed token; absent when the
    # call did not stream.
    ttft_ms: int | None = None
    # "compaction" for the summary call of an automatic compaction — booked
    # under its own usage scope, never the conversation's context reading.
    purpose: Optional[Literal["compaction"]] = None


# ------------------------------------------------------------------
# Tool usage event
# ------------------------------------------------------------------
class ToolUsageEvent(BaseModel):
    """One settled tool call's metrics — never its arguments or output.

    Deep agents: synthesised by the normalizer right after the call's
    ``TOOL_CALL_RESULT``, from the stamp ``ToolMetricsMiddleware`` put on the
    ToolMessage. LangGraph agents: queued by their run callback, keyed
    ``lg-<run_id>``. ``tool_call_id`` is the bridge's dedupe key.
    """
    tool_call_id: str
    tool_name: str
    duration_ms: int
    status: Literal["ok", "error"]
    output_chars: int
    #: ``server/tool`` of a connector's tool, in the server's own names; absent for every other tool.
    mcp_key: str | None = None


# ------------------------------------------------------------------
# Sources event (plan 42)
# ------------------------------------------------------------------
class SourcesEvent(BaseModel):
    """The citable pages one tool call returned, with the ids the model saw.

    Synthesised by the normalizer right after the call's ``TOOL_CALL_END`` (and
    its ``TOOL_USAGE``), from the stamp ``SourcesMiddleware`` put on the
    ToolMessage; a background task's lands in its own event stream like its
    other events. The UI folds every ``SOURCES`` of the visible branch into the map an
    inline ``[src:ID]`` marker resolves against. Each source is re-validated
    here (``http(s)`` only, capped, no control characters): it is untrusted
    search output on its way to a browser.
    """
    tool_call_id: str
    sources: list[Source] = Field(min_length=1, max_length=MAX_SOURCES_PER_RESULT)


# ------------------------------------------------------------------
# Context compaction event
# ------------------------------------------------------------------
class ContextCompactionEvent(BaseModel):
    """The main agent compacted its context in the middle of a run (plan 34).

    ``started`` arrives with the summary call's first tokens, ``done`` with the
    reply of the model call the compaction ran in front of: ``tokens_after`` is
    that call's provider-reported prompt, ``freed`` the summarizer's estimate of
    what it took out, ``tokens_before`` their sum. A manual compaction never
    streams — it is recorded on the answer it follows.
    """
    phase: Literal["started", "done"]
    trigger: Literal["auto"] = "auto"
    tokens_before: Optional[int] = None
    tokens_after: Optional[int] = None
    freed: Optional[int] = None
    window: Optional[int] = None
    summarized_messages: Optional[int] = None
    kept_messages: Optional[int] = None


# ------------------------------------------------------------------
# Checkpoint-committed event
# ------------------------------------------------------------------
class CheckpointCommittedEvent(BaseModel):
    """Terminal marker carrying the durable checkpoint head this run produced.

    Emitted once at the end of a /stream or /resume leg so the bridge can
    persist ``(thread_id, checkpoint_id)`` on the assistant message — the next
    turn resumes from this head and edit/retry fork from it. Rides the normal
    SSE pipe and lands in ``raw_events`` so it survives reconnection.
    """
    thread_id: str
    checkpoint_id: Optional[str] = None


# ------------------------------------------------------------------
# Present-artifact event
# ------------------------------------------------------------------
class PresentArtifactEvent(BaseModel):
    """A user-facing deliverable the agent has explicitly designated.

    Emitted when the orchestrator calls the ``present_artifact`` tool to hand a
    finished document to the user — the ONE intentional act that promotes a file
    out of the agent's scratch/helper docs into something the user sees. Carries
    display metadata only; the bytes stay on the agents-service volume until the
    bridge reads them back by ``path`` at run finalize and persists them as a
    generated attachment. Rides the normal SSE pipe and lands in ``raw_events``
    so the artifact card survives reconnection.
    """
    artifact_id: str
    path: str
    filename: str
    title: str
    summary: Optional[str] = None
    mime: Optional[str] = None
    status: Literal["ready"] = "ready"


# ------------------------------------------------------------------
# Render-chart event
# ------------------------------------------------------------------
class ChartSeries(BaseModel):
    """One plotted measure: the row field it reads and its legend label.

    ``type`` and ``axis`` are only populated for a ``composed`` chart, where
    each series draws itself and may be measured against a second y-axis. Every
    other chart type omits them — the top-level ``type`` decides the shape.
    """
    key: str
    label: str
    type: Optional[Literal["bar", "line", "area"]] = None
    axis: Optional[Literal["left", "right"]] = None


class RenderChartEvent(BaseModel):
    """A chart the agent chose to draw, folded into the run's timeline.

    Emitted when the orchestrator calls the ``render_chart`` tool. Unlike
    ``PresentArtifactEvent`` this carries the payload itself, not a pointer:
    a chart has no bytes on disk, so the event IS the chart. It lands in
    ``raw_events``, which means the UI's timeline reducer rebuilds the chart
    block at the log position it fired — surviving reload and reconnection
    without a table or a blob behind it.

    ``data`` rows are projected down to exactly ``x_key`` + the series keys
    before emission (see ``harness.tools.charts.normalize_chart_payload``), so
    nothing the model put in a row beyond what the chart plots reaches the wire.
    Colors are absent by design — the UI assigns them from the viewer's theme.
    """
    chart_id: str
    type: Literal["bar", "line", "area", "pie", "radar", "radial", "scatter", "composed"]
    title: str
    subtitle: Optional[str] = None
    # A category label for every type except ``scatter``, where it names a
    # numeric field — the one place the two data shapes differ.
    x_key: str
    series: List[ChartSeries]
    data: List[Dict[str, Any]]
    # Presentation modifiers, already reconciled against ``type`` by
    # ``normalize_chart_payload`` — an inapplicable flag arrives as False.
    stacked: bool = False
    horizontal: bool = False
    show_values: bool = False


# ------------------------------------------------------------------
# Card events: the card of a workflow an agent builds (plan 50 R10)
# ------------------------------------------------------------------
#: The most log lines, graph nodes/edges, issues and assumptions one event carries.
MAX_CARD_LOG_CHARS = 300
MAX_CARD_ISSUES = 50
MAX_CARD_ASSUMPTIONS = 10
MAX_CARD_ASSUMPTION_CHARS = 300
MAX_CARD_NEEDS = 10


class _CardModel(BaseModel):
    """camelCase on the wire like the AG-UI events; unknown fields refused."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")


class BuildLogLine(_CardModel):
    """One line of the build's log: when (epoch ms) and what happened, in plain words."""

    ts: int
    text: str = Field(min_length=1, max_length=MAX_CARD_LOG_CHARS)


class BuildStepUses(_CardModel):
    """What a step works with, as far as it is known: when it starts, its tool, its model or the host it
    reads. Never who it sends something to, nor anything else of its settings."""

    cron: Optional[str] = Field(default=None, max_length=128)
    every_seconds: Optional[int] = Field(default=None, alias="everySeconds", ge=1)
    run_at: Optional[str] = Field(default=None, alias="runAt", max_length=128)
    #: The tool's full name, its connector's prefix included.
    tool: Optional[str] = Field(default=None, max_length=128)
    model: Optional[str] = Field(default=None, max_length=128)
    host: Optional[str] = Field(default=None, max_length=128)


class BuildGraphNode(_CardModel):
    """A step of the draft as the card's mini graph draws it."""

    id: str = Field(max_length=64)
    kind: str = Field(max_length=64)
    label: str = Field(default="", max_length=120)
    uses: Optional[BuildStepUses] = None


class BuildGraphEdge(_CardModel):
    """A connection of the mini graph (``branch`` names a branch handle)."""

    source: str = Field(max_length=64)
    target: str = Field(max_length=64)
    branch: Optional[str] = Field(default=None, max_length=32)


class BuildGraph(_CardModel):
    """The draft's shape: steps, what each works with, and connections, never their config."""

    nodes: List[BuildGraphNode] = Field(default_factory=list, max_length=50)
    edges: List[BuildGraphEdge] = Field(default_factory=list, max_length=200)


class StepTest(_CardModel):
    """The agent's test of one step of the workflow it builds: it began, or how it went."""

    step_id: str = Field(alias="stepId", max_length=64)
    status: Literal["running", "passed", "failed"]


class WorkflowBuildEvent(_CardModel):
    """The build card's progress (``WORKFLOW_BUILD``).

    Sent at every step of a build: the stage, the newest log line, the draft's
    shape when it changed (``graph`` absent = unchanged) and a 0-1 progress.
    ``workflowId`` is null until the draft row exists (the first patch).
    ``existing`` is true when it changes a workflow the user already saved. That
    one stays as it is until they approve. ``approving`` is the wait for that.
    ``test`` is there when a step's test began or ended; a later one of the same
    step replaces it.
    """

    #: The run id, or ``<run id>:2`` for the answer's second build: one card each.
    build_id: str = Field(alias="buildId", max_length=64)
    workflow_id: Optional[str] = Field(default=None, alias="workflowId", max_length=64)
    stage: Literal["asking", "planning", "building", "checking", "approving", "done", "failed"]
    log: Optional[BuildLogLine] = None
    graph: Optional[BuildGraph] = None
    progress: float = Field(ge=0.0, le=1.0)
    existing: Optional[bool] = None
    test: Optional[StepTest] = None


class WorkflowIssue(_CardModel):
    """One strict-validation issue of the draft (the shape the builder's issues pill reads)."""

    node_id: Optional[str] = Field(default=None, alias="nodeId", max_length=64)
    path: str = Field(default="", max_length=300)
    message: str = Field(max_length=500)
    severity: Literal["error", "warning"] = "error"


class WorkflowDraftEvent(_CardModel):
    """The workflow as the user is asked to approve it, and what came of it (``WORKFLOW_DRAFT``).

    One per change of ``approval``; each replaces the one before of its ``buildId``:

    * ``waiting``: the user is being asked; nothing is saved.
    * ``approved``: it is saved. ``live`` says whether it also runs from now on;
      when it does not, ``needs`` says what only the user can add first.
    * ``declined``: nothing was saved, and no workflow of theirs changed.
    * ``not_asked``: nothing was saved, and the user is not being asked: the
      answer ended before they could be (``status`` ``finished_with_issues``:
      errors left; ``stopped``: a limit), or what they approved could not be saved.

    An event without ``approval`` is from before one approval saved and published:
    its workflow is a draft the user opens, saves and publishes. A build the user
    stopped sends none: the UI reads that from the run's own status.
    """

    build_id: str = Field(alias="buildId", max_length=64)
    workflow_id: str = Field(alias="workflowId", max_length=64)
    name: str = Field(max_length=120)
    steps: int = Field(ge=0)
    issues: List[WorkflowIssue] = Field(default_factory=list, max_length=MAX_CARD_ISSUES)
    assumptions: List[str] = Field(default_factory=list, max_length=MAX_CARD_ASSUMPTIONS)
    summary: str = Field(default="", max_length=2000)
    status: Literal["done", "finished_with_issues", "stopped"]
    #: A workflow the user already saved, changed by this build (see ``WorkflowBuildEvent``).
    existing: Optional[bool] = None
    approval: Optional[Literal["waiting", "approved", "declined", "not_asked"]] = None
    #: With ``approved``: it runs from now on.
    live: Optional[bool] = None
    #: When it runs next by itself (ISO 8601, UTC).
    next_run: Optional[str] = Field(default=None, alias="nextRun", max_length=64)
    #: What only the user can add before it can go live, a sentence each.
    needs: List[str] = Field(default_factory=list, max_length=MAX_CARD_NEEDS)


# ------------------------------------------------------------------
# Card events: Deep Research's research card (plan 06 §3.6)
# ------------------------------------------------------------------
MAX_RESEARCH_PLAN_QUESTIONS = 6
MAX_RESEARCH_OPEN_QUESTIONS = 10
MAX_RESEARCH_PATH_CHARS = 512
MAX_RESEARCH_CITED = 200

#: The card's stages: it exists only from the research's start (the plan started) on.
ResearchStage = Literal["searching", "reading", "writing", "done", "failed"]
#: Research (the standard budget) or Deep research (the larger one), from the run's command.
ResearchMode = Literal["research", "deep"]
ResearchExhaustedBy = Literal["sources", "tool_calls", "time", "tokens"]


class ResearchLogLine(_CardModel):
    """One line of the research's activity log: when (epoch ms), what, and of which kind."""

    ts: int
    text: str = Field(min_length=1, max_length=MAX_CARD_LOG_CHARS)
    kind: Literal["plan", "search", "read", "note", "write", "budget", "error"] = "note"


class ResearchPlanQuestion(_CardModel):
    """One question of the research plan and how far it got."""

    id: str = Field(max_length=16)
    text: str = Field(min_length=1, max_length=200)
    status: Literal["pending", "active", "done", "skipped"] = "pending"


class ResearchPlan(_CardModel):
    """The plan's questions (absent from an event = unchanged) and the user's note on it."""

    questions: List[ResearchPlanQuestion] = Field(default_factory=list, max_length=MAX_RESEARCH_PLAN_QUESTIONS)
    note: Optional[str] = Field(default=None, max_length=500)


class ResearchCounters(_CardModel):
    """What the research spent so far (sources = distinct pages it was shown)."""

    sources: int = Field(ge=0)
    tool_calls: int = Field(alias="toolCalls", ge=0)
    elapsed_s: int = Field(alias="elapsedS", ge=0)
    output_tokens: int = Field(alias="outputTokens", ge=0)


class ResearchLimits(_CardModel):
    """The run's budget, set by the session from its mode (never by the model)."""

    sources: int = Field(ge=1)
    tool_calls: int = Field(alias="toolCalls", ge=1)
    seconds: int = Field(ge=1)
    output_tokens: int = Field(alias="outputTokens", ge=1)


class ResearchSearchSource(_CardModel):
    """Where a research's searches run (plan 06): an MCP server the user added, or the provider's own search."""

    kind: Literal["mcp", "native"]
    name: str = Field(min_length=1, max_length=80)


class ResearchProgressEvent(_CardModel):
    """The research card's progress (``RESEARCH_PROGRESS``).

    Sent from the research's start (the plan started) on — never before: the
    conversation before it has no card — at every stage change, plan change
    and gathering call (log-only updates at most every 2 s). ``documentPath``
    appears once the report file exists, so the bridge can capture it even
    when the run is stopped.
    """

    research_id: str = Field(alias="researchId", max_length=64)
    document_path: Optional[str] = Field(default=None, alias="documentPath", max_length=MAX_RESEARCH_PATH_CHARS)
    title: Optional[str] = Field(default=None, max_length=120)
    stage: ResearchStage
    log: Optional[ResearchLogLine] = None
    plan: Optional[ResearchPlan] = None
    counters: ResearchCounters
    limits: ResearchLimits
    mode: ResearchMode
    #: What the run searches with: the user's web search MCP server, or the model provider's own search.
    search_source: Optional[ResearchSearchSource] = Field(default=None, alias="searchSource")
    exhausted_by: Optional[ResearchExhaustedBy] = Field(default=None, alias="exhaustedBy")
    progress: float = Field(ge=0.0, le=1.0)


class ResearchReportEvent(_CardModel):
    """The research's outcome (``RESEARCH_REPORT``): the report the card's tile opens.

    ``status`` is ``done``, ``partial`` (a budget ended the gathering; the
    report says what is missing) or ``stopped`` (a hard limit ended the run:
    the draft is kept). A research the user stopped sends none: the UI reads
    that from the run's own status.
    """

    research_id: str = Field(alias="researchId", max_length=64)
    document_path: str = Field(alias="documentPath", min_length=1, max_length=MAX_RESEARCH_PATH_CHARS)
    title: str = Field(max_length=120)
    gist: str = Field(default="", max_length=400)
    source_count: int = Field(alias="sourceCount", ge=0)
    cited_count: int = Field(alias="citedCount", ge=0)
    # The cited sources' ids in order of first citation in the report: the card numbers them by it.
    cited_ids: List[str] = Field(default_factory=list, alias="citedIds", max_length=MAX_RESEARCH_CITED)
    open_questions: List[str] = Field(default_factory=list, alias="openQuestions", max_length=MAX_RESEARCH_OPEN_QUESTIONS)
    status: Literal["done", "partial", "stopped"]
    exhausted_by: Optional[ResearchExhaustedBy] = Field(default=None, alias="exhaustedBy")


# ------------------------------------------------------------------
# Card events: a live page
# ------------------------------------------------------------------
class PageStartedEvent(_CardModel):
    """A live page the agent began to write or to change (``PAGE_STARTED``): its card before there is a page.

    ``folder`` is the page's name in the conversation (``/conversation/output/<folder>/``);
    the ``PAGE_READY`` of the same folder completes the card.
    """

    folder: str = Field(min_length=1, max_length=63)
    title: str = Field(min_length=1, max_length=120)


class PageFileEntry(_CardModel):
    """One file of a live page, by its path in the page's tree."""

    path: str = Field(min_length=1, max_length=1024)
    size: int = Field(ge=0)
    kind: Literal["page", "style", "script", "image", "video", "audio", "sheet", "document", "other"]


class PageReadyEvent(_CardModel):
    """A version of a live page the user can open (``PAGE_READY``).

    ``files`` are the page's own (``output/<folder>/…``, the page itself first)
    and ``inputs`` the user's uploads it uses (``input/<name>``). The same
    folder presented again after a change is the next ``version``, with a
    ``versionId`` of its own: the card always opens the version it was made for.
    """

    folder: str = Field(min_length=1, max_length=63)
    title: str = Field(min_length=1, max_length=120)
    version_id: str = Field(alias="versionId", max_length=64)
    version: int = Field(ge=1)
    files: List[PageFileEntry] = Field(max_length=200)
    inputs: List[PageFileEntry] = Field(default_factory=list, max_length=200)
    total_bytes: int = Field(alias="totalBytes", ge=0)
