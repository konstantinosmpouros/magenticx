import { lazy, Suspense, useState } from "react";
import { Toaster } from "@/shared/ui/sonner";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Routes, Route } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { UiDirectionProvider } from "@/shared/ui/ui-direction-provider";
import { THEME_ATTRIBUTE_VALUES, THEME_IDS, migrateStoredTheme } from "@/styles/theme/themes";
import { ThemeModeSync } from "@/shared/ui/theme-mode-sync";
import { WorkspaceShell } from "./app/WorkspaceShell";
import { WelcomeOverlay } from "./app/WelcomeOverlay";
import ChatView from "./pages/ChatView";
import LegacyTasksRedirect from "./pages/LegacyTasksRedirect";
import SettingsLink from "./pages/SettingsLink";
import {
  loadAgentBuilderPage,
  loadAgentPage,
  loadAgentsGallery,
  loadAgentsView,
  loadArtifactsView,
  loadAutomationsView,
  loadLogin,
  loadNotFound,
  loadPluginsView,
  loadPrivacyPolicy,
  loadScheduleView,
  loadCookiePolicy,
  loadDeleteAccount,
  loadSharedConversationPage,
  loadTermsAndConditions,
  loadWorkflowBuilderView,
  loadWorkflowView,
} from "./app/routeLoaders";
import { PageFallback } from "@/shared/ui/page-fallback";
import { CookieConsentBanner } from "@/shared/ui/cookie-consent-banner";
import { SETTINGS_ROUTE } from "@/shared/lib/appLinks";
import { hasCookieConsent } from "@/shared/lib/cookieConsentStorage";
import { AUTOMATIONS_PATH, LEGACY_TASKS_PATH, SCHEDULES_PATH } from "@/features/automations/lib/routes";
import { WORKFLOWS_PATH } from "@/features/workflows/lib/routes";
import { ARTIFACTS_PATH } from "@/features/artifacts/lib/routes";
import { MCP_SERVER_ROUTE, PLUGINS_PATH, SKILL_ROUTE } from "@/features/plugins/lib/routes";

// Defaults (plan 45, Phase 5): data stays fresh for 30 s, so a remount within
// that window paints from the cache without a request; no refetch on every
// window focus (the app's own events and polls say when data changed); one
// retry, not three, so a failure surfaces in seconds. Queries that must always
// re-read on mount (the canvas's latest document) set `staleTime: 0` themselves.
// Every key carries the user id, and the cache is cleared on logout and on an
// account switch (useChatWorkspace).
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
  },
});

// Every page but the chat is its own chunk (plan 45): the first download
// carries only what the chat needs. The shell warms these chunks once the
// browser is idle, so the Suspense fallbacks rarely show.
const AutomationsView = lazy(loadAutomationsView);
const ScheduleView = lazy(loadScheduleView);
const ArtifactsView = lazy(loadArtifactsView);
const PluginsView = lazy(loadPluginsView);
const WorkflowView = lazy(loadWorkflowView);
const WorkflowBuilderView = lazy(loadWorkflowBuilderView);
const AgentsView = lazy(loadAgentsView);
const AgentsGallery = lazy(loadAgentsGallery);
const AgentPage = lazy(loadAgentPage);
const AgentBuilderPage = lazy(loadAgentBuilderPage);
const Login = lazy(loadLogin);
const SharedConversationPage = lazy(loadSharedConversationPage);
const TermsAndConditions = lazy(loadTermsAndConditions);
const PrivacyPolicy = lazy(loadPrivacyPolicy);
const CookiePolicy = lazy(loadCookiePolicy);
const DeleteAccount = lazy(loadDeleteAccount);
const NotFound = lazy(loadNotFound);

// The stored theme as an explicit choice (theme-init.js has normally done this
// before paint): a missing or "system" value becomes Daylight or Obsidian from
// the device's preference, once. Also next-themes' default, for blocked storage.
const initialTheme = migrateStoredTheme();

