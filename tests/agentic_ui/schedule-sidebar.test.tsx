// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ChatSidebar from "@/features/chat/components/ChatSidebar";
import type { Agent, ConversationSummary, ScheduledTask } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { mockScheduleActions, scheduleTask } from "./scheduleFixture";

/**
 * A schedule in the sidebar: one row of Recent, like a conversation's.
 *
 * Pinned here: it stands where its last use puts it, with the chats nested under
 * its runs' chats below it; the clock says what it is and gives its place to the
 * "⋯"; it spins, and shows unread, as a conversation does; and the chats it made
 * are not in Recent, only where the user pinned or grouped them.
 */

const conversation = (id: string, updated: string, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  agent: { id: "a1", name: "Agent" } as Agent,
  title: id,
  isPrivate: false,
  created_at: updated,
  updated_at: updated,
  ...extra,
});

const interaction = () => ({
  isLogoHovered: false,
  handleSidebarMouseEnter: () => {},
  handleSidebarMouseLeave: () => {},
  toggleCollapsedOnBlankArea: () => {},
});

const actions = { ...mockScheduleActions(), open: vi.fn<(task: ScheduledTask) => void>() };

const show = (props: Partial<React.ComponentProps<typeof ChatSidebar>>) =>
  render(
    <TooltipProvider>
      <SidebarProvider defaultOpen>
        <ChatSidebar
          conversations={[]}
          currentConversationId={null}
          onSelectConversation={() => {}}
          onDeleteConversation={() => {}}
          onLoadMore={() => {}}
          isLoadingMore={false}
          isInitialLoading={false}
          hasMore={false}
          onTitleClick={() => {}}
          onNewChat={() => {}}
          onOpenSearch={() => {}}
          onOpenSettings={() => {}}
          onEditProfile={() => {}}
          onOpenShortcuts={() => {}}
          onOpenHelp={() => {}}
          onLogout={() => {}}
          userProfile={null}
          sidebarInteractionHook={interaction}
          scheduleActions={actions}
          {...props}
        />
      </SidebarProvider>
    </TooltipProvider>,
  );

const rowsOf = (name: string) => {
  const list = document.getElementById(screen.getByRole("button", { name }).getAttribute("aria-controls")!);
  return [...(list?.querySelectorAll("[data-conversation-id], [data-schedule-id]") ?? [])].map(
    (row) => row.getAttribute("data-conversation-id") ?? row.getAttribute("data-schedule-id"),
  );
};
const row = (id = "t1") => document.querySelector<HTMLElement>(`[data-schedule-id="${id}"]`)!;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe("a schedule's row", () => {
  it("stands by its last use, its nested chats under it, and none of its chats beside it", async () => {
    const nested = conversation("aside", "2026-12-01T10:00:00Z", { nestedParentId: "run-1" });
    show({
      conversations: [
        conversation("newer", "2026-12-30T10:00:00Z"),
        conversation("older", "2026-12-01T10:00:00Z"),
        conversation("run-1", "2026-12-20T10:00:00Z", { scheduledTaskId: "t1" }),
        conversation("run-0", "2026-12-19T10:00:00Z", { scheduledTaskId: "t1", isPinned: true }),
      ],
      schedules: [scheduleTask({ usedAt: new Date("2026-12-20T10:00:00Z"), nested: [nested] })],
    });
    expect(rowsOf("Recent")).toEqual(["newer", "t1", "aside", "older"]);
    expect(rowsOf("Pinned")).toEqual(["run-0"]);

    fireEvent.click(within(row()).getByRole("button", { name: "Hide nested conversations" }));
    await waitFor(() => expect(rowsOf("Recent")).toEqual(["newer", "t1", "older"]));
  });

  it("opens on click, is marked while open, and its menu does the rest", async () => {
    show({ schedules: [scheduleTask()], activeScheduleId: "t1" });
    const button = screen.getByText("Morning briefing").closest("button")!;
    expect(button).toHaveAttribute("aria-current", "page");
    fireEvent.click(button);
    expect(actions.open).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }));

    const icon = within(row()).getByTestId("sidebar-schedule-icon");
    expect(icon.className).toContain("group-hover/menu-item:opacity-0");
    fireEvent.contextMenu(button);
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
      "Run now",
      "Pause",
      "Edit",
      "Delete",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Run now" }));
    expect(actions.runNow).toHaveBeenCalledTimes(1);
  });

  it("spins while a run goes, and is unread only when its chat is not the open one", () => {
    const task = scheduleTask({ isUnread: true, lastRunConversationId: "run-1", status: "paused" });
    const { unmount } = show({ schedules: [task] });
    expect(row().querySelector("[data-unread]")).not.toBeNull();
    expect(within(row()).getByText("Schedule, paused")).toBeInTheDocument();
    unmount();

    // In an older run's chat the newest one is still news.
    const older = show({ schedules: [task], currentConversationId: "run-0", activeScheduleId: "t1" });
    expect(row().querySelector("[data-unread]")).not.toBeNull();
    older.unmount();

    const open = show({ schedules: [task], currentConversationId: "run-1" });
    expect(row().querySelector("[data-unread]")).toBeNull();
    open.unmount();

    show({ schedules: [scheduleTask({ isUnread: true, liveStatus: "running" })] });
    expect(row().querySelector("[data-unread]")).toBeNull();
    expect(within(row()).queryByTestId("sidebar-schedule-icon")).toBeNull();
    expect(within(row()).getByRole("button", { name: /streaming|answer/i })).toBeInTheDocument();
  });
});
