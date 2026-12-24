import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ChevronUp,
  Code2,
  FlaskConical,
  History,
  Loader2,
  PanelRightOpen,
  X,
} from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { mapIcon } from "@/shared/lib/consts";
import { setAgentToolApprovals, setAgentToolsEnabled } from "@/shared/lib/api";
import { toastError } from "@/shared/lib/toast";
import { useToast } from "@/shared/hooks/use-toast";
import { useTranslation } from "react-i18next";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type { Agent, AgentDraft, AgentToolRow, UserSkill } from "@/shared/lib/types";
import type { UserAgentsHandlers } from "@/features/agents/hooks/useUserAgents";
import type { AgentCatalogs } from "@/features/agents/hooks/useAgentCatalogs";
import { depthOf, ensureUids, locate, useAgentDraft } from "@/features/agents/hooks/useAgentDraft";
import { useDraftAutosave } from "@/features/agents/hooks/useDraftAutosave";
import { useResizablePanel } from "@/shared/hooks/useResizablePanel";
import { useLeaveGuard } from "@/shared/hooks/useLeaveGuard";
import { useMcpServerList } from "@/shared/hooks/useMcpServerList";
import { useServerValidation } from "@/features/agents/hooks/useServerValidation";
import { useAgentTrial } from "@/features/agents/hooks/useAgentTrial";
import {
  buildAgentPayload,
  emptyDraft,
  modelLabel as labelOf,
  newUid,
  slugify,
} from "@/features/agents/lib/agentSpec";
import { canAddChild, checkDraft } from "@/features/agents/lib/agentRules";
import {
  ROOT_UID,
  countByNode,
  fieldId,
  mergeIssues,
  placeIssues,
  type IssueField,
  type PlacedIssue,
} from "@/features/agents/lib/agentIssues";
import {
  approvalChanges,
  approvalRows as buildApprovalRows,
} from "@/features/agents/lib/agentApprovals";
import {
  changedPicks,
  enabledBaseline,
  pickedMcpTools,
  serverPicks,
  toolEnableChanges,
  type McpPicks,
} from "@/features/agents/lib/builderMcpTools";
import { formatSavedAt } from "@/features/agents/lib/draftStorage";
import { trialErrorMessage, trialRefusal } from "@/features/agents/lib/agentTrial";
import { draftProviderBlock } from "@/features/agents/lib/modelAvailability";
import { describeProviderBlock, providerBlockFrom } from "@/shared/lib/providers";
import { PROVIDERS_TAB, requestOpenSettings } from "@/shared/lib/consts";
import type { ProviderBlock } from "@/shared/lib/types";
import type { BuilderSection } from "@/features/agents/lib/routes";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/features/agents/lib/styles";
import { BuilderContext, type BuilderContextValue } from "./builderContext";
import { Inspector } from "./inspector/Inspector";
import { IssuesMenu } from "./IssuesMenu";
import { YamlPanel } from "./YamlPanel";

/**
 * The inspector's sizing: below an 880px builder it slides over the canvas;
 * docked, it is 340–760px wide (420 by default) and the canvas keeps 420px.
 */
const INSPECTOR_PANEL = {
  storageKey: "magenticx:agent-builder:inspector-width",
  min: 340,
  max: 760,
  defaultWidth: 420,
  siblingMin: 420,
  dockMinArea: 880,
} as const;

// The canvas brings React Flow along: its own chunk, fetched when the builder opens.
const loadBuilderCanvas = () => import("./canvas/BuilderCanvas");
const BuilderCanvas = React.lazy(loadBuilderCanvas);
// "Try it" brings the chat's message rendering (markdown, code, charts) along:
// fetched the first time the panel opens.
const TryItPanel = React.lazy(() =>
  import("./TryItPanel").then((module) => ({ default: module.TryItPanel })),
);

export type BuilderSaved = { agentId: string; created: boolean };

/**
 * The agent builder: a canvas of the agent and its team, the inspector for the
 * picked node, and the bar on top (the name, unsaved state, issues, YAML, and
 * Create — or, for a saved agent, Commit: save the changes as a new version).
 *
 * It owns the draft (`useAgentDraft`) and everything that watches it: the
 * builder's own checks on every change, the server's ~800 ms later, the
 * autosave and the leave guard. It also owns the MCP tool picks of the Tools
 * tab, which are not part of the draft (`lib/builderMcpTools.ts` says why):
 * Try it runs with them and the autosave stores them next to the draft.
 * Save is: check, validate, create or update, then the MCP tools switched on
 * or off, then the approval choices in one batch — tools first, because an
 * MCP tool's approval needs its tool row on. If either of the last two steps
 * fails the agent exists already, so the page stays on that tab with Retry.
 */
