// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * Deep research in the chat (plan 06 P2, UI).
 *
 * Pinned:
 * - the reducer: one `research` block per answer from RESEARCH_PROGRESS
 *   (stage, counters, limits, every log line up to 200, the plan kept until a
 *   new one, source tiers merged), RESEARCH_REPORT on it, BRIDGE_RUN_EXPIRED
 *   marking it; a malformed event dropped; replayed one by one the same;
 * - the card's phase rules: report → tile, expired, failed, stopped (draft
 *   kept or not), waiting on answers / the plan, answered in chat (quiet);
 * - the card: stage, plan rows, meters, the progress bar, Stop, Details;
 *   waiting without Stop; the tile's gist, counts, the budget that ended a
 *   partial report, Open report into the canvas; stopped with Open draft;
 *   expired;
 * - the details sheet: sources grouped by tier with the blocked count, and
 *   the Activity tab's log;
 * - the answer: the card replaces the search / read tool steps, and a
 *   presented file that is the report is not drawn twice.
 */
import { createTimeline, finalizeTimeline, MAX_RESEARCH_LOG, reduceTimelineEvents } from "@/features/inference/timeline";
import { researchCardPhase, researchMeters, tierGroups } from "@/features/chat/lib/researchView";
import { researchBlockOf } from "@/features/chat/lib/researchRuns";
import { ResearchCard } from "@/features/chat/components/message_parts/ResearchCard";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import { ResearchRunsContext } from "@/features/chat/lib/researchContext";
import { CanvasOpenerContext } from "@/features/chat/lib/canvasOpener";
import type { AgentCommandContextValue } from "@/features/chat/hooks/useAgentCommandMode";
import type { ResearchBlock, RunTimeline } from "@/shared/lib/types";

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
const custom = (name: string, value: Record<string, unknown>) => ({ type: "CUSTOM", name, value });
const counters = (sources = 0, toolCalls = 0) => ({ sources, toolCalls, elapsedS: 95, outputTokens: 1200 });
const LIMITS = { sources: 40, toolCalls: 60, seconds: 900, outputTokens: 24000 };
const progress = (value: Record<string, unknown>) =>
  custom("RESEARCH_PROGRESS", { researchId: "r1", counters: counters(), limits: LIMITS, progress: 0.1, ...value });
const PLAN = {
  questions: [
    { id: "p1", text: "What changed in the EU AI Act timeline?", status: "done" },
    { id: "p2", text: "Which obligations apply to SMEs?", status: "active" },
    { id: "p3", text: "What do the regulators say?", status: "pending" },
  ],
  note: "Focus on 2026",
};
const SOURCE_A = { id: "aaa111", url: "https://eur-lex.europa.eu/act", title: "AI Act", snippet: "", tool: "web_search" };
const SOURCE_B = { id: "bbb222", url: "https://www.reuters.com/ai", title: "Reuters", snippet: "", tool: "web_search" };
const SOURCE_C = { id: "ccc333", url: "https://blog.example.com/post", title: "A blog", snippet: "", tool: "web_search" };
const sources = (...list: Record<string, unknown>[]) => custom("SOURCES", { tool_call_id: "t1", sources: list });
const toolStart = (id: string, name = "web_search") => ({ type: "TOOL_CALL_START", toolCallId: id, toolCallName: name });
const toolEnd = (id: string) => ({ type: "TOOL_CALL_RESULT", toolCallId: id, content: "ok" });

