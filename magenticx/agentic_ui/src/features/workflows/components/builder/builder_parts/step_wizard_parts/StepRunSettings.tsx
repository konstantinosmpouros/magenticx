import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { Group, PanelSection, Row } from "@/shared/ui/panel";
import { NumberField } from "@/shared/ui/number-field";
import { Segmented } from "@/shared/ui/segmented";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import type {
  WorkflowBuilderIssue,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowOnError,
  WorkflowStepSettings,
} from "@/shared/lib/types";
import { RETRY_ATTEMPTS, RETRY_BACKOFF } from "@/shared/lib/workflowStepSettings";
import { NUMBER_FIELD } from "@/features/workflows/lib/builder/consts";
import { fieldDomId } from "@/features/workflows/lib/builder/ids";
import { hasAnySetting, settingsOf, settingsSupport } from "@/features/workflows/lib/builder/stepSettings";
import { issueIsOn } from "@/features/workflows/lib/builder/validate";
import { FieldIssues } from "../FieldShell";

const ON_ERROR_LABEL: Record<WorkflowOnError, string> = {
  stop: "Stop the run",
  continue: "Carry on",
  error_path: "Error path",
};
const ON_ERROR_HINT: Record<WorkflowOnError, string> = {
  stop: "The run fails here.",
  continue: "Later steps get an empty result; the error is kept with the step.",
  error_path: "The run follows the red “error” path; that step can read the error.",
};

const REVEAL = {
  initial: { opacity: 0, y: -4 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.16, ease: "easeOut" },
} as const;
const REVEAL_REDUCED = { initial: false, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0 } } as const;

/** A whole number from a field's text, or null while it is empty / not a number. */
const wholeNumber = (text: string): number | null => {
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isFinite(value) ? Math.round(value) : null;
};

/**
 * "When it runs" (plan 50 §3.5): the step's run settings as Option A rows —
 * Retry if it fails (tries, wait between tries), If it still fails (stop /
 * carry on / error path), Timeout, Turn this step off. Only the rows the kind
 * takes (catalogue `settings`); a kind that takes none says so. Each change is
 * the whole settings object (`onSettings`); the step's issues on `settings.*`
 * sit under their row.
 */
