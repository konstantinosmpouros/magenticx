import * as React from "react";
import { CircleAlert } from "lucide-react";

import { useIsMobile } from "@/shared/hooks/use-mobile";
import { cn } from "@/shared/lib/utils";
import { useToast } from "@/shared/hooks/use-toast";
import { toastError } from "@/shared/lib/toast";
import { Skeleton } from "@/shared/ui/skeleton";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import {
  loadWorkflowViewDirection,
  resolveWorkflowViewDirection,
  saveWorkflowViewDirection,
} from "@/shared/lib/workflowViewStorage";
import type {
  WorkflowExecutionPick,
  WorkflowGraphMenu,
  WorkflowInputDef,
  WorkflowLayoutDirection,
  WorkflowRunPanelTab,
  WorkflowViewPageProps,
} from "@/shared/lib/types";
import { useWorkflow } from "@/features/workflows/hooks/useWorkflow";
import { useWorkflowRun } from "@/features/workflows/hooks/useWorkflowRun";
import { useWorkflowOnScreen } from "@/features/workflows/hooks/useWorkflowOnScreen";
import { useWorkflowRuns } from "@/features/workflows/hooks/useWorkflowRuns";
import { useWorkflowSchedulePause } from "@/features/workflows/hooks/useWorkflowSchedulePause";
import { useWorkflowMutations } from "@/features/workflows/hooks/useWorkflowMutations";
import { useRunPanelWidth } from "@/features/workflows/hooks/useRunPanelWidth";
import { useElementWidth } from "@/features/workflows/hooks/useElementWidth";
import { sidePanelRoom } from "@/features/workflows/lib/canvasRoom";
import { RUN_PANEL_WIDTH } from "@/features/workflows/lib/consts";
import { latestExecution } from "@/features/workflows/lib/graph";
import { isLiveRunStatus } from "@/features/workflows/lib/runStatus";
import { RUN_STATUS_META } from "@/features/workflows/lib/status";
import { buildTimelineRows } from "@/features/workflows/lib/timeline";
import { isPinnableKind, isTestRun } from "@/features/workflows/lib/testRun";
import { runCameraFocus, runSheetSummary } from "@/features/workflows/lib/runView";
import { useRunSpec } from "@/features/workflows/hooks/useRunSpec";
import { useRunStepTest } from "@/features/workflows/hooks/useRunStepTest";
import { RunInputDialog } from "./workflow_view_parts/RunInputDialog";
import { RunPanel } from "./workflow_view_parts/RunPanel";
import { RunPicker } from "./workflow_view_parts/RunPicker";
import { RunSheet } from "./workflow_view_parts/RunSheet";
import { SectionBoundary } from "@/shared/ui/SectionBoundary";
import { StatusIcon } from "./workflow_view_parts/StatusChip";
import {
  NoRunsState,
  WorkflowLoadError,
  WorkflowViewSkeleton,
} from "./workflow_view_parts/ViewStates";
import { WorkflowHeader } from "./workflow_view_parts/WorkflowHeader";
import { useAfterSourceName } from "@/features/workflows/hooks/useAfterSourceName";
import { afterSourceIdOfSpec } from "@/features/workflows/lib/builder/workflowTrigger";
import { useTranslation } from "react-i18next";

// The graph brings React Flow along: its own chunk, fetched when a workflow first opens.
const loadWorkflowGraph = () => import("./workflow_view_parts/WorkflowGraph");
const WorkflowGraph = React.lazy(loadWorkflowGraph);

/** Stable empty inputs, so the Run dialog does not reset its form on every render. */
const NO_INPUTS: WorkflowInputDef[] = [];

function GraphFallback() {
  const { t } = useTranslation("workflows");
  return (
    <div
      className="absolute inset-0 grid place-items-center"
      aria-busy="true"
      aria-label={t("viewPage.loadingGraph")}
    >
      <div className="flex flex-col items-center gap-6">
        <Skeleton className="h-16 w-56 rounded-[1.15rem]" />
        <Skeleton className="h-16 w-56 rounded-[1.15rem]" />
      </div>
    </div>
  );
}

