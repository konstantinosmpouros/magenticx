// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { AgentRunTimeline } from "@/features/chat/components/AgentRunTimeline";
import { useWorkedGroups } from "@/features/chat/hooks/useWorkedGroups";
import { groupAnswers, workedGroupLayout } from "@/features/chat/lib/answerGroups";
import {
  foldedDeliverables,
  formatWorkedDuration,
  groupHasRunningTask,
  hasRowContent,
  groupWorkedDurationMs,
  splitWholeBlocks,
  splitWorkedBlocks,
  workedDurationMs,
  workedTitle,
} from "@/features/chat/lib/workedRow";
import {
  BackgroundTasksContext,
  foldTimeline,
  type BackgroundTasksContextValue,
} from "@/features/inference";
import type { AsyncTask, MessageOut, RunTimeline, TimelineBlock, WorkedGroupView } from "@/shared/lib/types";

/**
 * The "Worked for 1m 12s" row an answer opens with. Pinned: which blocks fold
 * into it (everything up to the last step; the answer after it stays out;
 * a plain reply has no row), how long the run worked (the bridge's start/end,
 * else the event log's; approval waits never count), what the header says,
 * and that it is open while the run works and closed once it settles.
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

describe("splitWorkedBlocks", () => {
  it("gives a plain reply no row (case 1)", () => {
    expect(splitWorkedBlocks(kinds("content"))).toBeNull();
    expect(splitWorkedBlocks([])).toBeNull();
  });

  it("folds thinking + tool away and keeps the answer out (case 2)", () => {
    expect(splitWorkedBlocks(kinds("thinking", "content"))).toEqual({ steps: [0], final: [1] });
  });

  it("puts the text between steps inside; only the text after the last step stays out (case 4)", () => {
    // thinking, "Let me check…", tool:sql (a thinking block), "You have 42 orders."
    expect(splitWorkedBlocks(kinds("thinking", "content", "thinking", "content"))).toEqual({
      steps: [0, 1, 2],
      final: [3],
    });
  });

  it("puts a sub-agent card inside the row (case 5)", () => {
    expect(splitWorkedBlocks(kinds("thinking", "subagent", "content"))).toEqual({
      steps: [0, 1],
      final: [2],
    });
    expect(splitWorkedBlocks(kinds("subagent"))).toEqual({ steps: [0], final: [] });
  });

  it("never folds a deliverable away, even one the agent worked past", () => {
    expect(splitWorkedBlocks(kinds("thinking", "artifact", "thinking", "content", "chart"))).toEqual({
      steps: [0, 2],
      final: [1, 3, 4],
    });
  });

  it("does not count an empty thinking block as a step", () => {
    expect(splitWorkedBlocks([{ kind: "thinking", items: [] }, { kind: "content" }])).toBeNull();
  });
});

describe("foldedDeliverables", () => {
  it("gives a member before the last all its deliverables", () => {
    expect(foldedDeliverables(kinds("thinking", "artifact", "content", "chart"), false)).toEqual([1, 3]);
  });

  it("gives the last member only the deliverables its answer opens with", () => {
    // Lifted out of the row (1), then presented before its first words (3);
    // the one after the words (5) stays in the answer's own place.
    expect(
      foldedDeliverables(kinds("thinking", "artifact", "thinking", "artifact", "content", "artifact"), true),
    ).toEqual([1, 3]);
    expect(foldedDeliverables(kinds("artifact", "content"), true)).toEqual([0]);
  });
});

describe("the run's timing, from the event log", () => {
  it("records the first and last event, merged text included", () => {
    const timeline = foldTimeline([runStarted(0), thought("hm", 1), text("hi", 2, 12), runFinished(12)], {
      status: "completed",
    });
    expect(timeline.timing).toEqual({ firstAt: at(0), lastAt: at(12), waitMs: 0, waitingSince: null });
  });

  it("does not count the wait on an approval (case 3: 5s + 10 min wait + 10s)", () => {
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
    expect(timeline.timing?.waitMs).toBe(600_000);
    expect(timeline.timing?.waitingSince).toBeNull();
    expect(workedDurationMs({ timing: timeline.timing })).toBe(15_000);
  });

  it("waits until every interrupt of a batch is resolved", () => {
    const timeline = foldTimeline(
      [runStarted(0), hitl("a", 2), hitl("b", 2), resolved("a", 30), resolved("b", 62), text("done", 63)],
      { status: "completed" },
    );
    expect(timeline.timing?.waitMs).toBe(60_000);
  });

  it("ends a wait the log never resolved when the next leg starts", () => {
    // An old log that kept no BRIDGE_HITL_RESOLVED marker.
    const timeline = foldTimeline(
      [runStarted(0), hitl("old", 3), runFinished(3), runStarted(40), text("ok", 41, 45), runFinished(45)],
      { status: "completed" },
    );
    expect(timeline.timing?.waitMs).toBe(37_000);
    expect(workedDurationMs({ timing: timeline.timing })).toBe(8_000);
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
    expect(timeline.timing?.waitMs).toBe(20_000);
  });
});

describe("workedDurationMs", () => {
  const timing = { firstAt: at(2), lastAt: at(50), waitMs: 10_000, waitingSince: null };

  it("prefers the bridge's start and end, less the waits", () => {
    expect(
      workedDurationMs({ startedAt: new Date(at(0)), completedAt: new Date(at(60)), timing }),
    ).toBe(50_000);
  });

  it("falls back to the event log's first and last event", () => {
    expect(workedDurationMs({ startedAt: null, completedAt: null, timing })).toBe(38_000);
    expect(workedDurationMs({ startedAt: new Date(at(0)), timing })).toBe(40_000);
  });

  it("is null for an answer with no times at all (case 8)", () => {
    expect(workedDurationMs({})).toBeNull();
    expect(
      workedDurationMs({ timing: { firstAt: null, lastAt: null, waitMs: 0, waitingSince: null } }),
    ).toBeNull();
    expect(workedDurationMs({ startedAt: new Date("junk"), timing: null })).toBeNull();
  });

  it("runs to now while live, and stands still while the run waits", () => {
    const live = { firstAt: at(0), lastAt: at(5), waitMs: 0, waitingSince: null };
    expect(workedDurationMs({ timing: live, now: at(14) })).toBe(14_000);
    const waiting = { ...live, waitingSince: at(5) };
    expect(workedDurationMs({ timing: waiting, now: at(300) })).toBe(5_000);
  });

  it("does not count a wait the run was cancelled in", () => {
    const cancelled = { firstAt: at(0), lastAt: at(40), waitMs: 0, waitingSince: at(30) };
    expect(workedDurationMs({ completedAt: new Date(at(100)), timing: cancelled })).toBe(30_000);
  });
});

describe("the header's words", () => {
  it("words a settled duration like the thinking blocks", () => {
    expect(formatWorkedDuration(400)).toBe("<1s");
    expect(formatWorkedDuration(12_000)).toBe("12s");
    expect(formatWorkedDuration(72_000)).toBe("1m 12s");
    expect(formatWorkedDuration(3_900_000)).toBe("1h 5m");
  });

  it("says what the run did and how it ended (cases 2, 7, 8)", () => {
    expect(workedTitle({ durationMs: 12_000, status: "completed" })).toEqual({
      label: "Worked for",
      time: "12s",
      ended: null,
    });
    expect(workedTitle({ durationMs: 38_000, status: "cancelled" }).ended).toBe("Cancelled");
    expect(workedTitle({ durationMs: 38_000, status: "failed" }).ended).toBe("Failed");
    expect(workedTitle({ durationMs: null, status: "completed" })).toEqual({
      label: "Worked",
      time: null,
      ended: null,
    });
  });
});

describe("AgentRunTimeline's Worked row", () => {
  const message = (overrides: Partial<MessageOut> = {}): MessageOut => ({
    id: "m1",
    sender: "ai",
    created_at: new Date(at(0)),
    updated_at: new Date(at(0)),
    attachments: [],
    ...overrides,
  });

  const renderAnswer = (
    timeline: RunTimeline,
    {
      isStreaming = false,
      msg = message(),
      expanded = {},
    }: { isStreaming?: boolean; msg?: MessageOut; expanded?: Record<string, boolean> } = {},
  ) => {
    const onToggle = vi.fn();
    render(
      <AgentRunTimeline
        timeline={timeline}
        runId="m1"
        isStreaming={isStreaming}
        expandedThinking={expanded}
        onToggleThinking={onToggle}
        message={msg}
      />,
    );
    return onToggle;
  };

  const workedRun = [
    runStarted(0),
    thought("Looking at the orders table.", 1),
    { type: "THINKING_END", timestamp: at(2) },
    text("Let me check…", 2, 3),
    { type: "TEXT_MESSAGE_END", timestamp: at(3) },
    ...tool("t1", "sql", 4, 8),
    text("You have 42 orders.", 9, 12),
    runFinished(12),
  ];

  it("shows no row for a plain reply", () => {
    renderAnswer(foldTimeline([runStarted(0), text("Hello!", 1, 2), runFinished(2)], { status: "completed" }));
    expect(screen.getByText("Hello!")).toBeInTheDocument();
    expect(screen.queryByText(/Worked/)).toBeNull();
  });

  it("folds a settled run's steps away and keeps the answer in view", () => {
    const onToggle = renderAnswer(foldTimeline(workedRun, { status: "completed" }), {
      msg: message({ startedAt: new Date(at(0)), completedAt: new Date(at(72)) }),
    });
    const trigger = screen.getByRole("button", { name: /Worked for/ });
    expect(trigger).toHaveAccessibleName("Worked for 1m 12s");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("You have 42 orders.")).toBeInTheDocument();
    expect(screen.queryByText("Let me check…")).toBeNull();
    fireEvent.click(trigger);
    expect(onToggle).toHaveBeenCalledWith("m1:worked", true);
  });

  it("shows the steps once the user opened it", () => {
    renderAnswer(foldTimeline(workedRun, { status: "completed" }), { expanded: { "m1:worked": true } });
    expect(screen.getByRole("button", { name: /Worked for 12s/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Let me check…")).toBeInTheDocument();
    expect(screen.getByText("You have 42 orders.")).toBeInTheDocument();
  });

  it("draws no row while the run works: its steps stay flat, in view", () => {
    const live = foldTimeline(workedRun.slice(0, -2));
    renderAnswer(live, { isStreaming: true });
    expect(screen.queryByRole("button", { name: /Work/ })).toBeNull();
    expect(screen.getByText("Let me check…")).toBeInTheDocument();
  });

  it("says when the run was cancelled", () => {
    renderAnswer(foldTimeline(workedRun, { status: "cancelled" }));
    expect(screen.getByRole("button", { name: /Worked for 12s · Cancelled/ })).toBeInTheDocument();
  });

  it("says only Worked for an answer with no times", () => {
    renderAnswer(foldTimeline([], { status: "completed", legacyMessage: { thinking: ["[tool] sql"], content: "Old answer" } }));
    expect(screen.getByRole("button", { name: "Worked" })).toBeInTheDocument();
    expect(screen.getByText("Old answer")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// One row per answer group: an orchestrator's reply + its wake-ups
// ---------------------------------------------------------------------------

describe("one row per answer group", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const user = (id: string): MessageOut => ({
    id,
    sender: "user",
    content: "Draft a project update",
    created_at: new Date(at(0)),
    updated_at: new Date(at(0)),
    attachments: [],
  });
  const notice = (id: string, parent: string): MessageOut => ({
    id,
    sender: "user",
    kind: "task_notification",
    parentMessageId: parent,
    taskNotice: { taskId: "task-1", name: "general-purpose", status: "success", durationMs: 20_000 },
    created_at: new Date(at(20)),
    updated_at: new Date(at(20)),
    attachments: [],
  });
  const answer = (id: string, rawEvents: Record<string, unknown>[], window?: [number, number]): MessageOut => ({
    id,
    sender: "ai",
    created_at: new Date(at(0)),
    updated_at: new Date(at(0)),
    attachments: [],
    rawEvents,
    streamingStatus: "completed",
    ...(window ? { startedAt: new Date(at(window[0])), completedAt: new Date(at(window[1])) } : {}),
  });

  // Message 1: thinks, starts the task, writes a progress note (16s).
  const headEvents = [
    runStarted(0),
    thought("Delegating the draft.", 1),
    { type: "THINKING_END", timestamp: at(2) },
    ...tool("t1", "start_async_task", 3, 4),
    text("The sub-agent is drafting the update.", 5, 15),
    runFinished(16),
  ];
  // Message 2 (the wake-up): reads the file, answers (8s).
  const tailEvents = [
    runStarted(40),
    thought("**The draft is in**\n\nIt reads well.", 41),
    { type: "THINKING_END", timestamp: at(42) },
    ...tool("t2", "read_file", 43, 44),
    text("The fictional project update is ready.", 45, 48),
    runFinished(48),
  ];
  const head = answer("m1", headEvents, [0, 16]);
  const wake = notice("n1", "m1");
  const tail = answer("m2", tailEvents, [40, 48]);
  const conversation = [user("u1"), head, wake, tail];

  describe("workedGroupLayout", () => {
    it("gives a one-message answer a one-member entry", () => {
      const messages = [user("u1"), head];
      expect(workedGroupLayout(messages, groupAnswers(messages))).toEqual([
        { headId: "m1", items: [{ kind: "member", message: head, isTail: true }], latest: true },
      ]);
    });

    it("puts the notice between two members inside the group, in order", () => {
      const [layout] = workedGroupLayout(conversation, groupAnswers(conversation));
      expect(layout.items.map((item) => `${item.kind}:${item.message.id}`)).toEqual([
        "member:m1",
        "notice:n1",
        "member:m2",
      ]);
      expect(layout.items.at(-1)).toMatchObject({ isTail: true });
    });

    it("leaves out a notice whose wake-up has not joined, and is no longer latest after a user turn", () => {
      const pending = [user("u1"), head, wake];
      expect(workedGroupLayout(pending, groupAnswers(pending))[0].items).toHaveLength(1);
      const later = [...conversation, user("u2"), answer("m3", [text("Hi", 60, 61)])];
      const layouts = workedGroupLayout(later, groupAnswers(later));
      expect(layouts.map((layout) => [layout.headId, layout.latest])).toEqual([
        ["m1", false],
        ["m3", true],
      ]);
    });
  });

  const groupsOf = (
    messages: MessageOut[],
    streamingMessageId: string | null = null,
    liveTimeline: RunTimeline | null = null,
    tasks?: Record<string, AsyncTask>,
  ) =>
    renderHook(
      (props: { messages: MessageOut[] }) =>
        useWorkedGroups({
          messages: props.messages,
          places: groupAnswers(props.messages),
          streamingMessageId,
          liveTimeline,
          isStreaming: streamingMessageId !== null,
        }),
      {
        initialProps: { messages },
        wrapper: ({ children }: { children: ReactNode }) => (
          <BackgroundTasksContext.Provider
            value={tasks ? ({ tree: { tasks } } as unknown as BackgroundTasksContextValue) : null}
          >
            {children}
          </BackgroundTasksContext.Provider>
        ),
      },
    );

  describe("useWorkedGroups", () => {
    it("folds the later member and the notice into the head's row", () => {
      const { result } = groupsOf(conversation);
      const view = result.current.views.get("m1");
      expect(view?.folded).toBe(true);
      expect(view?.memberIds).toEqual(["m1", "m2"]);
      expect(result.current.foldedNoticeIds.has("n1")).toBe(true);
      expect(result.current.foldedMembers.get("m2")).toEqual({ isTail: true });
    });

    it("keeps a one-message group unfolded, and its notice a row of its own", () => {
      const { result } = groupsOf([user("u1"), head, wake]);
      expect(result.current.views.get("m1")?.folded).toBe(false);
      expect(result.current.foldedNoticeIds.size).toBe(0);
    });

    it("keeps a settled group's view across renders", () => {
      const { result, rerender } = groupsOf(conversation);
      const first = result.current.views.get("m1");
      rerender({ messages: [...conversation] });
      expect(result.current.views.get("m1")).toBe(first);
    });
  });

  describe("the group's time", () => {
    it("sums the members' worked times (16s + 8s)", () => {
      const legs = [head, tail].map((message) => ({
        startedAt: message.startedAt,
        completedAt: message.completedAt,
        timing: foldTimeline(message.rawEvents).timing,
        live: false,
      }));
      expect(groupWorkedDurationMs(legs, at(999))).toBe(24_000);
    });

    it("adds a live wake-up's running time, and stands still while it waits", () => {
      const settled = { startedAt: new Date(at(0)), completedAt: new Date(at(16)), live: false };
      const live = { timing: { firstAt: at(40), lastAt: at(42), waitMs: 0, waitingSince: null }, live: true };
      expect(groupWorkedDurationMs([settled, live], at(45))).toBe(21_000);
      const waiting = { ...live, timing: { ...live.timing, waitingSince: at(43) } };
      expect(groupWorkedDurationMs([settled, waiting], at(500))).toBe(19_000);
    });

    it("sums what is known, and is null only when no member has times", () => {
      const timed = { startedAt: new Date(at(0)), completedAt: new Date(at(5)), live: false };
      expect(groupWorkedDurationMs([{ live: false }, timed], 0)).toBe(5_000);
      expect(groupWorkedDurationMs([{ live: false }, { live: false }], 0)).toBeNull();
    });

    it("reads the group's background tasks", () => {
      const task = (status: AsyncTask["status"], by = "m1") =>
        ({ taskId: `t-${status}`, spawnedByMessageId: by, status }) as unknown as AsyncTask;
      expect(groupHasRunningTask({ a: task("running") }, ["m1"])).toBe(true);
      expect(groupHasRunningTask({ a: task("waiting") }, ["m1", "m2"])).toBe(true);
      expect(groupHasRunningTask({ a: task("success") }, ["m1"])).toBe(false);
      expect(groupHasRunningTask({ a: task("running", "other") }, ["m1"])).toBe(false);
    });

    it("folds a member before the last whole, deliverables aside", () => {
      expect(splitWholeBlocks(kinds("thinking", "content", "artifact", "content"))).toEqual({
        steps: [0, 1, 3],
        final: [2],
      });
    });
  });

  describe("rendering", () => {
    type MemberProps = {
      workedGroup?: WorkedGroupView;
      foldedInto?: "middle" | "tail";
      expanded?: Record<string, boolean>;
    };

    const renderMember = (message: MessageOut, props: MemberProps, tasks?: Record<string, AsyncTask>) => {
      const value = tasks ? ({ tree: { tasks } } as unknown as BackgroundTasksContextValue) : null;
      return render(
        <BackgroundTasksContext.Provider value={value}>
          <AgentRunTimeline
            timeline={foldTimeline(message.rawEvents, { status: message.streamingStatus ?? "completed" })}
            runId={message.id}
            isStreaming={false}
            expandedThinking={props.expanded ?? {}}
            onToggleThinking={() => {}}
            message={message}
            workedGroup={props.workedGroup}
            foldedInto={props.foldedInto}
          />
        </BackgroundTasksContext.Provider>,
      );
    };

    it("draws one collapsed row for the group, at the head, and only the tail's answer outside", () => {
      const view = groupsOf(conversation).result.current.views.get("m1");
      renderMember(head, { workedGroup: view });
      renderMember(tail, { foldedInto: "tail" });
      const rows = screen.getAllByRole("button", { name: /Worked/ });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toHaveTextContent("Worked for 24s");
      expect(rows[0]).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByText("The sub-agent is drafting the update.")).toBeNull();
      expect(screen.queryByText(/Received report from/)).toBeNull();
      expect(screen.getByText("The fictional project update is ready.")).toBeInTheDocument();
    });

    it("holds, opened, both members' steps and text and the notice, in order", () => {
      const view = groupsOf(conversation).result.current.views.get("m1");
      const { container } = renderMember(head, { workedGroup: view, expanded: { "m1:worked": true } });
      const inside = container.textContent ?? "";
      const order = ["The sub-agent is drafting the update.", "Received report from General Purpose", "The draft is in"];
      const positions = order.map((needle) => inside.indexOf(needle));
      expect(positions.every((position) => position >= 0)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      // The tail's answer is drawn by the tail, not inside the row.
      expect(inside).not.toContain("The fictional project update is ready.");
    });

    it("does not fold a group while a wake-up streams: every member stays flat", () => {
      const liveTail: MessageOut = { ...tail, streamingStatus: "running", completedAt: null };
      const liveTimeline = foldTimeline(tailEvents.slice(0, -2));
      const { result } = groupsOf([user("u1"), head, wake, liveTail], "m2", liveTimeline);
      expect(result.current.views.get("m1")?.folded).toBe(false);
      expect([...result.current.liveMembers].sort()).toEqual(["m1", "m2"]);
      expect(result.current.foldedNoticeIds.size).toBe(0);
    });

    it("does not fold while a background task the group started runs, then folds once it settles", () => {
      const running = { a: { taskId: "task-1", spawnedByMessageId: "m1", status: "running" } as unknown as AsyncTask };
      const live = groupsOf(conversation, null, null, running).result.current;
      expect(live.views.get("m1")?.folded).toBe(false);
      expect(live.liveMembers.has("m1")).toBe(true);
      const settled = groupsOf(conversation).result.current;
      expect(settled.views.get("m1")?.folded).toBe(true);
      expect(settled.liveMembers.size).toBe(0);
    });

    it("draws no row for a member of a live group", () => {
      render(
        <AgentRunTimeline
          timeline={foldTimeline(head.rawEvents, { status: "completed" })}
          runId={head.id}
          isStreaming={false}
          expandedThinking={{}}
          onToggleThinking={() => {}}
          message={head}
          flat
        />,
      );
      expect(screen.queryByRole("button", { name: /Work/ })).toBeNull();
      expect(screen.getByText("The sub-agent is drafting the update.")).toBeInTheDocument();
    });

    it("takes Cancelled from the group's last member", () => {
      const cancelledTail: MessageOut = { ...tail, streamingStatus: "cancelled" };
      const view = groupsOf([user("u1"), head, wake, cancelledTail]).result.current.views.get("m1");
      renderMember(head, { workedGroup: view });
      expect(screen.getByRole("button", { name: /Worked for 24s · Cancelled/ })).toBeInTheDocument();
    });
  });
});

describe("the agent's questions and the Worked for row", () => {
  // One `ask_user` question (or the research plan's Start / Narrow it / Change direction).
  const asked = (status: "pending" | "approved" | "rejected") => ({
    kind: "thinking" as const,
    items: [{ kind: "hitl", status, questions: [{ id: "q1", question: "Start this research plan?" }] }],
  });
  const work = { kind: "thinking" as const, items: [{ kind: "tool" }] };
  const answerText = { kind: "content" as const };
  const report = { kind: "research" as const };

  it("folds an answered or skipped question into the row, in its place in time", () => {
    for (const status of ["approved", "rejected"] as const) {
      const split = splitWorkedBlocks([work, asked(status), work, report, answerText], true);
      expect(split).toEqual({ steps: [0, 1, 2], final: [3, 4] });
    }
  });

  it("keeps only a question still waiting outside the row, until it is answered", () => {
    const live = splitWorkedBlocks([work, asked("pending")]);
    expect(live).toEqual({ steps: [0], final: [1] });
    expect(splitWorkedBlocks([work, asked("approved"), work])).toEqual({ steps: [0, 1, 2], final: [] });
  });

  it("folds a question whose wait expired (the run ended) like an answered one", () => {
    expect(splitWorkedBlocks([work, asked("pending"), answerText], true)).toEqual({ steps: [0, 1], final: [2] });
  });

  it("gives an answer that only asked one row with the question in it", () => {
    expect(splitWorkedBlocks([asked("approved"), answerText], true)).toEqual({ steps: [0], final: [1] });
  });

  it("leaves no question standing alone between the work stretches of a folded answer", () => {
    expect(splitWholeBlocks([asked("approved"), answerText], true).final).toEqual([]);
    expect(hasRowContent([asked("approved"), answerText], false)).toBe(true);
    expect(foldedDeliverables([work, asked("approved"), report, answerText], true)).toEqual([2]);
  });
});
