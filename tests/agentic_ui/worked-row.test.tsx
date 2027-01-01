// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { AgentRunTimeline } from "@/features/chat/components/AgentRunTimeline";
import { useWorkingAnswer } from "@/features/chat/hooks/useWorkingAnswer";
import { groupAnswers } from "@/features/chat/lib/answerGroups";
import {
  formatWorkedDuration,
  groupHasRunningTask,
  stretchMs,
  workedMs,
  workStretches,
} from "@/features/chat/lib/workedRow";
import {
  BackgroundTasksContext,
  foldTimeline,
  type BackgroundTasksContextValue,
} from "@/features/inference";
import type { AsyncTask, MessageOut, RunTimeline, TimelineBlock } from "@/shared/lib/types";

/**
 * The rows an answer's work folds into, one per stretch: "Worked for 9s ·
 * 1 MCP tool", or "Thought for 4s". Pinned: only thoughts and tools fold,
 * and everything the agent wrote, and its sub-agents' cards, stay in view
 * wherever they stand; and how long a stretch took (waits on the user never
 * count).
 */

const T0 = 1_700_000_000_000;
const at = (seconds: number) => T0 + seconds * 1000;

const runStarted = (s: number) => ({ type: "RUN_STARTED", timestamp: at(s) });
const runFinished = (s: number) => ({ type: "RUN_FINISHED", timestamp: at(s) });
const thought = (text: string, s: number) => ({
  type: "THINKING_TEXT_MESSAGE_CONTENT",
  delta: text,
  timestamp: at(s),
});
const text = (delta: string, s: number, endS?: number) => ({
  type: "TEXT_MESSAGE_CONTENT",
  delta,
  timestamp: at(s),
  ...(endS === undefined ? {} : { timestampEnd: at(endS) }),
});
const tool = (id: string, name: string, s: number, resultS: number) => [
  { type: "TOOL_CALL_START", toolCallId: id, toolCallName: name, timestamp: at(s) },
  { type: "TOOL_CALL_END", toolCallId: id, timestamp: at(s) },
  { type: "TOOL_CALL_RESULT", toolCallId: id, content: "ok", timestamp: at(resultS) },
];
const hitl = (id: string, s: number) => ({
  type: "CUSTOM",
  name: "HITL_INTERRUPT",
  timestamp: at(s),
  value: {
    thread_id: "thread-1",
    interrupt: { id, value: { action_requests: [{ name: "sql", args: {} }] } },
  },
});
const resolved = (id: string, s: number) => ({
  type: "CUSTOM",
  name: "BRIDGE_HITL_RESOLVED",
  timestamp: at(s),
  value: { interrupt_id: id, decision: "approve" },
});

const kinds = (...list: TimelineBlock["kind"][]) =>
  list.map((kind) => (kind === "thinking" ? { kind, items: [{}] } : { kind }));

describe("workStretches", () => {
  const stretches = (...list: TimelineBlock["kind"][]) => workStretches(kinds(...list), true);

  it("gives a plain reply no row", () => {
    expect(stretches("content")).toEqual([{ shown: 0 }]);
    expect(stretches()).toEqual([]);
  });

  it("never folds what the agent wrote: a text ends one stretch and the next one is a row of its own", () => {
    expect(stretches("thinking", "content", "thinking", "content")).toEqual([
      { work: [0] },
      { shown: 1 },
      { work: [2] },
      { shown: 3 },
    ]);
  });

  it("puts what stands next to each other in one row", () => {
    expect(stretches("thinking", "thinking", "content")).toEqual([{ work: [0, 1] }, { shown: 2 }]);
  });

  it("keeps in view, in its place, everything that is not work", () => {
    const shown: TimelineBlock["kind"][] = [
      "subagent", "task_ref", "artifact", "chart", "workflow_build", "research", "started_conversation", "schedule", "compaction",
      "task_settled", "task_input", "agent_message", "agent_talk", "user_interjection",
    ];
    for (const kind of shown) {
      expect(stretches("thinking", kind, "thinking")).toEqual([{ work: [0] }, { shown: 1 }, { work: [2] }]);
    }
  });

  it("leaves out a thinking block with nothing in it", () => {
    expect(workStretches([{ kind: "thinking", items: [] }, { kind: "content" }], true)).toEqual([{ shown: 1 }]);
  });

  // One `ask_user` question (or the research plan's Start / Narrow it / Change direction).
  const asked = (status: "pending" | "approved" | "rejected") => ({
    kind: "thinking" as const,
    items: [{ kind: "hitl", status, questions: [{ id: "q1", question: "Start this research plan?" }] }],
  });
  const work = { kind: "thinking" as const, items: [{ kind: "tool" }] };

  it("folds an answered or skipped question with the work around it, never one still waiting", () => {
    expect(workStretches([work, asked("approved"), work], false)).toEqual([{ work: [0, 1, 2] }]);
    expect(workStretches([work, asked("rejected"), work], false)).toEqual([{ work: [0, 1, 2] }]);
    expect(workStretches([work, asked("pending")], false)).toEqual([{ work: [0] }, { shown: 1 }]);
    // Its wait expired: the run ended.
    expect(workStretches([work, asked("pending")], true)).toEqual([{ work: [0, 1] }]);
  });
});

