// @vitest-environment happy-dom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({ Response: () => null }));
const api = vi.hoisted(() => ({ listScheduledTaskRuns: vi.fn() }));
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

import { ConversationPanel } from "@/features/chat/components/conversation_panel/ConversationPanel";
import { SchedulePanelEntry } from "@/features/chat/components/conversation_panel/SchedulePanelEntry";
import type { PanelSchedule } from "@/features/chat/components/conversation_panel/ScheduleTab";
import { useChatSideDock } from "@/features/chat/hooks/useChatSideDock";
import { useOpenSchedule } from "@/features/chat/hooks/useOpenSchedule";
import { buildAgentMap } from "@/features/chat/lib/agentMap";
import { buildConversationPlans } from "@/features/chat/lib/conversationPlans";
import { SideDockContext, type SideDock } from "@/shared/lib/sideDock";
import type { ConversationDetail } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { mockScheduleActions, scheduleRun, scheduleTask } from "./scheduleFixture";

/**
 * The side panel in the chats a schedule made.
 *
 * Pinned: it opens by itself, only where it docks, and never later by surprise;
 * closing it is remembered for that schedule alone; it stays from run to run; an
 * ordinary chat's panel is as it would have been. Its Schedule tab comes first,
 * only there, and a run leads to its chat, or to its message where all share one.
 */

const MEASURED_MS = 100;
const noDock = { host: null, openId: null, open: vi.fn(), close: vi.fn() };

describe("the panel opening by itself", () => {
  type Chat = { conversationId: string; scheduleId: string | null; canDock?: boolean; canvasOpen?: boolean };
  let dock: ReturnType<typeof useChatSideDock>;

  function Chat({ conversationId, scheduleId, canDock = true, canvasOpen = false }: Chat) {
    dock = useChatSideDock({ conversationId, scheduleId, canvasOpen, closeCanvas: vi.fn() });
    return (
      <SideDockContext.Provider value={{ ...noDock, canDock } satisfies SideDock}>
        {scheduleId ? (
          <SchedulePanelEntry key={scheduleId} onEnter={dock.enterSchedule} onNarrow={dock.leaveNarrow} />
        ) : null}
        <output>{dock.panelOpen ? "open" : "closed"}</output>
      </SideDockContext.Provider>
    );
  }
  const open = (first: Chat) => {
    const view = render(<Chat {...first} />);
    const settle = () => act(() => vi.advanceTimersByTime(MEASURED_MS * 3));
    settle();
    return (next: Chat) => {
      view.rerender(<Chat {...next} />);
      settle();
    };
  };
  const state = () => screen.getByRole("status").textContent;

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  it("opens beside a schedule's chat without taking the focus, and closes in an ordinary one", () => {
    const go = open({ conversationId: "c0", scheduleId: null });
    expect(state()).toBe("closed");
    go({ conversationId: "a1", scheduleId: "A" });
    expect(state()).toBe("open");
    expect(dock.openedItself).toBe(true);
    go({ conversationId: "c0", scheduleId: null });
    expect(state()).toBe("closed");
  });

  it("stays while going from run to run, and stays closed there once closed, but not for another schedule", () => {
    const go = open({ conversationId: "a1", scheduleId: "A" });
    go({ conversationId: "a2", scheduleId: "A" });
    expect(state()).toBe("open");
    act(() => dock.togglePanel());
    expect(state()).toBe("closed");
    go({ conversationId: "a3", scheduleId: "A" });
    expect(state()).toBe("closed");

    go({ conversationId: "b1", scheduleId: "B" });
    expect(state()).toBe("open");
    go({ conversationId: "a1", scheduleId: "A" });
    expect(state()).toBe("closed");

    // Opened again by the user, it opens by itself there again.
    act(() => dock.togglePanel());
    go({ conversationId: "c0", scheduleId: null });
    go({ conversationId: "a1", scheduleId: "A" });
    expect(state()).toBe("open");
  });

  it("does not open where it would be a sheet, nor when the window widens later", () => {
    const go = open({ conversationId: "a1", scheduleId: "A", canDock: false });
    expect(state()).toBe("closed");
    go({ conversationId: "a1", scheduleId: "A", canDock: true });
    expect(state()).toBe("closed");
  });

  it("goes away with the room for it, and only by itself: that is not the user closing it", () => {
    const go = open({ conversationId: "a1", scheduleId: "A" });
    go({ conversationId: "a1", scheduleId: "A", canDock: false });
    expect(state()).toBe("closed");
    go({ conversationId: "a1", scheduleId: "A", canDock: true });
    expect(state()).toBe("closed");
    go({ conversationId: "c0", scheduleId: null });
    go({ conversationId: "a1", scheduleId: "A" });
    expect(state()).toBe("open");
  });

  it("leaves an open document alone", () => {
    open({ conversationId: "a1", scheduleId: "A", canvasOpen: true });
    expect(state()).toBe("closed");
  });
});

