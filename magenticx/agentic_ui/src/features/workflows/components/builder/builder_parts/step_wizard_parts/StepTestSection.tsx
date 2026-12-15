import * as React from "react";
import { CircleAlert, Loader2, Play, SquareArrowOutUpRight } from "lucide-react";

import { SMALL_BUTTON } from "@/shared/lib/consts/panel";
import { Group, PanelSection, Row } from "@/shared/ui/panel";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import type { StepWizardTest, WorkflowStepSample } from "@/shared/lib/types";
import { sampleLine } from "@/features/workflows/lib/testRun";
import { useTranslation } from "react-i18next";

/**
 * The step editor's Test step (plan 50 R7; the preview's `TestSection`):
 * **Execute this step** — a test run of the draft with this step alone
 * (`startAt = stopAt`), its upstream data from pins and the latest runs —
 * with where the shown output comes from, and **Pin its output** (test runs
 * then use it; live runs never do). A refusal says why under the rows: a
 * step to run first (`missing_upstream`, with a button opening it), steps
 * changed (`upstream_changed`, offering Execute step), the draft's issues.
 * A trigger's and an End step's Test also show the output and input
 * (`children`), as they have no Output & input step.
 */
export function StepTestSection({
  test,
  sample,
  loading,
  running,
  runError,
  children,
}: {
  test: StepWizardTest;
  sample: WorkflowStepSample | null;
  loading: boolean;
  running: boolean;
  runError: string | null;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation("workflows");
  const [pinError, setPinError] = React.useState<string | null>(null);
  const { execute, pin, pinnable } = test;
  const busy = execute.starting || running;
  const output = sample && !sample.execution.error ? sample.execution.output : undefined;
  const canPin = pinnable && (Boolean(pin) || output !== undefined) && !test.pinBusy;
  const line = sampleLine({
    sample,
    executeRunId: execute.runId,
    starting: execute.starting,
    running,
    loading,
    now: Date.now(),
  });

  const togglePin = async () => {
    setPinError(null);
    const message = pin ? await test.onUnpin() : await test.onPin(output ?? null, sample?.run.id ?? null);
    setPinError(message);
  };

  const pinDescription = !pinnable
    ? t("testSection.cantPin")
    : pin
      ? pin.sourceRunId
        ? t("testSection.pinFromRun")
        : t("testSection.pinTyped")
      : output === undefined
        ? t("testSection.pinNeedsOutput")
        : t("stepDetail.pinHint");

  const error = execute.error;
  const firstNode = error?.nodeIds[0] ?? null;
  return (
    <>
      <PanelSection label={t("stepDetail.test")} description={t("testSection.hint")}>
        <Group>
          <Row
            title={t("stepDetail.execute")}
            description={<span data-testid="step-test-line">{line}</span>}
            control={
              <button type="button" onClick={test.onExecute} disabled={busy} className={SMALL_BUTTON}>
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden />
                )}
                {t("stepDetail.executeButton")}
              </button>
            }
          />
          <Row
            title={t("stepDetail.pin")}
            description={pinDescription}
            control={
              <ToggleSwitch
                checked={Boolean(pin)}
                disabled={!canPin}
                focusableWhenDisabled
                onToggle={() => void togglePin()}
                label={t("stepDetail.pin")}
              />
            }
          />
        </Group>
        {error ? (
          <div
            role="alert"
            data-testid="step-test-error"
            data-code={error.code}
            className="mt-3 flex items-start gap-2 rounded-xl bg-destructive/[0.06] px-3 py-2.5 text-[13px] leading-5 text-destructive"
          >
            <CircleAlert className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden />
            <div className="min-w-0 flex-1 space-y-2">
              <p>{error.message}</p>
              {error.code === "draft_invalid" && error.issues.length ? (
                <ul className="list-disc space-y-0.5 pl-4 text-[12.5px]">
                  {error.issues.slice(0, 3).map((issue, index) => (
                    <li key={index}>
                      {issue.nodeId ? `${test.stepName(issue.nodeId)}: ` : ""}
                      {issue.message}
                    </li>
                  ))}
                </ul>
              ) : null}
              {error.code === "missing_upstream" && firstNode ? (
                <button type="button" onClick={() => test.onOpenStep(firstNode)} className={SMALL_BUTTON}>
                  <SquareArrowOutUpRight className="h-3.5 w-3.5" aria-hidden />
                  {t("ws.openNamed", { name: test.stepName(firstNode) })}
                </button>
              ) : null}
              {error.code === "upstream_changed" || error.code === "start_in_parallel_path" ? (
                <button type="button" onClick={test.onExecute} className={SMALL_BUTTON}>
                  <Play className="h-3.5 w-3.5" aria-hidden />
                  {t("canvasMenu.executeStep")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        {runError ? (
          <p role="status" className="mt-3 text-[13px] text-destructive">
            {runError}
          </p>
        ) : null}
        {pinError ? (
          <p role="alert" className="mt-3 text-[13px] text-destructive">
            {pinError}
          </p>
        ) : null}
      </PanelSection>
      {children}
    </>
  );
}