describe("the run's timing, from the event log", () => {
  it("records a wait on an approval", () => {
    const timeline = foldTimeline(
      [
        runStarted(0),
        thought("plan", 1),
        ...tool("t1", "sql", 4, 4),
        hitl("int-1", 5),
        runFinished(5),
        resolved("int-1", 605),
        runStarted(605),
        ...tool("t2", "sql", 606, 610),
        text("You have 42 orders.", 611, 615),
        runFinished(615),
      ],
      { status: "completed" },
    );
    expect(timeline.timing?.waits).toEqual([{ from: at(5), to: at(605) }]);
    expect(timeline.timing?.waitingSince).toBeNull();
  });

  it("waits until every interrupt of a batch is resolved", () => {
    const timeline = foldTimeline(
      [runStarted(0), hitl("a", 2), hitl("b", 2), resolved("a", 30), resolved("b", 62), text("done", 63)],
      { status: "completed" },
    );
    expect(timeline.timing?.waits).toEqual([{ from: at(2), to: at(62) }]);
  });

  it("ends a wait the log never resolved when the next leg starts", () => {
    // An old log that kept no BRIDGE_HITL_RESOLVED marker.
    const timeline = foldTimeline(
      [runStarted(0), hitl("old", 3), runFinished(3), runStarted(40), text("ok", 41, 45), runFinished(45)],
      { status: "completed" },
    );
    expect(timeline.timing?.waits).toEqual([{ from: at(3), to: at(40) }]);
  });

  it("counts an approval raised inside a sub-agent too", () => {
    const sub = (event: Record<string, unknown>, s: number) => ({
      type: "CUSTOM",
      name: "SUBAGENT_EVENT",
      timestamp: at(s),
      value: { task_id: "task-1", namespace: ["writer"], event },
    });
    const timeline = foldTimeline(
      [
        runStarted(0),
        { type: "CUSTOM", name: "TASK_SUBAGENT", timestamp: at(1), value: { task_id: "task-1", subagent_type: "writer" } },
        sub(hitl("int-sub", 2), 2),
        sub(resolved("int-sub", 22), 22),
        text("written", 23, 25),
      ],
      { status: "completed" },
    );
    expect(timeline.timing?.waits).toEqual([{ from: at(2), to: at(22) }]);
  });
});

