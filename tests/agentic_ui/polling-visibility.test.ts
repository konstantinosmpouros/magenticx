// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAutomations } from "@/features/automations/hooks/useAutomations";
import {
  WORKFLOWS_VISIBLE_RELOAD_MIN_MS,
  useWorkflows,
} from "@/features/workflows/hooks/useWorkflows";
import type { ScheduledTask } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * Reads in the background (plan 45, Phase 5): the schedules are read once and
 * then kept by the live frames; the workflow list reloads on a tab return at
 * most once per 30 s instead of on every return.
 */

const api = vi.hoisted(() => ({
  listScheduledTasks: vi.fn(),
  createScheduledTask: vi.fn(),
  deleteScheduledTask: vi.fn(),
  updateScheduledTask: vi.fn(),
  listWorkflows: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);

let hidden = false;
const setHidden = (value: boolean) => {
  hidden = value;
  document.dispatchEvent(new Event("visibilitychange"));
};

const task = (id: string) =>
  ({ id, title: `task ${id}`, status: "active" }) as unknown as ScheduledTask;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  // Fresh objects on every read, as off the wire.
  api.listScheduledTasks.mockImplementation(async () => [task("t1"), task("t2")]);
  api.listWorkflows.mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useAutomations", () => {
  it("reads the schedules once and polls nothing: the live frames keep them current", async () => {
    useWorkspaceStore.setState({ userId: "u1", scheduledTasks: null });
    const { result } = renderHook(() => useAutomations({ userId: "u1" }));
    expect(result.current.loading).toBe(true);
    await act(async () => {});
    const first = result.current.items;
    expect(first).toHaveLength(2);
    expect(result.current.loading).toBe(false);

    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
    await act(async () => setHidden(true));
    await act(async () => setHidden(false));
    expect(api.listScheduledTasks).toHaveBeenCalledTimes(1);

    // A read that brings nothing new re-renders nothing.
    await act(async () => result.current.refresh());
    expect(result.current.items).toBe(first);
  });
});

describe("useWorkflows tab-return reload", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
  });

  it("reloads on a tab return at most once per 30 s", async () => {
    renderHook(() => useWorkflows());
    await act(async () => {});
    expect(api.listWorkflows).toHaveBeenCalledTimes(1);

    // Back after 5 s: too soon.
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    await act(async () => setHidden(true));
    await act(async () => setHidden(false));
    expect(api.listWorkflows).toHaveBeenCalledTimes(1);

    // Back after the window: one reload, and an immediate second return adds none.
    await act(async () => vi.advanceTimersByTimeAsync(WORKFLOWS_VISIBLE_RELOAD_MIN_MS));
    await act(async () => setHidden(true));
    await act(async () => setHidden(false));
    await act(async () => setHidden(true));
    await act(async () => setHidden(false));
    expect(api.listWorkflows).toHaveBeenCalledTimes(2);
  });
});
