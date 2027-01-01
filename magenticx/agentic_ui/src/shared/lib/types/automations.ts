import type { ApprovalMode } from "./conversations";
// ------------------------------------------------------
// Automations — the UI's name for something that runs without you: a trigger
// plus a target. Two kinds: `schedule` (an agent + prompt on a clock, stored
// as a scheduled task) and `workflow` (a saved workflow; it is scheduled
// through its own start node, never from the Schedules area). The page has one
// area per kind; the union shapes below keep every `switch` on the kind checked.
// ------------------------------------------------------
import type { LucideIcon } from "lucide-react";

import type { ScheduleKind, ScheduledTask, TaskTargetMode } from "./tasks";
import type { Workflow, WorkflowRunStatus } from "./workflows";

/** The kinds of automation the UI knows. */
export type AutomationKind = "schedule" | "workflow";

/** A schedule on the Automations page (Schedules area). */
export type ScheduleAutomationItem = { kind: "schedule"; task: ScheduledTask };

/** A workflow on the Automations page (Workflows area). */
export type WorkflowAutomationItem = { kind: "workflow"; workflow: Workflow };

/**
 * One card on the Automations page. A discriminated union on `kind`, so a new
 * kind adds a member (with its own payload) and every `switch` on `kind` is
 * checked for it by the compiler.
 */
export type AutomationItem = ScheduleAutomationItem | WorkflowAutomationItem;

/** The Automations page's two areas (`?view=`): schedules and workflows. */
export type AutomationsArea = "schedules" | "workflows";

/** What "Run now" on a workflow card did: started a run, or the workflow needs inputs first. */
export type WorkflowQuickRunResult = { started: true; runId: string } | { started: false };

/** A kind's entry in the kind registry: its name, its row's icon tile and its create button. */
export type AutomationKindMeta = {
  id: AutomationKind;
  /** The kind's name ("Schedule", "Workflow"). */
  label: string;
  icon: LucideIcon;
  /** The create action for this kind ("New schedule", "New workflow"). */
  createLabel: string;
};

/**
 * Pre-fill values for the schedule form — shared by editing a task, a
 * template, and an agent's "Schedule it". Tools are agent-declared, not
 * carried per task.
 */
export type ScheduleFormInitial = {
  agentId?: string | null;
  title?: string | null;
  prompt?: string;
  targetMode?: TaskTargetMode | string;
  /** Unset for a new automation: the form asks you to pick one (plan 39). */
  approvalMode?: ApprovalMode | null;
  notify?: boolean;
  scheduleKind?: ScheduleKind | string;
  scheduleSpec?: Record<string, unknown>;
  timezone?: string | null;
  /** Its end, when it has one: shown, and it can be taken away. */
  maxRuns?: number | null;
  expiresAt?: Date | null;
};

/** The Automations page's status filter (its toolbar's filter menu). */
export type AutomationStatusFilter = "all" | "running" | "active" | "paused" | "finished";

/** The Automations page's sort (its toolbar's sort menu). */
export type AutomationSort = "next_run" | "newest" | "name";

/**
 * A starter automation the user can create from the "Start from a template"
 * section. `instructions` becomes the task prompt; the schedule fields pre-fill
 * the create form. The agent is chosen in the form (templates don't pin an
 * agent or model). Times are clock-local — the form applies the user's timezone
 * to the cron expression.
 */
export type AutomationTemplate = {
  id: string;
  kind: AutomationKind;
  label: string;
  /** One-liner for the card. */
  description: string;
  /** The full prompt; becomes the task's instruction. */
  instructions: string;
  scheduleKind: ScheduleKind;
  scheduleSpec: Record<string, unknown>;
  /** Human cadence, e.g. "Daily at 8:00 AM". */
  scheduleLabel: string;
  targetMode: TaskTargetMode;
};

/** The colour family of an Automations row's status chip (semantic tokens, mapped in the row). */
export type AutomationRowTone = "success" | "warning" | "running" | "danger" | "neutral";

/**
 * The one status chip an Automations row shows: Active / Paused for a
 * schedule, the last run's outcome for a workflow. `pulse` adds the live dot.
 */
export type AutomationRowStatus = { label: string; tone: AutomationRowTone; pulse?: boolean };

/** One entry in an Automations row's ⋯ menu. */
export type AutomationRowAction = {
  id: string;
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  /** A destructive action (Delete): red, and after a separator. */
  danger?: boolean;
  disabled?: boolean;
};

/** What can be done with a schedule from any screen that shows it. */
export type ScheduleActions = {
  runNow: (task: ScheduledTask) => Promise<void>;
  togglePaused: (task: ScheduledTask) => Promise<void>;
  /** Opens its panel over the page, wherever that is. */
  edit: (task: ScheduledTask) => void;
  /** Asks first. */
  askDelete: (task: ScheduledTask) => void;
};

/**
 * One tick of a workflow row's run strip (its last runs, oldest first). The
 * status is the run's own; `queued` reads as running.
 */
export type WorkflowRunTick = { id: string; status: WorkflowRunStatus };

/** What a row's ⋯ opens on a phone: the row's actions in a bottom sheet, under its name. */
export type AutomationRowActionSheet = { title: string; actions: AutomationRowAction[] };

/** One part of a row's meta line; `danger` marks a failure ("Last run failed"). */
export type AutomationMetaPart = { text: string; danger?: boolean; title?: string };

/**
 * The schedule panel's "Repeats" choice: one plain option per cadence. It
 * maps onto the stored kinds — Every… is an interval, Once a one-off, the
 * rest a cron expression the panel writes (or the one typed in cron mode).
 */
export type ScheduleRepeat = "every" | "daily" | "weekdays" | "weekly" | "monthly" | "once";