describe("how long a stretch took", () => {
  const timing = { lastAt: at(90), waits: [{ from: at(5), to: at(35) }], waitingSince: null };

  it("leaves out the waits on the user that fall inside it", () => {
    expect(workedMs({ startedAt: at(0), endedAt: at(40) }, timing)).toBe(10_000);
    expect(workedMs({ startedAt: at(30), endedAt: at(40) }, timing)).toBe(5_000);
    expect(workedMs({ startedAt: at(40), endedAt: at(50) }, timing)).toBe(10_000);
    expect(workedMs({ startedAt: at(40), endedAt: at(60) }, { ...timing, waitingSince: at(45) })).toBe(5_000);
  });

  it("is null without a start or an end", () => {
    expect(workedMs({ startedAt: at(0) }, timing)).toBeNull();
    expect(workedMs({}, null)).toBeNull();
  });

  it("adds its thinking blocks up", () => {
    expect(stretchMs([3_000, null, 2_000])).toBe(5_000);
    expect(stretchMs([null])).toBeNull();
  });

  it("is worded short, and not at all under a second", () => {
    expect(formatWorkedDuration(400)).toBeNull();
    expect(formatWorkedDuration(null)).toBeNull();
    expect(formatWorkedDuration(12_000)).toBe("12s");
    expect(formatWorkedDuration(72_000)).toBe("1m 12s");
    expect(formatWorkedDuration(3_900_000)).toBe("1h 5m");
  });
});

const message = (overrides: Partial<MessageOut> = {}): MessageOut => ({
  id: "m1",
  sender: "ai",
  created_at: new Date(at(0)),
  updated_at: new Date(at(0)),
  attachments: [],
  ...overrides,
});

const launched = (taskId: string, name: string, s: number) => ({
  type: "CUSTOM",
  name: "TASK_LAUNCHED",
  timestamp: at(s),
  value: { task_id: taskId, name, description: `Work of ${name}` },
});
const task = (overrides: Partial<AsyncTask>): AsyncTask =>
  ({ taskId: "task-1", name: "writer", spawnedByMessageId: "m1", status: "success", startedAt: at(5), settledAt: at(83), usage: {}, ...overrides }) as unknown as AsyncTask;

