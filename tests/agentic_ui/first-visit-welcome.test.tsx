// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

/**
 * The first-visit welcome (plan 49): the story on the sign-in sky and the
 * pet-led tour over the workspace, joined by the welcome store.
 *
 * Pinned: the store only moves forward (idle → story → flying → tour → idle)
 * and ignores out-of-order calls; the sign-in page with `?welcome=1` and a
 * restored session starts the story instead of hard-reloading into the app,
 * while every other sign-in still reloads; the last chapter's five stars
 * (Omni, your agents & knowledge, automations, plugins, voice) wear Omni's
 * catalogue icon and light "For you" from the picked interests; the
 * constellation keeps its labels apart down to 640px; the tour skips a step whose target is not on
 * screen, and ends in Settings → Providers only while no provider is on; under reduced motion the story draws no stars and no dust;
 * and the "What brings you here?" answer is saved once the story moves on.
 */
// The app's own copy of framer-motion (the tests folder would resolve another).
const motionPrefs = vi.hoisted(() => ({ reduce: false }));
vi.mock("../../magenticx/agentic_ui/node_modules/framer-motion", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useReducedMotion: () => motionPrefs.reduce,
}));

const api = vi.hoisted(() => ({
  restoreSessionWhenReachable: vi.fn(),
  beginSignIn: vi.fn(),
  getAuthConfig: vi.fn(),
  getAgents: vi.fn(),
  getAgentModelChoice: vi.fn(),
  getProviders: vi.fn(),
  saveWelcomeInterests: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);

// The night sky is a canvas animation; a stand-in keeps the DOM small.
vi.mock("@/features/auth/components/LoginSky", () => ({ LoginSky: () => <div data-testid="sky" /> }));

import WelcomeStory from "@/features/auth/components/welcome/WelcomeStory";
import { constellationFor, INTERESTS } from "@/features/auth/lib/welcome";
import { i18n } from "@/shared/lib/i18n";
import { hubLayout, STAR_RADIUS } from "@/features/auth/lib/welcomeHub";
import TourLayer from "@/features/onboarding/components/TourLayer";
import { stepsFor } from "@/features/onboarding/lib/tourSteps";
import { OPEN_SETTINGS_EVENT } from "@/shared/lib/consts";
import Login from "@/pages/Login";
import type { Agent } from "@/shared/lib/types";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const reset = () => useWelcomeStore.setState({ phase: "idle", interests: [], dustFrom: null });

const agent = (id: string, name: string, description: string): Agent => ({
  id,
  name,
  description,
  icon: (() => null) as unknown as Agent["icon"],
  isActive: true,
  kind: "platform",
});

const USER = {
  id: "u-1",
  username: "maria",
  email: "maria@example.com",
  displayName: "Maria Papadopoulou",
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

beforeEach(() => {
  reset();
  motionPrefs.reduce = false;
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getAgents.mockResolvedValue([]);
  api.getAgentModelChoice.mockResolvedValue({ slots: [], runnable: true });
  api.getProviders.mockResolvedValue([]);
  api.getAuthConfig.mockResolvedValue({ providers: [], identityProvider: "entra" });
  api.saveWelcomeInterests.mockResolvedValue(undefined);
});

afterEach(() => {
  reset();
  document.body.innerHTML = "";
});

describe("welcomeStore", () => {
  it("moves idle → story → flying → tour → idle, and only forward", () => {
    const store = useWelcomeStore.getState;
    store().fly();
    store().land();
    store().finishTour();
    expect(store().phase).toBe("idle");

    store().start({ top: 1, left: 2, width: 3, height: 4 });
    expect(store().phase).toBe("story");
    expect(store().dustFrom).toEqual({ top: 1, left: 2, width: 3, height: 4 });
    // A second start (a double click, a late timer) changes nothing.
    store().start(null);
    expect(store().dustFrom).not.toBeNull();

    store().land();
    expect(store().phase).toBe("story");
    store().fly();
    expect(store().phase).toBe("flying");
    store().land();
    expect(store().phase).toBe("tour");
    expect(store().dustFrom).toBeNull();
    store().finishTour();
    expect(store().phase).toBe("idle");
  });

  it("starts without a card, collects interests, and skips from anywhere", () => {
    const store = useWelcomeStore.getState;
    store().start();
    expect(store().phase).toBe("story");
    expect(store().dustFrom).toBeNull();
    store().toggleInterest("code");
    store().toggleInterest("data");
    store().toggleInterest("code");
    expect(store().interests).toEqual(["data"]);
    store().skip();
    expect(store().phase).toBe("idle");
    // A new story starts with no interests picked.
    store().start();
    expect(store().interests).toEqual([]);
  });
});

describe("the team", () => {
  const tw = i18n.getFixedT("en", "auth");
  const omniIcon = (() => null) as unknown as Agent["icon"];
  const catalogue = [
    { ...agent("a1", "Omni", "General-purpose agent for everyday asks"), icon: omniIcon },
    agent("a2", "Senior Code Reviewer", "Code review with verified fixes"),
    { ...agent("a4", "My helper", "Everyday assistant"), kind: "custom" as const },
  ];

  it("lands Omni, your agents & knowledge, automations, plugins and voice, in that order", () => {
    const areas = constellationFor(catalogue, [], tw);
    expect(areas.map((a) => a.name)).toEqual(["Omni", "Your agents & knowledge", "Automations", "Plugins", "Voice"]);
    expect(areas.some((a) => a.forYou)).toBe(false);
    expect(areas.every((a) => a.lines.length === 2)).toBe(true);
    // Omni wears the catalogue's everyday agent's icon (never the user's own agent's).
    expect(areas[0].icon).toBe(omniIcon);
  });

  it("lights Omni for every interest but code, with that interest's prompts", () => {
    const areas = constellationFor(catalogue, ["research", "explore"], tw);
    expect(areas.filter((a) => a.forYou).map((a) => a.id)).toEqual(["area:omni", "area:agents", "area:voice"]);
    expect(areas[0].lines).toEqual(INTERESTS.find((i) => i.id === "research")?.examples.map((key) => tw(key as never)));
    expect(areas[0].quoted).toBe(true);
  });

  it("lights building agents and plugins for code, automations for plans and data", () => {
    expect(constellationFor(catalogue, ["code"], tw).filter((a) => a.forYou).map((a) => a.id)).toEqual([
      "area:agents",
      "area:plugins",
    ]);
    expect(constellationFor([], ["plans"], tw).filter((a) => a.forYou).map((a) => a.id)).toEqual([
      "area:omni",
      "area:automations",
    ]);
  });

  it("keeps the constellation's labels apart from 640px up", () => {
    for (const width of [640, 720, 800, 920, 1280, 1440]) {
      const { nodes } = hubLayout(width, 136, constellationFor([], [], tw));
      // The bottom row (automations, plugins, voice) sits side by side: no two labels overlap.
      const bottom = nodes.slice(2).sort((a, b) => a.x - b.x);
      for (let i = 1; i < bottom.length; i++) {
        expect(bottom[i].x - bottom[i].width / 2).toBeGreaterThan(bottom[i - 1].x + bottom[i - 1].width / 2);
      }
      // A top star unfolded still ends above the bottom star on its side.
      expect(nodes[0].y + 140).toBeLessThan(nodes[2].y - STAR_RADIUS);
      expect(nodes[1].y + 140).toBeLessThan(nodes[3].y - STAR_RADIUS);
      // Every star clears the pet, and stays on screen.
      for (const n of nodes) {
        expect(Math.hypot(n.x, n.y)).toBeGreaterThan(68 + STAR_RADIUS + 20);
        expect(width / 2 - Math.abs(n.x) - n.width / 2).toBeGreaterThan(16);
      }
    }
  });
});

describe("the sign-in page", () => {
  const assign = vi.fn();
  const visit = (search: string) => {
    Object.defineProperty(window, "location", {
      value: { assign, search, pathname: "/login", origin: "http://localhost", href: `http://localhost/login${search}` },
      writable: true,
      configurable: true,
    });
  };
  const renderLogin = () =>
    render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>,
    );

  beforeEach(() => {
    assign.mockReset();
    window.localStorage.clear();
    api.restoreSessionWhenReachable.mockResolvedValue({ authenticated: true, user: USER, tokenTtl: 3600 });
  });

  it("with ?welcome=1 and a restored session starts the story instead of reloading", async () => {
    visit("?welcome=1");
    renderLogin();
    await waitFor(() => expect(useWelcomeStore.getState().phase).toBe("story"), { timeout: 3000 });
    expect(assign).not.toHaveBeenCalled();
    // The card turns to stardust: driven by the page's own state.
    expect(document.querySelector('.login-shell[data-dissolve="true"]')).not.toBeNull();
    expect(window.localStorage.getItem("mx_auth_session")).toContain("u-1");
  });

  it("still hard-reloads into the app on every other sign-in", async () => {
    visit("");
    renderLogin();
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(useWelcomeStore.getState().phase).toBe("idle");
  });
});

describe("the tour", () => {
  const renderTour = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TourLayer />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  /** A target on screen: a real element with a box (happy-dom lays nothing out). */
  const place = (tour: string, box: { top: number; left: number; width: number; height: number }) => {
    const el = document.createElement("div");
    el.setAttribute("data-tour", tour);
    el.getBoundingClientRect = () =>
      ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(el);
  };

  it("skips a step whose target is not on screen", async () => {
    place("composer", { top: 600, left: 200, width: 600, height: 80 });
    // No agent picker ("Pick who answers"); the approval mode is there.
    place("approval", { top: 20, left: 600, width: 40, height: 40 });
    useWelcomeStore.setState({ phase: "tour" });
    renderTour();

    await screen.findByText("Ask me anything", undefined, { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await screen.findByText("You stay in charge", undefined, { timeout: 3000 });
    expect(screen.queryByText("Pick who answers")).toBeNull();
  });

  it("ends in the store when closed", async () => {
    place("composer", { top: 600, left: 200, width: 600, height: 80 });
    useWelcomeStore.setState({ phase: "tour" });
    renderTour();
    await screen.findByText("Ask me anything", undefined, { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Close tour" }));
    expect(useWelcomeStore.getState().phase).toBe("idle");
  });

  it("ends in Settings → Providers only while no provider is on", () => {
    expect(stepsFor(false).at(-1)?.id).toBe("providers");
    expect(stepsFor(true).at(-1)?.id).toBe("providers");
    expect(stepsFor(false, true).map((s) => s.id)).not.toContain("providers");
    expect(stepsFor(false).map((s) => s.id)).not.toContain("menu");
  });

  it("opens Settings on Providers for its last step and finishes there", async () => {
    place("composer", { top: 600, left: 200, width: 600, height: 80 });
    const opened = vi.fn();
    // Settings "opens": the providers list appears when the step asks for it.
    const onOpen = (event: Event) => {
      opened((event as CustomEvent<{ tab: string }>).detail.tab);
      if (!document.querySelector('[data-tour="providers"]')) {
        place("providers", { top: 200, left: 300, width: 500, height: 240 });
      }
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpen);
    useWelcomeStore.setState({ phase: "tour" });
    renderTour();
    await screen.findByText("Ask me anything", undefined, { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    // Every step between is missing here and skipped, half a second each.
    await screen.findByText("Add your model provider", undefined, { timeout: 9000 });
    expect(opened).toHaveBeenCalledWith("providers");
    // No way back under the panel; the finish button says so.
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    await waitFor(() => expect(screen.queryByText("Add your model provider")).toBeNull());
    window.removeEventListener(OPEN_SETTINGS_EVENT, onOpen);
  }, 15_000);
});

describe("the story", () => {
  const renderStory = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <WelcomeStory />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  const card = { top: 100, left: 100, width: 400, height: 300 };

  it("turns the card to stardust and drops the pet in as a shooting star", async () => {
    useWelcomeStore.setState({ phase: "story", dustFrom: card });
    renderStory();
    expect(document.querySelector("[data-welcome-dust]")).not.toBeNull();
    await screen.findByRole("button", { name: "Skip intro" }, { timeout: 3000 });
    expect(document.querySelector("[data-welcome-star]")).not.toBeNull();
  });

  it("draws no stars and no dust under reduced motion", async () => {
    motionPrefs.reduce = true;
    useWelcomeStore.setState({ phase: "story", dustFrom: card });
    renderStory();
    expect(document.querySelector("[data-welcome-dust]")).toBeNull();
    await screen.findByRole("button", { name: "Skip intro" }, { timeout: 3000 });
    expect(document.querySelector("[data-welcome-star]")).toBeNull();
    // Through to the team: still no falling stars.
    for (const label of ["Nice to meet you", "Skip for now", "Looks good"]) {
      fireEvent.click(await screen.findByRole("button", { name: new RegExp(label) }, { timeout: 4000 }));
    }
    await screen.findByRole("button", { name: /Take me in/ }, { timeout: 3000 });
    expect(document.querySelector("[data-welcome-star]")).toBeNull();
    expect(document.querySelectorAll("[data-team-star]").length).toBeGreaterThan(0);
  });

  it("saves the picked interests on the account once the story moves on", async () => {
    motionPrefs.reduce = true;
    useWorkspaceStore.setState({ userProfile: USER as never });
    useWelcomeStore.setState({ phase: "story", dustFrom: null });
    renderStory();
    fireEvent.click(await screen.findByRole("button", { name: /Nice to meet you/ }, { timeout: 4000 }));
    fireEvent.click(await screen.findByRole("button", { name: /Research a topic/ }, { timeout: 4000 }));
    fireEvent.click(screen.getByRole("button", { name: /Write and review code/ }));
    expect(api.saveWelcomeInterests).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
    await waitFor(() => expect(api.saveWelcomeInterests).toHaveBeenCalledTimes(1));
    expect(api.saveWelcomeInterests).toHaveBeenCalledWith("u-1", ["research", "code"]);
    useWorkspaceStore.setState({ userProfile: null });
  });
});
