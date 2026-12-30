import { describe, expect, it } from "vitest";

import {
  isOnlyHeadline,
  latestStepTitle,
  liveCoTTitle,
  thoughtTitle,
  withoutThoughtTitle,
  workTitle,
} from "@/features/chat/lib/cotTitle";
import { i18n } from "@/shared/lib/i18n";
import type { ThinkingBlockItem } from "@/shared/lib/types";

/**
 * A live chain of thought names its latest step in its header (a thought's
 * headline, the tool in use); a finished one says how long it took and what was done, counted.
 */

const thought = (text: string): ThinkingBlockItem => ({ kind: "thought", id: `t-${text}`, text });
const tool = (name: string, args: unknown = {}): ThinkingBlockItem =>
  ({
    kind: "tool",
    id: `tool-${name}`,
    name,
    argsText: JSON.stringify(args),
    state: "input-available",
  }) as unknown as ThinkingBlockItem;

describe("thoughtTitle", () => {
  it("takes a reasoning summary's bold headline", () => {
    expect(thoughtTitle("**Weighing the sources**\n\nI need to compare…")).toBe("Weighing the sources");
  });

  it("falls back to the first line without markdown", () => {
    expect(thoughtTitle("\n## Planning the *search*\nmore")).toBe("Planning the search");
  });

  it("clips a long line", () => {
    const title = thoughtTitle("x".repeat(200));
    expect(title.length).toBeLessThanOrEqual(72);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("liveCoTTitle", () => {
  it("names the latest thought", () => {
    expect(liveCoTTitle([thought("**One**\n\na"), thought("**Two**\n\nb")])).toBe("Two");
  });

  it("says what a known tool is doing", () => {
    expect(liveCoTTitle([thought("**One**"), tool("read_file", { file_path: "/docs/report.pdf" })])).toBe(
      "Reading report.pdf…",
    );
    expect(liveCoTTitle([tool("execute", { command: "python a.py", description: "Add up the costs" })])).toBe(
      "Running a command…",
    );
    expect(liveCoTTitle([tool("grep", { pattern: "x" })])).toBe("Searching files…");
  });

  it("says which tool is in use otherwise", () => {
    expect(liveCoTTitle([tool("fetch_weather")])).toBe("Using Fetch weather");
  });

  it("names a hand-off", () => {
    expect(
      liveCoTTitle([{ kind: "delegation", id: "d", taskId: "tc-1", type: "fact-checker" }]),
    ).toBe("Delegating to the fact-checker sub-agent");
  });

  it("skips an empty thought and has nothing to say for an empty block", () => {
    expect(liveCoTTitle([thought("**Found it**"), thought("")])).toBe("Found it");
    expect(liveCoTTitle([])).toBeNull();
  });
});

/** A step that went through, told apart by its arguments. */
const done = (name: string, args: Record<string, unknown> = {}, state = "output-available"): ThinkingBlockItem =>
  ({
    kind: "tool",
    id: `${name}-${JSON.stringify(args)}`,
    name,
    argsText: JSON.stringify(args),
    state,
    // A write counts only with its own success sentence.
    result: name === "write_file" ? `Updated file ${args.file_path}` : "ok",
  }) as unknown as ThinkingBlockItem;

describe("workTitle — a finished stretch says how long it took and what was done", () => {
  it("is Worked with a tool in it, counted by kind in the order they came up", () => {
    expect(
      workTitle(
        [
          thought("**Planning**"),
          { kind: "delegation", id: "d", taskId: "tc-1", type: "fact-checker" },
          done("tav__search", { q: "a" }),
          done("tav__search", { q: "b" }),
          done("read_file", { file_path: "/a.md" }),
          done("execute", { command: "ls" }),
          done("web_search", { query: "x" }),
          thought("**All set**"),
        ],
        72_000,
      ),
    ).toEqual({ label: "Worked for 1m 12s", detail: "1 sub-agent, 2 MCP tools, 1 file read, 1 command, 1 web search" });
  });

  it("is Thought with thoughts alone, and never says their words", () => {
    expect(workTitle([thought("**Choosing**\n\nx"), thought("Then I answer.")], 4_000)).toEqual({ label: "Thought for 4s", detail: null });
    expect(workTitle([thought("**Choosing**")], null)).toEqual({ label: "Reasoning", detail: null });
  });

  it("counts a file once, however often it was used", () => {
    expect(
      workTitle(
        [
          done("read_file", { file_path: "/a.md", offset: 0 }),
          done("read_file", { file_path: "/a.md", offset: 100 }),
          done("write_file", { file_path: "/b.md" }),
        ],
        null,
      ).detail,
    ).toBe("1 file read, 1 file write");
  });

  it("leaves out what failed, the agent's own to-do list and a file shown, which has its tile", () => {
    const items = [
      done("write_todos"),
      done("present_artifact", { path: "/a.md" }),
      done("read_file", { file_path: "/a.md" }),
      done("read_file", { file_path: "/b.md" }),
      done("execute", { command: "x" }, "output-error"),
    ];
    expect(workTitle(items, null).detail).toBe("2 file reads");
    expect(workTitle(items.slice(0, 2), 3_000)).toEqual({ label: "Worked for 3s", detail: null });
  });

  it("totals the other tools, and never lists their names", () => {
    expect(workTitle([done("read_async_task"), done("ask_async_task"), done("ls")], null).detail).toBe("2 tools, 1 file search");
  });

  it("knows a connector's tool by the list of servers too", () => {
    const originOf = () => ({ serverName: "Charts", tool: "x", logo: null, site: null, readOnly: true, destructive: false }) as never;
    expect(workTitle([done("render_team_chart")], null, originOf).detail).toBe("1 MCP tool");
  });

  it("speaks the reader's language", async () => {
    await i18n.changeLanguage("el");
    expect(workTitle([done("tav__search", { q: "a" }), done("tav__search", { q: "b" })], 9_000)).toEqual({
      label: "Εργάστηκε για 9s".replace("9s", i18n.t("chat:duration.s", { s: 9 })),
      detail: "2 εργαλεία MCP",
    });
  });
});

describe("a thought's words never stand twice", () => {
  const plain = thought("I'm weighing whether to ask the writer.\n\nThen I answer.");

  it("does not name a running block by a thought without a headline", () => {
    expect(liveCoTTitle([plain])).toBeNull();
    expect(liveCoTTitle([tool("read_file", { file_path: "/a.pdf" }), plain])).toBeNull();
  });

  it("knows a thought that is only its headline", () => {
    expect(isOnlyHeadline("**Found it**\n")).toBe(true);
    expect(isOnlyHeadline("**Found it**\n\nHere.")).toBe(false);
    expect(isOnlyHeadline("Found it")).toBe(false);
  });

  it("gives the first line where the title stands alone", () => {
    expect(latestStepTitle([plain])).toBe("I'm weighing whether to ask the writer.");
  });
});

describe("a thought's title is said only in the header", () => {
  it("drops the bold title from the step", () => {
    expect(withoutThoughtTitle("**Updating task status**\n\nI need to report…")).toBe("I need to report…");
    expect(withoutThoughtTitle("No title here")).toBe("No title here");
  });
});
