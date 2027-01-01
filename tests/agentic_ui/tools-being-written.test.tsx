// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { MessageTaskTree } from "@/features/chat/components/message_parts/MessageTaskTree";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import { countLines, newestLines } from "@/features/chat/lib/liveText";
import { draftedChart, newestSteps } from "@/features/chat/lib/liveSteps";
import { BackgroundTasksContext, createTimeline, finalizeTimeline, reduceTimelineEvents, runHasAgentSignal, timelineHasParts, type BackgroundTasksContextValue } from "@/features/inference";
import { applyTaskFrame, createTaskTree } from "@/features/inference/taskTree";
import { AsyncTaskSchema } from "@/shared/lib/schemas";
import type { InferenceRun, MessageOut, RunTimeline, ThinkingBlock } from "@/shared/lib/types";
import { TooltipProvider } from "@/shared/ui/tooltip";

/**
 * Tools are seen while they are written, one or several at once:
 * - files written side by side: a row each, named as soon as the path is known,
 *   the newest lines typing in; a finished one is a plain row again;
 * - a sub-agent's start and a chart (`TOOL_DRAFT`, live only): their card at
 *   once, in the order they are written, which becomes the real one in place;
 * - the header says what is being done now, also when it is several things.
 */
type Event = Record<string, unknown>;
let clock = 1000;
const at = (event: Event): Event => ({ timestamp: (clock += 10), ...event });
const start = (id: string, name = "write_file") => at({ type: "TOOL_CALL_START", toolCallId: id, toolCallName: name });
const args = (id: string, delta: string) => at({ type: "TOOL_CALL_ARGS", toolCallId: id, delta });
const end = (id: string) => at({ type: "TOOL_CALL_END", toolCallId: id });
const result = (id: string, content: string) => at({ type: "TOOL_CALL_RESULT", toolCallId: id, content });
const custom = (name: string, value: unknown) => at({ type: "CUSTOM", name, value });
const draft = (toolCallId: string, tool: string, text: string, done?: boolean) =>
  custom("TOOL_DRAFT", { toolCallId, tool, text, ...(done ? { done } : {}) });
const agent = (id: string, text: string, done?: boolean) => draft(id, "start_async_task", text, done);
const chart = (id: string, text: string, done?: boolean) => draft(id, "render_chart", text, done);
const launched = (task_id: string, name: string, description = "") => custom("TASK_LAUNCHED", { task_id, name, description });
const thought = (delta: string) => at({ type: "THINKING_TEXT_MESSAGE_CONTENT", delta });
const CHART = { chart_id: "c", type: "bar", title: "Costs", x_key: "month", series: [{ key: "a", label: "A" }], data: [{ month: "May", a: 1 }] };

const fold = (events: Event[], from = createTimeline()): RunTimeline => reduceTimelineEvents(from, events);

const view = (timeline: RunTimeline, open = false) => (
  <TooltipProvider>
    <TimelineSequence
      timeline={timeline}
      runId="r"
      isStreaming={!timeline.terminal}
      expandedThinking={Object.fromEntries(timeline.blocks.map((block) => [`r:${block.id}`, open]))}
      onToggleThinking={vi.fn()}
    />
  </TooltipProvider>
);
const agentCards = (container: HTMLElement) => [...container.querySelectorAll("[data-agent-card]")];
afterEach(cleanup);

