// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { CoTBlock } from "@/features/chat/components/message_parts/CoTBlock";
import { finalCoTTitle, liveCoTTitle } from "@/features/chat/lib/cotTitle";
import {
  commandPhrase,
  executeOutcome,
  executeTitle,
  humanReason,
  mcpFailure,
  partialToolArgs,
  stepFailed,
} from "@/features/chat/lib/toolOutcome";
import type { ThinkingBlock, TimelineToolExecution } from "@/shared/lib/types";

/**
 * The redesigned tool steps (the Tool calls gallery's "After", owner-approved):
 * readable rows and text for every tool — never a JSON box, never partial
 * JSON while arguments stream — a failure in that tool's own view plus one
 * human line, and a running thinking block collapsed with its newest step as a
 * peek. Result strings are deepagents 0.7.34's and the agents service's.
 */

const step = (name: string, args: unknown, over: Partial<TimelineToolExecution> = {}): TimelineToolExecution => ({
  kind: "tool",
  id: `tool-${name}`,
  name,
  argsText: typeof args === "string" ? args : JSON.stringify({ name, args }),
  state: "output-available",
  ...over,
});

const block = (...items: ThinkingBlock["items"]): ThinkingBlock => ({ kind: "thinking", id: "b1", items });

const renderBlock = (items: ThinkingBlock["items"], { open = true, live = false } = {}) =>
  render(<CoTBlock block={block(...items)} runId="run-1" isLiveActive={live} open={open} onOpenChange={() => {}} />);

const expand = (title: string) => fireEvent.click(screen.getByRole("button", { name: `Toggle ${title} details` }));

