// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listScheduledTaskRuns: vi.fn() }));
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));
const bundle = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/app/workspaceContext", () => ({ useChatWorkspaceContext: () => bundle.value }));

import { scheduleNextLine, scheduleRunWhen } from "@/features/automations/lib/rows";
import ScheduleView from "@/pages/ScheduleView";
import type { ScheduledTask } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { mockScheduleActions, scheduleRun, scheduleTask } from "./scheduleFixture";

/**
 * A schedule's own page, until a run of it has a chat: what it is and when it
 * runs, the runs that got no chat, and its way to the chat as soon as there is one.
 */

const actions = mockScheduleActions();
const automations = { error: null as string | null, refresh: vi.fn() };

const Where = () => <output>{useLocation().pathname}</output>;
const show = (tasks: ScheduledTask[] | null, id = "t1") => {
  useWorkspaceStore.setState({ userId: "u1", scheduledTasks: tasks });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <SidebarProvider>
          <MemoryRouter initialEntries={[`/schedules/${id}`]}>
            <Routes>
              <Route path="/schedules/:scheduleId" element={<ScheduleView />} />
              <Route path="*" element={<p>elsewhere</p>} />
            </Routes>
            <Where />
          </MemoryRouter>
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
};
const path = () => screen.getByRole("status").textContent;

beforeEach(() => {
  vi.clearAllMocks();
  api.listScheduledTaskRuns.mockResolvedValue({ items: [], total: 0 });
  Object.assign(automations, { error: null });
  bundle.value = { reduceMotion: true, automations, scheduleActions: { actions } };
});

describe("the schedule page", () => {
  it("says what the schedule is, and that nothing ran yet", async () => {
    show([scheduleTask()]);
    expect(screen.getByRole("heading", { level: 1, name: "Morning briefing" })).toBeInTheDocument();
    expect(await screen.findByText("No runs yet")).toBeInTheDocument();
    expect(screen.getByText("Brief me")).toBeInTheDocument();
    expect(screen.getByText(/^Every weekday at 09:00/)).toBeInTheDocument();
    expect(screen.getByText("New chat each run")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    expect(actions.runNow).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("switch"));
    expect(actions.togglePaused).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(actions.edit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Morning briefing" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(actions.askDelete).toHaveBeenCalledTimes(1);
  });

  it("lists a run that got no chat, with its error, and nothing to click", async () => {
    const failed = scheduleRun({ conversationId: null, messageId: null, status: "failed", error: "No key for the model" });
    api.listScheduledTaskRuns.mockResolvedValue({ items: [failed], total: 1 });
    show([scheduleTask()]);
    const list = await screen.findByRole("list", { name: "History" });
    expect(within(list).getByText("No key for the model")).toBeInTheDocument();
    expect(within(list).getAllByText("Failed")).toHaveLength(1);
    expect(within(list).queryByRole("button")).toBeNull();
  });

  it("gives its place to the chat as soon as a run has one", async () => {
    show([scheduleTask()]);
    expect(path()).toBe("/schedules/t1");
    act(() => useWorkspaceStore.setState({ scheduledTasks: [scheduleTask({ lastRunConversationId: "c1" })] }));
    await waitFor(() => expect(path()).toBe("/c/c1"));
  });

  it("shows a run on its way at once, and waits with the button", async () => {
    show([scheduleTask({ liveStatus: "running" })]);
    expect(await screen.findByRole("list", { name: "History" })).toHaveTextContent(/Today/);
    expect(screen.getByRole("button", { name: "Run now" })).toBeDisabled();
  });

  it("says a schedule that is not there was not found, but not while the list loads", () => {
    show([], "gone");
    expect(screen.getByRole("heading", { name: "Schedule not found" })).toBeInTheDocument();
  });

  it("waits for the list", () => {
    show(null);
    expect(screen.queryByText("Schedule not found")).toBeNull();
    expect(screen.getByLabelText("Loading schedules")).toBeInTheDocument();
  });
});

describe("the words for time", () => {
  const now = new Date(2026, 11, 31, 10, 0);

  it("says when it runs next, or why it does not", () => {
    const next = (nextRunAt: Date | null, status = "active") => scheduleNextLine({ nextRunAt, status }, now);
    expect(next(new Date(2026, 11, 31, 18, 5))).toBe("Next run today at 18:05");
    expect(next(new Date(2027, 0, 1, 8, 0))).toBe("Next run tomorrow at 08:00");
    expect(next(new Date(2027, 0, 5, 8, 0))).toMatch(/^Next run Tue.*2027 at 08:00$/);
    expect(next(new Date(2027, 0, 1, 8, 0), "paused")).toBe("Paused");
    expect(next(null, "completed")).toBe("Finished");
  });

  it("says when a run started", () => {
    expect(scheduleRunWhen(new Date(2026, 11, 31, 8, 0), now)).toBe("Today, 08:00");
    expect(scheduleRunWhen(new Date(2026, 11, 30, 16, 42), now)).toBe("Yesterday, 16:42");
    expect(scheduleRunWhen(new Date(2026, 11, 29, 8, 0), now)).toMatch(/^Tue.*29.*, 08:00$/);
  });
});
