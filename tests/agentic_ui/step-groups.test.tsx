// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { CoTBlock } from "@/features/chat/components/message_parts/CoTBlock";
import type { McpToolOriginOf } from "@/features/chat/lib/mcpToolDirectory";
import { stepGroups } from "@/features/chat/lib/stepGroups";
import { createTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import type { ThinkingBlock, TimelineToolExecution } from "@/shared/lib/types";

/** The rows of an opened "Worked for …": which steps share one, and what each says. */

let count = 0;
const step = (name: string, args: unknown, over: Partial<TimelineToolExecution> = {}): TimelineToolExecution => ({
  kind: "tool",
  id: `s${(count += 1)}`,
  name,
  argsText: JSON.stringify(args),
  state: "output-available",
  result: "ok",
  ...over,
});
const thought = (text: string, ms?: number) => ({
  kind: "thought" as const,
  id: `t${(count += 1)}`,
  text,
  ...(ms ? { startedAt: 1000, endedAt: 1000 + ms } : {}),
});
const read = (path: string, over = {}) => step("read_file", { file_path: path }, over);
const write = (path: string, over = {}) => step("write_file", { file_path: path, content: "x" }, { result: `Updated file ${path}`, ...over });

const TAVILY: McpToolOriginOf = (name) =>
  name.startsWith("tavily_")
    ? { serverName: "Tavily", logo: null, site: "tavily.com", tool: name, readOnly: true, destructive: false }
    : null;

/** Each row in short: a group's words, "thought", or the lone step's tool. */
const told = (items: ThinkingBlock["items"], originOf?: McpToolOriginOf) =>
  stepGroups(items, originOf).map((row) =>
    row.kind === "group" ? `${row.title} | ${row.note}` : row.kind === "thought" ? "thought" : row.item.kind === "tool" ? row.item.name : row.item.kind,
  );

describe("stepGroups", () => {
  it("folds same-kind neighbours, and counts a file once", () => {
    expect(
      told([read("/a/setup.md"), read("/a/setup.md"), read("/a/notes.md"), write("/o/report.md"), write("/o/risks.csv"), thought("x"), read("/a/z.md")]),
    ).toEqual(["Read 2 files | setup.md, notes.md", "Wrote 2 files | report.md, risks.csv", "thought", "read_file"]);
  });

  it("tells an old read of the kept history as a look back, not as files", () => {
    const history = "/conversation_history/0f9c.md";
    expect(told([step("grep", { pattern: "price", path: history }), read(history), read("/a/notes.md")])).toEqual([
      "Looked back in this chat | 2 times",
      "read_file",
    ]);
  });

  it("names a connector, by what it did", () => {
    expect(told([step("tavily_search", { query: "a" }), step("tavily_search", { query: "b" })], TAVILY)).toEqual(["Tavily | 2 searches"]);
    expect(told([step("tavily_search", { query: "a" }), step("tavily_extract", {})], TAVILY)).toEqual(["Tavily | 2 tools"]);
    expect(told([step("github__get_me", {}), step("github__list_issues", {})])).toEqual(["Github | 2 tools"]);
  });

  it("folds searches, commands (one is enough) and our other tools", () => {
    expect(told([step("grep", { pattern: "a" }), step("ls", { path: "/" })])).toEqual(["Searched files | 2 searches"]);
    expect(told([step("web_search", { query: "a" }), step("web_search", { query: "b" })])).toEqual(["Searched the web | 2 searches"]);
    expect(told([step("execute", { command: "python a.py", description: "count them" }, { result: "[Command succeeded with exit code 0]" })])).toEqual([
      "Ran 1 command | Count them",
    ]);
    expect(told([step("fetch_weather", {}), step("fetch_weather", {})])).toEqual(["fetch_weather", "fetch_weather"]);
  });

  it("never hides what failed, was turned down, waits or runs", () => {
    const approval = (status: string) => ({ approval: { kind: "hitl", id: "i", threadId: "t", status, content: {} } }) as Partial<TimelineToolExecution>;
    const rows = told([
      write("/a.md"),
      write("/b.md", { result: "Error: no" }),
      write("/c.md", { state: "input-available", ...approval("pending") }),
      write("/d.md", { state: "output-available", ...approval("rejected") }),
      step("execute", { command: "x" }, { result: "[Command failed with exit code 1]" }),
      write("/e.md", { state: "input-available" }),
    ]);
    expect(rows).toEqual(["write_file", "write_file", "write_file", "write_file", "execute", "write_file"]);
    const [group] = stepGroups([write("/a.md"), write("/b.md", approval("approved"))]);
    expect(group).toMatchObject({ kind: "group", approved: true });
  });
});

describe("the opened block", () => {
  const show = (items: ThinkingBlock["items"], live = false) =>
    render(<CoTBlock block={{ kind: "thinking", id: "b", items }} runId="r" isLiveActive={live} open onOpenChange={() => {}} />);

  it("a thought is one line that opens to its text; a group opens to its steps", () => {
    show([thought("**Release notes first**\n\nThen the blogs.", 6000), read("/a/setup.md"), read("/a/notes.md")]);
    const line = screen.getByRole("button", { name: "Thought for 6s Release notes first" });
    expect(screen.queryByText("Then the blogs.")).not.toBeInTheDocument();
    fireEvent.click(line);
    expect(screen.getByText("Then the blogs.")).toBeInTheDocument();
    const files = screen.getByRole("button", { name: "Read 2 files setup.md, notes.md" });
    expect(files).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(files);
    expect(screen.getByText("Read setup.md")).toBeInTheDocument();
  });

  it("an older chat's look back has no arrow, as it found no quotes to open to", () => {
    const history = "/conversation_history/0f9c.md";
    show([step("grep", { pattern: "price", path: history }), read(history)]);
    expect(screen.getAllByText("Looked back in this chat")).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /Looked back/ })).toHaveLength(1);
  });

  it("the only row starts open, a lone thought is its text, the one being written too", () => {
    show([read("/a/setup.md"), read("/a/notes.md")]);
    expect(screen.getByText("Read notes.md")).toBeInTheDocument();
    show([thought("**One**\n\nJust this.")]);
    expect(screen.getByText("Just this.")).toBeInTheDocument();
    show([thought("**Two**\n\nBefore."), thought("**Three**\n\nStill writing.")], true);
    expect(screen.queryByText("Before.")).not.toBeInTheDocument();
    expect(screen.getByText("Still writing.")).toBeInTheDocument();
  });
});

