/**
 * A workflow step's run settings (plan 50 §3.5, "When it runs"): the defaults,
 * the bounds the engine enforces, and a lenient reader for what the API or an
 * older draft holds. Shared by the API mappers (`schemas.ts`) and the builder
 * (`features/workflows/lib/builder/stepSettings.ts`). Pure: no React.
 *
 * The engine is the authority (`agents/harness/workflows/spec.py`
 * `NodeSettings`): a step without `settings` runs with the defaults, and a
 * legacy `config.timeout_seconds` is the step's timeout.
 */
import type {
  WorkflowKindSettingsSupport,
  WorkflowOnError,
  WorkflowStepSettings,
} from "@/shared/lib/types";

export const ON_ERROR_MODES: readonly WorkflowOnError[] = ["stop", "continue", "error_path"];
/** Tries in all (the first one included). */
export const RETRY_ATTEMPTS = { min: 1, max: 5 } as const;
/** Seconds waited before each new try. */
export const RETRY_BACKOFF = { min: 1, max: 60 } as const;
/** The branch an `error_path` step gets. */
export const ERROR_BRANCH = "error";

export const defaultStepSettings = (): WorkflowStepSettings => ({
  retry: { enabled: false, max_attempts: 3, backoff_seconds: 5 },
  on_error: "stop",
  timeout_seconds: null,
  disabled: false,
});

/** A kind that takes no settings (an older catalogue, a trigger, an End step). */
export const NO_SETTINGS_SUPPORT: WorkflowKindSettingsSupport = {
  retry: false,
  onError: ["stop"],
  timeout: null,
  disabled: false,
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const int = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;

/**
 * The settings of a step, every key filled: `raw` is the node's `settings`
 * (absent on a step built before them), `config` its config — a legacy
 * `timeout_seconds` there is the timeout when `settings` has none. Values are
 * kept as they are (the checks report one out of bounds), only their type is
 * forced.
 */
export function readStepSettings(raw: unknown, config: Record<string, unknown> = {}): WorkflowStepSettings {
  const base = defaultStepSettings();
  const settings = record(raw);
  const retry = record(settings.retry);
  const timeout =
    typeof settings.timeout_seconds === "number"
      ? settings.timeout_seconds
      : typeof config.timeout_seconds === "number"
        ? config.timeout_seconds
        : null;
  return {
    retry: {
      enabled: retry.enabled === true,
      max_attempts: int(retry.max_attempts, base.retry.max_attempts),
      backoff_seconds: int(retry.backoff_seconds, base.retry.backoff_seconds),
    },
    on_error: ON_ERROR_MODES.includes(settings.on_error as WorkflowOnError)
      ? (settings.on_error as WorkflowOnError)
      : "stop",
    timeout_seconds: timeout,
    disabled: settings.disabled === true,
  };
}

/** A catalogue entry's `settings`, read leniently (absent: nothing supported). */
export function readSettingsSupport(raw: unknown): WorkflowKindSettingsSupport {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return NO_SETTINGS_SUPPORT;
  const support = record(raw);
  const modes = Array.isArray(support.onError)
    ? ON_ERROR_MODES.filter((mode) => (support.onError as unknown[]).includes(mode))
    : [];
  const timeout = record(support.timeout);
  return {
    retry: support.retry === true,
    onError: modes.length ? (modes.includes("stop") ? modes : ["stop", ...modes]) : ["stop"],
    timeout:
      typeof timeout.default === "number" && typeof timeout.max === "number"
        ? { default: timeout.default, max: timeout.max }
        : null,
    disabled: support.disabled === true,
  };
}
