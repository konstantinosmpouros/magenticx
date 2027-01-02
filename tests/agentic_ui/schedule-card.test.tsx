// @vitest-environment happy-dom
/**
 * The card of a schedule the agent creates or changes: one card from the first
 * word of the call to the schedule that is on, which says it as it is now. A run
 * that begins by itself shows on it through the live frames, in every card of
 * that schedule; its words for time stay true without a clock that ticks; and a
 * time is said short, in large, never as a cron expression.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));
const api = vi.hoisted(() => ({ update: vi.fn(), run: vi.fn(), list: vi.fn() }));
vi.mock("@/shared/lib/api", async (original) => ({
  ...(await original<object>()),
  updateScheduledTask: api.update,
  runScheduledTask: api.run,
  listScheduledTasks: api.list,
}));

import { putSchedule, readSchedules } from "@/features/automations/lib/scheduleList";
import { AgentRunTimeline } from "@/features/chat/components/AgentRunTimeline";
import { changedWords, runDay, scheduleFace, untilRun } from "@/features/chat/lib/scheduleFace";
import { BackgroundTasksContext, foldTimeline, type BackgroundTasksContextValue } from "@/features/inference";
import { createTaskTree } from "@/features/inference/taskTree";
import { browserTimezone } from "@/shared/lib/schedule";
import type { ScheduledTask, ScheduleShape } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { scheduleTask } from "./scheduleFixture";

const HERE = browserTimezone();
/** A Saturday, in the reader's own time. */
const NOW = new Date(2027, 0, 2, 10, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute);
const ENDED = NOW.getTime();

const news = { title: "News", instruction: "Find the news and write a brief.", when: { cron: "0 8 * * 1-5", timezone: HERE } };
const told = { status: "created", id: "t1", title: "News", time_zone: HERE, state: "active", next_runs: ["Monday 2027-01-04 08:00"] };
const task = (over: Partial<ScheduledTask> = {}) =>
  scheduleTask({
    title: "News", scheduleSpec: { cron_expr: "0 8 * * 1-5" }, timezone: HERE, nextRunAt: at(4, 8),
    createdAt: NOW, updatedAt: NOW, usedAt: NOW, ...over,
  });

// A call of its own per test: the card asks for the list once per call.
let calls = 0;
const callOf = (name: string, args: unknown, { text = JSON.stringify(args), result, approval }: {
  text?: string; result?: unknown; approval?: "pending" | "approved" | "rejected";
} = {}) => {
  const toolCallId = `card-${++calls}`;
  const interrupt = `i-${toolCallId}`;
  return [
    { type: "TOOL_CALL_START", toolCallId, toolCallName: name, timestamp: ENDED - 1_000 },
    { type: "TOOL_CALL_ARGS", toolCallId, delta: text },
    ...(text === JSON.stringify(args) ? [{ type: "TOOL_CALL_END", toolCallId }] : []),
    ...(approval
      ? [{ type: "CUSTOM", name: "HITL_INTERRUPT", value: { thread_id: "t", interrupt: { id: interrupt, value: { action_requests: [{ name, args }] } } } }]
      : []),
    ...(approval && approval !== "pending"
      ? [{ type: "CUSTOM", name: "BRIDGE_HITL_RESOLVED", value: { interrupt_id: interrupt, decision: approval === "approved" ? "approve" : "reject" } }]
      : []),
    ...(result ? [{ type: "TOOL_CALL_RESULT", toolCallId, content: JSON.stringify(result), timestamp: ENDED }] : []),
  ];
};
const created = () => callOf("create_schedule", news, { result: told });
const Page = () => <p>schedule {useParams().id}</p>;