const RUNNING = [
  progress({ stage: "planning", title: "EU AI Act for SMEs", depth: "standard", template: "executive_summary" }),
  progress({ stage: "searching", plan: PLAN, log: { ts: 1_700_000_000_000, text: "Searching the AI Act's dates", kind: "search" } }),
  toolStart("t1"),
  toolEnd("t1"),
  sources(SOURCE_A, SOURCE_B, SOURCE_C),
  progress({
    stage: "reading",
    counters: counters(12, 18),
    progress: 0.45,
    sourceTiers: [{ id: "aaa111", tier: "primary" }, { id: "bbb222", tier: "reputable" }],
    blocked: 2,
    documentPath: "/conversation/output/eu-ai-act.md",
    log: { ts: 1_700_000_010_000, text: "Reading eur-lex.europa.eu", kind: "read" },
  }),
];
const REPORT = custom("RESEARCH_REPORT", {
  researchId: "r1",
  documentPath: "/conversation/output/eu-ai-act.md",
  title: "EU AI Act for SMEs",
  template: "executive_summary",
  gist: "Most SME obligations start in August 2026.",
  sourceCount: 14,
  citedCount: 9,
  openQuestions: ["Will the delay pass?"],
  status: "done",
});

const fold = (events: Record<string, unknown>[]) => reduceTimelineEvents(createTimeline(), events);
const blockOf = (events: Record<string, unknown>[]) => researchBlockOf(fold(events))!;

describe("the research reducer", () => {
  it("folds progress into one block per answer: stage, counters, the plan, logs, tiers", () => {
    const block = blockOf(RUNNING);
    expect(fold(RUNNING).blocks.filter((b) => b.kind === "research")).toHaveLength(1);
    expect(block).toMatchObject({
      researchId: "r1",
      stage: "reading",
      title: "EU AI Act for SMEs",
      depth: "standard",
      template: "executive_summary",
      progress: 0.45,
      blocked: 2,
      documentPath: "/conversation/output/eu-ai-act.md",
      counters: counters(12, 18),
      limits: LIMITS,
      tiers: { aaa111: "primary", bbb222: "reputable" },
      report: null,
      expiredAfter: null,
    });
    // The plan is sent only when it changes: the last one stays.
    expect(block.plan?.questions.map((q) => q.status)).toEqual(["done", "active", "pending"]);
    expect(block.plan?.note).toBe("Focus on 2026");
    expect(block.log.map((line) => line.text)).toEqual(["Searching the AI Act's dates", "Reading eur-lex.europa.eu"]);
  });

  it("is the same replayed one event at a time, and drops a malformed event", () => {
    let state = createTimeline();
    for (const event of [...RUNNING, progress({ stage: "nonsense" }), REPORT]) state = reduceTimelineEvents(state, [event]);
    expect(researchBlockOf(state)).toEqual(blockOf([...RUNNING, REPORT]));
  });

  it("keeps the last 200 log lines", () => {
    const many = Array.from({ length: MAX_RESEARCH_LOG + 5 }, (_, index) =>
      progress({ stage: "searching", log: { ts: index, text: `line ${index}`, kind: "search" } }),
    );
    const block = blockOf(many);
    expect(block.log).toHaveLength(MAX_RESEARCH_LOG);
    expect(block.log[0].text).toBe("line 5");
  });

  it("lands the report, and marks a pause that expired", () => {
    expect(blockOf([...RUNNING, REPORT]).report).toMatchObject({
      title: "EU AI Act for SMEs",
      sourceCount: 14,
      citedCount: 9,
      status: "done",
      exhaustedBy: null,
    });
    const expired = blockOf([
      progress({ stage: "waiting", waitingFor: "plan", plan: PLAN }),
      custom("BRIDGE_RUN_EXPIRED", { reason: "pause_timeout", seconds: 1800 }),
    ]);
    expect(expired.expiredAfter).toBe(1800);
    expect(expired.waitingFor).toBe("plan");
  });
});

