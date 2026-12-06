// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";

/**
 * The Get started checklist (features/onboarding): the card at the sidebar's
 * foot, its lessons, and the tour engine they run on.
 *
 * Pinned: a done lesson is never downgraded to skipped; the row shows "N/7",
 * opens the lessons panel, sends a Skip as a PATCH and offers no Hide; a
 * hidden card, or one with every lesson settled, renders nothing; a
 * lesson the user's data says is done (an active provider) is ticked once;
 * and a lesson step goes to its page and presses its control before it looks
 * for its target.
 */
const api = vi.hoisted(() => ({
  getOnboarding: vi.fn(),
  updateOnboarding: vi.fn(),
  getProviders: vi.fn(),
  getMcpServers: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);

import { GetStartedCard } from "@/features/onboarding/components/GetStartedCard";
import { GuidedTour } from "@/features/onboarding/components/GuidedTour";
import { mergeOnboarding } from "@/features/onboarding/lib/progress";
import { LESSONS } from "@/features/onboarding/lib/lessons";
import type { OnboardingState } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";
import { SidebarProvider } from "@/shared/ui/sidebar";

const NO_SIGNALS = { hasAutomation: false, hasSkill: false };

/** The bridge's copy: GET reads it, PATCH merges into it (as the bridge does). */
let server: OnboardingState = { lessons: {}, hidden: false };
const serve = (state: OnboardingState) => {
  server = state;
};

const renderCard = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <SidebarProvider defaultOpen>
          <ul>
            <GetStartedCard signals={NO_SIGNALS} />
          </ul>
        </SidebarProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

/** A target on screen: a real element with a box (happy-dom lays nothing out). */
const place = (tour: string, box = { top: 200, left: 200, width: 120, height: 40 }) => {
  const el = document.createElement("button");
  el.setAttribute("data-tour", tour);
  el.getBoundingClientRect = () =>
    ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top, toJSON: () => ({}) }) as DOMRect;
  document.body.appendChild(el);
  return el;
};

beforeEach(() => {
  window.localStorage.clear();
  useWorkspaceStore.setState({ userId: "u-1", conversations: [], agents: [] });
  useWelcomeStore.setState({ phase: "idle" });
  api.getProviders.mockResolvedValue([]);
  api.getMcpServers.mockResolvedValue({ servers: [], catalogue: [], secretsWindow: null });
  api.getOnboarding.mockImplementation(async () => server);
  api.updateOnboarding.mockImplementation(async (_user: string, patch) => {
    server = mergeOnboarding(server, patch);
    return server;
  });
});

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("the checklist's arithmetic", () => {
  it("never downgrades a done lesson and keeps hidden unless sent", () => {
    const state: OnboardingState = { lessons: { provider: "done", chat: "skipped" }, hidden: false };
    const next = mergeOnboarding(state, { lessons: { provider: "skipped", chat: "done", agent: "skipped" } });
    expect(next.lessons).toEqual({ provider: "done", chat: "done", agent: "skipped" });
    expect(next.hidden).toBe(false);
    expect(mergeOnboarding(state, { hidden: true }).hidden).toBe(true);
  });

  it("has seven lessons with unique ids, each with steps", () => {
    expect(LESSONS).toHaveLength(7);
    expect(new Set(LESSONS.map((l) => l.id)).size).toBe(7);
    for (const lesson of LESSONS) expect(lesson.steps.length).toBeGreaterThan(0);
  });
});

describe("the Get started card", () => {
  it("pins one row with the pet and the count, opens the lessons panel on click, skips and hides", async () => {
    serve({ lessons: { provider: "done" }, hidden: false });
    renderCard();

    await screen.findByText("1/7");
    // Pinned: just the row, no lesson until it is clicked.
    expect(screen.queryByText("Chat with an agent")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Show the lessons/ }));
    expect(await screen.findByText("Build an automation")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Skip lesson: Chat with an agent" }));
    await waitFor(() =>
      expect(api.updateOnboarding).toHaveBeenCalledWith("u-1", { lessons: { chat: "skipped" } }),
    );
    expect((await screen.findAllByText("2/7")).length).toBeGreaterThan(0);

    // No way to hide it: it goes away by itself once every lesson is settled.
    expect(screen.queryByRole("button", { name: /Hide get started/ })).toBeNull();
    // Close the panel (the row toggles it) before cleanup unmounts its portal.
    fireEvent.click(screen.getByRole("button", { name: /Show the lessons/ }));
    await waitFor(() => expect(screen.queryByText("Build an automation")).toBeNull());
  });

  it("is gone for good once every lesson is done or skipped", async () => {
    serve({
      lessons: {
        provider: "done",
        chat: "done",
        agent: "skipped",
        automation: "done",
        plugin: "done",
        files: "skipped",
        personalize: "skipped",
      },
      hidden: false,
    });
    renderCard();
    await waitFor(() => expect(api.getOnboarding).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Get started")).toBeNull();
  });

  it("renders nothing while hidden", async () => {
    serve({ lessons: {}, hidden: true });
    renderCard();
    await waitFor(() => expect(api.getOnboarding).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Get started")).toBeNull();
  });

  it("ticks a lesson the user's data says is done, once", async () => {
    serve({ lessons: {}, hidden: false });
    api.getProviders.mockResolvedValue([{ id: "openai", state: "active" }]);
    renderCard();
    await waitFor(() =>
      expect(api.updateOnboarding).toHaveBeenCalledWith("u-1", { lessons: { provider: "done" } }),
    );
    await screen.findByText("1/7");
    expect(api.updateOnboarding).toHaveBeenCalledTimes(1);
  });
});

describe("a lesson step", () => {
  it("goes to its page and presses its control before it looks for the target", async () => {
    const where = { path: "" };
    function Where() {
      const location = useLocation();
      where.path = `${location.pathname}${location.search}`;
      return null;
    }
    // "New schedule": pressing it opens the form the step lights.
    const control = place("open-form");
    const pressed = vi.fn(() => place("form", { top: 300, left: 300, width: 300, height: 120 }));
    control.addEventListener("click", pressed);
    const onExit = vi.fn();
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Where />
        <GuidedTour
          steps={[
            { id: "s1", target: "form", route: "/automations", click: "open-form", title: "Fill it in", body: "…" },
          ]}
          onExit={onExit}
        />
      </MemoryRouter>,
    );
    await screen.findByText("Fill it in", undefined, { timeout: 3000 });
    expect(where.path).toBe("/automations");
    expect(pressed).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Let's go" }));
    expect(onExit).toHaveBeenCalled();
  });
});
