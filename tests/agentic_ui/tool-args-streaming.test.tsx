// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { CoTBlock } from "@/features/chat/components/message_parts/CoTBlock";
import { createTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import type { RunTimeline, ThinkingBlock, TimelineToolExecution } from "@/shared/lib/types";

/**
 * Tool-call arguments stream: the agents service sends a call's arguments as
 * TOOL_CALL_ARGS fragments while the model writes them, and the step views
 * fill in live. Runs stored before that sent one `{"name", "args"}` delta,
 * which must still read the same.
 */

const start = (id: string, name: string) => ({ type: "TOOL_CALL_START", toolCallId: id, toolCallName: name });
const args = (id: string, delta: string) => ({ type: "TOOL_CALL_ARGS", toolCallId: id, delta });
const end = (id: string) => ({ type: "TOOL_CALL_END", toolCallId: id });

const toolsOf = (state: RunTimeline): TimelineToolExecution[] =>
  state.blocks.flatMap((block) =>
    block.kind === "thinking" ? block.items.filter((item): item is TimelineToolExecution => item.kind === "tool") : [],
  );

describe("streamed tool-call arguments in the timeline", () => {
  it("concatenates a call's fragments, parallel calls apart, and ends on TOOL_CALL_END", () => {
    let state = reduceTimelineEvents(createTimeline(), [
      start("a", "write_file"),
      start("b", "search"),
      args("a", '{"file_path": "/a.md", '),
      args("b", '{"q": "ca'),
      args("a", '"content": "Hel'),
    ]);
    let [a, b] = toolsOf(state);
    expect(a.argsText).toBe('{"file_path": "/a.md", "content": "Hel');
    expect(b.argsText).toBe('{"q": "ca');
    expect(a.state).toBe("input-streaming");

    state = reduceTimelineEvents(state, [args("a", 'lo"}'), args("b", 'ts"}'), end("a"), end("b")]);
    [a, b] = toolsOf(state);
    expect(JSON.parse(a.argsText)).toEqual({ file_path: "/a.md", content: "Hello" });
    expect(JSON.parse(b.argsText)).toEqual({ q: "cats" });
    expect(a.state).toBe("input-available");
  });

  it("unwraps a stored run's single {name, args} delta", () => {
    const state = reduceTimelineEvents(createTimeline(), [
      start("a", "search"),
      args("a", JSON.stringify({ name: "search", args: { q: "cats" } })),
    ]);
    expect(JSON.parse(toolsOf(state)[0].argsText)).toEqual({ q: "cats" });
  });

  it("keeps arguments that only look like the old wrapper", () => {
    // A tool whose own arguments carry `name` (remember) is not a wrapper.
    const own = JSON.stringify({ name: "colour", content: "blue" });
    const state = reduceTimelineEvents(createTimeline(), [start("a", "remember"), args("a", own)]);
    expect(toolsOf(state)[0].argsText).toBe(own);
  });

  it("a repeated START resets the arguments (the agents service's correction)", () => {
    const state = reduceTimelineEvents(createTimeline(), [
      start("a", "search"),
      args("a", '{"q": "x"'),
      start("a", "search"),
      args("a", '{"q": "x"}'),
    ]);
    const [tool] = toolsOf(state);
    expect(toolsOf(state)).toHaveLength(1);
    expect(JSON.parse(tool.argsText)).toEqual({ q: "x" });
  });
});

const step = (name: string, argsText: string): TimelineToolExecution => ({
  kind: "tool",
  id: `tool-${name}`,
  name,
  argsText,
  state: "input-streaming",
});

const renderLive = (tool: TimelineToolExecution) => {
  const block: ThinkingBlock = { kind: "thinking", id: "b1", items: [tool] };
  return render(<CoTBlock block={block} runId="run-1" isLiveActive open onOpenChange={() => {}} />);
};

describe("tool views while the arguments stream", () => {
  it("write_file: the file pane with its text so far", () => {
    const { container } = renderLive(step("write_file", String.raw`{"file_path": "/out/notes.md", "content": "# Notes\n\nFirst li`));
    expect(screen.getAllByText("Writing notes.md…").length).toBeGreaterThan(0);
    expect(container.textContent).toContain("First li");
  });

  it("write_file: a long file shows its newest lines", () => {
    const body = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\\n");
    const { container } = renderLive(step("write_file", `{"file_path": "/out/long.md", "content": "${body}`));
    expect(container.textContent).toContain("line 39");
    expect(container.textContent).not.toContain("line 3\n");
    expect(container.textContent).not.toMatch(/line 0(?!\d)/);
  });

  it("execute: the command types into its panel", () => {
    const { container } = renderLive(step("execute", '{"command": "python -m pytest -'));
    expect(container.textContent).toContain("python -m pytest -");
    expect(container.textContent).not.toMatch(/\{\s*"/);
  });

  it("edit_file: the diff builds as the edit is written", () => {
    renderLive(step("edit_file", '{"file_path": "/out/utils.py", "old_string": "A = load()", "new_string": "A = cach'));
    expect(screen.getAllByText("Editing utils.py…")[0]).toBeInTheDocument();
    expect(screen.getByLabelText("Changes to utils.py").textContent).toContain("A = cach");
  });

  it("an MCP tool: its argument rows fill in", () => {
    const { container } = renderLive(step("tavily__tavily_search", '{"query": "solar pan'));
    expect(container.textContent).toContain("solar pan");
    expect(container.textContent).not.toMatch(/\{\s*"/);
  });
});

const output = (id: string, text: string, stream = "stdout") => ({
  type: "CUSTOM",
  name: "TOOL_OUTPUT_DELTA",
  value: { toolCallId: id, stream, text },
});

describe("a running command's live output", () => {
  it("joins pieces per stream in order, and the result replaces them", () => {
    let state = reduceTimelineEvents(createTimeline(), [
      start("x", "execute"),
      args("x", '{"command": "python a.py"}'),
      end("x"),
      output("x", "line 1\n"),
      output("x", "line 2\n"),
      output("x", "oops\n", "stderr"),
      output("nope", "ignored"),
    ]);
    expect(toolsOf(state)[0].liveOutput).toEqual([
      { stream: "stdout", text: "line 1\nline 2\n" },
      { stream: "stderr", text: "oops\n" },
    ]);
    state = reduceTimelineEvents(state, [
      { type: "TOOL_CALL_RESULT", toolCallId: "x", content: "line 1\nline 2\n[Command succeeded with exit code 0]" },
      output("x", "late"),
    ]);
    const [tool] = toolsOf(state);
    expect(tool.liveOutput).toBeUndefined();
    expect(tool.state).toBe("output-available");
  });

  it("shows in the execute panel while it runs, stderr in red", () => {
    const tool: TimelineToolExecution = {
      ...step("execute", '{"command": "python a.py", "description": "run the script"}'),
      state: "input-available",
      liveOutput: [
        { stream: "stdout", text: "epoch 1\n" },
        { stream: "stderr", text: "warning: slow\n" },
      ],
    };
    renderLive(tool);
    expect(screen.getByText("epoch 1")).toBeInTheDocument();
    expect(screen.getByText("warning: slow")).toHaveClass("text-destructive");
    expect(screen.getByText("Running…")).toBeInTheDocument();
  });

  it("draws only the newest 500 lines", () => {
    const text = Array.from({ length: 800 }, (_, index) => `row ${index}`).join("\n");
    const { container } = renderLive({
      ...step("execute", '{"command": "seq 800"}'),
      state: "input-available",
      liveOutput: [{ stream: "stdout", text }],
    });
    expect(container.textContent).toContain("row 799");
    expect(container.textContent).not.toContain("row 299\n");
  });
});

describe("the execute panel's controls while it runs", () => {
  const running = (): TimelineToolExecution => ({
    ...step("execute", '{"command": "python beat.py", "description": "heartbeat"}'),
    state: "input-available",
    liveOutput: [{ stream: "stdout", text: "01 #1\n02 #2\n" }],
  });

  it("the whole header is one button, and the user's choice beats the auto-open", () => {
    renderLive(running());
    const header = screen.getByRole("button", { name: /Heartbeat.*Hide the output/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(header);
    expect(screen.getByRole("button", { name: /Heartbeat.*Show the output/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("stops following the end when the reader scrolls up, and offers to jump back", () => {
    renderLive(running());
    const area = screen.getByText(/01 #1/).closest("div.overflow-auto") as HTMLElement;
    Object.defineProperty(area, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(area, "clientHeight", { configurable: true, value: 288 });
    area.scrollTop = 100;
    fireEvent.scroll(area);
    const jump = screen.getByRole("button", { name: "Jump to latest" });
    fireEvent.click(jump);
    expect(area.scrollTop).toBe(1000);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("is clickable inside the collapsed chain of thought's peek", () => {
    const { container } = renderLive(running());
    expect(container.querySelector("[data-peek-interactive]")).not.toBeNull();
  });
});

describe("live output is never doubled", () => {
  it("a delta seen again (a replayed frame) is skipped by its seq", () => {
    const first = { ...output("x", "07 #7\n"), seq: 5 };
    let state = reduceTimelineEvents(createTimeline(), [
      { ...start("x", "execute"), seq: 1 },
      { ...args("x", '{"command": "beat"}'), seq: 2 },
      { ...end("x"), seq: 3 },
      first,
    ]);
    state = reduceTimelineEvents(state, [first, { ...output("x", "08 #8\n"), seq: 6 }]);
    expect(toolsOf(state)[0].liveOutput).toEqual([{ stream: "stdout", text: "07 #7\n08 #8\n" }]);
  });
});
