// @vitest-environment happy-dom
/**
 * The agent notifies the person's phone (`notify_user`): an ordinary step in the
 * chat, and news for whoever is reading it, so that their phone stays quiet.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({ Response: () => null }));

import { TimelineToolItem } from "@/features/chat/components/message_parts/CoTBlock";
import { notificationNews } from "@/features/chat/lib/notifyUser";
import { toolMeta } from "@/features/chat/lib/toolPresentation";
import { foldTimeline } from "@/features/inference/timeline";
import type { TimelineToolExecution } from "@/shared/lib/types";

const start = (id: string, name: string) => ({ type: "TOOL_CALL_START", toolCallId: id, toolCallName: name });
const result = (id: string, content = "On its way") => ({ type: "TOOL_CALL_RESULT", toolCallId: id, messageId: `m-${id}`, content });
const news = (...events: object[]) => notificationNews(foldTimeline([{ type: "RUN_STARTED" }, ...events] as never));

describe("the news of an open chat", () => {
  it("is each notification, when it appears and when it is on its way", () => {
    const called = news(start("a", "notify_user"));
    const queued = news(start("a", "notify_user"), result("a"));
    const second = news(start("a", "notify_user"), result("a"), start("b", "notify_user"));
    expect([called.length, queued.length, second.length]).toEqual([1, 1, 2]);
    expect(new Set([called, queued, second].map((list) => list.join("|"))).size).toBe(3);
  });

  it("is no other tool, and nothing without a running answer", () => {
    expect(news(start("a", "read_file"), result("a"))).toEqual([]);
    expect(notificationNews(null)).toEqual([]);
  });
});

describe("its step", () => {
  const show = (text: string) => {
    const args = { message: "The price dropped" };
    const tool = {
      kind: "tool", id: "t1", name: "notify_user", state: "output-available", argsText: JSON.stringify(args), result: text,
    } as unknown as TimelineToolExecution;
    return render(<TimelineToolItem tool={tool} runId="r" isLast />);
  };

  it("has a name in words", () => {
    const { container } = show("On its way to the user's phone.");
    expect(screen.getByText("Send a notification to your phone")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/notify_user|not sent/);
  });

  it("says when nothing was sent", () => {
    show("Not sent: no phone is connected.");
    expect(screen.getByText("not sent")).toBeInTheDocument();
    expect(toolMeta("notify_user", {}, "On its way to the user's phone.")).toBeUndefined();
  });
});
