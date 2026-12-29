// @vitest-environment happy-dom
import { createRef } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import ChatBody from "@/features/chat/components/ChatBody";
import { BackgroundTasksContext, foldTimeline, type BackgroundTasksContextValue } from "@/features/inference";
import { applyTaskFrame, createTaskTree } from "@/features/inference/taskTree";
import { AsyncTaskSchema } from "@/shared/lib/schemas";
import type { MessageOut } from "@/shared/lib/types";
import { TooltipProvider } from "@/shared/ui/tooltip";

/**
 * The plan at the foot of the chat: there while the latest answer works — a run
 * streams, or its background agents do between two runs — and gone once the
 * answer ends or another message is sent.
 */

const plan = (...steps: [string, string][]) => [
  {
    type: "CUSTOM",
    name: "PLAN_SNAPSHOT",
    value: { items: steps.map(([content, status]) => ({ content, status })), updated_at: 1 },
  },
];
const EVENTS = plan(["Find flights", "completed"], ["Choose museums", "in_progress"], ["Write it up", "pending"]);

const message = (id: string, sender: string, parent: string | null, extra: Partial<MessageOut> = {}): MessageOut =>
  ({
    id,
    sender,
    parentMessageId: parent,
    content: "",
    created_at: new Date(0),
    updated_at: new Date(0),
    attachments: [],
    ...extra,
  }) as MessageOut;

const QUESTION = message("u1", "user", null, { content: "Plan Rome" });
const ANSWER = message("a1", "ai", "u1", {
  streamingStatus: "completed",
  rawEvents: EVENTS as unknown as MessageOut["rawEvents"],
});

const tasks = (status: string) => {
  const task = AsyncTaskSchema.parse({
    conversation_id: "c",
    spawned_by_message_id: "a1",
    task_id: "t1",
    name: "museums",
    description: "Look at museums",
    status,
    started_at: Date.now(),
  });
  return {
    tree: applyTaskFrame(createTaskTree("c"), task, "TASK_STARTED", Date.now()),
    openTaskId: null,
    openTask: vi.fn(),
    viewTask: vi.fn(),
    viewTasks: vi.fn(),
    stopTask: vi.fn(),
    resumeTask: vi.fn(),
    isDecisionSent: () => false,
  } as unknown as BackgroundTasksContextValue;
};

function chat(messages: MessageOut[], { streaming = false, background = null as BackgroundTasksContextValue | null } = {}) {
  return (
    <MemoryRouter>
    <TooltipProvider>
      <BackgroundTasksContext.Provider value={background}>
        <ChatBody
          messages={messages}
          loadingConversation={false}
          expandedThinking={{}}
          isImageFile={() => false}
          onDownloadAttachment={vi.fn()}
          onPreviewAttachment={vi.fn()}
          onImageClick={vi.fn()}
          onToggleThinking={vi.fn()}
          copiedId={null}
          onCopy={vi.fn()}
          onLike={vi.fn()}
          onDislike={vi.fn()}
          stickyUserBarId={null}
          onFlashUserActionBar={vi.fn()}
          thinkingState={null}
          activeRunAssistantMessageId={streaming ? "a1" : null}
          messagesEndRef={createRef()}
          AgentIcon={(() => null) as never}
          isStreaming={streaming}
          liveTimeline={streaming ? foldTimeline(EVENTS as never, { status: null }) : null}
        />
      </BackgroundTasksContext.Provider>
    </TooltipProvider>
    </MemoryRouter>
  );
}

const card = () => screen.queryByTestId("live-plan");

describe("the plan under the working answer", () => {
  it("shows the steps while the answer streams, folds to the one in progress, and goes when it ends", async () => {
    const user = userEvent.setup();
    const { rerender } = render(chat([QUESTION, ANSWER], { streaming: true }));
    expect(within(card()!).getAllByRole("listitem").map((step) => step.textContent)).toEqual([
      "Find flights",
      "Choose museums",
      "Write it up",
    ]);
    const header = within(card()!).getByRole("button");
    expect(header).toHaveTextContent("1 of 3 done");
    await user.click(header);
    await waitFor(() => expect(within(card()!).queryByRole("list")).toBeNull());
    expect(header).toHaveTextContent("Choose museums");

    rerender(chat([QUESTION, ANSWER]));
    await waitFor(() => expect(card()).toBeNull());
  });

  it("stays, the step still in progress, while the answer's background agents work", async () => {
    const { rerender } = render(chat([QUESTION, ANSWER], { background: tasks("running") }));
    expect(within(card()!).getByText("Choose museums").closest("li")).toHaveAttribute("aria-current", "step");

    // Another message: that answer is behind, though its agents may still work.
    const next = message("u2", "user", "a1", { content: "And Naples?" });
    rerender(chat([QUESTION, ANSWER, next], { background: tasks("running") }));
    await waitFor(() => expect(card()).toBeNull());
  });

  it("is not there for an answer opened after it ended", () => {
    render(chat([QUESTION, ANSWER], { background: tasks("success") }));
    expect(card()).toBeNull();
  });
});
