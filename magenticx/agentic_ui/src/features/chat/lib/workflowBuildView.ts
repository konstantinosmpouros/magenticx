/**
 * What the chat's Workflow builder card shows (plan 50 R10, §3.8.1) — pure,
 * so every state is unit-tested without rendering.
 *
 * One build is one card: while the run goes it is the **build card** (stage,
 * progress, the last log lines, the graph growing), then the workflow waits for
 * the user's one approval and is **approved** (saved, and on unless it needs
 * something only the user can enter) or **declined** (nothing saved). An answer
 * from before that approval has a draft without one: it is the **draft tile**,
 * to review and save on its own page. While the builder waits on its
 * questions (`asking`) the card says so, calmly. A run that ended without a
 * draft to approve is one of three things: the builder **answered** in chat (the agents
 * service ends such a build with `done` and no `WORKFLOW_DRAFT`; a neutral
 * line, never a failure), the user **stopped** it, or it **failed** (a
 * `failed` stage, or the run itself failed: a tool, model or limit error).
 * A tile a later follow-up is changing shows "Updating…", then steps back for
 * the new tile below.
 */
import { scheduleNextLine } from "@/features/automations/lib/rows";
import { i18n } from "@/shared/lib/i18n";
import { parseMaybeUtc } from "@/shared/lib/schedule";
import type {
  TimelineTerminalStatus,
  Workflow,
  WorkflowBuildBlock,
  WorkflowBuildDraft,
  WorkflowBuildLogLine,
  WorkflowBuildStage,
} from "@/shared/lib/types";

/** The run the card belongs to: still going, or how it ended (unknown on an old answer). */
export type BuildRunStatus = "live" | TimelineTerminalStatus | undefined;

type BuildCardPhase =
  /** The run is going and no draft yet: the build card. */
  | "building"
  /** The builder asked its questions and waits for the answers (paused, or live). */
  | "waiting"
  /** The workflow is whole and waits for the user's approval. */
  | "approving"
  /** Approved: it is saved, and on unless it needs something first. */
  | "approved"
  /** Not approved, and the run is over: nothing was saved. */
  | "declined"
  /** It ended with errors or at a limit, before it could be approved: nothing was saved. */
  | "unfinished"
  /** A draft from before the one approval: the tile. */
  | "tile"
  /** The builder replied in chat without building anything: not a failure. */
  | "answered"
  /** The user stopped the run before a draft. */
  | "stopped"
  /** The build failed before a draft: a `failed` stage, or the run failed. */
  | "failed";

/**
 * What the build made, unless it has gone on since: after a "no" the agent may
 * change the workflow and ask again, and its draft from before says nothing any more.
 */
export function standingDraft({ draft, stage }: WorkflowBuildBlock): WorkflowBuildDraft | null {
  return draft?.approval && stage !== "done" && stage !== "approving" ? null : draft;
}

export function buildCardPhase(block: WorkflowBuildBlock, run: BuildRunStatus): BuildCardPhase {
  const draft = standingDraft(block);
  if (draft && !draft.approval) return "tile";
  if (draft?.approval === "approved") return "approved";
  if (draft?.approval === "not_asked") return "unfinished";
  // While the run goes on the agent may still change it and ask again: the card stays the build's.
  if (draft?.approval === "declined") return run === "live" ? "building" : "declined";
  if (block.stage === "failed" || run === "failed") return "failed";
  if (run === "cancelled") return "stopped";
  if (block.stage === "approving") return run === "completed" ? "stopped" : "approving";
  // A paused run (on its questions) is neither live nor ended: it waits.
  if (block.stage === "asking") return run === "completed" ? "answered" : "waiting";
  // `done` without a draft: the build ended in a chat answer.
  if (block.stage === "done" || run === "completed") return "answered";
  if (run === "live") return "building";
  // Not live and not ended (a reload mid-run, a dropped stream): it stopped.
  return "stopped";
}

/**
 * The small badge beside "Workflow draft · N steps" on every card shape: the
 * build card (building, updating, waiting), the draft tile (ready, issues,
 * updating, saved) and a build that ended without one (failed, stopped).
 */
export type WorkflowCardStatus =
  | "building"
  | "updating"
  | "waiting"
  | "ready"
  | "saved"
  /** An existing workflow whose changes were published (or that has none left to publish). */
  | "published"
  /** An existing workflow whose unpublished changes were discarded from the chat. */
  | "reverted"
  | "issues"
  /** Approved, and it runs. */
  | "on"
  /** The same, for changes to a workflow the user already had. */
  | "onChanged"
  /** Approved, and its schedule was paused since. */
  | "paused"
  /** Approved and saved, but something only the user can enter is missing. */
  | "needs"
  | "needsChange"
  | "failed"
  | "stopped";

