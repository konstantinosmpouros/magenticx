import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import type { Variants } from "framer-motion";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

import ChatHeader from "@/features/chat/components/ChatHeader";
import { DraftComposer } from "@/features/chat/components/DraftComposer";
import { ChatDisclaimer } from "@/features/chat/components/ChatDisclaimer";
import { ComposerAgent } from "@/features/chat/components/ComposerAgent";
import { ComposerFooter } from "@/features/chat/components/ComposerFooter";
import { ContextMeter } from "@/features/chat/components/ContextMeter";
import { HitlInputTakeover } from "@/features/chat/components/HitlInputTakeover";
import { ComposerTaskNotices } from "@/features/chat/components/ComposerTaskNotices";
import { RecapCard } from "@/features/chat/components/RecapCard";
import { useRecap } from "@/features/chat/hooks/useRecap";
import { AskUserTakeover } from "@/features/chat/components/AskUserTakeover";
import { isAskUserInterrupt, useBackgroundTasksContext, waitingTasks } from "@/features/inference";
import { ConversationPanel, type AgentReview } from "@/features/chat/components/conversation_panel/ConversationPanel";
import type { PageActions } from "@/features/chat/components/conversation_panel/PagesTab";
import { usePanelPage } from "@/features/chat/hooks/usePanelPage";
import { SchedulePanelEntry } from "@/features/chat/components/conversation_panel/SchedulePanelEntry";
import { RunSettingsPicker } from "@/features/chat/components/RunSettingsPicker";
import { createCommandActions } from "@/features/chat/handlers/commandActions";
import { Loader } from "@/shared/ui/shadcn-io/loader";
import { CanvasDock } from "@/features/canvas/components/CanvasDock";
import { useCanvasRoute } from "@/features/canvas/hooks/useCanvasRoute";
import { LivePagePanel } from "@/features/livepages/components/LivePagePanel";
import { useConversationPages } from "@/features/livepages/hooks/useConversationPages";
import { useLivePageRoute } from "@/features/livepages/hooks/useLivePageRoute";
import { LivePagesContext, type LivePages } from "@/features/livepages/lib/livePagesContext";
import { agentWritingIn } from "@/features/canvas/lib/agentWriting";
import { requestCanvasShine } from "@/features/canvas/lib/pendingShine";
import { requestCanvasThread } from "@/features/canvas/lib/pendingThread";
import { findCanvasFile } from "@/features/canvas/lib/canvasFile";
import { approvalResumeFields } from "@/features/chat/lib/approvalActions";
import { CanvasOpenerContext, type CanvasOpener } from "@/features/chat/lib/canvasOpener";
import { splitAgents } from "@/features/chat/lib/conversationPanel";
import { keepInView, readingAnchor } from "@/features/chat/lib/keepInView";
import { notificationNews } from "@/features/chat/lib/notifyUser";
import { researchBlockOf } from "@/features/chat/lib/researchRuns";
import { useCanvasRunSync } from "@/features/canvas/hooks/useCanvasRunSync";
import { researchModeLabel } from "@/features/chat/lib/researchView";
import { useChatSideDock } from "@/features/chat/hooks/useChatSideDock";
import { useOpenSchedule } from "@/features/chat/hooks/useOpenSchedule";
import { scheduleNews, useSeenOnScreen } from "@/features/chat/hooks/useSeenOnScreen";
import { useMcpToolOrigins } from "@/features/chat/hooks/useMcpToolOrigins";
import { McpToolOriginContext } from "@/features/chat/lib/mcpToolOriginContext";
import { RemoteImageSaverContext } from "@/features/chat/lib/remoteImageSaver";

import { VoiceAvatarBody } from "@/features/voice/components/VoiceAvatarBody";
import { VoiceFaceSwitch } from "@/features/voice/components/VoiceFaceSwitch";
import { useVoiceFace } from "@/features/voice/hooks/useVoiceFace";
import { loadAvatarSpace } from "@/features/voice/lib/loadAvatarSpace";
import { AGENTS_PATH, agentPath } from "@/features/agents/lib/routes";
import { PLUGINS_PATH } from "@/features/plugins/lib/routes";
import { useChatWorkspaceContext } from "@/app/workspaceContext";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { RunBlockContext, SpeechOffContext } from "@/features/chat/lib/runBlockContext";
import { ProviderBlockBanner } from "@/shared/ui/provider-block-banner";
import { SpeechCapabilityContext } from "@/shared/lib/speech-context";
import type { MessageOut } from "@/shared/lib/types";
import { PROVIDERS_TAB, requestOpenSettings } from "@/shared/lib/consts";