export function BuilderWorkspace({
  mode,
  agentId,
  initialDraft,
  initialServerIssues = [],
  initialMcpPicks,
  savedDraft,
  unsaved = false,
  offerRestore = true,
  userId,
  agents,
  mySkills,
  userAgents,
  catalogs,
  liveRows,
  pluginsHref,
  section,
  onSection,
  backLabel,
  onExit,
  onSaved,
  onDownloadZip,
  onReplaceFromYaml = null,
  downloading = false,
}: {
  mode: "create" | "edit";
  /** The agent being edited; null when creating. */
  agentId: string | null;
  initialDraft: AgentDraft;
  /** Issues already known for the initial draft (an import's), placed on its nodes. */
  initialServerIssues?: PlacedIssue[];
  /** The Tools tab's picks to start with (a resumed autosave's). */
  initialMcpPicks?: McpPicks;
  /** The agent as saved, when the initial draft is not it (a YAML replacing it). */
  savedDraft?: AgentDraft;
  /** The initial draft is itself unsaved work (an imported YAML): guard and autosave it. */
  unsaved?: boolean;
  /** Offer a draft an earlier visit left behind (not when opening an import). */
  offerRestore?: boolean;
  userId: string | null;
  agents: Agent[];
  mySkills: UserSkill[];
  userAgents: UserAgentsHandlers;
  catalogs: AgentCatalogs;
  liveRows: AgentToolRow[] | null;
  /** Plugins, where a server is added, connected or switched on. */
  pluginsHref: string;
  section: BuilderSection;
  onSection: (section: BuilderSection) => void;
  backLabel: string;
  onExit: () => void;
  onSaved: (saved: BuilderSaved) => void;
  onDownloadZip: (() => void) | null;
  /** Editing: import a YAML that replaces the saved agent. */
  onReplaceFromYaml?: (() => void) | null;
  downloading?: boolean;
}) {
  const { t } = useTranslation(["agents", "common"]);
  const { toast } = useToast();
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const reduceMotion = useReducedMotion();
  const [savedAs] = React.useState(
    () => savedDraft ?? (unsaved ? emptyDraft(initialDraft.model) : initialDraft),
  );
  const { draft, dispatch, dirty, reset, markSaved } = useAgentDraft(initialDraft, savedAs);
  const [selectedUid, setSelectedUid] = React.useState(ROOT_UID);
  const [reveal, setReveal] = React.useState<{ uid: string; at: number } | null>(null);
  const [touched, setTouched] = React.useState<ReadonlySet<string>>(() => new Set());
  const [attempted, setAttempted] = React.useState(false);
  const [yamlOpen, setYamlOpen] = React.useState(false);
  const [tryOpen, setTryOpen] = React.useState(false);
  // Mounted from the first open on, so closing it plays its exit.
  const [tryMounted, setTryMounted] = React.useState(false);
  const [trialNote, setTrialNote] = React.useState<string | null>(null);
  // The bridge's refusal of the last trial because a provider is not usable
  // (plan 47): shown as the banner, not as a generic note.
  const [trialBlockError, setTrialBlockError] = React.useState<ProviderBlock | null>(null);
  const [openFile, setOpenFile] = React.useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState<"checking" | "saving" | "tools" | "approvals" | null>(null);
  const [approvalsFailed, setApprovalsFailed] = React.useState(false);
  const [toolsFailed, setToolsFailed] = React.useState(false);
  // The Tools tab's MCP picks (builder state, never the draft: see builderMcpTools).
  const [mcpPicks, setMcpPicks] = React.useState<McpPicks>(() => initialMcpPicks ?? {});
  // What a save already switched, so a Retry (or a later Commit) sends only the rest.
  const [appliedTools, setAppliedTools] = React.useState<McpPicks>({});
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const panel = useResizablePanel({ ...INSPECTOR_PANEL, label: t("builder.resizeInspector") });
  // Too narrow to share the row: the inspector slides over the canvas on a pick.
  const drawer = !mobile && panel.layout === "drawer";
  // Once created, every later save (a Retry, a further edit) is an update.
  const savedRef = React.useRef<{ id: string; created: boolean } | null>(
    agentId ? { id: agentId, created: false } : null,
  );
  const inspectorRef = React.useRef<HTMLDivElement>(null);

  const modelLabel = React.useCallback(
    (id: string) => labelOf(id, catalogs.models),
    [catalogs.models],
  );
  const payload = React.useMemo(() => buildAgentPayload(draft), [draft]);

  // ---- issues --------------------------------------------------------------
  const takenSlugs = React.useMemo(
    () =>
      new Set(
        agents.filter((a) => a.kind === "custom" && a.id !== agentId).map((a) => slugify(a.name)),
      ),
    [agents, agentId],
  );
  const skillPool = React.useMemo(
    () => (mySkills.length ? new Set(mySkills.map((s) => s.name)) : null),
    [mySkills],
  );
  const clientIssues = React.useMemo(
    () =>
      placeIssues(
        checkDraft(
          draft,
          {
            mode: savedRef.current?.created ? "edit" : mode,
            takenSlugs,
            skillPool,
          },
          t,
        ),
        draft,
      ),
    [draft, mode, takenSlugs, skillPool, t],
  );
  // The server checks on Create / Save only; between saves the builder's own rules run live.
  const server = useServerValidation({ userId, draft, payload });
  // An import's issues stand until the server's own first answer replaces them.
  const serverIssues = server.checked ? server.issues : initialServerIssues;
  const allIssues = React.useMemo(
    () => mergeIssues(clientIssues, serverIssues),
    [clientIssues, serverIssues],
  );
  // "Still empty" shows once the field was left or a save was tried.
  const visibleIssues = React.useMemo(
    () =>
      allIssues.filter(
        (item) =>
          !item.required || attempted || touched.has(`${item.target.uid}:${item.target.field}`),
      ),
    [allIssues, attempted, touched],
  );
  const issueCounts = React.useMemo(() => countByNode(visibleIssues), [visibleIssues]);
  const errorNodes = React.useMemo(
    () => new Set(visibleIssues.filter((i) => i.severity === "error").map((i) => i.target.uid)),
    [visibleIssues],
  );
  const issuesFor = React.useCallback(
    (uid: string, field: IssueField) =>
      visibleIssues.filter((item) => item.target.uid === uid && item.target.field === field),
    [visibleIssues],
  );
  const touch = React.useCallback((uid: string, field: IssueField) => {
    setTouched((prev) => {
      const key = `${uid}:${field}`;
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  // ---- MCP tools -------------------------------------------------------------
  const mcpQuery = useMcpServerList(userId);
  const toolBaseline = React.useMemo(() => {
    const baseline = enabledBaseline(liveRows, mcpQuery.data?.servers ?? []);
    for (const [key, on] of Object.entries(appliedTools)) baseline.set(key, on);
    return baseline;
  }, [liveRows, mcpQuery.data, appliedTools]);
  const mcpServers = React.useMemo(
    () => serverPicks(mcpQuery.data?.servers ?? [], mcpPicks, toolBaseline),
    [mcpQuery.data, mcpPicks, toolBaseline],
  );
  const pickedTools = React.useMemo(() => pickedMcpTools(mcpServers), [mcpServers]);
  const toolChanges = React.useMemo(() => toolEnableChanges(mcpPicks, toolBaseline), [mcpPicks, toolBaseline]);
  const toolsDirty = toolChanges.on.length + toolChanges.off.length > 0;
  const setToolsOn = React.useCallback((keys: string[], on: boolean) => {
    setMcpPicks((prev) => {
      const next = { ...prev };
      for (const key of keys) next[key] = on;
      return next;
    });
  }, []);

  const approvalRows = React.useMemo(
    () =>
      buildApprovalRows({ draft, builtins: catalogs.builtins, liveRows, mcpTools: pickedTools }),
    [draft, catalogs.builtins, liveRows, pickedTools],
  );

  // ---- autosave and leaving ------------------------------------------------
  // Tool picks are unsaved work too: autosaved with the draft, and guarded.
  const autosave = useDraftAutosave({
    userId,
    agentId,
    draft,
    mcpPicks,
    dirty: dirty || toolsDirty,
    initial: savedAs,
    offerStored: offerRestore,
  });
  const guard = useLeaveGuard((dirty || toolsDirty) && saving === null);
  const leave = () => guard.confirmLeave(onExit);
  const openPlugins = React.useCallback(
    () => guard.confirmLeave(() => navigate(pluginsHref)),
    [guard, navigate, pluginsHref],
  );

  // ---- selection and the tree ----------------------------------------------
  const focusField = React.useCallback(
    (uid: string, field: IssueField) => {
      // After the inspector has rendered the node (and its tab, and the motion).
      window.setTimeout(
        () => {
          const element = document.getElementById(fieldId(uid, field));
          element?.focus({ preventScroll: false });
          element?.scrollIntoView?.({
            block: "center",
            behavior: reduceMotion ? "auto" : "smooth",
          });
        },
        reduceMotion ? 30 : 230,
      );
    },
    [reduceMotion],
  );

  const select = React.useCallback((uid: string) => {
    setSelectedUid(uid);
    setSheetOpen(true);
  }, []);

  const addChild = React.useCallback(
    (parentUid: string) => {
      if (!canAddChild(depthOf(draft, parentUid))) return;
      const uid = newUid();
      dispatch({ type: "add-child", parentUid, uid });
      setSelectedUid(uid);
      // The drawer waits for a click on the new node itself: a "+" only adds.
      if (drawer) return;
      setSheetOpen(true);
      if (!mobile) focusField(uid, "name");
    },
    [draft, dispatch, focusField, mobile, drawer],
  );

  const duplicate = React.useCallback(
    (uid: string) => {
      const copy = newUid();
      dispatch({ type: "duplicate-node", uid, newUid: copy });
      setSelectedUid(copy);
    },
    [dispatch],
  );

  const removeNode = React.useCallback(
    (uid: string) => {
      const parent = locate(draft, uid)?.ancestors.slice(-1)[0] ?? ROOT_UID;
      dispatch({ type: "remove-node", uid });
      setSelectedUid((current) => {
        if (current === uid) return parent;
        // A node inside the removed branch goes with it.
        return locate(draft, current)?.ancestors.includes(uid) ? parent : current;
      });
    },
    [draft, dispatch],
  );

  const requestDelete = React.useCallback(
    (uid: string, options: { keyboard: boolean } = { keyboard: false }) => {
      const node = locate(draft, uid)?.node;
      if (!node) return;
      if (node.subagents.length || options.keyboard) setPendingDelete(uid);
      else removeNode(uid);
    },
    [draft, removeNode],
  );

  const activate = React.useCallback(() => {
    window.setTimeout(() => {
      const body = inspectorRef.current?.querySelector<HTMLElement>("[data-inspector-body]");
      body?.querySelector<HTMLElement>("input, textarea, [role=combobox], button")?.focus();
    }, 40);
  }, []);

  const goToIssue = React.useCallback(
    (item: PlacedIssue) => {
      setSelectedUid(item.target.uid);
      setSheetOpen(true);
      if (item.target.uid === ROOT_UID && item.target.section) onSection(item.target.section);
      if (item.target.file) setOpenFile(item.target.file);
      setReveal({ uid: item.target.uid, at: Date.now() });
      focusField(item.target.uid, item.target.field);
    },
    [focusField, onSection],
  );

  const nodeName = React.useCallback(
    (uid: string) =>
      uid === ROOT_UID
        ? draft.name.trim() || t("builder.untitledAgent")
        : locate(draft, uid)?.node.name.trim() || t("builder.unnamedSubagent"),
    [draft, t],
  );

  // ---- save ----------------------------------------------------------------
  /**
   * Switch the picked MCP tools on and off for the stored agent: they can only
   * be written once it exists (its id keys them). A new agent's tools all start
   * off, so only the ones switched on go; an edited one sends the differences
   * from its live rows. Two batches, because each takes one `enabled` value.
   */
  const applyTools = React.useCallback(
    async (id: string): Promise<boolean> => {
      if (!userId || !toolsDirty) return true;
      try {
        if (toolChanges.on.length) await setAgentToolsEnabled(userId, id, toolChanges.on, true);
        if (toolChanges.off.length) await setAgentToolsEnabled(userId, id, toolChanges.off, false);
        const applied = changedPicks(toolChanges);
        setAppliedTools((prev) => ({ ...prev, ...applied }));
        return true;
      } catch (error) {
        toastError(toast, t("builder.toast.toolsFailed"), error, {
          description: t("builder.toast.toolsFailedBody"),
        });
        return false;
      }
    },
    [toolChanges, toolsDirty, userId, toast, t],
  );

  const applyApprovals = React.useCallback(
    async (id: string): Promise<boolean> => {
      const changes = approvalChanges(approvalRows);
      if (!Object.keys(changes).length || !userId) return true;
      try {
        await setAgentToolApprovals(userId, id, changes);
        return true;
      } catch (error) {
        toastError(toast, t("builder.toast.approvalsFailed"), error, {
          description: t("builder.toast.approvalsFailedBody"),
        });
        return false;
      }
    },
    [approvalRows, userId, toast, t],
  );

  const finish = React.useCallback(
    (id: string, created: boolean) => {
      autosave.clear();
      onSaved({ agentId: id, created });
    },
    [autosave, onSaved],
  );

  const save = async () => {
    if (saving) return;
    setAttempted(true);
    const blocking = allIssues.find(
      (item) => item.source === "client" && item.severity === "error",
    );
    if (blocking) {
      goToIssue(blocking);
      return;
    }
    setSaving("checking");
    const checked = await server.validateNow();
    if (checked && !checked.valid) {
      setSaving(null);
      const first = checked.issues.find((item) => item.severity === "error");
      if (first) goToIssue(first);
      return;
    }
    setSaving("saving");
    const existing = savedRef.current;
    const agent = existing
      ? await userAgents.updateAgent(existing.id, payload, { quiet: true })
      : await userAgents.createAgent(payload, { quiet: true });
    if (!agent) {
      setSaving(null);
      return;
    }
    const created = existing ? existing.created : mode === "create";
    savedRef.current = { id: agent.id, created };
    markSaved();
    await afterSave(agent.id, created);
  };

  /**
   * What follows a stored agent: its MCP tools, then its approvals. A failed
   * step stops there (an approval of a tool not yet on would be refused) and
   * leaves the user on that step's tab with Retry; Retry runs from that step.
   */
  const afterSave = async (id: string, created: boolean) => {
    setSaving("tools");
    const toolsOk = await applyTools(id);
    setToolsFailed(!toolsOk);
    if (!toolsOk) {
      setSaving(null);
      setSelectedUid(ROOT_UID);
      onSection("tools");
      return;
    }
    setSaving("approvals");
    const ok = await applyApprovals(id);
    setSaving(null);
    setApprovalsFailed(!ok);
    if (!ok) {
      setSelectedUid(ROOT_UID);
      onSection("approvals");
      return;
    }
    finish(id, created);
  };

  const retryAfterSave = async () => {
    const saved = savedRef.current;
    if (!saved || saving) return;
    await afterSave(saved.id, saved.created);
  };

  // ---- try it ---------------------------------------------------------------
  // The trial chat outlives the panel (closing it keeps the chat); leaving the
  // builder unmounts the hook, which deletes the trial conversation.
  const trial = useAgentTrial({ userId });

  // Try it says up front when the draft's models need a provider that is off
  // (the bridge would refuse the trial with the same words); a refusal the
  // bridge sent anyway (a provider turned off meanwhile) shows the same way.
  const draftBlock = React.useMemo(
    () =>
      catalogs.modelsLoaded
        ? draftProviderBlock(draft, catalogs.modelGroups, catalogs.providers)
        : null,
    [draft, catalogs.modelsLoaded, catalogs.modelGroups, catalogs.providers],
  );
  const trialBlock = draftBlock ?? trialBlockError;
  const trialBlockCopy = trialBlock ? describeProviderBlock(trialBlock, catalogs.providers) : null;
  const chooseTrialModel = () => {
    setSelectedUid(ROOT_UID);
    setSheetOpen(true);
    onSection("identity");
    setReveal({ uid: ROOT_UID, at: Date.now() });
    focusField(ROOT_UID, "model");
  };

  /**
   * One "Try it" message with the draft as it is now. The builder's own rules
   * go first, as on Commit: a blocking issue sends nothing and takes the user
   * to it. The server's refusal (a 422) is placed on the canvas as Commit's
   * validate is.
   */
  const sendTrial = async (text: string): Promise<boolean> => {
    setAttempted(true);
    const blocking = allIssues.find(
      (item) => item.source === "client" && item.severity === "error",
    );
    if (blocking) {
      goToIssue(blocking);
      setTrialNote(t("builder.fixFirst", { message: blocking.message }));
      return false;
    }
    setTrialNote(null);
    setTrialBlockError(null);
    if (draftBlock) return false;
    const sentDraft = draft;
    const result = await trial.send({
      message: text,
      agentId: savedRef.current?.id ?? null,
      draft: payload,
      approvals: approvalChanges(approvalRows),
      // The Tools tab's picks, unsaved: this run's only (the bridge keeps the
      // user's own servers' tools and writes nothing).
      tools: changedPicks(toolChanges),
    });
    if (result.ok) return true;
    const providerBlock = providerBlockFrom(result.error);
    if (providerBlock) {
      setTrialBlockError(providerBlock);
      return false;
    }
    const refusal = trialRefusal(result.error);
    if (refusal) {
      const placed = server.adopt(refusal, sentDraft);
      const first = placed.find((item) => item.severity === "error");
      if (first) goToIssue(first);
      setTrialNote(refusal.message);
    } else {
      setTrialNote(trialErrorMessage(result.error));
    }
    return false;
  };

  const stopTrial = () => {
    trial.stop().catch((error: unknown) => setTrialNote(trialErrorMessage(error)));
  };

  const resetTrial = () => {
    setTrialNote(null);
    trial.reset().catch((error: unknown) => setTrialNote(trialErrorMessage(error)));
  };

  const confirmDelete = pendingDelete ? locate(draft, pendingDelete) : null;
  const countBelow = (uid: string): number => {
    const node = locate(draft, uid)?.node;
    const walk = (list: typeof draft.subagents): number =>
      list.reduce((sum, child) => sum + 1 + walk(child.subagents ?? []), 0);
    return node ? walk(node.subagents) : 0;
  };

  const context: BuilderContextValue = {
    draft,
    dispatch,
    mode: savedRef.current?.created ? "edit" : mode,
    catalogs,
    mySkills,
    approvalRows,
    mcp: {
      servers: mcpServers,
      loading: mcpQuery.isLoading,
      failed: mcpQuery.isError,
      retry: () => void mcpQuery.refetch(),
      onCount: pickedTools.length,
      setToolsOn,
      pluginsHref,
      openPlugins,
      saveFailed: toolsFailed,
      retrying: saving === "tools",
      onRetry: () => void retryAfterSave(),
    },
    issuesFor,
    touch,
    modelLabel,
    select,
    addChild,
    duplicate,
    requestDelete: (uid) => requestDelete(uid),
    openFile,
    setOpenFile,
  };

  const Glyph = mapIcon(draft.icon || "bot");
  const isNew = mode === "create" && !savedRef.current;
  const busyLabel =
    saving === "checking"
      ? t("builder.busy.checking")
      : saving === "saving"
        ? isNew
          ? t("builder.busy.creating")
          : t("builder.busy.committing")
        : saving === "approvals" || saving === "tools"
          ? t("builder.busy.savingChoices")
          : null;

  return (
    <BuilderContext.Provider value={context}>
      <div className="flex h-full min-h-0 flex-col">
        {/* ---- top bar ---- */}
        <header className="relative z-10 flex flex-shrink-0 items-center gap-2 border-b border-border/50 bg-background/80 px-3 py-2.5 backdrop-blur sm:gap-3 sm:px-4">
          <SidebarTrigger
            aria-label={t("builder.toggleSidebar")}
            className="inline-flex h-9 w-9 flex-shrink-0 rounded-xl bg-transparent text-foreground hover:bg-[hsl(var(--hover-surface))] md:hidden [&_svg]:size-5"
          />
          <button
            type="button"
            onClick={leave}
            className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:min-h-11"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            <span className="sr-only max-w-[10rem] truncate sm:not-sr-only">{backLabel}</span>
          </button>
          <span className="hidden h-5 w-px flex-shrink-0 bg-border/70 sm:block" aria-hidden />
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="hidden h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-primary/[0.12] text-primary sm:flex">
              <Glyph className="h-4 w-4" aria-hidden />
            </span>
            <input
              value={draft.name}
              onChange={(event) =>
                dispatch({
                  type: "set-name",
                  value: event.target.value,
                  followSlug: isNew && (!draft.slug || draft.slug === slugify(draft.name)),
                })
              }
              onBlur={() => touch(ROOT_UID, "name")}
              placeholder={t("builder.untitledAgent")}
              aria-label={t("builder.agentName")}
              data-tour="agent-name"
              maxLength={120}
              className="min-w-0 flex-1 truncate rounded-lg border border-transparent bg-transparent px-1.5 py-1 text-[15px] font-semibold tracking-tight text-foreground transition-colors placeholder:font-medium placeholder:text-muted-foreground/70 hover:border-border/60 focus-visible:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 sm:max-w-[22rem]"
            />
            <AnimatePresence initial={false}>
              {dirty || toolsDirty ? (
                <motion.span
                  key="dirty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="hidden flex-shrink-0 items-center gap-1.5 text-xs text-muted-foreground lg:inline-flex"
                  aria-live="polite"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--warning))]" aria-hidden />
                  {t("builder.uncommitted")}
                </motion.span>
              ) : null}
            </AnimatePresence>
          </div>
          <IssuesMenu issues={visibleIssues} nodeName={nodeName} onPick={goToIssue} />
          <button
            type="button"
            onClick={() => {
              setTryOpen((open) => !open);
              setTryMounted(true);
              setYamlOpen(false);
            }}
            aria-pressed={tryOpen}
            aria-label={t("tryIt.title")}
            className={cn(
              SECONDARY_BUTTON,
              "px-3 py-1.5 text-xs",
              tryOpen && "border-primary/40 text-primary",
            )}
          >
            <FlaskConical className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline" aria-hidden>
              {t("tryIt.title")}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setYamlOpen((open) => !open);
              setTryOpen(false);
            }}
            aria-pressed={yamlOpen}
            className={cn(
              SECONDARY_BUTTON,
              "px-3 py-1.5 text-xs",
              yamlOpen && "border-primary/40 text-primary",
            )}
          >
            <Code2 className="h-3.5 w-3.5" aria-hidden />
            {/* eslint-disable-next-line no-restricted-syntax -- a format name, the same in every language */}
            <span className="hidden sm:inline">YAML</span>
            <span className="sr-only sm:hidden">{t("builder.yamlView")}</span>
          </button>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-tour="agent-save"
                onClick={() => void save()}
                disabled={saving !== null}
                className={cn(PRIMARY_BUTTON, "px-3.5 py-1.5 text-[13px]")}
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
                {busyLabel ?? (isNew ? t("builder.create") : t("builder.commit"))}
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="text-xs">
              {isNew ? t("builder.createHint") : t("builder.commitHint")}
            </TooltipContent>
          </Tooltip>
        </header>

        {/* ---- restore banner ---- */}
        <AnimatePresence initial={false}>
          {autosave.offer ? (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: reduceMotion ? 0 : 0.22, ease: "easeOut" }}
              className="flex-shrink-0 overflow-hidden border-b border-primary/20 bg-primary/[0.06]"
              role="status"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
                <History className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden />
                <p className="min-w-0 flex-1 text-[13px] text-foreground">
                  {t("builder.restoreOffer", { time: formatSavedAt(autosave.offer.savedAt) })}
                </p>
                <button
                  type="button"
                  className={cn(PRIMARY_BUTTON, "px-3 py-1 text-xs")}
                  onClick={() => {
                    const stored = autosave.offer;
                    if (!stored) return;
                    reset(ensureUids(stored.draft), { clean: false });
                    setMcpPicks(stored.mcpPicks);
                    setSelectedUid(ROOT_UID);
                    autosave.dismiss({ discard: false });
                  }}
                >
                  {t("history.confirm.restore")}
                </button>
                <button
                  type="button"
                  className={cn(SECONDARY_BUTTON, "px-3 py-1 text-xs")}
                  onClick={() => autosave.dismiss({ discard: true })}
                >
                  {t("builder.discard")}
                </button>
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>

        {/* ---- canvas + inspector ---- */}
        <div
          ref={panel.areaRef}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row"
        >
          <div
            className={cn(
              "relative min-h-0 min-w-0 flex-1 bg-[radial-gradient(ellipse_at_top,hsl(var(--primary)/0.05),transparent_60%)]",
            )}
          >
            <React.Suspense fallback={<CanvasLoading />}>
              <BuilderCanvas
                draft={draft}
                selectedUid={selectedUid}
                modelLabel={modelLabel}
                issueCounts={issueCounts}
                errorNodes={errorNodes}
                onSelect={select}
                onAddChild={addChild}
                onDuplicate={duplicate}
                onDelete={requestDelete}
                onActivate={activate}
                reveal={reveal}
                refit={mobile ? String(sheetOpen) : null}
              />
            </React.Suspense>
            {drawer && !sheetOpen ? (
              <button
                type="button"
                onClick={() => setSheetOpen(true)}
                className={cn(
                  SECONDARY_BUTTON,
                  "absolute right-3 top-3 z-10 px-3 py-1.5 text-xs shadow-sm",
                )}
              >
                <PanelRightOpen className="h-3.5 w-3.5" aria-hidden />
                {t("builder.editPanel")}
              </button>
            ) : null}
          </div>
          <aside
            className={cn(
              "flex min-h-0 flex-shrink-0 flex-col",
              mobile
                ? cn(
                    // A bottom sheet below the canvas, which keeps the rest.
                    "relative z-20 -mt-5 rounded-t-[1.5rem] border-t border-border/60 bg-card shadow-[0_-18px_40px_-24px_hsl(var(--foreground)/0.45)] transition-[height] duration-300 ease-out motion-reduce:transition-none",
                    sheetOpen ? "h-[62%]" : "h-[4.25rem]",
                  )
                : drawer
                  ? cn(
                      // Over the canvas from the right; hidden (and out of the tab order) when shut.
                      "absolute inset-y-0 right-0 z-20 w-[min(440px,calc(100%-2.5rem))] border-l border-border/60 bg-card shadow-[-24px_0_48px_-28px_hsl(var(--foreground)/0.5)] transition-[transform,visibility] duration-300 ease-out motion-reduce:transition-none",
                      sheetOpen ? "visible translate-x-0" : "invisible translate-x-full",
                    )
                  : "relative border-l border-border/50 bg-card/60",
            )}
            style={!mobile && !drawer ? { width: panel.width } : undefined}
            onKeyDown={
              drawer
                ? (event) => {
                    // A key from a portalled menu bubbles here through React too: not ours.
                    const inside = event.currentTarget.contains(event.target as Node);
                    if (event.key === "Escape" && inside && !event.defaultPrevented)
                      setSheetOpen(false);
                  }
                : undefined
            }
            aria-label={t("builder.inspectorLabel")}
          >
            {!mobile && !drawer ? (
              <div
                {...panel.separatorProps}
                className="group absolute inset-y-0 -left-1.5 z-10 flex w-3 cursor-col-resize justify-center focus-visible:outline-none"
              >
                <span
                  className={cn(
                    "h-full w-px bg-transparent transition-colors group-hover:bg-primary/50 group-focus-visible:bg-primary",
                    panel.dragging && "bg-primary",
                  )}
                  aria-hidden
                />
              </div>
            ) : null}
            {drawer ? (
              <button
                type="button"
                onClick={() => setSheetOpen(false)}
                aria-label={t("builder.closeInspector")}
                className="absolute right-3 top-3.5 z-10 flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:size-11"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            ) : null}
            {mobile ? (
              <button
                type="button"
                onClick={() => setSheetOpen((open) => !open)}
                aria-expanded={sheetOpen}
                className="flex flex-shrink-0 flex-col items-center gap-1 pb-1 pt-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60"
              >
                <span className="h-1 w-10 rounded-full bg-muted-foreground/25" aria-hidden />
                <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                  {sheetOpen ? (
                    <X className="h-3 w-3" aria-hidden />
                  ) : (
                    <ChevronUp className="h-3 w-3" aria-hidden />
                  )}
                  {sheetOpen ? t("builder.hideDetails") : t("builder.editNamed", { name: nodeName(selectedUid) })}
                </span>
              </button>
            ) : null}
            <div className={cn("min-h-0 flex-1", mobile && !sheetOpen && "hidden")}>
              <Inspector
                ref={inspectorRef}
                selectedUid={selectedUid}
                section={section}
                onSection={onSection}
                issues={visibleIssues}
                approvalsFailed={approvalsFailed}
                retryingApprovals={saving === "approvals"}
                onRetryApprovals={() => void retryAfterSave()}
              />
            </div>
          </aside>
        </div>
      </div>

      <YamlPanel
        open={yamlOpen}
        onOpenChange={setYamlOpen}
        userId={userId}
        payload={payload}
        models={catalogs.models}
        builtins={catalogs.builtins}
        onDownloadZip={agentId || savedRef.current ? onDownloadZip : null}
        onReplace={onReplaceFromYaml}
        downloading={downloading}
        dirty={dirty}
      />

      {tryMounted ? (
        <React.Suspense fallback={null}>
          <TryItPanel
            open={tryOpen}
            onOpenChange={setTryOpen}
            trial={trial}
            existing={Boolean(savedRef.current)}
            agentName={draft.name.trim() || t("builder.untitledAgent")}
            description={draft.description.trim() || undefined}
            AgentIcon={Glyph}
            note={trialNote}
            block={trialBlockCopy}
            onOpenProviders={() => requestOpenSettings(PROVIDERS_TAB)}
            onChooseModel={chooseTrialModel}
            onSend={sendTrial}
            onStop={stopTrial}
            onReset={resetTrial}
          />
        </React.Suspense>
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title={
          confirmDelete?.node.name
            ? t("builder.deleteSub.title", { name: confirmDelete.node.name })
            : t("builder.deleteSub.titleFallback")
        }
        description={
          pendingDelete && countBelow(pendingDelete)
            ? t("builder.deleteSub.withTeam", { count: countBelow(pendingDelete) })
            : t("builder.deleteSub.alone")
        }
        confirmLabel={t("common:actions.delete")}
        onConfirm={() => {
          if (pendingDelete) removeNode(pendingDelete);
          setPendingDelete(null);
        }}
      />

      <ConfirmDialog
        open={guard.pending}
        onOpenChange={(open) => {
          if (!open) guard.stay();
        }}
        title={t("builder.leave.title")}
        description={t("builder.leave.description")}
        confirmLabel={t("builder.leave.confirm")}
        cancelLabel={t("builder.leave.cancel")}
        destructive={false}
        onConfirm={guard.leave}
      />
    </BuilderContext.Provider>
  );
}

function CanvasLoading() {
  const { t } = useTranslation("agents");
  return (
    <div
      className="flex h-full items-center justify-center text-muted-foreground"
      aria-busy="true"
      aria-label={t("builder.loadingCanvas")}
    >
      <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
    </div>
  );
}
