// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const motionSpies = vi.hoisted(() => ({
  sectionListMotion: vi.fn(),
  rowMotion: vi.fn(),
}));

// The sidebar's motion helpers, spied on: every section must go through them.
vi.mock("@/features/chat/lib/sidebarMotion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/chat/lib/sidebarMotion")>();
  motionSpies.sectionListMotion.mockImplementation(actual.sectionListMotion);
  motionSpies.rowMotion.mockImplementation(actual.rowMotion);
  return { ...actual, ...motionSpies };
});

import ChatSidebar from "@/features/chat/components/ChatSidebar";
import type { Agent, ConversationSummary, Workflow } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { r5Fields } from "./workflowFixture";

/**
 * Workflows in the sidebar: rows of Recent among the conversations.
 *
 * Pinned here: a workflow looks like a conversation, with its icon at the right
 * where a conversation has its menu and no menu of its own; it stands where its
 * last use puts it; one older than what is loaded waits for that page; and
 * clicking it opens it.
 */

const conversation = (
  id: string,
  title: string,
  extra: Partial<ConversationSummary> = {},
): ConversationSummary => ({
  id,
  agent: { id: "a1", name: "Agent" } as Agent,
  title,
  isPrivate: false,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
  ...extra,
});

const workflow = (id: string, name: string, extra: Partial<Workflow> = {}): Workflow => ({
  id,
  name,
  description: null,
  spec: null,
  latestVersionNo: 1,
  ...r5Fields(1),
  createdAt: null,
  updatedAt: null,
  ...extra,
});

const interaction = () => ({
  isLogoHovered: false,
  handleSidebarMouseEnter: () => {},
  handleSidebarMouseLeave: () => {},
  toggleCollapsedOnBlankArea: () => {},
});

type SidebarProps = React.ComponentProps<typeof ChatSidebar>;

const sidebar = (props: Partial<SidebarProps> = {}) => (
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
        {...props}
      />
    </SidebarProvider>
  </TooltipProvider>
);

/** The ids of the rows under a section's heading, from top to bottom. */
const rowsOf = (name: string) => {
  const list = document.getElementById(screen.getByRole("button", { name }).getAttribute("aria-controls")!);
  return [...(list?.querySelectorAll("[data-conversation-id], [data-workflow-id]") ?? [])].map(
    (row) => row.getAttribute("data-conversation-id") ?? row.getAttribute("data-workflow-id"),
  );
};
const rowButton = (title: string) => screen.getByText(title).closest("button")!;

const listOf = (name: string) =>
  document.getElementById(screen.getByRole("button", { name }).getAttribute("aria-controls")!);

beforeEach(() => localStorage.clear());

