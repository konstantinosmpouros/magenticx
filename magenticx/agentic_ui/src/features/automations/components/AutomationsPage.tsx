import * as React from "react";
import { useReducedMotion } from "framer-motion";
import { CircleAlert, Plus } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type {
  Agent,
  AutomationSort,
  AutomationStatusFilter,
  AutomationTemplate,
  AutomationsArea,
  ScheduleAutomationItem,
  ScheduleFormInitial,
  ScheduledTask,
  ScheduledTaskCreatePayload,
  ScheduledTaskUpdatePayload,
  Workflow,
  WorkflowAutomationItem,
  WorkflowRunTick,
} from "@/shared/lib/types";
import { useToast } from "@/shared/hooks/use-toast";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import { cn } from "@/shared/lib/utils";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { UnderlineTabs } from "@/shared/ui/underline-tabs";
import {
  AutomationList,
  AutomationListSkeleton,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { AutomationToolbar } from "@/features/automations/components/automations_parts/AutomationToolbar";
import { EmptyState } from "@/features/automations/components/automations_parts/EmptyState";
import { ErrorState } from "@/features/automations/components/automations_parts/ErrorState";
import { NoMatch } from "@/features/automations/components/automations_parts/NoMatch";
import { RowActionSheetProvider } from "@/features/automations/components/automations_parts/RowActionSheet";
import { ScheduleRow } from "@/features/automations/components/automations_parts/ScheduleRow";
import { ScheduleDialog } from "@/features/automations/components/automations_parts/ScheduleDialog";
import { TemplateSection } from "@/features/automations/components/automations_parts/TemplateSection";
import { WorkflowsArea } from "@/features/automations/components/automations_parts/WorkflowsArea";
import {
  DEFAULT_SORT,
  filterAutomations,
  sortAutomations,
  statusFilterCounts,
} from "@/features/automations/lib/filters";
import {
  AUTOMATION_AREAS,
  areaKind,
  automationItemId,
  automationKind,
} from "@/features/automations/lib/kinds";
import { scheduleName } from "@/features/automations/lib/rows";
import { PRIMARY_BUTTON } from "@/features/automations/lib/styles";
import { findTemplate } from "@/features/automations/lib/templates";
import {
  CardLayoutProvider,
  useCardLayoutWindow,
} from "@/features/automations/hooks/useCardLayoutWindow";

type AutomationsPageProps = {
  /** The area shown (`?view=`): Schedules (the default) or Workflows. */
  area?: AutomationsArea;
  /** Switch areas; the route keeps the choice in the URL. */
  onAreaChange?: (area: AutomationsArea) => void;
  /** The Schedules area's cards. */
  items: ScheduleAutomationItem[];
  loading: boolean;
  error?: string | null;
  agents: Agent[];
  onCreate: (payload: ScheduledTaskCreatePayload) => Promise<ScheduledTask>;
  onUpdate: (taskId: string, payload: ScheduledTaskUpdatePayload) => Promise<ScheduledTask>;
  onDelete: (taskId: string) => Promise<void>;
  onOpenResult: (conversationId: string, agentId?: string | null) => void;
  /** Re-fetch after a load error; the "Try again" button hides without it. */
  onRetry?: () => void;
  /**
   * Open the create form with this agent chosen — an agent's "Schedule it"
   * (`?agent=`). Read once per id; `onCreateForAgentHandled` lets the route
   * drop it, so a refresh or Back does not open the form again.
   */
  createForAgentId?: string | null;
  onCreateForAgentHandled?: () => void;
  /** The same, for a template (`?template=`): the form opens filled in from it. */
  createFromTemplateId?: string | null;
  onCreateFromTemplateHandled?: () => void;
  // ---- the Workflows area ----
  workflows?: Workflow[];
  workflowsLoading?: boolean;
  workflowsError?: string | null;
  onRetryWorkflows?: () => void;
  /** Open the builder on a new workflow (`/workflows/new`). */
  onNewWorkflow?: () => void;
  /** Open a workflow's view (`/workflows/:id`). */
  onOpenWorkflow?: (workflowId: string) => void;
  /** Open one run of a workflow (`/workflows/:id/runs/:runId`): a row's status chip. */
  onOpenWorkflowRun?: (workflowId: string, runId: string) => void;
  /** Each workflow's last runs, oldest first, by id: the rows' run strips. */
  workflowRunStrips?: Readonly<Record<string, readonly WorkflowRunTick[]>>;
  /** Open the builder on a workflow (`/workflows/:id/edit`). */
  onEditWorkflow?: (workflowId: string) => void;
  /**
   * "Run now": starts a run when the workflow needs no inputs, else opens its
   * view. Rejects with a message to show.
   */
  onRunWorkflow?: (workflowId: string) => Promise<void>;
  /** Delete a workflow (after the in-page confirm). Rejects with a message to show. */
  onDeleteWorkflow?: (workflowId: string) => Promise<void>;
  /**
   * Pause (true) or resume (false) a workflow's schedule, shown at once and
   * rolled back on failure. Rejects with a message to show.
   */
  onSetWorkflowSchedulePaused?: (workflowId: string, paused: boolean) => Promise<void>;
  /** Open the builder on an unsaved Workflow builder draft (`/workflows/:id/edit`). */
  onOpenWorkflowDraft?: (workflowId: string) => void;
  /** Open the conversation a draft was made in (its ⋯ "Open the chat"). */
  onOpenDraftChat?: (conversationId: string) => void;
  /** Delete a draft (after the in-page confirm). Rejects with a message to show. */
  onDeleteWorkflowDraft?: (workflowId: string) => Promise<void>;
};

type FormState =
  | { open: false }
  | {
      open: true;
      mode: "create" | "edit";
      key: string;
      initial?: ScheduleFormInitial;
      taskId?: string;
      /** The template it was filled from: the panel's "From template" line. */
      templateLabel?: string;
    };

/** How long a just-created row stays highlighted (its pulse is shorter). */
const HIGHLIGHT_MS = 1600;

const errorMessage = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : i18n.t("automations:errors.generic");

function templateInitial(template: AutomationTemplate): ScheduleFormInitial {
  // No agentId — the form defaults the agent; tools are agent-declared, not per-task.
  return {
    title: template.label,
    prompt: template.instructions,
    targetMode: template.targetMode,
    scheduleKind: template.scheduleKind,
    scheduleSpec: template.scheduleSpec,
  };
}

/** Re-render on a timer so countdowns ("in 4 min") stay true. */
function useNow(intervalMs: number): Date {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const noop = () => {};
/** Stable, so the workflow rows are not re-derived on every render. */
const NO_WORKFLOWS: Workflow[] = [];

/**
 * The Automations page, the home of both kinds of automation: a header with
 * the title and the tab's create action (New schedule / New workflow), the
 * tabs (Schedules | Workflows, kept in the URL as `?view=`) with search,
 * filter and sort, then the tab itself.
 *
 * The two areas stay separate (plan 50 R1): never one merged list. Both are
 * one bordered list of rows in the same anatomy (icon tile, name over one
 * meta line, then on the right one compact status chip, a quick action and a
 * ⋯ menu — a bottom sheet with a drag handle on a phone).
 *
 * Schedules: your schedules, then "Templates". With nothing yet, a short
 * empty state sits above the full template grid. New schedule, a template, a
 * row or its Edit open the schedule panel (a centred dialog; a bottom sheet on
 * phones), filled in from the template or the schedule; after a create, the
 * new row scrolls into view and pulses once.
 *
 * Workflows: a run strip (the last runs), the newest run's chip (opens that
 * run), a quick Run, and Run / Open / Edit in builder / Pause or Resume
 * schedule / Delete (behind a confirm) in the menu; a click on the row opens
 * it; "New workflow" opens the start page (`/workflows/new`). A workflow is
 * scheduled through its own start node, never from the Schedules tab.
 * Unsaved Workflow builder drafts sit above them under "Drafts" (Open, Open
 * the chat, Delete draft behind a confirm); a published workflow edited since
 * says "Unpublished changes".
 *
 * Esc never closes the page: it is a route, left by the sidebar or Back. Esc
 * belongs to whatever overlay is on top (the schedule panel, a confirm, a
 * menu), and with none open it does nothing (the app-wide rule,
 * `shared/lib/shortcuts.ts` "ui.escape").
 */
export default function AutomationsPage({
  items,
  loading,
  error,
  agents,
  onCreate,
  onUpdate,
  onDelete,
  onOpenResult,
  onRetry,
  createForAgentId = null,
  onCreateForAgentHandled,
  createFromTemplateId = null,
  onCreateFromTemplateHandled,
  area = "schedules",
  onAreaChange = noop,
  workflows = NO_WORKFLOWS,
  workflowsLoading = false,
  workflowsError = null,
  onRetryWorkflows,
  onNewWorkflow = noop,
  onOpenWorkflow = noop,
  onOpenWorkflowRun,
  workflowRunStrips,
  onEditWorkflow = noop,
  onRunWorkflow,
  onDeleteWorkflow,
  onSetWorkflowSchedulePaused,
  onOpenWorkflowDraft = noop,
  onOpenDraftChat,
  onDeleteWorkflowDraft,
}: AutomationsPageProps) {
  const { t } = useTranslation("automations");
  const reduceMotion = useReducedMotion() ?? false;
  const { toast } = useToast();
  const now = useNow(30000);
  const [filter, setFilter] = React.useState<AutomationStatusFilter>("all");
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<AutomationSort>(DEFAULT_SORT);
  // Another area is another list: its search starts empty.
  const [queryArea, setQueryArea] = React.useState(area);
  if (queryArea !== area) {
    setQueryArea(area);
    setQuery("");
  }
  const [form, setForm] = React.useState<FormState>({ open: false });
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<ScheduledTask | null>(null);
  const [highlightId, setHighlightId] = React.useState<string | null>(null);
  const [workflowDeleteTarget, setWorkflowDeleteTarget] = React.useState<Workflow | null>(null);
  const [draftDeleteTarget, setDraftDeleteTarget] = React.useState<Workflow | null>(null);
  // Rows animate their layout only after a user-made change (plan 45): a
  // filter, search, sort or area change opens the window here; the actions
  // that reorder or remove a row call `armLayout`. A poll never does.
  const { armed: layoutArmed, arm: armLayout } = useCardLayoutWindow(
    `${area}|${filter}|${query}|${sort}`,
  );

  // The just-created highlight is a moment, not a state.
  React.useEffect(() => {
    if (!highlightId) return;
    const timer = window.setTimeout(() => setHighlightId(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlightId]);

  const openCreate = () => {
    setSubmitError(null);
    setForm({ open: true, mode: "create", key: `create-${Date.now()}` });
  };
  const openTemplate = (template: AutomationTemplate) => {
    setSubmitError(null);
    setForm({
      open: true,
      mode: "create",
      key: `tpl-${template.id}-${Date.now()}`,
      initial: templateInitial(template),
      templateLabel: template.label,
    });
  };

  // "Schedule it" from an agent's page. An id the form's list does not have
  // (deleted since) still opens the form, on its default agent.
  React.useEffect(() => {
    if (!createForAgentId) return;
    const known = agents.some((agent) => agent.id === createForAgentId);
    setSubmitError(null);
    setForm({
      open: true,
      mode: "create",
      key: `create-${createForAgentId}-${Date.now()}`,
      initial: known ? { agentId: createForAgentId } : undefined,
    });
    onCreateForAgentHandled?.();
    // Once per id: the agent list or the callback changing must not reopen it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createForAgentId]);

  // A template link. An unknown id opens nothing; the parameter is dropped either way.
  React.useEffect(() => {
    if (!createFromTemplateId) return;
    const template = findTemplate(createFromTemplateId);
    if (template) openTemplate(template);
    onCreateFromTemplateHandled?.();
    // Once per id, like the agent link above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createFromTemplateId]);

  const openEdit = (task: ScheduledTask) => {
    setSubmitError(null);
    setForm({
      open: true,
      mode: "edit",
      key: `edit-${task.id}-${Date.now()}`,
      initial: task,
      taskId: task.id,
    });
  };
  const closeForm = () => setForm({ open: false });

  const handleSubmit = async (payload: ScheduledTaskCreatePayload) => {
    if (!form.open) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      if (form.mode === "edit" && form.taskId) {
        await onUpdate(form.taskId, payload);
      } else {
        const created = await onCreate(payload);
        armLayout();
        // Land on the new row: make sure no filter or search hides it, then it
        // scrolls itself into view and pulses.
        setFilter("all");
        setQuery("");
        setHighlightId(automationItemId({ kind: "schedule", task: created }));
      }
      closeForm();
    } catch (err) {
      // Keep the form and its inputs; say what went wrong above the actions.
      setSubmitError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (task: ScheduledTask) => {
    const resume = task.status === "paused";
    armLayout();
    try {
      await onUpdate(task.id, { status: resume ? "active" : "paused" });
    } catch (err) {
      toastError(
        toast,
        t(resume ? "toasts.resumeFailed" : "toasts.pauseFailed"),
        err,
      );
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    armLayout();
    try {
      await onDelete(deleteTarget.id);
    } catch (err) {
      toastError(toast, t("toasts.deleteScheduleFailed"), err);
    }
  };

  const workflowItems = React.useMemo<WorkflowAutomationItem[]>(
    () => workflows.map((workflow) => ({ kind: "workflow", workflow })),
    [workflows],
  );

  const runWorkflow = async (workflowId: string) => {
    if (!onRunWorkflow) {
      onOpenWorkflow(workflowId);
      return;
    }
    try {
      await onRunWorkflow(workflowId);
    } catch (err) {
      toastError(toast, t("toasts.startWorkflowFailed"), err);
    }
  };

  const setWorkflowSchedulePaused = async (workflowId: string, paused: boolean) => {
    if (!onSetWorkflowSchedulePaused) return;
    armLayout();
    try {
      await onSetWorkflowSchedulePaused(workflowId, paused);
    } catch (err) {
      toastError(
        toast,
        t(paused ? "toasts.pauseFailed" : "toasts.resumeFailed"),
        err,
      );
    }
  };

  const confirmWorkflowDelete = async () => {
    if (!workflowDeleteTarget || !onDeleteWorkflow) return;
    armLayout();
    try {
      await onDeleteWorkflow(workflowDeleteTarget.id);
    } catch (err) {
      toastError(toast, t("toasts.deleteWorkflowFailed"), err);
    }
  };

  const confirmDraftDelete = async () => {
    if (!draftDeleteTarget || !onDeleteWorkflowDraft) return;
    armLayout();
    try {
      await onDeleteWorkflowDraft(draftDeleteTarget.id);
    } catch (err) {
      toastError(toast, t("toasts.deleteDraftFailed"), err);
    }
  };

  const createMeta = automationKind(areaKind(area));
  const onCreateInArea = area === "workflows" ? onNewWorkflow : openCreate;

  const counts = React.useMemo(() => statusFilterCounts(items), [items]);
  const visible = React.useMemo(
    () => sortAutomations(filterAutomations(items, filter, query), sort),
    [items, filter, query, sort],
  );
  const hasItems = items.length > 0;

  let body: React.ReactNode;
  if (area === "workflows") {
    body = (
      <WorkflowsArea
        items={workflowItems}
        loading={workflowsLoading}
        error={workflowsError}
        onRetry={onRetryWorkflows}
        now={now}
        reduceMotion={reduceMotion}
        onOpen={onOpenWorkflow}
        onOpenRun={onOpenWorkflowRun}
        runStrips={workflowRunStrips}
        onEdit={onEditWorkflow}
        onRunNow={runWorkflow}
        onSetSchedulePaused={onSetWorkflowSchedulePaused ? setWorkflowSchedulePaused : undefined}
        onDelete={(workflowId) =>
          setWorkflowDeleteTarget(workflows.find((workflow) => workflow.id === workflowId) ?? null)
        }
        onOpenDraft={onOpenWorkflowDraft}
        onOpenChat={onOpenDraftChat}
        onDeleteDraft={(workflowId) =>
          setDraftDeleteTarget(workflows.find((workflow) => workflow.id === workflowId) ?? null)
        }
        query={query}
        onQueryChange={setQuery}
        sort={sort}
      />
    );
  } else if (loading && !hasItems) {
    body = <AutomationListSkeleton label={t("page.loadingSchedules")} />;
  } else if (error && !hasItems) {
    body = <ErrorState message={error} onRetry={onRetry} />;
  } else if (!hasItems) {
    body = (
      <>
        <EmptyState />
        <TemplateSection compact={false} onUse={openTemplate} reduceMotion={reduceMotion} />
      </>
    );
  } else {
    body = (
      <>
        {error ? (
          <p
            className="mb-3 flex items-center gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            <CircleAlert className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
            {t("page.showingSaved", { error })}
          </p>
        ) : null}
        {visible.length === 0 ? (
          <NoMatch
            label={t("page.noSchedulesMatch")}
            actionLabel={t("page.showAll")}
            onClear={() => {
              setFilter("all");
              setQuery("");
            }}
          />
        ) : (
          <AutomationList label={t("page.yourSchedules")} reduceMotion={reduceMotion}>
            {visible.map((item, index) => {
              const id = automationItemId(item);
              return (
                <ScheduleRow
                  key={id}
                  item={item}
                  agents={agents}
                  now={now}
                  index={index}
                  reduceMotion={reduceMotion}
                  highlighted={highlightId === id}
                  onToggle={handleToggle}
                  onEdit={openEdit}
                  onDelete={setDeleteTarget}
                  onOpenResult={onOpenResult}
                />
              );
            })}
          </AutomationList>
        )}
        <div className="mt-7">
          <TemplateSection compact onUse={openTemplate} reduceMotion={reduceMotion} />
        </div>
      </>
    );
  }

  return (
    <TooltipProvider delayDuration={200}>
      <RowActionSheetProvider>
        <div className="relative flex h-full flex-col bg-background">
          {/* Page header: the title and the tab's create action. */}
          <header className="relative flex-shrink-0 px-4 pt-4 sm:px-8 sm:pt-10">
            <div className="mx-auto flex w-full max-w-[60rem] items-center gap-3">
              {/* On mobile the sidebar is an overlay sheet — once collapsed
                it's gone, and this page covers ChatHeader's own trigger.
                Mirror that md:hidden toggle here so there's always a way
                back to the sidebar from the Automations page. */}
              <SidebarTrigger
                aria-label={t("page.toggleSidebar")}
                className="-ml-2 inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
              />
              <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight text-foreground sm:text-[1.625rem] sm:leading-tight">
                {t("page.title")}
              </h1>
              <button
                type="button"
                data-tour={area === "schedules" ? "automations-new" : undefined}
                onClick={onCreateInArea}
                className={cn(PRIMARY_BUTTON, "h-9 max-[480px]:w-11 max-[480px]:px-0")}
              >
                <Plus className="h-4 w-4" aria-hidden />
                <span className="max-[480px]:sr-only">{createMeta.createLabel}</span>
              </button>
            </div>
            {/* The tabs left, the tools (search, filter, sort) right, over a hairline. */}
            <div className="mx-auto mt-4 flex w-full max-w-[60rem] flex-wrap-reverse items-center justify-between gap-x-2 gap-y-2 border-b border-border/60 sm:mt-5">
              <UnderlineTabs
                tabs={AUTOMATION_AREAS.map((entry) => ({ ...entry, label: t(`areas.${entry.id}`) }))}
                value={area}
                onChange={onAreaChange}
                label={t("page.areaTabs")}
                bordered={false}
                data-tour="automations-area"
              />
              <AutomationToolbar
                searchLabel={t(area === "workflows" ? "page.searchWorkflows" : "page.searchSchedules")}
                query={query}
                onQueryChange={setQuery}
                {...(area === "schedules" ? { filter, onFilterChange: setFilter, counts } : {})}
                sort={sort}
                onSortChange={setSort}
              />
            </div>
          </header>

          {/* Body */}
          <div className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-8">
            <div className="mx-auto w-full max-w-[60rem] pb-16 pt-5">
              <CardLayoutProvider value={layoutArmed}>{body}</CardLayoutProvider>
            </div>
          </div>
        </div>

        <ScheduleDialog
          open={form.open}
          mode={form.open ? form.mode : "create"}
          formKey={form.open ? form.key : "closed"}
          agents={agents}
          initial={form.open ? form.initial : undefined}
          templateLabel={form.open ? form.templateLabel : null}
          submitting={submitting}
          submitError={submitError}
          onSubmit={(payload) => void handleSubmit(payload)}
          onClose={closeForm}
        />

        <ConfirmDialog
          open={deleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          title={t("confirm.deleteSchedule.title")}
          description={
            <Trans
              t={t}
              i18nKey="confirm.deleteSchedule.body"
              values={{
                name: deleteTarget ? scheduleName(deleteTarget) : t("confirm.deleteSchedule.fallbackName"),
              }}
              components={{ name: <span className="font-medium text-foreground" /> }}
            />
          }
          confirmLabel={t("confirm.deleteSchedule.confirm")}
          onConfirm={confirmDelete}
        />

        <ConfirmDialog
          open={workflowDeleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setWorkflowDeleteTarget(null);
          }}
          title={t("confirm.deleteWorkflow.title")}
          description={
            <Trans
              t={t}
              i18nKey="confirm.deleteWorkflow.body"
              values={{ name: workflowDeleteTarget?.name || t("confirm.deleteWorkflow.fallbackName") }}
              components={{ name: <span className="font-medium text-foreground" /> }}
            />
          }
          confirmLabel={t("confirm.deleteWorkflow.confirm")}
          onConfirm={confirmWorkflowDelete}
        />

        <ConfirmDialog
          open={draftDeleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDraftDeleteTarget(null);
          }}
          title={t("confirm.deleteDraft.title")}
          description={
            <Trans
              t={t}
              i18nKey="confirm.deleteDraft.body"
              values={{ name: draftDeleteTarget?.name || t("confirm.deleteDraft.fallbackName") }}
              components={{ name: <span className="font-medium text-foreground" /> }}
            />
          }
          confirmLabel={t("confirm.deleteDraft.confirm")}
          onConfirm={confirmDraftDelete}
        />
      </RowActionSheetProvider>
    </TooltipProvider>
  );
}
