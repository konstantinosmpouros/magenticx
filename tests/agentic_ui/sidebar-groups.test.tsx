// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ChatSidebar from "@/features/chat/components/ChatSidebar";
import type { Agent, ConversationSummary, Workflow } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { r5Fields } from "./workflowFixture";

/**
 * The user's own groups in the sidebar.
 *
 * Pinned here: Pinned, the groups and Recent are apart and in that order, with a
 * pin over a group and nested chats beside their parent; a chat moves from its
 * menu or by dragging, a workflow by dragging; a new group is named in place;
 * renaming, folding and reordering; and deleting asks first.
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

const work = { id: "g1", name: "Work", workflowIds: ["wf-1"] };
const trips = { id: "g2", name: "Trips", workflowIds: [] as string[] };
const chats = [
  conversation("plan", "Plan", { groupId: "g1" }),
  conversation("side", "Side question", { nestedParentId: "plan" }),
  conversation("top", "On top", { groupId: "g1", isPinned: true }),
  conversation("free", "Free"),
];
const flows = [workflow("wf-1", "Deploy"), workflow("wf-2", "Report")];

const openMenu = (title: string) => {
  fireEvent.contextMenu(rowButton(title));
  const item = screen.getByRole("menuitem", { name: "Move to group" });
  // A submenu opens with the arrow key, as from the keyboard.
  act(() => item.focus());
  fireEvent.keyDown(item, { key: "ArrowRight" });
};
const field = () => screen.queryByRole("textbox", { name: "Group name" }) as HTMLInputElement | null;
const headings = () =>
  [...document.querySelectorAll('[data-sidebar="group-label"]')].map((heading) => heading.textContent);

/** Press on one element, move over another and let go there. */
const dragOnto = (from: Element, to: Element, { pointerType = "mouse", y = 100 } = {}) => {
  fireEvent.pointerDown(from, { pointerType, button: 0, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(to, { pointerType, clientX: 10, clientY: y });
  fireEvent.pointerUp(to, { pointerType, clientX: 10, clientY: y });
};
const section = (id: string) => document.querySelector(`[data-drop-section="${id}"]`)!;

beforeEach(() => localStorage.clear());

describe("the sections", () => {
  it("are Pinned, the groups in order, and Recent; nothing is in two", () => {
    render(sidebar({ conversations: chats, workflows: flows, groups: [work, trips] }));
    expect(headings()).toEqual(["Pinned", "Work", "Trips", "Recent"]);
    expect(rowsOf("Pinned")).toEqual(["top"]);
    expect(rowsOf("Work").sort()).toEqual(["plan", "side", "wf-1"]);
    expect(rowsOf("Trips")).toEqual([]);
    expect(within(section("g2") as HTMLElement).getByText("Drag chats here")).toBeInTheDocument();
    expect(rowsOf("Recent").sort()).toEqual(["free", "wf-2"]);
  });

  it("passes over a workflow that is gone, and hides what is in a group until the groups are read", () => {
    const props = { conversations: chats, workflows: [flows[1]] };
    const { rerender } = render(sidebar({ ...props, groups: null }));
    expect(rowsOf("Recent")).toEqual(["free"]);
    rerender(sidebar({ ...props, groups: [work] }));
    expect(rowsOf("Work")).toEqual(["plan", "side"]);
  });

  it("fold one by one, remembered", () => {
    const props = { conversations: chats, groups: [work, trips] };
    const { unmount } = render(sidebar(props));
    fireEvent.click(screen.getByRole("button", { name: "Work" }));
    unmount();
    render(sidebar(props));
    expect(screen.getByRole("button", { name: "Work" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Trips" })).toHaveAttribute("aria-expanded", "true");
  });
});

describe("moving a chat from its menu", () => {
  it("offers the groups with its own marked, and the way out", () => {
    const onMove = vi.fn();
    render(sidebar({ conversations: chats, groups: [work, trips], onMoveConversationToGroup: onMove }));
    openMenu("Plan");
    const choices = screen.getAllByRole("menuitemradio");
    expect(choices.map((one) => [one.textContent, one.getAttribute("aria-checked")])).toEqual([
      ["Work", "true"],
      ["Trips", "false"],
    ]);
    fireEvent.click(choices[1]);
    expect(onMove).toHaveBeenLastCalledWith(chats[0], "g2");

    openMenu("Plan");
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove from group" }));
    expect(onMove).toHaveBeenLastCalledWith(chats[0], null);
  });

  it("offers no way out to one in no group, and nothing to a nested one", () => {
    render(sidebar({ conversations: chats, groups: [work] }));
    openMenu("Free");
    expect(screen.queryByRole("menuitem", { name: "Remove from group" })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.contextMenu(rowButton("Side question"));
    expect(screen.queryByRole("menuitem", { name: "Move to group" })).toBeNull();
  });

  it("names a new group with the chat in it", async () => {
    const onCreate = vi.fn(async () => true);
    render(sidebar({ conversations: chats, groups: [work], onCreateGroup: onCreate }));
    openMenu("Free");
    fireEvent.click(screen.getByRole("menuitem", { name: "New group…" }));
    fireEvent.change(field()!, { target: { value: " Ideas " } });
    fireEvent.keyDown(field()!, { key: "Enter" });
    expect(onCreate).toHaveBeenCalledWith("Ideas", chats[3]);
    await waitFor(() => expect(field()).toBeNull());
  });
});

describe("a new group", () => {
  const open = (onCreateGroup = vi.fn(async (_name: string) => true)) => {
    render(sidebar({ conversations: chats, groups: [work], onCreateGroup }));
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    return onCreateGroup;
  };

  it("is named in place, above the others", async () => {
    const onCreate = open();
    expect(field()!.compareDocumentPosition(screen.getByRole("button", { name: "Work" }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    fireEvent.change(field()!, { target: { value: "Ideas" } });
    fireEvent.keyDown(field()!, { key: "Enter" });
    expect(onCreate).toHaveBeenCalledWith("Ideas", undefined);
    await waitFor(() => expect(field()).toBeNull());
  });

  it("is given up with Escape, an empty name or a press elsewhere", async () => {
    const onCreate = open();
    fireEvent.change(field()!, { target: { value: "Ideas" } });
    fireEvent.keyDown(field()!, { key: "Escape" });
    expect(field()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    fireEvent.change(field()!, { target: { value: "   " } });
    fireEvent.keyDown(field()!, { key: "Enter" });
    await waitFor(() => expect(field()).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    fireEvent.pointerDown(document.body);
    expect(field()).toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("keeps the name typed when it could not be made", async () => {
    open(vi.fn(async () => false));
    fireEvent.change(field()!, { target: { value: "Ideas" } });
    fireEvent.keyDown(field()!, { key: "Enter" });
    await waitFor(() => expect(field()).toHaveAttribute("aria-busy", "false"));
    expect(field()).toHaveValue("Ideas");
  });
});

describe("a group's own menu", () => {
  const openGroupMenu = (name: string) =>
    fireEvent.keyDown(screen.getByRole("button", { name: `Options for ${name}` }), { key: "Enter" });

  it("renames it in place", async () => {
    const onRename = vi.fn();
    render(sidebar({ groups: [work, trips], onRenameGroup: onRename }));
    openGroupMenu("Work");
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    expect(field()).toHaveValue("Work");
    fireEvent.change(field()!, { target: { value: "Job" } });
    fireEvent.keyDown(field()!, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith(work, "Job");
    await waitFor(() => expect(field()).toBeNull());
  });

  it("deletes it only once confirmed, saying that nothing in it goes", async () => {
    const onDelete = vi.fn(async () => {});
    render(sidebar({ groups: [work], onDeleteGroup: onDelete }));
    openGroupMenu("Work");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete group" }));
    const dialog = screen.getByRole("dialog", { name: "Delete “Work”?" });
    expect(dialog).toHaveTextContent("go back to Recent");
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete group" }));
    expect(onDelete).toHaveBeenCalledWith("g1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("deletes it with its chats as a second answer, which says how many go", async () => {
    const onDelete = vi.fn(async () => {});
    render(sidebar({ conversations: chats, groups: [work, trips], onDeleteGroup: onDelete }));
    openGroupMenu("Work");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete group" }));
    const dialog = screen.getByRole("dialog", { name: "Delete “Work”?" });
    // "Plan" alone: the pinned one stays, and the one nested under it is not counted.
    expect(dialog).toHaveTextContent("1 chat is deleted for good");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete with chats" }));
    expect(onDelete).toHaveBeenCalledWith("g1", true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("does not offer that for a group without chats", () => {
    render(sidebar({ conversations: chats, groups: [work, trips] }));
    openGroupMenu("Trips");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete group" }));
    expect(screen.queryByRole("button", { name: "Delete with chats" })).toBeNull();
  });
});

describe("dragging", () => {
  it("puts a chat or a workflow in a group, and back in Recent", () => {
    const onMove = vi.fn();
    const onMoveWorkflow = vi.fn();
    const onSelect = vi.fn();
    render(
      sidebar({
        conversations: chats,
        workflows: flows,
        groups: [work, trips],
        onMoveConversationToGroup: onMove,
        onMoveWorkflowToGroup: onMoveWorkflow,
        onSelectConversation: onSelect,
      }),
    );
    dragOnto(rowButton("Free"), screen.getByRole("button", { name: "Trips" }));
    expect(onMove).toHaveBeenLastCalledWith(chats[3], "g2");
    // The click a drag ends with opens nothing.
    fireEvent.click(rowButton("Free"));
    expect(onSelect).not.toHaveBeenCalled();

    dragOnto(rowButton("Plan"), rowButton("Report"));
    expect(onMove).toHaveBeenLastCalledWith(chats[0], null);
    dragOnto(rowButton("Report"), section("g1"));
    expect(onMoveWorkflow).toHaveBeenLastCalledWith("wf-2", "g1");
    dragOnto(rowButton("Deploy"), section("recent"));
    expect(onMoveWorkflow).toHaveBeenLastCalledWith("wf-1", null);
  });

  it("marks where it would go, and Escape gives up", () => {
    const onMove = vi.fn();
    render(sidebar({ conversations: chats, groups: [work, trips], onMoveConversationToGroup: onMove }));
    fireEvent.pointerDown(rowButton("Free"), { pointerType: "mouse", button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(section("g2"), { pointerType: "mouse", clientX: 10, clientY: 60 });
    expect(section("g2")).toHaveAttribute("data-drop-target");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(section("g2")).not.toHaveAttribute("data-drop-target");
    fireEvent.pointerUp(section("g2"), { pointerType: "mouse" });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("leaves a finger to scroll, a click to open, and pinned and nested chats where they are", () => {
    const onMove = vi.fn();
    render(sidebar({ conversations: chats, groups: [work, trips], onMoveConversationToGroup: onMove }));
    dragOnto(rowButton("Free"), section("g2"), { pointerType: "touch" });
    dragOnto(rowButton("On top"), section("g2"));
    dragOnto(rowButton("Side question"), section("g2"));
    fireEvent.pointerDown(rowButton("Free"), { pointerType: "mouse", button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(rowButton("Free"), { pointerType: "mouse", clientX: 2, clientY: 1 });
    fireEvent.pointerUp(rowButton("Free"), { pointerType: "mouse" });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("swaps a dragged group with the one it reaches, before it is let go", () => {
    // happy-dom lays nothing out: every group is 100px high, the first at the window's top.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    const onOrder = vi.fn();
    render(sidebar({ groups: [work, trips], onOrderGroups: onOrder }));
    const mouse = { pointerType: "mouse", button: 0, clientX: 0 };
    const press = () =>
      fireEvent.pointerDown(screen.getByRole("button", { name: "Work" }), { ...mouse, clientY: 24 });
    press();
    // Nearer to its own place than to the next one: nothing moves.
    fireEvent.pointerMove(document.body, { ...mouse, clientY: 70 });
    expect(headings()).toEqual(["Work", "Trips", "Recent"]);
    fireEvent.pointerMove(document.body, { ...mouse, clientY: 80 });
    expect(headings()).toEqual(["Trips", "Work", "Recent"]);
    fireEvent.pointerMove(document.body, { ...mouse, clientY: 30 });
    expect(headings()).toEqual(["Work", "Trips", "Recent"]);
    fireEvent.pointerUp(document.body, mouse);
    expect(onOrder).not.toHaveBeenCalled();

    press();
    fireEvent.pointerMove(document.body, { ...mouse, clientY: 90 });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(headings()).toEqual(["Work", "Trips", "Recent"]);
    fireEvent.pointerUp(document.body, mouse);
    expect(onOrder).not.toHaveBeenCalled();

    press();
    fireEvent.pointerMove(document.body, { ...mouse, clientY: 90 });
    fireEvent.pointerUp(document.body, mouse);
    expect(onOrder).toHaveBeenLastCalledWith(["g2", "g1"]);
    vi.restoreAllMocks();
  });

  it("puts the groups in another order with Alt and the arrows", () => {
    const onOrder = vi.fn();
    render(sidebar({ groups: [work, trips], onOrderGroups: onOrder }));
    const heading = (name: string) => screen.getByRole("button", { name });
    fireEvent.keyDown(heading("Trips"), { key: "ArrowUp", altKey: true });
    expect(onOrder).toHaveBeenLastCalledWith(["g2", "g1"]);
    onOrder.mockClear();
    fireEvent.keyDown(heading("Trips"), { key: "ArrowDown", altKey: true });
    expect(onOrder).not.toHaveBeenCalled();
  });
});
