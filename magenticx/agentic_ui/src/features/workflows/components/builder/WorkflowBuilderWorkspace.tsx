import * as React from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Command as CommandIcon, Loader2, Pencil, Plus, Settings2, StickyNote, Trash2, Undo2, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { toastError } from "@/shared/lib/toast";
import { useToast } from "@/shared/hooks/use-toast";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useLeaveGuard } from "@/shared/hooks/useLeaveGuard";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Sheet, SheetContent, SheetTitle } from "@/shared/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type {
  Workflow,
  WorkflowBuilderIssue,
  WorkflowBuilderSelection,
  WorkflowCasesChange,
  WorkflowLayoutDirection,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowPlacement,
  WorkflowSchedule,
  WorkflowSpec,
} from "@/shared/lib/types";
import { useCanvasMenu } from "@/features/workflows/hooks/useCanvasMenu";
import { useBuilderShortcuts } from "@/features/workflows/hooks/useBuilderShortcuts";
import { useStepDrag } from "@/features/workflows/hooks/useStepDrag";
import { useWorkflowDraft } from "@/features/workflows/hooks/useWorkflowDraft";
import { useWorkflowDraftAutosave } from "@/features/workflows/hooks/useWorkflowDraftAutosave";
import { useWorkflowHistory } from "@/features/workflows/hooks/useWorkflowHistory";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { useWorkflowMutations } from "@/features/workflows/hooks/useWorkflowMutations";
import { useWorkflowValidation } from "@/features/workflows/hooks/useWorkflowValidation";
import { useWorkflowTools } from "@/features/workflows/hooks/useWorkflowTools";
import { nodeLabel } from "@/features/workflows/lib/kinds";
import {
  BAR_SECONDARY,
  FLOAT_PILL,
  ICON_BUTTON,
  INSPECTOR_DRAWER_WIDTH,
  MAX_NOTE_CHARS,
  MAX_NOTES,
  NOTE_PLACEHOLDER,
  PICKER_WIDTH,
} from "@/features/workflows/lib/builder/consts";
import { createNode, newNoteId, normalizeSpec, snap } from "@/features/workflows/lib/builder/draft";
import {
  layoutSpec,
  layoutSpecTB,
  nextNodePosition,
  phoneNotePositions,
  specBoxes,
  specHandleTop,
} from "@/features/workflows/lib/builder/flow";
import { alignSelection, compactSpacing, distributeSelection, straightenBranches } from "@/features/workflows/lib/layout";
import { NODE_CARD, nodeBranches } from "@/features/workflows/lib/nodeCard";
import { TOOL_KIND, canConnect, kindInfoOf } from "@/features/workflows/lib/builder/graph";
import { fieldDomId, newEdgeId } from "@/features/workflows/lib/builder/ids";
import { placeStep } from "@/features/workflows/lib/builder/placement";
import { canvasMenuSections, canvasMenuTitle } from "@/features/workflows/lib/builder/canvasMenu";
import { checkSpec, issueCountByNode, mergeIssues } from "@/features/workflows/lib/builder/validate";
import { KindTile } from "../workflow_parts/KindTile";
import type { BuilderCanvasApi } from "./builder_parts/BuilderCanvas";
import { BuilderBanners } from "./builder_parts/BuilderBanners";
import { BuilderHeader } from "./builder_parts/BuilderHeader";
import { CanvasMenuSheet } from "./builder_parts/CanvasMenuSheet";
import { CommandBar } from "./builder_parts/CommandBar";
import { IssuesPill } from "./builder_parts/IssuesPill";
import { NodeInspector } from "./builder_parts/NodeInspector";
import { SaveStatus } from "./builder_parts/SaveStatus";
import { StepPicker } from "./builder_parts/StepPicker";
import { WorkflowHistory } from "./builder_parts/WorkflowHistory";
import { WorkflowSettings } from "./builder_parts/WorkflowSettings";

// The canvas brings React Flow along: its own chunk, fetched when the builder opens.
const BuilderCanvas = React.lazy(() => import("./builder_parts/BuilderCanvas"));
// A previewed version is drawn read-only by the workflow view's graph (its own chunk).
const PreviewGraph = React.lazy(() => import("../workflow_view_parts/WorkflowGraph"));
/** The preview graph's node clicks go nowhere: it is read-only. */
const ignoreNodePick = () => undefined;