function Chat({ events, live = false, own = true }: { events: object[]; live?: boolean; own?: boolean }) {
  const tasks = { tree: createTaskTree("c") } as unknown as BackgroundTasksContextValue;
  const timeline = foldTimeline(events as never, live ? undefined : { status: "completed" });
  const answer = <AgentRunTimeline timeline={timeline} runId="m" isStreaming={live} expandedThinking={{}} onToggleThinking={() => {}} />;
  return (
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={own ? <BackgroundTasksContext.Provider value={tasks}>{answer}</BackgroundTasksContext.Provider> : answer} />
        <Route path="/schedules/:id" element={<Page />} />
      </Routes>
    </MemoryRouter>
  );
}
const hold = (...tasks: ScheduledTask[]) => act(() => useWorkspaceStore.setState({ scheduledTasks: tasks }));
const frame = (over: Partial<ScheduledTask>) => act(() => putSchedule(task(over)));
const card = () => screen.getByTestId("schedule-card");
const status = () => screen.getByTestId("schedule-card-status").textContent;
const next = () => [...screen.getByTestId("schedule-card-next").children].map((line) => line.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  act(() => useWorkspaceStore.setState({ userId: "u1", scheduledTasks: null }));
});
afterEach(() => {
  act(() => useWorkspaceStore.setState({ userId: null, scheduledTasks: null }));
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("one card that grows", () => {
  it("fills in while the call is written, waits for the yes, and is then on", () => {
    hold();
    const whole = callOf("create_schedule", news, { approval: "approved", result: told });
    const written = JSON.stringify(news);
    const [start] = whole;
    const args = (length: number) => ({ ...whole[1], delta: written.slice(0, length) });
    const { rerender } = render(<Chat live events={[start, args(written.indexOf("write"))]} />);
    const first = card();
    expect(within(first).getByText("Preparing…")).toBeTruthy();
    expect(within(first).getByText("Find the news and")).toBeTruthy();
    expect(screen.queryByText("08:00")).toBeNull();
    expect(within(first).queryAllByRole("button")).toEqual([]);

    rerender(<Chat live events={whole.slice(0, 4)} />);
    expect(card()).toBe(first);
    expect(screen.getByText("Waiting for your approval")).toBeTruthy();
    expect(screen.getByText("08:00")).toBeTruthy();
    expect(screen.getByText("Every weekday")).toBeTruthy();
    expect(next()).toEqual(["First run", "Mon, Jan 4", "in 2 days"]);
    expect(within(first).queryAllByRole("button")).toEqual([]);
    // It is told once: not as a step beside the card too.
    expect(screen.queryByText(/Needs approval/)).toBeNull();

    rerender(<Chat live events={whole.slice(0, 5)} />);
    expect(screen.getByText("Saving…")).toBeTruthy();

    hold(task());
    rerender(<Chat events={whole} />);
    expect(card()).toBe(first);
    expect(status()).toBe("Active");
    expect(next()[0]).toBe("Next run");
  });

  it("asks for another time beside the one it has, which stays until the yes", () => {
    hold(task({ prompt: "Find the news." }));
    const change = { id: "t1", title: "News", when: { cron: "0 9 * * 1-5", timezone: HERE } };
    render(<Chat live events={callOf("update_schedule", change, { approval: "pending" })} />);
    expect(screen.getByText("09:00")).toBeTruthy();
    expect(screen.getByText("Every weekday, was 08:00")).toBeTruthy();
    expect(screen.getByText("Find the news.")).toBeTruthy();
    expect(next()[0]).toBe("Next run");
  });

  it("is one line when nothing came of it", () => {
    hold();
    const { rerender } = render(<Chat events={callOf("create_schedule", news, { approval: "rejected" })} />);
    expect(screen.getByText("Not approved. Nothing was saved.")).toBeTruthy();
    rerender(<Chat events={callOf("create_schedule", news, { approval: "pending" })} />);
    expect(screen.getAllByText("Not finished. Nothing was saved.")).toBeTruthy();
    expect(within(screen.getAllByTestId("schedule-card").at(-1)!).queryAllByRole("button")).toEqual([]);
  });

  it("leaves a call that failed to its step, which says why", () => {
    hold();
    render(<Chat events={callOf("create_schedule", news, { result: { status: "error", error: "You have 50 schedules." } })} />);
    expect(screen.queryByTestId("schedule-card")).toBeNull();
  });
});

describe("a schedule that runs by itself", () => {
  it("shows its run from the first frame to the last, in every card of it", () => {
    hold(task());
    const { container } = render(<Chat events={[...created(), ...created()]} />);
    const states = () => screen.getAllByTestId("schedule-card-status").map((one) => one.textContent);
    const line = () => [...new Set(screen.queryAllByTestId("schedule-card-run").map((one) => one.textContent))];
    expect(states()).toEqual(["Active", "Active"]);
    expect(line()).toEqual([]);

    vi.setSystemTime(at(4, 8));
    const ran = { lastRunAt: at(4, 8), lastRunStatus: "running", nextRunAt: at(5, 8) };
    frame({ ...ran, liveStatus: "queued" });
    expect(states()).toEqual(["Running", "Running"]);
    expect(line()).toEqual(["Running now, since 08:00Open to watch it"]);
    expect(screen.getAllByText("tomorrow")).toHaveLength(2);
    for (const button of screen.getAllByRole("button", { name: "Run now" })) expect(button).toBeDisabled();

    frame({ ...ran, liveStatus: "running", isWaiting: true });
    expect(line()).toEqual(["Waits for your answerOpen to answer"]);

    frame({ ...ran, liveStatus: "failed" });
    expect(states()).toEqual(["Active", "Active"]);
    expect(line()).toEqual(["Last run failed · 08:00"]);
    expect(container.querySelectorAll("button button")).toHaveLength(0);
  });

  it("catches up with what it missed when the list is read again", async () => {
    hold(task());
    render(<Chat events={created()} />);
    // The stream was lost while it began: the read on its return has it.
    api.list.mockResolvedValue([task({ liveStatus: "running", lastRunStatus: "running", lastRunAt: NOW })]);
    await act(() => readSchedules("u1"));
    expect(status()).toBe("Running");
  });

  it("says a run that could not start, and one that a skipped slot followed", () => {
    hold(task({ liveStatus: "completed", lastRunStatus: "failed", lastRunAt: at(1, 8) }));
    render(<Chat events={created()} />);
    expect(screen.getByTestId("schedule-card-run").textContent).toBe("Last run failed · Yesterday, 08:00");
    // The slot moved the time of its last run on: it is not when this one began.
    frame({ liveStatus: "running", lastRunStatus: "skipped", lastRunAt: at(2, 9) });
    expect(screen.getByTestId("schedule-card-run").textContent).toBe("Running nowOpen to watch it");
  });

  it.each([
    [{ status: "paused", lastRunAt: at(1, 8) }, "Paused", ["No next run", "Last Fri, Jan 1"], "Resume"],
    [{ status: "completed", nextRunAt: null }, "Finished", ["No next run"], null],
    [{ status: "failed", lastRunStatus: "failed", lastRunAt: at(1, 8) }, "Failed", ["No next run", "Last Fri, Jan 1"], "Pause"],
  ] as [Partial<ScheduledTask>, string, string[], string | null][])("says one that is not on: %o", (over, state, right, toggle) => {
    hold(task(over));
    render(<Chat events={created()} />);
    expect(status()).toBe(state);
    expect(next()).toEqual(right);
    expect(screen.queryByTestId("schedule-card-run")).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Pause|Resume)$/ })?.textContent ?? null).toBe(toggle);
  });
});