describe("the card's phase", () => {
  const base = blockOf(RUNNING);
  const at = (patch: Partial<ResearchBlock>) => ({ ...base, ...patch });

  it("reads the block and the run", () => {
    expect(researchCardPhase(base, "live")).toBe("running");
    expect(researchCardPhase(blockOf([...RUNNING, REPORT]), "completed")).toBe("tile");
    expect(researchCardPhase(at({ stage: "waiting", waitingFor: "answers" }), undefined)).toBe("waiting");
    // Asked, then answered in chat without a report: quiet, never a failure.
    expect(researchCardPhase(at({ stage: "waiting" }), "completed")).toBe("answered");
    expect(researchCardPhase(at({ stage: "done" }), "completed")).toBe("answered");
    expect(researchCardPhase(base, "cancelled")).toBe("stopped");
    expect(researchCardPhase(at({ expiredAfter: 1800 }), "cancelled")).toBe("expired");
    expect(researchCardPhase(at({ stage: "failed" }), "failed")).toBe("failed");
  });

  it("measures against the depth's limits, and groups sources by tier (untiered = other)", () => {
    expect(researchMeters(base).map((m) => [m.id, m.value])).toEqual([
      ["sources", "12 / 40"],
      ["searches", "18 / 60"],
      ["time", "1:35 / 15:00"],
    ]);
    const groups = tierGroups(base, [SOURCE_A, SOURCE_B, SOURCE_C]);
    expect(groups.map((g) => [g.tier, g.sources.map((s) => s.id)])).toEqual([
      ["primary", ["aaa111"]],
      ["reputable", ["bbb222"]],
      ["other", ["ccc333"]],
    ]);
  });
});

// ---------------------------------------------------------------------------
// The card and the tile
// ---------------------------------------------------------------------------
const renderCard = (
  events: Record<string, unknown>[],
  run: "live" | "completed" | "cancelled" | "failed" | undefined,
  opener = vi.fn(),
) => {
  const timeline = fold(events);
  const runs: AgentCommandContextValue = { userId: "u", turnOf: () => null, onStop: vi.fn() };
  render(
    <CanvasOpenerContext.Provider value={opener}>
      <ResearchRunsContext.Provider value={runs}>
        <ResearchCard block={researchBlockOf(timeline)!} run={run} messageId="a1" timeline={timeline} />
      </ResearchRunsContext.Provider>
    </CanvasOpenerContext.Provider>,
  );
  return { runs, opener };
};

