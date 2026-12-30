// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

// The bridge does not exist yet for plan 41: every call the hook makes is a
// mock, and the sockets hand their frame callbacks to the test.
const api = vi.hoisted(() => ({
  listConversationTasks: vi.fn(),
  connectConversationChannel: vi.fn(),
  connectTaskStream: vi.fn(),
  cancelAsyncTask: vi.fn(),
  resumeAsyncTask: vi.fn(),
  deleteQueuedMessage: vi.fn(),
}));
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...api,
}));

import { ComposerTaskNotices } from "@/features/chat/components/ComposerTaskNotices";
import { TaskNoticeRow } from "@/features/chat/components/message_parts/TaskNoticeRow";
import { TaskSidePanel } from "@/features/chat/components/message_parts/TaskSidePanel";
import { TaskTreeCards } from "@/features/chat/components/message_parts/TaskTreeCards";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import {
  BackgroundTasksContext,
  createInferenceHandlers,
  foldTimeline,
  useBackgroundTasks,
  type BackgroundTasksContextValue,
} from "@/features/inference";
import {
  applyTaskActivity,
  applyTaskFrame,
  applyTaskSocketFrame,
  createTaskTree,
  requestTaskStop,
} from "@/features/inference/taskTree";
import { AsyncTaskSchema } from "@/shared/lib/schemas";
import type {
  AsyncTask,
  AsyncTaskTreeState,
  ConversationChannelFrame,
  ConversationDetail,
  MessageOut,
} from "@/shared/lib/types";

const CONV = "conv-1";
const T0 = Date.now();

function task(id: string, overrides: Record<string, unknown> = {}): AsyncTask {
  return AsyncTaskSchema.parse({
    task_id: id,
    conversation_id: CONV,
    spawned_by_message_id: "msg-ai-1",
    name: "researcher",
    description: "Find the sources",
    status: "running",
    started_at: T0,
    ...overrides,
  });
}

function treeOf(...tasks: AsyncTask[]): AsyncTaskTreeState {
  return tasks.reduce(
    (tree, item) => applyTaskFrame(tree, item, "TASK_STARTED", T0),
    createTaskTree(CONV),
  );
}

function contextValue(
  tree: AsyncTaskTreeState,
  overrides: Partial<BackgroundTasksContextValue> = {},
): BackgroundTasksContextValue {
  return {
    tree,
    openTaskId: null,
    openTask: vi.fn(),
    viewTask: vi.fn(),
    viewTasks: vi.fn(),
    stopTask: vi.fn(async () => {}),
    resumeTask: vi.fn(async () => {}),
    isDecisionSent: () => false,
    ...overrides,
  };
}