// The chat <-> voice body swap. Both surfaces stay mounted for the exit beat
// (useVoiceBodyTransition), stacked: the leaving one fades and slides away
// while the arriving one comes in — the chat body as a whole, a beat late, the
// voice body item by item (VoiceModeBody's variants: orb first, then its text).
// The composer swaps alongside in ChatInputBar with the same easing. Exits end
// well inside the hook's 560ms beat. Reduced motion: a quick crossfade.
const SWAP_EASE = [0.22, 1, 0.36, 1] as const;
const CHAT_PANEL: Variants = {
  hidden: { opacity: 0, y: 12 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.34, ease: SWAP_EASE, delay: 0.08 } },
  exit: { opacity: 0, y: 10, transition: { duration: 0.2, ease: "easeIn" } },
};
const VOICE_PANEL: Variants = {
  hidden: {},
  shown: { transition: { delayChildren: 0.1 } },
  exit: {},
};
const FADE_PANEL: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: 0.15 } },
  exit: { opacity: 0, transition: { duration: 0.12 } },
};
/** The avatar and the Voice / Avatar switch, over the voice body: they only fade. */
const FADE_FACE: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: 0.3, ease: "easeOut" } },
  exit: { opacity: 0, transition: { duration: 0.2, ease: "easeIn" } },
};
const BODY_MODES = ["chat", "voice"] as const;
const NO_MESSAGES: MessageOut[] = [];

/**
 * The conversation surface for routes "/" and "/c/:conversationId": header,
 * the voice/chat body transition shell, the composer, and the load overlay —
 * and, when `?doc=` or `?page=` names one, the document canvas (plan 44) or a
 * live page docked beside them.
 * Pure presentation — all state/handlers come from the workspace context built
 * by ChatShell. Rendered via <Outlet/> (or directly as ChatShell children for
 * the shared-conversation path).
 */