describe("AgentRunTimeline's rows", () => {
  const renderAnswer = (
    timeline: RunTimeline,
    {
      isStreaming = false,
      expanded = {},
      tasks,
    }: { isStreaming?: boolean; expanded?: Record<string, boolean>; tasks?: Record<string, AsyncTask> } = {},
  ) => {
    const onToggle = vi.fn();
    const value = tasks
      ? ({ tree: { tasks, nodes: {}, activity: {}, stopRequestedAt: {} }, openTask: vi.fn(), stopTask: vi.fn() } as unknown as BackgroundTasksContextValue)
      : null;
    const { container } = render(
      <BackgroundTasksContext.Provider value={value}>
        <AgentRunTimeline
          timeline={timeline}
          runId="m1"
          isStreaming={isStreaming}
          expandedThinking={expanded}
          onToggleThinking={onToggle}
          message={message()}
        />
      </BackgroundTasksContext.Provider>,
    );
    return { onToggle, container };
  };
  const rows = () => screen.getAllByRole("button", { name: /^(Worked|Thought)/ }).map((row) => row.textContent?.replace(/\s+/g, " "));

  const workedRun = [
    runStarted(0),
    thought("Looking at the orders table.", 1),
    { type: "THINKING_END", timestamp: at(3) },
    text("Let me check…", 3, 4),
    { type: "TEXT_MESSAGE_END", timestamp: at(4) },
    ...tool("t1", "execute", 5, 14),
    text("You have 42 orders.", 15, 18),
    runFinished(18),
  ];

  it("shows no row for a plain reply", () => {
    renderAnswer(foldTimeline([runStarted(0), text("Hello!", 1, 2), runFinished(2)], { status: "completed" }));
    expect(screen.getByText("Hello!")).toBeInTheDocument();
    expect(screen.queryByText(/Worked|Thought/)).toBeNull();
  });

  it("folds each stretch into a row of its own and keeps every text in view between them", () => {
    const { onToggle, container } = renderAnswer(foldTimeline(workedRun, { status: "completed" }));
    expect(rows()).toHaveLength(2);
    const shown = container.textContent ?? "";
    const order = ["Thought for 2s", "Let me check…", "Worked for", "1 command", "You have 42 orders."].map((words) => shown.indexOf(words));
    expect(order.every((place) => place >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(screen.queryByText("Looking at the orders table.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Thought for/ }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  // The live bug ("Lisbon Visit Best Season"): the whole answer was written, then the reports came.
  it("keeps the sub-agents' cards in view once they are done, and the answer written after them", () => {
    const events = [
      runStarted(0),
      thought("Three guides.", 1),
      { type: "THINKING_END", timestamp: at(4) },
      launched("task-1", "writer", 5),
      launched("task-2", "researcher", 5),
      text("Lisbon is best in May.", 6, 9),
      runFinished(9),
    ];
    const tasks = { "task-1": task({}), "task-2": task({ taskId: "task-2", name: "researcher", settledAt: at(20) }) };
    renderAnswer(foldTimeline(events, { status: "completed" }), { tasks });
    expect(rows()).toEqual(["Thought for 3s"]);
    expect(screen.getByText("Lisbon is best in May.")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-agent-card]")).toHaveLength(2);
  });

  it("says once, on its last work, when the run was cancelled", () => {
    renderAnswer(foldTimeline(workedRun, { status: "cancelled" }));
    expect(screen.getAllByRole("button", { name: /Cancelled/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /1 command · Cancelled/ })).toBeInTheDocument();
  });

  it("says only Worked for an answer with no times", () => {
    renderAnswer(foldTimeline([], { status: "completed", legacyMessage: { thinking: ["[tool] sql"], content: "Old answer" } }));
    expect(screen.getByRole("button", { name: /^(Worked|Reasoning)/ })).toBeInTheDocument();
    expect(screen.getByText("Old answer")).toBeInTheDocument();
  });
});

describe("the answer still being worked on", () => {
  const user = (id: string) => message({ id, sender: "user", content: "Draft a project update" });
  const answer = (id: string, rawEvents: Record<string, unknown>[]) => message({ id, rawEvents, streamingStatus: "completed" });
  const head = answer("m1", [runStarted(0), text("The sub-agent is drafting the update.", 5, 15), runFinished(16)]);
  const wake = message({
    id: "n1",
    sender: "user",
    kind: "task_notification",
    parentMessageId: "m1",
    taskNotice: { taskId: "task-1", name: "writer", status: "success", durationMs: 20_000 },
  });
  const tail = answer("m2", [runStarted(40), text("The update is ready.", 45, 48), runFinished(48)]);
  const conversation = [user("u1"), head, wake, tail];

  const working = (
    messages: MessageOut[],
    { streaming = null, live = null, tasks }: { streaming?: string | null; live?: RunTimeline | null; tasks?: Record<string, AsyncTask> } = {},
  ) =>
    renderHook(
      () =>
        useWorkingAnswer({
          messages,
          places: groupAnswers(messages),
          streamingMessageId: streaming,
          liveTimeline: live,
          isStreaming: streaming !== null,
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <BackgroundTasksContext.Provider value={tasks ? ({ tree: { tasks } } as unknown as BackgroundTasksContextValue) : null}>
            {children}
          </BackgroundTasksContext.Provider>
        ),
      },
    ).result.current;

  it("is none once everything is done", () => {
    expect(working(conversation)).toBeNull();
    expect(working(conversation, { tasks: { a: task({}) } })).toBeNull();
    expect(working([])).toBeNull();
  });

  it("is the whole answer while one of its messages streams", () => {
    const live = foldTimeline([runStarted(40), text("The update", 45, 46)]);
    const found = working(conversation, { streaming: "m2", live });
    expect(found?.map((member) => member.messageId)).toEqual(["m1", "m2"]);
    expect(found?.at(-1)?.timeline).toBe(live);
  });

  it("is the last answer while a sub-agent it started works, not one before a new question", () => {
    const tasks = { a: task({ status: "running", settledAt: null }) };
    expect(working(conversation, { tasks })?.[0].messageId).toBe("m1");
    expect(working([user("u1"), head, wake], { tasks })?.[0].messageId).toBe("m1");
    expect(working([...conversation, user("u2")], { tasks })).toBeNull();
  });

  it("reads the answer's background tasks", () => {
    expect(groupHasRunningTask({ a: task({ status: "waiting" }) }, ["m1", "m2"])).toBe(true);
    expect(groupHasRunningTask({ a: task({ status: "success" }) }, ["m1"])).toBe(false);
    expect(groupHasRunningTask({ a: task({ status: "running", spawnedByMessageId: "other" }) }, ["m1"])).toBe(false);
  });
});
