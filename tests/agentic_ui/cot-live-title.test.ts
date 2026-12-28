import { describe, expect, it } from "vitest";

import {
  finalCoTTitle,
  isOnlyHeadline,
  latestStepTitle,
  liveCoTTitle,
  thoughtTitle,
  withoutThoughtTitle,
} from "@/features/chat/lib/cotTitle";
import { i18n } from "@/shared/lib/i18n";
import type { ThinkingBlockItem } from "@/shared/lib/types";

/**
 * A live chain of thought names its latest step in its header (a thought's
 * headline, the tool in use); a finished one says what was done, counted.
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

describe("finalCoTTitle — several things done are counted", () => {
  it("counts by kind, in the order they came up, whatever was thought after", () => {
    expect(
      finalCoTTitle([
        thought("**Planning**"),
        done("read_file", { file_path: "/a.md" }),
        done("execute", { command: "ls" }),
        done("read_file", { file_path: "/b.md" }),
        done("execute", { command: "pwd" }),
        done("message_agent", { to: "task-1" }),
        done("message_agent", { to: "task-2" }),
        thought("**All set**"),
      ]),
    ).toBe("Read 2 files, ran 2 commands, messaged 2 agents");
  });

  it("counts a file or an agent once, however often it was used", () => {
    expect(
      finalCoTTitle([
        done("read_file", { file_path: "/a.md", offset: 0 }),
        done("read_file", { file_path: "/a.md", offset: 100 }),
        done("write_file", { file_path: "/b.md" }),
      ]),
    ).toBe("Read 1 file, wrote 1 file");
  });

  it("names the one thing done, not the thought after it", () => {
    expect(finalCoTTitle([done("read_file", { file_path: "/a.md" }), thought("**All set**")])).toBe("Read a.md");
  });

  it("leaves out what failed, the agent's own to-do list and a file shown, which has its tile", () => {
    expect(
      finalCoTTitle([
        done("write_todos"),
        done("present_artifact", { path: "/a.md" }),
        done("read_file", { file_path: "/a.md" }),
        done("read_file", { file_path: "/b.md" }),
        done("execute", { command: "x" }, "output-error"),
      ]),
    ).toBe("Read 2 files");
  });

  it("keeps the accent of a Greek first letter", async () => {
    await i18n.changeLanguage("el");
    expect(
      finalCoTTitle([done("message_agent", { to: "task-1" }), done("message_agent", { to: "task-2" })]),
    ).toBe("Έστειλε μήνυμα σε 2 πράκτορες");
  });

  it("totals the other tools, a connector's among them, and never lists their names", () => {
    expect(finalCoTTitle([done("read_async_task"), done("ask_async_task"), done("ls")])).toBe("Used 2 tools, searched files");
    expect(finalCoTTitle([done("tav__search", { q: "a" }), done("tav__search", { q: "b" })])).toBe("Used 2 tools");
  });
});

describe("a thought's words never stand twice", () => {
  const plain = thought("I'm weighing whether to ask the writer.\n\nThen I answer.");

  it("does not name a block, running or done, by a thought without a headline", () => {
    expect(finalCoTTitle([plain])).toBeNull();
    expect(liveCoTTitle([plain])).toBeNull();
    expect(liveCoTTitle([tool("read_file", { file_path: "/a.pdf" }), plain])).toBeNull();
  });

  it("keeps an earlier headline of the finished block", () => {
    expect(finalCoTTitle([thought("**Choosing**\n\nx"), plain])).toBe("Choosing");
  });

  it("names no finished block by a thought that is only its headline", () => {
    expect(isOnlyHeadline("**Found it**\n")).toBe(true);
    expect(isOnlyHeadline("**Found it**\n\nHere.")).toBe(false);
    expect(isOnlyHeadline("Found it")).toBe(false);
    expect(finalCoTTitle([thought("**Found it**")])).toBeNull();
  });

  it("gives the first line where the title stands alone", () => {
    expect(latestStepTitle([plain])).toBe("I'm weighing whether to ask the writer.");
  });
});

describe("finalCoTTitle — the last step names the finished block", () => {
  it("is the last thought's headline when the block ends on a thought", () => {
    expect(finalCoTTitle([tool("read_file", { file_path: "/a.pdf" }), thought("**Settled on the plan**\n\nx")])).toBe(
      "Settled on the plan",
    );
  });

  it("says what a tool did when the block ends on a tool", () => {
    expect(finalCoTTitle([thought("**Planning**\n\nx"), tool("read_file", { file_path: "/a.pdf" })])).toBe("Read a.pdf");
    expect(finalCoTTitle([thought("**Planning**\n\nx"), tool("fetch_weather")])).toBe("Used 1 tool");
    expect(
      finalCoTTitle([{ kind: "delegation", id: "d", taskId: "tc-1", type: "fact-checker" }]),
    ).toBe("Delegated to the fact-checker sub-agent");
  });

  it("skips an empty thought and is null for an empty block", () => {
    expect(finalCoTTitle([thought("**Found it**\n\nIt is here."), thought("")])).toBe("Found it");
    expect(finalCoTTitle([])).toBeNull();
  });
});

describe("a thought's title is said only in the header", () => {
  it("drops the bold title from the step", () => {
    expect(withoutThoughtTitle("**Updating task status**\n\nI need to report…")).toBe("I need to report…");
    expect(withoutThoughtTitle("No title here")).toBe("No title here");
  });
});