export default function ChatView() {
  const { t } = useTranslation("livepages");
  const {
    navigate,
    handleAgentChange,
    agentTriggerRef,
    overlayMenus,
    handleTogglePrivateMode,
    chatScrolled,
    handleArchiveCurrentConversation,
    handleSaveCurrentConversation,
    handleUnarchiveCurrentConversation,
    handleReportCurrentConversation,
    handleDeleteCurrentConversation,
    openFullConversationShareDialog,
    canShareFullConversation,
    handleNewChat,
    isCurrentConversationBusy,
    bodyTransition,
    renderConversationBody,
    voiceSession,
    voiceBarReady,
    chatBarReady,
    settledVoiceActive,
    thinkingState,
    composer,
    handleSendMessage,
    handleAskAside,
    handleSendCanvasEdit,
    handleSendPageAsk,
    handleStopStreaming,
    handleImageClick,
    triggerVoiceMode,
    toast,
    inputBarAgent,
    agentEffort,
    approvalMode,
    allowedTools,
    connectorSwitches,
    activeHitlInterrupt,
    activeConversationRun,
    pendingRunInterrupts,
    resumeInferenceRunHandler,
    queuedMessages,
    canQueueSend,
    handleCancelQueuedMessage,
    canShowStarterSuggestions,
    handleStarterSuggestionSelect,
    conversationContext,
    conversationStats,
    conversationCompaction,
    activeMessages,
    agentMap,
    agentMapAgentName,
    conversationPlans,
    userId,
    openProfilePanel,
    handleRenameConversation,
    handleToggleConversationPin,
    handleRetitleConversation,
    exportConversationPdf,
    attachmentPreview,
    canvasBranchMessageId,
    remoteImageSaver,
    providerGate,
    runBlockedReason,
    speechOffReason,
    commandModes,
    scheduleActions,
  } = useChatWorkspaceContext();

  // Read straight from the store rather than through the workspace bundle.
  // The bundle is one object rebuilt every render, so taking these from it
  // re-rendered this whole view on every keystroke and every streamed token.
  // A selector per value re-renders only when that value actually changes.
  const agents = useWorkspaceStore((s) => s.agents);
  // The MCP server behind a gated tool, for the approval card's tile.
  const mcpToolOrigin = useMcpToolOrigins();
  // Deep research needs a web search connector: its "+" row leads to Plugins (plan 06).
  const openPlugins = useCallback(() => navigate(PLUGINS_PATH), [navigate]);
  const currentConversation = useWorkspaceStore((s) => s.currentConversation);
  const { conversationId: routeConversationId } = useParams();
  // The schedule whose run made this chat: the side panel is that schedule's too.
  const { schedule, openRun } = useOpenSchedule(routeConversationId ?? null);
  // While the person reads this chat, their phone stays quiet about it: said again
  // when an answer ends, when a question or an approval appears, when its agent
  // notifies them, and when another run of its schedule begins, waits or ends.
  const lastEnded = useMemo(
    () =>
      currentConversation?.messages?.reduce<MessageOut | null>(
        (last, message) =>
          message.completedAt && (!last?.completedAt || message.completedAt > last.completedAt) ? message : last,
        null,
      )?.id,
    [currentConversation?.messages],
  );
  const backgroundTasks = useBackgroundTasksContext();
  const taskTree = backgroundTasks?.tree;
  const waiting = [
    ...pendingRunInterrupts.map((interrupt) => interrupt.id),
    ...(taskTree ? waitingTasks(taskTree).map((task) => task.taskId) : []),
  ];
  const notified = notificationNews(activeConversationRun?.timeline);
  useSeenOnScreen(
    userId,
    currentConversation?.id,
    [lastEnded, ...waiting, ...notified, ...scheduleNews(schedule, currentConversation?.id)].join("|"),
    voiceSession.isActive,
  );
  const inactiveAgentFallback = useWorkspaceStore((s) => s.inactiveAgentFallback);
  const isPrivateMode = useWorkspaceStore((s) => s.isPrivateMode);
  const loadingConversation = useWorkspaceStore((s) => s.loadingConversation);
  const selectedAgent = useWorkspaceStore((s) => s.selectedAgent);
  const starterSuggestions = useWorkspaceStore((s) => s.starterSuggestions);
  const reduceMotion = useReducedMotion() ?? false;
  const activeHitlIsQuestion = activeHitlInterrupt
    ? isAskUserInterrupt(activeHitlInterrupt.content)
    : false;
  // Who asks: a research names its mode (Research or Deep research, plan 06);
  // else the answer's own agent — the Workflow builder for a /workflow turn
  // (plan 50 R10) — else the agent the composer sends to.
  const askingResearch = researchBlockOf(activeConversationRun?.timeline ?? null);
  const askingAgentName = askingResearch
    ? researchModeLabel(askingResearch.mode)
    : (currentConversation?.messages?.find((m) => m.id === activeConversationRun?.assistantMessageId)?.agentName ??
      inputBarAgent?.name);

  // A nested conversation (`/btw`) leads back to its parent from the header. One
  // that is not in the sidebar (private, or not loaded) has no name to show.
  const parentId = currentConversation?.nestedParentId ?? null;
  const parentTitle = useWorkspaceStore((s) => {
    return parentId ? s.conversations.find((row) => row.id === parentId)?.title?.trim() : undefined;
  });
  // Pinned or not is the sidebar's row to say; an older conversation that is
  // not in the list yet says it itself.
  const openRow = useWorkspaceStore((s) => s.conversations.find((row) => row.id === currentConversation?.id));
  const togglePin = () => {
    if (openRow) return void handleToggleConversationPin(openRow);
    if (!currentConversation) return;
    const { messages: _messages, created_at, updated_at, ...rest } = currentConversation;
    void handleToggleConversationPin({
      ...rest,
      created_at: new Date(created_at).toISOString(),
      updated_at: new Date(updated_at).toISOString(),
    });
  };
  const openParent = useCallback(() => navigate("/c/" + parentId), [navigate, parentId]);
  // "Where we left off", when an old conversation is opened again.
  const recap = useRecap({
    userId,
    conversation: currentConversation,
    leafMessageId: canvasBranchMessageId,
    busy: isCurrentConversationBusy,
  });
  // Slash commands (plan 35): the agent the next message goes to decides the
  // menu; each action calls what its button calls.
  const runCommandAction = useMemo(
    () =>
      createCommandActions({
        conversationId: currentConversation?.id || null,
        compaction: conversationCompaction,
        handleNewChat,
        openProfilePanel,
        openAgentMemory: () =>
          navigate(inputBarAgent ? agentPath(inputBarAgent.id, "memory") : AGENTS_PATH),
        handleRenameConversation,
        handleRetitleConversation,
        branchLeafMessageId: canvasBranchMessageId,
        isNested: Boolean(currentConversation?.nestedParentId),
        askAside: handleAskAside,
        openFullConversationShareDialog,
        exportConversationPdf,
        notify: (title, description) => toast({ title, description, variant: "destructive" }),
      }),
    [
      currentConversation?.id,
      conversationCompaction,
      handleNewChat,
      openProfilePanel,
      navigate,
      inputBarAgent,
      handleRenameConversation,
      handleRetitleConversation,
      canvasBranchMessageId,
      currentConversation?.nestedParentId,
      handleAskAside,
      openFullConversationShareDialog,
      exportConversationPdf,
      toast,
    ],
  );
  // The document canvas (plan 44, Phase 4.1): open when the URL names a
  // document of the conversation in the route. The route's id, not the loaded
  // conversation's: a reload opens the document while the chat still loads.

  const canvas = useCanvasRoute();
  // Opening the canvas narrows the chat: keep what the user clicked in place.
  const { open: openCanvasPath } = canvas;
  // A live page (`?page=`) opens in the same place; each takes the other out of the URL.
  const pageRoute = useLivePageRoute();
  // The slot beside the chat: the canvas or one of the chat's side panels.
  const sideDock = useChatSideDock({
    conversationId: routeConversationId ?? null,
    scheduleId: schedule?.id ?? null,
    canvasOpen: Boolean(canvas.path || pageRoute.versionId),
    closeCanvas: canvas.close,
  });
  const { yieldToCanvas } = sideDock;
  const openCanvas = useCallback<CanvasOpener>(
    (path, anchor, options) => {
      if (options?.shineAfterVersion !== undefined)
        requestCanvasShine({ path, afterVersion: options.shineAfterVersion });
      if (options?.commentId) requestCanvasThread({ path, commentId: options.commentId });
      keepInView(anchor, () => {
        yieldToCanvas();
        openCanvasPath(path);
      });
    },
    [openCanvasPath, yieldToCanvas],
  );
  // The documents routes are per user, like the conversation's other reads.
  const canvasConversationId = (userId && routeConversationId) || null;
  const canvasPath = canvasConversationId ? canvas.path : null;
  const conversationMessages = useMemo(
    () =>
      currentConversation?.id === canvasConversationId ? (currentConversation?.messages ?? []) : [],
    [currentConversation?.id, currentConversation?.messages, canvasConversationId],
  );
  const canvasFile = useMemo(
    () => (canvasPath ? findCanvasFile(conversationMessages, canvasPath) : null),
    [conversationMessages, canvasPath],
  );
  // The documents the live run presented (a research report, a presented .md):
  // when one appears or the run ends, the canvas re-reads (`useCanvasRunSync`).
  const runTimeline = activeConversationRun?.timeline ?? null;
  const presentedPaths = useMemo(() => {
    const paths: string[] = [];
    for (const block of runTimeline?.blocks ?? []) {
      if (block.kind === "artifact") paths.push(block.path);
      if (block.kind === "research") paths.push(block.report?.documentPath ?? block.documentPath ?? "");
    }
    return paths.join("\n");
  }, [runTimeline]);
  // The live pages of this branch: the cards in the answers open them beside the chat.
  const conversationLoaded = Boolean(canvasConversationId) && currentConversation?.id === canvasConversationId;
  const pageVersions = useConversationPages(
    conversationLoaded ? activeMessages : NO_MESSAGES,
    activeConversationRun?.assistantMessageId ?? null,
    runTimeline,
  );
  const { open: openPageVersion } = pageRoute;
  // Opened from the side panel's tab, a page leads back to it.
  const panelPage = usePanelPage({
    conversationId: canvasConversationId,
    pageOpen: Boolean(pageRoute.versionId),
    slotTaken: Boolean(canvas.path || sideDock.aside.openId),
    openPanel: sideDock.openPanel,
    closePage: sideDock.closeCanvasInPlace,
  });
  const { opening: openingPage } = panelPage;
  // Stop on a page's card: through a ref, as the handler is new with every render and each card reads this.
  const stopAnswer = useRef(handleStopStreaming);
  stopAnswer.current = handleStopStreaming;
  const livePages = useMemo<LivePages | null>(
    () =>
      userId && canvasConversationId
        ? {
            userId,
            conversationId: canvasConversationId,
            versions: pageVersions,
            open: (versionId, anchor) =>
              keepInView(anchor, () => {
                openingPage(false);
                yieldToCanvas();
                openPageVersion(versionId);
              }),
            onStop: isCurrentConversationBusy ? () => stopAnswer.current() : null,
          }
        : null,
    [userId, canvasConversationId, pageVersions, yieldToCanvas, openPageVersion, openingPage, isCurrentConversationBusy],
  );
  const panelPages = useMemo<PageActions | null>(
    () =>
      userId && canvasConversationId && conversationLoaded
        ? {
            userId,
            conversationId: canvasConversationId,
            open: (versionId) =>
              keepInView(readingAnchor(document.querySelector<HTMLElement>("[data-chat-column]")), () => {
                openingPage(true);
                yieldToCanvas();
                openPageVersion(versionId);
              }),
          }
        : null,
    [userId, canvasConversationId, conversationLoaded, yieldToCanvas, openPageVersion, openingPage],
  );
  const { setCurrentMessage, focusComposer } = composer;
  // Text a page sends goes after what is already written; the person sends it.
  const addToMessage = useCallback(
    (text: string) => {
      setCurrentMessage((draft) => (draft.trim() ? `${draft.trimEnd()}\n\n${text}` : text));
      requestAnimationFrame(focusComposer);
      toast({ title: t("send.added") });
    },
    [setCurrentMessage, focusComposer, toast, t],
  );
  // The card or the question in the composer's place, for a live page that waits on it.
  const { composerContainerEl } = composer;
  const showTakeover = useCallback(
    () =>
      requestAnimationFrame(() =>
        composerContainerEl?.querySelector<HTMLElement>("[data-takeover] section")?.focus(),
      ),
    [composerContainerEl],
  );
  const { capturePending } = useCanvasRunSync({
    userId: userId || null,
    conversationId: canvasConversationId,
    busy: isCurrentConversationBusy,
    documentPaths: presentedPaths,
  });
  const { openFilePreview } = attachmentPreview;
  // The conversation's side panel, for a conversation that is stored and loaded. In a
  // schedule's chat it stays while the next run's one loads.
  const panelReady = Boolean(canvasConversationId) && currentConversation?.id === canvasConversationId;
  const hasPanel = panelReady || Boolean(canvasConversationId && schedule);
  const panelOpen = hasPanel && sideDock.panelOpen;
  // The composer's line about waiting approvals opens the panel's Agents tab: on
  // the list, or on the one agent when it is the only one, or on another branch.
  const [agentReview, setAgentReview] = useState<AgentReview | null>(null);
  const clearAgentReview = useCallback(() => setAgentReview(null), []);
  const { openPanel } = sideDock;
  const reviewApprovals = () => {
    const [here, ...others] = panelReady ? splitAgents(agentMap).waiting : [];
    if (here) {
      setAgentReview({ taskId: others.length ? null : here.node.taskId });
      openPanel();
      return;
    }
    const [elsewhere] = taskTree ? waitingTasks(taskTree) : [];
    if (elsewhere) backgroundTasks?.openTask(elsewhere.taskId);
  };
  // A sub-agent clicked in the chat (its card, its name in a row) opens there too.
  const openTaskId = backgroundTasks?.openTaskId ?? null;
  const openTask = backgroundTasks?.openTask;
  useEffect(() => {
    if (!openTaskId || !openTask || !panelReady) return;
    setAgentReview({ taskId: openTaskId });
    openPanel();
    openTask(null);
  }, [openTaskId, openTask, panelReady, openPanel]);
  const { handleFileDownload, handleFileLoad } = composer;
  const panelFiles = useMemo(
    () => ({ onPreview: openFilePreview, onDownload: handleFileDownload, onLoad: handleFileLoad }),
    [openFilePreview, handleFileDownload, handleFileLoad],
  );
  // The run writing the open document right now (plan 44 v2): its own
  // edit_file / write_file call on that path, from the live timeline. Kept
  // as a string so the canvas re-renders only when it changes, not per token.
  const liveTimeline = isCurrentConversationBusy ? (activeConversationRun?.timeline ?? null) : null;
  const agentWritingKey = useMemo(
    () => (canvasPath ? JSON.stringify(agentWritingIn(liveTimeline, canvasPath)) : "null"),
    [liveTimeline, canvasPath],
  );
  const agentWriting = useMemo(
    () => JSON.parse(agentWritingKey) as ReturnType<typeof agentWritingIn>,
    [agentWritingKey],
  );

  // The slash menu reads the draft, so it runs inside DraftComposer (plan 45):
  // this view never subscribes to the text and does not re-render per keystroke.
  const slashOptions = {
    userId,
    agentId: selectedAgent || currentConversation?.agent?.id || null,
    setPendingCommand: composer.setPendingCommand,
    runAction: runCommandAction,
    notify: (title: string, description?: string) => toast({ title, description }),
    textareaRef: composer.textareaRef,
  };

  // Plan 47 (the gate lives in the workspace, so the shortcuts share it):
  // an agent that cannot run on the user's providers shows the banner with
  // its two ways out and disables everything that would start a run — Send,
  // dictation and voice mode here, Try again and the edit's Send through
  // RunBlockContext. Voice, dictation and read-aloud also need OpenAI on.
  const voiceOff = runBlockedReason ?? speechOffReason;

  // Voice mode's face: the pet (VoiceModeBody, in the panel below) or the
  // avatar, whose space is larger than the panel: it goes on behind the voice
  // bar, down to the card's edge.
  const [voiceFace, setVoiceFace] = useVoiceFace();
  const showsAvatar = voiceFace === "avatar" && bodyTransition.current === "voice";

  return (
    <CanvasOpenerContext.Provider value={canvasConversationId ? openCanvas : null}>
    <SpeechCapabilityContext.Provider value={providerGate.speech}>
    <RunBlockContext.Provider value={runBlockedReason}>
    <SpeechOffContext.Provider value={speechOffReason}>
    <McpToolOriginContext.Provider value={mcpToolOrigin}>
    <RemoteImageSaverContext.Provider value={remoteImageSaver}>
      <CanvasDock
        aside={canvasConversationId ? sideDock.aside : null}
        document={
          userId && canvasConversationId && canvasPath && canvasBranchMessageId
            ? {
                userId,
                conversationId: canvasConversationId,
                messageId: canvasBranchMessageId,
                path: canvasPath,
                // A run that ends may have written a new version: re-read then.
                revision: `${conversationMessages.length}:${isCurrentConversationBusy ? 1 : 0}`,
                // Ask agent on a selection (plan 44, Phase 4.3): a user message
                // of this conversation, through the same start as a send — so
                // only once the conversation in the route is the one loaded.
                onAskAgent:
                  currentConversation?.id === canvasConversationId ? handleSendCanvasEdit : null,
                runActive: isCurrentConversationBusy,
                capturePending,
                runBlockedReason,
                agentWriting,
                onSelectPath: canvas.switchTo,
                onClose: sideDock.closeCanvasInPlace,
                onPreviewFile: canvasFile
                  ? () => {
                      canvas.close();
                      openFilePreview(canvasFile.attachment, canvasFile.message);
                    }
                  : null,
              }
            : null
        }
        page={
          livePages && pageRoute.versionId
            ? {
                label: t("panel.section"),
                render: (slot) => (
                  <LivePagePanel
                    key={livePages.conversationId}
                    target={{
                      userId: livePages.userId,
                      conversationId: livePages.conversationId,
                      versionId: pageRoute.versionId!,
                    }}
                    versions={pageVersions}
                    loading={!conversationLoaded || loadingConversation}
                    slot={slot}
                    onSelectVersion={pageRoute.switchTo}
                    onText={addToMessage}
                    onBack={panelPage.back}
                    ask={
                      conversationLoaded
                        ? {
                            runActive: isCurrentConversationBusy,
                            waiting: activeHitlInterrupt
                              ? { for: activeHitlIsQuestion ? "question" : "approval", show: showTakeover }
                              : null,
                            blockedReason: runBlockedReason,
                            send: handleSendPageAsk,
                          }
                        : null
                    }
                  />
                ),
                onClose: panelPage.close,
              }
            : null
        }
      >
        {/* Header */}
        <ChatHeader
          title={currentConversation?.title}
          parentTitle={parentTitle}
          onOpenParent={parentId ? openParent : undefined}
          // Private mode is chosen before the first message; a stored private
          // chat offers "Save chat" instead (one-way: it becomes a normal chat).
          showPrivateToggle={(currentConversation?.messages?.length ?? 0) === 0}
          isPrivateMode={isPrivateMode}
          onTogglePrivate={handleTogglePrivateMode}
          onSaveConversation={
            currentConversation?.id && currentConversation.isPrivate && !currentConversation.nestedParentId
              ? handleSaveCurrentConversation
              : undefined
          }
          scrolled={chatScrolled && bodyTransition.current === "chat"}
          showConversationActions={Boolean(currentConversation?.id)}
          isConversationArchived={Boolean(currentConversation?.isArchived)}
          isConversationReported={Boolean(currentConversation?.isReported)}
          conversationActionsOpen={overlayMenus.isHeaderActionMenuOpen}
          onConversationActionsOpenChange={overlayMenus.setIsHeaderActionMenuOpen}
          onRenameConversation={(title) =>
            currentConversation?.id ? handleRenameConversation(currentConversation.id, title) : undefined
          }
          onTogglePinConversation={parentId || currentConversation?.isArchived ? undefined : togglePin}
          isConversationPinned={Boolean((openRow ?? currentConversation)?.isPinned)}
          onArchiveConversation={handleArchiveCurrentConversation}
          onUnarchiveConversation={handleUnarchiveCurrentConversation}
          onReportConversation={handleReportCurrentConversation}
          onDeleteConversation={handleDeleteCurrentConversation}
          onShareConversation={openFullConversationShareDialog}
          canShareConversation={canShareFullConversation}
          onNewChat={handleNewChat}
          isStreaming={isCurrentConversationBusy}
          panelOpen={panelOpen}
          onTogglePanel={hasPanel ? sideDock.togglePanel : undefined}
        />
        {schedule ? (
          <SchedulePanelEntry key={schedule.id} onEnter={sideDock.enterSchedule} onNarrow={sideDock.leaveNarrow} />
        ) : null}
        {hasPanel ? (
          <ConversationPanel
            key={schedule?.id ?? canvasConversationId}
            open={panelOpen}
            onClose={sideDock.togglePanel}
            takesFocus={!sideDock.openedItself}
            schedule={
              schedule && {
                task: schedule,
                actions: scheduleActions.actions,
                conversationId: routeConversationId ?? null,
                onOpenRun: openRun,
              }
            }
            review={agentReview}
            onReviewShown={clearAgentReview}
            agentMap={agentMap}
            plans={conversationPlans}
            agentName={agentMapAgentName}
            messages={activeMessages}
            liveMessageId={activeConversationRun?.assistantMessageId ?? null}
            liveTimeline={liveTimeline}
            fileActions={panelFiles}
            pageActions={panelPages}
          />
        ) : null}

        {/* Region below the header — the flex column for the body + composer, and
          the area the empty-state lift is measured against (useChatEffects).
          Measuring THIS box (instead of the whole shell, which includes the
          header) and clipping to it is what makes it structurally impossible
          for the lifted greeting/composer to overlap the header and steal its
          clicks. It starts HEADER_UNDERLAP (-mt-5; less on a phone, whose header is
          lower) up behind the header, which stays on top, so the messages fade out close under the title; what
          must not start there (the voice faces) is moved down by as much. */}
        <div className="relative -mt-3 flex flex-1 md:-mt-5 min-h-0 flex-col overflow-hidden">
          {/* Chat Messages Container*/}
          <div className="voice-chat-transition-shell relative flex flex-1 min-h-0 overflow-hidden">
            {/* Keyed by surface in a fixed order, so the chat body that is leaving
              is the same element that was showing — it keeps its scroll
              position while it fades out instead of remounting at the top. */}
            {BODY_MODES.filter(
              (mode) => mode === bodyTransition.current || mode === bodyTransition.exiting,
            ).map((mode) => {
              const leaving = mode === bodyTransition.exiting;
              return (
                <motion.div
                  key={mode}
                  className={`voice-chat-panel ${mode === "voice" ? "pt-3 md:pt-5" : ""} ${leaving ? "voice-chat-panel-exit" : "voice-chat-panel-enter"}`}
                  aria-hidden={leaving || undefined}
                  variants={reduceMotion ? FADE_PANEL : mode === "chat" ? CHAT_PANEL : VOICE_PANEL}
                  // The first chat body is simply there; a surface arriving later
                  // enters.
                  initial={mode === "chat" && !bodyTransition.exiting ? false : "hidden"}
                  animate={leaving ? "exit" : "shown"}
                >
                  {mode === "voice" && voiceFace === "avatar" ? null : (
                    <LivePagesContext.Provider value={livePages}>{renderConversationBody(mode)}</LivePagesContext.Provider>
                  )}
                </motion.div>
              );
            })}
          </div>

          <AnimatePresence>
            {showsAvatar ? (
              <motion.div
                key="avatar"
                className="absolute inset-x-0 bottom-0 top-3 z-10 md:top-5"
                variants={FADE_FACE}
                initial="hidden"
                animate="shown"
                exit="exit"
              >
                <VoiceAvatarBody
                  status={voiceSession.status}
                  muted={voiceSession.muted}
                  micStream={voiceSession.micStream}
                  replyStream={voiceSession.replyStream}
                  readCaption={voiceSession.readCaption}
                  heard={voiceSession.heard}
                  bar={composer.composerContainerEl}
                />
              </motion.div>
            ) : null}
            {bodyTransition.current === "voice" ? (
              <motion.div
                key="face"
                className="pointer-events-none absolute inset-x-0 top-[1.125rem] z-20 px-3 sm:top-6 md:top-8"
                variants={FADE_FACE}
                initial="hidden"
                animate="shown"
                exit="exit"
                // The avatar's code is on its way before the press.
                onPointerEnter={() => void loadAvatarSpace().catch(() => undefined)}
              >
                <VoiceFaceSwitch face={voiceFace} onChange={setVoiceFace} />
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Input Area */}
          <DraftComposer
            mode={voiceSession.isActive ? "voice" : "chat"}
            voiceBarVisible={voiceBarReady}
            chatBarVisible={chatBarReady}
            // Always at the bottom; the empty screen lifts it to the middle, so
            // it stays mounted and glides between a conversation and a new chat.
            // Voice mode keeps it at the bottom once the bar has settled there.
            isMessagesEmpty={composer.isMessagesEmpty}
            positionClass="sticky bottom-0 left-0 right-0 z-40 px-6 pt-6"
            liftY={settledVoiceActive ? null : composer.liftY}

            // pass through your existing state/handlers/refs
            attachments={composer.attachments}
            isPrivateMode={isPrivateMode}
            thinkingActive={isCurrentConversationBusy && thinkingState?.isActive}
            isStreaming={isCurrentConversationBusy}
            slashOptions={slashOptions}
            slashEnabled={!voiceSession.isActive}
            onCycleApprovalMode={approvalMode.cycle}
            footer={
              <ComposerFooter
                agent={
                  <ComposerAgent
                    agents={agents}
                    inactiveAgent={inactiveAgentFallback}
                    selectedId={selectedAgent}
                    onPick={handleAgentChange}
                    onBrowseAll={() => navigate(AGENTS_PATH)}
                    open={overlayMenus.isAgentPickerOpen}
                    onOpenChange={overlayMenus.setIsAgentPickerOpen}
                    triggerRef={agentTriggerRef}
                    effort={{
                      efforts: agentEffort.efforts,
                      effort: agentEffort.effort,
                      onChange: agentEffort.setEffort,
                    }}
                  />
                }
                controls={
                  <>
                    <RunSettingsPicker
                      mode={approvalMode.mode}
                      onModeChange={approvalMode.setMode}
                      allowed={allowedTools}
                    />
                    <ContextMeter
                      context={conversationContext}
                      stats={conversationStats}
                      compaction={conversationCompaction}
                    />
                  </>
                }
              />
            }
            handlePaste={composer.handlePaste}
            handleSendMessage={handleSendMessage}
            handleStopStreaming={handleStopStreaming}
            canQueueWhileStreaming={canQueueSend}
            composerNotices={
              <>
                {providerGate.block ? (
                  <ProviderBlockBanner
                    className="mb-2"
                    block={providerGate.block}
                    onOpenProviders={() => requestOpenSettings(PROVIDERS_TAB)}
                    onChooseModel={
                      inputBarAgent ? () => navigate(agentPath(inputBarAgent.id, "overview")) : undefined
                    }
                    chooseModelLabel="Agent's model"
                  />
                ) : null}
                <AnimatePresence initial={false}>
                  {recap.current ? <RecapCard key="recap" recap={recap.current} onClose={recap.close} /> : null}
                </AnimatePresence>
                <ComposerTaskNotices
                  queuedMessages={queuedMessages}
                  onCancelQueued={(messageId) => void handleCancelQueuedMessage(messageId)}
                  onSendNow={isCurrentConversationBusy ? handleStopStreaming : undefined}
                  onReview={reviewApprovals}
                />
              </>
            }
            sendBlockedReason={runBlockedReason}
            dictationUnavailableReason={voiceOff}
            voiceUnavailableReason={voiceOff}
            isImageFile={composer.isImageFile}
            getImageUrl={composer.getImageUrl}
            handleImageClick={handleImageClick}
            removeAttachment={composer.removeAttachment}
            handleFileUpload={composer.handleFileUpload}
            fileInputRef={composer.fileInputRef}
            textareaRef={composer.textareaRef}
            containerRef={composer.composerContainerRef}
            textareaMaxHeight={composer.textareaMaxHeight}
            onDictationSubmit={composer.submitDictation}
            onDictationStatusChange={composer.handleDictationStatusChange}
            dictationStatus={composer.dictationStatus}
            dictationRequestSignal={composer.dictationRequestSignal}
            dictationCancelSignal={composer.dictationCancelSignal}
            onVoiceMode={triggerVoiceMode}
            voiceStatus={voiceSession.status}
            voiceMuted={voiceSession.muted}
            onCloseVoiceMode={voiceSession.close}
            onToggleVoiceMute={voiceSession.toggleMute}
            onVoiceTextSubmit={voiceSession.sendText}

            // UI deps
            Tooltip={Tooltip}
            TooltipTrigger={TooltipTrigger}
            TooltipContent={TooltipContent}
            toast={toast}
            currentAgent={inputBarAgent ?? undefined}
            agentMode={commandModes.composerMode}
            commandModes={commandModes.toggles}
            onOpenPlugins={openPlugins}
            connectorSwitches={connectorSwitches}
            onManageConnectors={openPlugins}
            Textarea={Textarea}
            hitlTakeover={
              activeHitlInterrupt && activeConversationRun && activeHitlIsQuestion ? (
                // The agent's clarifying questions: answered (or skipped) through
                // the same resume, the answers riding in `value`.
                <AskUserTakeover
                  key={activeHitlInterrupt.id}
                  interrupt={{
                    interruptId: activeHitlInterrupt.id,
                    threadId: activeHitlInterrupt.threadId,
                    content: activeHitlInterrupt.content,
                  }}
                  agentName={askingAgentName}
                  onResolve={(resolution) =>
                    resumeInferenceRunHandler(activeConversationRun.id, {
                      interruptId: activeHitlInterrupt.id,
                      threadId: activeHitlInterrupt.threadId,
                      ...resolution,
                    })
                  }
                />
              ) : activeHitlInterrupt && activeConversationRun ? (
                <HitlInputTakeover
                  interrupt={{
                    interruptId: activeHitlInterrupt.id,
                    threadId: activeHitlInterrupt.threadId,
                    content: activeHitlInterrupt.content,
                  }}
                  pendingCount={pendingRunInterrupts.length}
                  autopilot={approvalMode.mode === "autopilot"}
                  originOf={mcpToolOrigin}
                  onResolve={(decisions) =>
                    resumeInferenceRunHandler(activeConversationRun.id, {
                      interruptId: activeHitlInterrupt.id,
                      threadId: activeHitlInterrupt.threadId,
                      ...approvalResumeFields(decisions),
                    })
                  }
                  onAllowForChat={(decisions) =>
                    resumeInferenceRunHandler(activeConversationRun.id, {
                      interruptId: activeHitlInterrupt.id,
                      threadId: activeHitlInterrupt.threadId,
                      allowForChat: true,
                      ...approvalResumeFields(decisions),
                    })
                  }
                />
              ) : null
            }
            starterSuggestions={canShowStarterSuggestions ? starterSuggestions : []}
            onStarterSuggestionSelect={handleStarterSuggestionSelect}
          />

          {/* The card's foot: the disclaimer on the new chat (the composer is
            lifted) and in voice mode. Inside a conversation the composer's own
            row of controls is the last one, and only its margin is left. */}
          {composer.isMessagesEmpty || voiceSession.isActive ? (
            <ChatDisclaimer className={showsAvatar ? "avatar-disclaimer" : undefined} />
          ) : (
            <div aria-hidden className="shrink-0 pb-[max(0.625rem,env(safe-area-inset-bottom))]" />
          )}
        </div>

        {loadingConversation && (
          <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-slate-950/35 backdrop-blur-md transition-opacity duration-200 animate-fade-in">
            <Loader size={36} className="text-white/90" />
          </div>
        )}
      </CanvasDock>
    </RemoteImageSaverContext.Provider>
    </McpToolOriginContext.Provider>
    </SpeechOffContext.Provider>
    </RunBlockContext.Provider>
    </SpeechCapabilityContext.Provider>
    </CanvasOpenerContext.Provider>
  );
}