/** No step may show a JSON dump or the old PARAMETERS / RESULT panes. */
const expectNoJson = (container: HTMLElement) => {
  expect(container.textContent).not.toMatch(/\{\s*"/);
  expect(screen.queryByText(/^Parameters$/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/^Result$/i)).not.toBeInTheDocument();
};

describe("tool outcomes in plain words", () => {
  it("reads arguments that are still streaming, without the JSON", () => {
    const { values, closed } = partialToolArgs(
      String.raw`{"name": "write_file", "args": {"file_path": "/conversation/output/summary.md", "content": "# Returns\n\n- Dam`,
    );
    expect(values.file_path).toBe("/conversation/output/summary.md");
    expect(closed.has("file_path")).toBe(true);
    expect(values.content).toBe("# Returns\n\n- Dam");
    expect(closed.has("content")).toBe(false);
  });

  it("says why a call failed in a few words", () => {
    expect(humanReason("Error: File '/conversation/input/budget.xlsx' not found")).toBe("file not found");
    expect(humanReason("'/x/scan.tiff' is not a viewable image (.tiff). Supported: .gif, .png.")).toBe(
      "TIFF isn't supported (use PNG, JPG, GIF or WebP)",
    );
    expect(mcpFailure("Tool 'list_issues' failed: McpError: Authentication required — token rejected (401).")).toEqual({
      kind: "auth",
    });
    expect(mcpFailure("Tool 'x' failed: ConnectTimeout: the server did not answer in 30 s.")).toEqual({
      kind: "timeout",
      seconds: "30",
    });
  });

  it("treats a refusal returned as a normal result as a failure, a routine success as none", () => {
    expect(stepFailed(step("write_file", {}, { result: "Error: permission denied for write on /skills/a (matches deny rule(s): /skills/**)" }))).toBe(true);
    expect(stepFailed(step("write_file", {}, { result: "Updated file /conversation/output/a.md" }))).toBe(false);
    // A skill created but not switched on is a partial success, not a failure.
    expect(stepFailed(step("create_skill", {}, { result: "Created skill 'x' in the user's skill pool, but could not enable it for you automatically." }))).toBe(false);
  });

  it("titles a command by its description, else by what it does", () => {
    expect(executeTitle({ command: "pip install polars && python a.py", description: "install polars and run it" })).toBe(
      "Install polars and run it",
    );
    expect(commandPhrase("cd output && python -m pytest -q")).toBe("run the tests");
    expect(commandPhrase("cat output/server.log")).toBe("show server.log");
  });

  it("reads a command's outcome: exit code, notes, a kill, a result saved to a file", () => {
    const ok = executeOutcome(
      step("execute", {}, { result: "rows: 5\n[Wrote /conversation/output/summary.json (412 B).]\n[Command succeeded with exit code 0]" }),
    );
    expect(ok.footer).toEqual({ tone: "ok", text: "Success" });
    expect(ok.notes).toEqual(["Wrote summary.json (412 B)"]);
    expect(ok.stdout).toBe("rows: 5");
    const killed = executeOutcome(
      step("execute", {}, { result: "epoch 1\n[The sandbox stopped this command: it ran past its time limit.]\n[Command failed with exit code 137]" }),
    );
    expect(killed.footer).toEqual({ tone: "warn", text: "Stopped: time limit" });
    const evicted = executeOutcome(
      step("execute", {}, {
        result:
          "Tool result too large, the result of this tool call c1 was saved in the filesystem at this path: /large_tool_results/c1\n\nYou can read the result from the filesystem by using the read_file tool.\n\nHere is a preview showing the head and tail of the result:\n\n[Command succeeded with exit code 0]\nboot\n... [8412 lines truncated] ...\nshutdown",
      }),
    );
    expect(evicted.evicted).toEqual({ path: "/large_tool_results/c1" });
    expect(evicted.footer.text).toBe("Success");
    expect(evicted.stdout).not.toContain("read_file");
    expect(evicted.stdout).toContain("8412 lines not shown");
  });
});

describe("the block's title", () => {
  it("skips a failed step, and a block of failures says what could not be done", () => {
    const thought = { kind: "thought" as const, id: "t", text: "**Starting the analyst**" };
    const failedStart = step("start_async_task", { subagent_type: "data-analyst", description: "chart" }, {
      state: "output-error",
      result: "Unknown async subagent type `data-analyst`. Available types: researcher",
    });
    expect(finalCoTTitle([thought, failedStart])).toBe("Starting the analyst");
    expect(finalCoTTitle([failedStart])).toBe("Couldn't start the data-analyst sub-agent");
  });

  it("names a command by its description and a streaming write by its file", () => {
    expect(finalCoTTitle([step("execute", { command: "python a.py", description: "build the report" })])).toBe("Build the report");
    const streaming = step("write_file", "", {
      state: "input-streaming",
      argsText: String.raw`{"name": "write_file", "args": {"file_path": "/out/summary.md", "content": "# S`,
    });
    expect(liveCoTTitle([streaming])).toBe("Writing summary.md…");
  });
});

describe("the step views", () => {
  it("ls: names relative to the folder, folders first; deepagents' empty answer is a quiet note", () => {
    const { container } = renderBlock([
      step("ls", { path: "/conversation/" }, { result: "['/conversation/notes.md', '/conversation/input/']" }),
      step("ls", { path: "/conversation/output/" }, { id: "ls2", result: "No files found" }),
    ]);
    expand("List conversation");
    expect(screen.getByText("input/")).toBeInTheDocument();
    expect(screen.getByText("notes.md")).toBeInTheDocument();
    expect(screen.getByText("empty")).toBeInTheDocument();
    expand("List conversation/output");
    expect(screen.getByText("Empty folder")).toBeInTheDocument();
    expectNoJson(container);
  });

  it("read_file: the range from the @@ header; a failed read keeps its row and adds one line", () => {
    const { container } = renderBlock([
      step("read_file", { file_path: "/conversation/input/sales.csv" }, { result: "@@ lines 1-6 of 6 @@\nregion,q1" }),
      step("read_file", { file_path: "/conversation/input/budget.xlsx" }, {
        id: "r2",
        state: "output-error",
        result: "Error: File '/conversation/input/budget.xlsx' not found",
      }),
    ]);
    expect(screen.getByText("lines 1–6")).toBeInTheDocument();
    expect(screen.getByText("Couldn't read budget.xlsx")).toBeInTheDocument();
    expect(container.textContent).toContain("file not found");
    expectNoJson(container);
  });

  it("grep content: file chips with counts; a chip opens its lines with the match highlighted", async () => {
    const { container } = renderBlock([
      step("grep", { pattern: "TODO", path: "/conversation/output/", output_mode: "content" }, {
        result: "/conversation/output/app.py:\n  12: # TODO: validate\n  48: # TODO: retry\n/conversation/output/utils.py:\n  7: # TODO: cache",
      }),
    ]);
    expand('Search "TODO" in conversation/output');
    expect(screen.queryByText("12")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show the matching lines in app.py" }));
    expect(await screen.findByText("12")).toBeInTheDocument();
    expect(container.querySelectorAll("mark")).toHaveLength(2);
  });

  it("edit_file: the diff, and the same diff with one line when it failed", () => {
    const { container } = renderBlock([
      step("edit_file", { file_path: "/out/utils.py", old_string: "A = load()", new_string: "A = cached(load)" }, {
        state: "output-error",
        result: "Error: String not found in file: 'A = load()'",
      }),
    ]);
    expand("Edit utils.py");
    expect(screen.getByLabelText("Changes to utils.py")).toBeInTheDocument();
    expect(container.textContent).toContain("the text to replace isn't in the file any more");
    expectNoJson(container);
  });

  it("write_file while its arguments stream: the file it is writing and its text so far, never JSON", () => {
    const { container } = renderBlock(
      [
        step("write_file", "", {
          state: "input-streaming",
          argsText: String.raw`{"name": "write_file", "args": {"file_path": "/out/summary.md", "content": "# Returns\n\nMost"`,
        }),
      ],
      { live: true },
    );
    expect(screen.getAllByText("Writing summary.md…").length).toBeGreaterThan(0);
    expect(container.textContent).toContain("Most");
    expectNoJson(container);
  });

  it("execute: its description as the title, the command panel with the outcome in its footer", () => {
    renderBlock([
      step("execute", { command: "cd output && python -m pytest -q", description: "run the test suite" }, {
        result: "..F\n[stderr]\nFAILED test_retry\n[Command failed with exit code 1]",
      }),
    ]);
    // The step's row and the block's header both say what it was for.
    expect(screen.getAllByText("Run the test suite")).toHaveLength(2);
    expect(screen.getByText("exit 1")).toBeInTheDocument();
    expect(screen.getByText("auto-ran")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show the output" }));
    expect(screen.getByText("FAILED test_retry")).toBeInTheDocument();
  });

  it("an MCP auth failure: its row and a reconnect line, never the raw message", () => {
    const { container } = renderBlock([
      step("linear__list_issues", { team: "PLAT" }, {
        state: "output-error",
        result: "Tool 'list_issues' failed: McpError: Authentication required — the Linear token was rejected (401).",
      }),
    ]);
    expect(screen.getByText("Linear needs reconnecting")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reconnect" })).toHaveAttribute("href", "/plugins?tab=mcp");
    expect(container.textContent).not.toContain("McpError");
  });

  it("a gated write looks like the write itself, with only a Needs approval chip", () => {
    const pending = step("write_file", { file_path: "/out/rotation.md", content: "# Key rotation" }, {
      state: "input-available",
      approval: { kind: "hitl", id: "i1", threadId: "t", status: "pending", content: {} },
    } as Partial<TimelineToolExecution>);
    renderBlock([pending]);
    expect(screen.getByText("Needs approval")).toBeInTheDocument();
    expand("Write rotation.md");
    expect(screen.getByText("Markdown · 1 line")).toBeInTheDocument();
    expect(screen.queryByText(/respond in the bar below/)).not.toBeInTheDocument();
    expect(screen.queryByText("Content")).not.toBeInTheDocument();
  });
});

describe("a running thinking block", () => {
  it("stays collapsed and peeks at its newest step; opened, the peek gives way to the steps", async () => {
    const thought = { kind: "thought" as const, id: "t1", text: "**Reading**\n\nLooking at the sales file first." };
    const { rerender } = render(
      <CoTBlock block={block(thought)} runId="run-1" isLiveActive open={false} onOpenChange={() => {}} />,
    );
    const peek = document.querySelector('[aria-live="polite"]') as HTMLElement;
    expect(peek).not.toBeNull();
    expect(within(peek).getByText("Looking at the sales file first.")).toBeInTheDocument();
    rerender(<CoTBlock block={block(thought)} runId="run-1" isLiveActive open onOpenChange={() => {}} />);
    await waitFor(() => expect(document.querySelector('[aria-live="polite"]')).toBeNull());
  });

  it("drops the peek once the block is done", () => {
    const thought = { kind: "thought" as const, id: "t1", text: "Done thinking." };
    render(<CoTBlock block={block(thought)} runId="run-1" isLiveActive={false} open={false} onOpenChange={() => {}} />);
    expect(document.querySelector('[aria-live="polite"]')).toBeNull();
  });
});