/**
 * The workflow view (plan 38, step 2), in place of the chat body: the header
 * (name, run picker, Cancel while live, Run ▸ with a form generated from the
 * spec's inputs), then the graph across the full height with the run's
 * overlay, and beside it the run panel (420px, resizable) — **Result**
 * first (what the run produced, where it failed or waits), **Steps** for the
 * timeline, and a step's detail docked in it (Test, Data; a graph node opens
 * its step there). On a phone (plan 50 R8) the header is one row, the graph
 * reads top → bottom, and the run panel lives in the run sheet: it peeks
 * (status, one line) and opens (drag handle or tap); a tapped node opens its
 * step in it.
 *
 * Room, not the screen, decides (plan 50, size guards): where the view's own
 * width (the app sidebar takes its share) cannot hold the panel beside a
 * canvas of `CANVAS_MIN_WIDTH`, the view stacks like the phone's — the
 * compact header, the run sheet over a full-width graph — keeping the
 * chosen orientation.
 *
 * The live camera (plan 50 R8, `WorkflowGraph` + `lib/runView`) follows the
 * step that started last while the run is live, shows the step whose detail
 * is open, and an ended run's failed step; a user's pan stops it, "Follow"
 * resumes it.
 *
 * Selection: until the user picks an execution the view follows the newest
 * one (so a live run walks along by itself); a pick — a timeline row or a
 * graph node — stops following, "Follow live" resumes it. A pick belongs to
 * its run, so opening another run starts following again. `runId` null shows
 * the latest run.
 *
 * Test runs (plan 50 R7) are labelled "Test" (header, run picker) and drawn
 * on the draft snapshot they ran (`useRunSpec`). A workflow never published
 * has no live version: Run ▸ becomes **Test run** and runs the draft (D2).
 */
