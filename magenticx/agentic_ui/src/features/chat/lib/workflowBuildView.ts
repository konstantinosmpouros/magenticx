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

/** The answered line's text (the agents service's own, `ANSWERED_TEXT`). */
export const ANSWERED_LABEL = "No workflow built yet · answered in chat";

/** The waiting card's status: the questions are in the chat. */
export const WAITING_LABEL = "Waiting for your answers";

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
  | "issues"
  | "failed"
  | "stopped";

const CARD_STATUS_LABELS: Record<Exclude<WorkflowCardStatus, "issues">, string> = {
  building: "Building…",
  updating: "Updating…",
  waiting: WAITING_LABEL,
  ready: "Ready to review",
  saved: "Saved",
  failed: "Failed",
  stopped: "Stopped",
};

/** The badge's words; "issues" says its count ("2 issues to fix"). */
export function cardStatusLabel(status: WorkflowCardStatus, errors = 0): string {
  if (status === "issues") return issuesLabel(errors) ?? CARD_STATUS_LABELS.ready;
  return CARD_STATUS_LABELS[status];
}

const STAGE_LABELS: Record<WorkflowBuildStage, string> = {
  asking: "Asking what it needs",
  planning: "Choosing steps",
  building: "Adding steps",
  checking: "Checking it",
  done: "Done",
  failed: "Failed",
};

/** The card's status line: "Building workflow · Adding steps" / "Updating · Checking it". */
export function stageLabel(stage: WorkflowBuildStage): string {
  return STAGE_LABELS[stage];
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
  return `${count} ${count === 1 ? "issue" : "issues"} to fix`;
}

/** "Workflow draft · 4 steps" / "1 step". */
export function stepsLabel(steps: number): string {
  return `${steps} ${steps === 1 ? "step" : "steps"}`;
}

/**
 * The card's progress, 0-1. Monotone within a build, except that asking
 * reads as a fixed 0.1 (the contract's) — and a finished build is full.
 */
export function cardProgress(block: WorkflowBuildBlock): number {
  if (block.draft || block.stage === "done") return 1;
  return Math.max(0, Math.min(1, block.progress));
}
