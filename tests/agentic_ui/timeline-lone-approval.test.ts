import { describe, expect, it } from "vitest";

import { createTimeline, reduceTimelineEvents } from "@/features/inference/timeline";

/**
 * An approval the agent asks for must show in the conversation, not only in
 * the input-bar takeover. A gated tool's approval rides on its tool step; but
 * a card tool such as the Workflow builder's `workflow_finish` has no tool step,
 * and a reply that goes straight to it has no thinking either. The chat then
 * sat empty above "Change your workflow …", as if the agent had stopped. Such
 * an approval now gets a block of its own ("Waiting for approval…"), which
 * keeps the decision afterwards.
 */

const interrupt = (id: string, name: string) => ({
  type: "CUSTOM",
  name: "HITL_INTERRUPT",
  value: {
    thread_id: "thread-1",
    interrupt: { id, value: { action_requests: [{ name, args: { name: "City weather planner" } }] } },
  },
});

describe("an approval with nothing to ride on", () => {
  it("gets a block of its own, so the chat is not empty while it waits", () => {
    const timeline = reduceTimelineEvents(createTimeline(), [interrupt("int-1", "workflow_finish")]);
    expect(timeline.blocks).toHaveLength(1);
    const [block] = timeline.blocks;
    expect(block.kind).toBe("thinking");
    expect(block.kind === "thinking" && block.items).toEqual([
      expect.objectContaining({ kind: "hitl", id: "int-1", status: "pending" }),
    ]);
  });

  it("keeps the decision there once the user answers", () => {
    const timeline = reduceTimelineEvents(createTimeline(), [
      interrupt("int-1", "workflow_finish"),
      {
        type: "CUSTOM",
        name: "BRIDGE_HITL_RESOLVED",
        value: { interrupt_id: "int-1", decision: "approve", reason: null, decisions: null },
      },
    ]);
    const [block] = timeline.blocks;
    expect(block.kind === "thinking" && block.items[0]).toEqual(
      expect.objectContaining({ kind: "hitl", status: "approved" }),
    );
  });

  it("still rides on a gated tool's own step, with no block of its own", () => {
    const timeline = reduceTimelineEvents(createTimeline(), [
      { type: "TOOL_CALL_START", toolCallId: "call-1", toolCallName: "edit_file" },
      interrupt("int-2", "edit_file"),
    ]);
    expect(timeline.blocks).toHaveLength(1);
    const [block] = timeline.blocks;
    expect(block.kind === "thinking" && block.items).toEqual([
      expect.objectContaining({ kind: "tool", approval: expect.objectContaining({ id: "int-2" }) }),
    ]);
  });
});
