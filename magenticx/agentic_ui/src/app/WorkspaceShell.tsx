import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useLocation, useOutlet } from "react-router-dom";

import { useChatWorkspace, type ChatWorkspaceOptions } from "@/app/useChatWorkspace";
import { useIncognitoCard } from "@/app/useIncognitoCard";
import { ChatWorkspaceProvider } from "@/app/workspaceContext";

import SwitchingAccounts from "@/features/auth/components/SwitchingAccounts";
import AccountLimitDialog from "@/features/auth/components/AccountLimitDialog";
import ChatSidebar from "@/features/chat/components/ChatSidebar";
import { useSidebarInteractionEffect } from "@/features/chat/hooks/useChatEffects";
import { useChatKeyboardShortcuts } from "@/features/chat/hooks/useKeyboardShortcuts";
import { BackgroundTasksContext, HitlProvider } from "@/features/inference";
import { GetStartedCard } from "@/features/onboarding/components/GetStartedCard";
import { useLessonRun } from "@/features/onboarding/hooks/useLessonRun";
import ProblemReportDialog from "@/features/reporting/components/ProblemReportDialog";
import ReportConversationDialog from "@/features/reporting/components/ReportPanel";
import SearchPanel from "@/features/search/components/SearchPanel";
import EditProfileDialog from "@/features/settings/components/EditProfileDialog";
import HelpPanel from "@/features/settings/components/HelpPanel";
import { PendingDeletionScreen } from "@/features/settings/components/PendingDeletionScreen";
import ShortcutsPanel from "@/features/settings/components/ShortcutsPanel";
import LanguageDialog from "@/features/settings/components/LanguageDialog";
import { useUiLanguageSync } from "@/shared/hooks/useUiLanguageSync";
import ShareConversationDialog from "@/features/sharing/components/SharePanel";

import { AGENTS_PATH, isAgentsPath } from "@/features/agents/lib/routes";
import { ScheduleDialogs } from "@/features/automations/components/ScheduleDialogs";
import {
  AUTOMATIONS_PATH,
  isAutomationsPath,
  isSchedulePath,
  scheduleIdFromPath,
  schedulePath,
} from "@/features/automations/lib/routes";
import { ARTIFACTS_PATH, isArtifactsPath } from "@/features/artifacts/lib/routes";
import { PLUGINS_PATH, isPluginsPath } from "@/features/plugins/lib/routes";
import { isWorkflowsPath, workflowIdFromPath, workflowPath } from "@/features/workflows/lib/routes";

import ChatView from "@/pages/ChatView";
import {
  loadAttachmentPreviewPanel,
  loadLessonTour,
  loadProfilePanel,
  loadTourLayer,
  prefetchRouteChunks,
} from "@/app/routeLoaders";
import { PageFallback } from "@/shared/ui/page-fallback";
import { ImageLightbox } from "@/shared/ui/ImageLightbox";

import { OPEN_SETTINGS_EVENT, type OpenSettingsDetail } from "@/shared/lib/consts";
import { CitationSourcesContext } from "@/shared/lib/citations-context";
import { guarded } from "@/shared/lib/leaveGuard";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";
import { useStableHandlers } from "@/shared/hooks/useStableHandlers";
import type { ConversationSummary, ScheduledTask } from "@/shared/lib/types";
import { Loader } from "@/shared/ui/shadcn-io/loader";
import { SidebarProvider, SidebarInset } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

type WorkspaceShellProps = ChatWorkspaceOptions & { children?: ReactNode };

/** How long the leaving view stays for the swap: the chat holds under the
 *  Automations or Agents page until it has fully faded in (their PAGE). */
const ROUTE_SWAP_HOLD_S = 0.42;

// Settings is the largest panel (usage charts, skills, agents) and most visits
// never open it, so it is its own chunk (plan 45), mounted on first open.
const ProfilePanel = lazy(loadProfilePanel);
// The file preview (PDF, Word, CSV, code with highlighting) likewise: its own
// chunk, mounted the first time a file is previewed.
const AttachmentPreviewPanel = lazy(loadAttachmentPreviewPanel);
// The first-visit tour (plan 49): its own chunk, mounted only while it runs.
const TourLayer = lazy(loadTourLayer);
// A Get started lesson's tour: its own chunk, mounted only while one runs.
const LessonTour = lazy(loadLessonTour);