describe("workflows in Recent", () => {
  it("has no section of its own; its row wears the icon and no menu, and opens on click", () => {
    const onOpenWorkflow = vi.fn();
    render(
      sidebar({
        workflows: [workflow("wf-1", "Deploy"), workflow("wf-2", "Nightly report")],
        activeWorkflowId: "wf-2",
        onOpenWorkflow,
      }),
    );
    expect(screen.queryByRole("button", { name: "Workflows" })).toBeNull();
    expect(rowsOf("Recent")).toEqual(["wf-1", "wf-2"]);

    const row = rowButton("Deploy").closest("li")!;
    // After the row's button, as a conversation's "⋯" is; nothing in front of the title.
    expect(rowButton("Deploy").firstElementChild!.textContent).toBe("Deploy");
    expect(rowButton("Deploy").nextElementSibling).toHaveAttribute("data-testid", "sidebar-workflow-icon");
    expect(row.querySelectorAll("button")).toHaveLength(1);
    fireEvent.contextMenu(rowButton("Deploy"));
    expect(screen.queryByRole("menu")).toBeNull();

    expect(rowButton("Nightly report")).toHaveAttribute("aria-current", "page");
    fireEvent.click(rowButton("Deploy"));
    expect(onOpenWorkflow).toHaveBeenCalledWith("wf-1");
  });

  it("stands among the conversations by its last run, or its last change when that is later", () => {
    const run = (startedAt: string) => ({ startedAt }) as Workflow["lastRun"];
    render(
      sidebar({
        conversations: [
          conversation("c1", "Newest", { updated_at: "2026-10-09T10:00:00Z" }),
          conversation("c2", "Middle", { updated_at: "2026-10-05T10:00:00Z" }),
          conversation("n", "Nested", { nestedParentId: "c2", updated_at: "2026-10-05T10:00:00Z" }),
        ],
        workflows: [
          workflow("old", "Never run", { createdAt: "2026-09-01T10:00:00Z" }),
          workflow("changed", "Changed", { updatedAt: "2026-10-07T10:00:00Z", lastRun: run("2026-10-01T10:00:00Z") }),
          workflow("ran", "Ran", { updatedAt: "2026-09-02T10:00:00Z", lastRun: run("2026-10-08T10:00:00Z") }),
        ],
      }),
    );
    expect(rowsOf("Recent")).toEqual(["c1", "ran", "changed", "c2", "n", "old"]);
  });

  it("waits for its page: nothing older than what is loaded shows before the chats above it", () => {
    const props: Partial<SidebarProps> = {
      conversations: [
        conversation("c1", "Loaded", { updated_at: "2026-10-09T10:00:00Z" }),
        conversation("c2", "Out of a group", { updated_at: "2026-03-01T10:00:00Z" }),
      ],
      workflows: [workflow("wf", "Spring", { updatedAt: "2026-04-01T10:00:00Z" })],
    };
    const { rerender } = render(sidebar({ ...props, loadedTo: Date.parse("2026-10-01T00:00:00Z") }));
    expect(rowsOf("Recent")).toEqual(["c1"]);
    rerender(sidebar({ ...props, loadedTo: 0 }));
    expect(rowsOf("Recent")).toEqual(["c1", "wf", "c2"]);
  });
});

describe("sidebar sections expand alike", () => {
  it("opens and folds Pinned and Recent through the same list and row motion, remembered", () => {
    // Folded from before, so each list mounts afresh when it opens.
    for (const section of ["pinned", "chats"]) localStorage.setItem(`mx_sidebar_${section}_open`, "0");
    const { unmount } = render(
      sidebar({
        workflows: [workflow("wf-1", "Deploy")],
        conversations: [
          conversation("c-1", "First chat"),
          conversation("p-1", "Pin one", { isPinned: true }),
          conversation("p-2", "Pin two", { isPinned: true }),
        ],
      }),
    );
    motionSpies.sectionListMotion.mockClear();
    motionSpies.rowMotion.mockClear();
    for (const name of ["Pinned", "Recent"]) fireEvent.click(screen.getByRole("button", { name }));

    for (const name of ["Pinned", "Recent"]) {
      // The same list wrapper (fade-and-drop) and the same staggered rows.
      expect(listOf(name)).toHaveAttribute("data-motion", "section-list");
      expect(listOf(name)!.querySelectorAll('[data-motion="row"]')).toHaveLength(2);
    }
    expect(motionSpies.sectionListMotion).toHaveBeenCalled();
    // Every row of both lists got its staggered entrance, by its index.
    const indexes = motionSpies.rowMotion.mock.calls.map(([, index]) => index);
    expect(indexes.filter((index) => index === 0).length).toBeGreaterThanOrEqual(2);
    expect(indexes.filter((index) => index === 1).length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole("button", { name: "Recent" }));
    unmount();
    render(sidebar());
    expect(screen.getByRole("button", { name: "Recent" })).toHaveAttribute("aria-expanded", "false");
  });

  it("marks the open page and the selected row each in place, apart", () => {
    render(
      sidebar({
        workflows: [workflow("wf-1", "Deploy")],
        activeWorkflowId: "wf-1",
        activePage: "agents",
        onOpenAgents: () => {},
      }),
    );
    const page = document.querySelector<HTMLElement>('[data-indicator="page"]');
    const row = document.querySelector<HTMLElement>('[data-indicator="row"]');
    expect(page).not.toBeNull();
    expect(row).not.toBeNull();
    // Each sits inside its own entry — nothing shared that could slide between them.
    expect(page).not.toBe(row);
    expect(page!.closest("button")).not.toBe(row!.closest("button"));
  });
});
