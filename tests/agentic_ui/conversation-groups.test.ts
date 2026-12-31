// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationSummary } from "@/shared/lib/types";

/**
 * The groups' data on the web: a change shows at once and is put back when the
 * bridge refuses it, a deleted group gives its chats back to Recent, and Recent
 * goes on from the page after what is loaded, never repeating or skipping one.
 */
const api = vi.hoisted(() => ({
  createConversationGroup: vi.fn(),
  deleteConversationGroup: vi.fn(async () => undefined),
  orderConversationGroups: vi.fn(async () => []),
  renameConversationGroup: vi.fn(async () => []),
  setConversationGroup: vi.fn(async () => ({})),
  setWorkflowGroup: vi.fn(async () => undefined),
  getConversations: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);

const { createGroupHandlers } = await import("@/features/chat/handlers/groups");
const { createConversationHandlers } = await import("@/features/chat/handlers/conversations");
const { useWorkspaceStore } = await import("@/shared/stores/workspaceStore");
const { toConversationChannelFrame } = await import("@/shared/lib/schemas");

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-09T10:00:00Z");
/** A chat last used `days` ago. */
const chat = (id: string, days: number, over: Partial<ConversationSummary> = {}) =>
  ({ id, title: id, updated_at: new Date(NOW - days * DAY).toISOString(), ...over }) as ConversationSummary;
const state = () => useWorkspaceStore.getState();
const groupOf = (id: string) => state().conversations.find((row) => row.id === id)?.groupId;

const toast = vi.fn();
const dropDeletedConversation = vi.fn();
const handlers = () => createGroupHandlers({ userId: "u1", toast, dropDeletedConversation });

beforeEach(() => {
  vi.clearAllMocks();
  state().resetForAccountSwitch();
  state().setConversations([chat("a", 1, { groupId: "g1" }), chat("b", 2)]);
  state().setConversationGroups([
    { id: "g1", name: "Work", workflowIds: ["w"] },
    { id: "g2", name: "Trips", workflowIds: [] },
  ]);
});

describe("changing the groups", () => {
  it("moves a chat at once, and back when it is refused", async () => {
    api.setConversationGroup.mockRejectedValueOnce(new Error("no"));
    const moving = handlers().handleMoveConversationToGroup(state().conversations[1], "g2");
    expect(groupOf("b")).toBe("g2");
    await moving;
    expect(groupOf("b") ?? null).toBeNull();
    expect(toast).toHaveBeenCalledTimes(1);

    await handlers().handleMoveConversationToGroup(state().conversations[0], "g1");
    expect(api.setConversationGroup).toHaveBeenCalledTimes(1); // it is there already
  });

  it("keeps a workflow in one group", async () => {
    await handlers().handleMoveWorkflowToGroup("w", "g2");
    expect(state().conversationGroups?.map((group) => group.workflowIds)).toEqual([[], ["w"]]);
    await handlers().handleMoveWorkflowToGroup("w", null);
    expect(state().conversationGroups?.map((group) => group.workflowIds)).toEqual([[], []]);
  });

  it("puts a new one on top with its chat in it, once, also when the live list was first", async () => {
    const made = { id: "g3", name: "Ideas", workflowIds: [] };
    api.createConversationGroup.mockImplementation(async () => {
      state().setConversationGroups((groups) => [made, ...(groups ?? [])]);
      return made;
    });
    expect(await handlers().handleCreateGroup("Ideas", state().conversations[1])).toBe(true);
    expect(state().conversationGroups?.map((group) => group.id)).toEqual(["g3", "g1", "g2"]);
    expect(groupOf("b")).toBe("g3");
  });

  it("gives the chats of a deleted one back, and keeps it when the delete failed", async () => {
    api.deleteConversationGroup.mockRejectedValueOnce(new Error("no"));
    await expect(handlers().handleDeleteGroup("g1")).rejects.toThrow();
    expect(groupOf("a")).toBe("g1");
    await handlers().handleDeleteGroup("g1");
    expect(state().conversationGroups?.map((group) => group.id)).toEqual(["g2"]);
    expect(groupOf("a")).toBeNull();
  });

  it("takes the chats a group shows off the screen when they are deleted with it", async () => {
    state().setConversations([
      chat("a", 1, { groupId: "g1" }),
      chat("pinned", 1, { groupId: "g1", isPinned: true }),
      chat("other", 2, { groupId: "g2" }),
    ]);
    // The live list takes the row away before the request is answered.
    api.deleteConversationGroup.mockImplementationOnce(async () => {
      state().setConversations((rows) => rows.filter((row) => row.id !== "a"));
      return undefined;
    });
    await handlers().handleDeleteGroup("g1", true);
    expect(api.deleteConversationGroup).toHaveBeenCalledWith("u1", "g1", true);
    expect(dropDeletedConversation.mock.calls).toEqual([["a"]]);
  });

  it("puts the name and the order back when they are refused", async () => {
    api.renameConversationGroup.mockRejectedValueOnce(new Error("no"));
    api.orderConversationGroups.mockRejectedValueOnce(new Error("no"));
    const [work] = state().conversationGroups!;
    const renaming = handlers().handleRenameGroup(work, "Job");
    const ordering = handlers().handleOrderGroups(["g2", "g1"]);
    expect(state().conversationGroups?.map((group) => group.name)).toEqual(["Trips", "Job"]);
    await Promise.all([renaming, ordering]);
    expect(state().conversationGroups?.map((group) => group.name)).toEqual(["Work", "Trips"]);
  });

  it("reads the live frame with every group", () => {
    const groups = [{ id: "g", name: "Work", position: -1, workflowIds: ["w", 3] }, { name: "no id" }];
    expect(toConversationChannelFrame({ type: "conversation_groups", groups })).toEqual({
      type: "conversation_groups",
      groups: [{ id: "g", name: "Work", workflowIds: ["w"] }],
    });
    expect(toConversationChannelFrame({ type: "conversation_groups" })).toBeNull();
  });
});

describe("loading more of Recent", () => {
  const loadMore = () =>
    createConversationHandlers({
      userId: "u1",
      currentConversation: null,
      setConversations: state().setConversations,
      convHasMore: true,
      convIsLoadingMore: false,
      setConvIsLoadingMore: () => {},
      pageSize: 10,
      persistUIState: () => {},
      toast,
    } as unknown as Parameters<typeof createConversationHandlers>[0]).handleLoadMoreConversations();
  const days = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => chat(`d${from + i}`, from + i));

  it("asks for the page after the rows loaded, not counting pinned, grouped or older ones", async () => {
    state().setConversations([
      ...days(1, 40),
      chat("pin", 3, { isPinned: true }),
      chat("grouped", 4, { groupId: "g1" }),
      chat("unloaded", 45),
    ]);
    state().setConvLoadedTo(NOW - 40 * DAY);
    // It was taken out of a group: its own page brings it again.
    api.getConversations.mockResolvedValueOnce(days(41, 10).map((row, i) => (i === 4 ? chat("unloaded", 45) : row)));
    await loadMore();
    expect(api.getConversations).toHaveBeenCalledWith("u1", 5, 10);
    expect(state().convLoadedTo).toBe(NOW - 50 * DAY);
    expect(state().conversations.filter((row) => row.id === "unloaded")).toHaveLength(1);
    const times = state().conversations.map((row) => row.updated_at);
    expect(times).toEqual([...times].sort().reverse());

    api.getConversations.mockResolvedValueOnce(days(51, 3));
    await loadMore();
    expect(api.getConversations).toHaveBeenLastCalledWith("u1", 6, 10);
    expect(state().convLoadedTo).toBe(0); // a short page: that was all
  });

  it("goes on past a page that brings nothing new", async () => {
    state().setConversations(days(1, 45));
    state().setConvLoadedTo(NOW - 45 * DAY);
    api.getConversations.mockResolvedValueOnce(days(31, 10)).mockResolvedValueOnce(days(46, 10));
    await loadMore();
    expect(api.getConversations.mock.calls.map(([, page]) => page)).toEqual([5, 6]);
    expect(state().convLoadedTo).toBe(NOW - 55 * DAY);
  });
});