export function StepRunSettings({
  node,
  info,
  issues,
  onSettings,
}: {
  node: WorkflowNodeDef;
  info: WorkflowNodeKindInfo | null;
  /** This node's issues. */
  issues: readonly WorkflowBuilderIssue[];
  onSettings: (settings: WorkflowStepSettings) => void;
}) {
  const reduceMotion = useReducedMotion();
  const support = settingsSupport(info);
  const settings = settingsOf(node);
  const on = (field: string) => issues.filter((issue) => issueIsOn(issue, `settings.${field}`));
  const set = (patch: Partial<WorkflowStepSettings>) => onSettings({ ...settings, ...patch });
  const setRetry = (patch: Partial<WorkflowStepSettings["retry"]>) =>
    set({ retry: { ...settings.retry, ...patch } });

  // The number fields keep their own text while typed (an empty field is not a number yet).
  const [attemptsText, setAttemptsText] = React.useState(String(settings.retry.max_attempts));
  const [backoffText, setBackoffText] = React.useState(String(settings.retry.backoff_seconds));
  const [timeoutText, setTimeoutText] = React.useState(
    settings.timeout_seconds === null ? "" : String(settings.timeout_seconds),
  );

  // An edit from elsewhere (undo, the D key) shows in the fields too.
  const { max_attempts: attempts, backoff_seconds: backoff } = settings.retry;
  const timeout = settings.timeout_seconds;
  React.useEffect(() => {
    setAttemptsText((text) => (wholeNumber(text) === attempts ? text : String(attempts)));
  }, [attempts]);
  React.useEffect(() => {
    setBackoffText((text) => (wholeNumber(text) === backoff ? text : String(backoff)));
  }, [backoff]);
  React.useEffect(() => {
    setTimeoutText((text) =>
      timeout === null ? (text.trim() && Number.isFinite(Number(text)) ? "" : text) : Number(text) === timeout ? text : String(timeout),
    );
  }, [timeout]);

  if (!hasAnySetting(support)) {
    return (
      <PanelSection label="When it runs">
        <p className="text-xs leading-5 text-muted-foreground" data-testid="step-run-settings-none">
          {info?.label ?? "This"} steps always run as drawn: there is nothing to set here.
        </p>
      </PanelSection>
    );
  }

  const retryIssues = on("retry");
  const onErrorIssues = on("on_error");
  const timeoutIssues = on("timeout_seconds");
  const offIssues = on("disabled");
  const modes = support.onError;

  return (
    <PanelSection label="When it runs">
      <Group>
        {support.retry ? (
          <div data-testid="step-run-settings-retry">
            <Row
              title="Retry if it fails"
              description="For flaky sites and busy models"
              control={
                <ToggleSwitch
                  id={fieldDomId(node.id, "settings.retry")}
                  checked={settings.retry.enabled}
                  onToggle={() => setRetry({ enabled: !settings.retry.enabled })}
                  label="Retry if it fails"
                />
              }
            />
            <AnimatePresence initial={false}>
              {settings.retry.enabled ? (
                <motion.div key="retry-rows" {...(reduceMotion ? REVEAL_REDUCED : REVEAL)}>
                  <Row
                    className="border-t border-border/40"
                    title="Tries"
                    description={`The first one included (${RETRY_ATTEMPTS.min}–${RETRY_ATTEMPTS.max})`}
                    control={
                      <NumberField
                        id={fieldDomId(node.id, "settings.retry.max_attempts")}
                        size="sm"
                        min={RETRY_ATTEMPTS.min}
                        max={RETRY_ATTEMPTS.max}
                        step={1}
                        inputMode="numeric"
                        aria-label="Tries"
                        aria-invalid={on("retry.max_attempts").length > 0 || undefined}
                        value={attemptsText}
                        onChange={(text) => {
                          setAttemptsText(text);
                          const value = wholeNumber(text);
                          if (value !== null) setRetry({ max_attempts: value });
                        }}
                        decrementLabel="Fewer tries"
                        incrementLabel="More tries"
                        className={cn(NUMBER_FIELD, "w-32")}
                      />
                    }
                  />
                  <Row
                    className="border-t border-border/40"
                    title="Wait between tries"
                    description={`${RETRY_BACKOFF.min} to ${RETRY_BACKOFF.max} seconds`}
                    control={
                      <NumberField
                        id={fieldDomId(node.id, "settings.retry.backoff_seconds")}
                        size="sm"
                        min={RETRY_BACKOFF.min}
                        max={RETRY_BACKOFF.max}
                        step={1}
                        inputMode="numeric"
                        suffix="s"
                        aria-label="Wait between tries, in seconds"
                        aria-invalid={on("retry.backoff_seconds").length > 0 || undefined}
                        value={backoffText}
                        onChange={(text) => {
                          setBackoffText(text);
                          const value = wholeNumber(text);
                          if (value !== null) setRetry({ backoff_seconds: value });
                        }}
                        decrementLabel="Wait less"
                        incrementLabel="Wait longer"
                        className={cn(NUMBER_FIELD, "w-32")}
                      />
                    }
                  />
                </motion.div>
              ) : null}
            </AnimatePresence>
            {retryIssues.length ? (
              <div className="px-4 pb-3">
                <FieldIssues issues={retryIssues} />
              </div>
            ) : null}
          </div>
        ) : null}

        {modes.length > 1 ? (
          <Row stack title="If it still fails" description={ON_ERROR_HINT[settings.on_error]}>
            <div data-testid="step-run-settings-on-error">
              <Segmented<WorkflowOnError>
                idPrefix={fieldDomId(node.id, "settings.on_error")}
                ariaLabel="If it still fails"
                size="sm"
                value={settings.on_error}
                onChange={(mode) => set({ on_error: mode })}
                options={modes.map((mode) => ({ id: mode, label: ON_ERROR_LABEL[mode] }))}
              />
              <FieldIssues issues={onErrorIssues} />
            </div>
          </Row>
        ) : null}

        {support.timeout ? (
          <div data-testid="step-run-settings-timeout">
            <Row
              title="Timeout"
              description={`Default ${support.timeout.default} s · at most ${support.timeout.max} s`}
              control={
                <NumberField
                  id={fieldDomId(node.id, "settings.timeout_seconds")}
                  size="sm"
                  min={1}
                  max={support.timeout.max}
                  step="any"
                  inputMode="decimal"
                  suffix="s"
                  placeholder={String(support.timeout.default)}
                  aria-label="Timeout, in seconds"
                  aria-invalid={timeoutIssues.length > 0 || undefined}
                  value={timeoutText}
                  onChange={(text) => {
                    setTimeoutText(text);
                    if (!text.trim()) set({ timeout_seconds: null });
                    else if (Number.isFinite(Number(text))) set({ timeout_seconds: Number(text) });
                  }}
                  decrementLabel="Shorter timeout"
                  incrementLabel="Longer timeout"
                  className={cn(NUMBER_FIELD, "w-32")}
                />
              }
            />
            {timeoutIssues.length ? (
              <div className="px-4 pb-3">
                <FieldIssues issues={timeoutIssues} />
              </div>
            ) : null}
          </div>
        ) : null}

        {support.disabled ? (
          <div data-testid="step-run-settings-off">
            <Row
              title="Turn this step off"
              description="Runs pass straight through it · D"
              control={
                <ToggleSwitch
                  id={fieldDomId(node.id, "settings.disabled")}
                  checked={settings.disabled}
                  onToggle={() => set({ disabled: !settings.disabled })}
                  label="Turn this step off"
                />
              }
            />
            {offIssues.length ? (
              <div className="px-4 pb-3">
                <FieldIssues issues={offIssues} />
              </div>
            ) : null}
          </div>
        ) : null}
      </Group>
    </PanelSection>
  );
}
