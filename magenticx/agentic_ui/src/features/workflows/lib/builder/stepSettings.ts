/**
 * A step's run settings in the builder (plan 50 §3.5, "When it runs"): what a
 * kind supports, the step's `error` path, turning steps off and on, the edit
 * that changes the settings, and the builder's own checks of them (a mirror of
 * the engine's validator). Pure: no React.
 */
import { wt, type WorkflowsKey } from "@/features/workflows/lib/i18n";
import type {
  WorkflowDraftAction,
  WorkflowKindSettingsSupport,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowSpec,
  WorkflowStepSettings,
} from "@/shared/lib/types";
import {
  ERROR_BRANCH,
  NO_SETTINGS_SUPPORT,
  RETRY_ATTEMPTS,
  RETRY_BACKOFF,
  readStepSettings,
} from "@/shared/lib/workflowStepSettings";

type SettingsNode = Pick<WorkflowNodeDef, "config" | "settings">;

/** The step's settings, every key filled (absent: the defaults; a legacy config timeout moved in). */
export const settingsOf = (node: SettingsNode): WorkflowStepSettings => readStepSettings(node.settings, node.config);

/** What the kind supports (none while the catalogue loads, or on an older one). */
export const settingsSupport = (info: WorkflowNodeKindInfo | null | undefined): WorkflowKindSettingsSupport =>
  info?.settings ?? NO_SETTINGS_SUPPORT;

/** Whether the kind has anything to set on "When it runs". */
export const hasAnySetting = (support: WorkflowKindSettingsSupport): boolean =>
  support.retry || support.onError.length > 1 || support.timeout !== null || support.disabled;

/** The step's `error` branch name when it takes its error path on a failure, else null. */
export function errorBranchOf(node: SettingsNode, info: WorkflowNodeKindInfo | null | undefined): string | null {
  if (!settingsSupport(info).onError.includes("error_path")) return null;
  return settingsOf(node).on_error === "error_path" ? (info?.errorBranch ?? ERROR_BRANCH) : null;
}

/** Whether the step is turned off (only a kind that can be). */
export const isTurnedOff = (node: SettingsNode, info: WorkflowNodeKindInfo | null | undefined): boolean =>
  settingsSupport(info).disabled && settingsOf(node).disabled;

/**
 * The edit that gives `node` the settings `next` (one undo step): leaving the
 * error path drops the step's `error` connection — the branch is gone, and a
 * connection with no handle would only be an issue to clean up by hand.
 */
export function settingsChange(
  node: WorkflowNodeDef,
  info: WorkflowNodeKindInfo | null,
  next: WorkflowStepSettings,
): WorkflowDraftAction {
  const leavingErrorPath = settingsOf(node).on_error === "error_path" && next.on_error !== "error_path";
  return {
    type: "update-node",
    id: node.id,
    patch: { settings: next },
    ...(leavingErrorPath ? { dropBranches: [info?.errorBranch ?? ERROR_BRANCH] } : {}),
  };
}

/**
 * Turn off / on (D, the canvas menu) for `ids`: of those whose kind can be
 * turned off, all go off — or, when every one already is, all come back on.
 * `null` when none can be turned off.
 */
export function toggleOffAction(
  spec: Pick<WorkflowSpec, "nodes">,
  catalog: readonly WorkflowNodeKindInfo[],
  ids: readonly string[],
): WorkflowDraftAction | null {
  const nodes = togglable(spec, catalog, ids);
  if (!nodes.length) return null;
  const off = !nodes.every((node) => settingsOf(node).disabled);
  return {
    type: "batch",
    actions: nodes.map((node) => ({
      type: "update-node" as const,
      id: node.id,
      patch: { settings: { ...settingsOf(node), disabled: off } },
    })),
  };
}

/** For the menu: "off" when every togglable step of `ids` is off, "on" otherwise, null when none is togglable. */
export function offState(
  spec: Pick<WorkflowSpec, "nodes">,
  catalog: readonly WorkflowNodeKindInfo[],
  ids: readonly string[],
): "on" | "off" | null {
  const nodes = togglable(spec, catalog, ids);
  if (!nodes.length) return null;
  return nodes.every((node) => settingsOf(node).disabled) ? "off" : "on";
}

function togglable(
  spec: Pick<WorkflowSpec, "nodes">,
  catalog: readonly WorkflowNodeKindInfo[],
  ids: readonly string[],
): WorkflowNodeDef[] {
  const wanted = new Set(ids);
  return spec.nodes.filter(
    (node) => wanted.has(node.id) && settingsSupport(catalog.find((info) => info.kind === node.kind)).disabled,
  );
}

/** Each "On error" choice's name ("workflows" keys). */
const MODE_LABEL = { stop: "onError.stop", continue: "onError.continue", error_path: "onError.errorPath" } as const satisfies Record<string, WorkflowsKey>;

/**
 * The builder's checks of one step's settings, as `{field, message}` on the
 * step (`settings.retry`, `settings.on_error`, …: the "When it runs" step):
 * bounds, a setting the kind does not take, and an error path with nothing
 * connected to it. Mirrors the engine's checks; the server has the last word.
 */
export function settingsProblems(
  node: WorkflowNodeDef,
  info: WorkflowNodeKindInfo | null,
  edges: WorkflowSpec["edges"],
): Array<{ field: string; message: string }> {
  if (!info) return [];
  const support = settingsSupport(info);
  const settings = settingsOf(node);
  const problems: Array<{ field: string; message: string }> = [];
  const add = (field: string, message: string) => problems.push({ field: `settings.${field}`, message });
  const { retry } = settings;
  if (retry.enabled && !support.retry) add("retry", wt("settings.problem.noRetry", { label: info.label }));
  if (retry.enabled && (retry.max_attempts < RETRY_ATTEMPTS.min || retry.max_attempts > RETRY_ATTEMPTS.max)) {
    add("retry.max_attempts", wt("settings.problem.attempts", { min: RETRY_ATTEMPTS.min, max: RETRY_ATTEMPTS.max }));
  }
  if (retry.enabled && (retry.backoff_seconds < RETRY_BACKOFF.min || retry.backoff_seconds > RETRY_BACKOFF.max)) {
    add("retry.backoff_seconds", wt("settings.problem.backoff", { min: RETRY_BACKOFF.min, max: RETRY_BACKOFF.max }));
  }
  if (!support.onError.includes(settings.on_error)) {
    add("on_error", wt("settings.problem.onErrorMode", { label: info.label, mode: wt(MODE_LABEL[settings.on_error]) }));
  } else if (settings.on_error === "error_path") {
    const branch = info.errorBranch || ERROR_BRANCH;
    if (!edges.some((edge) => edge.source === node.id && edge.branch === branch)) {
      add("on_error", wt("settings.problem.connectErrorPath", { branch }));
    }
  }
  if (settings.timeout_seconds !== null) {
    if (!support.timeout) add("timeout_seconds", wt("settings.problem.noTimeout", { label: info.label }));
    else if (!(settings.timeout_seconds > 0) || settings.timeout_seconds > support.timeout.max) {
      add("timeout_seconds", wt("settings.problem.timeout", { max: support.timeout.max }));
    }
  }
  if (settings.disabled && !support.disabled) add("disabled", wt("settings.problem.noDisable", { label: info.label }));
  return problems;
}