describe("files written side by side", () => {
  const ONE = [start("a"), args("a", '{"file_path": "/out/index.html", "content": "<h1>One</h1>"}')];
  const TWO = [end("a"), start("b"), args("b", '{"file_path": "/out/style.css", "content": "a {}\\nb {}\\nbody { colo')];

  it.each([true, false])("have a row each, the one being written with its newest lines (opened: %s)", (open) => {
    const { container, rerender } = render(view(fold([...ONE, ...TWO]), open));
    expect(container).toHaveTextContent("Write index.html");
    expect(container).toHaveTextContent("Writing style.css…");
    expect(container).toHaveTextContent("body { colo");
    // The finished one is a row again, without its text.
    expect(container).not.toHaveTextContent("Writing index.html…");
    expect(container).not.toHaveTextContent("<h1>One</h1>");
    // The third has begun and said nothing yet: it is there, and says so.
    rerender(view(fold([...ONE, ...TWO, args("b", 'r: red }"}'), end("b"), start("c")]), open));
    expect(container).toHaveTextContent("Write style.css");
    expect(container).toHaveTextContent("Writing a file…");
    expect(screen.getByLabelText("Waiting for the content")).toBeInTheDocument();
  });

  it("are counted in the header, one is named", () => {
    const { rerender } = render(view(fold(ONE)));
    const header = () => screen.getAllByRole("button")[0];
    rerender(view(fold([start("a"), args("a", '{"file_path": "/out/index.html", "content": "<h1')])));
    expect(header()).toHaveTextContent("Writing index.html…");
    rerender(view(fold([...ONE, ...TWO])));
    expect(header()).toHaveTextContent("Writing 2 files…");
  });

  it("are not told as being written once they are back", () => {
    render(view(fold([...ONE, end("a"), result("a", "Updated file /out/index.html")])));
    expect(screen.getAllByRole("button")[0]).not.toHaveTextContent("Writing");
  });

  it("stay together until a later step begins", () => {
    const ids = (events: Event[]) => newestSteps((fold(events).blocks[0] as ThinkingBlock).items).map((item) => item.id);
    const both = [...ONE, ...TWO, end("b")];
    expect(ids(both)).toEqual(["a", "b"]);
    const back = [...both, result("a", "Updated file /out/index.html"), result("b", "Updated file /out/style.css")];
    expect(ids(back)).toEqual(["a", "b"]);
    expect(ids([...back, start("d", "read_file")])).toEqual(["d"]);
  });

  it("are not doubled when a finished call's arguments come again", () => {
    const timeline = fold([...ONE, ...TWO, start("a"), args("a", '{"file_path": "/out/index.html", "content": "x"}'), end("a")]);
    const { items } = timeline.blocks[0] as ThinkingBlock;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: "a", state: "input-available", argsText: '{"file_path": "/out/index.html", "content": "x"}' });
  });

  it("are not being written any more once the run was stopped", () => {
    const { container } = render(view(finalizeTimeline(fold([...ONE, ...TWO]), "cancelled"), true));
    expect(container).not.toHaveTextContent("Writing");
    expect(container).toHaveTextContent("Write style.css");
  });

  it("cost the same however long they are", () => {
    const text = Array.from({ length: 5000 }, (_, n) => `line ${n}`).join("\n");
    expect(newestLines(text, 2)).toBe("line 4998\nline 4999");
    expect(newestLines("a\nb", 5)).toBe("a\nb");
    expect(newestLines("x".repeat(50_000), 5).length).toBeLessThan(3000);
    expect([countLines(""), countLines("a"), countLines("a\n"), countLines("a\nb")]).toEqual([0, 1, 1, 2]);
  });
});

