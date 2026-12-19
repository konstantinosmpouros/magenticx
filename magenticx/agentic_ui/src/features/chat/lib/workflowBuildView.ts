/**
 * What the chat's Workflow builder card shows (plan 50 R10, §3.8.1) — pure,
 * so every state is unit-tested without rendering.
 *
 * One build is one card: while the run goes it is the **build card** (stage,
 * progress, the last log lines, the graph growing); once `WORKFLOW_DRAFT`
 * arrives it is the **draft tile**. While the builder waits on its
 * questions (`asking`) the card says so, calmly. A run that ended without a
 * draft is one of three things: the builder **answered** in chat (the agents
 * service ends such a build with `done` and no `WORKFLOW_DRAFT`; a neutral
 * line, never a failure), the user **stopped** it, or it **failed** (a
 * `failed` stage, or the run itself failed: a tool, model or limit error).
 * A tile a later follow-up is changing shows "Updating…", then steps back for
 * the new tile below.
 */
import { i18n } from "@/shared/lib/i18n";
import type {
  TimelineTerminalStatus,
  WorkflowBuildBlock,
  WorkflowBuildLogLine,
  WorkflowBuildStage,
} from "@/shared/lib/types";

/** The run the card belongs to: still going, or how it ended (unknown on an old answer). */
export type BuildRunStatus = "live" | TimelineTerminalStatus | undefined;

export type BuildCardPhase =
  /** The run is going and no draft yet: the build card. */
  | "building"
  /** The builder asked its questions and waits for the answers (paused, or live). */
  | "waiting"
  /** The draft is in: the tile. */
  | "tile"
  /** The builder replied in chat without building anything: not a failure. */
  | "answered"
  /** The user stopped the run before a draft. */
  | "stopped"
  /** The build failed before a draft: a `failed` stage, or the run failed. */
  | "failed";

export function buildCardPhase(block: WorkflowBuildBlock, run: BuildRunStatus): BuildCardPhase {
  if (block.draft) return "tile";
  if (block.stage === "failed" || run === "failed") return "failed";
  if (run === "cancelled") return "stopped";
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
  done: "chat:workflowBuild.stage.done",
  failed: "chat:workflowBuild.stage.failed",
} as const satisfies Record<WorkflowBuildStage, string>;

/** The card's status line: "Building workflow · Adding steps" / "Updating · Checking it". */
export function stageLabel(stage: WorkflowBuildStage): string {
  return i18n.t(STAGE_LABEL_KEYS[stage]);
}

/** How many log lines the card shows; "Open details" shows them all. */
export const CARD_LOG_LINES = 3;

export type CardLogLine = WorkflowBuildLogLine & { key: string; finished: boolean };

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

/** The draft's issues by severity: errors block Publish, warnings do not. */
export function issueCounts(block: WorkflowBuildBlock): { errors: number; warnings: number } {
  const issues = block.draft?.issues ?? [];
  const errors = issues.filter((issue) => issue.severity === "error").length;
  return { errors, warnings: issues.length - errors };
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

/**
 * The card's progress, 0-1. Monotone within a build, except that asking
 * reads as a fixed 0.1 (the contract's) — and a finished build is full.
 */
export function cardProgress(block: WorkflowBuildBlock): number {
  if (block.draft || block.stage === "done") return 1;
  return Math.max(0, Math.min(1, block.progress));
}
