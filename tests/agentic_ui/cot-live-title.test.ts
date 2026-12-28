import { describe, expect, it } from "vitest";

import {
  finalCoTTitle,
  liveCoTTitle,
  thoughtTitle,
  withoutThoughtTitle,
} from "@/features/chat/lib/cotTitle";
import { answerSummary } from "@/features/chat/lib/workSummary";
import { i18n } from "@/shared/lib/i18n";
import type { TimelineBlock, ThinkingBlockItem } from "@/shared/lib/types";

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

  it("names a known tool by its step title", () => {
    expect(liveCoTTitle([thought("**One**"), tool("read_file", { file_path: "/docs/report.pdf" })])).toBe(
      "Read report.pdf",
    );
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

  it("names the servers whose tools ran", () => {
    const originOf = (name: string) =>
      name.startsWith("tav")
        ? { serverName: "Tavily", logo: null, site: null, tool: name, readOnly: true, destructive: false }
        : null;
    expect(
      finalCoTTitle([done("tav__search"), done("tav__extract"), done("read_file", { file_path: "/a.md" })], originOf),
    ).toBe("Used Tavily, read 1 file");
  });
});

describe("answerSummary — what a whole answer did", () => {
  it("adds the agents it started to its steps, and not the ones that only went on", () => {
    const thinking = (id: string, items: ThinkingBlockItem[]) => ({ kind: "thinking", id, items }) as TimelineBlock;
    expect(
      answerSummary([
        thinking("b1", [done("message_agent", { to: "task-1" })]),
        { kind: "task_ref", id: "b2", taskId: "task-1", name: "writer", action: "update" },
        { kind: "task_ref", id: "b3", taskId: "task-2", name: "researcher" },
        thinking("b4", [done("read_file", { file_path: "/a.md" })]),
      ]),
    ).toBe("Messaged 1 agent, started 1 agent, read 1 file");
    expect(answerSummary([thinking("b1", [thought("**Hm**")])])).toBeNull();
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
    expect(finalCoTTitle([thought("**Planning**\n\nx"), tool("fetch_weather")])).toBe("Used Fetch weather");
    expect(
      finalCoTTitle([{ kind: "delegation", id: "d", taskId: "tc-1", type: "fact-checker" }]),
    ).toBe("Delegated to the fact-checker sub-agent");
  });

  it("skips an empty thought and is null for an empty block", () => {
    expect(finalCoTTitle([thought("**Found it**"), thought("")])).toBe("Found it");
    expect(finalCoTTitle([])).toBeNull();
  });
});

describe("a thought's title is said only in the header", () => {
  it("drops the bold title from the step", () => {
    expect(withoutThoughtTitle("**Updating task status**\n\nI need to report…")).toBe("I need to report…");
    expect(withoutThoughtTitle("No title here")).toBe("No title here");
  });
});
