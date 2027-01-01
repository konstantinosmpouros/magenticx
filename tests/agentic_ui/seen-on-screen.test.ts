// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The phone stays quiet only about a chat somebody is really reading. */

const { markConversationSeen, markWorkflowSeen } = vi.hoisted(() => ({
  markConversationSeen: vi.fn(),
  markWorkflowSeen: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => ({ markConversationSeen, markWorkflowSeen }));

import { scheduleNews, useSeenOnScreen } from "@/features/chat/hooks/useSeenOnScreen";
import { useWorkflowOnScreen } from "@/features/workflows/hooks/useWorkflowOnScreen";
import type { ConversationSummary, WorkflowRun } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const tab = (state: DocumentVisibilityState) => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};
const read = (chat: string | null = "c1") =>
  renderHook(({ id, news }: { id: string | null; news: string }) => useSeenOnScreen("u", id, news), {
    initialProps: { id: chat, news: "a1" },
  });

beforeEach(() => {
  vi.useFakeTimers();
  markConversationSeen.mockReset().mockResolvedValue(undefined);
  markWorkflowSeen.mockReset().mockResolvedValue(undefined);
  tab("visible");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("says it at once and once more, for each news", () => {
  const { rerender } = read();
  expect(markConversationSeen.mock.calls).toEqual([["u", "c1"]]);
  vi.advanceTimersByTime(5_000);
  expect(markConversationSeen).toHaveBeenCalledTimes(2);
  rerender({ id: "c1", news: "a1" });
  act(() => void window.dispatchEvent(new Event("pointermove")));
  expect(markConversationSeen).toHaveBeenCalledTimes(2);
  rerender({ id: "c1", news: "a2" });
  expect(markConversationSeen).toHaveBeenCalledTimes(3);
});

it("says nothing without a chat, and speaks only of the one in front", () => {
  const { rerender } = read(null);
  expect(markConversationSeen).not.toHaveBeenCalled();
  rerender({ id: "c2", news: "" });
  expect(markConversationSeen.mock.calls).toEqual([["u", "c2"]]);
});

it("waits for a hidden tab to come back", () => {
  tab("hidden");
  read();
  expect(markConversationSeen).not.toHaveBeenCalled();
  tab("visible");
  expect(markConversationSeen).toHaveBeenCalledTimes(1);
});

it("does not count a chat left open with nobody there, until something moves", () => {
  const { rerender } = read();
  vi.advanceTimersByTime(180_000);
  markConversationSeen.mockClear();
  rerender({ id: "c1", news: "a2" });
  expect(markConversationSeen).not.toHaveBeenCalled();
  act(() => void window.dispatchEvent(new Event("pointermove")));
  expect(markConversationSeen).toHaveBeenCalledTimes(1);
});

it("counts a voice conversation as read: the person hears the answer", () => {
  tab("hidden");
  renderHook(() => useSeenOnScreen("u", "c1", "a1", true));
  expect(markConversationSeen).toHaveBeenCalledTimes(1);
});

it("says it again when another run of the open chat's schedule waits or ends, not for the chat's own", () => {
  const run = { lastRunConversationId: "c2", lastRunMessageId: "m2", liveStatus: "running", isWaiting: false };
  const steps = [run, { ...run, isWaiting: true }, { ...run, liveStatus: "completed" }, { ...run, lastRunMessageId: "m3" }];
  const news = steps.map((step) => scheduleNews(step, "c1").join("|"));
  expect(new Set(news).size).toBe(steps.length);
  expect(scheduleNews(run, "c2")).toEqual([]);
  expect(scheduleNews({ ...run, lastRunMessageId: null }, "c1")).toEqual([]);
  expect(scheduleNews(null, "c1")).toEqual([]);

  const row = (id: string) => ({ id, isUnread: true }) as ConversationSummary;
  useWorkspaceStore.getState().setConversations([row("c1"), row("c2")]);
  const { rerender } = renderHook(({ news }) => useSeenOnScreen("u", "c1", news), { initialProps: { news: news[0] } });
  rerender({ news: news[1] });
  expect(markConversationSeen.mock.calls).toEqual([["u", "c1"], ["u", "c1"]]);
  expect(useWorkspaceStore.getState().conversations.map((one) => one.isUnread)).toEqual([false, true]);
});

it("takes the unread mark off the row of the chat that is read, and no other", () => {
  const row = (id: string) => ({ id, isUnread: true }) as ConversationSummary;
  useWorkspaceStore.getState().setConversations([row("c1"), row("c2")]);
  read("c1");
  expect(useWorkspaceStore.getState().conversations.map((one) => one.isUnread)).toEqual([false, true]);
});

it("says a workflow's page is in front, and again when a run of it waits or ends", () => {
  useWorkspaceStore.setState({ userId: "u", pendingDeletion: null });
  const run = (id: string, status: WorkflowRun["status"], updatedAt = "1") => ({ id, status, updatedAt }) as WorkflowRun;
  const { rerender } = renderHook(
    ({ shown, newest }: { shown: WorkflowRun | null; newest?: WorkflowRun }) => useWorkflowOnScreen("wf1", shown, newest),
    { initialProps: { shown: null } as { shown: WorkflowRun | null; newest?: WorkflowRun } },
  );
  expect(markWorkflowSeen.mock.calls).toEqual([["u", "wf1"]]);

  const said = (shown: WorkflowRun, newest: WorkflowRun) => {
    markWorkflowSeen.mockClear();
    rerender({ shown, newest });
    return markWorkflowSeen.mock.calls.length;
  };
  expect(said(run("r1", "running"), run("r1", "running"))).toBe(0);
  expect(said(run("r1", "running", "2"), run("r1", "running", "2"))).toBe(0);
  expect(said(run("r1", "waiting"), run("r1", "waiting"))).toBe(1);
  expect(said(run("r1", "waiting", "2"), run("r1", "waiting", "2"))).toBe(1);
  // An older run is on the page while the newest one ends.
  expect(said(run("r1", "waiting", "2"), run("r2", "succeeded"))).toBe(1);

  tab("hidden");
  vi.advanceTimersByTime(180_000);
  expect(said(run("r1", "waiting", "2"), run("r2", "failed"))).toBe(0);
  tab("visible");
  expect(markWorkflowSeen).toHaveBeenCalledTimes(1);
});
