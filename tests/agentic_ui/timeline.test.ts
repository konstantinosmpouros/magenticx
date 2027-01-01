import { describe, expect, it } from "vitest";

import {
  createTimeline,
  finalizeTimeline,
  reduceTimelineEvents,
  timelineThoughtStrings,
} from "@/features/inference/timeline";

/**
 * The run timeline is the one reducer every message on screen is rendered from,
 * and it is folded by three different callers (live stream frames, REST
 * snapshot hydration, persisted-message replay). These tests pin the invariants
 * that make that safe to do — ordering, idempotence, and tolerance of junk — so
 * the Phase 5 restructure has something to fail against.
 */

const text = (delta: string, seq?: number) => ({
  type: "TEXT_MESSAGE_CHUNK",
  delta,
  ...(seq === undefined ? {} : { seq }),
});

const thinking = (delta: string, seq?: number) => ({
  type: "THINKING_TEXT_MESSAGE_CONTENT",
  delta,
  ...(seq === undefined ? {} : { seq }),
});

describe("reduceTimelineEvents", () => {
  it("folds successive text deltas into a single content block", () => {
    const state = reduceTimelineEvents(createTimeline(), [
      text("Hello"),
      text(", "),
      text("world"),
    ]);

    const content = state.blocks.filter((b) => b.kind === "content");
    expect(content).toHaveLength(1);
    expect((content[0] as { text: string }).text).toBe("Hello, world");
  });

  it("ignores events whose seq was already applied", () => {
    // The live socket can replay from `since` after a reconnect, so the same
    // frame legitimately arrives twice. Re-applying it would double the text.
    const first = reduceTimelineEvents(createTimeline(), [text("a", 1), text("b", 2)]);
    const replayed = reduceTimelineEvents(first, [text("a", 1), text("b", 2), text("c", 3)]);

    const content = replayed.blocks.filter((b) => b.kind === "content");
    expect((content[0] as { text: string }).text).toBe("abc");
    expect(replayed.lastSeq).toBe(3);
  });

  it("survives malformed events instead of throwing", () => {
    // A single bad frame must never take down the whole conversation view.
    // Note the tool event legitimately closes the open content block, so the
    // trailing text lands in a NEW block — this asserts nothing was lost, not
    // that everything stayed in one block.
    const state = reduceTimelineEvents(createTimeline(), [
      text("before"),
      null as never,
      "not-an-object" as never,
      { type: "TOOL_CALL_START", toolCallId: "t1", toolCallName: "search" },
      text("after"),
    ]);

    const content = state.blocks
      .filter((b) => b.kind === "content")
      .map((b) => (b as { text: string }).text);
    expect(content.join("")).toBe("beforeafter");
  });

  it("returns the same object when there is nothing to apply", () => {
    // Identity is load-bearing: memoized block components re-render when it changes.
    const state = reduceTimelineEvents(createTimeline(), [text("x")]);
    expect(reduceTimelineEvents(state, [])).toBe(state);
  });

  it("refuses to mutate a terminal timeline", () => {
    // A late frame arriving after the run finished must not reopen it.
    const finished = finalizeTimeline(
      reduceTimelineEvents(createTimeline(), [text("done")]),
      "completed",
    );
    const after = reduceTimelineEvents(finished, [text(" MORE")]);

    expect(after).toBe(finished);
    const content = after.blocks.filter((b) => b.kind === "content");
    expect((content[0] as { text: string }).text).toBe("done");
  });

  it("does not mutate the input state", () => {
    const before = reduceTimelineEvents(createTimeline(), [text("one")]);
    const beforeBlocks = before.blocks;

    const after = reduceTimelineEvents(before, [text(" two", 5)]);

    expect(after).not.toBe(before);
    expect(before.blocks).toBe(beforeBlocks);
    expect((before.blocks.filter((b) => b.kind === "content")[0] as { text: string }).text).toBe(
      "one",
    );
  });
});

describe("finalizeTimeline", () => {
  it("marks the run terminal with its status", () => {
    const state = finalizeTimeline(
      reduceTimelineEvents(createTimeline(), [text("hi")]),
      "completed",
    );

    expect(state.terminal).toBe(true);
    expect(state.terminalStatus).toBe("completed");
  });

  it("is idempotent for the same status", () => {
    const once = finalizeTimeline(createTimeline(), "failed");
    expect(finalizeTimeline(once, "failed")).toBe(once);
  });

  it("leaves a mid-run timeline open", () => {
    // The Done sentinel must not appear while a HITL interrupt is pending — the
    // run is paused, not finished.
    const state = reduceTimelineEvents(createTimeline(), [thinking("considering")]);
    expect(state.terminal).toBe(false);
  });
});

describe("timelineThoughtStrings", () => {
  it("extracts thinking text and tolerates an absent timeline", () => {
    const state = reduceTimelineEvents(createTimeline(), [thinking("step one")]);

    expect(timelineThoughtStrings(state).join(" ")).toContain("step one");
    expect(timelineThoughtStrings(null)).toEqual([]);
    expect(timelineThoughtStrings(undefined)).toEqual([]);
  });
});

