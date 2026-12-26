import * as React from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "framer-motion";
import { Command as CommandIcon, Loader2, Pencil, Plus, Settings2, StickyNote, Undo2 } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { toastError } from "@/shared/lib/toast";
import { discardAgentWorkflow, discardWorkflowChanges, saveAgentWorkflow } from "@/shared/lib/api";
import { isStaleDraft } from "@/features/workflows/hooks/useDraftAutosave";
import { useToast } from "@/shared/hooks/use-toast";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useLeaveGuard } from "@/shared/hooks/useLeaveGuard";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { CenterPanel, DockedPanel, PanelBody, PanelHeader } from "@/shared/ui/panel";
import { PANEL_WIDTH } from "@/shared/lib/consts/panel";
import { useElementWidth } from "@/features/workflows/hooks/useElementWidth";
import { sidePanelRoom } from "@/features/workflows/lib/canvasRoom";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type {
  BuilderEditorState,
  Workflow,
  WorkflowBuilderIssue,
  WorkflowBuilderSelection,
  WorkflowCasesChange,
  WorkflowLayoutDirection,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowNotify,
  WorkflowOrigin,
  WorkflowPlacement,
  WorkflowSchedule,
  WorkflowSpec,
  WorkflowTestRunError,
} from "@/shared/lib/types";
import { useCanvasMenu } from "@/features/workflows/hooks/useCanvasMenu";
import { useBuilderShortcuts } from "@/features/workflows/hooks/useBuilderShortcuts";
import { useStepDrag } from "@/features/workflows/hooks/useStepDrag";
import { useWorkflowDraft } from "@/features/workflows/hooks/useWorkflowDraft";
import { useDraftAutosave } from "@/features/workflows/hooks/useDraftAutosave";
import { usePublish } from "@/features/workflows/hooks/usePublish";
import { usePins } from "@/features/workflows/hooks/usePins";
import { useFindStepSample } from "@/features/workflows/hooks/useStepSample";
import { useStepExecute, useTestRun } from "@/features/workflows/hooks/useTestRun";
import { needsRunInputs } from "@/features/workflows/lib/inputs";
import { isPinnableKind } from "@/features/workflows/lib/testRun";
import { useWorkflowHistory } from "@/features/workflows/hooks/useWorkflowHistory";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { useProviderModels } from "@/shared/hooks/useProviderData";
import { defaultModelSpec } from "@/shared/lib/providers";
import { useWorkflowMutations } from "@/features/workflows/hooks/useWorkflowMutations";
import { useWorkflowValidation } from "@/features/workflows/hooks/useWorkflowValidation";
import { useWorkflowTools } from "@/features/workflows/hooks/useWorkflowTools";
import { nodeLabel } from "@/shared/lib/workflowKinds";
import {
  BAR_SECONDARY,
  FLOAT_PILL,
  MAX_NOTE_CHARS,
  MAX_NOTES,
  NOTE_PLACEHOLDER,
  PICKER_WIDTH,
} from "@/features/workflows/lib/builder/consts";
import { createNode, newNoteId, normalizeSpec, sameSpec, snap, withDefaultModel } from "@/features/workflows/lib/builder/draft";
import { offState, settingsChange, toggleOffAction } from "@/features/workflows/lib/builder/stepSettings";
import { publishState } from "@/features/workflows/lib/builder/draftState";
import { WorkflowDraftContext } from "@/features/workflows/lib/builder/secretHeaders";
import {
  layoutSpec,
  layoutSpecTB,
  nextNodePosition,
  phoneDisplayPositions,
  phoneNotePositions,
  specBoxes,
  specHandleTop,
} from "@/features/workflows/lib/builder/flow";
import { alignSelection, compactSpacing, distributeSelection, straightenBranches } from "@/features/workflows/lib/layout";
import { NODE_CARD, nodeBranches, nodeHasPlainOut } from "@/features/workflows/lib/nodeCard";
import { TOOL_KIND, canConnect, kindInfoOf } from "@/features/workflows/lib/builder/graph";
import { fieldDomId, newEdgeId } from "@/features/workflows/lib/builder/ids";
import { placeStep } from "@/features/workflows/lib/builder/placement";
import { canvasMenuSections, canvasMenuTitle } from "@/features/workflows/lib/builder/canvasMenu";
import { checkSpec, issueCountByNode, mergeIssues } from "@/features/workflows/lib/builder/validate";
import { settingsStepOfIssue, wizardStepOfIssue, workflowOrder } from "@/features/workflows/lib/builder/wizardSteps";
import { KindTile } from "../workflow_parts/KindTile";
import { RunInputDialog } from "../workflow_view_parts/RunInputDialog";
import type { BuilderCanvasApi } from "./builder_parts/BuilderCanvas";
import { BuilderBanners } from "./builder_parts/BuilderBanners";
import { BuilderHeader } from "./builder_parts/BuilderHeader";
import { CanvasMenuSheet } from "./builder_parts/CanvasMenuSheet";
import { CommandBar } from "./builder_parts/CommandBar";
import { IssuesPill } from "./builder_parts/IssuesPill";
import { SaveStatus } from "./builder_parts/SaveStatus";
import { StepPicker } from "./builder_parts/StepPicker";
import { WorkflowHistory } from "./builder_parts/WorkflowHistory";
import { StepWizard } from "./builder_parts/step_wizard_parts/StepWizard";
import { WorkflowSettingsWizard } from "./builder_parts/step_wizard_parts/WorkflowSettingsWizard";
import { wt, type WorkflowsKey } from "@/features/workflows/lib/i18n";
import { useTranslation } from "react-i18next";

// The canvas brings React Flow along: its own chunk, fetched when the builder opens.
const BuilderCanvas = React.lazy(() => import("./builder_parts/BuilderCanvas"));
// A previewed version is drawn read-only by the workflow view's graph (its own chunk).
const PreviewGraph = React.lazy(() => import("../workflow_view_parts/WorkflowGraph"));
/** The preview graph's node clicks go nowhere: it is read-only. */
const ignoreNodePick = () => undefined;

const NO_SELECTION: WorkflowBuilderSelection = { nodes: [], edges: [] };
const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** The phone bar's icon buttons: 44px high (its own size), like the preview's bar. */
const BAR_ICON =
  "flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-[background-color,color,transform] hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:scale-[0.94] focus-ring disabled:pointer-events-none disabled:opacity-40 [&_svg]:h-4 [&_svg]:w-4";

/**
 * Scroll `element` into view inside its own scrolling box only (a plain
 * `focus()` scrolls every scrollable ancestor, the canvas frame too).
 */
