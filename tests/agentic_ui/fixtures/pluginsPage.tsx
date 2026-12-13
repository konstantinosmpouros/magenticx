import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { vi } from "vitest";

import PluginsView from "@/pages/PluginsView";
import { MCP_SERVER_ROUTE, SKILL_ROUTE } from "@/features/plugins/lib/routes";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

/**
 * The Plugins page (plan 51) as the app routes it, for the UI tests: its
 * routes (`/plugins`, an MCP server's page, a skill's page), the URL in a `where` output,
 * and the browser's Back and Forward as buttons. The test file mocks
 * `@/app/workspaceContext` to read `holder.current`; this fills it with an
 * empty skill library and the given overrides.
 */

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname + location.search}</output>;
}

/** The browser's Back and Forward buttons, for a MemoryRouter. */
function BrowserButtons() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate(-1)}>
        browser back
      </button>
      <button type="button" onClick={() => navigate(1)}>
        browser forward
      </button>
    </>
  );
}

const page = (
  <>
    <PluginsView />
    <Where />
    <BrowserButtons />
  </>
);

export function renderPluginsPage(
  path: string,
  holder: { current: Record<string, unknown> },
  over: Record<string, unknown> = {},
) {
  holder.current = {
    reduceMotion: true,
    userId: "u1",
    mySkills: [],
    loadingMySkills: false,
    mySkillDetails: {},
    ensureSkillDetail: vi.fn(async () => {}),
    handleAddRemoteSkill: vi.fn(async () => true),
    handleCreateCustomSkill: vi.fn(async () => null),
    handleRemoveSkillFromPool: vi.fn(async () => {}),
    refreshMySkills: vi.fn(async () => {}),
    skillSelections: {},
    loadAgentSkills: vi.fn(async () => {}),
    isAgentSkillLoading: () => false,
    toggleUserAgentSkill: vi.fn(async () => {}),
    isSkillToggling: () => false,
    ...over,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <SidebarProvider defaultOpen>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/plugins" element={page} />
              <Route path={MCP_SERVER_ROUTE} element={page} />
              <Route path={SKILL_ROUTE} element={page} />
            </Routes>
          </MemoryRouter>
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * A compact row (a catalogue server, a skill, an added server) by its name.
 * A server can sit in two Browse sections at once ("New & noteworthy" and its
 * group), so the first of them is the one.
 */
export const findRow = async (name: string) => (await screen.findAllByRole("article", { name }))[0];
export const getRow = (name: string) => screen.getAllByRole("article", { name })[0];
export const queryRow = (name: string) => screen.queryAllByRole("article", { name })[0] ?? null;