describe("a card whose message ran again after an approval", () => {
  const custom = (name: string, value: Record<string, unknown>) => ({ type: "CUSTOM", name, value });
  const file = (id: string, path = `/conversation/output/${id}.md`, title = id) =>
    custom("PRESENT_ARTIFACT", { artifact_id: id, path, filename: path.split("/").pop(), title });
  const chart = (id: string) =>
    custom("RENDER_CHART", { chart_id: id, type: "bar", title: "T", x_key: "x", series: [{ key: "y", label: "Y" }], data: [{ x: "a", y: 1 }] });
  const start = (id: string, name = "write_file") => ({ type: "TOOL_CALL_START", toolCallId: id, toolCallName: name });
  const result = (id: string, content: string) => ({ type: "TOOL_CALL_RESULT", toolCallId: id, content });
  const interrupt = custom("HITL_INTERRUPT", {
    interrupt_id: "i1",
    thread_id: "t1",
    content: { action_requests: [{ name: "write_file", args: {} }], review_configs: [] },
  });
  const resolved = custom("BRIDGE_HITL_RESOLVED", { interrupt_id: "i1", decision: "approve" });
  const whole = (events: Record<string, unknown>[]) => reduceTimelineEvents(createTimeline(), events);
  /** One by one, each state frozen in text first: a frame must not write into the one before it. */
  const stepwise = (events: Record<string, unknown>[]) =>
    events.reduce<ReturnType<typeof createTimeline>>((state, event) => {
      const before = JSON.stringify(state);
      const next = reduceTimelineEvents(state, [event]);
      expect(JSON.stringify(state)).toBe(before);
      return next;
    }, createTimeline());
  const kinds = (events: Record<string, unknown>[]) => whole(events).blocks.map((block) => block.kind);

  it("keeps one tile for the file, where it was last presented", () => {
    const events = [
      text("Here is the diagram."),
      start("w1"),
      file("login"),
      interrupt,
      resolved,
      start("w1"),
      result("w1", "Updated file /conversation/output/login.md"),
      file("login"),
      text("The flow starts at the login page."),
    ];
    const state = whole(events);
    expect(state.blocks.filter((block) => block.kind === "artifact")).toHaveLength(1);
    expect(state.blocks.slice(-2).map((block) => block.kind)).toEqual(["artifact", "content"]);
    expect(stepwise(events)).toEqual(state);
  });

  it("knows the file by its id or its path, and takes the newer words", () => {
    const path = "/conversation/output/a.md";
    const state = whole([file("c1", path, "Old"), text("x"), file("c2", path, "New")]);
    expect(state.blocks.map((block) => block.kind)).toEqual(["content", "artifact"]);
    expect(state.blocks[1]).toMatchObject({ title: "New", artifactId: "c2" });
    // One that matches two earlier tiles takes the place of both.
    expect(kinds([file("c1", "/a.md"), file("c2", "/b.md"), file("c1", "/b.md")])).toEqual(["artifact"]);
    expect(kinds([file("c1", "/a.md"), file("c2", "/b.md")])).toEqual(["artifact", "artifact"]);
  });

  it("does not take files without an id or a path for the same one", () => {
    const bare = (filename: string) => custom("PRESENT_ARTIFACT", { artifact_id: "", path: "", filename, title: filename });
    expect(kinds([bare("a.md"), bare("b.md")])).toEqual(["artifact", "artifact"]);
  });

  it("keeps every later event on its own block", () => {
    const events = [
      file("login"),
      start("t1"),
      custom("TASK_SUBAGENT", { task_id: "s1", subagent_type: "writer", description: "d" }),
      start("t2", "read_file"),
      file("login"),
      // Both steps and the sub-agent stood after the tile that went.
      result("t1", "one"),
      result("t2", "two"),
      { type: "THINKING_TEXT_MESSAGE_START" },
      thinking("a"),
      thinking("b"),
      file("other"),
      file("login"),
      text("end"),
    ];
    const state = whole(events);
    const tools = state.blocks.flatMap((block) =>
      block.kind === "thinking" ? block.items.filter((item) => item.kind === "tool") : [],
    );
    expect(tools.map((tool) => [tool.id, tool.kind === "tool" && tool.result])).toEqual([
      ["t1", "one"],
      ["t2", "two"],
    ]);
    const { subagentIndexByKey } = state.fold;
    expect(Object.values(subagentIndexByKey)).toHaveLength(1);
    for (const index of Object.values(subagentIndexByKey)) expect(state.blocks[index].kind).toBe("subagent");
    expect(state.blocks.filter((block) => block.kind === "artifact").map((block) => block.filename)).toEqual(["other.md", "login.md"]);
    expect(new Set(state.blocks.map((block) => block.id)).size).toBe(state.blocks.length);
    expect(stepwise(events)).toEqual(state);
  });

  it("keeps one chart too", () => {
    const events = [text("a"), chart("k1"), interrupt, resolved, chart("k1"), chart("k2"), text("b")];
    expect(whole(events).blocks.filter((block) => block.kind === "chart")).toHaveLength(2);
    expect(stepwise(events)).toEqual(whole(events));
  });
});
