// @vitest-environment happy-dom
/**
 * What a look at the earlier part of a chat says: "Looked back in this chat",
 * the quotes it found, and never the file they are kept in. The `grep` and
 * `read_file` steps of saved chats that read that file say the same.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ToolStepBody } from "@/features/chat/components/message_parts/ToolCallViews";
import { presentApproval } from "@/features/chat/lib/approvalPresentation";
import { toolMeta, toolTitle, toolTitleHint } from "@/features/chat/lib/toolPresentation";
import type { TimelineToolExecution } from "@/shared/lib/types";

const step = (name: string, args: Record<string, unknown>, result: string) =>
  render(
    <ToolStepBody
      tool={{ kind: "tool", id: "t", name, state: "output-available", argsText: JSON.stringify(args), result } as TimelineToolExecution}
      args={args} isMcp={false} hasMeta={false}
    />,
  );

describe("look_back", () => {
  it("is titled with the words looked for", () => {
    expect(toolTitle("look_back", { words: "price" })).toBe("Looked back in this chat for “price”");
    expect(toolTitle("look_back", {})).toBe("Looked back in this chat");
    expect(presentApproval({ toolName: "look_back", args: { words: "price" } } as never)).toEqual({
      title: 'Look back in this chat for "price"', fields: [],
    });
  });

  it("shows what was found as quotes, with who said it", () => {
    const { container } = step("look_back", { words: "price" }, JSON.stringify({ compacted: true, passages: [
      { who: "agent", when: "2026-12-05T14:02:00+02:00", text: "It is **12 €** per seat" },
      { who: "tool", when: null, text: "" },
    ] }));
    expect(container.querySelector("blockquote")?.textContent).toContain("It is 12 € per seat");
    expect(screen.getByText(/^The agent · .*2026/)).toBeTruthy();
    expect(screen.getByText("The result of an action")).toBeTruthy();
  });

  it("leaves out a message that had no words, only a tool call", () => {
    const { container } = step("look_back", { words: "price" }, JSON.stringify({ compacted: true, passages: [
      { who: "agent", when: "2026-12-05T14:02:00+02:00", text: "" },
      { who: "user", when: "2026-12-05T14:01:00+02:00", text: "What is the price?" },
    ] }));
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(screen.queryByText(/^The agent/)).toBeNull();
  });

  it("says when there was nothing to find", () => {
    step("look_back", {}, '{"compacted":false,"passages":[]}');
    expect(screen.getByText(/Nothing has been compacted here yet/)).toBeTruthy();
    expect(step("look_back", {}, "not json").container.textContent).toBe("");
  });
});

describe("a read of the kept history in a saved chat", () => {
  const path = "/conversation_history/3f2a.md";

  it.each([
    ["grep", { pattern: "price", path }, `${path}:\n  5: Human`],
    ["read_file", { file_path: path }, "@@ lines 1-9 of 40 @@\nx"],
  ])("%s reads like look_back, without the path", (name, args, result) => {
    expect(toolTitle(name, args)).toBe("Looked back in this chat");
    expect(toolTitleHint(name, args)).toBeUndefined();
    expect(toolMeta(name, args, result)).toBeUndefined();
    expect(step(name, args, result).container.textContent).toBe("");
  });

  it("leaves every other file as it was", () => {
    expect(toolTitle("read_file", { file_path: "/conversation/output/conversation_history.md" })).toBe("Read conversation_history.md");
  });
});