export function WorkflowViewPage({
  workflowId,
  runId,
  onSelectRun,
  onEdit,
  onHistory,
  onDeleted,
}: WorkflowViewPageProps) {
  const { t } = useTranslation("workflows");
  const { toast } = useToast();
  const isMobile = useIsMobile();
  const { workflow, catalog, isLoading, error, setSchedule } = useWorkflow(workflowId);
  const setSchedulePaused = useWorkflowSchedulePause();
  const [scheduleBusy, setScheduleBusy] = React.useState(false);
  const { runs, hasMore, loadMore, isLoading: runsLoading, startRun, startTestRun } = useWorkflowRuns(workflowId);
  const shownRunId = runId ?? runs[0]?.id ?? null;
  const { run, view, error: runError, resume, cancel } = useWorkflowRun(shownRunId);
  const runSpec = useRunSpec(workflowId, run);
  useWorkflowOnScreen(workflowId, run, runs[0]);

  const [runDialogOpen, setRunDialogOpen] = React.useState(false);
  const [cancelling, setCancelling] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const { remove: removeWorkflow } = useWorkflowMutations();
  const [pick, setPick] = React.useState<WorkflowExecutionPick | null>(null);
  /** The phone's run sheet: open, or peeking. */
  const [sheetOpen, setSheetOpen] = React.useState(false);
  /** How much of the graph the run sheet covers (px), for the camera. */
  const [sheetCover, setSheetCover] = React.useState(0);
  const [panelTab, setPanelTab] = React.useState<WorkflowRunPanelTab>("result");
  const [stepOpen, setStepOpen] = React.useState(false);
  /** The orientation last chosen in this view's canvas menu (localStorage per workflow; never a version). */
  const [chosen, setChosen] = React.useState<{ id: string; direction: WorkflowLayoutDirection | null }>(() => ({
    id: workflowId,
    direction: loadWorkflowViewDirection(workflowId),
  }));
  // Another workflow: its own stored choice (read again, no effect needed).
  const storedOrientation = chosen.id === workflowId ? chosen.direction : loadWorkflowViewDirection(workflowId);
  const chooseOrientation = React.useCallback(
    (next: WorkflowLayoutDirection) => {
      setChosen({ id: workflowId, direction: next });
      saveWorkflowViewDirection(workflowId, next);
    },
    [workflowId],
  );
  const panelWidth = useRunPanelWidth();
  const [viewRef, viewWidth] = useElementWidth<HTMLDivElement>();
  const room = sidePanelRoom(viewWidth, panelWidth.width, RUN_PANEL_WIDTH.min);
  /** The phone's layout: on a phone, or where the panel and the canvas cannot both fit. */
  const stacked = isMobile || !room.fits;
  const stepTest = useRunStepTest({ workflowId, run, onOpenRun: onSelectRun });

  // Another run opens on its result.
  React.useEffect(() => {
    setPanelTab("result");
    setStepOpen(false);
  }, [shownRunId]);

  const runIsLive = Boolean(run && isLiveRunStatus(run.status));

  // A clock for durations: every second while the run is live, else twice a minute.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), runIsLive ? 1000 : 30_000);
    return () => window.clearInterval(timer);
  }, [runIsLive]);

  // Never published (D2): Run runs the draft as a test.
  const notLive = workflow?.liveVersionNo === null;
  // A test run's own graph; else the live spec (the draft before a first Publish).
  const spec = runSpec ?? workflow?.spec ?? (notLive ? workflow?.draft : null) ?? null;
  // "After a workflow" (plan 50 R9): the source's name for the run picker's "After <source>".
  const afterSourceName = useAfterSourceName(afterSourceIdOfSpec(workflow?.spec ?? workflow?.draft ?? null));
  const runnable = (notLive ? workflow?.draft : workflow?.spec) ?? null;
  const rows = React.useMemo(() => buildTimelineRows(view, spec, catalog), [view, spec, catalog]);
  // Desktop: the stored choice, else the spec's saved direction, else left → right.
  const orientation = resolveWorkflowViewDirection(storedOrientation, spec?.layout?.direction);
  const pickedId = pick && pick.runId === shownRunId ? pick.executionId : null;
  const following = pickedId === null;
  const selectedRow =
    (pickedId ? rows.find((row) => row.execution.executionId === pickedId) : null) ??
    rows[rows.length - 1] ??
    null;
  const selected = selectedRow?.execution ?? null;

  const choose = (executionId: string) => {
    if (!shownRunId) return;
    setPick({ runId: shownRunId, executionId });
    setPanelTab("steps");
    setStepOpen(true);
    if (stacked) setSheetOpen(true);
  };

  // The step whose detail shows (the phone: only while the sheet is open).
  const openedNodeId =
    panelTab === "steps" && stepOpen && (!stacked || sheetOpen) ? selected?.nodeId ?? null : null;
  const focus = runCameraFocus({ run, view: shownRunId ? view : null, spec, openedNodeId });
  const pinnable = React.useCallback(
    (kind: string) => isPinnableKind(kind, catalog.find((entry) => entry.kind === kind)),
    [catalog],
  );

  const chooseNode = (nodeId: string) => {
    const execution = latestExecution(view, nodeId);
    if (execution) choose(execution.executionId);
  };

  const copyText = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: done });
    } catch (err) {
      toastError(toast, t("viewPage.copyFailed"), err);
    }
  };

  // The graph's read-only canvas menu (right-click; a long press on a phone).
  const graphMenu: WorkflowGraphMenu = {
    mobile: isMobile,
    hasRun: Boolean(shownRunId),
    canEdit: Boolean(onEdit),
    canRun: Boolean(runnable),
    notLive,
    stepStateOf: (nodeId) => {
      const execution = shownRunId ? latestExecution(view, nodeId) : null;
      return { ran: Boolean(execution), hasOutput: execution?.output !== undefined && execution?.output !== null };
    },
    onDirection: chooseOrientation,
    onOpenEditor: () => onEdit?.(),
    onCopyRunId: () => {
      if (shownRunId) void copyText(shownRunId, t("viewPage.runIdCopied"));
    },
    onRunAgain: () => setRunDialogOpen(true),
    onOpenStep: chooseNode,
    onCopyOutput: (nodeId) => {
      const output = latestExecution(view, nodeId)?.output;
      if (output === undefined || output === null) return;
      void copyText(typeof output === "string" ? output : JSON.stringify(output, null, 2), t("viewPage.outputCopied"));
    },
  };

  const handleStart = async (inputs: Record<string, unknown>) => {
    const newRunId = await (notLive ? startTestRun : startRun)(inputs);
    setPick(null);
    setPanelTab("result");
    setStepOpen(false);
    onSelectRun(newRunId);
  };

  const handleCancel = async () => {
    setCancelling(true);
    try {
      await cancel();
    } catch (err) {
      toastError(toast, t("viewPage.cancelFailed"), err);
    } finally {
      setCancelling(false);
    }
  };

  // Delete from the ⋯ menu, after the confirm: the dialog stays open (and
  // says why) if it fails; on success the caller leaves the gone workflow.
  const handleDelete = async () => {
    try {
      await removeWorkflow(workflowId);
    } catch (err) {
      toastError(toast, t("viewPage.deleteFailed"), err);
      throw err;
    }
    toast({ title: t("viewPage.deleted") });
    onDeleted?.();
  };

  // Pause / resume from the header: shown at once, rolled back on failure.
  const handleSchedulePaused = async (paused: boolean) => {
    const current = workflow?.schedule;
    if (!current) return;
    setScheduleBusy(true);
    try {
      await setSchedulePaused(workflowId, current, paused, setSchedule);
    } catch (err) {
      toastError(
        toast,
        paused ? t("viewPage.pauseFailed") : t("viewPage.resumeFailed"),
        err,
      );
    } finally {
      setScheduleBusy(false);
    }
  };

  if (isLoading && !workflow) return <WorkflowViewSkeleton />;
  if (error && !workflow) return <WorkflowLoadError message={error} />;
  if (!workflow) return <WorkflowViewSkeleton />;

  const name = spec?.name || workflow.name;
  const noRuns = !runsLoading && runs.length === 0;

  let panel: React.ReactNode;
  if (noRuns) {
    panel = <NoRunsState onRun={() => setRunDialogOpen(true)} />;
  } else if (!run) {
    panel = (
      <div className="space-y-3 p-5" aria-busy="true" aria-label={t("viewPage.loadingRun")}>
        <Skeleton className="h-8 w-40 rounded-xl" />
        <div className="grid grid-cols-2 gap-2">
          <Skeleton className="h-16 rounded-xl" />
          <Skeleton className="h-16 rounded-xl" />
        </div>
        <Skeleton className="h-40 rounded-xl" />
      </div>
    );
  } else {
    panel = (
      <RunPanel
        run={run}
        view={view}
        rows={rows}
        now={now}
        tab={panelTab}
        onTab={(next) => {
          setPanelTab(next);
          if (next === "result") setStepOpen(false);
        }}
        selectedRow={selectedRow}
        stepOpen={stepOpen}
        onOpenStep={choose}
        onCloseStep={() => setStepOpen(false)}
        following={following}
        onFollow={() => setPick(null)}
        isLive={runIsLive}
        onResume={resume}
        test={stepTest}
        pinnable={pinnable}
      />
    );
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div ref={viewRef} className="flex h-full flex-col bg-background" data-layout={stacked ? "stacked" : "side"}>
        <WorkflowHeader
          name={name}
          description={spec?.description || workflow.description}
          picker={
            runs.length ? (
              <RunPicker
                runs={runs}
                selectedRunId={shownRunId}
                onSelect={onSelectRun}
                hasMore={hasMore}
                loadingMore={runsLoading}
                onLoadMore={loadMore}
                now={now}
                compact={stacked}
                sourceName={afterSourceName}
              />
            ) : null
          }
          onCancel={runIsLive ? () => void handleCancel() : undefined}
          cancelling={cancelling}
          onRun={() => setRunDialogOpen(true)}
          runDisabled={!runnable}
          runLabel={notLive ? t("canvasMenu.testRun") : undefined}
          runTip={notLive ? t("viewPage.testRunTip") : undefined}
          testRun={isTestRun(run)}
          onEdit={onEdit}
          onHistory={onHistory}
          onDelete={onDeleted ? () => setConfirmDelete(true) : undefined}
          schedule={workflow.schedule ?? null}
          now={now}
          onSetSchedulePaused={(paused) => void handleSchedulePaused(paused)}
          scheduleBusy={scheduleBusy}
          compact={stacked}
        />

        {runError ? (
          <p
            role="alert"
            className="mx-4 mt-2 flex flex-shrink-0 items-center gap-2 rounded-xl bg-destructive/[0.08] px-3 py-2 text-xs text-destructive sm:mx-6"
          >
            <CircleAlert className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
            {runError}
          </p>
        ) : null}

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="relative min-w-0 flex-1 bg-muted/[0.18]" data-testid="workflow-graph-pane">
            {spec ? (
              <SectionBoundary label={t("sections.graph")}>
                <React.Suspense fallback={<GraphFallback />}>
                  <WorkflowGraph
                    spec={spec}
                    schedule={workflow.schedule ?? null}
                    view={shownRunId ? view : null}
                    catalog={catalog}
                    selectedNodeId={openedNodeId}
                    onSelectNode={chooseNode}
                    direction={isMobile ? "TB" : orientation}
                    focus={focus}
                    live={runIsLive}
                    bottomInset={stacked ? sheetCover : 0}
                    runKey={shownRunId}
                    onFollow={() => setPick(null)}
                    menu={graphMenu}
                  />
                </React.Suspense>
              </SectionBoundary>
            ) : (
              <p className="absolute inset-0 grid place-items-center px-6 text-center text-sm text-muted-foreground">
                {t("viewPage.noDefinition")}
              </p>
            )}
            {stacked && run ? (
              <RunSheet
                open={sheetOpen}
                onOpenChange={setSheetOpen}
                onCoveredChange={setSheetCover}
                icon={<StatusIcon meta={RUN_STATUS_META[run.status]} className="h-4 w-4" />}
                {...runSheetSummary({ run, view, spec })}
              >
                <SectionBoundary label={t("sections.run")}>{panel}</SectionBoundary>
              </RunSheet>
            ) : null}
            {stacked && noRuns && spec ? (
              <div className="absolute inset-x-0 bottom-0 z-10 rounded-t-[1.6rem] border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-[0_-18px_48px_-28px_hsl(var(--foreground)/0.5)]">
                <NoRunsState compact onRun={() => setRunDialogOpen(true)} />
              </div>
            ) : null}
          </div>
          {!stacked ? (
            <aside
              ref={panelWidth.panelRef}
              aria-label={t("sections.runPanel")}
              className={cn(
                "relative flex min-w-0 flex-shrink-0 flex-col border-l border-border/60 bg-card",
                !panelWidth.dragging &&
                  "transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              )}
              style={{ width: room.width }}
            >
              <div
                {...panelWidth.separatorProps}
                className="group absolute inset-y-0 -left-1.5 z-20 flex w-3 cursor-col-resize justify-center focus-visible:outline-none"
              >
                <span
                  aria-hidden
                  className={cn(
                    "h-full w-px bg-transparent transition-colors group-hover:bg-primary/50 group-focus-visible:bg-primary",
                    panelWidth.dragging && "bg-primary",
                  )}
                />
                <span
                  aria-hidden
                  className={cn(
                    "absolute top-1/2 h-10 w-1 -translate-y-1/2 rounded-full bg-muted-foreground/25 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100",
                    panelWidth.dragging && "opacity-100",
                  )}
                />
              </div>
              {panel}
            </aside>
          ) : null}
        </div>
      </div>

      <RunInputDialog
        open={runDialogOpen}
        onOpenChange={setRunDialogOpen}
        workflowName={name}
        inputs={runnable?.inputs ?? NO_INPUTS}
        onStart={handleStart}
        test={notLive}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={name.trim() ? t("viewPage.deleteTitle", { name: name.trim() }) : t("viewPage.deleteTitleUnnamed")}
        description={t("viewPage.deleteBody")}
        confirmLabel={t("header.deleteWorkflow")}
        onConfirm={handleDelete}
      />

    </TooltipProvider>
  );
}

export default WorkflowViewPage;