describe("the research card", () => {
  it("shows the stage, the plan, the meters and the progress while running, with Stop", () => {
    const { runs } = renderCard(RUNNING, "live");
    const card = screen.getByTestId("research-card");
    expect(within(card).getByTestId("research-stage")).toHaveTextContent("Reading sources");
    expect(within(card).getByTestId("research-status")).toHaveTextContent("Researching…");
    expect(within(card).getByText("EU AI Act for SMEs")).toBeInTheDocument();
    expect(within(card).getByText("Which obligations apply to SMEs?")).toBeInTheDocument();
    expect(within(card).getByText("Reading eur-lex.europa.eu")).toBeInTheDocument();
    expect(within(card).getByTestId("research-meter-sources")).toHaveTextContent("12 / 40");
    expect(within(card).getByRole("progressbar", { name: "Research progress" })).toHaveAttribute("aria-valuenow", "45");
    expect(within(card).getByText("12 sources")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Stop the research" }));
    expect(runs.onStop).toHaveBeenCalledOnce();
  });

  it("says what it waits for, calmly, without Stop", () => {
    renderCard([progress({ stage: "waiting", waitingFor: "plan", plan: PLAN, title: "EU AI Act" })], undefined);
    const card = screen.getByTestId("research-card");
    expect(within(card).getByTestId("research-stage")).toHaveTextContent("Waiting for you to start the plan");
    expect(within(card).getByTestId("research-status")).toHaveTextContent("Waiting for you");
    expect(within(card).queryByRole("button", { name: "Stop the research" })).toBeNull();
  });

  it("turns into the report tile: gist, counts, open questions, Open report into the canvas", () => {
    const { opener } = renderCard([...RUNNING, REPORT], "completed");
    const tile = screen.getByTestId("research-report-tile");
    expect(within(tile).getByTestId("research-gist")).toHaveTextContent("Most SME obligations start in August 2026.");
    expect(within(tile).getByTestId("research-counts")).toHaveTextContent("14 sources · 9 cited");
    expect(within(tile).getByText("Open question (1)")).toBeInTheDocument();
    expect(within(tile).queryByTestId("research-exhausted")).toBeNull();
    fireEvent.click(within(tile).getByRole("button", { name: "Open report" }));
    expect(opener).toHaveBeenCalledWith("/conversation/output/eu-ai-act.md", expect.any(HTMLElement));
  });

  it("says which budget ended a partial report", () => {
    const partial = custom("RESEARCH_REPORT", { ...(REPORT.value as object), status: "partial", exhaustedBy: "sources" });
    renderCard([...RUNNING, partial], "completed");
    expect(screen.getByTestId("research-status")).toHaveTextContent("Partial report");
    expect(screen.getByTestId("research-exhausted")).toHaveTextContent("Source budget reached");
  });

  it("stopped by the user keeps the draft it wrote; an expired pause says to send again", () => {
    const { opener } = renderCard(RUNNING, "cancelled");
    expect(screen.getByTestId("research-ended")).toHaveAttribute("data-phase", "stopped");
    expect(screen.getByTestId("research-ended-text")).toHaveTextContent("Stopped · draft kept");
    fireEvent.click(screen.getByRole("button", { name: "Open draft" }));
    expect(opener).toHaveBeenCalledOnce();
  });

  it("an expired plan says so", () => {
    renderCard(
      [
        progress({ stage: "waiting", waitingFor: "plan", plan: PLAN }),
        custom("BRIDGE_RUN_EXPIRED", { reason: "pause_timeout", seconds: 1800 }),
      ],
      "cancelled",
    );
    expect(screen.getByTestId("research-status")).toHaveTextContent("Plan expired");
    expect(screen.getByTestId("research-ended-text")).toHaveTextContent(/send again/);
  });

  it("answered in chat is a quiet line", () => {
    renderCard([progress({ stage: "waiting", waitingFor: "answers" })], "completed");
    expect(screen.getByTestId("research-answered")).toBeInTheDocument();
    expect(screen.queryByTestId("research-card")).toBeNull();
  });
});

describe("the details sheet", () => {
  it("groups the sources by tier, says how many were blocked, and shows the log", async () => {
    renderCard(RUNNING, "live");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Details" })));
    const sheet = await screen.findByTestId("research-details");
    fireEvent.click(within(sheet).getByRole("tab", { name: /Sources/ }));
    expect(within(sheet).getByTestId("research-blocked")).toHaveTextContent("Blocked 2 results");
    expect(within(sheet).getByTestId("research-tier-primary")).toHaveTextContent("AI Act");
    expect(within(sheet).getByTestId("research-tier-other")).toHaveTextContent("A blog");
    fireEvent.click(within(sheet).getByRole("tab", { name: /Activity/ }));
    await waitFor(() => expect(within(sheet).getByTestId("research-activity-steps")).toBeInTheDocument());
    expect(within(sheet).getByText("Searching the AI Act's dates")).toBeInTheDocument();
  });
});

describe("the answer", () => {
  it("draws the card instead of the search steps, and the report once", () => {
    const presented = custom("PRESENT_ARTIFACT", {
      artifact_id: "art-1",
      path: "/conversation/output/eu-ai-act.md",
      filename: "eu-ai-act.md",
      title: "EU AI Act for SMEs",
      mime: "text/markdown",
    });
    const timeline = finalizeTimeline(fold([...RUNNING, presented]), "completed") as RunTimeline;
    // The tool step is in the folded answer, the artifact too…
    expect(timeline.blocks.some((b) => b.kind === "thinking")).toBe(true);
    expect(timeline.blocks.some((b) => b.kind === "artifact")).toBe(true);
    render(
      <TimelineSequence timeline={timeline} runId="a1" isStreaming={false} expandedThinking={{}} onToggleThinking={() => {}} />,
    );
    // …but the answer shows the research, not the steps or a second copy of the report.
    expect(screen.getByTestId("research-answered")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Used Web search/);
    expect(screen.queryByTestId("artifact-tile")).toBeNull();
  });
});