describe("a sub-agent being started", () => {
  it("has its card at once, filling in, and keeps it when it is launched", () => {
    let timeline = fold([agent("t1", "")]);
    const { container, rerender } = render(view(timeline));
    expect(agentCards(container)).toHaveLength(1);
    expect(container).toHaveTextContent("Sub-agent");
    timeline = fold([agent("t1", '{"subagent_type": "fact-checker", "description": "Check the pri')], timeline);
    rerender(view(timeline));
    const [card] = agentCards(container);
    expect(card).toHaveTextContent("Fact Checker");
    expect(card).toHaveTextContent("Check the pri");
    timeline = fold([agent("t1", '{"subagent_type": "fact-checker", "description": "Check the prices"}', true), launched("task-9", "fact-checker", "Check the prices")], timeline);
    rerender(view(timeline));
    // The very same element: nothing was swapped.
    expect(agentCards(container)).toHaveLength(1);
    expect(agentCards(container)[0]).toBe(card);
    expect(timeline.drafts).toEqual([]);
  });

  it("stands with the others in the order they are written, whichever starts first", () => {
    let timeline = fold([
      agent("t1", '{"subagent_type": "one"'),
      agent("t2", '{"subagent_type": "two"'),
      agent("t3", '{"subagent_type": "three"'),
    ]);
    const { container, rerender } = render(view(timeline));
    const names = () => agentCards(container).map((card) => card.querySelector(".font-semibold")?.textContent);
    expect(names()).toEqual(["One", "Two", "Three"]);
    timeline = fold([agent("t1", "", true), launched("x1", "one")], timeline);
    rerender(view(timeline));
    expect(names()).toEqual(["One", "Two", "Three"]);
    expect(timeline.drafts?.map((one) => one.toolCallId)).toEqual(["t2", "t3"]);
  });

  it("goes when it is asked first, was not started, or the run ended", () => {
    const written = fold([thought("Hm"), agent("t1", '{"subagent_type": "one"')]);
    const ask = custom("HITL_INTERRUPT", {
      thread_id: "t",
      interrupt: { id: "i", value: { action_requests: [{ name: "start_async_task", args: { subagent_type: "one" } }] } },
    });
    expect(fold([ask], written).drafts).toEqual([]);
    expect(fold([agent("t1", "", true), start("t1", "start_async_task")], written).drafts).toEqual([]);
    expect(fold([thought("Something else")], written).drafts).toEqual([]);
    for (const status of ["completed", "failed", "cancelled"] as const) {
      expect(finalizeTimeline(written, status).drafts).toEqual([]);
    }
  });

  it("is not taken out by what comes back beside it", () => {
    const timeline = fold([start("a"), args("a", "{}"), agent("t1", "{"), end("a"), result("a", "ok")]);
    expect(timeline.drafts).toHaveLength(1);
  });

  it("is not listed a second time when its task runs before the answer says so", () => {
    const tree = applyTaskFrame(
      createTaskTree("conv"),
      AsyncTaskSchema.parse({ task_id: "x1", conversation_id: "conv", name: "one", status: "running", started_at: 1, spawned_by_message_id: "m" }),
      "TASK_STARTED",
      Date.now(),
    );
    const tasks = { tree, viewTask: vi.fn(), openTask: vi.fn(), isDecisionSent: () => false } as unknown as BackgroundTasksContextValue;
    const list = (timeline: RunTimeline) => (
      <TooltipProvider>
        <BackgroundTasksContext.Provider value={tasks}>
          <MessageTaskTree message={{ id: "m" } as MessageOut} timeline={timeline} />
        </BackgroundTasksContext.Provider>
      </TooltipProvider>
    );
    const { container, rerender } = render(list(fold([agent("t1", "{")])));
    expect(container).toBeEmptyDOMElement();
    // The launch never told: the task is drawn all the same.
    rerender(list(fold([agent("t1", "{"), agent("t1", "{", true), thought("Hm")])));
    expect(container).toHaveTextContent("One");
  });

  it("inside a sub-agent's envelope changes nothing in the answer", () => {
    const wrapped = custom("SUBAGENT_EVENT", { task_id: "s", namespace: ["tools:s"], event: agent("t1", "{") });
    expect(fold([wrapped]).drafts ?? []).toEqual([]);
  });

  it("folds the written files as its card comes, and not one still being written", async () => {
    const file = (id: string) => [start(id), args(id, `{"file_path": "/out/${id}.css", "content": "a {}"}`), end(id)];
    const files = ["a", "b", "c"].flatMap(file);
    const back = ["a", "b", "c"].map((id) => result(id, `Updated file /out/${id}.css`));
    const { container, rerender } = render(view(fold([...files, ...back])));
    expect(container).toHaveTextContent("Write a.css");
    rerender(view(fold([...files, ...back, agent("t1", "{")])));
    await waitFor(() => expect(container).not.toHaveTextContent("Write a.css"));
    rerender(view(fold([agent("t1", "{"), start("d"), args("d", '{"file_path": "/out/d.css", "content": "b {')])));
    expect(container).toHaveTextContent("Writing d.css…");
  });

  it("folds the last thought as its card comes, so its launch moves nothing", () => {
    const { container } = render(view(fold([thought("**Plan**\n\nI will split it."), agent("t1", "{")])));
    expect(container).not.toHaveTextContent("I will split it.");
  });

  it("leaves the blocks as a reload has them, and never shows a raw name or id", () => {
    const real = [thought("Hm"), launched("x1", "one", "Do it")];
    const live = fold([real[0], agent("call_77", '{"subagent_type": "on'), agent("call_77", "", true), real[1]]);
    expect(live.blocks.map(({ kind, id }) => [kind, id])).toEqual(fold(real).blocks.map(({ kind, id }) => [kind, id]));
    const { container } = render(view(fold([agent("call_77", '{"subagent_type": "on')])));
    expect(container).not.toHaveTextContent(/call_77|start_async_task|subagent_type/);
  });

  it("counts as the answer's first sign, and a malformed one is dropped", () => {
    const timeline = fold([agent("t1", "")]);
    expect(timelineHasParts(timeline)).toBe(true);
    expect(runHasAgentSignal({ timeline } as InferenceRun, [])).toBe(true);
    expect(timelineHasParts(fold([draft("t1", "execute", ""), custom("TOOL_DRAFT", null)]))).toBe(false);
  });

  it("is told by the header, one by name and several counted", () => {
    const header = () => screen.getAllByRole("button")[0];
    const { rerender } = render(view(fold([thought("Hm"), agent("t1", "{")])));
    expect(header()).toHaveTextContent("Starting a sub-agent…");
    rerender(view(fold([thought("Hm"), agent("t1", '{"subagent_type": "researcher"')])));
    expect(header()).toHaveTextContent("Starting the researcher sub-agent…");
    rerender(view(fold([thought("Hm"), agent("t1", "{"), agent("t2", "{")])));
    expect(header()).toHaveTextContent("Starting 2 sub-agents…");
    rerender(view(fold([thought("Hm"), chart("c1", "{")])));
    expect(header()).toHaveTextContent("Drawing a chart…");
  });
});