describe("what can be done with it", () => {
  it("opens the schedule from anywhere on it, with one control of its own", () => {
    hold(task());
    render(<Chat events={created()} />);
    expect(within(card()).getAllByRole("button").map((one) => one.getAttribute("aria-label") ?? one.textContent)).toEqual([
      "Open News", "Run now", "Pause",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Open News" }));
    expect(screen.getByText("schedule t1")).toBeTruthy();
  });

  it("pauses it, and does not open it", async () => {
    hold(task());
    api.update.mockResolvedValue(task({ status: "paused" }));
    render(<Chat events={created()} />);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy());
    expect(api.update).toHaveBeenCalledWith("u1", "t1", { status: "paused" });
    expect(screen.queryByText("schedule t1")).toBeNull();
  });

  it("is running from the press on, since now", () => {
    hold(task({ lastRunAt: at(1, 8) }));
    api.run.mockReturnValue(new Promise(() => {}));
    render(<Chat events={created()} />);
    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    expect(status()).toBe("Running");
    expect(screen.getByText("Running now, since 10:00")).toBeTruthy();
  });

  it("only tells what was asked where the chat is shared", () => {
    hold(task({ status: "paused" }));
    render(<Chat own={false} events={created()} />);
    expect(screen.getByText("News")).toBeTruthy();
    expect(screen.getByText("08:00")).toBeTruthy();
    expect(status()).toBe("");
    expect(within(card()).queryAllByRole("button")).toEqual([]);
  });
});

describe("before the list knows what the call did", () => {
  it("says what was made, and asks for the list once", async () => {
    let arrive = (_: unknown[]) => {};
    api.list.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    hold();
    const made = created();
    const first = render(<Chat events={made} />);
    expect(screen.queryByText("Deleted")).toBeNull();
    expect(screen.getByText("08:00")).toBeTruthy();
    expect(next()).toEqual(["Next run", "Mon, Jan 4", "in 2 days"]);
    expect(screen.getByRole("button", { name: "Run now" })).toBeDisabled();
    // Shown again meanwhile (another chat and back): the same read answers both.
    first.unmount();
    render(<Chat events={made} />);
    expect(api.list).toHaveBeenCalledTimes(1);
    await act(async () => arrive([task({ title: "News now" })]));
    expect(screen.getByText("News now")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run now" })).toBeEnabled();
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("is not called deleted by a read from before the call finished", async () => {
    hold();
    const whole = callOf("create_schedule", news, { result: told });
    const { rerender } = render(<Chat live events={whole.slice(0, 2)} />);
    api.list.mockResolvedValueOnce([]);
    await act(() => readSchedules("u1"));
    api.list.mockReturnValue(new Promise(() => {}));
    rerender(<Chat live events={whole} />);
    expect(screen.queryByText("Deleted")).toBeNull();
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it("says it was deleted once a later read does not have it, with nothing left to press", async () => {
    api.list.mockResolvedValue([]);
    hold();
    render(<Chat events={created()} />);
    expect(await screen.findByText("Deleted")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Run now" })).toBeNull());
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("keeps what was made when the list could not be read", async () => {
    api.list.mockRejectedValue(new Error("503"));
    hold();
    render(<Chat events={created()} />);
    await act(async () => {});
    expect(screen.queryByText("Deleted")).toBeNull();
    expect(screen.getByText("08:00")).toBeTruthy();
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("never shows the old time after a change, and takes a later one from the list", async () => {
    let arrive = (_: unknown[]) => {};
    api.list.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    hold(task({ updatedAt: new Date(ENDED - 60_000) }));
    const change = { id: "t1", title: "News", when: { cron: "0 9 * * 1-5", timezone: HERE } };
    render(<Chat events={callOf("update_schedule", change, { result: { ...told, status: "updated", next_runs: ["Monday 2027-01-04 09:00"] } })} />);
    expect(screen.queryByText("08:00")).toBeNull();
    expect(screen.getByText("09:00")).toBeTruthy();
    expect(api.list).toHaveBeenCalledTimes(1);
    await act(async () => arrive([task({ scheduleSpec: { cron_expr: "0 10 * * 1-5" }, updatedAt: new Date(ENDED + 60_000) })]));
    expect(await screen.findByText("10:00")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run now" })).toBeEnabled();
  });
});

describe("the time in large", () => {
  const cron = (cron_expr: string, timezone = HERE): ScheduleShape => ({ scheduleKind: "cron", scheduleSpec: { cron_expr }, timezone });
  const every = (interval_seconds: number): ScheduleShape => ({ scheduleKind: "interval", scheduleSpec: { interval_seconds } });
  const zone = HERE === "Asia/Tokyo" ? "America/New_York" : "Asia/Tokyo";
  it.each([
    [cron("0 8 * * 1-5"), "08:00", "Every weekday"],
    [cron("30 7 * * 1"), "07:30", "Every Monday"],
    [cron("0 8 1 * *"), "08:00", "Monthly on the 1st"],
    [cron("0 8 * * *", zone), "08:00", `Every day (${zone})`],
    [cron("*/15 * * * *"), "15 min", "Again and again, all day"],
    [cron("30 */6 * * *"), "6 h", "Every 6 hours at :30"],
    [every(900), "15 min", "Again and again, all day"],
    [every(5400), "1 h 30 min", "Again and again, all day"],
    [every(2 * 86400), "2 days", "Again and again"],
    // Several times a day, or a pattern with no short words: its next time, and all of it under that.
    [cron("0 8,18 * * *"), "18:00", "Every day at 08:00 and 18:00"],
    [cron("*/20 9-17 * * 1-5"), "09:00", "At set times"],
    // To cron this is :00 and :45, no 45 minutes from run to run.
    [cron("*/45 * * * *"), "10:45", "Every 45 minutes"],
    [cron("0 8 L * *"), "At set times", ""],
    [{ scheduleKind: "one_off", scheduleSpec: { run_at: at(3, 9).toISOString() } } as ScheduleShape, "09:00", "Once"],
  ])("%o is %s, %s", (shape, large, words) => {
    expect(scheduleFace(shape, null, NOW)).toEqual({ large, words });
  });

  it("says what a change takes the place of", () => {
    const face = (expr: string) => scheduleFace(cron(expr), null, NOW);
    expect(changedWords(face("0 9 * * 1-5"), face("0 8 * * 1-5"))).toBe("Every weekday, was 08:00");
    expect(changedWords(face("0 8 * * *"), face("0 8 * * 1-5"))).toBe("Every day, was every weekday");
    expect(changedWords(face("0 8 * * *"), face("0 8 * * *"))).toBe("Every day");
  });

  it("names the day of the next run, with its time where the large text is another", () => {
    expect(runDay(at(4, 8), "08:00", NOW)).toBe("Mon, Jan 4");
    expect(runDay(at(2, 12, 15), "15 min", NOW)).toBe("Today, 12:15");
    expect(runDay(at(4, 15), "08:00", NOW)).toBe("Mon, Jan 4, 15:00");
  });

  it("says how long until then, and exactly when those words are others", () => {
    for (const [run, now, words] of [
      [at(4, 8), NOW, "in 2 days"],
      [at(3, 8), NOW, "tomorrow"],
      [at(2, 12, 15), NOW, "in 2 h 15 min"],
      [at(2, 23, 30), NOW, "in 13 h"],
      [at(3, 0, 10), at(2, 23, 50), "in 20 min"],
      [at(2, 10, 0), new Date(at(2, 9, 59).getTime() + 45_000), "in under a minute"],
    ] as [Date, Date, string][]) {
      const until = untilRun(run, now);
      expect(until.words).toBe(words);
      expect(until.changesAt!).toBeGreaterThan(now.getTime());
      expect(untilRun(run, new Date(until.changesAt! - 1)).words).toBe(words);
      expect(untilRun(run, new Date(until.changesAt!)).words).not.toBe(words);
    }
    expect(untilRun(NOW, NOW)).toEqual({ words: "any moment now", changesAt: null });
  });

  it("keeps the words true on the card: one timer, for the moment they change, and again when the page returns", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW });
    hold(task());
    render(<Chat events={created()} />);
    expect(next()[2]).toBe("in 2 days");
    act(() => void vi.advanceTimersByTime(at(3, 0).getTime() - NOW.getTime()));
    expect(next()[2]).toBe("tomorrow");
    // The computer slept past the next moment: no timer came.
    vi.setSystemTime(at(4, 7, 30));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(next().slice(1)).toEqual(["Today", "in 30 min"]);
  });
});