function withTasks(value: BackgroundTasksContextValue, node: Parameters<typeof render>[0]) {
  return <BackgroundTasksContext.Provider value={value}>{node}</BackgroundTasksContext.Provider>;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("task tree cards", () => {
  it("draws the subtree with a Stop on each active row; Stop does not open the card", () => {
    const tree = treeOf(
      task("root"),
      task("child", { parent_task_id: "root", name: "fact-checker", status: "waiting" }),
      task("done", { parent_task_id: "root", name: "summarizer", status: "success" }),
    );
    const value = contextValue(tree);
    render(withTasks(value, <TaskTreeCards roots={[tree.tasks.root]} tasks={value} />));

    const stopRoot = screen.getByRole("button", { name: "Stop researcher" });
    fireEvent.click(stopRoot);
    expect(value.stopTask).toHaveBeenCalledWith("root");
    expect(value.openTask).not.toHaveBeenCalled();

    // The waiting child is active too; the settled one has no Stop.
    expect(screen.getByRole("button", { name: "Stop fact-checker" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop summarizer" })).toBeNull();

    // A card opens the drill-down, at any depth.
    fireEvent.click(screen.getByRole("button", { name: /^Open Fact Checker/ }));
    expect(value.openTask).toHaveBeenCalledWith("child");
    expect(
      screen.getByRole("button", { name: /^Open Fact Checker, Awaiting approval/ }),
    ).toBeTruthy();
  });

  it("says what a task does now, that it writes, and what it needs", () => {
    const doing = (tree: AsyncTaskTreeState) => {
      const { container, unmount } = render(withTasks(contextValue(tree), <TaskTreeCards roots={[tree.tasks.root]} tasks={contextValue(tree)} />));
      const text = container.textContent;
      unmount();
      return text;
    };
    const working = treeOf(task("root"));
    // Nothing said yet: what it was asked.
    expect(doing(working)).toContain("Find the sources");
    const reading = applyTaskActivity(working, "root", { kind: "tool", name: "write_file", args: { file_path: "/rome.md" } });
    expect(doing(reading)).toContain("Write rome.md");
    expect(doing(applyTaskActivity(reading, "root", { kind: "writing" }))).toContain("Typing");
    // How it stands wins over the last thing it did.
    const waiting = applyTaskFrame(reading, task("root", { status: "waiting" }), "TASK_STATUS", T0);
    expect(doing(waiting)).toContain("Needs your approval");
    const stopped = applyTaskFrame(reading, task("root", { status: "cancelled" }), "TASK_SETTLED", T0);
    expect(doing(stopped)).toContain("Stopped");
  });

  it("shows a disabled Stopping… while the cancel is in flight", () => {
    const tree = requestTaskStop(treeOf(task("root")), "root", T0);
    const value = contextValue(tree);
    render(withTasks(value, <TaskTreeCards roots={[tree.tasks.root]} tasks={value} />));
    const stopping = screen.getByRole("button", { name: "Stopping researcher" });
    expect(stopping).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Open Researcher, Stopping/ })).toBeTruthy();
  });
});

describe("a run's timeline with a launched task", () => {
  it("renders the task's card live from the tree", () => {
    const timeline = foldTimeline([
      { type: "TEXT_MESSAGE_CONTENT", delta: "On it." },
      { type: "CUSTOM", name: "TASK_LAUNCHED", value: { task_id: "root", name: "researcher" } },
    ]);
    const tree = treeOf(task("root", { status: "waiting_children" }));
    render(
      withTasks(
        contextValue(tree),
        <TimelineSequence
          timeline={finalizeLike(timeline)}
          runId="msg-ai-1"
          isStreaming={false}
          expandedThinking={{}}
          onToggleThinking={() => {}}
        />,
      ),
    );
    // The run is over, the task is not: its card still reads its own status.
    expect(
      screen.getByRole("button", { name: /^Open Researcher, Sub-agents working/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop researcher" })).toBeInTheDocument();
  });

  it("shows the launch alone, with no guessed status, when the tree does not know the task", () => {
    const timeline = foldTimeline(
      [{ type: "CUSTOM", name: "TASK_LAUNCHED", value: { task_id: "x", name: "writer" } }],
      { status: "completed" },
    );
    render(
      <TimelineSequence
        timeline={timeline}
        runId="m"
        isStreaming={false}
        expandedThinking={{}}
        onToggleThinking={() => {}}
      />,
    );
    const card = screen.getByRole("button", { name: "Writer" });
    expect(card).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Stop/ })).toBeNull();
  });
});

// A settled run's timeline, as a reload reads it.
function finalizeLike(timeline: ReturnType<typeof foldTimeline>) {
  return { ...timeline, terminal: true, terminalStatus: "completed" as const };
}

describe("the drill-down", () => {
  it("opens on a nested task with its path, live events, approval card and Stop", async () => {
    let tree = treeOf(
      task("root"),
      task("leaf", {
        parent_task_id: "root",
        name: "fact-checker",
        status: "waiting",
        model: "gpt-5",
      }),
    );
    tree = applyTaskSocketFrame(
      tree,
      "leaf",
      {
        type: "snapshot",
        task: null,
        events: [
          { type: "TEXT_MESSAGE_CONTENT", delta: "Checking the claim." },
          {
            type: "CUSTOM",
            name: "HITL_INTERRUPT",
            value: {
              thread_id: "leaf",
              interrupt: {
                id: "int-1",
                value: { action_requests: [{ name: "execute", args: {} }] },
              },
            },
          },
        ],
      },
      T0,
    );
    const value = contextValue(tree, { openTaskId: "leaf" });
    render(withTasks(value, <TaskSidePanel />));

    const dialog = await screen.findByRole("dialog");
    // The path walks back up to the root; the root is a link.
    const path = within(dialog).getByRole("navigation", { name: "Task path" });
    fireEvent.click(within(path).getByRole("button", { name: "Researcher" }));
    expect(value.openTask).toHaveBeenCalledWith("root");

    expect(within(dialog).getByText("Checking the claim.")).toBeInTheDocument();
    expect(within(dialog).getByText("gpt-5")).toBeInTheDocument();

    fireEvent.click(within(dialog).getAllByRole("button", { name: "Allow" })[0]);
    await act(async () => {});
    expect(value.resumeTask).toHaveBeenCalledWith(
      "leaf",
      expect.objectContaining({
        interruptId: "int-1",
        threadId: "leaf",
        decision: "approve",
        decisions: [{ decision: "approve" }],
      }),
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Stop fact-checker" }));
    expect(value.stopTask).toHaveBeenCalledWith("leaf");
  });

  it("is closed while no task is open", () => {
    render(withTasks(contextValue(treeOf(task("root"))), <TaskSidePanel />));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("notice row", () => {
  const notice: MessageOut = {
    id: "n1",
    sender: "user",
    content: "",
    created_at: new Date(T0),
    updated_at: new Date(T0),
    attachments: [],
    kind: "task_notification",
    taskNotice: { taskId: "root", name: "researcher", status: "success", durationMs: 134_000 },
  };

  it("is the sub-agent's report, as a message that opens; its name opens the panel", () => {
    const value = contextValue(treeOf(task("root", { status: "success" })));
    const withReport = { ...notice, taskNotice: { ...notice.taskNotice!, text: "Rome has nine hills." } };
    const { container } = render(withTasks(value, <TaskNoticeRow message={withReport} />));
    expect(container).toHaveTextContent("Received report from Researcher");
    const toggle = screen.getByRole("button", { name: "Show or hide the message" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(container).toHaveTextContent("Rome has nine hills.");
    fireEvent.click(screen.getByRole("button", { name: "Researcher" }));
    expect(value.openTask).toHaveBeenCalledWith("root");
  });

  it("is the line alone where the report is not at hand, or there is none", () => {
    const { container, rerender } = render(<TaskNoticeRow message={notice} />);
    expect(container).toHaveTextContent("Received report from Researcher");
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<TaskNoticeRow message={{ ...notice, taskNotice: { ...notice.taskNotice!, status: "cancelled" } }} />);
    expect(container).toHaveTextContent("Researcher was stopped");
    rerender(<TaskNoticeRow message={{ ...notice, taskNotice: { ...notice.taskNotice!, status: "error" } }} />);
    expect(container).toHaveTextContent("Researcher failed");
  });
});

describe("composer notices", () => {
  it("shows the queued chip and cancels it with its ×", () => {
    const onCancel = vi.fn();
    render(
      <ComposerTaskNotices
        queuedMessages={[
          {
            id: "q1",
            content: "and check the 2025 numbers",
            attachmentCount: 0,
            commandName: null,
            queuedAt: T0,
          },
        ]}
        onCancelQueued={onCancel}
        onReview={() => {}}
      />,
    );
    const chip = screen.getByRole("status");
    expect(within(chip).getByText("Queued")).toBeInTheDocument();
    expect(within(chip).getByText("and check the 2025 numbers")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel the queued message: and check the 2025 numbers" }),
    );
    expect(onCancel).toHaveBeenCalledWith("q1");
  });

  it("stacks several queued messages, in order, each with its own ×", async () => {
    const onCancel = vi.fn();
    const line = (id: string, content: string) => ({
      id,
      content,
      attachmentCount: 0,
      commandName: null,
      queuedAt: T0,
    });
    render(
      <ComposerTaskNotices
        queuedMessages={[line("a", "only 2025"), line("b", "and in euros"), line("c", "shorter")]}
        onCancelQueued={onCancel}
        onReview={() => {}}
        onSendNow={() => {}}
      />,
    );
    const stack = screen.getByRole("status", { name: "3 queued messages" });
    expect(within(stack).getByText("Queued")).toBeInTheDocument();
    // The stack folds to its header and opens again.
    fireEvent.click(within(stack).getByRole("button", { name: "Hide the queued messages" }));
    // The list folds away with a height animation before it leaves the DOM.
    await waitFor(() => expect(within(stack).queryAllByRole("listitem")).toHaveLength(0));
    fireEvent.click(within(stack).getByRole("button", { name: "Show the queued messages" }));
    expect(within(stack).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "1only 2025",
      "2and in euros",
      "3shorter",
    ]);
    expect(
      screen.getByRole("button", { name: "Send now: stop the answer and send these 3 messages" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel the queued message: and in euros" }));
    expect(onCancel).toHaveBeenCalledWith("b");
  });

  it("says which task waits for an approval and leads to it", () => {
    const onReview = vi.fn();
    const value = contextValue(treeOf(task("w", { name: "fact-checker", status: "waiting" })));
    render(withTasks(value, <ComposerTaskNotices queuedMessages={[]} onCancelQueued={() => {}} onReview={onReview} />));
    expect(screen.getByRole("status")).toHaveTextContent("Fact Checker is waiting for your approval");
    fireEvent.click(screen.getByRole("button", { name: "Review fact-checker's approval" }));
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it("is one line however many tasks wait", () => {
    const value = contextValue(treeOf(...["a", "b", "c"].map((id) => task(id, { status: "waiting" })), task("r")));
    render(withTasks(value, <ComposerTaskNotices queuedMessages={[]} onCancelQueued={() => {}} onReview={() => {}} />));
    expect(screen.getByRole("status")).toHaveTextContent("3 agents are waiting for your approval");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Review the 3 approvals" })).toBeInTheDocument();
  });
});

describe("useBackgroundTasks", () => {
  let channelFrame: (frame: ConversationChannelFrame) => void = () => {};
  let channelOpened: () => void = () => {};

  beforeEach(() => {
    api.listConversationTasks.mockResolvedValue([task("root")]);
    api.connectConversationChannel.mockImplementation(
      (
        _user: string,
        _conv: string,
        onFrame: (frame: ConversationChannelFrame) => void,
        options: { onOpen: () => void },
      ) => {
        channelFrame = onFrame;
        channelOpened = options.onOpen;
        return new Promise(() => {});
      },
    );
    api.connectTaskStream.mockImplementation(() => new Promise(() => {}));
  });

  function mount(onRunStarted = vi.fn(), toast = vi.fn(), onConversationsChanged = vi.fn()) {
    const hook = renderHook(() =>
      useBackgroundTasks({ userId: "u-1", conversationId: CONV, onRunStarted, onConversationsChanged, toast }),
    );
    return { ...hook, onRunStarted, onConversationsChanged, toast };
  }

  it("hydrates on open, then follows the channel's frames", async () => {
    const { result } = mount();
    await act(async () => {});
    expect(api.listConversationTasks).toHaveBeenCalledWith("u-1", CONV, expect.anything());
    expect(result.current.tree.tasks.root.status).toBe("running");
    act(() =>
      channelFrame({
        type: "task",
        event: "TASK_SETTLED",
        task: task("root", { status: "success" }),
      }),
    );
    expect(result.current.tree.tasks.root.status).toBe("success");
  });

  it("hands over the conversations the agent started or changed", async () => {
    const { onConversationsChanged } = mount();
    await act(async () => {});
    act(() => channelFrame({ type: "conversations", conversations: [{ id: "c-2" }] as never, run: null }));
    expect(onConversationsChanged).toHaveBeenCalledWith([{ id: "c-2" }], null);
  });

  it("says when the channel opens, so the caller reads what was announced before", async () => {
    const onChannelOpen = vi.fn();
    renderHook(() =>
      useBackgroundTasks({
        userId: "u-1",
        conversationId: CONV,
        onRunStarted: vi.fn(),
        onConversationsChanged: vi.fn(),
        onChannelOpen,
        toast: vi.fn(),
      }),
    );
    await act(async () => channelOpened());
    expect(onChannelOpen).toHaveBeenCalledTimes(1);
  });

  it("hands an announced run to onRunStarted, and a queued send's run clears the chip", async () => {
    const { result, onRunStarted } = mount();
    await act(async () => {});
    act(() =>
      result.current.holdQueuedMessages([
        { id: "q0", content: "next", attachmentCount: 0, commandName: null, queuedAt: T0 },
      ]),
    );
    expect(result.current.queuedMessages.map((m) => m.content)).toEqual(["next"]);
    const run = { id: "r2", conversationId: CONV } as never;
    act(() => channelFrame({ type: "run_started", run, fromQueue: false }));
    expect(onRunStarted).toHaveBeenCalledWith(run, { fromQueue: false });
    // A run starting does not clear the queue by itself: the `queue` frame
    // the bridge publishes first says what is left (later messages may wait).
    act(() => channelFrame({ type: "run_started", run, fromQueue: true }));
    expect(result.current.queuedMessages).toHaveLength(1);
    act(() =>
      channelFrame({
        type: "queue",
        queuedMessages: [
          { id: "q", content: "x", attachmentCount: 0, commandName: null, queuedAt: T0 },
          { id: "r", content: "y", attachmentCount: 0, commandName: null, queuedAt: T0 },
        ],
      }),
    );
    expect(result.current.queuedMessages.map((m) => m.id)).toEqual(["q", "r"]);
    act(() => channelFrame({ type: "queue", queuedMessages: [] }));
    expect(result.current.queuedMessages).toEqual([]);
  });

  it("stops optimistically, then reconciles from the cancel answer", async () => {
    let answer: (value: AsyncTask) => void = () => {};
    api.cancelAsyncTask.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = mount();
    await act(async () => {});
    let stopping: Promise<void> = Promise.resolve();
    act(() => {
      stopping = result.current.stopTask("root");
    });
    expect(result.current.tree.stopRequestedAt.root).toBeDefined();
    await act(async () => {
      answer(task("root", { status: "cancelled" }));
      await stopping;
    });
    expect(result.current.tree.tasks.root.status).toBe("cancelled");
  });

  it("rolls the stop back and says so when the cancel fails", async () => {
    api.cancelAsyncTask.mockRejectedValue(new Error("nope"));
    const { result, toast } = mount();
    await act(async () => {});
    await act(async () => {
      await result.current.stopTask("root");
    });
    expect(result.current.tree.stopRequestedAt.root).toBeUndefined();
    expect(toast).toHaveBeenCalled();
  });

  it("follows a waiting task's own socket, for its approval", async () => {
    api.listConversationTasks.mockResolvedValue([task("w", { status: "waiting" })]);
    mount();
    await act(async () => {});
    expect(api.connectTaskStream).toHaveBeenCalledWith(
      "u-1",
      "w",
      expect.any(Function),
      expect.objectContaining({ since: expect.any(Function) }),
    );
  });

  it("cancels the queued message optimistically and restores the chip on failure", async () => {
    api.deleteQueuedMessage.mockRejectedValue(Object.assign(new Error("down"), { status: 503 }));
    const { result } = mount();
    await act(async () => {});
    const held = { id: "q", content: "x", attachmentCount: 0, commandName: null, queuedAt: T0 };
    const other = { id: "r", content: "y", attachmentCount: 0, commandName: null, queuedAt: T0 };
    act(() => result.current.holdQueuedMessages([held, other]));
    await act(async () => {
      await result.current.cancelQueuedMessage("q");
    });
    expect(result.current.queuedMessages).toEqual([held, other]);

    api.deleteQueuedMessage.mockResolvedValue(undefined);
    let cancelled: unknown = null;
    await act(async () => {
      cancelled = await result.current.cancelQueuedMessage("q");
    });
    expect(api.deleteQueuedMessage).toHaveBeenLastCalledWith("u-1", CONV, "q");
    expect(cancelled).toEqual(held);
    expect(result.current.queuedMessages).toEqual([other]);
  });
});

describe("the send flow while a run streams", () => {
  it("queues the message instead of starting a run, with no optimistic bubble", async () => {
    const setMessages = vi.fn();
    const onMessageQueued = vi.fn();
    const queueInferenceSend = vi.fn(async () => ({
      queued: true as const,
      queuedMessages: [
        {
          id: "q1",
          content: "and check the 2025 numbers",
          attachmentCount: 0,
          commandName: null,
          queuedAt: T0,
        },
      ],
    }));
    const beginInferenceRun = vi.fn();
    const setShowAiTransition = vi.fn();
    const conversation = {
      id: CONV,
      agent: { id: "agent-1" },
      messages: [{ id: "u1", sender: "user", parentMessageId: null }],
    } as unknown as ConversationDetail;
    const { handleSendMessage } = createInferenceHandlers({
      userId: "u-1",
      selectedAgent: "agent-1",
      isPrivateMode: false,
      messages: conversation.messages as MessageOut[],
      attachments: [],
      agents: [],
      currentConversation: conversation,
      currentMessage: "and check the 2025 numbers",
      pendingCommand: null,
      isSendingMessage: false,
      setMessages,
      setCurrentMessage: vi.fn(),
      setPendingCommand: vi.fn(),
      setAttachments: vi.fn(),
      setIsSendingMessage: vi.fn(),
      setCurrentConversation: vi.fn(),
      setConversations: vi.fn(),
      toast: vi.fn(),
      setThinkingState: vi.fn(),
      setShowAiTransition,
      streamAbortRef: { current: null },
      beginInferenceRun,
      isConversationStreaming: true,
      queueInferenceSend,
      onMessageQueued,
    });
    await handleSendMessage();
    expect(queueInferenceSend).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "send", conversationId: CONV, parentMessageId: "u1" }),
    );
    expect(beginInferenceRun).not.toHaveBeenCalled();
    expect(setMessages).not.toHaveBeenCalled();
    expect(setShowAiTransition).not.toHaveBeenCalledWith(true);
    expect(onMessageQueued).toHaveBeenCalledWith([
      expect.objectContaining({ content: "and check the 2025 numbers" }),
    ]);
  });
});
