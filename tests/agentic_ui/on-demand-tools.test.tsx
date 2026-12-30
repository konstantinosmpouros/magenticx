// @vitest-environment happy-dom
/**
 * The agent looking up its own tools (plan 59): the chat shows which service and
 * which tools, by logo and name, and never a definition or a raw tool name.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({ Response: () => null }));

import { TimelineToolItem } from "@/features/chat/components/message_parts/CoTBlock";
import { latestStepTitle } from "@/features/chat/lib/cotTitle";
import type { McpToolOrigin } from "@/features/chat/lib/mcpToolDirectory";
import { McpToolOriginContext } from "@/features/chat/lib/mcpToolOriginContext";
import type { TimelineToolExecution } from "@/shared/lib/types";

const origin = (serverName: string, tool: string): McpToolOrigin => ({
  serverName, tool, logo: `/logos/${serverName}.svg`, site: null, readOnly: true, destructive: false,
});
const originOf = (name: string): McpToolOrigin | null =>
  name === "gmail__" ? origin("Gmail", "") : name === "github__" ? origin("GitHub", "")
    : ["search_threads", "get_message"].includes(name) ? origin("Gmail", name) : null;

const show = (name: string, args: unknown, result: string) => {
  const tool = {
    kind: "tool", id: "t1", name, state: "output-available", argsText: JSON.stringify(args), result,
  } as unknown as TimelineToolExecution;
  return render(
    <McpToolOriginContext.Provider value={originOf}>
      <TimelineToolItem tool={tool} runId="r" isLast />
    </McpToolOriginContext.Provider>,
  );
};

describe("the agent looking up its own tools", () => {
  it("loads tools by name in words, each with its service's logo", () => {
    const { container } = show("load_tools", { names: ["search_threads", "get_message", "render_chart"] }, "");
    expect(screen.getByText("Load 3 tools")).toBeInTheDocument();
    expect(screen.getByText("Search threads")).toBeInTheDocument();
    expect(screen.getByText("Get message")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/_/);
    expect(container.querySelectorAll('img[src="/logos/Gmail.svg"]')).toHaveLength(2);
  });

  it("sums up one service in its row, with the name the user knows", () => {
    show("discover_tools", { source: "github" }, JSON.stringify({ found: [{ id: "github", title: "Github", builtin: false, tools: 47 }] }));
    expect(screen.getByText("See what GitHub offers")).toBeInTheDocument();
    expect(screen.getByText("47 tools")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the service in the header as in the row, however the agent wrote it", () => {
    const look = (result: string) =>
      latestStepTitle(
        [{ kind: "tool", id: "t", name: "discover_tools", state: "output-available", argsText: '{"source":"Github"}', result }] as never,
        originOf,
      );
    expect(look(JSON.stringify({ found: [{ id: "github", title: "Github", builtin: false, tools: 47 }] }))).toBe("See what GitHub offers");
    // Before its result is here, too.
    expect(look("")).toBe("See what GitHub offers");
  });

  it("sums up several services, opened on demand", () => {
    show("discover_tools", {}, JSON.stringify({ found: [
      { id: "gmail", title: "Gmail", builtin: false, tools: 30 }, { id: "canvas", title: "Canvas", builtin: true, tools: 4 },
    ] }));
    expect(screen.getByText("34 tools")).toBeInTheDocument();
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("shows nothing raw for a result it cannot read", () => {
    const { container } = show("discover_tools", { words: "mail" }, '{"name":"search_threads","parameters":{}}');
    expect(container.textContent).not.toContain("parameters");
  });
});