const NO_SELECTION: WorkflowBuilderSelection = { nodes: [], edges: [] };
const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * The inspector drawer's motion, fixed once: it slides in when it opens and
 * out when it closes, and nothing else hands it new targets.
 */
const DRAWER_MOTION = {
  initial: { x: "100%", opacity: 0.6 },
  animate: { x: 0, opacity: 1 },
  exit: { x: "100%", opacity: 0.6, transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } },
  transition: { duration: 0.3, ease: [0.22, 1, 0.36, 1] },
} as const;
const DRAWER_MOTION_REDUCED = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0, transition: { duration: 0.12 } },
  transition: { duration: 0.3, ease: [0.22, 1, 0.36, 1] },
} as const;
/** The drawer's content swapping (another step picked): a short fade. */
const SWAP_MOTION = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, transition: { duration: 0.08 } },
  transition: { duration: 0.18, ease: "easeOut" },
} as const;
const SWAP_MOTION_REDUCED = { ...SWAP_MOTION, initial: { opacity: 0 } } as const;

/** The phone bar's icon buttons: 44px high (its own size), like the preview's bar. */
const BAR_ICON =
  "flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-[background-color,color,transform] hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:scale-[0.94] focus-ring disabled:pointer-events-none disabled:opacity-40 [&_svg]:h-4 [&_svg]:w-4";

/**
 * Scroll `element` into view inside `container` only (a plain `focus()`
 * scrolls every scrollable ancestor, the canvas frame too).
 */
function scrollWithin(container: HTMLElement | null, element: HTMLElement, smooth: boolean) {
  if (!container || !container.contains(element)) return;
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
 * The inspector slides over the canvas from the right when a step is picked
 * (or Settings) and goes on Esc or ×. Sticky notes (R3) come from Add note
 * (Shift+S, the canvas menu, the command bar) and are edited in place. The
 * desktop draws the spec's orientation (`layout.direction`, the canvas menu's
 * Orientation); a phone draws the graph top to bottom from its own layout,
 * notes read only above it, and nothing moved there is saved (plan 50 D3).
 *
 * It owns the draft (`useWorkflowDraft`: every gesture one undo step) and
 * what watches it: the builder's own checks, the server's ~800 ms later, the
 * leave guard, the local autosave. Save is plan 38's (explicit; a new
 * version) until R5's draft / publish replaces it.
 */