describe("a chart being written", () => {
  it("has its frame and title, then the chart in its place", async () => {
    let timeline = fold([chart("c1", "")]);
    const { container, rerender } = render(view(timeline));
    expect(screen.getByTestId("chart-place")).toHaveTextContent("Chart");
    timeline = fold([chart("c1", '{"type": "bar", "title": "Cos')], timeline);
    rerender(view(timeline));
    expect(screen.getByTestId("chart-place")).toHaveTextContent("Cos");
    timeline = fold([chart("c1", "", true), custom("RENDER_CHART", CHART)], timeline);
    rerender(view(timeline));
    expect(await screen.findByRole("img", { name: "Costs" }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByTestId("chart-place")).toBeNull();
    expect(container).not.toHaveTextContent("render_chart");
  }, 30_000); // The chart's own code (recharts) is fetched here.

  it("goes when it could not be drawn", () => {
    expect(fold([chart("c1", "{"), chart("c1", "{", true), custom("TOKEN_USAGE", {})]).drafts).toEqual([]);
  });

  it("is named by its own title, not by one in its data", () => {
    const text = '{"data": [{"title": "Wrong \\" ]", "n": 1}], "title": "Right", "series": [{"title": "Wrong"';
    expect(draftedChart({ toolCallId: "c", tool: "render_chart", text, done: false })).toEqual({ title: "Right", subtitle: "" });
  });
});