/**
 * The persistent workspace shell — sidebar, search, profile/dialog modals, and
 * the chrome around the routed views. Builds the workspace once via
 * useChatWorkspace and provides it; renders `children` (the direct
 * shared-conversation path) or `<Outlet/>` (the layout-route children
 * ChatView/AutomationsView/AgentsView) in the content slot.
 */
export function WorkspaceShell({ children, ...props }: WorkspaceShellProps = {}) {
  const ws = useChatWorkspace(props);
  // Mounted from the first time Settings opens, then kept, so its close
  // animation and tab state behave exactly as when it was always mounted.
  const [profilePanelMounted, setProfilePanelMounted] = useState(false);
  if (ws.settingsPanels.showUserProfile && !profilePanelMounted) setProfilePanelMounted(true);
  const [filePreviewMounted, setFilePreviewMounted] = useState(false);
  if (ws.attachmentPreview.selectedFilePreview && !filePreviewMounted) setFilePreviewMounted(true);
  // The bundle reaches the route views through ChatWorkspaceProvider at the
  // content slot below. It used to be published into the Zustand store here,
  // during render — zustand notifies synchronously, so that force-updated
  // ChatView/AutomationsView from inside this component's render pass (React's
  // "Cannot update a component while rendering a different component"), and the
  // deferred re-render cost a second commit on every keystroke.
  const {
    authResolved,
    isLoggedIn,
    userId,
    sidebarOpen,
    handleSidebarOpenChange,
    canTogglePrivateMode,
    handleOpenSearch,
    prefetchConversation,
    composer,
    triggerVoiceMode,
    openAgentPicker,
    handleTogglePrivateMode,
    openProfilePanel,
    closeProfilePanel,
    openShortcutsPanel,
    handleNewChat,
    dismissActiveUi,
    conversations,
    conversationGroups,
    handleConversationSelect,
    handleDeleteConversation,
    handleRenameConversation,
    handleArchiveConversation,
    handleToggleConversationPin,
    handleToggleConversationUnread,
    groupHandlers,
    handleReportConversationFromSidebar,
    handleLoadMoreConversations,
    handleTitleClick,
    navigate,
    automations,
    scheduleActions,
    workflows,
    mySkills,
    userProfile,
    settingsPanels,
    attachmentPreview,
    overlayMenus,
    sharePanel,
    reportPanel,
    convIsLoadingMore,
    conversationsLoading,
    convHasMore,
    convLoadedTo,
    isSearchOpen,
    searchQuery,
    searchResults,
    defaultSearchResults,
    searchLoading,
    searchError,
    setSearchQuery,
    closeSearchPanel,
    handleSearchResultSelect,
    resumeInferenceRunHandler,
    backgroundTasksContext,
    citationSources,
    isDecisionInFlight,
    activeProfileTab,
    handleSetActiveProfileTab,
    handleLogout,
    resolvedPreferences,
    handleOpenArchivedConversation,
    handleUnarchiveConversation,
    handleOpenSharedConversation,
    handleRevokeSharedConversation,
    handleToggleSuggestionsEnabled,
    handleToggleShowMessageTokenUsage,
    handleToggleSearchPastConvs,
    handleToggleUseMemory,
    handleSelectPersonality,
    handleSaveCustomInstructions,
    handleSelectVoiceModeVoice,
    isSavingPreferences,
    closeReportDialog,
    accountSwitching,
    handleSubmitConversationReport,
    handleShareModeChange,
    handleShareExpiresAtChange,
    closeShareDialog,
    copyShareDialogUrl,
    handleCreateShareLink,
    handleDownloadSharePdf,
    handleFileDownload,
    handleCloseImagePreview,
  } = ws;

  // Store-backed, read directly rather than through the bundle.
  const agents = useWorkspaceStore((s) => s.agents);
  const schedules = useWorkspaceStore((s) => s.scheduledTasks) ?? undefined;
  const currentConversation = useWorkspaceStore((s) => s.currentConversation);
  const pendingDeletion = useWorkspaceStore((s) => s.pendingDeletion);
  // A private chat (open, or being written) turns the card incognito — on the
  // chat routes only: the private flag can outlive a visit to a page.
  const isPrivateMode = useWorkspaceStore((s) => s.isPrivateMode);
  // The welcome's tour runs over the workspace once the story's pet has landed.
  const touring = useWelcomeStore((s) => s.phase === "tour");
  // The Get started checklist (features/onboarding): the row at the
  // sidebar's foot and the lesson it started. Its done-detection reads lists
  // the shell already polls. Once every lesson is done or skipped it is gone
  // for good: there is no way to bring it back.
  const lessonRunning = useLessonRun((s) => s.run !== null);
  const sidebarWorkflows = workflows.workflows;
  const getStartedSignals = useMemo(
    () => ({
      hasAutomation: automations.items.length > 0 || sidebarWorkflows.length > 0,
      hasSkill: mySkills.length > 0,
    }),
    [automations.items.length, sidebarWorkflows.length, mySkills.length],
  );
  const { pathname } = useLocation();
  const outlet = useOutlet();
  const isAutomationsPage = isAutomationsPath(pathname);
  const isSchedulePage = isSchedulePath(pathname);
  const isAgentsPage = isAgentsPath(pathname);
  const isWorkflowsPage = isWorkflowsPath(pathname);
  const isArtifactsPage = isArtifactsPath(pathname);
  const isPluginsPage = isPluginsPath(pathname);
  // Any page over the chat: no incognito card, no context meter.
  const isOverChatPage =
    isAutomationsPage || isSchedulePage || isAgentsPage || isWorkflowsPage || isArtifactsPage || isPluginsPage;
  const activeWorkflowId = isWorkflowsPage ? workflowIdFromPath(pathname) : null;
  const activeScheduleId = scheduleIdFromPath(pathname) ?? currentConversation?.scheduledTaskId ?? null;
  const incognitoClass = useIncognitoCard(isPrivateMode && !isOverChatPage);
  // The route view's surface: the chat, or one of the pages over it. Moving
  // within a surface (chat to chat, agent to agent) never remounts it.
  const surfaceKey = isAutomationsPage
    ? "automations"
    : isSchedulePage
      ? "schedule"
      : isAgentsPage
        ? "agents"
        : isWorkflowsPage
          ? "workflows"
          : isArtifactsPage
            ? "artifacts"
            : isPluginsPage
              ? "plugins"
              : "chat";
  // Once someone is signed in, warm the other pages' chunks while the browser
  // is idle, so opening Agents or Settings later doesn't wait on the network.
  const signedIn = authResolved && isLoggedIn && Boolean(userId);
  useEffect(() => (signedIn ? prefetchRouteChunks() : undefined), [signedIn]);
  // The account's interface language follows the user to this device (plan 54).
  useUiLanguageSync(signedIn ? userId : null);

  // "Open Settings on this section" from deep inside a feature (a model
  // picker's empty state, the composer's provider banner): features may not
  // import the shell, so they raise the event and the shell opens the panel.
  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      event.preventDefault(); // taken: `requestOpenSettings` answers true
      const tab = (event as CustomEvent<OpenSettingsDetail>).detail?.tab;
      openProfilePanel(typeof tab === "string" && tab ? tab : undefined);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
  }, [openProfilePanel]);

  // One object while its two callbacks are unchanged: an inline value gave every
  // approval and tool row in every message a new context on each token, which
  // re-rendered them despite their memo (plan 45).
  // The sidebar is memoized (plan 45). Its callbacks are rebuilt on every render
  // of the shell (guarded(), inline arrows, the workspace's handler factories),
  // so it gets stable stand-ins that always call the current one; the context
  // meter, a render prop drawn from live data, is memoized on that data instead.
  const sidebarHandlers = useStableHandlers({
    onSelectAccount: accountSwitching.onSelectAccount,
    onAddAccount: accountSwitching.onAddAccount,
    onLogoutAccount: accountSwitching.onLogoutAccount,
    onLogoutAllAccounts: accountSwitching.onLogoutAllAccounts,
    onSelectConversation: guarded(handleConversationSelect),
    // Hover/focus intent on a row warms its detail (plan 45); debounced inside.
    onPrefetchConversation: prefetchConversation,
    onDeleteConversation: handleDeleteConversation,
    onRenameConversation: handleRenameConversation,
    onArchiveConversation: handleArchiveConversation,
    onTogglePinConversation: (conversation: ConversationSummary) =>
      void handleToggleConversationPin(conversation),
    onToggleUnreadConversation: (conversation: ConversationSummary) =>
      void handleToggleConversationUnread(conversation),
    onCreateGroup: groupHandlers.handleCreateGroup,
    onRenameGroup: groupHandlers.handleRenameGroup,
    onDeleteGroup: groupHandlers.handleDeleteGroup,
    onOrderGroups: groupHandlers.handleOrderGroups,
    onMoveConversationToGroup: groupHandlers.handleMoveConversationToGroup,
    onMoveWorkflowToGroup: groupHandlers.handleMoveWorkflowToGroup,
    onReportConversation: handleReportConversationFromSidebar,
    onLoadMore: handleLoadMoreConversations,
    onTitleClick: guarded(handleTitleClick),
    onNewChat: guarded(handleNewChat),
    onOpenSearch: handleOpenSearch,
    onOpenAutomations: guarded(() => navigate(AUTOMATIONS_PATH)),
    onOpenAgents: guarded(() => navigate(AGENTS_PATH)),
    onOpenArtifacts: guarded(() => navigate(ARTIFACTS_PATH)),
    onOpenPlugins: guarded(() => navigate(PLUGINS_PATH)),
    onOpenWorkflow: guarded((workflowId: string) => navigate(workflowPath(workflowId))),
    onOpenSettings: (tab?: string) => openProfilePanel(tab),
    onEditProfile: settingsPanels.openEditProfile,
    onOpenShortcuts: openShortcutsPanel,
    onOpenHelp: settingsPanels.openHelpPanel,
    onReportProblem: settingsPanels.openProblemReport,
    onOpenLanguage: settingsPanels.openLanguageDialog,
    onLogout: handleLogout,
    onFloatingUiStateChange: overlayMenus.setIsSidebarFloatingUiOpen,
  });
  const stableScheduleActions = useStableHandlers({
    ...scheduleActions.actions,
    // Its latest chat; before there is one, its own page.
    open: guarded((task: ScheduledTask) =>
      navigate(task.lastRunConversationId ? `/c/${task.lastRunConversationId}` : schedulePath(task.id)),
    ),
  });
  // One object too, or the memoized sidebar renders on every render of the shell.
  const sidebarScheduleActions = useRef(stableScheduleActions).current;
  const hitlValue = useMemo(
    () => ({ resumeRun: resumeInferenceRunHandler, isDecisionInFlight }),
    [resumeInferenceRunHandler, isDecisionInFlight],
  );

  // Main Chat Interface
  if (!authResolved) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-background">
        <Loader />
      </div>
    );
  }
  if (!isLoggedIn || !userId) {
    return null;
  }
  // The account awaits deletion (plan 32): its session is frozen, so render only
  // the pending screen — no workspace is mounted, and nothing in it can call out.
  if (pendingDeletion) {
    return (
      <PendingDeletionScreen userId={userId} pending={pendingDeletion} onLogout={handleLogout} />
    );
  }
  // Swapping the active account: render ONLY the interstitial. Returning here
  // unmounts the entire workspace tree, which is the real safety mechanism —
  // with nothing mounted, a late response from the account being left has
  // nowhere to land and cannot be painted under the new identity.
  const { accountSwitch } = accountSwitching;
  if (accountSwitch?.active) {
    return (
      <SwitchingAccounts
        detail={accountSwitch.detail}
        error={accountSwitch.error}
        onRetry={accountSwitch.error ? () => navigate("/login", { replace: true }) : undefined}
      />
    );
  }
  return (
    // Main chat interface: the sidebar sits on a tinted frame, and the
    // conversation area floats beside it as a rounded card (full-bleed on mobile).
    <div className="min-h-svh max-h-svh bg-[var(--app-frame)]">
      <SidebarProvider
        className="min-h-svh"
        open={sidebarOpen}
        onOpenChange={handleSidebarOpenChange}
        enableKeyboardShortcut={false}
        keyboardShortcutsHook={useChatKeyboardShortcuts}
        chatKeyboardShortcuts={{
          canTogglePrivateMode,
          openSearch: handleOpenSearch,
          focusComposer: composer.focusComposer,
          openAttachments: composer.openAttachments,
          canOpenAttachments: composer.canOpenAttachments,
          startDictation: composer.startDictation,
          triggerVoiceMode,
          openAgentPicker,
          togglePrivateMode: handleTogglePrivateMode,
          openProfilePanel,
          openShortcutsPanel,
          startNewChat: handleNewChat,
          dismissActiveUi,
        }}
      >
        <ChatSidebar
          accounts={accountSwitching.accounts}
          canAddAccount={accountSwitching.accountsMeta.canAddAccount}
          maxAccounts={accountSwitching.accountsMeta.maxAccounts}
          busyAccountId={accountSwitching.busyAccountId}
          onSelectAccount={sidebarHandlers.onSelectAccount}
          onAddAccount={sidebarHandlers.onAddAccount}
          onLogoutAccount={sidebarHandlers.onLogoutAccount}
          onLogoutAllAccounts={sidebarHandlers.onLogoutAllAccounts}
          conversations={conversations}
          currentConversationId={currentConversation?.id || null}
          // The sidebar's ways off the page ask a page with unsaved work
          // first (the agent builder); everything else goes straight through.
          onSelectConversation={sidebarHandlers.onSelectConversation}
          onPrefetchConversation={sidebarHandlers.onPrefetchConversation}
          onDeleteConversation={sidebarHandlers.onDeleteConversation}
          onRenameConversation={sidebarHandlers.onRenameConversation}
          onArchiveConversation={sidebarHandlers.onArchiveConversation}
          onTogglePinConversation={sidebarHandlers.onTogglePinConversation}
          onToggleUnreadConversation={sidebarHandlers.onToggleUnreadConversation}
          onReportConversation={sidebarHandlers.onReportConversation}
          groups={conversationGroups}
          onCreateGroup={sidebarHandlers.onCreateGroup}
          onRenameGroup={sidebarHandlers.onRenameGroup}
          onDeleteGroup={sidebarHandlers.onDeleteGroup}
          onOrderGroups={sidebarHandlers.onOrderGroups}
          onMoveConversationToGroup={sidebarHandlers.onMoveConversationToGroup}
          onMoveWorkflowToGroup={sidebarHandlers.onMoveWorkflowToGroup}
          onLoadMore={sidebarHandlers.onLoadMore}
          onTitleClick={sidebarHandlers.onTitleClick}
          onNewChat={sidebarHandlers.onNewChat}
          onOpenSearch={sidebarHandlers.onOpenSearch}
          onOpenAutomations={sidebarHandlers.onOpenAutomations}
          automationsRunningCount={automations.runningCount}
          onOpenAgents={sidebarHandlers.onOpenAgents}
          onOpenArtifacts={sidebarHandlers.onOpenArtifacts}
          onOpenPlugins={sidebarHandlers.onOpenPlugins}
          activePage={
            isAgentsPage
              ? "agents"
              : isAutomationsPage
                ? "automations"
                : isArtifactsPage
                  ? "artifacts"
                  : isPluginsPage
                    ? "plugins"
                    : null
          }
          workflows={sidebarWorkflows}
          activeWorkflowId={activeWorkflowId}
          onOpenWorkflow={sidebarHandlers.onOpenWorkflow}
          schedules={schedules}
          activeScheduleId={activeScheduleId}
          scheduleActions={sidebarScheduleActions}
          onOpenSettings={sidebarHandlers.onOpenSettings}
          onEditProfile={sidebarHandlers.onEditProfile}
          onOpenShortcuts={sidebarHandlers.onOpenShortcuts}
          onOpenHelp={sidebarHandlers.onOpenHelp}
          onReportProblem={sidebarHandlers.onReportProblem}
          onOpenLanguage={sidebarHandlers.onOpenLanguage}
          onLogout={sidebarHandlers.onLogout}
          userProfile={userProfile}
          getStarted={<GetStartedCard signals={getStartedSignals} />}
          dismissFloatingUiSignal={overlayMenus.sidebarDismissFloatingUiSignal}
          onFloatingUiStateChange={sidebarHandlers.onFloatingUiStateChange}
          isLoadingMore={convIsLoadingMore}
          isInitialLoading={conversationsLoading}
          hasMore={convHasMore}
          loadedTo={convLoadedTo}
          sidebarInteractionHook={useSidebarInteractionEffect}
        />
        <SearchPanel
          open={isSearchOpen}
          query={searchQuery}
          results={searchResults}
          defaultResults={defaultSearchResults}
          loading={searchLoading}
          error={searchError}
          onQueryChange={setSearchQuery}
          onClose={closeSearchPanel}
          onSelectResult={guarded(handleSearchResultSelect)}
        />
        <SidebarInset
          data-testid="chat-card"
          className={`overflow-hidden bg-background md:my-3 md:mr-3 md:h-[calc(100svh-1.5rem)] md:rounded-[1.75rem] md:border md:border-border/60 md:shadow-[0_12px_40px_-16px_rgba(0,0,0,0.35)] ${incognitoClass}`}
        >
          {/* The incognito card's breathing edge light (styles/private.css). */}
          <div aria-hidden="true" className="private-card-glow" />
          <TooltipProvider>
            <HitlProvider value={hitlValue}>
              {/* The open conversation's background task tree (plan 41). */}
              <BackgroundTasksContext.Provider value={backgroundTasksContext}>
                {/* The sources the answers' citation pills resolve against (plan 42). */}
                <CitationSourcesContext.Provider value={citationSources}>
                  {/* Fills the card on desktop (md:h-full) and on mobile the screen as it
                  is now: without the browser's bar when it goes away, and above the
                  keyboard (`interactive-widget` in index.html);
                  the overlays mounted here stay inside the card's rounded edge.
                  No entrance animation: the shell mounts on every page load, so
                  a fade-and-rise here replayed on each refresh as a washed-out
                  page sliding up into place. */}
                  <div className="relative flex h-dvh flex-col overflow-hidden md:h-full">
                    {/* The routed view: ChatView ("/", "/c/:id"), AutomationsView ("/automations")
                  or AgentsView ("/agents…"), or `children` for StandaloneWorkspace
                  (shared conversation). */}
                    <ChatWorkspaceProvider value={ws}>
                      {children ?? (
                        // Chat <-> Automations <-> Agents: the view that leaves stays
                        // mounted for its exit (the page's own; the chat simply holds
                        // under a page sliding in), keyed by surface so moving between
                        // chats, or between Agents pages, never remounts. `contents`:
                        // the wrapper adds no box.
                        <AnimatePresence initial={false}>
                          <motion.div
                            key={surfaceKey}
                            className="contents"
                            exit={{ opacity: 1, transition: { duration: ROUTE_SWAP_HOLD_S } }}
                          >
                            {/* A page whose chunk is still downloading shows the
                            fallback over the chat; the sidebar stays usable. */}
                            <Suspense fallback={<PageFallback overlay />}>{outlet}</Suspense>
                          </motion.div>
                        </AnimatePresence>
                      )}
                    </ChatWorkspaceProvider>

                    <AccountLimitDialog
                      open={accountSwitching.accountLimitOpen}
                      accounts={accountSwitching.accounts}
                      submitting={Boolean(accountSwitching.busyAccountId)}
                      onCancel={() => accountSwitching.setAccountLimitOpen(false)}
                      onConfirm={(account) => void accountSwitching.onConfirmAccountLimit(account)}
                    />

                    {/* Over whatever page a schedule is edited or deleted from. */}
                    <ScheduleDialogs agents={agents} {...scheduleActions.dialogs} />

                    {/* User Profile Modal — its own chunk, mounted on first open */}
                    {profilePanelMounted && (
                      <Suspense fallback={null}>
                        <ProfilePanel
                          open={settingsPanels.showUserProfile}
                          onClose={closeProfilePanel}
                          activeTab={activeProfileTab}
                          setActiveTab={handleSetActiveProfileTab}
                          onLogout={handleLogout}
                          user={userProfile}
                          onManageAgents={() => {
                            closeProfilePanel();
                            navigate(AGENTS_PATH);
                          }}
                          agents={agents}
                          userPreferences={resolvedPreferences}
                          onSelectArchivedConversation={handleOpenArchivedConversation}
                          onUnarchiveConversation={(conversation) => handleUnarchiveConversation(conversation.id)}
                          onSelectSharedConversation={handleOpenSharedConversation}
                          onRevokeSharedConversation={handleRevokeSharedConversation}
                          onToggleSuggestionsEnabled={handleToggleSuggestionsEnabled}
                          onToggleMessageTokenUsage={handleToggleShowMessageTokenUsage}
                          onToggleSearchPastConvs={handleToggleSearchPastConvs}
                          onToggleUseMemory={handleToggleUseMemory}
                          onSelectPersonality={handleSelectPersonality}
                          onSaveCustomInstructions={handleSaveCustomInstructions}
                          onSelectVoiceModeVoice={handleSelectVoiceModeVoice}
                          preferencesSaving={isSavingPreferences}
                          conversationId={currentConversation?.id ?? null}
                          conversationTitle={currentConversation?.title ?? null}
                        />
                      </Suspense>
                    )}

                    {/* Edit profile — the small identity card from the profile menu */}
                    <EditProfileDialog
                      open={settingsPanels.showEditProfile}
                      onClose={settingsPanels.closeEditProfile}
                      user={userProfile}
                    />

                    {/* Dedicated reference panels from the profile menu's Help submenu */}
                    <ShortcutsPanel
                      open={settingsPanels.showShortcutsPanel}
                      onClose={settingsPanels.closeShortcutsPanel}
                    />
                    {/* The interface language (plan 54), from the profile menu's Language row */}
                    <LanguageDialog
                      open={settingsPanels.showLanguageDialog}
                      onClose={settingsPanels.closeLanguageDialog}
                      userId={userId}
                    />
                    <HelpPanel
                      open={settingsPanels.showHelpPanel}
                      onClose={settingsPanels.closeHelpPanel}
                      onOpenShortcuts={() => {
                        settingsPanels.closeHelpPanel();
                        openShortcutsPanel();
                      }}
                    />
                    <ProblemReportDialog
                      open={settingsPanels.showProblemReport}
                      onClose={settingsPanels.closeProblemReport}
                      userId={userId}
                    />

                    <ReportConversationDialog
                      open={reportPanel.isReportDialogOpen}
                      onClose={closeReportDialog}
                      onSubmit={handleSubmitConversationReport}
                      submitting={reportPanel.isSubmittingReport}
                      messageId={reportPanel.reportTargetMessageId}
                      messagePreview={reportPanel.reportTargetMessagePreview}
                      conversationTitle={reportPanel.reportConversationTitle}
                    />

                    <ShareConversationDialog
                      open={Boolean(sharePanel.shareTargetMessage)}
                      title={currentConversation?.title}
                      message={sharePanel.shareTargetMessage}
                      creating={sharePanel.isCreatingShareLink}
                      exportingPdf={sharePanel.isExportingSharePdf}
                      linkCreated={Boolean(sharePanel.shareDialogUrl)}
                      copied={sharePanel.isShareCopyPulse}
                      shareMode={sharePanel.shareMode}
                      forceFullConversation={sharePanel.shareForceFullConversation}
                      expiresAt={sharePanel.shareExpiresAt}
                      onShareModeChange={handleShareModeChange}
                      onExpiresAtChange={handleShareExpiresAtChange}
                      onClose={closeShareDialog}
                      onCreateLink={
                        sharePanel.shareDialogUrl ? copyShareDialogUrl : handleCreateShareLink
                      }
                      onDownloadPdf={handleDownloadSharePdf}
                    />

                    {filePreviewMounted && (
                      <Suspense fallback={null}>
                        <AttachmentPreviewPanel
                          preview={attachmentPreview.selectedFilePreview}
                          userId={userId}
                          conversationId={currentConversation?.id ?? null}
                          onClose={attachmentPreview.closeFilePreview}
                          onDownload={handleFileDownload}
                        />
                      </Suspense>
                    )}

                    <ImageLightbox
                      src={attachmentPreview.selectedImage}
                      onClose={handleCloseImagePreview}
                    />
                  </div>
                </CitationSourcesContext.Provider>
              </BackgroundTasksContext.Provider>
            </HitlProvider>
          </TooltipProvider>
        </SidebarInset>
      </SidebarProvider>
      {/* Over everything, sidebar included: the tour lights the rail too. */}
      {touring ? (
        <Suspense fallback={null}>
          <TourLayer />
        </Suspense>
      ) : lessonRunning ? (
        <Suspense fallback={null}>
          <LessonTour />
        </Suspense>
      ) : null}
    </div>
  );
}

/**
 * Full standalone workspace = the shell wrapping ChatView directly (no router
 * Outlet). Used by SharedConvPage to render a full shared conversation as a
 * single component with props. The routed app uses WorkspaceShell + <Outlet/>
 * instead.
 */
export function StandaloneWorkspace(props: ChatWorkspaceOptions = {}) {
  return (
    <WorkspaceShell {...props}>
      <ChatView />
    </WorkspaceShell>
  );
}