const App = () => {
  const [consented, setConsented] = useState(() => hasCookieConsent());

  return (
    <QueryClientProvider client={queryClient}>
      {/* Themes are defined in src/styles/theme: `data-theme` picks one (the
          legacy "light"/"dark" map to Daylight and Obsidian (and "midnight", the dark theme Obsidian replaced, to Obsidian); there is no
          System option), and ThemeModeSync adds the `dark` class for the dark ones. */}
      <ThemeProvider
        attribute="data-theme"
        themes={THEME_IDS}
        value={THEME_ATTRIBUTE_VALUES}
        defaultTheme={initialTheme}
        enableSystem={false}
        enableColorScheme={false}
        disableTransitionOnChange={true}
        storageKey="theme"
      >
        <ThemeModeSync />
        {/* Radix menus, sliders and tabs follow the interface language's direction (plan 54). */}
        <UiDirectionProvider>
        <TooltipProvider>
          <Toaster />
          {/* Login, Share, the legal pages and Not found wait here for their
              chunk; the shell's pages wait inside the shell (WorkspaceShell),
              so the sidebar stays up while one loads. */}
          <Suspense fallback={<PageFallback />}>
            {consented ? (
              <Routes>
                {/* Layout route: WorkspaceShell is the persistent shell (sidebar,
                  providers, modals) and never unmounts across these children.
                  The URL is the single source of truth for which view renders
                  in the shell's <Outlet/>. */}
                <Route element={<WorkspaceShell />}>
                  <Route path="/" element={<ChatView />} />
                  <Route path="/c/:conversationId" element={<ChatView />} />
                  <Route path={AUTOMATIONS_PATH} element={<AutomationsView />} />
                  <Route path={`${SCHEDULES_PATH}/:scheduleId`} element={<ScheduleView />} />
                  {/* Every file of the user's, across conversations (plan 44). */}
                  <Route path={ARTIFACTS_PATH} element={<ArtifactsView />} />
                  {/* Your library — Skills and MCP servers (plan 39), and one server's page (plan 51). */}
                  <Route path={PLUGINS_PATH} element={<PluginsView />} />
                  <Route path={MCP_SERVER_ROUTE} element={<PluginsView />} />
                  <Route path={SKILL_ROUTE} element={<PluginsView />} />
                  {/* A link to a Settings page: the panel, over the chat. */}
                  <Route path={SETTINGS_ROUTE} element={<SettingsLink />} />
                  {/* The old Schedules URL, for one release: query kept. */}
                  <Route path={LEGACY_TASKS_PATH} element={<LegacyTasksRedirect />} />
                  {/* The workflow builder (plan 38, step 3): a new workflow, or one being edited. */}
                  <Route path={`${WORKFLOWS_PATH}/new`} element={<WorkflowBuilderView />} />
                  <Route
                    path={`${WORKFLOWS_PATH}/:workflowId/edit`}
                    element={<WorkflowBuilderView />}
                  />
                  {/* A workflow (its latest run), or one of its runs (plan 38). */}
                  <Route path={`${WORKFLOWS_PATH}/:workflowId`} element={<WorkflowView />} />
                  <Route
                    path={`${WORKFLOWS_PATH}/:workflowId/runs/:runId`}
                    element={<WorkflowView />}
                  />
                  {/* The Agents section: AgentsView is its own layout (the page
                    over the chat); the four pages render in its outlet. */}
                  <Route path="/agents" element={<AgentsView />}>
                    <Route index element={<AgentsGallery />} />
                    <Route path="new" element={<AgentBuilderPage mode="create" />} />
                    <Route path=":agentId" element={<AgentPage />} />
                    <Route path=":agentId/edit" element={<AgentBuilderPage mode="edit" />} />
                  </Route>
                </Route>
                <Route path="/login" element={<Login />} />
                <Route path="/share/:token" element={<SharedConversationPage />} />
                <Route path="/terms" element={<TermsAndConditions />} />
                <Route path="/privacy" element={<PrivacyPolicy />} />
                <Route path="/cookies" element={<CookiePolicy />} />
                <Route path="/delete-account" element={<DeleteAccount />} />
                {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
                <Route path="*" element={<NotFound />} />
              </Routes>
            ) : (
              <Routes>
                <Route path="/terms" element={<TermsAndConditions />} />
                <Route path="/privacy" element={<PrivacyPolicy />} />
                <Route path="/cookies" element={<CookiePolicy />} />
                <Route path="/delete-account" element={<DeleteAccount />} />
                <Route
                  path="*"
                  element={
                    <div className="flex h-screen flex-col overflow-hidden">
                      <div className="relative min-h-0 flex-1 overflow-hidden">
                        <div className="pointer-events-none select-none" aria-hidden="true">
                          <Login decorative />
                        </div>
                        <div className="absolute inset-0 bg-background/50 backdrop-blur-[3px]" />
                      </div>
                      <CookieConsentBanner onAccept={() => setConsented(true)} />
                    </div>
                  }
                />
              </Routes>
            )}
          </Suspense>
          {/* The first-visit story (plan 49), above the routes so it lives through
              the move from the sign-in page into the chat (WelcomeOverlay). */}
          {consented ? <WelcomeOverlay /> : null}
        </TooltipProvider>
        </UiDirectionProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

export default App;