describe("a thought's time", () => {
  const piece = (delta: string, timestamp: number, timestampEnd?: number) => ({ type: "THINKING_TEXT_MESSAGE_CONTENT", delta, timestamp, timestampEnd });
  const around = (pieces: object[]) => [
    { type: "THINKING_START", timestamp: 1000 },
    { type: "THINKING_TEXT_MESSAGE_START", timestamp: 4000 },
    ...pieces,
    { type: "THINKING_TEXT_MESSAGE_END", timestamp: 7000 },
    { type: "TOOL_CALL_START", toolCallId: "c", toolCallName: "ls", timestamp: 7100 },
    { type: "TOOL_CALL_RESULT", toolCallId: "c", content: "[]", timestamp: 9000 },
    { type: "THINKING_TEXT_MESSAGE_START", timestamp: 11_000 },
    piece("b", 11_000, 12_000),
    { type: "THINKING_TEXT_MESSAGE_END", timestamp: 12_000 },
  ];
  const times = (events: object[]) =>
    reduceTimelineEvents(createTimeline(), events as never)
      .blocks.flatMap((block) => (block.kind === "thinking" ? block.items : []))
      .flatMap((item) => (item.kind === "thought" ? [[item.startedAt, item.endedAt]] : []));

  it("runs from the end of what came before it, the same live and from the stored log", () => {
    const expected = [[1000, 7000], [9000, 12_000]];
    expect(times(around([piece("a", 4000), piece("a", 7000)]))).toEqual(expected);
    expect(times(around([piece("aa", 4000, 7000)]))).toEqual(expected);
  });
});
