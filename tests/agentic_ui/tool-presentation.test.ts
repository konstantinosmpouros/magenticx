/**
 * How a tool call is presented in the chain of thought.
 *
 * Every tool of our own agents reads as words with its own icon: the last test
 * reads the agents service's sources, so a tool added there without a name here
 * fails. A connector's or an MCP server's tool needs nothing here to render.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { TOOL_PRESENTATION, toolIcon, toolLabel } from "@/shared/lib/consts";

describe("tool labels", () => {
  it("gives view_image a human label", () => {
    expect(toolLabel("view_image")).toBe("View image");
  });

  it("falls back to the raw name for anything unlisted", () => {
    expect(toolLabel("tavily/tavily-search")).toBe("tavily/tavily-search");
    expect(toolLabel("")).toBe("");
  });
});

describe("unlisted names", () => {
  it("guards against a prototype key being read off the record", () => {
    expect(toolLabel("toString")).toBe("toString");
    expect(toolIcon("constructor")).toBeUndefined();
  });
});

describe("icons", () => {
  it("gives every builtin verb a glyph of its own", () => {
    // A column of identical wrenches gives the eye nothing to scan by.
    for (const name of [
      "read_file",
      "ls",
      "grep",
      "glob",
      "write_file",
      "edit_file",
      "execute",
      "remember",
      "forget",
      "search_past_conversations",
      "view_image",
    ]) {
      expect(toolIcon(name), `${name} should have an icon`).toBeTruthy();
    }
  });

  it("shares one glyph across tools that do the same kind of thing", () => {
    // Scanning is by action, not by name: two searches, two writes, three
    // memory verbs.
    expect(toolIcon("glob")).toBe(toolIcon("grep"));
    expect(toolIcon("edit_file")).toBe(toolIcon("write_file"));
    expect(toolIcon("forget")).toBe(toolIcon("remember"));
    expect(toolIcon("search_past_conversations")).toBe(toolIcon("remember"));
  });

  it("leaves an unlisted tool without one, so the caller keeps its default", () => {
    expect(toolIcon("tavily/tavily-search")).toBeUndefined();
  });
});

describe("the agents' own tools", () => {
  const TOOLS_DIR = path.resolve(process.cwd(), "../agents/harness/tools");

  /** Every tool name the agents service declares: `BuiltinTool("…")` and `…_TOOL_NAME = "…"`. */
  const declared = (): string[] => {
    const names = new Set<string>();
    for (const entry of readdirSync(TOOLS_DIR, { recursive: true, encoding: "utf-8" })) {
      if (!entry.endsWith(".py")) continue;
      const source = readFileSync(path.join(TOOLS_DIR, entry), "utf-8");
      for (const match of source.matchAll(/(?:BuiltinTool\(\s*|_TOOL_NAME(?:: \w+)? = )"([a-z_]+)"/g)) names.add(match[1]);
    }
    // The envelope a call is written in (plan 59): the chat only ever gets the tool inside it.
    names.delete("use_tool");
    return [...names].sort();
  };

  it("finds them in the sources", () => {
    expect(declared().length).toBeGreaterThan(40);
    expect(declared()).toEqual(expect.arrayContaining(["ls", "message_agent", "check_subagent", "research_note", "draft_patch"]));
  });

  it("gives each one a name in words and an icon", () => {
    const missing = declared().filter((name) => !toolIcon(name) || /_|lib\.tools/.test(toolLabel(name)) || toolLabel(name) === name);
    expect(missing, "add them to TOOL_PRESENTATION and to lib.tools in every language").toEqual([]);
  });

  it("has a name for every icon", () => {
    for (const name of Object.keys(TOOL_PRESENTATION)) expect(toolLabel(name), name).not.toMatch(/lib\.tools/);
  });
});