const CARD_STATUS_LABEL_KEYS = {
  building: "chat:workflowBuild.status.building",
  updating: "chat:workflowBuild.status.updating",
  // The waiting card's status: the questions are in the chat.
  waiting: "chat:workflowBuild.waiting",
  ready: "chat:workflowBuild.status.ready",
  saved: "chat:workflowBuild.status.saved",
  published: "chat:workflowBuild.status.published",
  reverted: "chat:workflowBuild.status.reverted",
  on: "chat:workCard.on",
  onChanged: "chat:workCard.onChanged",
  paused: "automations:status.paused",
  needs: "chat:workCard.needs",
  needsChange: "chat:workCard.needsChange",
  failed: "chat:workflowBuild.status.failed",
  stopped: "chat:workflowBuild.status.stopped",
} as const satisfies Record<Exclude<WorkflowCardStatus, "issues">, string>;

/** The badge's words; "issues" says its count ("2 issues to fix"). */
export function cardStatusLabel(status: WorkflowCardStatus, errors = 0): string {
  if (status === "issues") return issuesLabel(errors) ?? i18n.t(CARD_STATUS_LABEL_KEYS.ready);
  return i18n.t(CARD_STATUS_LABEL_KEYS[status]);
}

const STAGE_LABEL_KEYS = {
  asking: "chat:workflowBuild.stage.asking",
  planning: "chat:workflowBuild.stage.planning",
  building: "chat:workflowBuild.stage.building",
  checking: "chat:workflowBuild.stage.checking",
  approving: "chat:workCard.approving",
  done: "chat:workflowBuild.stage.done",
  failed: "chat:workflowBuild.stage.failed",
} as const satisfies Record<WorkflowBuildStage, string>;

/** The card's status line: "Building workflow · Adding steps" / "Updating · Checking it". */
export function stageLabel(stage: WorkflowBuildStage): string {
  return i18n.t(STAGE_LABEL_KEYS[stage]);
}

/** How many log lines the card shows; "Open details" shows them all. */
const CARD_LOG_LINES = 3;

type CardLogLine = WorkflowBuildLogLine & { key: string; finished: boolean };

/**
 * The card's activity log: the newest `CARD_LOG_LINES` lines, each finished
 * but the newest while the build runs (it pulses), every one once it ended.
 */
export function recentLog(block: WorkflowBuildBlock, running: boolean, size = CARD_LOG_LINES): CardLogLine[] {
  const start = Math.max(0, block.log.length - size);
  return block.log.slice(start).map((line, offset) => {
    const index = start + offset;
    return { ...line, key: `${index}:${line.ts}`, finished: !running || index < block.log.length - 1 };
  });
}

/** "1 issue to fix" / "3 issues to fix"; null when there are none. */
export function issuesLabel(count: number): string | null {
  if (count <= 0) return null;
  return i18n.t("chat:workflowBuild.issues", { count });
}

/** "Workflow draft · 4 steps" / "1 step". */
export function stepsLabel(steps: number): string {
  return i18n.t("chat:workflowBuild.steps", { count: steps });
}

/** The steps of a draft that still have something to fix, for the board; a warning marks none. */
export function troubledSteps(draft: Pick<WorkflowBuildDraft, "issues">): ReadonlySet<string> {
  return new Set(draft.issues.flatMap((issue) => (issue.severity === "error" && issue.nodeId ? [issue.nodeId] : [])));
}

/** The step the agent is trying right now, by its name; null when none is. */
export function stepInTest({ tests, graph }: Pick<WorkflowBuildBlock, "tests" | "graph">): string | null {
  const id = Object.keys(tests ?? {}).find((step) => tests![step] === "running");
  return id === undefined ? null : graph?.nodes.find((node) => node.id === id)?.label || id;
}

/**
 * How an approved workflow stands and when it runs, in words. From the workflow
 * as it is now once it was read (the user may have paused it, or entered what
 * was missing), else as the answer had it; a next run that has passed is not said.
 */
export function approvedStanding(
  draft: WorkflowBuildDraft,
  graph: WorkflowBuildBlock["graph"],
  current: Pick<Workflow, "liveVersionNo" | "unpublishedChanges" | "schedule"> | null,
  now: Date,
): { status: WorkflowCardStatus; runs: string | null } {
  const on = draft.live || (current !== null && current.liveVersionNo !== null && current.unpublishedChanges === false);
  if (!on) return { status: draft.existing ? "needsChange" : "needs", runs: null };
  const schedule = current?.schedule;
  if (schedule?.status === "paused") return { status: "paused", runs: null };
  const next = schedule === undefined ? draft.nextRun : schedule?.nextRunAt;
  const nextRunAt = next ? parseMaybeUtc(next) : null;
  const starts = graph?.nodes.find((node) => node.kind.startsWith("trigger."))?.kind;
  const runs =
    nextRunAt && nextRunAt > now
      ? scheduleNextLine({ status: "active", nextRunAt }, now)
      : starts === "trigger.manual"
        ? i18n.t("chat:workCard.runsManual")
        : starts === "trigger.workflow"
          ? i18n.t("chat:workCard.runsAfter")
          : null;
  return { status: draft.existing ? "onChanged" : "on", runs };
}

/**
 * The card's progress, 0-1. Monotone within a build, except that asking
 * reads as a fixed 0.1 (the contract's) — and a finished build is full.
 */
export function cardProgress(block: WorkflowBuildBlock): number {
  if (standingDraft(block) || block.stage === "done") return 1;
  return Math.max(0, Math.min(1, block.progress));
}
