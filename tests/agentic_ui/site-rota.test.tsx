// @vitest-environment happy-dom
/**
 * The sites in Research's scene taking turns.
 *
 * Pinned:
 * - every site is seen in time, none twice at once, not always at one place;
 * - with room for all nothing changes, and no timer waits;
 * - the site being read comes in ahead of its turn and stays;
 * - an icon still loading waits, and holds nobody else up;
 * - off screen, in a hidden tab and with less motion asked for nobody takes turns.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSiteRota } from "@/features/chat/hooks/useSiteRota";
import { readingSite } from "@/features/chat/lib/researchView";
import { newestSites } from "@/features/chat/lib/siteRota";
import { resetSiteIconFailures } from "@/shared/lib/siteIcons";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const motion = vi.hoisted(() => ({ less: false }));
// The app's own copy of framer-motion (the tests folder would resolve another).
vi.mock("../../magenticx/agentic_ui/node_modules/framer-motion", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useReducedMotion: () => motion.less,
}));

const some = (count: number) => Array.from({ length: count }, (_, i) => `site${i}.org`);
type Given = { sites: string[]; reading?: string | null; count?: number; onScreen?: boolean };
const show = (given: Given) =>
  renderHook(({ sites, reading = null, count = 10, onScreen = true }: Given) => useSiteRota(sites, reading, count, onScreen), {
    initialProps: given,
  });
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const changed = (before: readonly string[], after: readonly string[]) => after.flatMap((site, i) => (site === before[i] ? [] : [i]));

beforeEach(() => {
  vi.useFakeTimers();
  useWorkspaceStore.setState({ isLoggedIn: false, userId: null });
});
afterEach(() => {
  motion.less = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetSiteIconFailures();
});

describe("the sites take turns", () => {
  it("shows every site in time, one or two at a time, never one twice", () => {
    const sites = some(24);
    const { result } = show({ sites });
    expect(result.current).toEqual(sites.slice(0, 10));
    const seen = new Set(result.current);
    const places = new Set<number>();
    for (let turn = 0; turn < 20; turn += 1) {
      const before = result.current;
      pass(1800);
      const moved = changed(before, result.current);
      expect([1, 2]).toContain(moved.length);
      expect(new Set(result.current).size).toBe(10);
      result.current.forEach((site) => seen.add(site));
      moved.forEach((place) => places.add(place));
    }
    expect(seen.size).toBe(24);
    expect(places.size).toBe(10);
  });

  it("changes nothing, and waits for nothing, with room for all", () => {
    const { result, rerender } = show({ sites: some(6) });
    expect(vi.getTimerCount()).toBe(0);
    rerender({ sites: some(9) });
    expect(result.current).toEqual(some(9));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps its rhythm while new sites keep coming", () => {
    const { result, rerender } = show({ sites: some(12) });
    pass(1800);
    const before = result.current;
    for (let found = 13; found < 16; found += 1) {
      pass(600);
      rerender({ sites: some(found) });
    }
    expect(changed(before, result.current).length).toBeGreaterThan(0);
  });

  it("brings the site being read in at once, and keeps it", () => {
    const sites = some(24);
    const { result, rerender } = show({ sites });
    pass(1800);
    rerender({ sites, reading: "site23.org" });
    pass(450);
    expect(result.current).toContain("site23.org");
    for (let turn = 0; turn < 15; turn += 1) {
      pass(1800);
      expect(result.current).toContain("site23.org");
    }
  });

  it("has fewer places on a narrower card", () => {
    const { result, rerender } = show({ sites: some(24) });
    rerender({ sites: some(24), count: 8 });
    expect(result.current).toHaveLength(8);
    pass(1800);
    expect(new Set(result.current).size).toBe(8);
  });
});

describe("an icon that is not there yet", () => {
  it("waits without holding the others up, and a site without one comes with its letter", () => {
    const images = new Map<string, { onload: () => void; onerror: () => void }>();
    vi.stubGlobal(
      "Image",
      class {
        onload = () => {};
        onerror = () => {};
        set src(url: string) {
          images.set(new URL(url, "http://app.test").searchParams.get("host")!, this);
        }
      },
    );
    useWorkspaceStore.setState({ isLoggedIn: true, userId: "u", pendingDeletion: null });
    const { result } = show({ sites: some(4), count: 2 });
    expect(result.current).toEqual([]);
    act(() => images.get("site1.org")!.onload());
    act(() => images.get("site2.org")!.onerror());
    expect(result.current).toEqual(["site1.org", "site2.org"]);
    pass(5000);
    expect(result.current).toEqual(["site1.org", "site2.org"]);
    act(() => images.get("site3.org")!.onload());
    pass(1800);
    expect(result.current).toEqual(["site3.org", "site2.org"]);
  });
});

describe("when nobody takes turns", () => {
  it("is off screen, and in a hidden tab", () => {
    const sites = some(24);
    const { result, rerender } = show({ sites, onScreen: false });
    expect(vi.getTimerCount()).toBe(0);
    rerender({ sites });
    expect(vi.getTimerCount()).toBe(1);
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(vi.getTimerCount()).toBe(0);
    expect(result.current).toEqual(sites.slice(0, 10));
    state.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(vi.getTimerCount()).toBe(1);
  });

  it("is with less motion asked for: the newest stand", () => {
    motion.less = true;
    const { result } = show({ sites: some(13) });
    expect(new Set(result.current)).toEqual(new Set(some(13).slice(3)));
    expect(vi.getTimerCount()).toBe(0);
    expect(newestSites(some(3), 10)).toEqual(some(3));
  });
});

describe("the site being read", () => {
  it("is the one the newest line names, the most exact one", () => {
    const block = { log: [{ ts: 1, text: "Reading who.int" }, { ts: 2, text: "Reading ec.europa.eu" }] } as never;
    expect(readingSite(block, ["europa.eu", "who.int", "ec.europa.eu"])).toBe("ec.europa.eu");
    expect(readingSite(block, ["who.int"])).toBeNull();
    expect(readingSite({ log: [] } as never, ["who.int"])).toBeNull();
  });
});
