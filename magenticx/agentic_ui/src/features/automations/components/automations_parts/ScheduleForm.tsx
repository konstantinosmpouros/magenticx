import * as React from "react";
import { Building2, CircleAlert, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type {
  Agent,
  ApprovalMode,
  ScheduleFormInitial,
  ScheduleFormPayload,
  TaskTargetMode,
} from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { Segmented } from "@/shared/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { ApprovalRadioList } from "@/features/automations/components/automations_parts/ApprovalRadioList";
import { ScheduleTimingStep } from "@/features/automations/components/automations_parts/ScheduleTimingStep";
import { useScheduleTiming } from "@/features/automations/hooks/useScheduleTiming";
import { scheduleEnd } from "@/features/automations/lib/rows";
import { GHOST_BUTTON, PRIMARY_BUTTON } from "@/features/automations/lib/styles";

type ScheduleFormProps = {
  agents: Agent[];
  // Pre-fill the form (editing a task or importing a template). Tools are
  // agent-declared, not carried per task.
  initial?: ScheduleFormInitial;
  submitLabel?: string;
  submitting: boolean;
  /** The server's answer to the last submit, shown above the actions. */
  submitError?: string | null;
  onSubmit: (payload: ScheduleFormPayload) => void;
  onCancel: () => void;
};

// Where each run's answer lands. The labels say it; no hint line under them.
const TARGET_MODES: readonly TaskTargetMode[] = ["fresh", "bound"];

const fieldClass =
  "w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/80 focus-visible:border-primary/60 focus-visible:ring-4 focus-visible:ring-primary/15 aria-[invalid=true]:border-destructive aria-[invalid=true]:focus-visible:ring-destructive/15";

type StepState = "idle" | "done" | "error";

/**
 * One numbered step of the panel. Its number fills in once the step is
 * complete and turns the destructive colour when a submit found a problem in
 * it, so the step to fix reads at a glance (colour plus the field's message).
 */
function Step({
  step,
  title,
  state,
  children,
}: {
  step: number;
  title: string;
  state: StepState;
  children: React.ReactNode;
}) {
  return (
    <section
      className="flex gap-3 border-t border-border/60 py-4 first:border-t-0 first:pt-1"
      data-step={step}
      data-state={state}
    >
      <span
        aria-hidden
        className={cn(
          "grid h-6 w-6 flex-shrink-0 place-items-center rounded-full border text-xs font-semibold transition-colors duration-200",
          state === "done" && "border-transparent bg-primary text-primary-foreground",
          state === "error" && "border-destructive text-destructive",
          state === "idle" && "border-border text-muted-foreground",
        )}
      >
        {step}
      </span>
      <div className="min-w-0 flex-1 space-y-2.5">
        <h3 className="pt-0.5 text-sm font-semibold text-foreground">{title}</h3>
        {children}
      </div>
    </section>
  );
}

function Field({
  label,
  htmlFor,
  optional,
  error,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  optional?: boolean;
  error?: string | null;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = useTranslation(["automations", "common"]);
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[12.5px] text-muted-foreground">
        {label}
        {optional ? <span className="font-normal text-muted-foreground"> {t("form.optional")}</span> : null}
      </label>
      {children}
      {error ? (
        <p className="flex items-center gap-1 text-xs text-destructive" role="alert">
          <CircleAlert className="h-3 w-3 flex-shrink-0" aria-hidden />
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

type Errors = Partial<Record<"agent" | "prompt" | "approval", string>>;

/**
 * The schedule form, in four numbered steps: Task (agent, instruction, an
 * optional name), Timing (one Repeats choice, its fields, a summary with the
 * next runs; ScheduleTimingStep), Results (where each run's answer lands, and
 * whether the phone is told) and
 * Approvals. Shared by
 * create, edit and a template's pre-filled create; its footer (Cancel and
 * the submit) stays put while the steps scroll.
 */
export default function ScheduleForm({
  agents,
  initial,
  submitLabel,
  submitting,
  submitError,
  onSubmit,
  onCancel,
}: ScheduleFormProps) {
  const { t } = useTranslation(["automations", "common"]);
  const init = initial;
  const activeAgents = React.useMemo(() => agents.filter((a) => a.isActive), [agents]);
  const agentOptions = activeAgents.length ? activeAgents : agents;
  const [agentId, setAgentId] = React.useState<string>(
    init?.agentId ?? activeAgents[0]?.id ?? agents[0]?.id ?? "",
  );
  const [title, setTitle] = React.useState(init?.title ?? "");
  const [prompt, setPrompt] = React.useState(init?.prompt ?? "");
  const [targetMode, setTargetMode] = React.useState<TaskTargetMode>(
    (init?.targetMode as TaskTargetMode) ?? "fresh",
  );
  // No default for a new automation: you decide which tool calls may pause a
  // run nobody is watching (plan 39). An edited one opens on its own.
  const [approvalMode, setApprovalMode] = React.useState<ApprovalMode | null>(init?.approvalMode ?? null);
  const [notify, setNotify] = React.useState(init?.notify ?? true);
  const [attempted, setAttempted] = React.useState(false);
  // The summary's "now", refreshed every 30 s so the next runs stay true.
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const timing = useScheduleTiming(init, now);
  // An end is given in the chat; here it is seen, and taken away.
  const end = init ? scheduleEnd(init) : null;
  const [endRemoved, setEndRemoved] = React.useState(false);

  const errors: Errors = {};
  if (!agentId) errors.agent = t("form.errors.agent");
  if (!prompt.trim()) errors.prompt = t("form.errors.prompt");
  if (!approvalMode) errors.approval = t("form.errors.approval");
  const shown = attempted ? errors : {};
  const shownTiming = attempted ? timing.errors : {};
  const stepState = (problems: (string | undefined)[], complete: boolean): StepState =>
    problems.some(Boolean) ? "error" : complete ? "done" : "idle";
  const taskState = stepState([shown.agent, shown.prompt], Boolean(agentId && prompt.trim()));
  const timingState = stepState(Object.values(shownTiming), Object.keys(timing.errors).length === 0);
  const approvalState = stepState([shown.approval], Boolean(approvalMode));

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (Object.keys(errors).length || Object.keys(timing.errors).length) {
      // Bring the first problem into view.
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>("[data-task-form] [aria-invalid='true']")?.focus();
      });
      return;
    }
    onSubmit({
      agentId,
      prompt: prompt.trim(),
      title: title.trim() || undefined,
      targetMode,
      approvalMode: approvalMode ?? "ask_changes",
      notify,
      ...(endRemoved ? { clearEnd: true } : {}),
      ...timing.payloadFields(),
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      data-task-form
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="scrollbar-muted min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
        <Step step={1} title={t("form.steps.task")} state={taskState}>
          <Field label={t("form.agent")} htmlFor="task-agent" error={shown.agent}>
            <Select value={agentId} onValueChange={setAgentId}>
              <SelectTrigger
                id="task-agent"
                data-tour="schedule-agent"
                aria-invalid={Boolean(shown.agent)}
                className="h-10 rounded-xl border-border bg-background px-3 focus:ring-0 focus-visible:ring-4 focus-visible:ring-primary/15 focus-visible:ring-offset-0 aria-[invalid=true]:border-destructive"
              >
                <SelectValue placeholder={t("form.chooseAgent")} />
              </SelectTrigger>
              <SelectContent className="z-[93] rounded-xl border border-border/60 bg-popover shadow-lg">
                {agentOptions.map((agent) => {
                  const Icon = agent.icon ?? Building2;
                  return (
                    <SelectItem key={agent.id} value={agent.id} className="rounded-lg">
                      <span className="flex items-center gap-2">
                        <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                        {agent.name}
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </Field>

          <Field label={t("form.instruction")} htmlFor="task-prompt" error={shown.prompt}>
            <textarea
              id="task-prompt"
              data-tour="schedule-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={t("form.instructionPlaceholder")}
              rows={3}
              aria-invalid={Boolean(shown.prompt)}
              className={cn(fieldClass, "min-h-[5rem] resize-y leading-relaxed")}
            />
          </Field>

          <Field label={t("form.name")} htmlFor="task-title" optional>
            <input
              id="task-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("form.namePlaceholder")}
              className={fieldClass}
            />
          </Field>
        </Step>

        <Step step={2} title={t("form.steps.timing")} state={timingState}>
          <ScheduleTimingStep timing={timing} shown={shownTiming} now={now} />
          {end ? (
            <div className="flex items-center justify-between gap-4 text-[13px]" aria-live="polite">
              <p className="min-w-0 text-foreground">{endRemoved ? t("form.endRemoved") : t("schedule.ends.line", { end })}</p>
              {endRemoved ? null : (
                <button type="button" onClick={() => setEndRemoved(true)} className={GHOST_BUTTON}>
                  {t("form.removeEnd")}
                </button>
              )}
            </div>
          ) : null}
        </Step>

        <Step step={3} title={t("form.steps.results")} state="done">
          <Segmented
            ariaLabel={t("form.steps.results")}
            value={targetMode}
            options={TARGET_MODES.map((id) => ({ id, label: t(`target.${id}`) }))}
            onChange={setTargetMode}
          />
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-foreground">{t("form.notifyMe")}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{t("form.notifyMeHint")}</p>
            </div>
            <ToggleSwitch checked={notify} onToggle={() => setNotify(!notify)} label={t("form.notifyMe")} />
          </div>
        </Step>

        <Step step={4} title={t("form.steps.approvals")} state={approvalState}>
          <ApprovalRadioList
            value={approvalMode}
            onChange={setApprovalMode}
            invalid={Boolean(shown.approval)}
          />
          {shown.approval ? (
            <p className="flex items-center gap-1 text-xs text-destructive" role="alert">
              <CircleAlert className="h-3 w-3 flex-shrink-0" aria-hidden />
              {shown.approval}
            </p>
          ) : null}
        </Step>
      </div>

      {/* Sticky footer. */}
      <div className="flex-shrink-0 border-t border-border bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
        {submitError ? (
          <p
            className="mb-3 flex items-start gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            <CircleAlert className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden />
            {submitError}
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className={cn(
              GHOST_BUTTON,
              "h-10 px-4 text-sm max-sm:flex-1 max-sm:border max-sm:border-border",
            )}
          >
            {t("common:actions.cancel")}
          </button>
          <button
            type="submit"
            data-tour="schedule-save"
            disabled={submitting}
            className={cn(PRIMARY_BUTTON, "h-10 max-sm:flex-[2]")}
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {submitLabel ?? t("dialog.createSchedule")}
          </button>
        </div>
      </div>
    </form>
  );
}
