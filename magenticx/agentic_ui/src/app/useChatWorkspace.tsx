import { useRef, useEffect, useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useReducedMotion } from "framer-motion";
import { Building2 } from "lucide-react";
import { useToast } from "@/shared/hooks/use-toast";

// Import types for messages, thinking state, conversations, and agents
import type {
  MessageOut,
  ConversationDetail,
  ConversationSummary,
  InferenceRun,
  PluginsKind,
  SharedConversationDetail,
} from "@/shared/lib/types";
import { usePreferencesHandlers } from "@/features/settings/handlers/preferences";
import {
  selectConversationContext,
  selectConversationStats,
} from "@/features/chat/lib/contextUsage";
import { useConversationCompaction } from "@/features/chat/hooks/useConversationCompaction";
import { useConversationRemoteImages } from "@/features/chat/hooks/useConversationRemoteImages";
import { useAgentMap } from "@/features/chat/hooks/useAgentMap";
import { useConversationPlans } from "@/features/chat/hooks/useConversationPlans";
import { useSkillLibrary } from "@/features/plugins/hooks/useSkillLibrary";
import { isPluginsPath, pluginsPath } from "@/features/plugins/lib/routes";
import { useUserAgents } from "@/features/agents/hooks/useUserAgents";
import { isAgentsPath } from "@/features/agents/lib/routes";
import { isArtifactsPath } from "@/features/artifacts/lib/routes";
import { useSettingsPanels } from "@/features/settings/hooks/useSettingsPanels";
import { useAttachmentPreview } from "@/features/attachments/hooks/useAttachmentPreview";
import { useOverlayMenus } from "@/features/chat/hooks/useOverlayMenus";
import { useComposer } from "@/features/chat/hooks/useComposer";
import { useAgentEffort } from "@/features/chat/hooks/useAgentEffort";
import { useAllowedTools } from "@/features/chat/hooks/useAllowedTools";
import { useApprovalMode } from "@/features/chat/hooks/useApprovalMode";
import { useConnectorSwitches } from "@/features/chat/hooks/useConnectorSwitches";
import { useComposerProviderGate } from "@/features/chat/hooks/useComposerProviderGate";
import { MESSAGE_PARAM } from "@/features/chat/hooks/useMessageDeepLink";
import { usePreparedChat } from "@/features/chat/hooks/usePreparedChat";
import { splitQuote } from "@/shared/lib/quote";
import { rememberReturnTo, takeReturnTo } from "@/shared/lib/returnTo";
import { toastError } from "@/shared/lib/toast";
import {
  useMessageInteraction,
  ROOT_BRANCH_KEY,
} from "@/features/chat/hooks/useMessageInteraction";
import { useConversationRouting } from "@/features/chat/hooks/useConversationRouting";
import { usePrefetchConversation } from "@/features/chat/hooks/usePrefetchConversation";
import { forgetConversationDetail } from "@/features/chat/lib/conversationDetailCache";
import { useShareDialogState } from "@/features/sharing/hooks/useShareDialogState";
import { useReportDialogState } from "@/features/reporting/hooks/useReportDialogState";
import {
  useEnsureDefaultAgentEffect,
  useHeaderFadeEffect,
} from "@/features/chat/hooks/useChatEffects";
import { useChatVoiceMode } from "@/features/voice/hooks/useChatVoiceMode";
import {
  useVoiceBodyTransition,
  type ConversationBodyMode,
} from "@/features/voice/hooks/useVoiceBodyTransition";
import {
  useAuthRehydrateEffect,
  useSessionAutoRefreshEffect,
  useSessionStateSyncEffect,
  useUISnapshotPersistence,
} from "@/features/auth/hooks/useSessionEffects";
import { useActiveRunBranchSnap } from "@/features/chat/hooks/useActiveRunBranchSnap";
import { createGroupHandlers } from "@/features/chat/handlers/groups";
import { loadedBackTo } from "@/features/chat/lib/recentRows";
import { mergeChangedConversations, rereadSidebar, sameTools, useLiveSidebar, useScreenSync } from "@/features/chat/hooks/useScreenSync";
import { useTaskBusySidebar } from "@/features/chat/hooks/useTaskBusySidebar";
import { useConversationSources } from "@/features/chat/hooks/useConversationSources";
import { useComposerCommandModes } from "@/features/chat/hooks/useComposerCommandModes";
import { useApprovedWorkflows } from "@/features/chat/hooks/useApprovedWorkflows";
import { useWorkflowBuildTurns } from "@/features/chat/hooks/useWorkflowBuildTurns";
import { WorkflowBuildsContext } from "@/features/chat/lib/workflowBuildContext";
import { ResearchRunsContext } from "@/features/chat/lib/researchContext";
import { composeDraftOf } from "@/features/chat/lib/composeDraft";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

// Handlers, imported from the feature that owns each one.
import { useAccountSwitching } from "@/features/auth/hooks/useAccountSwitching";
import { createAgentHandlers } from "@/features/catalog/handlers/agents";
import {
  createConversationHandlers,
  createConversationMessageSetter,
} from "@/features/chat/handlers/conversations";
import {
  createAiTransitionHandlers,
  isBranchPathVisible,
  createFeedbackHandlers,
  createMessageEditUiHandlers,
  createReadAloudHandlers,
  createUIHandlers,
} from "@/features/chat/handlers/messages";
import { runActiveUiDismissal } from "@/features/chat/handlers/ui";
import { createReportHandlers } from "@/features/reporting/handlers/report";
import {
  buildDefaultConversationSearchResults,
  createSearchResultHandlers,
  useWorkspaceSearch,
} from "@/features/search/handlers/search";
import {
  createShareConversationHandlers,
  createSharedConversationHandlers,
} from "@/features/sharing/handlers/share";
import {
  createInferenceHandlers,
  createMessageEditHandlers,
  createRetryHandlers,
  useBackgroundTasks,
  useInferenceRuns,
  pendingTimelineInterrupts,
  type BackgroundTasksContextValue,
} from "@/features/inference";
import { getAgents, getSuggestions, warmMcpSessions } from "@/shared/lib/api";

// The two conversation-body surfaces this hook renders via renderConversationBody.
import ChatBody from "@/features/chat/components/ChatBody";
import VoiceModeBody from "@/features/voice/components/VoiceModeBody";
import { useAutomations } from "@/features/automations/hooks/useAutomations";
import { useScheduleActions } from "@/features/automations/hooks/useScheduleActions";
import { AUTOMATIONS_PATH, isAutomationsPath, isSchedulePath, scheduleIdFromPath } from "@/features/automations/lib/routes";
import { useWorkflows } from "@/features/workflows/hooks/useWorkflows";
import { isWorkflowsPath } from "@/features/workflows/lib/routes";
import { useAccountDeletionReauthReturn } from "@/features/settings/hooks/useAccountDeletionReauthReturn";
import { useSignInLinkReturn } from "@/features/settings/hooks/useSignInLinkReturn";
import { clearUISnapshot } from "@/shared/lib/uiStateStorage";
import { CONV_PAGE_SIZE, PRODUCT_NAME } from "@/shared/lib/consts";
import { dismissTopModalShell } from "@/shared/lib/modalStack";

const pickVisibleSuggestions = (suggestions: string[]) => {
  const unique = Array.from(new Set(suggestions.map((item) => item.trim()).filter(Boolean)));
  const count = Math.min(unique.length, 4 + Math.floor(Math.random() * 3));
  return [...unique].sort(() => Math.random() - 0.5).slice(0, count);
};

