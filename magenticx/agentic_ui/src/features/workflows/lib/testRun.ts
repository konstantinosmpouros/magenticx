/**
 * Test runs and pinned outputs (plan 50 §3.4, R7), the pure part: which
 * steps can be pinned, the 64 KiB pin guard, a typed pin's JSON, a test
 * run's refusal read into one shape, and the run a "Run from here" continues.
 *
 * A test run runs the current **draft** (a snapshot taken at start); a pinned
 * step's output stands in for running it — in test runs only, never in live
 * ones. Execute step is a test run with `startAt = stopAt = step`; Run from
 * here continues a finished run from a step, on the draft.
 */
import { ApiError } from "@/shared/lib/http";
import { toWorkflowValidationIssues } from "@/shared/lib/schemas";
import type {
  WorkflowNodeKindInfo,
  WorkflowRun,
  WorkflowStepSample,
  WorkflowTestRunError,
} from "@/shared/lib/types";
import { formatDuration, formatRelativeTime } from "./format";
import { wt, type WorkflowsKey } from "@/features/workflows/lib/i18n";

/** The label a test run carries everywhere (run picker, header, rows). */
export const TEST_RUN_LABEL: WorkflowsKey = "badges.test";

/** Kinds that pick a path: a pin could not say which, so they cannot be pinned. */
const UNPINNABLE_KINDS: ReadonlySet<string> = new Set(["condition", "router", "loop", "approval"]);

/** Whether a step of `kind` can have a pinned output (the catalogue's `pinnable`, else by kind). */
export function isPinnableKind(kind: string, info: WorkflowNodeKindInfo | null | undefined): boolean {
  if (typeof info?.pinnable === "boolean") return info.pinnable;
  return !UNPINNABLE_KINDS.has(kind);
}

/** A pin's cap, serialised (the bridge refuses more). */
export const MAX_PIN_BYTES = 64 * 1024;

/** The UTF-8 size of `value` as JSON (what the bridge measures). */
export function pinBytes(value: unknown): number {
  const text = JSON.stringify(value === undefined ? null : value) ?? "null";
  return new TextEncoder().encode(text).length;
}

/** Why `value` can't be a pin (too large), or null when it can. */
export function pinSizeError(value: unknown): string | null {
  const bytes = pinBytes(value);
  if (bytes <= MAX_PIN_BYTES) return null;
  return wt("test.pinTooLarge", { size: Math.ceil(bytes / 1024), max: 64 });
}

/** A typed pin (D7): the text as JSON, at most 64 KiB, or why not. */
export function parsePinText(text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  if (!text.trim()) return { ok: false, message: wt("test.pinType") };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: wt("test.pinInvalid") };
  }
  const tooLarge = pinSizeError(value);
  return tooLarge ? { ok: false, message: tooLarge } : { ok: true, value };
}

/** A value as the pin editor shows it. */
export const pinText = (value: unknown): string => {
  try {
    return JSON.stringify(value === undefined ? null : value, null, 2) ?? "null";
  } catch {
    return "null";
  }
};

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item)) : [];

/** Run from here with no finished run to continue (worded in the language on screen). */
export const noFinishedRun = (): WorkflowTestRunError => ({
  code: "no_finished_run",
  message: wt("test.noFinishedRun"),
  nodeIds: [],
  issues: [],
});

/** The draft could not be saved first, so no test started. */
export const unsavedDraft = (): WorkflowTestRunError => ({
  code: "unsaved",
  message: wt("test.unsavedDraft"),
  nodeIds: [],
  issues: [],
});

/**
 * A test run's refusal as one shape: the bridge's `detail.code` (with its
 * message, the steps it names and a `draft_invalid`'s issues), `error` for
 * anything without a code (a plain 404 / 429 / network failure).
 */
export function testRunErrorOf(error: unknown): WorkflowTestRunError {
  if (error instanceof ApiError) {
    const detail = error.detailObject ?? {};
    const code = typeof detail.code === "string" && detail.code ? detail.code : "error";
    return {
      code,
      message: error.message || wt("test.startFailed"),
      nodeIds: stringList(detail.nodeIds),
      issues: code === "draft_invalid" ? toWorkflowValidationIssues(detail.errors) : [],
    };
  }
  const message = error instanceof Error && error.message ? error.message : wt("test.startFailed");
  return { code: "error", message, nodeIds: [], issues: [] };
}

/** Run statuses a run is over in. */
const FINISHED: ReadonlySet<WorkflowRun["status"]> = new Set(["succeeded", "failed", "cancelled"]);

/** The newest finished run of `runs` (newest first): what Run from here continues. */
export const latestFinishedRun = (runs: readonly WorkflowRun[]): WorkflowRun | null =>
  runs.find((run) => FINISHED.has(run.status)) ?? null;

export const isTestRun = (run: Pick<WorkflowRun, "mode"> | null | undefined): boolean => run?.mode === "test";

/** The step editor's one line on where the step's shown output comes from (Test step). */
export function sampleLine({
  sample,
  executeRunId,
  starting,
  running,
  loading,
  now,
}: {
  sample: WorkflowStepSample | null;
  executeRunId: string | null;
  starting: boolean;
  running: boolean;
  loading: boolean;
  now: number;
}): string {
  if (starting) return wt("test.sample.starting");
  if (running) return wt("test.sample.running");
  if (sample) {
    const took = sample.execution.durationMs !== null ? ` · ${formatDuration(sample.execution.durationMs)}` : "";
    if (sample.run.id === executeRunId) return `${wt("test.sample.justNow")}${took}`;
    const when = formatRelativeTime(sample.run.startedAt, now);
    const from = isTestRun(sample.run) ? wt("test.sample.fromTestRun", { when }) : wt("test.sample.fromRun", { when });
    return `${from}${took}`;
  }
  if (loading) return wt("test.sample.looking");
  return wt("test.sample.notRun");
}

/** What a test run ran, for its line in the run picker: the draft, one step, from a step, or a continued run. */
export function testRunWhat(run: Pick<WorkflowRun, "startAt" | "stopAt" | "forkedFromRunId">): string {
  if (run.forkedFromRunId && run.startAt) return wt("test.what.continued", { step: run.startAt });
  if (run.startAt && run.startAt === run.stopAt) return wt("test.what.step", { step: run.startAt });
  if (run.startAt) return wt("test.what.from", { step: run.startAt });
  return wt("test.what.draft");
}
