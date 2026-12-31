// @vitest-environment happy-dom
import { act, render, renderHook, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  runScheduledTask: vi.fn(),
  updateScheduledTask: vi.fn(),
  listScheduledTasks: vi.fn(async () => [] as unknown[]),
  getSidebarConversations: vi.fn(async () => [] as unknown[]),
  getConversationGroups: vi.fn(async () => [] as unknown[]),
  connectSidebarChannel: vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/shared/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

import { ScheduleDialogs } from "@/features/automations/components/ScheduleDialogs";
import { useScheduleActions } from "@/features/automations/hooks/useScheduleActions";
import { mergeReadSchedules } from "@/features/automations/lib/scheduleList";
import { mergeLiveRow, useLiveSidebar } from "@/features/chat/hooks/useScreenSync";
import { ApiError } from "@/shared/lib/http";
import type { ConversationDetail, ConversationSummary, ScheduledTask } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { scheduleRun, scheduleTask } from "./scheduleFixture";

/**
 * The one list of schedules every screen shares: the frames change it, a read
 * never undoes what came meanwhile, and Run now shows at once and takes itself
 * back when the server refuses.
 */

const held = () => useWorkspaceStore.getState().scheduledTasks;
const chat = (over: Partial<ConversationSummary>) =>
  ({ id: "c1", title: "Chat", updated_at: "2026-12-30T10:00:00Z", ...over }) as ConversationSummary;

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({
    userId: "u1",
    scheduledTasks: [scheduleTask()],
    conversations: [],
    currentConversation: null,
  });
});

describe("the shared list", () => {
  it("takes a read in without undoing a frame, an edit or a deletion that came meanwhile", () => {
    const [same, edited, deleted] = ["a", "b", "c"].map((id) => scheduleTask({ id }));
    const before = [same, edited, deleted];
    const editedNow = { ...edited, title: "New" };
    const added = scheduleTask({ id: "d" });
    const read = before.map((task) => ({ ...task }));
    const merged = mergeReadSchedules([added, same, editedNow], read, before);
    expect(merged).toEqual([added, same, editedNow]);
    expect(merged[1]).toBe(same);
  });

  it("follows the frames, and reads the sidebar again when one is deleted", async () => {
    const { result } = renderHook(() =>
      useLiveSidebar({
        userId: "u1",
        conversationId: "c1",
        setConversations: useWorkspaceStore.getState().setConversations,
        onRow: vi.fn(),
      }),
    );
    const nested = chat({ id: "aside", nestedParentId: "run-1" });
    act(() => result.current.onFrame({ type: "scheduled_task", task: scheduleTask({ title: "Evening", nested: [nested] }) }));
    expect(held()).toMatchObject([{ id: "t1", title: "Evening" }]);

    // Its nested chat comes with the schedule's own frame: nothing to read.
    act(() => result.current.onFrame({ type: "conversation", conversation: nested }));
    expect(api.getSidebarConversations).not.toHaveBeenCalled();

    useWorkspaceStore.setState({ currentConversation: { id: "c1", scheduledTaskId: "t1" } as ConversationDetail });
    await act(async () => result.current.onFrame({ type: "scheduled_task_removed", taskId: "t1" }));
    expect(held()).toEqual([]);
    expect(useWorkspaceStore.getState().currentConversation?.scheduledTaskId).toBeNull();
    expect(api.getSidebarConversations).toHaveBeenCalledTimes(1);
  });

  it("keeps a schedule's chat out of the rows unless the user pinned or grouped it", () => {
    expect(mergeLiveRow([], chat({ scheduledTaskId: "t1" }), null)).toEqual([]);
    expect(mergeLiveRow([chat({})], chat({ scheduledTaskId: "t1" }), null)).toEqual([]);
    expect(mergeLiveRow([], chat({ scheduledTaskId: "t1", groupId: "g1" }), null)).toHaveLength(1);
  });
});

describe("Run now", () => {
  const actions = () => renderHook(() => useScheduleActions({ userId: "u1", remove: vi.fn() })).result;

  it("runs at once on screen, then leads to the run's chat", async () => {
    let answer: (run: unknown) => void = () => {};
    api.runScheduledTask.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const result = actions();
    let done: Promise<void> = Promise.resolve();
    act(() => void (done = result.current.actions.runNow(held()![0])));
    expect(held()![0].liveStatus).toBe("running");
    // A second press while it goes asks nothing.
    await act(async () => result.current.actions.runNow(held()![0]));
    expect(api.runScheduledTask).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer(scheduleRun({ status: "running", conversationId: "c9" }));
      await done;
    });
    expect(held()![0]).toMatchObject({ lastRunConversationId: "c9", liveStatus: "running" });
  });

  it("takes itself back and says why when the last run is still going", async () => {
    api.runScheduledTask.mockRejectedValue(new ApiError("Conflict", { status: 409 }));
    const before = held()![0];
    const result = actions();
    await act(async () => result.current.actions.runNow(before));
    expect(held()![0]).toBe(before);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not start the run",
        description: "Its last run is still going, or its chat is busy.",
      }),
    );
  });

  it("does not take back what a frame said meanwhile", async () => {
    const news = scheduleTask({ title: "From another device" });
    api.runScheduledTask.mockImplementation(async () => {
      useWorkspaceStore.setState({ scheduledTasks: [news] });
      throw new ApiError("Conflict", { status: 409 });
    });
    const result = actions();
    await act(async () => result.current.actions.runNow(held()![0]));
    expect(held()![0]).toBe(news);
  });
});

describe("deleting", () => {
  function Host({ task, remove }: { task: ScheduledTask; remove: () => Promise<void> }) {
    const { actions, dialogs } = useScheduleActions({ userId: "u1", remove });
    return (
      <>
        <button onClick={() => actions.askDelete(task)}>ask</button>
        <ScheduleDialogs agents={[]} {...dialogs} />
      </>
    );
  }

  it("asks whether its chats go too, and stays open when it failed", async () => {
    const remove = vi.fn(async () => {}).mockRejectedValueOnce(new Error("busy"));
    const task = scheduleTask({ lastRunConversationId: "c1" });
    render(<Host task={task} remove={remove} />);
    fireEvent.click(screen.getByText("ask"));
    fireEvent.click(await screen.findByRole("button", { name: "Delete with chats" }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(remove).toHaveBeenCalledWith(task, true);

    fireEvent.click(await screen.findByRole("button", { name: "Delete schedule" }));
    await waitFor(() => expect(remove).toHaveBeenLastCalledWith(task, false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("does not offer it before there is a chat", async () => {
    render(<Host task={scheduleTask()} remove={vi.fn(async () => {})} />);
    fireEvent.click(screen.getByText("ask"));
    expect(await screen.findByRole("button", { name: "Delete schedule" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete with chats" })).toBeNull();
  });
});