describe("which schedule's chat is open", () => {
  const at = (conversationId: string) =>
    renderHook(
      ({ id }: { id: string }) => ({ ...useOpenSchedule(id), where: useLocation() }),
      { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter>, initialProps: { id: conversationId } },
    );
  const load = (id: string, scheduledTaskId: string | null) =>
    act(() => useWorkspaceStore.setState({ currentConversation: { id, scheduledTaskId } as ConversationDetail }));

  beforeEach(() =>
    useWorkspaceStore.setState({
      currentConversation: null,
      scheduledTasks: [scheduleTask({ lastRunConversationId: "c2" })],
    }),
  );

  it("knows it before the chat has loaded, for its latest chat and for a run just opened", () => {
    const { result, rerender } = at("c2");
    expect(result.current.schedule?.id).toBe("t1");
    load("c2", "t1");
    act(() => result.current.openRun(scheduleRun({ conversationId: "c1" })));
    expect(result.current.where.pathname + result.current.where.search).toBe("/c/c1");
    rerender({ id: "c1" });
    expect(result.current.schedule?.id).toBe("t1");
    rerender({ id: "other" });
    expect(result.current.schedule).toBeNull();
  });

  it("goes to the run's message when all runs share one chat", () => {
    useWorkspaceStore.setState({ scheduledTasks: [scheduleTask({ targetMode: "bound", lastRunConversationId: "c1" })] });
    const { result } = at("c1");
    act(() => result.current.openRun(scheduleRun({ messageId: "m7" })));
    expect(result.current.where.pathname + result.current.where.search).toBe("/c/c1?message=m7");
  });
});

describe("the Schedule tab", () => {
  const show = (schedule: PanelSchedule | null) => {
    function Harness() {
      const [host, setHost] = useState<HTMLElement | null>(null);
      return (
        <QueryClientProvider client={new QueryClient()}>
          <TooltipProvider>
            <SideDockContext.Provider value={{ ...noDock, canDock: true, host }}>
              <ConversationPanel
                open
                onClose={vi.fn()}
                takesFocus={false}
                schedule={schedule}
                review={null}
                onReviewShown={vi.fn()}
                agentMap={buildAgentMap([], () => [])}
                plans={buildConversationPlans([])}
                agentName="Omni"
                messages={[]}
                liveMessageId={null}
                liveTimeline={null}
                fileActions={{ onPreview: vi.fn(), onDownload: vi.fn(), onLoad: vi.fn(async () => new Blob()) }}
                pageActions={null}
              />
            </SideDockContext.Provider>
            <div ref={setHost} />
          </TooltipProvider>
        </QueryClientProvider>
      );
    }
    render(<Harness />);
  };
  const runs = [
    scheduleRun({ id: "r3", conversationId: "c3" }),
    scheduleRun({ id: "r2", conversationId: "c2", byHand: true }),
    scheduleRun({ id: "r1", conversationId: null, status: "skipped", error: "The last run was still going" }),
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    useWorkspaceStore.setState({ userId: "u1" });
    api.listScheduledTaskRuns.mockResolvedValue({ items: runs, total: 21 });
  });

  it("is what the panel opens on, first in its menu, and only for a schedule", async () => {
    show({ task: scheduleTask(), actions: mockScheduleActions(), conversationId: "c3", onOpenRun: vi.fn() });
    const panel = await screen.findByTestId("conversation-panel");
    expect(panel).not.toHaveFocus();
    expect(within(panel).getByRole("button", { name: "Schedule" })).toHaveAttribute("aria-current", "true");
    fireEvent.click(within(panel).getByRole("button", { name: "Close Schedule" }));
    expect(within(panel).getAllByRole("listitem")[0]).toHaveTextContent("Schedule");
  });

  it("is not there for an ordinary chat", async () => {
    show(null);
    const panel = await screen.findByTestId("conversation-panel");
    expect(within(panel).getAllByRole("listitem")[0]).toHaveTextContent("Agents");
    expect(within(panel).queryByText("Schedule")).toBeNull();
  });

  it("shows the runs, the open one marked, each leading to its chat, and more on demand", async () => {
    const onOpenRun = vi.fn();
    const actions = mockScheduleActions();
    show({ task: scheduleTask(), actions, conversationId: "c3", onOpenRun });
    const list = await screen.findByRole("list", { name: "Runs" });
    const buttons = within(list).getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveAttribute("aria-current", "true");
    expect(buttons[1]).toHaveTextContent("By hand");
    expect(within(list).getByText("Skipped")).toBeInTheDocument();
    fireEvent.click(buttons[1]);
    expect(onOpenRun).toHaveBeenCalledWith(runs[1]);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Show more" })));
    expect(api.listScheduledTaskRuns).toHaveBeenLastCalledWith("u1", "t1", { page: 2, size: 20 });

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(actions.edit).toHaveBeenCalledTimes(1);
  });
});