export function WorkflowBuilderWorkspace({
  workflowId,
  initialSpec,
  savedVersion,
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
  onDeleted,
  initialPanel = null,
}: {
  /** The saved workflow; null until the first save. */
  workflowId: string | null;
  initialSpec: WorkflowSpec;
  /** The version the initial spec is (null for a new workflow). */
  savedVersion: number | null;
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
  onDeleted: () => void;
  /** Open with the History panel showing (the workflow view's History link). */
  initialPanel?: "history" | null;
}) {
  const { toast } = useToast();
  const mobile = useIsMobile();
  const reduceMotion = useReducedMotion();
  const { spec, dispatch, undo, redo, canUndo, canRedo, dirty, markSaved, reset, restore } = useWorkflowDraft(
    initialSpec,
    workflowId ? initialSpec : null,
  );
  const { save: saveWorkflow, remove } = useWorkflowMutations();
  const [savedId, setSavedId] = React.useState<string | null>(workflowId);
  const [version, setVersion] = React.useState<number | null>(savedVersion);
  // The schedule as the bridge last synced it: every save answers with it.
  const [savedSchedule, setSavedSchedule] = React.useState<WorkflowSchedule | null>(initialSchedule);
  const [selection, setSelection] = React.useState<WorkflowBuilderSelection>(NO_SELECTION);
  const [saving, setSaving] = React.useState<"checking" | "saving" | null>(null);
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
  // A phone's inspector sheet.
  const [inspectorOpen, setInspectorOpen] = React.useState(false);
  // The workflow's settings in the drawer (nothing picked).
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  // The History panel in the drawer (a phone: a sheet), and the version laid
  // read-only over the canvas, if any.
  const [historyOpen, setHistoryOpen] = React.useState(initialPanel === "history" && Boolean(workflowId));
  const [preview, setPreview] = React.useState<number | null>(null);
  const [confirmRestore, setConfirmRestore] = React.useState<number | null>(null);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const inspectorRef = React.useRef<HTMLDivElement>(null);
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

  // ---- autosave: unsaved edits survive leaving, offered back on return ----
  const userId = useWorkflowUserId();
  const autosave = useWorkflowDraftAutosave({ userId, workflowId: savedId, spec, dirty, initial: initialSpec });

  // ---- leaving --------------------------------------------------------------
  const guard = useLeaveGuard(dirty && saving === null);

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
    // A pick takes the drawer over from the settings (and the history).
    if (next.nodes.length || next.edges.length) {
      setSettingsOpen(false);
      setHistoryOpen(false);
      setPreview(null);
    }
    setSelection((current) =>
      sameIds(current.nodes, next.nodes) && sameIds(current.edges, next.edges) ? current : next,
    );
  }, []);
  const hasSelection = selection.nodes.length > 0 || selection.edges.length > 0;

  const openHistory = React.useCallback(() => {
    if (!savedId) return;
    setPicker(null);
    setSettingsOpen(false);
    setSelection(NO_SELECTION);
    setInspectorOpen(false);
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

  // Desktop: the drawer is open while something is picked, or the settings
  // (or the history) are — unless the step picker has the right edge.
  const drawerOpen = !mobile && !picker && (settingsOpen || historyOpen || hasSelection);
  const rightInset = mobile ? 0 : picker ? PICKER_WIDTH : drawerOpen ? INSPECTOR_DRAWER_WIDTH : 0;

  // A step is brought into view only once the drawer has finished opening (one
  // move after the slide, never during it); with the drawer already open, or
  // on a phone (no drawer), at once.
  const drawerReady = React.useRef(false);
  const pendingReveal = React.useRef<{ nodeId: string; centre: boolean } | null>(null);
  const requestReveal = React.useCallback(
    (nodeId: string, centre = false) => {
      if (mobile || drawerReady.current) {
        pendingReveal.current = null;
        setReveal({ nodeId, at: Date.now(), centre });
      } else {
        pendingReveal.current = { nodeId, centre };
      }
    },
    [mobile],
  );
  const drawerOpenRef = React.useRef(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  React.useEffect(() => {
    if (drawerOpen) return;
    drawerReady.current = false;
    pendingReveal.current = null;
  }, [drawerOpen]);
  const onDrawerSettled = React.useCallback(() => {
    if (!drawerOpenRef.current) return;
    drawerReady.current = true;
    const pending = pendingReveal.current;
    pendingReveal.current = null;
    if (pending) setReveal({ nodeId: pending.nodeId, at: Date.now(), centre: pending.centre });
  }, []);

  const closeDrawer = React.useCallback(() => {
    setSettingsOpen(false);
    setHistoryOpen(false);
    setPreview(null);
    changeSelection(NO_SELECTION);
  }, [changeSelection]);

  const openSettings = React.useCallback(() => {
    setPicker(null);
    if (mobile) {
      changeSelection(NO_SELECTION);
      setInspectorOpen(true);
      return;
    }
    changeSelection(NO_SELECTION);
    setHistoryOpen(false);
    setPreview(null);
    setSettingsOpen(true);
  }, [mobile, changeSelection]);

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
              // Never scroll anything but the inspector itself (see scrollWithin).
              element.focus({ preventScroll: true });
              if (select && element instanceof HTMLInputElement) element.select();
              scrollWithin(inspectorRef.current, element, !reduceMotion);
              return;
            }
          }
        },
        reduceMotion ? 30 : 220,
      );
    },
    [reduceMotion],
  );

  /** An issue picked: its step selected, the camera centred on it, its editor open at the field. */
  const goToIssue = React.useCallback(
    (issue: WorkflowBuilderIssue) => {
      setPicker(null);
      changeSelection(issue.nodeId ? { nodes: [issue.nodeId], edges: [] } : NO_SELECTION);
      if (issue.nodeId) requestReveal(issue.nodeId, true);
      else setSettingsOpen(true);
      setInspectorOpen(true);
      focusField(issue.nodeId, issue.field);
    },
    [changeSelection, focusField, requestReveal],
  );

  // A step picked on a wide screen: keep it out from under the drawer.
  const pickedId = selectedNode?.id ?? null;
  React.useEffect(() => {
    if (pickedId && !mobile) requestReveal(pickedId);
  }, [pickedId, mobile, requestReveal]);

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
  const displayPositions = React.useMemo(
    () => (phoneLayout ? { ...phoneLayout.positions, ...phoneMoves } : undefined),
    [phoneLayout, phoneMoves],
  );
  const notePositions = React.useMemo(
    () => (phoneLayout ? { ...phoneNotePositions(spec, phoneLayout.positions), ...phoneNoteMoves } : undefined),
    [phoneLayout, spec, phoneNoteMoves],
  );

  // ---- editing ----------------------------------------------------------------
  /** The step picker, for a placement (null: after the picked step, or loose). */
  const openPicker = React.useCallback(
    (placement: WorkflowPlacement | null, originId: string | null = null) => {
      setSettingsOpen(false);
      setHistoryOpen(false);
      setInspectorOpen(false);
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
    const branches = nodeBranches(origin, kindInfoOf(catalog, origin.kind));
    const wired = new Set(spec.edges.filter((edge) => edge.source === origin.id).map((edge) => edge.branch ?? ""));
    const branch = branches.find((name) => !wired.has(name)) ?? null;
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
          title: `${info.label} is unavailable`,
          description: info.unavailableReason ?? "This step can't run on this server.",
        });
        return;
      }
      const node = createNode(spec, kind, info, { x: 0, y: 0 });
      let where: WorkflowPlacement = placement ?? { type: "canvas", at: nextNodePosition(spec, null) };
      // A phone's points are in its own top → bottom layout: the step is saved
      // beside the desktop graph, and shown where it was put.
      let phonePoint: { x: number; y: number } | null = null;
      if (mobile && where.type === "canvas") {
        phonePoint = where.at;
        where = { type: "canvas", at: nextNodePosition(spec, null) };
      } else if (mobile && where.type === "after" && where.at) {
        phonePoint = where.at;
        where = { ...where, at: undefined };
      }
      const placed = placeStep(spec, catalog, node, where);
      if (!placed.ok) {
        toast({ title: "Can't add it there", description: placed.reason });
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
      // Added by click: picked (the next click adds after it). Dropped: placed only.
      if (pick) changeSelection({ nodes: [placed.node.id], edges: [] });
    },
    [catalog, spec, mobile, dispatch, changeSelection, toast],
  );

  const connect = React.useCallback(
    (connection: { source: string; target: string; branch: string | null }) => {
      const check = canConnect(spec, catalog, connection);
      if (!check.ok) {
        toast({ title: "Can't connect these", description: check.reason });
        return;
      }
      dispatch({
        type: "add-edge",
        edge: { id: newEdgeId(new Set(spec.edges.map((edge) => edge.id))), ...connection },
      });
    },
    [spec, catalog, dispatch, toast],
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
      dispatch({ type: "add-note", note: { id, text: NOTE_PLACEHOLDER, position: snap(position), width: null } });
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
    (reason: string) => toast({ title: "Can't connect these", description: reason }),
    [toast],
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
        const node = { ...copy, label: source.label ?? null, config: structuredClone(source.config) };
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

  const activate = React.useCallback(() => {
    setInspectorOpen(true);
    window.setTimeout(() => {
      inspectorRef.current
        ?.querySelector<HTMLElement>("input, textarea, [role=combobox], button")
        ?.focus({ preventScroll: true });
    }, 60);
  }, []);

  const openNode = React.useCallback(
    (nodeId: string) => {
      setPicker(null);
      changeSelection({ nodes: [nodeId], edges: [] });
      activate();
    },
    [changeSelection, activate],
  );

  /** Rename: the editor opens with its label field selected. */
  const renameNode = React.useCallback(
    (nodeId: string) => {
      setPicker(null);
      changeSelection({ nodes: [nodeId], edges: [] });
      setInspectorOpen(true);
      focusField(nodeId, "label", true);
    },
    [changeSelection, focusField],
  );

  const goToNode = React.useCallback(
    (nodeId: string) => {
      setPicker(null);
      changeSelection({ nodes: [nodeId], edges: [] });
      requestReveal(nodeId, true);
      setInspectorOpen(true);
    },
    [changeSelection, requestReveal],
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
    actions: {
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

  // ---- save ---------------------------------------------------------------------
  const save = async () => {
    if (saving) return;
    setAttempted(true);
    const blocking = allIssues.find((issue) => issue.source === "client" && issue.severity === "error");
    if (blocking) {
      goToIssue(blocking);
      return;
    }
    setSaving("checking");
    const checked = await server.validateNow();
    const first = checked?.find((issue) => issue.severity === "error");
    if (first) {
      setSaving(null);
      goToIssue(first);
      return;
    }
    setSaving("saving");
    const sent = normalizeSpec(spec);
    const result = await saveWorkflow(savedId, sent);
    setSaving(null);
    if (!result.ok) {
      if (result.invalid) {
        const placed = server.adopt(result.invalid, sent);
        const firstPlaced = placed[0];
        if (firstPlaced) goToIssue(firstPlaced);
        toast({ title: "Not saved", description: result.message });
      } else {
        toastError(toast, "The workflow wasn't saved", result.error, { description: result.message });
      }
      return;
    }
    const workflow = result.workflow;
    // Saved: the autosaved copy (under this key: `new` before a first save) is done with.
    autosave.clear();
    markSaved(spec);
    const before = version;
    setVersion(workflow.latestVersionNo);
    setSavedSchedule(workflow.schedule ?? null);
    onSaved(workflow);
    if (historyOpen) void history.reload();
    if (!savedId) {
      setSavedId(workflow.id);
      toast({ title: "Workflow created", description: "Version 1 is saved. Run it from the top bar." });
      onCreated(workflow.id);
    } else if (workflow.latestVersionNo !== null && workflow.latestVersionNo !== before) {
      toast({ title: `Saved as version ${workflow.latestVersionNo}`, description: "New runs use this version." });
    } else {
      toast({ title: "No changes to save", description: `Still version ${workflow.latestVersionNo ?? before ?? 1}.` });
    }
  };
  const saveRef = React.useRef(save);
  saveRef.current = save;

  const restoreVersion = async (versionNo: number) => {
    const before = version;
    const workflow = await history.restore(versionNo);
    if (!workflow) return;
    // The restored spec is the newest version now: the builder loads it as saved.
    const restoredSpec = workflow.spec ?? history.details[versionNo]?.spec ?? null;
    if (restoredSpec) reset(restoredSpec);
    autosave.clear();
    setAttempted(false);
    setPreview(null);
    changeSelection(NO_SELECTION);
    setVersion(workflow.latestVersionNo);
    setSavedSchedule(workflow.schedule ?? null);
    setFitSignal((n) => n + 1);
    onSaved(workflow);
    if (workflow.latestVersionNo !== null && workflow.latestVersionNo !== before) {
      toast({
        title: `Version ${versionNo} restored`,
        description: `Saved as version ${workflow.latestVersionNo}; new runs use it. Every earlier version is still in the history.`,
      });
    } else {
      toast({ title: "Nothing to restore", description: `Version ${versionNo} is the same as the current version.` });
    }
  };

  // ---- keyboard ----------------------------------------------------------------------
  useBuilderShortcuts(
    {
      save: () => void saveRef.current(),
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
    try {
      await remove(savedId);
    } catch (error) {
      toastError(toast, "The workflow wasn't deleted", error);
      throw error;
    }
    autosave.clear();
    markSaved(spec);
    onSaved(null);
    toast({ title: "Workflow deleted" });
    onDeleted();
  };

  // ---- the inspector ------------------------------------------------------------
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

  const historyBody = savedId ? (
    <WorkflowHistory
      history={history}
      workflowName={spec.name.trim() || "this workflow"}
      currentVersionNo={version}
      previewing={preview}
      onPreview={showPreview}
      onRequestRestore={setConfirmRestore}
    />
  ) : null;

  const inspectorBody = historyOpen && !mobile ? (
    historyBody
  ) : selectedNode ? (
    <NodeInspector
      key={selectedNode.id}
      node={selectedNode}
      info={kindInfoOf(catalog, selectedNode.kind)}
      spec={spec}
      issues={visibleIssues.filter((issue) => issue.nodeId === selectedNode.id)}
      onRename={(to) => {
        dispatch({ type: "rename-node", from: selectedNode.id, to });
        changeSelection({ nodes: [to], edges: [] });
      }}
      onLabel={(label) =>
        dispatch({ type: "update-node", id: selectedNode.id, patch: { label } }, { coalesce: `label:${selectedNode.id}` })
      }
      onConfig={updateSelected}
    />
  ) : selection.nodes.length > 1 || selection.edges.length ? (
    <div className="space-y-3 text-sm text-muted-foreground">
      <p>
        {selection.nodes.length ? `${selection.nodes.length} steps` : null}
        {selection.nodes.length && selection.edges.length ? " and " : null}
        {selection.edges.length ? `${selection.edges.length} connection${selection.edges.length === 1 ? "" : "s"}` : null}{" "}
        selected.
      </p>
      <button
        type="button"
        className={cn(BAR_SECONDARY, "hover:border-destructive/40 hover:text-destructive")}
        onClick={() => removeElements(selection.nodes, selection.edges)}
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden />
        Delete selection
      </button>
      <p className="text-xs">Backspace or Delete does the same. Right-click for Align and Distribute.</p>
    </div>
  ) : mobile || settingsOpen ? (
    <WorkflowSettings spec={spec} dispatch={dispatch} issues={visibleIssues.filter((issue) => !issue.nodeId)} />
  ) : null;
  const inspectorKey =
    historyOpen && !mobile
      ? "history"
      : selectedNode
        ? `node:${selectedNode.id}`
        : hasSelection
          ? "many"
          : inspectorBody
            ? "workflow"
            : "none";
  const inspectorTitle =
    historyOpen && !mobile ? "History" : selectedNode ? "Edit the step" : hasSelection ? "Selection" : "Workflow settings";

  const inspector = (
    <div
      ref={inspectorRef}
      className="scrollbar-muted h-full min-h-0 overflow-y-auto overscroll-contain px-5 py-5 [scrollbar-gutter:stable]"
      role="region"
      aria-label="Inspector"
    >
      {/* Keyed by what is picked: it swaps on a new pick, never on an edit. */}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={inspectorKey} {...(reduceMotion ? SWAP_MOTION_REDUCED : SWAP_MOTION)}>
          {inspectorBody}
        </motion.div>
      </AnimatePresence>
    </div>
  );

  const busyLabel = saving === "checking" ? "Checking…" : saving === "saving" ? (savedId ? "Saving…" : "Creating…") : null;
  const carried = stepDrag.carry ? kindInfoOf(catalog, stepDrag.carry.kind) : null;

  return (
    <div className="wf-builder flex h-full min-h-0 flex-col">
      <BuilderHeader
        backLabel={backLabel}
        onBack={() => guard.confirmLeave(onExit)}
        name={spec.name}
        onName={(value) => dispatch({ type: "set-name", value }, { coalesce: "name" })}
        nameMissing={nameMissing}
        compact={mobile}
        saveStatus={
          <SaveStatus
            dirty={dirty}
            saving={saving !== null}
            saved={Boolean(savedId)}
            version={version}
            compact={mobile}
            onSave={() => void save()}
          />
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
        saving={saving !== null}
        saveLabel={busyLabel ?? (savedId ? "Save" : "Create")}
        saveTip={savedId ? "Save as a new version (Ctrl+S)" : "Create the workflow; this is its first version (Ctrl+S)"}
        onSave={() => void save()}
        onRun={() => savedId && guard.confirmLeave(() => onOpenView(savedId))}
        onSettings={openSettings}
        settingsOpen={settingsOpen}
        onHistory={openHistory}
        onDelete={() => setConfirmDelete(true)}
      />

      <BuilderBanners
        autosaveOffer={autosave.offer}
        onRestoreAutosave={() => {
          const stored = autosave.offer;
          if (!stored) return;
          changeSelection(NO_SELECTION);
          setSettingsOpen(false);
          restore(stored.spec);
          autosave.dismiss({ discard: false });
          setFitSignal((n) => n + 1);
        }}
        onDiscardAutosave={() => autosave.dismiss({ discard: true })}
        preview={preview}
        version={version}
        dirty={dirty}
        mobile={mobile}
        restoring={history.restoringVersion}
        onRestorePreview={() => preview !== null && setConfirmRestore(preview)}
        onOpenHistory={() => setHistoryOpen(true)}
        onClosePreview={() => setPreview(null)}
      />

      {/* ---- the canvas (the inspector and the step picker slide over it) ----
          `overflow-clip`, not `hidden`: a clipping box that is no scroll
          container, so no focus() or caret inside a panel can scroll it. */}
      <div className="relative flex min-h-0 flex-1 overflow-clip">
        <div
          className="relative isolate min-h-0 min-w-0 flex-1 overflow-clip bg-[radial-gradient(ellipse_at_top,hsl(var(--primary)/0.05),transparent_60%)]"
          data-testid="workflow-canvas-frame"
          onKeyDown={(event) => {
            // A key from a portalled menu bubbles here through React too: it handles its own Esc.
            if (event.key === "Escape" && drawerOpen && !event.defaultPrevented) {
              event.preventDefault();
              closeDrawer();
            }
          }}
        >
          <React.Suspense fallback={<CanvasLoading />}>
            <BuilderCanvas
              spec={spec}
              catalog={catalog}
              issueCounts={issueCounts}
              errorNodes={errorNodes}
              selection={selection}
              onSelectionChange={changeSelection}
              onMove={moveNodes}
              onConnect={connect}
              onRefused={refuse}
              onRemove={removeElements}
              onActivate={activate}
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
              aria-label={`Version ${preview}, read-only`}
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
                    rightInset={drawerOpen ? INSPECTOR_DRAWER_WIDTH : 0}
                  />
                </React.Suspense>
              ) : previewFailed ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
                  <p>Version {preview} could not be loaded.</p>
                  <button type="button" className={BAR_SECONDARY} onClick={() => void loadVersion(preview)}>
                    Try again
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
                      Add step
                      <kbd className="ml-1 rounded border border-border/70 bg-muted/50 px-1 font-sans text-[10px] text-muted-foreground">
                        N
                      </kbd>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={8} className="max-w-[15rem] text-xs">
                    <span className="block font-medium">Add a step</span>
                    <span className="mt-0.5 block text-muted-foreground">
                      After the picked step. Or drag one from the list onto the canvas or a connection.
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
                      Note
                      <kbd className="ml-1 rounded border border-border/70 bg-muted/50 px-1 font-sans text-[10px] text-muted-foreground">
                        ⇧S
                      </kbd>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={8} className="max-w-[15rem] text-xs">
                    <span className="block font-medium">Add a note</span>
                    <span className="mt-0.5 block text-muted-foreground">
                      Markdown for whoever edits this next. Never run, never connected.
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
                <kbd className="rounded border border-border/70 bg-muted/50 px-1 font-sans text-[10px]">Ctrl</kbd>
                <kbd className="rounded border border-border/70 bg-muted/50 px-1 font-sans text-[10px]">K</kbd>
                Everything else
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
                  Add step
                </button>
                <button
                  type="button"
                  className={BAR_ICON}
                  onClick={() => setInspectorOpen(true)}
                  aria-label={selectedNode ? "Edit step" : "Settings"}
                >
                  {selectedNode ? <Pencil aria-hidden /> : <Settings2 aria-hidden />}
                </button>
                <button type="button" className={BAR_ICON} onClick={undo} disabled={!canUndo} aria-label="Undo">
                  <Undo2 aria-hidden />
                </button>
                <button type="button" className={BAR_ICON} onClick={() => setCommandOpen(true)} aria-label="Commands">
                  <CommandIcon aria-hidden />
                </button>
              </div>
            </div>
          ) : null}

          {/* The step picker: docked over the right edge (a sheet on a phone); the graph and the "+" stay in sight. */}
          <StepPicker
            open={Boolean(picker) && preview === null}
            compact={mobile}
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

          {mobile ? null : (
            // Over the canvas from the right; shut, it is not rendered at all.
            <AnimatePresence initial={false}>
              {drawerOpen ? (
                <motion.aside
                  key="inspector-drawer"
                  className="absolute inset-y-0 right-0 z-20 flex flex-col border-l border-border/60 bg-card shadow-[-24px_0_48px_-28px_hsl(var(--foreground)/0.5)] will-change-transform dark:shadow-[-24px_0_48px_-24px_hsl(0_0%_0%/0.7)]"
                  style={{ width: `min(${INSPECTOR_DRAWER_WIDTH}px, calc(100% - 2.5rem))` }}
                  {...(reduceMotion ? DRAWER_MOTION_REDUCED : DRAWER_MOTION)}
                  onAnimationComplete={onDrawerSettled}
                  data-state="open"
                  data-testid="workflow-inspector-drawer"
                  aria-label="Edit the selection"
                >
                  <div className="flex h-12 flex-shrink-0 items-center justify-between gap-2 border-b border-border/50 pl-5 pr-2.5">
                    <p className="truncate text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                      {inspectorTitle}
                    </p>
                    <div className="flex flex-shrink-0 items-center gap-1.5">
                      <kbd className="hidden rounded-md border border-border/70 bg-muted/50 px-1.5 py-px font-sans text-[10px] font-medium text-muted-foreground lg:inline">
                        Esc
                      </kbd>
                      <button
                        type="button"
                        onClick={closeDrawer}
                        aria-label="Close the inspector"
                        title="Close (Esc)"
                        className={cn(ICON_BUTTON, "h-8 w-8")}
                      >
                        <X className="h-4 w-4" aria-hidden />
                      </button>
                    </div>
                  </div>
                  <div className="min-h-0 flex-1">{inspector}</div>
                </motion.aside>
              ) : null}
            </AnimatePresence>
          )}

          <CanvasMenuSheet
            open={canvasMenu.sheetOpen}
            title={canvasMenuTitle(canvasMenu.menu.target)}
            sections={menuSections}
            onClose={canvasMenu.closeSheet}
          />
        </div>
      </div>

      {mobile ? (
        <>
          <Sheet open={inspectorOpen} onOpenChange={setInspectorOpen}>
            <SheetContent side="bottom" hideClose aria-describedby={undefined} className="h-[75dvh] rounded-t-[1.4rem] p-0">
              <SheetTitle className="sr-only">{selectedNode ? "Edit the step" : "Workflow settings"}</SheetTitle>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close"
                className={cn(ICON_BUTTON, "absolute right-3 top-3 z-10 h-8 w-8")}
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
              {inspector}
            </SheetContent>
          </Sheet>
          <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
            <SheetContent side="bottom" hideClose aria-describedby={undefined} className="h-[75dvh] rounded-t-[1.4rem] p-0">
              <SheetTitle className="sr-only">Version history</SheetTitle>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                aria-label="Close"
                className={cn(ICON_BUTTON, "absolute right-3 top-3 z-10 h-8 w-8")}
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
              <div className="scrollbar-muted h-full min-h-0 overflow-y-auto overscroll-contain px-5 py-5">{historyBody}</div>
            </SheetContent>
          </Sheet>
        </>
      ) : null}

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
          save: () => void saveRef.current(),
          run: savedId ? () => guard.confirmLeave(() => onOpenView(savedId)) : null,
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
        title={`Restore version ${confirmRestore ?? ""}?`}
        description={
          <>
            Version {confirmRestore} is saved again as a new version{version !== null ? ` (version ${version + 1})` : ""}{" "}
            and opens here; new runs use it. Nothing is deleted — version {version ?? ""} stays in the history.
            {dirty ? (
              <span className="mt-2 block font-medium text-destructive">
                Your unsaved changes in the builder will be discarded.
              </span>
            ) : null}
          </>
        }
        confirmLabel={dirty ? "Discard changes and restore" : "Restore"}
        destructive={dirty}
        onConfirm={async () => {
          if (confirmRestore === null) return;
          await restoreVersion(confirmRestore);
        }}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete “${spec.name.trim() || "this workflow"}”?`}
        description="Its versions and its whole run history go with it. Live runs are cancelled. This can't be undone."
        confirmLabel="Delete workflow"
        onConfirm={deleteWorkflow}
      />

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Clear the canvas?"
        description="Every step and connection is removed. Undo (Ctrl+Z) brings them back until you leave."
        confirmLabel="Clear canvas"
        onConfirm={clearCanvas}
      />

      <ConfirmDialog
        open={guard.pending}
        onOpenChange={(open) => {
          if (!open) guard.stay();
        }}
        title="Leave without saving?"
        description="Your changes stay on this device as a draft: open this workflow in the builder again to restore them."
        confirmLabel="Leave"
        cancelLabel="Keep editing"
        destructive={false}
        onConfirm={guard.leave}
      />
    </div>
  );
}

function CanvasLoading() {
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground" aria-busy="true" aria-label="Loading the canvas">
      <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
    </div>
  );
}