function scrollWithin(element: HTMLElement, smooth: boolean) {
  const container = element.parentElement?.closest<HTMLElement>(".overflow-y-auto") ?? null;
  if (!container) return;
  const box = container.getBoundingClientRect();
  const target = element.getBoundingClientRect();
  const top = container.scrollTop + (target.top - box.top) - (container.clientHeight - target.height) / 2;
  container.scrollTo?.({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
}

/** The step picker's request: where the picked step goes, and the step it follows (subtitle, suggestions). */
type PickerState = { placement: WorkflowPlacement | null; originId: string | null };

/**
 * The workflow builder (plan 38 step 3, redesigned by plan 50 R2): a header
 * (back, name, save status, issues pill, Run, Save, ⋯) over a full-bleed
 * canvas with floating chrome — Add step (top-left), the zoom pill
 * (bottom-left), a Ctrl+K hint — and on a phone a bottom bar. Steps come from
 * the step picker (a docked panel; a sheet on a phone), opened by Add step,
 * N, "+" on a handle or an edge, a handle dragged to empty canvas, or the
 * canvas menu; a step is clicked in or dragged onto the canvas or an edge.
 * A step opens in the step editor — a wizard in a central panel over the
 * canvas, a bottom sheet on a phone (plan 50 R4) — on a click or tap, Enter,
 * the menu's Open or an issue picked; Settings opens the same kind of wizard;
 * version history is a panel docked on the right. Sticky notes (R3) come from Add note
 * (Shift+S, the canvas menu, the command bar) and are edited in place. The
 * desktop draws the spec's orientation (`layout.direction`, the canvas menu's
 * Orientation); a phone draws the graph top to bottom from its own layout,
 * notes read only above it, and nothing moved there is saved (plan 50 D3).
 *
 * It owns the draft (`useWorkflowDraft`: every gesture one undo step) and
 * what watches it: the builder's own checks, the server's strict ones ~800 ms
 * later, and the draft autosave on the server (plan 50 R5, `useDraftAutosave`:
 * 1.5 s after the last edit, compare-and-set; another tab's save → a reload
 * prompt). A new workflow is created by its first autosave. **Publish**
 * (`usePublish`) makes the draft the live version that Run and the schedule
 * use; editing never changes what runs until then.
 *
 * Test runs (plan 50 R7): **Test run** (header, command bar) saves the
 * pending edit and runs the draft, then opens the run; **Execute step**
 * (canvas menu, the step editor's Test step) runs one step alone and shows
 * its output in the editor; **Run from here** continues the newest finished
 * run from a step; **Pin output / Unpin** (P) pins a step's last output,
 * which test runs then use (a "Pinned" badge on its card).
 */
export function WorkflowBuilderWorkspace({
  workflowId,
  initialSpec,
  draftRev,
  liveVersionNo,
  latestVersionNo,
  liveSpec,
  origin,
  notify,
  initialSchedule = null,
  catalog,
  catalogLoading,
  catalogError,
  onRetryCatalog,
  backLabel,
  onExit,
  onSaved,
  onCreated,
  onOpenView,
  onOpenRun,
  onDeleted,
  initialPanel = null,
  chatDraft = null,
  onBackToChat,
}: {
  /** The saved workflow; null until the first autosave creates it. */
  workflowId: string | null;
  /** The draft the builder opens on. */
  initialSpec: WorkflowSpec;
  /** The draft's compare-and-set revision. */
  draftRev: number;
  /** The published version (null: never published, "not live yet"), and the newest kept one. */
  liveVersionNo: number | null;
  latestVersionNo: number | null;
  /** The live spec, to tell whether the draft has unpublished changes. */
  liveSpec: WorkflowSpec | null;
  /** Where it came from: a template's unreviewed draft gets a banner. */
  origin: WorkflowOrigin;
  /** "Notify me"; null before the workflow exists. */
  notify: WorkflowNotify | null;
  /** The saved workflow's live schedule (its start node's), for the trigger card's next run. */
  initialSchedule?: WorkflowSchedule | null;
  catalog: WorkflowNodeKindInfo[];
  catalogLoading: boolean;
  catalogError: string | null;
  onRetryCatalog: () => void;
  backLabel: string;
  onExit: () => void;
  /** Any save (and a delete): the sidebar's list reloads. */
  onSaved: (workflow: Workflow | null) => void;
  onCreated: (workflowId: string) => void;
  onOpenView: (workflowId: string) => void;
  /** Open one run of the workflow (a test run just started). */
  onOpenRun: (workflowId: string, runId: string) => void;
  onDeleted: () => void;
  /** Open with the History panel showing (the workflow view's History link). */
  initialPanel?: "history" | null;
  /**
   * A Workflow builder draft not saved yet (plan 50 R10: `origin` agent,
   * `status` draft): the "Draft from chat" banner. `conversationId` is the
   * chat it was made in, when it was opened from there (`?from=chat`).
   */
  chatDraft?: { conversationId: string | null } | null;
  /** Back to the chat the draft came from (Back to chat, and after Discard). */
  onBackToChat?: (conversationId: string | null) => void;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const { toast } = useToast();
  const mobile = useIsMobile();
  const reduceMotion = useReducedMotion();
  const { spec, dispatch, undo, redo, canUndo, canRedo, dirty, markSaved, reset } = useWorkflowDraft(
    initialSpec,
    workflowId ? initialSpec : null,
  );
  const { remove, saveNotify } = useWorkflowMutations();
  // What is live: its version (null: never published), the newest kept one, and its spec.
  const [live, setLive] = React.useState({ versionNo: liveVersionNo, latest: latestVersionNo, spec: liveSpec });
  const [notifyState, setNotifyState] = React.useState<WorkflowNotify | null>(notify);
  // A template's draft not yet reviewed: "nothing runs until you publish".
  const [draftNotice, setDraftNotice] = React.useState<WorkflowsKey | null>(
    origin === "template" && liveVersionNo === null ? "banners.fromTemplate" : null,
  );
  // A Workflow builder draft not saved yet: Save / Discard (plan 50 R10).
  const [chatDraftState, setChatDraftState] = React.useState(chatDraft);
  const [savingChatDraft, setSavingChatDraft] = React.useState(false);
  const [discardingChanges, setDiscardingChanges] = React.useState(false);
  const [confirmDiscardChanges, setConfirmDiscardChanges] = React.useState(false);
  const [confirmDiscardChat, setConfirmDiscardChat] = React.useState(false);
  const [conflictOpen, setConflictOpen] = React.useState(false);
  // The schedule as the bridge last synced it: every publish answers with it.
  const [savedSchedule, setSavedSchedule] = React.useState<WorkflowSchedule | null>(initialSchedule);
  const [selection, setSelection] = React.useState<WorkflowBuilderSelection>(NO_SELECTION);
  // "Still empty" issues wait for a first Publish attempt.
  const [attempted, setAttempted] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [reveal, setReveal] = React.useState<{ nodeId: string; at: number; centre?: boolean } | null>(null);
  const [fitSignal, setFitSignal] = React.useState(0);
  const [picker, setPicker] = React.useState<PickerState | null>(null);
  const [dropEdgeId, setDropEdgeId] = React.useState<string | null>(null);
  const [pickerAside, setPickerAside] = React.useState(false);
  const [commandOpen, setCommandOpen] = React.useState(false);
  // A step copied with Ctrl+C (or the menu), pasted unconnected.
  const [clip, setClip] = React.useState<WorkflowNodeDef | null>(null);
  // A phone's hand moves: shown, never saved (plan 50 D3).
  const [phoneMoves, setPhoneMoves] = React.useState<Record<string, { x: number; y: number }>>({});
  const [phoneNoteMoves, setPhoneNoteMoves] = React.useState<Record<string, { x: number; y: number }>>({});
  // The note edited in place, and whether notes are folded to one line (not saved).
  const [editingNoteId, setEditingNoteId] = React.useState<string | null>(null);
  const [notesCollapsed, setNotesCollapsed] = React.useState(false);
  // The step editor or the settings wizard, and the step it opens at.
  const [editor, setEditor] = React.useState<BuilderEditorState | null>(null);
  const editorToken = React.useRef(0);
  // The docked History panel (a phone: a full-screen sheet), and the version
  // laid read-only over the canvas, if any.
  const [historyOpen, setHistoryOpen] = React.useState(initialPanel === "history" && Boolean(workflowId));
  const [preview, setPreview] = React.useState<number | null>(null);
  const [confirmRestore, setConfirmRestore] = React.useState<number | null>(null);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const canvasApi = React.useRef<BuilderCanvasApi | null>(null);
  const direction: WorkflowLayoutDirection = mobile ? "TB" : (spec.layout?.direction ?? "LR");

  // ---- issues ---------------------------------------------------------------
  // A tool step's arguments are checked against its tool's schema once the tool list is in.
  const hasToolStep = spec.nodes.some((node) => node.kind === TOOL_KIND);
  const tools = useWorkflowTools(hasToolStep);
  const toolList = hasToolStep ? tools.data : null;
  const clientIssues = React.useMemo(() => checkSpec(spec, catalog, toolList), [spec, catalog, toolList]);
  const server = useWorkflowValidation(spec, catalog.length > 0);
  const allIssues = React.useMemo(() => mergeIssues(clientIssues, server.issues), [clientIssues, server.issues]);
  // "Still empty" on a field nobody touched yet waits for a save attempt;
  // everything else (a broken edge, a bad id) shows at once.
  const visibleIssues = React.useMemo(
    () => (attempted ? allIssues : allIssues.filter((issue) => !/is required\.|needs a name\.|Give the workflow a name\.|Add a trigger:|Pick a tool\./.test(issue.message))),
    [allIssues, attempted],
  );
  const issueCounts = React.useMemo(() => issueCountByNode(visibleIssues), [visibleIssues]);
  const errorNodes = React.useMemo(
    () => new Set(visibleIssues.filter((issue) => issue.severity === "error" && issue.nodeId).map((issue) => issue.nodeId as string)),
    [visibleIssues],
  );

  const nameMissing = attempted && !spec.name.trim();

  // ---- the draft autosave (on the server) and Publish ------------------------
  const userId = useWorkflowUserId();
  const models = useProviderModels(userId);
  const defaultModel = defaultModelSpec(models.data ?? []);
  const autosave = useDraftAutosave({
    userId,
    workflowId,
    draftRev,
    origin: origin === "template" ? "template" : "user",
    spec,
    dirty,
    markSaved,
    onCreated: (workflow) => {
      setNotifyState(workflow.notify);
      onSaved(workflow);
      onCreated(workflow.id);
    },
  });
  const savedId = autosave.workflowId;
  const publisher = usePublish({
    userId,
    workflowId: autosave.currentId,
    draftRev: autosave.draftRev,
    flush: autosave.flush,
  });
  // What a write-only header field needs: the saved workflow and a way to save its draft now.
  const draftHandle = React.useMemo(
    () => ({ workflowId: savedId, flush: autosave.flush }),
    [savedId, autosave.flush],
  );
  // Another tab saved a newer draft: autosave has stopped; offer the reload.
  React.useEffect(() => {
    if (autosave.conflict) setConflictOpen(true);
  }, [autosave.conflict]);

  // ---- leaving: held back only while edits are not on the server yet ---------
  const guard = useLeaveGuard(dirty || autosave.saving);
  /** Leave for `next` once the draft is saved; if it can't be, the leave dialog asks. */
  const leaveTo = (next: () => void) => {
    void autosave.flush().then((saved) => (saved ? next() : guard.confirmLeave(next)));
  };

  // ---- history: kept versions, preview, restore ---------------------------
  const history = useWorkflowHistory({ workflowId: savedId, enabled: historyOpen && Boolean(savedId) });
  const previewDetail = preview !== null ? (history.details[preview] ?? null) : null;
  const previewFailed = preview !== null && !previewDetail && history.failedVersions.has(preview);
  const { loadVersion } = history;
  React.useEffect(() => {
    if (preview !== null) void loadVersion(preview);
  }, [preview, loadVersion]);

  // ---- selection --------------------------------------------------------------
  const selectedNode =
    selection.nodes.length === 1 ? (spec.nodes.find((node) => node.id === selection.nodes[0]) ?? null) : null;
  const changeSelection = React.useCallback((next: WorkflowBuilderSelection) => {
    setSelection((current) =>
      sameIds(current.nodes, next.nodes) && sameIds(current.edges, next.edges) ? current : next,
    );
  }, []);
  const hasSelection = selection.nodes.length > 0 || selection.edges.length > 0;

  /** The step editor on the picked step (or the settings wizard), at `start`; afresh each time. */
  const openEditor = React.useCallback((next: Omit<BuilderEditorState, "token">) => {
    editorToken.current += 1;
    setPicker(null);
    setHistoryOpen(false);
    setPreview(null);
    setEditor({ ...next, token: editorToken.current } as BuilderEditorState);
  }, []);
  const closeEditor = React.useCallback(() => setEditor(null), []);

  const openHistory = React.useCallback(() => {
    if (!savedId) return;
    setPicker(null);
    setEditor(null);
    setHistoryOpen(true);
  }, [savedId]);

  const showPreview = React.useCallback(
    (versionNo: number | null) => {
      setPreview(versionNo);
      if (versionNo !== null) {
        setPicker(null);
        // A phone: the sheet steps aside so the canvas shows.
        if (mobile) setHistoryOpen(false);
      }
    },
    [mobile],
  );

  // Room, not the screen (plan 50, size guards): where the canvas frame (the
  // app sidebar takes its share) cannot hold a docked panel beside a canvas of
  // CANVAS_MIN_WIDTH, the step picker and the history open as the phone's
  // bottom sheets instead of squeezing the graph into a strip.
  const [frameRef, frameWidth] = useElementWidth<HTMLDivElement>();
  const panelsAsSheets = mobile || !sidePanelRoom(frameWidth, Math.max(PICKER_WIDTH, PANEL_WIDTH)).fits;

  // The docked panels take the canvas's right edge (the editor is modal: none).
  const rightInset = panelsAsSheets ? 0 : picker ? PICKER_WIDTH : historyOpen ? PANEL_WIDTH : 0;

  /** A step brought into view (centred: an issue, a step gone to). */
  const requestReveal = React.useCallback((nodeId: string, centre = false) => {
    setReveal({ nodeId, at: Date.now(), centre });
  }, []);

  const openSettings = React.useCallback(() => openEditor({ target: "settings", start: null }), [openEditor]);

  // A step that went away (deleted, undone) is no longer picked.
  React.useEffect(() => {
    const ids = new Set(spec.nodes.map((node) => node.id));
    const edgeIds = new Set(spec.edges.map((edge) => edge.id));
    if (selection.nodes.some((id) => !ids.has(id)) || selection.edges.some((id) => !edgeIds.has(id))) {
      changeSelection({
        nodes: selection.nodes.filter((id) => ids.has(id)),
        edges: selection.edges.filter((id) => edgeIds.has(id)),
      });
    }
  }, [spec.nodes, spec.edges, selection, changeSelection]);

  const focusField = React.useCallback(
    (nodeId: string | null, field: string, select = false) => {
      window.setTimeout(
        () => {
          const candidates = [field, field.replace(/\[\d+\].*$/, ""), field.split(".").slice(0, 2).join(".")];
          for (const candidate of candidates) {
            const element = document.getElementById(fieldDomId(nodeId, candidate));
            if (element) {
              // Never scroll anything but the editor itself (see scrollWithin).
              element.focus({ preventScroll: true });
              if (select && element instanceof HTMLInputElement) element.select();
              scrollWithin(element, !reduceMotion);
              return;
            }
          }
        },
        reduceMotion ? 30 : 220,
      );
    },
    [reduceMotion],
  );

  /**
   * An issue picked: its step selected, the camera centred on it, and its
   * editor open at the wizard step that holds the field (a workflow-level
   * issue: the settings wizard), the field focused.
   */
  const goToIssue = React.useCallback(
    (issue: WorkflowBuilderIssue) => {
      const node = issue.nodeId ? spec.nodes.find((entry) => entry.id === issue.nodeId) : undefined;
      if (node) {
        changeSelection({ nodes: [node.id], edges: [] });
        requestReveal(node.id, true);
        openEditor({ target: "node", start: wizardStepOfIssue(node.kind, issue.field) });
      } else {
        changeSelection(NO_SELECTION);
        openEditor({ target: "settings", start: settingsStepOfIssue(issue.field) });
      }
      focusField(issue.nodeId, issue.field);
    },
    [spec.nodes, changeSelection, focusField, requestReveal, openEditor],
  );

  const nodeName = React.useCallback(
    (nodeId: string) => nodeLabel(spec.nodes.find((node) => node.id === nodeId), nodeId),
    [spec.nodes],
  );
  const nodeKind = React.useCallback(
    (nodeId: string) => spec.nodes.find((node) => node.id === nodeId)?.kind ?? null,
    [spec.nodes],
  );

  // ---- a phone's canvas: top → bottom, its own layout (plan 50 D3) ------------
  const phoneLayout = React.useMemo(() => (mobile ? layoutSpecTB(spec, catalog) : null), [mobile, spec, catalog]);
  // Hand moves on top of the layout, each kept clear of every other card.
  const displayPositions = React.useMemo(
    () => (phoneLayout ? phoneDisplayPositions(spec, catalog, phoneLayout, phoneMoves) : undefined),
    [phoneLayout, phoneMoves, spec, catalog],
  );
  const notePositions = React.useMemo(
    () => (phoneLayout ? { ...phoneNotePositions(spec, phoneLayout.positions), ...phoneNoteMoves } : undefined),
    [phoneLayout, spec, phoneNoteMoves],
  );

  // ---- editing ----------------------------------------------------------------
  /** The step picker, for a placement (null: after the picked step, or loose). */
  const openPicker = React.useCallback(
    (placement: WorkflowPlacement | null, originId: string | null = null) => {
      setEditor(null);
      setHistoryOpen(false);
      setPreview(null);
      setPicker({ placement, originId });
    },
    [],
  );
  /** Add step / N: after the picked step (its first free branch), else a loose step. */
  const openPickerFromSelection = React.useCallback(() => {
    const origin = selectedNode;
    if (!origin) {
      openPicker(null);
      return;
    }
    const info = kindInfoOf(catalog, origin.kind);
    const branches = nodeBranches(origin, info);
    const wired = new Set(spec.edges.filter((edge) => edge.source === origin.id).map((edge) => edge.branch ?? ""));
    // A kind that does not branch adds after its plain output, even beside an `error` path.
    const outs = nodeHasPlainOut(origin, info) ? ["", ...branches] : branches;
    const branch = outs.find((name) => !wired.has(name)) || null;
    openPicker({ type: "after", source: origin.id, branch }, origin.id);
  }, [selectedNode, catalog, spec.edges, openPicker]);

  /**
   * Put a new step of `kind` where `placement` says (one undo step). Any kind
   * may be added, a trigger too ("exactly one trigger" is the checks'); the
   * one refusal is a kind the server cannot run now.
   */
  const addStep = React.useCallback(
    (kind: string, placement: WorkflowPlacement | null, { pick }: { pick: boolean }) => {
      const info = kindInfoOf(catalog, kind);
      if (info && info.available === false) {
        toast({
          title: t("ws.unavailable", { name: info.label }),
          description: info.unavailableReason ?? t("ws.unavailableBody"),
        });
        return;
      }
      const node = withDefaultModel(createNode(spec, kind, info, { x: 0, y: 0 }), defaultModel);
      let where: WorkflowPlacement = placement ?? { type: "canvas", at: nextNodePosition(spec, null) };
      // A phone's points are in its own top → bottom layout: the step is saved
      // beside the desktop graph, and shown where it was put. Only a point the
      // user gave counts (a drop, the canvas menu): the default spot is a
      // desktop (spec) point, so a phone lets its own layout place the step.
      let phonePoint: { x: number; y: number } | null = null;
      if (mobile && where.type === "canvas" && placement) {
        phonePoint = where.at;
        where = { type: "canvas", at: nextNodePosition(spec, null) };
      } else if (mobile && where.type === "after" && where.at) {
        phonePoint = where.at;
        where = { ...where, at: undefined };
      }
      const placed = placeStep(spec, catalog, node, where);
      if (!placed.ok) {
        toast({ title: t("ws.cantPlace"), description: placed.reason });
        return;
      }
      dispatch(placed.action);
      if (phonePoint) {
        const point = phonePoint;
        setPhoneMoves((current) => ({ ...current, [placed.node.id]: point }));
      }
      // The first step on an empty canvas: frame it (nothing was framed yet).
      if (!spec.nodes.length) setFitSignal((n) => n + 1);
      setPicker(null);
      // Added by click: picked and opened in its editor, as n8n does (the next Add goes after it). Dropped: placed only.
      if (pick) {
        changeSelection({ nodes: [placed.node.id], edges: [] });
        openEditor({ target: "node", start: null });
      }
    },
    [catalog, spec, defaultModel, mobile, dispatch, changeSelection, openEditor, toast, t],
  );

  const connect = React.useCallback(
    (connection: { source: string; target: string; branch: string | null }) => {
      const check = canConnect(spec, catalog, connection);
      if (!check.ok) {
        toast({ title: t("ws.cantConnect"), description: check.reason });
        return;
      }
      dispatch({
        type: "add-edge",
        edge: { id: newEdgeId(new Set(spec.edges.map((edge) => edge.id))), ...connection },
      });
    },
    [spec, catalog, dispatch, toast, t],
  );

  const removeElements = React.useCallback(
    (nodeIds: string[], edgeIds: string[]) => dispatch({ type: "remove", nodeIds, edgeIds }),
    [dispatch],
  );

  // A move: saved in the draft; on a phone only shown (its layout is not the desktop's).
  const moveNodes = React.useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      if (mobile) setPhoneMoves((current) => ({ ...current, ...positions }));
      else dispatch({ type: "move-nodes", positions });
    },
    [mobile, dispatch],
  );

  // ---- notes (R3): never run, never connected; a phone shows them read only ----
  const noteCount = spec.notes?.length ?? 0;
  const canAddNote = !mobile && noteCount < MAX_NOTES;
  /** A new note at `at` (flow px), else above the graph's top-left; opened for editing. */
  const addNote = React.useCallback(
    (at: { x: number; y: number } | null) => {
      if (mobile || (spec.notes?.length ?? 0) >= MAX_NOTES) return;
      const id = newNoteId(spec);
      let position = at;
      if (!position) {
        const xs = spec.nodes.map((node) => node.position.x);
        const ys = spec.nodes.map((node) => node.position.y);
        position = xs.length ? { x: Math.min(...xs), y: Math.min(...ys) - 160 } : { x: 0, y: -160 };
      }
      dispatch({ type: "add-note", note: { id, text: wt(NOTE_PLACEHOLDER), position: snap(position), width: null } });
      setEditingNoteId(id);
    },
    [mobile, spec, dispatch],
  );
  const moveNotes = React.useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      if (mobile) setPhoneNoteMoves((current) => ({ ...current, ...positions }));
      else dispatch({ type: "move-notes", positions });
    },
    [mobile, dispatch],
  );
  const removeNotes = React.useCallback(
    (ids: string[]) => {
      if (mobile || !ids.length) return;
      dispatch({ type: "remove-notes", ids });
      setEditingNoteId((current) => (current && ids.includes(current) ? null : current));
    },
    [mobile, dispatch],
  );
  const setNoteText = React.useCallback(
    (id: string, text: string) => dispatch({ type: "update-note", id, patch: { text: text.slice(0, MAX_NOTE_CHARS) } }),
    [dispatch],
  );
  const setNoteWidth = React.useCallback(
    (id: string, width: number) => dispatch({ type: "update-note", id, patch: { width } }),
    [dispatch],
  );
  const editNote = React.useCallback((id: string | null) => setEditingNoteId(mobile ? null : id), [mobile]);
  /** Orientation: saved in the spec and laid out again that way (one undo step). */
  const setDirection = React.useCallback(
    (next: WorkflowLayoutDirection) => {
      if (mobile || next === (spec.layout?.direction ?? "LR")) return;
      const turned = { ...spec, layout: { direction: next } };
      dispatch({
        type: "batch",
        actions: [
          { type: "set-direction", direction: next },
          { type: "move-nodes", positions: layoutSpec(turned, catalog) },
        ],
      });
      setFitSignal((n) => n + 1);
    },
    [mobile, spec, catalog, dispatch],
  );

  const refuse = React.useCallback(
    (reason: string) => toast({ title: t("ws.cantConnect"), description: reason }),
    [toast, t],
  );

  /** Copies of steps (config and label too), unconnected, beside each; one undo step; picked. */
  const duplicateNodes = React.useCallback(
    (nodeIds: string[]) => {
      let draft = spec;
      const added: WorkflowNodeDef[] = [];
      for (const id of nodeIds) {
        const source = spec.nodes.find((node) => node.id === id);
        if (!source) continue;
        const copy = createNode(draft, source.kind, kindInfoOf(catalog, source.kind), {
          x: source.position.x + 32,
          y: source.position.y + NODE_CARD.headerHeight + 48,
        });
        const node = {
          ...copy,
          label: source.label ?? null,
          config: structuredClone(source.config),
          ...(source.settings ? { settings: structuredClone(source.settings) } : {}),
        };
        added.push(node);
        draft = { ...draft, nodes: [...draft.nodes, node] };
      }
      if (!added.length) return;
      dispatch({ type: "batch", actions: added.map((node) => ({ type: "add-node" as const, node })) });
      changeSelection({ nodes: added.map((node) => node.id), edges: [] });
    },
    [spec, catalog, dispatch, changeSelection],
  );

  const copyNode = React.useCallback(
    (nodeId: string) => {
      const node = spec.nodes.find((entry) => entry.id === nodeId);
      if (node) setClip(structuredClone(node));
    },
    [spec.nodes],
  );

  /** The copied step, unconnected: at `at` (the menu's point, flow px) or beside the right-most step. */
  const paste = React.useCallback(
    (at: { x: number; y: number } | null) => {
      if (!clip) return;
      const copy = createNode(spec, clip.kind, kindInfoOf(catalog, clip.kind), at ?? nextNodePosition(spec, null));
      const node = { ...copy, label: clip.label ?? null, config: structuredClone(clip.config) };
      dispatch({ type: "add-node", node });
      changeSelection({ nodes: [node.id], edges: [] });
    },
    [clip, spec, catalog, dispatch, changeSelection],
  );

  // Every step and connection goes; Undo brings them back (asked first).
  const clearCanvas = React.useCallback(() => {
    changeSelection(NO_SELECTION);
    setEditingNoteId(null);
    dispatch({
      type: "batch",
      actions: [
        { type: "remove", nodeIds: spec.nodes.map((node) => node.id), edgeIds: spec.edges.map((edge) => edge.id) },
        { type: "remove-notes", ids: (spec.notes ?? []).map((note) => note.id) },
      ],
    });
  }, [spec.nodes, spec.edges, spec.notes, dispatch, changeSelection]);

  /** Tidy up: the auto-layout for every step (hand positions cleared); a phone forgets its own moves. */
  const tidy = React.useCallback(() => {
    if (mobile) {
      setPhoneMoves({});
      setPhoneNoteMoves({});
    } else dispatch({ type: "move-nodes", positions: layoutSpec(spec, catalog) });
    setFitSignal((n) => n + 1);
  }, [mobile, dispatch, spec, catalog]);

  const restructure = React.useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      if (Object.keys(positions).length) dispatch({ type: "move-nodes", positions });
    },
    [dispatch],
  );

  /** Open a step (a click or tap, Enter, the menu's Open): its editor, at the first step. */
  const openNode = React.useCallback(
    (nodeId: string) => {
      changeSelection({ nodes: [nodeId], edges: [] });
      openEditor({ target: "node", start: null });
    },
    [changeSelection, openEditor],
  );

  /** Rename: the editor opens with its name selected. */
  const renameNode = React.useCallback(
    (nodeId: string) => {
      changeSelection({ nodes: [nodeId], edges: [] });
      openEditor({ target: "node", start: null });
      focusField(nodeId, "label", true);
    },
    [changeSelection, openEditor, focusField],
  );

  const goToNode = React.useCallback(
    (nodeId: string) => {
      changeSelection({ nodes: [nodeId], edges: [] });
      requestReveal(nodeId, true);
      openEditor({ target: "node", start: null });
    },
    [changeSelection, requestReveal, openEditor],
  );

  // ---- the step picker: click or drag ----------------------------------------------
  const stepDrag = useStepDrag({
    onLift: () => {
      if (mobile) setPickerAside(true);
    },
    onHoverEdge: setDropEdgeId,
    onDrop: (drop) => {
      setPickerAside(false);
      if (drop.edgeId) {
        addStep(drop.kind, { type: "edge", edgeId: drop.edgeId }, { pick: false });
        return;
      }
      if (!drop.onCanvas || !canvasApi.current) return;
      const point = canvasApi.current.screenToFlow({ x: drop.x, y: drop.y });
      const width = mobile ? 212 : NODE_CARD.width;
      addStep(
        drop.kind,
        { type: "canvas", at: { x: point.x - width / 2, y: point.y - NODE_CARD.headerHeight / 2 } },
        { pick: false },
      );
    },
  });
  const pickerOrigin = picker?.originId ? (spec.nodes.find((node) => node.id === picker.originId) ?? null) : null;

  // ---- test runs and pins (plan 50 R7) ----------------------------------------------
  const pins = usePins(savedId);
  const testRunner = useTestRun({ userId, workflowId: autosave.currentId, flush: autosave.flush });
  const stepExecute = useStepExecute(testRunner);
  const findStepSample = useFindStepSample();
  const [testInputsOpen, setTestInputsOpen] = React.useState(false);
  const pinnedNodes = React.useMemo(() => new Set(Object.keys(pins.pins)), [pins.pins]);
  const pinnableNode = React.useCallback(
    (nodeId: string) => {
      const node = spec.nodes.find((entry) => entry.id === nodeId);
      return node ? isPinnableKind(node.kind, kindInfoOf(catalog, node.kind)) : false;
    },
    [spec.nodes, catalog],
  );

  /** A step's editor at its Test step (picked and brought into view). */
  const openTestStep = React.useCallback(
    (nodeId: string) => {
      changeSelection({ nodes: [nodeId], edges: [] });
      requestReveal(nodeId, true);
      openEditor({ target: "node", start: "test" });
    },
    [changeSelection, requestReveal, openEditor],
  );

  /** The draft's issues from a `draft_invalid` refusal, in the issues pill. */
  const adoptTestIssues = (error: WorkflowTestRunError) => {
    if (error.code !== "draft_invalid" || !error.issues.length) return [];
    setAttempted(true);
    return server.adopt(error.issues, normalizeSpec(spec));
  };

  /** Execute step: its editor shows the run (or why it didn't start). */
  const executeStep = async (nodeId: string) => {
    if (!(editor?.target === "node" && selectedNode?.id === nodeId)) openTestStep(nodeId);
    const outcome = await stepExecute.execute(nodeId);
    if (!outcome.ok) adoptTestIssues(outcome.error);
  };

  /** A test that didn't start: the draft's issues go to the pill; the rest is a toast with the way on. */
  const reportTestError = (error: WorkflowTestRunError, nodeId: string | null) => {
    const placed = adoptTestIssues(error);
    const first = placed.find((issue) => issue.severity === "error") ?? placed[0];
    if (first) goToIssue(first);
    const named = error.nodeIds[0];
    const action =
      error.code === "missing_upstream" && named
        ? { label: t("ws.openNamed", { name: nodeName(named) }), onClick: () => openTestStep(named) }
        : (error.code === "upstream_changed" || error.code === "start_in_parallel_path") && nodeId
          ? { label: t("canvasMenu.executeStep"), onClick: () => void executeStep(nodeId) }
          : undefined;
    toast({ title: t("ws.testNotStarted"), description: error.message, variant: "warning", ...(action ? { action } : {}) });
  };

  /** Test run: the draft as it is now (saved first); the run opens. */
  const runTest = async (inputs: Record<string, unknown>) => {
    const outcome = await testRunner.start({ inputs });
    if (!outcome.ok) return outcome.error;
    const id = autosave.currentId();
    if (id) leaveTo(() => onOpenRun(id, outcome.runId));
    return null;
  };
  const startTestRun = () => {
    if (testRunner.starting) return;
    if (needsRunInputs(spec.inputs)) {
      setTestInputsOpen(true);
      return;
    }
    void runTest({}).then((error) => error && reportTestError(error, null));
  };

  /** Run from here: the newest finished run continues from the step, on the draft. */
  const runFromHere = async (nodeId: string) => {
    const outcome = await testRunner.runFrom(nodeId);
    if (!outcome.ok) {
      reportTestError(outcome.error, nodeId);
      return;
    }
    const id = autosave.currentId();
    if (id) leaveTo(() => onOpenRun(id, outcome.runId));
  };

  /** Pin output / Unpin (P): the step's last output, from the workflow's runs. */
  const togglePin = async (nodeId: string) => {
    const name = nodeName(nodeId);
    if (pins.pins[nodeId]) {
      const message = await pins.unpin(nodeId);
      toast(message ? { title: t("ws.notUnpinned"), description: message } : { title: t("ws.unpinned", { name }) });
      return;
    }
    if (!pinnableNode(nodeId)) return;
    const found = savedId ? await findStepSample(savedId, nodeId).catch(() => null) : null;
    if (!found || found.execution.error) {
      toast({ title: t("ws.nothingToPin"), description: t("ws.nothingToPinBody") });
      openTestStep(nodeId);
      return;
    }
    const message = await pins.pin(nodeId, found.execution.output, found.run.id);
    toast(
      message
        ? { title: t("ws.notPinned"), description: message }
        : { title: t("ws.pinned", { name }), description: t("ws.pinnedBody") },
    );
  };

  // ---- turning steps off (plan 50 R6) ----------------------------------------------------
  /** Turn the steps off — or back on when every one already is (one undo step). */
  const toggleOff = React.useCallback(
    (nodeIds: string[]) => {
      const action = toggleOffAction(spec, catalog, nodeIds);
      if (action) dispatch(action);
    },
    [spec, catalog, dispatch],
  );

  // ---- the canvas menu ----------------------------------------------------------------
  const canvasMenu = useCanvasMenu({ selection, labelOf: nodeName, mobile });
  /** The menu's point on the canvas (flow px), for a step added or pasted there. */
  const menuPoint = React.useCallback(() => {
    const api = canvasApi.current;
    if (!api) return null;
    const point = api.screenToFlow({ x: canvasMenu.menu.x, y: canvasMenu.menu.y });
    return { x: point.x - NODE_CARD.width / 2, y: point.y - NODE_CARD.headerHeight / 2 };
  }, [canvasMenu.menu.x, canvasMenu.menu.y]);
  const menuSections = canvasMenuSections({
    target: canvasMenu.menu.target,
    canUndo,
    canRedo,
    hasClip: Boolean(clip),
    isEmpty: spec.nodes.length === 0,
    selectedNodeIds: selection.nodes,
    direction,
    noteCount,
    notesCollapsed,
    mobile,
    offStateOf: (ids) => offState(spec, catalog, ids),
    pinStateOf: (id) => (pinnableNode(id) ? (pins.pins[id] ? "pinned" : "unpinned") : null),
    testing: testRunner.starting,
    actions: {
      toggleOff,
      togglePin: (id) => void togglePin(id),
      execute: (id) => void executeStep(id),
      runFromHere: (id) => void runFromHere(id),
      addStep: () => {
        const at = menuPoint();
        openPicker(at ? { type: "canvas", at } : null);
      },
      paste: () => paste(menuPoint()),
      undo,
      redo,
      tidy,
      straighten: () => restructure(straightenBranches(specBoxes(spec, catalog), spec.edges, specHandleTop(spec, catalog))),
      compact: () => restructure(compactSpacing(specBoxes(spec, catalog))),
      align: (ids) => restructure(alignSelection(specBoxes(spec, catalog), ids)),
      distribute: (ids) => restructure(distributeSelection(specBoxes(spec, catalog), ids)),
      fit: () => canvasApi.current?.fit(),
      zoom100: () => canvasApi.current?.zoomTo(1),
      zoomToSelection: () => canvasApi.current?.zoomToNodes(selection.nodes),
      selectAll: () => changeSelection({ nodes: spec.nodes.map((node) => node.id), edges: spec.edges.map((edge) => edge.id) }),
      clear: () => setConfirmClear(true),
      open: openNode,
      rename: renameNode,
      duplicate: duplicateNodes,
      copy: copyNode,
      remove: removeElements,
      insertOnEdge: (edgeId) => {
        const edge = spec.edges.find((entry) => entry.id === edgeId);
        openPicker({ type: "edge", edgeId }, edge?.source ?? null);
      },
      addNote: () => {
        const api = canvasApi.current;
        addNote(api ? api.screenToFlow({ x: canvasMenu.menu.x, y: canvasMenu.menu.y }) : null);
      },
      editNote: (id) => editNote(id),
      removeNote: (id) => removeNotes([id]),
      toggleNotes: () => setNotesCollapsed((value) => !value),
      setDirection,
    },
  });

  // ---- publish --------------------------------------------------------------------
  const unpublished = live.spec ? !sameSpec(spec, live.spec) : true;
  const blockingCount = visibleIssues.filter((issue) => issue.severity === "error").length;
  const publishInfo = publishState({
    exists: savedId !== null || dirty || origin === "template",
    liveVersionNo: live.versionNo,
    latestVersionNo: live.latest,
    unpublished,
    errors: blockingCount,
    publishing: publisher.publishing,
  });
  const publish = async () => {
    if (publisher.publishing) return;
    setAttempted(true);
    // Issues waiting for an attempt ("still empty") show now: go to the first.
    const blocking = allIssues.find((issue) => issue.severity === "error");
    if (blocking) {
      goToIssue(blocking);
      return;
    }
    const before = live.versionNo;
    const result = await publisher.publish();
    if (!result.ok) {
      if (result.kind === "invalid") {
        const placed = server.adopt(result.issues, normalizeSpec(spec));
        const first = placed.find((issue) => issue.severity === "error") ?? placed[0];
        if (first) goToIssue(first);
        toast({ title: t("ws.notPublished"), description: result.message });
      } else if (result.kind === "conflict") {
        setConflictOpen(true);
      } else {
        toastError(toast, t("ws.publishFailed"), result.error, { description: result.message });
      }
      return;
    }
    const workflow = result.workflow;
    setLive({ versionNo: workflow.liveVersionNo, latest: workflow.latestVersionNo, spec: workflow.spec });
    setSavedSchedule(workflow.schedule ?? null);
    setDraftNotice(null);
    onSaved(workflow);
    if (historyOpen) void history.reload();
    if (workflow.liveVersionNo !== null && workflow.liveVersionNo !== before) {
      toast({
        title: t("ws.published", { n: workflow.liveVersionNo }),
        description: t("ws.publishedBody"),
      });
    } else {
      toast({ title: t("ws.nothingToPublish"), description: t("ws.versionLive", { n: workflow.liveVersionNo ?? before ?? 1 }) });
    }
  };
  const publishRef = React.useRef(publish);
  publishRef.current = publish;

  /** Ctrl S, a click on the save status: save the draft now (after a conflict: the reload prompt). */
  const saveNow = () => {
    if (autosave.conflict) setConflictOpen(true);
    // An untouched new workflow has nothing to save (it is created by its first change).
    else if (savedId || dirty) void autosave.flush();
  };

  /** After a conflict: the newest draft from the server replaces this one. */
  const reloadDraft = async () => {
    const workflow = await autosave.reload();
    if (!workflow) {
      toast({ title: t("ws.reloadFailed"), description: t("ws.reloadFailedBody") });
      return;
    }
    reset(workflow.draft ?? workflow.spec ?? spec);
    setLive({ versionNo: workflow.liveVersionNo, latest: workflow.latestVersionNo, spec: workflow.spec });
    setSavedSchedule(workflow.schedule ?? null);
    setNotifyState(workflow.notify);
    setEditor(null);
    changeSelection(NO_SELECTION);
    setFitSignal((n) => n + 1);
    setConflictOpen(false);
  };

  const restoreVersion = async (versionNo: number) => {
    const workflow = await history.restore(versionNo);
    if (!workflow) return;
    // The version is copied into the draft (a new revision); live is unchanged until Publish.
    const restoredSpec = workflow.draft ?? history.details[versionNo]?.spec ?? null;
    if (restoredSpec) reset(restoredSpec);
    autosave.adopt(workflow);
    setLive({ versionNo: workflow.liveVersionNo, latest: workflow.latestVersionNo, spec: workflow.spec });
    setAttempted(false);
    setPreview(null);
    changeSelection(NO_SELECTION);
    setFitSignal((n) => n + 1);
    onSaved(workflow);
    toast({
      title: t("ws.restored", { n: versionNo }),
      description: t("ws.restoredBody"),
    });
  };

  /**
   * Discard the unpublished changes (the user's and the Workflow builder's):
   * what is on screen is saved first, so the changes thrown away are the ones
   * shown, then the live version becomes the draft again at that revision (a
   * newer save elsewhere is a conflict: the reload prompt). Nothing live changes.
   */
  const discardChanges = async () => {
    if (!userId || !savedId || discardingChanges) return;
    setDiscardingChanges(true);
    try {
      if (!(await autosave.flush())) throw new Error(t("errors.publishDraftUnsaved"));
      const workflow = await discardWorkflowChanges(userId, savedId, autosave.draftRev());
      if (workflow.draft) reset(workflow.draft);
      autosave.adopt(workflow);
      setLive({ versionNo: workflow.liveVersionNo, latest: workflow.latestVersionNo, spec: workflow.spec });
      setAttempted(false);
      setPreview(null);
      changeSelection(NO_SELECTION);
      setFitSignal((n) => n + 1);
      onSaved(workflow);
      toast({
        title: t("draftChanges.discarded"),
        description: t("draftChanges.discardedBody", { n: workflow.liveVersionNo ?? 1 }),
      });
    } catch (error) {
      if (isStaleDraft(error)) setConflictOpen(true);
      else toastError(toast, t("draftChanges.discardFailed"), error);
    } finally {
      setDiscardingChanges(false);
    }
  };

  const changeNotify = (next: WorkflowNotify) => {
    if (!savedId) return;
    const before = notifyState;
    setNotifyState(next);
    saveNotify(savedId, next).then(setNotifyState, (error) => {
      setNotifyState(before);
      toastError(toast, t("ws.notifyFailed"), error);
    });
  };

  // ---- keyboard ----------------------------------------------------------------------
  useBuilderShortcuts(
    {
      save: saveNow,
      undo,
      redo,
      commandBar: () => setCommandOpen(true),
      addStep: openPickerFromSelection,
      addNote: () => addNote(null),
      selectAll: () => changeSelection({ nodes: spec.nodes.map((node) => node.id), edges: spec.edges.map((edge) => edge.id) }),
      copy: () => {
        if (selectedNode) copyNode(selectedNode.id);
      },
      paste: () => paste(null),
      duplicate: () => duplicateNodes(selection.nodes),
      toggleOff: () => toggleOff(selection.nodes),
      togglePin: () => {
        if (selectedNode) void togglePin(selectedNode.id);
      },
      rename: () => {
        if (selectedNode) renameNode(selectedNode.id);
      },
      fit: () => canvasApi.current?.fit(),
      zoom100: () => canvasApi.current?.zoomTo(1),
    },
    preview !== null,
  );

  const deleteWorkflow = async () => {
    if (!savedId) return;
    // Nothing more is saved into a workflow on its way out.
    autosave.stop();
    try {
      await remove(savedId);
    } catch (error) {
      toastError(toast, t("viewPage.deleteFailed"), error);
      throw error;
    }
    markSaved(spec);
    onSaved(null);
    toast({ title: t("viewPage.deleted") });
    onDeleted();
  };

  // ---- a draft from chat: Save (a normal draft, listed) / Discard (gone) -----
  const saveChatDraft = async () => {
    if (!userId || !savedId || savingChatDraft) return;
    setSavingChatDraft(true);
    try {
      // The edits made here go first, so what is saved is what is on screen.
      await autosave.flush();
      const saved = await saveAgentWorkflow(userId, savedId);
      setChatDraftState(null);
      onSaved(saved);
      toast({ title: t("ws.draftSaved"), description: t("ws.draftSavedBody") });
    } catch (error) {
      toastError(toast, t("ws.draftSaveFailed"), error);
    } finally {
      setSavingChatDraft(false);
    }
  };
  const discardChatDraft = async () => {
    if (!userId || !savedId) return;
    // Nothing more is saved into a draft on its way out.
    autosave.stop();
    try {
      await discardAgentWorkflow(userId, savedId);
    } catch (error) {
      toastError(toast, t("ws.discardFailed"), error);
      throw error;
    }
    markSaved(spec);
    toast({ title: t("ws.discarded") });
    if (onBackToChat) onBackToChat(chatDraftState?.conversationId ?? null);
    else onDeleted();
  };

  // ---- the step editor and the settings wizard -------------------------------------
  const updateSelected = (config: Record<string, unknown>, cases?: WorkflowCasesChange) => {
    if (!selectedNode) return;
    dispatch(
      {
        type: "update-node",
        id: selectedNode.id,
        patch: { config },
        ...(cases?.rename ? { renameBranches: [cases.rename] } : {}),
        ...(cases?.drop ? { dropBranches: [cases.drop] } : {}),
      },
      { coalesce: cases ? undefined : `config:${selectedNode.id}` },
    );
  };

  /** A trigger's Starts: the same trigger, another kind (manual ↔ schedule), its connections kept; one undo step. */
  const swapTriggerKind = (kind: string) => {
    if (!selectedNode || selectedNode.kind === kind) return;
    const fresh = createNode(spec, kind, kindInfoOf(catalog, kind), selectedNode.position);
    dispatch({
      type: "replace",
      spec: {
        ...spec,
        nodes: spec.nodes.map((node) =>
          node.id === selectedNode.id ? { ...node, kind, label: null, config: fresh.config } : node,
        ),
      },
    });
  };

  // ‹ › in the editor: the workflow's steps in run order, round and round.
  const order = React.useMemo(() => workflowOrder(spec), [spec]);
  const orderIndex = selectedNode ? order.indexOf(selectedNode.id) : -1;
  const stepTo = (offset: number) => {
    if (orderIndex < 0 || !order.length) return;
    const nextId = order[(orderIndex + offset + order.length) % order.length];
    changeSelection({ nodes: [nextId], edges: [] });
    requestReveal(nextId, true);
    openEditor({ target: "node", start: null });
  };

  const editingNode = editor?.target === "node" ? selectedNode : null;
  const editorOpen = editor !== null && (editor.target === "settings" || editingNode !== null) && preview === null;
  const editorBody =
    editor?.target === "node" && editingNode ? (
      <StepWizard
        key={editor.token}
        node={editingNode}
        info={kindInfoOf(catalog, editingNode.kind)}
        spec={spec}
        catalog={catalog}
        issues={visibleIssues.filter((issue) => issue.nodeId === editingNode.id)}
        compact={mobile}
        start={editor.start}
        nav={
          orderIndex >= 0
            ? { index: orderIndex, total: order.length, prev: () => stepTo(-1), next: () => stepTo(1) }
            : null
        }
        onClose={closeEditor}
        onRename={(to) => {
          dispatch({ type: "rename-node", from: editingNode.id, to });
          changeSelection({ nodes: [to], edges: [] });
        }}
        onLabel={(label) =>
          dispatch({ type: "update-node", id: editingNode.id, patch: { label } }, { coalesce: `label:${editingNode.id}` })
        }
        onConfig={updateSelected}
        onSettings={(settings) =>
          dispatch(settingsChange(editingNode, kindInfoOf(catalog, editingNode.kind), settings), {
            coalesce: `settings:${editingNode.id}`,
          })
        }
        onKind={swapTriggerKind}
        test={{
          workflowId: savedId,
          pin: pins.pins[editingNode.id] ?? null,
          pinnable: pinnableNode(editingNode.id),
          pinBusy: pins.busy === editingNode.id,
          execute: stepExecute.stateOf(editingNode.id),
          onExecute: () => void executeStep(editingNode.id),
          onPin: (output, sourceRunId) => pins.pin(editingNode.id, output, sourceRunId),
          onUnpin: () => pins.unpin(editingNode.id),
          onOpenStep: openTestStep,
          stepName: nodeName,
        }}
      />
    ) : editor?.target === "settings" ? (
      <WorkflowSettingsWizard
        key={editor.token}
        spec={spec}
        dispatch={dispatch}
        issues={visibleIssues.filter((issue) => !issue.nodeId)}
        compact={mobile}
        start={editor.start}
        notify={savedId ? notifyState : null}
        onNotify={changeNotify}
        onClose={closeEditor}
      />
    ) : null;

  // Unpublished changes against a live version: the header's "Changes" and the History panel's top section.
  const changesShown = Boolean(savedId) && live.spec !== null && live.versionNo !== null && unpublished;
  const historyBody = savedId ? (
    <WorkflowHistory
      history={history}
      workflowName={spec.name.trim() || t("ws.thisWorkflow")}
      currentVersionNo={live.versionNo}
      draft={
        changesShown && live.spec
          ? {
              spec,
              live: live.spec,
              liveVersionNo: live.versionNo,
              discarding: discardingChanges,
              onDiscard: () => setConfirmDiscardChanges(true),
            }
          : null
      }
      previewing={preview}
      onPreview={showPreview}
      onRequestRestore={setConfirmRestore}
    />
  ) : null;

  const carried = stepDrag.carry ? kindInfoOf(catalog, stepDrag.carry.kind) : null;

  return (
    <WorkflowDraftContext.Provider value={draftHandle}>
    <div className="wf-builder flex h-full min-h-0 flex-col">
      <BuilderHeader
        backLabel={backLabel}
        onBack={() => leaveTo(onExit)}
        name={spec.name}
        onName={(value) => dispatch({ type: "set-name", value }, { coalesce: "name" })}
        nameMissing={nameMissing}
        compact={mobile}
        saveStatus={
          <SaveStatus status={autosave.status} liveVersionNo={live.versionNo} compact={mobile} onClick={saveNow} />
        }
        issues={
          <IssuesPill
            issues={visibleIssues}
            checking={server.checking}
            compact={mobile}
            nodeName={nodeName}
            nodeKind={nodeKind}
            onPick={goToIssue}
          />
        }
        saved={Boolean(savedId)}
        testing={testRunner.starting}
        publishLabel={publishInfo.label}
        publishEnabled={publishInfo.enabled}
        publishTip={publishInfo.tip}
        publishing={publisher.publishing}
        onPublish={() => void publishRef.current()}
        onTestRun={startTestRun}
        onSettings={openSettings}
        settingsOpen={editor?.target === "settings"}
        onHistory={openHistory}
        changes={changesShown ? { liveVersionNo: live.versionNo, onOpen: openHistory } : null}
        onDelete={() => setConfirmDelete(true)}
      />

      <BuilderBanners
        chatDraft={
          chatDraftState && live.versionNo === null
            ? {
                saving: savingChatDraft,
                onSave: () => void saveChatDraft(),
                onDiscard: () => setConfirmDiscardChat(true),
                onBackToChat:
                  chatDraftState.conversationId && onBackToChat
                    ? () => leaveTo(() => onBackToChat(chatDraftState.conversationId))
                    : null,
              }
            : null
        }
        draftNotice={draftNotice}
        onDismissDraftNotice={() => setDraftNotice(null)}
        preview={preview}
        mobile={mobile}
        restoring={history.restoringVersion}
        onRestorePreview={() => preview !== null && setConfirmRestore(preview)}
        onOpenHistory={() => setHistoryOpen(true)}
        onClosePreview={() => setPreview(null)}
      />

      {/* ---- the canvas (the step picker, the history and the editor sit over it) ----
          `overflow-clip`, not `hidden`: a clipping box that is no scroll
          container, so no focus() or caret inside a panel can scroll it. */}
      <div className="relative flex min-h-0 flex-1 overflow-clip">
        <div
          ref={frameRef}
          className="relative isolate min-h-0 min-w-0 flex-1 overflow-clip bg-[radial-gradient(ellipse_at_top,hsl(var(--primary)/0.05),transparent_60%)]"
          data-testid="workflow-canvas-frame"
          onKeyDown={(event) => {
            // Esc on the canvas lets go of the pick (a menu or panel handles its own Esc first).
            if (event.key === "Escape" && hasSelection && !event.defaultPrevented) {
              event.preventDefault();
              changeSelection(NO_SELECTION);
            }
          }}
        >
          <React.Suspense fallback={<CanvasLoading />}>
            <BuilderCanvas
              spec={spec}
              catalog={catalog}
              issueCounts={issueCounts}
              errorNodes={errorNodes}
              pinnedNodes={pinnedNodes}
              selection={selection}
              onSelectionChange={changeSelection}
              onMove={moveNodes}
              onConnect={connect}
              onRefused={refuse}
              onRemove={removeElements}
              onActivate={openNode}
              onOpenPicker={() => openPicker(null)}
              onAddAfter={(nodeId, branch) => openPicker({ type: "after", source: nodeId, branch }, nodeId)}
              onInsertOnEdge={(edgeId) => {
                const edge = spec.edges.find((entry) => entry.id === edgeId);
                openPicker({ type: "edge", edgeId }, edge?.source ?? null);
              }}
              onHandleDrop={(nodeId, branch, at) =>
                openPicker(
                  {
                    type: "after",
                    source: nodeId,
                    branch,
                    at: { x: at.x - (mobile ? 106 : NODE_CARD.width / 2), y: at.y - NODE_CARD.headerHeight / 2 },
                  },
                  nodeId,
                )
              }
              dropEdgeId={dropEdgeId}
              menuSections={menuSections}
              onMenuTarget={canvasMenu.aim}
              onLongPressMenu={canvasMenu.press}
              mobile={mobile}
              direction={direction}
              displayPositions={displayPositions}
              displayWidths={phoneLayout?.widths}
              fitSignal={fitSignal}
              reveal={reveal}
              rightInset={rightInset}
              savedSchedule={savedSchedule}
              apiRef={canvasApi}
              onMoveNotes={moveNotes}
              onRemoveNotes={removeNotes}
              onNoteText={setNoteText}
              onNoteWidth={setNoteWidth}
              editingNoteId={editingNoteId}
              onEditNote={editNote}
              notesCollapsed={notesCollapsed}
              notePositions={notePositions}
            />
          </React.Suspense>
          {/* A previewed version, read-only over the draft (which stays mounted underneath). */}
          {preview !== null ? (
            <div
              className="absolute inset-0 z-[15] bg-background"
              data-testid="workflow-preview-canvas"
              aria-label={t("ws.previewLabel", { n: preview })}
              role="region"
            >
              {previewDetail ? (
                <React.Suspense fallback={<CanvasLoading />}>
                  <PreviewGraph
                    key={preview}
                    spec={previewDetail.spec}
                    view={null}
                    catalog={catalog}
                    selectedNodeId={null}
                    onSelectNode={ignoreNodePick}
                    rightInset={historyOpen && !panelsAsSheets ? PANEL_WIDTH : 0}
                  />
                </React.Suspense>
              ) : previewFailed ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
                  <p>{t("ws.previewFailed", { n: preview })}</p>
                  <button type="button" className={BAR_SECONDARY} onClick={() => void loadVersion(preview)}>
                    {t("common:actions.retry")}
                  </button>
                </div>
              ) : (
                <CanvasLoading />
              )}
            </div>
          ) : null}

          {/* ---- floating chrome ---- */}
          {preview === null && !mobile ? (
            <>
              <div className="absolute left-4 top-4 z-20 flex items-center gap-2">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={openPickerFromSelection}
                      className={cn(FLOAT_PILL, "pl-3 pr-2")}
                      data-testid="workflow-add-step"
                      data-tour="workflow-palette"
                      aria-expanded={Boolean(picker)}
                    >
                      <Plus className="h-4 w-4" aria-hidden />
                      {t("ws.addStep")}
                      {/* eslint-disable-next-line no-restricted-syntax -- a shortcut key */}
                      <kbd className="ml-1 rounded border border-border/70 bg-muted/50 px-1 font-sans text-[10px] text-muted-foreground">
                        N
                      </kbd>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={8} className="max-w-[15rem] text-xs">
                    <span className="block font-medium">{t("ws.addStepTip")}</span>
                    <span className="mt-0.5 block text-muted-foreground">
                      {t("ws.addStepTipBody")}
                    </span>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => addNote(null)}
                      disabled={!canAddNote}
                      className={cn(FLOAT_PILL, "pl-3 pr-2 disabled:pointer-events-none disabled:opacity-50")}
                      data-testid="workflow-add-note"
                    >
                      <StickyNote className="h-4 w-4" aria-hidden />
                      {t("canvasMenu.note")}
                      {/* eslint-disable-next-line no-restricted-syntax -- a shortcut key */}
                      <kbd className="ml-1 rounded border border-border/70 bg-muted/50 px-1 font-sans text-[10px] text-muted-foreground">
                        ⇧S
                      </kbd>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={8} className="max-w-[15rem] text-xs">
                    <span className="block font-medium">{t("ws.addNoteTip")}</span>
                    <span className="mt-0.5 block text-muted-foreground">
                      {t("ws.addNoteTipBody")}
                    </span>
                  </TooltipContent>
                </Tooltip>
              </div>
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="absolute bottom-4 left-1/2 z-20 hidden -translate-x-1/2 items-center gap-2 rounded-full border border-border/70 bg-card/90 px-3 py-1.5 text-[12px] text-muted-foreground shadow-[0_8px_24px_-16px_hsl(var(--foreground)/0.5)] backdrop-blur transition-colors hover:text-foreground focus-ring lg:inline-flex"
                style={rightInset ? { marginLeft: -rightInset / 2 } : undefined}
              >
                {/* eslint-disable-next-line no-restricted-syntax -- a key name */}
                <kbd className="rounded border border-border/70 bg-muted/50 px-1 font-sans text-[10px]">Ctrl</kbd>
                {/* eslint-disable-next-line no-restricted-syntax -- a key name */}
                <kbd className="rounded border border-border/70 bg-muted/50 px-1 font-sans text-[10px]">K</kbd>
                {t("ws.everythingElse")}
              </button>
            </>
          ) : null}
          {preview === null && mobile ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
              <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-border/70 bg-card/95 p-1 shadow-[0_12px_32px_-16px_hsl(var(--foreground)/0.45)] backdrop-blur">
                <button
                  type="button"
                  onClick={openPickerFromSelection}
                  data-tour="workflow-palette"
                  data-testid="workflow-add-step"
                  className="inline-flex h-11 items-center gap-1.5 rounded-full bg-primary px-4 text-[14px] font-semibold text-primary-foreground active:scale-[0.97] focus-ring"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  {t("ws.addStep")}
                </button>
                <button
                  type="button"
                  className={BAR_ICON}
                  onClick={() => (selectedNode ? openNode(selectedNode.id) : openSettings())}
                  aria-label={selectedNode ? t("ws.editStep") : t("output.settings")}
                >
                  {selectedNode ? <Pencil aria-hidden /> : <Settings2 aria-hidden />}
                </button>
                <button type="button" className={BAR_ICON} onClick={undo} disabled={!canUndo} aria-label={t("canvasMenu.undo")}>
                  <Undo2 aria-hidden />
                </button>
                <button type="button" className={BAR_ICON} onClick={() => setCommandOpen(true)} aria-label={t("ws.commands")}>
                  <CommandIcon aria-hidden />
                </button>
              </div>
            </div>
          ) : null}

          {/* The step picker: docked over the right edge (a sheet on a phone); the graph and the "+" stay in sight. */}
          <StepPicker
            open={Boolean(picker) && preview === null}
            compact={panelsAsSheets}
            catalog={catalog}
            isLoading={catalogLoading}
            error={catalogError}
            onRetry={onRetryCatalog}
            origin={
              pickerOrigin
                ? {
                    // Its own name, else its kind's (a step's id reads as code).
                    label: pickerOrigin.label?.trim() || kindInfoOf(catalog, pickerOrigin.kind)?.label || pickerOrigin.id,
                    kind: pickerOrigin.kind,
                  }
                : null
            }
            hidden={pickerAside}
            onPick={(kind) => addStep(kind, picker?.placement ?? null, { pick: true })}
            onItemPointerDown={stepDrag.onPointerDown}
            onClose={() => setPicker(null)}
          />

          {/* Version history: docked on the right (it previews versions on the canvas beside it). */}
          <DockedPanel
            open={historyOpen && Boolean(savedId)}
            compact={panelsAsSheets}
            onClose={() => setHistoryOpen(false)}
            label={t("header.versionHistory")}
          >
            <PanelHeader
              title={t("header.versionHistory")}
              subtitle={t("ws.historySubtitle")}
              onClose={() => setHistoryOpen(false)}
              closeLabel={t("ws.closeHistory")}
            />
            <PanelBody>{historyBody}</PanelBody>
          </DockedPanel>

          {/* The step editor and the settings wizard: a central panel (a bottom sheet on a phone). */}
          <CenterPanel
            open={editorOpen}
            compact={mobile}
            onClose={closeEditor}
            label={editor?.target === "settings" ? t("ws.settings") : t("ws.editTheStep")}
          >
            {editorBody}
          </CenterPanel>

          <CanvasMenuSheet
            open={canvasMenu.sheetOpen}
            title={canvasMenuTitle(canvasMenu.menu.target)}
            sections={menuSections}
            onClose={canvasMenu.closeSheet}
          />
        </div>
      </div>

      <CommandBar
        open={commandOpen}
        onOpenChange={setCommandOpen}
        nodes={spec.nodes}
        catalog={catalog}
        canUndo={canUndo}
        canRedo={canRedo}
        actions={{
          addStep: openPickerFromSelection,
          addNote: canAddNote ? () => addNote(null) : null,
          tidy,
          fit: () => canvasApi.current?.fit(),
          undo,
          redo,
          save: saveNow,
          publish: publishInfo.enabled ? () => void publishRef.current() : null,
          run: savedId && live.versionNo !== null ? () => leaveTo(() => onOpenView(savedId)) : null,
          testRun: startTestRun,
          history: savedId ? openHistory : null,
          settings: openSettings,
          goTo: goToNode,
        }}
      />

      {/* The step a drag carries out of the picker: a card-shaped ghost under the pointer. */}
      {stepDrag.carry && typeof document !== "undefined"
        ? createPortal(
            <div
              aria-hidden
              className="pointer-events-none fixed z-[100] flex w-[13.5rem] -translate-x-1/2 -translate-y-1/2 items-center gap-2.5 rounded-2xl border border-primary/40 bg-card px-3 py-2.5 shadow-[0_18px_40px_-18px_hsl(var(--foreground)/0.55)]"
              style={{ left: stepDrag.carry.x, top: stepDrag.carry.y }}
              data-testid="workflow-drag-ghost"
            >
              <KindTile kind={stepDrag.carry.kind} size="sm" />
              <span className="truncate text-[13px] font-semibold text-foreground">{carried?.label ?? stepDrag.carry.kind}</span>
            </div>,
            document.body,
          )
        : null}

      <ConfirmDialog
        open={confirmRestore !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmRestore(null);
        }}
        title={t("ws.restoreTitle", { n: confirmRestore ?? "" })}
        description={
          <>
            {live.versionNo !== null
              ? t("ws.restoreBodyLive", { n: confirmRestore, live: live.versionNo })
              : t("ws.restoreBody", { n: confirmRestore })}
            {unpublished ? (
              <span className="mt-2 block font-medium text-destructive">
                {t("ws.restoreUnpublished")}
              </span>
            ) : null}
          </>
        }
        confirmLabel={unpublished ? t("ws.replaceDraft") : t("ws.restore")}
        destructive={unpublished}
        onConfirm={async () => {
          if (confirmRestore === null) return;
          await restoreVersion(confirmRestore);
        }}
      />

      <RunInputDialog
        open={testInputsOpen}
        onOpenChange={setTestInputsOpen}
        workflowName={spec.name.trim() || t("ws.thisWorkflow")}
        inputs={spec.inputs}
        test
        onStart={async (inputs) => {
          const error = await runTest(inputs);
          if (error) {
            adoptTestIssues(error);
            throw new Error(error.message);
          }
        }}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={spec.name.trim() ? t("viewPage.deleteTitle", { name: spec.name.trim() }) : t("viewPage.deleteTitleUnnamed")}
        description={t("viewPage.deleteBody")}
        confirmLabel={t("header.deleteWorkflow")}
        onConfirm={deleteWorkflow}
      />

      <ConfirmDialog
        open={confirmDiscardChanges}
        onOpenChange={setConfirmDiscardChanges}
        title={t("draftChanges.discardTitle")}
        description={t("draftChanges.discardBody", { n: live.versionNo ?? 1 })}
        confirmLabel={t("draftChanges.discard")}
        destructive
        onConfirm={discardChanges}
      />

      <ConfirmDialog
        open={confirmDiscardChat}
        onOpenChange={setConfirmDiscardChat}
        title={t("ws.discardTitle")}
        description={t("ws.discardBody")}
        confirmLabel={t("ws.discard")}
        onConfirm={discardChatDraft}
      />

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={t("ws.clearTitle")}
        description={t("ws.clearBody")}
        confirmLabel={t("canvasMenu.clearCanvas")}
        onConfirm={clearCanvas}
      />

      <ConfirmDialog
        open={conflictOpen}
        onOpenChange={setConflictOpen}
        title={t("ws.conflictTitle")}
        description={t("ws.conflictBody")}
        confirmLabel={t("ws.reload")}
        cancelLabel={t("ws.notNow")}
        destructive={false}
        onConfirm={reloadDraft}
      />

      <ConfirmDialog
        open={guard.pending}
        onOpenChange={(open) => {
          if (!open) guard.stay();
        }}
        title={t("ws.leaveTitle")}
        description={t("ws.leaveBody")}
        confirmLabel={t("ws.leave")}
        cancelLabel={t("ws.keepEditing")}
        destructive={false}
        onConfirm={guard.leave}
      />
    </div>
    </WorkflowDraftContext.Provider>
  );
}

function CanvasLoading() {
  const { t } = useTranslation(["workflows", "common"]);
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground" aria-busy="true" aria-label={t("ws.loadingCanvas")}>
      <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
    </div>
  );
}
