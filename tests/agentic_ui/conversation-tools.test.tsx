// @vitest-environment happy-dom
/**
 * The agent's tools for the user's own conversations (plan 57): what the
 * approval card asks, what the step says, the row of a conversation it started
 * with where it stands, and how the sidebar takes the changes in.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { AgentRunTimeline } from "@/features/chat/components/AgentRunTimeline";
import { TaskNoticeRow } from "@/features/chat/components/message_parts/TaskNoticeRow";
import { ToolStepBody } from "@/features/chat/components/message_parts/ToolCallViews";
import { mergeChangedConversations } from "@/features/chat/hooks/useScreenSync";
import { approvalSentence, presentApprovalAction } from "@/features/chat/lib/approvalActions";
import { parseConversationList } from "@/features/chat/lib/conversationTools";
import { failureText } from "@/features/chat/lib/toolOutcome";
import { toolMeta, toolTitle } from "@/features/chat/lib/toolPresentation";
import { answerSummary } from "@/features/chat/lib/workSummary";
import { BackgroundTasksContext, foldTimeline, type BackgroundTasksContextValue } from "@/features/inference";
import { createTaskTree } from "@/features/inference/taskTree";
import { toConversationChannelFrame, toTaskNotice } from "@/shared/lib/schemas";
import type { ConversationSummary, MessageOut, TimelineToolExecution } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const TWO = [{ id: "a", title: "Trip" }, { id: "b", title: "Taxes" }];

const step = (name: string, result: unknown, args: unknown = {}): TimelineToolExecution =>
  ({
    kind: "tool", id: "t", toolCallId: "t", name, argsText: JSON.stringify(args), state: "output-available",
    result: typeof result === "string" ? result : JSON.stringify(result),
  }) as unknown as TimelineToolExecution;

const row = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary =>
  ({ id, title: id, isPrivate: false, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...over }) as ConversationSummary;

afterEach(() => act(() => useWorkspaceStore.getState().setConversations([])));

describe("the ask", () => {
  it.each([
    ["start_conversation", { title: "Hotels", message: "Find three" }, "New conversation", "Hotels"],
    ["rename_conversations", { conversations: [{ ...TWO[0], new_title: "Rome" }] }, "Rename", "Trip"],
    ["rename_conversations", { conversations: TWO.map((c) => ({ ...c, new_title: "x" })) }, "Rename 2 conversations", undefined],
    ["pin_conversations", { conversations: [TWO[0]] }, "Pin", "Trip"],
    ["pin_conversations", { conversations: TWO, pinned: false }, "Unpin 2 conversations", undefined],
    ["archive_conversations", { conversations: TWO }, "Archive 2 conversations", undefined],
    ["archive_conversations", { conversations: [TWO[1]], archived: false }, "Bring back from the archive", "Taxes"],
    ["list_conversations", {}, "Look at your conversations", undefined],
  ])("%s reads as a sentence", (toolName, args, verb, subject) => {
    const action = presentApprovalAction({ toolName, args } as never);
    expect(action.verb).toBe(verb);
    expect(action.subject?.text).toBe(subject);
    expect(approvalSentence(action)).toContain(verb);
    expect(toolTitle(toolName, args)).toBe(subject ? `${verb} “${subject}”` : verb);
  });

  it("lists every conversation it is about, old title beside new, as plain text", () => {
    const action = presentApprovalAction({
      toolName: "rename_conversations",
      args: { conversations: [{ id: "a", title: "[x](http://evil)", new_title: "Rome" }] },
    } as never);
    expect(action.detail).toEqual({ kind: "markdown", text: "- \\[x\\](http://evil) → **Rome**" });
    expect(presentApprovalAction({ toolName: "archive_conversations", args: { conversations: TWO } } as never).detail)
      .toEqual({ kind: "markdown", text: "- Trip\n- Taxes" });
  });

  it("shows the first message of a new conversation, and where it opens", () => {
    const action = presentApprovalAction({ toolName: "start_conversation", args: { title: "H", message: "Find three" } } as never);
    expect(action.meta).toEqual(["Opens under this one"]);
    expect(action.detail).toEqual({ kind: "markdown", text: "Find three" });
  });
});

describe("the step", () => {
  const partly = {
    status: "done",
    done: [{ id: "a", title: "Rome", was: "Trip" }],
    skipped: [{ id: "b", title: "Taxes", reason: "it is archived" }],
  };

  it("fails with the backend's reason", () => {
    expect(failureText(step("start_conversation", { status: "error", error: "At most 3." }))).toBe("At most 3.");
    expect(failureText(step("pin_conversations", partly))).toBeNull();
  });

  it("says how many were changed when some were left alone, and why", () => {
    const tool = step("rename_conversations", partly);
    expect(toolMeta(tool.name, {}, tool.result)).toBe("1 of 2");
    render(<ToolStepBody tool={tool} args={{}} isMcp={false} hasMeta={false} />);
    expect(screen.getByText("Trip")).toBeTruthy();
    expect(screen.getByText("Rome")).toBeTruthy();
    expect(screen.getByText(/it is archived/)).toBeTruthy();
  });

  it("reads the list", () => {
    const text = [
      "12 conversations, page 1 of 1. id | title | details",
      "- a | Trip | to Rome | last used 2026-12-20, created 2026-12-01; pinned",
    ].join("\n");
    expect(parseConversationList(text)).toEqual({ total: 12, rows: [{ id: "a", title: "Trip | to Rome", lastUsed: "2026-12-20" }] });
    expect(parseConversationList("No conversations found.")).toEqual({ total: 0, rows: [] });
    expect(parseConversationList("It could not be done right now.")).toBeNull();
  });
});

describe("a conversation it started", () => {
  const timeline = foldTimeline(
    [
      { type: "TOOL_CALL_START", toolCallId: "s1", toolCallName: "start_conversation" },
      { type: "TOOL_CALL_ARGS", toolCallId: "s1", delta: JSON.stringify({ title: "Hotels", message: "Find" }) },
      {
        type: "TOOL_CALL_RESULT", toolCallId: "s1",
        content: JSON.stringify({ status: "started", conversation_id: "n1", title: "Hotels" }),
      },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "It is on its way." },
    ],
    { status: "completed" },
  );
  const tasks = { tree: createTaskTree("c"), openTask: vi.fn(), viewTask: vi.fn() } as unknown as BackgroundTasksContextValue;
  const Opened = () => <p>opened {useParams().id}</p>;
  const draw = (context: BackgroundTasksContextValue | null, node = (
    <AgentRunTimeline timeline={timeline} runId="m1" isStreaming={false} expandedThinking={{}} onToggleThinking={() => {}} />
  )) =>
    render(
      <MemoryRouter initialEntries={["/"]}>
        <BackgroundTasksContext.Provider value={context}>
          <Routes>
            <Route path="/" element={node} />
            <Route path="/c/:id" element={<Opened />} />
          </Routes>
        </BackgroundTasksContext.Provider>
      </MemoryRouter>,
    );

  it("stays in view when the answer is done, says where it stands and opens it", () => {
    act(() => useWorkspaceStore.getState().setConversations([row("n1", { title: "Hotels", isStreaming: true })]));
    draw(tasks);
    const line = screen.getByRole("button", { name: /New conversation.*Hotels.*Working/ });
    act(() => useWorkspaceStore.getState().setConversations([row("n1", { title: "Hotels", isStreaming: true, isWaiting: true })]));
    expect(line.textContent).toContain("Waiting for you");
    act(() => useWorkspaceStore.getState().setConversations([row("n1", { title: "Rome hotels" })]));
    expect(line.textContent).toContain("Rome hotels");
    expect(line.textContent).toContain("Finished");
    fireEvent.click(line);
    expect(screen.getByText("opened n1")).toBeTruthy();
  });

  it("opens nothing in a shared view", () => {
    draw(null);
    expect(screen.getByText("Hotels")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Hotels/ })).toBeNull();
  });

  it("counts as one thing done", () => {
    expect(answerSummary(timeline.blocks)).toBe("Started 1 conversation");
  });

  it("comes back as a line that opens it", () => {
    const taskNotice = toTaskNotice({ task_id: "n1", conversation_id: "n1", name: "Rome hotels", status: "success", duration_ms: 120000 });
    draw(tasks, <TaskNoticeRow message={{ id: "x", taskNotice } as MessageOut} />);
    fireEvent.click(screen.getByText(/“Rome hotels” finished/));
    expect(screen.getByText("opened n1")).toBeTruthy();
  });
});

describe("the sidebar", () => {
  it("reads the frame, and drops one with nothing in it", () => {
    expect(toConversationChannelFrame({ type: "conversations", conversations: [{ id: "a" }], run: { id: "r" } }))
      .toEqual({ type: "conversations", conversations: [{ id: "a" }], run: { id: "r" } });
    expect(toConversationChannelFrame({ type: "conversations", conversations: [{ id: "a" }] })).toMatchObject({ run: null });
    expect(toConversationChannelFrame({ type: "conversations", conversations: [] })).toBeNull();
  });

  it("takes a rename in without touching a running answer", () => {
    const [mine] = mergeChangedConversations(
      [row("a", { isStreaming: true, activeRunId: "r" })],
      [row("a", { title: "New", isStreaming: false, activeRunId: null })],
    );
    expect(mine).toMatchObject({ title: "New", isStreaming: true, activeRunId: "r" });
  });

  it("drops an archived one with those under it", () => {
    const rows = [row("a"), row("a1", { nestedParentId: "a" }), row("b")];
    expect(mergeChangedConversations(rows, [row("a", { isArchived: true })]).map((r) => r.id)).toEqual(["b"]);
  });

  it("adds only what has a place here", () => {
    const ids = mergeChangedConversations(
      [row("a")],
      [row("n", { nestedParentId: "a" }), row("p", { isPinned: true }), row("old"), row("m", { nestedParentId: "gone" })],
    ).map((r) => r.id);
    expect(ids.sort()).toEqual(["a", "n", "p"]);
  });
});
