// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ChatHeader from "@/features/chat/components/ChatHeader";
import ChatSidebar from "@/features/chat/components/ChatSidebar";
import { createConversationHandlers } from "@/features/chat/handlers/conversations";
import { createInferenceHandlers } from "@/features/inference";
import { deleteConversation } from "@/shared/lib/api";
import { transformSidebarRows } from "@/shared/lib/consts";
import type { Agent, ConversationDetail, ConversationSummary } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

vi.mock("@/shared/lib/api", async (original) => ({
  ...(await original<typeof import("@/shared/lib/api")>()),
  deleteConversation: vi.fn(async () => undefined),
}));

/**
 * Conversations nested under another (`/btw`): one flat list everywhere, grouped
 * only by the sidebar, where they sit under their parent and fold with its
 * chevron; they leave with the parent, and lead back to it from the header.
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

const interaction = () => ({
  isLogoHovered: false,
  handleSidebarMouseEnter: () => {},
  handleSidebarMouseLeave: () => {},
  toggleCollapsedOnBlankArea: () => {},
});

type SidebarProps = React.ComponentProps<typeof ChatSidebar>;

function sidebar(props: Partial<SidebarProps> = {}) {
  return (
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
}


const trip = conversation("p", "Trip to Rome", { updated_at: "2026-10-03T10:00:00Z" });
const other = conversation("o", "Budget", { updated_at: "2026-10-02T10:00:00Z" });
const nested = (id: string, title: string, created: string) =>
  conversation(id, title, { nestedParentId: "p", created_at: created });
const visa = nested("n2", "Visa needed?", "2026-10-03T12:00:00Z");
const metro = nested("n1", "Metro tickets", "2026-10-03T11:00:00Z");
const rows = [trip, other, visa, metro];
const titles = () =>
  [...document.querySelectorAll("[data-conversation-id]")].map((row) => row.getAttribute("data-conversation-id"));

beforeEach(() => localStorage.clear());

describe("the sidebar", () => {
  it("shows them under their parent, oldest first, on a line that ends at the last", () => {
    render(sidebar({ conversations: rows }));
    expect(titles()).toEqual(["p", "n1", "n2", "o"]);
    expect([...document.querySelectorAll("[data-nested-line]")].map((line) => line.getAttribute("data-nested-line"))).toEqual(["middle", "last"]);
  });

  it("folds them with the parent's chevron, which selects nothing, and remembers it", () => {
    const onSelect = vi.fn();
    const first = render(sidebar({ conversations: rows, onSelectConversation: onSelect }));
    expect(screen.getAllByRole("button", { name: "Hide nested conversations" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Hide nested conversations" }));
    expect(onSelect).not.toHaveBeenCalled();
    first.unmount();

    const second = render(sidebar({ conversations: rows }));
    expect(titles()).toEqual(["p", "o"]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Show nested conversations" }), { key: "Enter" });
    expect(titles()).toEqual(["p", "n1", "n2", "o"]);
    second.unmount();
  });

  it("the folded parent wears the unread mark of the one it hides", () => {
    localStorage.setItem("mx_sidebar_folded_chats", '["p"]');
    render(sidebar({ conversations: [trip, other, { ...visa, isUnread: true }] }));
    expect(screen.getByText("Unread").closest("button")!.textContent).toContain(trip.title);
  });

  it("opens a folded parent when one of them is opened", () => {
    localStorage.setItem("mx_sidebar_folded_chats", '["p"]');
    render(sidebar({ conversations: rows, currentConversationId: "n1" }));
    expect(titles()).toEqual(["p", "n1", "n2", "o"]);
  });

  it("they follow a pinned parent and cannot be pinned themselves", () => {
    render(sidebar({ conversations: [{ ...trip, isPinned: true }, other, visa] }));
    expect(titles()).toEqual(["p", "n2", "o"]);
    fireEvent.contextMenu(screen.getByText("Visa needed?").closest("button")!);
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem").map((item) => item.textContent);
    expect(items).toEqual(["Rename", "Mark as unread", "Archive", "Report", "Delete"]);
  });
});

it("a page of the list becomes flat rows, each parent before its own", () => {
  const wire = (id: string, more = {}) => ({ id, agent: { id: "a1", name: "Agent" }, created_at: "", updated_at: "", ...more });
  const flat = transformSidebarRows([wire("p", { nested: [wire("n1", { nestedParentId: "p" })] }), wire("o")]);
  expect(flat.map((row) => [row.id, row.nestedParentId])).toEqual([["p", null], ["n1", "p"], ["o", null]]);
});

describe("deleting", () => {
  const removing = async (id: string, currentId: string) => {
    let left: ConversationSummary[] = rows;
    const navigate = vi.fn();
    const row = rows.find((one) => one.id === currentId)!;
    const handlers = createConversationHandlers({
      userId: "u1",
      setConversations: (next: unknown) => (left = (next as (prev: ConversationSummary[]) => ConversationSummary[])(left)),
      currentConversation: { ...row, messages: [] } as unknown as ConversationDetail,
      navigate,
      toast: vi.fn(),
      persistUIState: vi.fn(),
    } as unknown as Parameters<typeof createConversationHandlers>[0]);
    await handlers.handleDeleteConversation(id);
    expect(deleteConversation).toHaveBeenCalledWith("u1", id);
    return { left: left.map((one) => one.id), to: navigate.mock.calls.flat() };
  };

  it("a parent takes them along, also off the screen", async () => {
    expect(await removing("p", "n1")).toEqual({ left: ["o"], to: ["/"] });
  });

  it("a nested one leads back to its parent, and leaves another chat on screen alone", async () => {
    expect(await removing("n1", "n1")).toEqual({ left: ["p", "o", "n2"], to: ["/c/p"] });
    expect(await removing("n1", "o")).toEqual({ left: ["p", "o", "n2"], to: [] });
  });
});

describe("/btw", () => {
  const ctx = (beginInferenceRun: unknown) => ({
    userId: "u1", selectedAgent: "", isPrivateMode: false, messages: [], attachments: [], agents: [],
    currentConversation: { id: "p", agent: { id: "a1" }, messages: [] }, currentMessage: "",
    // The parent is answering: the question does not wait for it.
    isSendingMessage: true, setMessages: vi.fn(), setCurrentMessage: vi.fn(), getQuote: () => null, setQuote: vi.fn(), setPendingCommand: vi.fn(),
    setAttachments: vi.fn(), setIsSendingMessage: vi.fn(), setCurrentConversation: vi.fn(), setConversations: vi.fn(),
    toast: vi.fn(), setThinkingState: vi.fn(), streamAbortRef: { current: null }, beginInferenceRun,
    openStartedConversation: vi.fn(),
  }) as unknown as Parameters<typeof createInferenceHandlers>[0];

  it("starts a conversation nested at the message on screen, and opens it", async () => {
    const detail = { id: "n9", nestedParentId: "p" };
    const c = ctx(vi.fn(async () => ({ detail })));
    await createInferenceHandlers(c).handleAskAside("m9", "Visa needed?");
    expect(c.beginInferenceRun).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "new", agentId: "a1", nestedIn: { conversationId: "p", messageId: "m9" },
        message: expect.objectContaining({ content: "Visa needed?" }) }),
    );
    expect(c.openStartedConversation).toHaveBeenCalledWith(detail);
    expect(c.setMessages).not.toHaveBeenCalled();
  });

  it("puts the question back in the composer when it cannot start", async () => {
    const c = ctx(vi.fn(async () => Promise.reject(new Error("x"))));
    await createInferenceHandlers(c).handleAskAside("m9", "Visa?");
    const put = vi.mocked(c.setCurrentMessage).mock.calls[0][0] as (draft: string) => string;
    expect([put(""), put("typed since")]).toEqual(["/btw Visa?", "typed since"]);
    expect(c.toast).toHaveBeenCalled();
    expect(c.openStartedConversation).not.toHaveBeenCalled();
  });
});

it("the header leads back to the parent, by name when it has one", () => {
  const onOpenParent = vi.fn();
  const header = (parentTitle?: string) => (
    <TooltipProvider>
      <SidebarProvider>
        <ChatHeader showPrivateToggle={false} isPrivateMode={false} onTogglePrivate={() => {}} onOpenParent={onOpenParent} parentTitle={parentTitle} />
      </SidebarProvider>
    </TooltipProvider>
  );
  const view = render(header("Trip to Rome"));
  fireEvent.click(screen.getByRole("button", { name: "Back to “Trip to Rome”" }));
  expect(onOpenParent).toHaveBeenCalled();
  view.rerender(header());
  expect(screen.getByRole("button", { name: "Back to “Main conversation”" })).toBeTruthy();
});