const previewText = (value?: string | null, maxLength: number = 72) => {
  const cleaned = (value ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3)}...` : cleaned;
};

const resolveConversationTitle = (conversation: ConversationDetail | null, untitled: string) => {
  if (!conversation) return "";
  const title = previewText(conversation.title, 90);
  if (title) return title;
  const messagePreview = previewText(
    conversation.messages?.find((message) => previewText(message.content))?.content,
    90,
  );
  if (messagePreview) return messagePreview;
  return previewText(conversation.agent?.name, 90) || untitled;
};

/**
 * Only set on the shared-conversation path, where the conversation arrives as a
 * prop under a token instead of being loaded from a `:conversationId` route.
 */
export type ChatWorkspaceOptions = {
  sharedConversationToken?: string;
  initialSharedConversation?: SharedConversationDetail | null;
};

// The entire chat-workspace body, extracted into a hook so the persistent
// shell (WorkspaceShell) and the route views (ChatView/AutomationsView) can share one
// instance of all state/effects/handlers. It calls all hooks unconditionally
// and returns the full bundle; the shell does the auth gate + chrome render.
export function useChatWorkspace({
  sharedConversationToken,
  initialSharedConversation,
}: ChatWorkspaceOptions = {}) {
  const { t } = useTranslation("app");
  // ── Shared workspace state (Zustand store) ──────────────────────────────
  // The shell (sidebar/header) and the route views both read these; selectors
  // keep re-renders scoped to readers of each slice. Setters are
  // setState-compatible, so the hooks/handlers below consume them unchanged.
  const currentConversation = useWorkspaceStore((s) => s.currentConversation);
  const selectedAgent = useWorkspaceStore((s) => s.selectedAgent);
  const isPrivateMode = useWorkspaceStore((s) => s.isPrivateMode);
  const agents = useWorkspaceStore((s) => s.agents);
  const myRegistrySkills = useWorkspaceStore((s) => s.myRegistrySkills);
  const userPreferences = useWorkspaceStore((s) => s.userPreferences);
  const isSavingPreferences = useWorkspaceStore((s) => s.isSavingPreferences);
  const inactiveAgentFallback = useWorkspaceStore((s) => s.inactiveAgentFallback);
  const conversations = useWorkspaceStore((s) => s.conversations);
  const conversationsLoading = useWorkspaceStore((s) => s.conversationsLoading);
  const starterSuggestions = useWorkspaceStore((s) => s.starterSuggestions);
  const conversationGroups = useWorkspaceStore((s) => s.conversationGroups);
  const knownLoadedTo = useWorkspaceStore((s) => s.convLoadedTo);
  // How far back the sidebar's Recent is loaded; anything older waits for its page.
  const convLoadedTo = useMemo(() => loadedBackTo(conversations, knownLoadedTo), [conversations, knownLoadedTo]);
  const convHasMore = convLoadedTo > 0;
  const convIsLoadingMore = useWorkspaceStore((s) => s.convIsLoadingMore);
  const userProfile = useWorkspaceStore((s) => s.userProfile);
  const isLoggedIn = useWorkspaceStore((s) => s.isLoggedIn);
  const userId = useWorkspaceStore((s) => s.userId);
  const authResolved = useWorkspaceStore((s) => s.authResolved);
  const sessionReady = useWorkspaceStore((s) => s.sessionReady);
  const loadingConversation = useWorkspaceStore((s) => s.loadingConversation);
  const activeProfileTab = useWorkspaceStore((s) => s.activeProfileTab);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  // Setters are stable for the store's lifetime — read once without subscribing.
  const {
    setCurrentConversation,
    setSelectedAgent,
    setIsPrivateMode,
    setAgents,
    setMyRegistrySkills,
    setUserPreferences,
    setIsSavingPreferences,
    setInactiveAgentFallback,
    setConversations,
    setConversationsLoading,
    setStarterSuggestions,
    setConvIsLoadingMore,
    setUserProfile,
    setIsLoggedIn,
    setUserId,
    setAuthResolved,
    setSessionReady,
    setPendingDeletion,
    setLoadingConversation,
    setActiveProfileTab,
    setSidebarOpen,
    resetForAccountSwitch,
  } = useWorkspaceStore.getState();
  // The app's query cache: conversation details, canvas documents, agent model
  // info — every key carries the user id, and the whole cache is cleared when
  // the signed-in user changes (plan 45 §9).
  const queryClient = useQueryClient();

  // ── View-local state ────────────────────────────────────────────────────

  // Branching, editing, and the transient per-message affordances. Declared
  // before the run machinery because that is handed `setThinkingState`,
  // `setShowAiTransition` and `setBranchSelections`.
  const messageInteraction = useMessageInteraction({ currentConversation });
  const {
    expandedThinking,
    setExpandedThinking,
    toggleThinking,
    thinkingState,
    setThinkingState,
    showAiTransition,
    setShowAiTransition,
    copiedId,
    setCopiedId,
    speakingMessageId,
    setSpeakingMessageId,
    stickyUserBarId,
    flashUserActionBar,
    setStickyUserBarId,
    branchSelections,
    setBranchSelections,
    activeMessages,
    activeBranchPath,
    editingMessageId,
    editingDraft,
    editingAttachments,
    setEditingMessageId,
    setEditingDraft,
    setEditingAttachments,
    setEditingBusy,
  } = messageInteraction;

  const { chatScrolled, handleHeaderScrollState } = useHeaderFadeEffect();

  // UI components
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const agentTriggerRef = useRef<HTMLButtonElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const { toast } = useToast();

  // ── Overlay/panel state ─────────────────────────────────────────────────
  // Each surface's open/closed state (and the values its dialog renders from)
  // lives in the feature that owns the surface. The behaviour stays here,
  // because the handler factories below need the conversation, the message list
  // and the user id — none of which belong to a dialog.
  const attachmentPreview = useAttachmentPreview();
  const {
    selectedImage,
    selectedFilePreview,
    openFilePreview,
    closeFilePreview,
    setSelectedImage,
  } = attachmentPreview;

  const overlayMenus = useOverlayMenus({ agentTriggerRef });
  const {
    isAgentPickerOpen,
    openAgentPicker,
    isHeaderActionMenuOpen,
    isSidebarFloatingUiOpen,
    dismissSidebarFloatingUi,
  } = overlayMenus;

  const sharePanel = useShareDialogState();
  const {
    shareDialogUrl,
    setShareDialogUrl,
    shareTargetMessage,
    setShareTargetMessage,
    shareMode,
    setShareMode,
    shareForceFullConversation,
    setShareForceFullConversation,
    shareExpiresAt,
    setShareExpiresAt,
    isCreatingShareLink,
    setIsCreatingShareLink,
    isExportingSharePdf,
    setIsExportingSharePdf,
    setIsShareCopyPulse,
  } = sharePanel;

  const reportPanel = useReportDialogState();
  const {
    isReportDialogOpen,
    setIsReportDialogOpen,
    reportTargetConversationId,
    setReportTargetConversationId,
    setReportTargetMessageId,
    setReportTargetMessagePreview,
    setReportConversationTitle,
    setIsSubmittingReport,
  } = reportPanel;

  const navigate = useNavigate();
  // The URL is the single source of truth for which view is shown:
  //   "/"               → empty new-chat state
  //   "/c/:id"          → that conversation
  //   "/automations"    → the Automations page ("/tasks" redirects there)
  //   "/schedules/:id"  → a schedule none of whose runs has a chat yet
  //   "/agents…"        → the Agents pages (gallery, an agent, the builder)
  //   "/workflows/…"    → a workflow's view (its latest run, or one run)
  //   "/artifacts"      → the Artifacts page (every file, across conversations)
  //   "/plugins"        → the Plugins page (connectors, skills)
  // conversationId is undefined on "/" and on every page.
  const { conversationId } = useParams();
  const location = useLocation();
  const isAutomationsRoute = isAutomationsPath(location.pathname);
  const isAgentsRoute = isAgentsPath(location.pathname);
  const isWorkflowsRoute = isWorkflowsPath(location.pathname);
  const isArtifactsRoute = isArtifactsPath(location.pathname);
  const isPluginsRoute = isPluginsPath(location.pathname);
  // A full page over the chat (Automations, a schedule, Agents, a workflow,
  // Artifacts or Plugins): no conversation surface — the page replaces the chat body.
  const isPageRoute =
    isAutomationsRoute ||
    isSchedulePath(location.pathname) ||
    isAgentsRoute ||
    isWorkflowsRoute ||
    isArtifactsRoute ||
    isPluginsRoute;
  // Create toast wrapper for handlers
  const toastWrapper = useCallback(
    // Returns the toast's handle, so a loading toast can be dismissed by its caller.
    (opts: { title: string; description?: string; variant?: string; duration?: number }) =>
      toast({
        title: opts.title,
        description: opts.description,
        variant: (opts.variant === "error" ? "destructive" : opts.variant) as
          "default" | "destructive" | undefined,
        duration: opts.duration,
      }),
    [toast],
  );

  // The open conversation when it is a stored one: a shared view
  // (`shared:<token>`) and the unsaved new-chat shell have no tasks, no channel
  // and nothing to re-read.
  const storedConversationId =
    currentConversation?.id && !currentConversation.id.startsWith("shared:")
      ? currentConversation.id
      : null;
  const readConversationAgain = useScreenSync({
    userId,
    conversationId: storedConversationId,
    setCurrentConversation,
    setConversations,
  });

  const {
    beginRun: beginInferenceRun,
    beginOrQueueRun,
    startSettled,
    followRun,
    stopRun: stopInferenceRun,
    resumeRun: resumeInferenceRunHandler,
    isDecisionInFlight,
    deriveBranchSelectionsForActiveRun,
    getRunForConversation,
    isConversationStreaming,
  } = useInferenceRuns({
    userId,
    currentConversationId: currentConversation?.id ?? null,
    currentActiveRunId: currentConversation?.activeRunId ?? null,
    setConversations,
    setCurrentConversation,
    setThinkingState,
    setShowAiTransition,
    toast: toastWrapper,
  });

  /**
   * A run the conversation channel announced, whoever started it (this screen,
   * another of the user's devices, a wake-up, the queue, a schedule). When its
   * answer's row is not here, this screen lacks it: read the conversation again.
   * That brings the messages and the active run, which `useInferenceRuns` then
   * follows and `useActiveRunBranchSnap` shows.
   */
  const handleRunStarted = useCallback(
    async (run: InferenceRun) => {
      await startSettled();
      const open = useWorkspaceStore.getState().currentConversation;
      if (open?.id !== run.conversationId) return;
      if (!open.messages.some((message) => message.id === run.assistantMessageId)) {
        readConversationAgain(true);
      }
    },
    [readConversationAgain, startSettled],
  );

  /** The agent started a conversation, or renamed, pinned or archived some: the sidebar and the open title follow. */
  const handleConversationsChanged = useCallback(
    (changed: ConversationSummary[], run: InferenceRun | null) => {
      if (!userId) return;
      const rows = mergeChangedConversations(useWorkspaceStore.getState().conversations, changed);
      setConversations(rows);
      const here = new Set(rows.map((row) => row.id));
      if (changed.some((row) => !row.isArchived && !here.has(row.id))) void rereadSidebar(userId, setConversations);
      for (const row of changed) forgetConversationDetail(queryClient, userId, row.id);
      setCurrentConversation((open) => {
        const mine = open && changed.find((row) => row.id === open.id);
        return mine
          ? { ...open, title: mine.title, isPinned: mine.isPinned, pinnedAt: mine.pinnedAt, allowedTools: mine.allowedTools }
          : open;
      });
      if (run) followRun(run);
    },
    [followRun, queryClient, setConversations, setCurrentConversation, userId],
  );

  // A chat changed on another device: its open title and allowed tools follow, and no older copy of it is painted.
  const handleSidebarRow = useCallback(
    (row: ConversationSummary) => {
      if (!userId) return;
      if (useWorkspaceStore.getState().currentConversation?.id !== row.id) {
        forgetConversationDetail(queryClient, userId, row.id);
        return;
      }
      const { title, isPinned, pinnedAt, allowedTools } = row;
      setCurrentConversation((open) =>
        open?.id === row.id &&
        (open.title !== title || open.isPinned !== isPinned || !sameTools(open.allowedTools, allowedTools))
          ? { ...open, title, isPinned, pinnedAt, allowedTools }
          : open,
      );
    },
    [queryClient, setCurrentConversation, userId],
  );
  const liveSidebar = useLiveSidebar({
    userId,
    conversationId: storedConversationId,
    setConversations,
    onRow: handleSidebarRow,
  });

  // The background task tree and the composer queue of the open conversation.
  const backgroundTasks = useBackgroundTasks({
    userId,
    conversationId: storedConversationId,
    onRunStarted: handleRunStarted,
    onConversationsChanged: handleConversationsChanged,
    onSidebarFrame: liveSidebar.onFrame,
    onChannelOpen: () => {
      readConversationAgain(false);
      liveSidebar.onOpen();
    },
    toast: toastWrapper,
  });
  const {
    tree: taskTree,
    openTaskId,
    openTask,
    viewTask,
    viewTasks,
    stopTask,
    resumeTask,
    isDecisionSent,
    queuedMessages,
    holdQueuedMessages,
    cancelQueuedMessage,
  } = backgroundTasks;
  const backgroundTasksContext = useMemo<BackgroundTasksContextValue | null>(
    () =>
      storedConversationId
        ? { tree: taskTree, openTaskId, openTask, viewTask, viewTasks, stopTask, resumeTask, isDecisionSent }
        : null,
    [
      isDecisionSent,
      openTask,
      openTaskId,
      resumeTask,
      stopTask,
      storedConversationId,
      taskTree,
      viewTask,
      viewTasks,
    ],
  );
  // A message typed while the run streams is queued (plan 41 §3.6) — only in a
  // persisted conversation, the only kind that has a queue.
  const canQueueSend = Boolean(storedConversationId);

  const activeConversationRun = getRunForConversation(currentConversation?.id ?? null);
  const isCurrentConversationStreaming =
    isConversationStreaming(currentConversation?.id ?? null) ||
    Boolean(currentConversation?.activeRunId);

  // Inline citations (plan 42): every source the open conversation may cite —
  // its durable list, the visible messages' events, the folded background
  // tasks and the live run — for the chat's `CitationSourcesContext`.
  const taskNodeTimelines = useMemo(
    () => Object.values(taskTree.nodes).map((node) => node.timeline),
    [taskTree.nodes],
  );
  const citationSources = useConversationSources({
    userId,
    conversationId: storedConversationId,
    messages: activeMessages,
    liveTimeline: activeConversationRun?.timeline ?? null,
    runActive: isCurrentConversationStreaming,
    taskTimelines: taskNodeTimelines,
    snapshotSources: initialSharedConversation?.sources,
  });

  // The composer: draft, attachments, dictation, layout, and the send flag.
  // Declared here because it needs the streaming flag above to know whether it
  // may accept input, and everything below needs its setters to clear the
  // composer (send, conversation switch, shared-conversation open).
  const composer = useComposer({
    userId,
    currentConversation,
    toast: toastWrapper,
    isConversationStreaming: isCurrentConversationStreaming,
  });
  const {
    getCurrentMessage,
    setCurrentMessage,
    attachments,
    setAttachments,
    setIsSendingMessage,
    isBusy: isCurrentConversationBusy,
    isMessagesEmpty,
    dictationStatus,
    cancelDictation,
    handleFileDownload,
    handleFileLoad,
  } = composer;

  const stopActiveInferenceRun = useCallback(() => {
    void stopInferenceRun(activeConversationRun?.id ?? currentConversation?.activeRunId ?? null);
  }, [activeConversationRun?.id, currentConversation?.activeRunId, stopInferenceRun]);

  useActiveRunBranchSnap({
    currentConversation,
    activeConversationRun,
    deriveBranchSelectionsForActiveRun,
    branchSelections,
    setBranchSelections,
    // "Open in chat" from Artifacts: enter on the branch of the file's message.
    deepLinkMessageId: new URLSearchParams(location.search).get(MESSAGE_PARAM),
  });

  useTaskBusySidebar({
    userId,
    conversations,
    setConversations,
    currentConversationId: storedConversationId,
    setCurrentConversation,
    taskTree,
  });

  const { requestPersist } = useUISnapshotPersistence({
    userId,
    selectedAgent,
    isPrivateMode,
    sidebarOpen,
    activeProfileTab,
    currentConversationId: currentConversation?.id ?? null,
    myRegistrySkills,
    agents,
    conversations,
    userPreferences,
  });

  // Declared after `requestPersist`: opening the settings panel writes the
  // active tab into the persisted UI snapshot. Skills, connectors and the old
  // Plugins stub moved to the Plugins page: their tab ids open it instead.
  const openPluginsPage = useCallback(
    (kind: PluginsKind) => navigate(pluginsPath(kind)),
    [navigate],
  );
  const settingsPanels = useSettingsPanels({
    setActiveProfileTab,
    requestPersist,
    openPluginsPage,
  });
  const {
    showUserProfile,
    showShortcutsPanel,
    showHelpPanel,
    openProfilePanel,
    closeProfilePanel,
    openShortcutsPanel,
    closeShortcutsPanel,
    closeHelpPanel,
    setShowUserProfile,
  } = settingsPanels;

  // Back from "Sign in again" for deleting the account (plan 32): reopen Data
  // controls once the session is known. Never for a frozen (pending) account —
  // the shell shows only the pending screen then.
  const pendingDeletion = useWorkspaceStore((s) => s.pendingDeletion);
  // The user the workspace may load data for. A frozen account (pending
  // deletion) answers 403 to everything but the pending screen's own calls, so
  // every hook that loads on its own gets no user — no request, no error toast.
  const workspaceUserId = pendingDeletion ? null : userId;
  useAccountDeletionReauthReturn({
    enabled: authResolved && isLoggedIn && !pendingDeletion,
    openProfilePanel,
  });
  // Back from linking a sign-in method: reopen Security and say how it went.
  useSignInLinkReturn({
    enabled: authResolved && isLoggedIn && !pendingDeletion,
    openProfilePanel,
  });

  /**
   * Re-pull the agent catalog after the user creates, edits or deletes an agent.
   *
   * The catalog is otherwise fetched once at login and once per page load, so
   * without this every place that renders agents from it — the header picker,
   * the Skills/Memories per-agent lists, the task form, message attribution —
   * would keep serving the pre-mutation list until a refresh.
   *
   * `removedAgentId` additionally re-points the selection: the picker's
   * `selectedAgent` is just an id, and if it names a deleted agent the header
   * falls back to a placeholder while sends still carry the dead id.
   */
  const refreshAgentCatalog = useCallback(
    async ({ removedAgentId }: { removedAgentId?: string } = {}) => {
      try {
        const fresh = await getAgents();
        setAgents(fresh);
        // Read the live selection from the store rather than closing over it,
        // so this callback stays stable across agent switches.
        if (removedAgentId && useWorkspaceStore.getState().selectedAgent === removedAgentId) {
          const nextAgent = fresh.find((agent) => agent.isActive) ?? fresh[0];
          setSelectedAgent(nextAgent?.id ?? "");
        }
      } catch (error) {
        // The mutation itself already succeeded and reported its own outcome;
        // a failed re-pull only means the list is stale until the next load, so
        // don't raise a second, contradictory error toast.
        if (import.meta.env.DEV) console.error("Failed to refresh the agent catalog:", error);
      } finally {
        requestPersist();
      }
    },
    [requestPersist],
  );

  const {
    isSearchOpen,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchLoading,
    searchError,
    openSearchPanel,
    closeSearchPanel,
  } = useWorkspaceSearch({
    userId,
    onOpen: dismissSidebarFloatingUi,
  });

  const automations = useAutomations({ userId: workspaceUserId });
  // The sidebar's workflow rows.
  const workflows = useWorkflows();

  // Warm a conversation's detail when the pointer or focus rests on its
  // sidebar row (plan 45): only the user's own listed conversations, never the
  // one already open, and nothing for a frozen account (no workspace user).
  const prefetchConversation = usePrefetchConversation({
    userId: workspaceUserId,
    canPrefetch: (id) => {
      const state = useWorkspaceStore.getState();
      return (
        state.currentConversation?.id !== id &&
        state.conversations.some((conversation) => conversation.id === id)
      );
    },
  });

  // Nothing cached may outlive the user it was fetched for. Logout and the
  // account switch clear the cache themselves (below); this also covers the
  // paths that end a session without them (a refresh the bridge refused).
  const cacheOwnerRef = useRef<string | null>(null);
  useEffect(() => {
    const owner = isLoggedIn ? userId : null;
    if (cacheOwnerRef.current && cacheOwnerRef.current !== owner) queryClient.clear();
    cacheOwnerRef.current = owner;
  }, [isLoggedIn, userId, queryClient]);

  useEffect(() => {
    const title = resolveConversationTitle(currentConversation, t("workspace.untitledChat"));
    document.title = title ? `${title}` : PRODUCT_NAME;
  }, [currentConversation, t]);

  // Active profile tab handler
  const handleSetActiveProfileTab = useCallback(
    (tab: string) => {
      setActiveProfileTab(tab);
      requestPersist();
    },
    [requestPersist],
  );

  // Private mode toggle handler
  const handleTogglePrivateMode = useCallback(() => {
    if ((currentConversation?.messages?.length ?? 0) === 0 || !isPrivateMode) {
      setIsPrivateMode(!isPrivateMode);
      requestPersist();
    }
  }, [currentConversation?.messages?.length, isPrivateMode, requestPersist]);

  // Sidebar open state handler
  const handleSidebarOpenChange = useCallback(
    (open: boolean) => {
      setSidebarOpen(open);
      requestPersist();
    },
    [requestPersist],
  );

  // Preferences handlers
  const {
    resolvedPreferences,
    handleToggleSuggestionsEnabled,
    handleToggleShowMessageTokenUsage,
    handleToggleSearchPastConvs,
    handleToggleUseMemory,
    handleSelectPersonality,
    handleSaveCustomInstructions,
    handleSelectVoiceModeVoice,
  } = usePreferencesHandlers({
    userId,
    userPreferences,
    setUserPreferences,
    isSavingPreferences,
    setIsSavingPreferences,
    toast: toastWrapper,
    persistUIState: requestPersist,
  });

  // The user's skill library: the pool and the per-(user, agent) assignments.
  // One instance for the workspace because two pages read it — the Plugins
  // page's Skills tab (the pool) and an agent's Skills tab (its assignments) —
  // and a change on one must show on the other. useSkillLibrary wraps useSkills
  // with the persist-aware pool mutations; the bridge proxies the agents
  // service's `agent_runtime` rows, which are the source of truth.
  const {
    selections: skillSelections,
    isLoading: isAgentSkillLoading,
    ensureLoaded: loadAgentSkills,
    toggleSkill: toggleUserAgentSkill,
    isToggling: isSkillToggling,
    mySkills,
    loadingMySkills,
    skillDetail: mySkillDetails,
    loadingSkillDetail,
    ensureSkillDetail,
    handleAddRemoteSkill,
    handleCreateCustomSkill,
    handleRemoveSkillFromPool,
    refreshMySkills,
  } = useSkillLibrary({
    userId: workspaceUserId,
    toast: toastWrapper,
    initialPool: myRegistrySkills,
    requestPersist,
    authResolved,
  });

  // The user's own agents, for the Agents pages: loaded while one is open, and
  // every create/edit/delete re-pulls the shared catalog.
  const userAgents = useUserAgents({
    userId: workspaceUserId,
    toast: toastWrapper,
    authResolved,
    active: isAgentsRoute,
    refreshAgentCatalog,
  });

  // Keep the store's myRegistrySkills mirrored from the hook so the snapshot
  // persistence path sees the live pool. The hook is the source of truth;
  // this useEffect is a one-way sync.
  useEffect(() => {
    setMyRegistrySkills(mySkills);
  }, [mySkills]);

  // The composer's context gauge: the live run's latest main-agent call while
  // one runs, else the latest AI message on the visible branch that recorded one.
  const canvasBranchMessageId = useMemo(() => {
    for (let index = activeMessages.length - 1; index >= 0; index -= 1) {
      const id = String(activeMessages[index].id);
      if (!id.startsWith("temp-")) return id;
    }
    return null;
  }, [activeMessages]);
  const conversationContext = useMemo(
    () => selectConversationContext(activeMessages, activeConversationRun),
    [activeMessages, activeConversationRun],
  );

  // The picker follows the agent of the last message on the visible branch,
  // not the conversation's first agent: a chat can switch agents mid-way, and
  // the next message continues the branch on screen. It re-syncs only when
  // that branch's last agent changes (opening the chat, its branch settling a
  // moment after the detail loads, switching branch), so a pick the user
  // makes while staying on the branch is never overridden.
  const openedConversationId = currentConversation?.id ?? null;
  const branchAgentId = useMemo(() => {
    for (let index = activeMessages.length - 1; index >= 0; index -= 1) {
      const agentId = activeMessages[index].agentId;
      if (agentId) return agentId;
    }
    return null;
  }, [activeMessages]);
  useEffect(() => {
    if (!openedConversationId || !branchAgentId) return;
    // A removed or switched-off agent can't be picked: the header keeps its own fallback.
    if (!agents.some((agent) => agent.id === branchAgentId && agent.isActive)) return;
    if (useWorkspaceStore.getState().selectedAgent === branchAgentId) return;
    setSelectedAgent(branchAgentId);
    requestPersist();
  }, [openedConversationId, branchAgentId, agents, requestPersist, setSelectedAgent]);

  // The context card's "This conversation" block: every finished answer in the
  // tree, replaced ones included, with their model and tool calls.
  const conversationMessages = currentConversation?.messages;
  const conversationStats = useMemo(
    () => selectConversationStats(conversationMessages ?? [], activeMessages),
    [conversationMessages, activeMessages],
  );

  // Memoized because it is threaded into the edit / retry / inference / feedback
  // factories below — an unstable identity here invalidates all of them.
  const setConversationMessages = useMemo(
    () =>
      createConversationMessageSetter({
        agents,
        selectedAgent,
        isPrivateMode,
        setCurrentConversation,
      }),
    [agents, selectedAgent, isPrivateMode, setCurrentConversation],
  );

  // An answer's pictures from other sites, saved on the answer once and shown
  // from the conversation after that (provided to the chat by ChatView).
  const remoteImageSaver = useConversationRemoteImages({
    userId,
    conversationId: currentConversation?.id || null,
    setConversationMessages,
  });

  // Click the composer's context ring to compact now (plan 34). Sending waits
  // while it runs — the bridge would refuse the run anyway.
  const conversationCompaction = useConversationCompaction({
    userId,
    conversationId: currentConversation?.id ?? null,
    activeMessages,
    context: conversationContext,
    busy: isCurrentConversationBusy,
    setConversationMessages,
  });
  const isCompacting = conversationCompaction?.status === "compacting";

  // Determine current agent and its icon
  const conversationAgent = currentConversation?.agent ?? null;
  const selectedAgentFromList = agents.find((a) => a.id === selectedAgent) ?? null;
  const fallbackSelectedAgent =
    inactiveAgentFallback && inactiveAgentFallback.id === selectedAgent
      ? inactiveAgentFallback
      : null;
  const effectiveSelectedAgent = selectedAgentFromList ?? fallbackSelectedAgent ?? null;
  const currentAgent = conversationAgent ?? effectiveSelectedAgent ?? null;
  // The input bar reflects ONLY the header dropdown selection (the agent the
  // next message is sent to) — never the conversation's stored agent. With no
  // selection it stays null so the placeholder is vague and name-free rather
  // than showing the wrong agent.
  const inputBarAgent = effectiveSelectedAgent;
  const AgentIcon = currentAgent?.icon || Building2;

  // Plan 47: whether the composer's agent can run on the user's providers.
  // Computed here, not in the chat view, because the keyboard shortcuts that
  // start runs (voice mode, dictation) live in the shell, and the retry and
  // edit handlers below are wired here too: every way to start a run asks
  // the same gate. `runBlockedReason` is the hint a disabled control shows.
  const providerGate = useComposerProviderGate(userId, inputBarAgent?.id ?? null);
  const runBlockedReason = providerGate.block?.action ?? null;
  const speechOffReason = providerGate.speech.available ? null : providerGate.speech.reason;

  const reduceMotion = useReducedMotion();
  // Voice mode sends each spoken turn through the chat's own send path and
  // stops the run when spoken over; both handlers are built further down, so
  // they reach voice mode through refs kept current by an effect there.
  const voiceSendRef = useRef<(text: string) => Promise<void>>(async () => undefined);
  const voiceStopRef = useRef<() => void>(() => undefined);
  const sendVoiceTurn = useCallback((text: string) => voiceSendRef.current(text), []);

  // The workflows built here, and the agent-command modes (plan 50 R10, plan
  // 06 P0): Research and Deep research, one at a time — each card's turn
  // state, and the mode — while the command's answer is the last message, a
  // send without a command follows it up on its agent. Stop on a card is
  // the composer's Stop (built further down; reached through the voice ref).
  const stopActiveRun = useCallback(() => voiceStopRef.current(), []);
  const conversationTurns = {
    userId,
    messages: activeMessages,
    liveTimeline: activeConversationRun?.timeline ?? null,
    liveMessageId: activeConversationRun?.assistantMessageId ?? null,
    busy: isCurrentConversationBusy,
    onStop: stopActiveRun,
  };
  const workflowBuilds = useWorkflowBuildTurns(conversationTurns);
  useApprovedWorkflows(conversationTurns.liveTimeline, workflows.refresh);
  const commandModes = useComposerCommandModes({
    ...conversationTurns,
    conversationId: currentConversation?.id ?? null,
  });
  const stopVoiceRun = useCallback(() => voiceStopRef.current(), []);
  const { voiceSession, handleVoiceMode } = useChatVoiceMode({
    toast: toastWrapper,
    userId,
    selectedAgent,
    voiceModeVoice: resolvedPreferences.voiceModeVoice,
    conversationId: currentConversation?.id ?? null,
    run: activeConversationRun,
    messages: activeMessages,
    sendTurn: sendVoiceTurn,
    stopRun: stopVoiceRun,
  });
  // Voice mode is in-component state (no URL) and runs on whatever conversation
  // is current. From a page (Automations, Agents) there is no conversation
  // surface, so leave it for "/" first; "/" ↔ a page doesn't change
  // :conversationId, so the load effect won't re-close voice and race this start.
  // Alt+M lands here as well as the button: an agent that cannot run, or no
  // OpenAI for the voice itself, never starts voice mode — it says why.
  const voiceBlockedReason = runBlockedReason ?? speechOffReason;
  const triggerVoiceMode = useCallback(() => {
    if (voiceBlockedReason) {
      toastWrapper({ title: t("workspace.voiceUnavailable"), description: voiceBlockedReason });
      return;
    }
    if (isPageRoute) navigate("/");
    handleVoiceMode();
  }, [voiceBlockedReason, toastWrapper, isPageRoute, navigate, handleVoiceMode, t]);

  // Staged voice-mode transition (empty conversation only):
  //   forward (chat -> voice): chat-bar erases at center -> persona orb enters
  //     -> voice-bar appears at sticky-bottom.
  //   reverse (voice -> chat): voice-bar exits at sticky-bottom -> persona
  //     exits -> chat-bar appears at center.
  // In non-empty conversations everything switches in parallel (no staging)
  // since chat-bar and voice-bar share the sticky-bottom slot there.
  const { bodyTransition, voiceBarReady, chatBarReady, settledVoiceActive } =
    useVoiceBodyTransition({
      voiceActive: voiceSession.isActive,
      isEmptyConversation: isMessagesEmpty,
    });

  const {
    closeReportDialog,
    handleReportConversationFromSidebar,
    handleReportCurrentConversation,
    handleReportAiMessage,
    handleSubmitConversationReport,
  } = createReportHandlers({
    userId,
    conversations,
    currentConversation,
    reportTargetConversationId,
    setConversations,
    setCurrentConversation,
    setIsReportDialogOpen,
    setReportTargetConversationId,
    setReportTargetMessageId,
    setReportTargetMessagePreview,
    setReportConversationTitle,
    setIsSubmittingReport,
    toast: toastWrapper,
    persistUIState: requestPersist,
  });

  const {
    closeShareDialog,
    copyShareDialogUrl,
    openShareDialog,
    openFullConversationShareDialog,
    exportConversationPdf,
    handleShareModeChange,
    handleShareExpiresAtChange,
    handleCreateShareLink,
    handleDownloadSharePdf,
  } = createShareConversationHandlers({
    userId,
    currentConversation,
    activeMessages,
    activeBranchPath,
    shareDialogUrl,
    shareTargetMessage,
    shareMode,
    shareForceFullConversation,
    shareExpiresAt,
    isCreatingShareLink,
    isExportingSharePdf,
    setShareDialogUrl,
    setShareTargetMessage,
    setShareMode,
    setShareForceFullConversation,
    setShareExpiresAt,
    setIsCreatingShareLink,
    setIsExportingSharePdf,
    setIsShareCopyPulse,
    toast: toastWrapper,
    onShareCreated: (shareUrl) => {
      setShareDialogUrl(shareUrl);
      setIsShareCopyPulse(true);
    },
  });

  // The header picker's agent when it names an active one: what a send, a
  // retry and an edit run with (retry/edit fall back to the original answer's).
  // Reasoning effort (the composer's picker) is for the agent the next message
  // goes to — the same agent the send flow resolves: the picker's, else the
  // conversation's.
  const pickerAgentId = agents.find((a) => a.id === selectedAgent)?.id ?? null;
  const effortAgentId = pickerAgentId ?? currentConversation?.agent?.id ?? null;
  const agentEffort = useAgentEffort({ userId, agentId: effortAgentId });

  // The approval mode (plan 39) of the chat in view, else your last one.
  const approvalMode = useApprovalMode({
    userId,
    conversationId: currentConversation?.id ?? null,
    conversationMode: currentConversation?.approvalMode,
    onError: (error) => toastError(toastWrapper, t("workspace.approvalModeFailed"), error),
  });
  const allowedTools = useAllowedTools({
    userId,
    conversation: currentConversation,
    setCurrentConversation,
    onError: (error) => toastError(toastWrapper, t("workspace.takeBackFailed"), error),
  });

  // The user's connectors, for the "+" menu (plan 53).
  const reportConnectorError = useCallback(
    (error: unknown) => toastError(toastWrapper, t("workspace.connectorSwitchFailed"), error),
    [toastWrapper, t],
  );
  const connectorSwitches = useConnectorSwitches(userId, reportConnectorError);

  // Message edit handlers
  const { handleConfirmEditMessage } = createMessageEditHandlers({
    userId,
    effort: agentEffort.choice,
    pickerAgentId,
    currentConversation,
    setConversationMessages,
    setCurrentConversation,
    setConversations,
    toast: toastWrapper,
    setThinkingState,
    setShowAiTransition,
    streamAbortRef,
    rootBranchKey: ROOT_BRANCH_KEY,
    setBranchSelections,
    setIsSendingMessage,
    beginInferenceRun,
    persistUIState: requestPersist,
  });

  const {
    handleEditDraftChange,
    handleEditAttachmentsChange,
    handleRequestEditMessage,
    handleCancelEditMessage,
    submitEditFromState,
  } = createMessageEditUiHandlers({
    editingMessageId,
    editingDraft,
    editingAttachments,
    setEditingMessageId,
    setEditingDraft,
    setEditingAttachments,
    setEditingBusy,
    setStickyUserBarId,
    handleConfirmEditMessage,
  });

  // Effects
  useEnsureDefaultAgentEffect({
    isLoggedIn,
    userId,
    agents,
    selectedAgent,
    setSelectedAgent,
  });

  // Handle inactive agent fallback
  useEffect(() => {
    if (!currentConversation?.agent) {
      setInactiveAgentFallback(null);
      return;
    }
    const convAgent = currentConversation.agent;
    const existsInList = agents.some((agent) => agent.id === convAgent.id);
    if (!existsInList || !convAgent.isActive) {
      setInactiveAgentFallback(convAgent);
    } else {
      setInactiveAgentFallback(null);
    }
  }, [currentConversation, agents]);

  // Session auto-refresh effect
  useSessionAutoRefreshEffect({
    isLoggedIn,
    setIsLoggedIn,
    setUserId,
    setUserProfile,
    toast: toastWrapper,
  });

  // Session state sync effect
  useSessionStateSyncEffect({
    userId,
    selectedAgent,
    currentConversationId: currentConversation?.id || null,
    isPrivateMode,
  });

  // Opening a conversation or a new chat: the user's MCP sessions start
  // opening now, so the next answer does not wait seconds for them (throttled
  // in the API call; the agents service keeps them open between runs).
  useEffect(() => {
    if (!workspaceUserId || isPageRoute) return;
    void warmMcpSessions(workspaceUserId);
  }, [workspaceUserId, isPageRoute, conversationId]);

  // Everything the URL does to the workspace: loading `:conversationId` (with
  // the generation guard that makes the newest navigation win), hydrating a
  // shared conversation, promoting a newly-created one into the URL, tearing
  // voice down on navigation, and keeping the agent selection valid when no
  // conversation is open.
  useConversationRouting({
    conversationId,
    isPageRoute,
    navigate,
    authResolved,
    // Up straight after the session restore: a deep-linked conversation loads
    // in parallel with the catalogs (plan 45).
    sessionReady,
    isLoggedIn,
    // No user for a frozen account (pending deletion): nothing to load.
    userId: workspaceUserId,
    sharedConversationToken,
    initialSharedConversation,
    currentConversation,
    agents,
    selectedAgent,
    setCurrentConversation,
    setSelectedAgent,
    setIsPrivateMode,
    setInactiveAgentFallback,
    setLoadingConversation,
    setThinkingState,
    setExpandedThinking,
    setAttachments,
    setCurrentMessage,
    setBranchSelections,
    closeVoiceSession: voiceSession.close,
    deriveBranchSelectionsForActiveRun,
    requestPersist,
    toast: toastWrapper,
  });

  // A new chat opened with its composer pre-set (plan 50 R10, the workflow
  // start page's "Build it with the agent": `/workflow `): the route state
  // carries the draft once; it is taken out of the history entry at once so
  // Back / a reload does not fill the composer again. After the routing
  // effect above, which clears the composer on entering "/".
  const composeDraft = location.pathname === "/" ? composeDraftOf(location.state) : null;
  const { applyDraft, setQuote } = composer;
  // A quote is from the conversation it was picked in.
  useEffect(() => () => setQuote(null), [conversationId, setQuote]);
  usePreparedChat({
    ready: location.pathname === "/" && isLoggedIn && Boolean(workspaceUserId) && (authResolved || sessionReady),
    agents,
    selectAgent: setSelectedAgent,
    writeDraft: applyDraft,
  });
  useEffect(() => {
    if (!composeDraft) return;
    applyDraft(composeDraft);
    navigate("/", { replace: true, state: null });
  }, [composeDraft, applyDraft, navigate]);

  // Auth rehydration effect
  useAuthRehydrateEffect({
    setIsLoggedIn,
    setUserId,
    setUserProfile,
    setAuthResolved,
    setSessionReady,
    setPendingDeletion,
    setAgents,
    setMyRegistrySkills,
    setUserPreferences,
    setConversations,
    setConversationsLoading,
    setCurrentConversation,
    setLoadingConversation,
    setSelectedAgent,
    setIsPrivateMode,
    setActiveProfileTab,
    setSidebarOpen,
    persistUIState: requestPersist,
    toast: toastWrapper,
  });

  // Create UI handlers
  const { handleCopy, handleImageClick, handleCloseImagePreview } = useMemo(
    () => createUIHandlers({ toast: toastWrapper, setCopiedId, setSelectedImage }),
    [toastWrapper, setCopiedId, setSelectedImage],
  );
  const { handleReadAloud, stopReadAloud } = useMemo(
    () =>
      createReadAloudHandlers({
        userId,
        conversationId: currentConversation?.id ?? null,
        setSpeakingMessageId,
        toast: toastWrapper,
      }),
    [userId, currentConversation?.id, setSpeakingMessageId, toastWrapper],
  );

  useEffect(() => () => stopReadAloud(), []);

  const dismissActiveUi = useCallback(() => {
    return runActiveUiDismissal({
      isSearchOpen,
      selectedFilePreview,
      selectedImage,
      dictationStatus,
      isReportDialogOpen,
      shareTargetMessage,
      showUserProfile,
      showShortcutsPanel,
      showHelpPanel,
      isAgentPickerOpen,
      isHeaderActionMenuOpen,
      isSidebarFloatingUiOpen,
      editingMessageId,
      closeSearchPanel,
      closeFilePreview,
      closeImagePreview: handleCloseImagePreview,
      cancelDictation,
      closeReportDialog,
      closeShareDialog,
      closeProfilePanel,
      closeShortcutsPanel,
      closeHelpPanel,
      handleCancelEditMessage,
      closeAgentPicker: overlayMenus.closeAgentPicker,
      closeHeaderActionMenu: overlayMenus.closeHeaderActionMenu,
      dismissTopModal: dismissTopModalShell,
      dismissSidebarFloatingUi,
    });
  }, [
    cancelDictation,
    closeSearchPanel,
    closeReportDialog,
    closeShareDialog,
    closeProfilePanel,
    closeShortcutsPanel,
    closeHelpPanel,
    closeFilePreview,
    dictationStatus,
    dismissSidebarFloatingUi,
    editingMessageId,
    handleCancelEditMessage,
    handleCloseImagePreview,
    isAgentPickerOpen,
    isHeaderActionMenuOpen,
    isReportDialogOpen,
    isSearchOpen,
    isSidebarFloatingUiOpen,
    overlayMenus.closeAgentPicker,
    overlayMenus.closeHeaderActionMenu,
    selectedFilePreview,
    selectedImage,
    shareTargetMessage,
    showUserProfile,
    showShortcutsPanel,
    showHelpPanel,
  ]);

  // Whether the bridge orb shows (the transition between sending and the
  // agent's first signal). A flag rather than a component made per render, so
  // the indicator stays one element and can fade out when the answer starts.
  const { showAiTransitionIndicator } = createAiTransitionHandlers({
    showAiTransition,
    thinkingState,
    activeBranchPath,
    runBranchPath: activeConversationRun?.messagePath,
  });

  // Retry handlers
  const { handleRetryAiMessage } = createRetryHandlers({
    userId,
    currentConversation,
    setConversationMessages,
    setCurrentConversation,
    setConversations,
    toast: toastWrapper,
    setThinkingState,
    setShowAiTransition,
    streamAbortRef,
    rootBranchKey: ROOT_BRANCH_KEY,
    setBranchSelections,
    setIsSendingMessage,
    beginInferenceRun,
    persistUIState: requestPersist,
    pickerAgentId,
    effort: agentEffort.choice,
  });

  // Inference handler
  const {
    handleSendMessage,
    handleSendCanvasEdit,
    handleSendPageAsk,
    handleAskAside,
    handleStopStreaming,
  } = createInferenceHandlers({
    userId,
    selectedAgent,
    isPrivateMode,
    messages: activeMessages,
    attachments,
    agents,
    currentConversation,
    // Read when the send runs: the shell holds no copy of the draft (plan 45).
    currentMessage: getCurrentMessage,
    pendingCommand: composer.pendingCommand,
    followUpAgentId: commandModes.followUpAgentId,
    // A mode armed from the "+" menu sends this message as its command (`/research`).
    modeCommand: commandModes.command,
    effort: agentEffort.choice,
    // While a run streams, a send is queued rather than blocked (plan 41) — so
    // only a send already in flight blocks another.
    isSendingMessage:
      (canQueueSend ? composer.isSendingMessage : isCurrentConversationBusy) || isCompacting,
    isConversationStreaming: isCurrentConversationStreaming,
    queueInferenceSend: canQueueSend ? beginOrQueueRun : undefined,
    onMessageQueued: holdQueuedMessages,
    openStartedConversation: (detail) => {
      // The one left behind may have changed here: never paint its older copy.
      if (userId && currentConversation?.id) forgetConversationDetail(queryClient, userId, currentConversation.id);
      // A parent the sidebar has not loaded: its message moved it to the first page.
      const { nestedParentId } = detail;
      if (
        userId &&
        nestedParentId &&
        !detail.isPrivate &&
        // Under a schedule's chat it comes with the schedule's own frame.
        !currentConversation?.scheduledTaskId &&
        !conversations.some((row) => row.id === nestedParentId)
      )
        void rereadSidebar(userId, setConversations);
      setCurrentConversation(detail);
      setBranchSelections({});
      navigate("/c/" + detail.id);
    },
    setMessages: setConversationMessages,
    setCurrentMessage,
    getQuote: composer.getQuote,
    setQuote: composer.setQuote,
    setPendingCommand: composer.setPendingCommand,
    setAttachments,
    setIsSendingMessage,
    setCurrentConversation,
    setConversations,
    toast: toastWrapper,
    setThinkingState,
    setShowAiTransition,
    streamAbortRef,
    beginInferenceRun,
    stopActiveInferenceRun,
    sharedConversationToken,
    persistUIState: requestPersist,
  });
  useEffect(() => {
    voiceSendRef.current = (text: string) => handleSendMessage(text);
    voiceStopRef.current = handleStopStreaming;
  });

  /**
   * A queued line's ×: cancel that message, and put its text back in the
   * composer when the composer is empty — nothing typed is lost, which is why
   * the cancel asks no confirmation.
   */
  const handleCancelQueuedMessage = useCallback(async (messageId: string) => {
    const cancelled = await cancelQueuedMessage(messageId);
    if (cancelled?.content && !getCurrentMessage().trim()) {
      const { quote, text } = splitQuote(cancelled.content);
      setCurrentMessage(text);
      setQuote(quote ? { text: quote, aside: false } : null);
    }
  }, [cancelQueuedMessage, getCurrentMessage, setCurrentMessage, setQuote]);

  // Conversation handlers
  const {
    handleConversationSelect,
    dropDeletedConversation,
    handleDeleteConversation,
    handleNewChat,
    handleTitleClick,
    handleLoadMoreConversations,
    clearChatAndStopThinking,
    handleDeleteCurrentConversation,
    handleRenameConversation,
    handleRetitleConversation,
    handleArchiveConversation,
    handleUnarchiveConversation,
    handleToggleConversationPin,
    handleToggleConversationUnread,
    handleSaveCurrentConversation,
    handleArchiveCurrentConversation,
    handleUnarchiveCurrentConversation,
    handleOpenSearch,
    handleForkConversation,
  } = createConversationHandlers({
    userId,
    setConversations,
    currentConversation,
    navigate,
    setLoadingConversation,
    setSelectedAgent,
    setCurrentConversation,
    setBranchSelections,
    setIsPrivateMode,
    setAttachments,
    setCurrentMessage,
    toast: toastWrapper,
    convHasMore,
    convIsLoadingMore,
    setConvIsLoadingMore,
    pageSize: CONV_PAGE_SIZE,
    onSearch: openSearchPanel,
    persistUIState: requestPersist,
    // A deleted conversation must not be painted from the detail cache (back button).
    onConversationDeleted: (conversationId) => {
      if (userId) forgetConversationDetail(queryClient, userId, conversationId);
    },
  });

  const groupHandlers = createGroupHandlers({ userId, toast: toastWrapper, dropDeletedConversation });

  const scheduleActions = useScheduleActions({
    userId: workspaceUserId,
    remove: async (task, withConversations) => {
      // Read before the request: the live list takes them away before it is answered.
      const { conversations: rows, currentConversation: open } = useWorkspaceStore.getState();
      const isNestedUnderIt = task.nested.some((row) => row.id === open?.id);
      const chats = new Set(rows.filter((row) => row.scheduledTaskId === task.id).map((row) => row.id));
      if (open?.scheduledTaskId === task.id) chats.add(open.id);
      if (isNestedUnderIt && open?.nestedParentId) chats.add(open.nestedParentId);
      await automations.remove(task.id, withConversations);
      if (withConversations) chats.forEach(dropDeletedConversation);
      if (scheduleIdFromPath(location.pathname) === task.id) navigate(AUTOMATIONS_PATH, { replace: true });
    },
  });

  const {
    handleOpenSharedConversation,
    handleRevokeSharedConversation,
  } = createSharedConversationHandlers({
    userId,
    closeProfilePanel,
    setLoadingConversation,
    setSelectedAgent,
    setCurrentConversation,
    setIsPrivateMode,
    setExpandedThinking,
    setAttachments,
    setCurrentMessage,
    toast: toastWrapper,
    persistUIState: requestPersist,
  });

  const handleOpenArchivedConversation = useCallback(
    async (conversation: ConversationSummary) => {
      closeProfilePanel();
      await handleConversationSelect(conversation);
    },
    [closeProfilePanel, handleConversationSelect],
  );

  // Agent change handler
  const { handleAgentChange } = useMemo(
    () =>
      createAgentHandlers({
        setSelectedAgent,
        persistUIState: requestPersist,
      }),
    [setSelectedAgent, requestPersist],
  );

  const { handleSearchResultSelect } = useMemo(
    () =>
      createSearchResultHandlers({
        agents,
        onAgentSelect: handleAgentChange,
        onConversationSelect: (conversation) => void handleConversationSelect(conversation),
        onCloseSearch: closeSearchPanel,
      }),
    [agents, handleAgentChange, handleConversationSelect, closeSearchPanel],
  );
  const defaultSearchResults = useMemo(
    () => buildDefaultConversationSearchResults(conversations),
    [conversations],
  );

  // Handle thinking toggle. `next` carries the explicit target state when the
  // block's default (absent from the record) is open — a bare flip of an
  // unset key would no-op visually on the first click.
  // Multi-account sign-in: the switcher's state, the switch interstitial, and
  // the callbacks the sidebar and the account-limit dialog fire. `handleLogout`
  // comes back out because it is also the profile menu's Sign out and the
  // target of the `mx:unauthorized` listener below.
  const accountSwitching = useAccountSwitching({
    isLoggedIn,
    userId,
    navigate,
    auth: {
      setIsLoggedIn,
      setUserId,
      setUserProfile,
      setAgents,
      setConversationsLoading,
      setMyRegistrySkills,
      setUserPreferences,
      setConversations,
      setShowUserProfile,
      clearChatAndStopThinking,
      persistUIState: requestPersist,
      toast: toastWrapper,
      // The query cache goes with the session (plan 45 §9): the next account to
      // sign in on this tab must never be served the last one's data.
      onLoggedOut: () => {
        queryClient.clear();
        navigate("/login", { replace: true });
      },
      onClearUISnapshot: (uid) => clearUISnapshot(uid).catch(() => {}),
      resetWorkspace: () => {
        resetForAccountSwitch();
        queryClient.clear();
      },
      // Read at call time, not closed over: the switch changes it mid-flight.
      activeUserId: () => useWorkspaceStore.getState().userId,
      // Leave the conversation route before the identity changes: the :id in the
      // URL belongs to the account being left and must not be refetched as the new
      // one's. The interstitial covers the transition.
      navigateHome: () => navigate("/", { replace: true }),
    },
  });
  const { handleLogout } = accountSwitching;

  // Unauthorized event listener
  useEffect(() => {
    const handleUnauthorized = () => {
      handleLogout();
      toast({
        title: t("workspace.sessionExpired"),
        description: t("workspace.sessionExpiredBody"),
        variant: "destructive",
        duration: 3000,
      });
    };
    window.addEventListener("mx:unauthorized", handleUnauthorized);
    return () => {
      window.removeEventListener("mx:unauthorized", handleUnauthorized);
    };
  }, [handleLogout, toast, t]);

  // Redirect to login when session is missing/cleared. Who opened a page while
  // signed out gets it back after the sign-in; who signed out here does not:
  // the next account in this tab must not land on their page.
  const wasLoggedInRef = useRef(false);
  useEffect(() => {
    if (!authResolved) return;
    if (!isLoggedIn || !userId) {
      if (!wasLoggedInRef.current) rememberReturnTo(location.pathname + location.search);
      navigate("/login", { replace: true });
      return;
    }
    wasLoggedInRef.current = true;
    if (location.pathname !== "/") return;
    const page = takeReturnTo();
    if (page) navigate(page, { replace: true });
  }, [authResolved, isLoggedIn, userId, navigate, location.pathname, location.search]);

  // Feedback handlers
  const { handleLike, handleDislike } = createFeedbackHandlers({
    userId,
    currentConversation,
    setConversationMessages,
    toast: toastWrapper,
  });


  // Per-message agent: each AI message renders the agent that produced it,
  // resolved from the catalog by id, falling back to the denormalized
  // agentName (deactivated/removed agent) and finally the conversation agent
  // (pre-migration messages with no agentId).
  const resolveMessageAgent = useCallback(
    (message: MessageOut) => {
      if (message.agentId) {
        const found = agents.find((a) => a.id === message.agentId);
        if (found) return { name: found.name, Icon: found.icon };
        if (message.agentName) return { name: message.agentName, Icon: Building2 };
      }
      return { name: currentAgent?.name ?? t("workspace.unknownAgent"), Icon: AgentIcon };
    },
    [agents, currentAgent, AgentIcon, t],
  );
  // The side panel's agents: the sub-agents of every answer on the visible
  // branch; the streaming answer reads the live run's timeline.
  const agentMap = useAgentMap(
    activeMessages,
    isCurrentConversationBusy ? (activeConversationRun?.assistantMessageId ?? null) : null,
    isCurrentConversationBusy ? (activeConversationRun?.timeline ?? null) : null,
    taskTree,
  );
  const agentMapAgentName = currentAgent?.name ?? t("workspace.mainAgent");
  // The side panel's plan: the deep agent's checklist per answer on the visible
  // branch, the streaming answer's from the live run's timeline.
  const conversationPlans = useConversationPlans(
    activeMessages,
    isCurrentConversationBusy ? (activeConversationRun?.assistantMessageId ?? null) : null,
    isCurrentConversationBusy ? (activeConversationRun?.timeline ?? null) : null,
  );
  // Pending HITL approvals of the active run drive the input-bar takeover.
  // The timeline's own resolution state (BRIDGE_HITL_RESOLVED markers) is
  // overlaid with the decisions the bridge just accepted, so the surface moves
  // on to the next approval the instant the bridge confirms — but only while
  // that decision is in flight: one that never resolves brings its approval
  // back (decisionsInFlight.ts), so a pending approval always has a card.
  //
  // Branch-scoped, like the transition dot: a run lives on ONE branch, so its
  // approval belongs there. Without this the takeover replaced the composer
  // while the user was reading a sibling branch, asking them to approve an
  // action for work they could not see.
  const pendingRunInterrupts = useMemo(() => {
    const run = activeConversationRun;
    if (!run?.timeline) return [];
    if (!isBranchPathVisible(run.messagePath, activeBranchPath)) return [];
    return pendingTimelineInterrupts(run.timeline).filter(
      (item) => !isDecisionInFlight(run.id, item.id),
    );
  }, [activeConversationRun, activeBranchPath, isDecisionInFlight]);
  const activeHitlInterrupt = pendingRunInterrupts[0] ?? null;
  const canShareCurrentConversation = Boolean(
    currentConversation?.id && !currentConversation.id.startsWith("shared:"),
  );
  const canShareFullConversation =
    canShareCurrentConversation &&
    activeMessages.some(
      (message) =>
        message.sender === "ai" &&
        !String(message.id).startsWith("temp-") &&
        (Boolean(message.content?.trim()) || (message.attachments?.length ?? 0) > 0),
    );
  const canTogglePrivateMode = (currentConversation?.messages?.length ?? 0) === 0 || isPrivateMode;
  const canShowStarterSuggestions =
    !currentConversation &&
    composer.draftIsEmpty &&
    resolvedPreferences.suggestionsEnabled !== false &&
    starterSuggestions.length > 0;

  const preferencesLoaded = userPreferences !== null;
  // The effect below needs only these two facts, not the values themselves:
  // depending on the whole conversation (a new object per streamed token) and
  // the draft (per keystroke) re-ran it, and its `set([])` re-rendered the
  // workspace a second time, on every token and keystroke (plan 45).
  const hasCurrentConversation = Boolean(currentConversation);
  const draftIsEmpty = composer.draftIsEmpty;

  useEffect(() => {
    let cancelled = false;
    if (
      !userId ||
      !preferencesLoaded ||
      hasCurrentConversation ||
      !draftIsEmpty ||
      resolvedPreferences.suggestionsEnabled === false
    ) {
      // Keep the same (empty) array when there is nothing to clear.
      setStarterSuggestions((prev) => (prev.length > 0 ? [] : prev));
      return () => {
        cancelled = true;
      };
    }

    getSuggestions(userId, selectedAgent || currentAgent?.id || null)
      .then((suggestions) => {
        if (cancelled) return;
        setStarterSuggestions(pickVisibleSuggestions(suggestions));
      })
      .catch(() => {
        if (!cancelled) setStarterSuggestions([]);
      });

    return () => {
      cancelled = true;
    };
  }, [
    userId,
    preferencesLoaded,
    selectedAgent,
    currentAgent?.id,
    hasCurrentConversation,
    draftIsEmpty,
    resolvedPreferences.suggestionsEnabled,
  ]);

  const handleStarterSuggestionSelect = composer.applyDraft;

  // A retry or an edit starts a run like a send: with the agent blocked by its
  // providers the controls are disabled (RunBlockContext), and these refuse
  // too, so a keyboard path or a stale render can't start one.
  const retryUnlessBlocked = (message: MessageOut) => {
    if (runBlockedReason) return;
    void handleRetryAiMessage(message);
  };
  const submitEditUnlessBlocked = () => {
    if (runBlockedReason) return;
    void submitEditFromState();
  };

  const renderConversationBody = (mode: ConversationBodyMode) => {
    if (mode === "voice") {
      return (
        <VoiceModeBody
          status={voiceSession.status}
          muted={voiceSession.muted}
          currentAgent={currentAgent}
          errorMessage={voiceSession.errorMessage}
          micStream={voiceSession.micStream}
          replyStream={voiceSession.replyStream}
          voice={resolvedPreferences.voiceModeVoice}
        />
      );
    }

    return (
      <WorkflowBuildsContext.Provider value={workflowBuilds}>
      <ResearchRunsContext.Provider value={commandModes.researchContext}>
      <ChatBody
        messages={activeMessages}
        showMessageTokenUsage={resolvedPreferences.showMessageTokenUsage === true}
        loadingConversation={loadingConversation}
        expandedThinking={expandedThinking}
        isImageFile={composer.isImageFile}
        onDownloadAttachment={handleFileDownload}
        onLoadAttachment={handleFileLoad}
        onPreviewAttachment={openFilePreview}
        onImageClick={handleImageClick}
        onToggleThinking={toggleThinking}
        copiedId={copiedId}
        onCopy={handleCopy}
        onLike={handleLike}
        onDislike={handleDislike}
        // No Report on a private chat's answers: reporting copies the chat to
        // reviewers, which the private mode rules out (same as the header).
        onReportMessage={isPrivateMode ? undefined : handleReportAiMessage}
        conversationIsReported={Boolean(currentConversation?.isReported)}
        stickyUserBarId={stickyUserBarId}
        onFlashUserActionBar={flashUserActionBar}
        showAiTransition={showAiTransitionIndicator}
        thinkingState={thinkingState}
        messagesEndRef={messagesEndRef}
        AgentIcon={AgentIcon}
        currentAgent={currentAgent ?? undefined}
        resolveMessageAgent={resolveMessageAgent}
        onScrolledPastTop={handleHeaderScrollState}
        underHeader
        branchChildrenMap={messageInteraction.branchChildrenMap}
        branchSelections={branchSelections}
        onSelectBranch={messageInteraction.handleBranchSelectionChange}
        branchRootKey={ROOT_BRANCH_KEY}
        activeBranchPath={activeBranchPath}
        editingMessageId={editingMessageId}
        editingDraft={editingDraft}
        editingAttachments={editingAttachments}
        editingBusy={messageInteraction.editingBusy}
        onRequestEdit={handleRequestEditMessage}
        onChangeEditDraft={handleEditDraftChange}
        onChangeEditAttachments={handleEditAttachmentsChange}
        onCancelEdit={handleCancelEditMessage}
        onSubmitEdit={submitEditUnlessBlocked}
        onRetryMessage={retryUnlessBlocked}
        onForkMessage={handleForkConversation}
        onShareMessage={openShareDialog}
        onReadAloud={handleReadAloud}
        speakingMessageId={speakingMessageId}
        isStreaming={isCurrentConversationBusy}
        liveTimeline={activeConversationRun?.timeline ?? null}
        activeRunAssistantMessageId={activeConversationRun?.assistantMessageId ?? null}
        scrollResetKey={currentConversation?.id ?? null}
        compactingMessageId={conversationCompaction?.compactingMessageId ?? null}
      />
      </ResearchRunsContext.Provider>
      </WorkflowBuildsContext.Provider>
    );
  };

  // The hook returns the full workspace bundle. The shell (below) does the auth
  // gate and renders the chrome; the route views consume slices of this.
  return {
    // The last saved message of the branch on screen: the canvas's documents
    // are that branch's (an optimistic row is not on the server yet).
    canvasBranchMessageId,
    // Saves an answer's remote images on it (RemoteImageSaverContext).
    remoteImageSaver,
    // auth / gate
    authResolved,
    isLoggedIn,
    userId,
    // store data
    isSavingPreferences,
    conversations,
    conversationGroups,
    conversationsLoading,
    convLoadedTo,
    convHasMore,
    convIsLoadingMore,
    userProfile,
    activeProfileTab,
    sidebarOpen,
    // view-local state
    thinkingState,
    // The composer: draft, attachments, dictation, layout, refs.
    composer,
    // Overlay/panel state, one key per surface rather than ~28 loose flags.
    // Each object is a stable hook result, so a consumer that reads only its own
    // panel is not re-rendered by another panel opening.
    settingsPanels,
    attachmentPreview,
    overlayMenus,
    sharePanel,
    reportPanel,
    bodyTransition,
    voiceBarReady,
    chatBarReady,
    // refs
    agentTriggerRef,
    // hook outputs / context
    chatScrolled,
    navigate,
    reduceMotion,
    voiceSession,
    automations,
    scheduleActions,
    workflows,
    resumeInferenceRunHandler,
    isDecisionInFlight,
    // Background tasks (plan 41): the tree for the chat's context, the queue.
    backgroundTasksContext,
    // Inline citations (plan 42): the sources the chat's pills resolve against.
    citationSources,
    queuedMessages,
    canQueueSend,
    handleCancelQueuedMessage,
    resolvedPreferences,
    toast,
    isSearchOpen,
    searchQuery,
    searchResults,
    searchLoading,
    searchError,
    setSearchQuery,
    closeSearchPanel,
    conversationContext,
    conversationStats,
    conversationCompaction,
    activeMessages,
    agentMap,
    agentMapAgentName,
    conversationPlans,
    activeConversationRun,
    pendingRunInterrupts,
    activeHitlInterrupt,
    // the skill library (Plugins → Skills, an agent's Skills tab)
    skillSelections,
    loadAgentSkills,
    toggleUserAgentSkill,
    isAgentSkillLoading,
    isSkillToggling,
    mySkills,
    loadingMySkills,
    mySkillDetails,
    loadingSkillDetail,
    ensureSkillDetail,
    handleAddRemoteSkill,
    handleCreateCustomSkill,
    handleRemoveSkillFromPool,
    refreshMySkills,
    // the Agents pages: the user's own agents and their CRUD — one key, like
    // automations
    userAgents,
    refreshAgentCatalog,
    // multi-account switcher — one key; the shell reads what it needs off it
    accountSwitching,
    // derived
    inputBarAgent,
    providerGate,
    runBlockedReason,
    speechOffReason,
    // agent-command modes (plan 50 R10, plan 06 P0): the composer's chip and "+" rows
    commandModes,
    agentEffort,
    approvalMode,
    allowedTools,
    connectorSwitches,
    settledVoiceActive,
    isCurrentConversationBusy,
    canShareFullConversation,
    canTogglePrivateMode,
    canShowStarterSuggestions,
    defaultSearchResults,
    renderConversationBody,
    // handlers
    handleSidebarOpenChange,
    handleOpenSearch,
    prefetchConversation,
    triggerVoiceMode,
    openAgentPicker,
    handleTogglePrivateMode,
    openProfilePanel,
    closeProfilePanel,
    openShortcutsPanel,
    handleNewChat,
    dismissActiveUi,
    handleConversationSelect,
    handleDeleteConversation,
    handleRenameConversation,
    handleRetitleConversation,
    handleArchiveConversation,
    handleToggleConversationPin,
    handleToggleConversationUnread,
    handleSaveCurrentConversation,
    groupHandlers,
    handleReportConversationFromSidebar,
    handleLoadMoreConversations,
    handleTitleClick,
    handleSearchResultSelect,
    handleAgentChange,
    handleArchiveCurrentConversation,
    handleUnarchiveCurrentConversation,
    handleReportCurrentConversation,
    handleDeleteCurrentConversation,
    openFullConversationShareDialog,
    exportConversationPdf,
    handleToggleShowMessageTokenUsage,
    handleSendMessage,
    handleSendCanvasEdit,
    handleSendPageAsk,
    handleAskAside,
    handleStopStreaming,
    handleImageClick,
    handleStarterSuggestionSelect,
    handleSetActiveProfileTab,
    handleLogout,
    handleOpenArchivedConversation,
    handleUnarchiveConversation,
    handleOpenSharedConversation,
    handleRevokeSharedConversation,
    handleToggleSuggestionsEnabled,
    handleToggleSearchPastConvs,
    handleToggleUseMemory,
    handleSelectPersonality,
    handleSaveCustomInstructions,
    handleSelectVoiceModeVoice,
    closeReportDialog,
    handleSubmitConversationReport,
    handleShareModeChange,
    handleShareExpiresAtChange,
    closeShareDialog,
    copyShareDialogUrl,
    handleCreateShareLink,
    handleDownloadSharePdf,
    handleFileDownload,
    handleCloseImagePreview,
  };
}

// The full workspace bundle type, inferred from the hook. Consumed by the route
// views via `useChatWorkspaceContext` in app/workspaceContext.
export type ChatWorkspace = ReturnType<typeof useChatWorkspace>;
