// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * Deep research in the chat (plan 06 P2, UI).
 *
 * Pinned:
 * - the reducer: one `research` block per answer from RESEARCH_PROGRESS
 *   (stage, counters, limits, every log line up to 200, the plan kept until a
 *   new one), RESEARCH_REPORT on it; a malformed event dropped; replayed one
 *   by one the same; no card event, no card (before the research starts);
 *   BRIDGE_RUN_EXPIRED is a plain line under the answer, not a card;
 * - the card's phase rules: report → tile, failed, stopped (draft kept or
 *   not), answered in chat (quiet);
 * - the card (design A): one compact row — title, the one live step, Details,
 *   a small Stop and the bar while running; no plan, log or meters on it;
 *   stopped (Open draft) and answered as the same row;
 * - the report tile (design 1): title, "Research report · N
 *   sources", "· Partial" naming its budget, Open into the canvas;
 * - the details sheet: the Overview's gist, counts and open questions,
 *   the sources as the answer's Sources list (cited first with their
 *   number, no tiers), and the Activity log;
 * - docked vs overlay: with room beside the chat the details dock in the
 *   chat's side slot (no dialog, no scrim), else they are the overlay sheet;
 *   closing a docked panel keeps the line being read in place;
 * - the answer: the card replaces the search / read tool steps, and a
 *   presented file that is the report is not drawn twice.
 */
import { createTimeline, finalizeTimeline, MAX_RESEARCH_LOG, reduceTimelineEvents } from "@/features/inference/timeline";
import { logLineSite, researchCardPhase, researchMeters, researchSourceRows } from "@/features/chat/lib/researchView";
import { researchBlockOf } from "@/features/chat/lib/researchRuns";
import { ResearchCard } from "@/features/chat/components/message_parts/ResearchCard";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import { ResearchRunsContext } from "@/features/chat/lib/researchContext";
import { CanvasOpenerContext } from "@/features/chat/lib/canvasOpener";
import { keepInView, readingAnchor } from "@/features/chat/lib/keepInView";
import { SideDockContext, type SideDock } from "@/shared/lib/sideDock";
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
  progress({ stage: "searching", title: "EU AI Act for SMEs", mode: "research" }),
  progress({ stage: "searching", plan: PLAN, log: { ts: 1_700_000_000_000, text: "Searching the AI Act's dates", kind: "search" } }),
  toolStart("t1"),
  toolEnd("t1"),
  sources(SOURCE_A, SOURCE_B, SOURCE_C),
  progress({
    stage: "reading",
    counters: counters(12, 18),
    progress: 0.45,
    documentPath: "/conversation/output/eu-ai-act.md",
    log: { ts: 1_700_000_010_000, text: "Reading eur-lex.europa.eu", kind: "read" },
  }),
];
const REPORT = custom("RESEARCH_REPORT", {
  researchId: "r1",
  documentPath: "/conversation/output/eu-ai-act.md",
  title: "EU AI Act for SMEs",
  gist: "Most SME obligations start in August 2026.",
  sourceCount: 14,
  citedCount: 9,
  openQuestions: ["Will the delay pass?"],
  status: "done",
});

const fold = (events: Record<string, unknown>[]) => reduceTimelineEvents(createTimeline(), events);
const blockOf = (events: Record<string, unknown>[]) => researchBlockOf(fold(events))!;

describe("the research reducer", () => {
  it("folds progress into one block per answer: stage, counters, the plan, logs", () => {
    const block = blockOf(RUNNING);
    expect(fold(RUNNING).blocks.filter((b) => b.kind === "research")).toHaveLength(1);
    expect(block).toMatchObject({
      researchId: "r1",
      stage: "reading",
      title: "EU AI Act for SMEs",
      mode: "research",
      progress: 0.45,
      documentPath: "/conversation/output/eu-ai-act.md",
      counters: counters(12, 18),
      limits: LIMITS,
      report: null,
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

  it("lands the report", () => {
    expect(blockOf([...RUNNING, REPORT]).report).toMatchObject({
      title: "EU AI Act for SMEs",
      sourceCount: 14,
      citedCount: 9,
      status: "done",
      exhaustedBy: null,
    });
  });

  it("has no card before the research starts, and a pause that expired is the answer's", () => {
    // The conversation before the start (a question, a plan proposal) sends no card event.
    const asking = fold([
      { type: "TEXT_MESSAGE_START", messageId: "m", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "What would you like me to research?" },
      custom("BRIDGE_RUN_EXPIRED", { reason: "pause_timeout", seconds: 1800 }),
    ]);
    expect(researchBlockOf(asking)).toBeNull();
    expect(asking.pauseExpiredAfter).toBe(1800);
    // The first card event — the research's start — opens the card.
    expect(researchBlockOf(fold(RUNNING.slice(0, 1)))?.stage).toBe("searching");
  });
});

describe("the card's phase", () => {
  const base = blockOf(RUNNING);
  const at = (patch: Partial<ResearchBlock>) => ({ ...base, ...patch });

  it("reads the block and the run", () => {
    expect(researchCardPhase(base, "live")).toBe("running");
    expect(researchCardPhase(blockOf([...RUNNING, REPORT]), "completed")).toBe("tile");
    // Researched, then answered in chat without a report: quiet, never a failure.
    expect(researchCardPhase(at({ stage: "done" }), "completed")).toBe("answered");
    expect(researchCardPhase(base, "cancelled")).toBe("stopped");
    expect(researchCardPhase(at({ stage: "failed" }), "failed")).toBe("failed");
  });

  it("measures against the mode's limits", () => {
    expect(researchMeters(base).map((m) => [m.id, m.value])).toEqual([
      ["sources", "12 / 40"],
      ["searches", "18 / 60"],
      ["time", "1:35 / 15:00"],
    ]);
  });

  it("orders the sources: cited first by their number in the report, then the rest as found", () => {
    const uncited = researchSourceRows(base, [SOURCE_C, SOURCE_B, SOURCE_A]);
    expect(uncited.map((r) => [r.source.id, r.number])).toEqual([
      ["ccc333", null],
      ["bbb222", null],
      ["aaa111", null],
    ]);
    const reported = blockOf([...RUNNING, custom("RESEARCH_REPORT", { ...(REPORT.value as object), citedIds: ["ccc333", "aaa111"] })]);
    expect(researchSourceRows(reported, [SOURCE_A, SOURCE_B, SOURCE_C]).map((r) => [r.source.id, r.number])).toEqual([
      ["ccc333", 1],
      ["aaa111", 2],
      ["bbb222", null],
    ]);
  });

  it("finds the site a log line is about, only among the answer's sources", () => {
    expect(logLineSite("Reading eur-lex.europa.eu — Article 113", [SOURCE_B, SOURCE_A])).toBe(SOURCE_A.url);
    expect(logLineSite("Drafting a plan from your answers", [SOURCE_A])).toBeNull();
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
  it("is one compact row while running: title, the live step, Details, a small Stop and the bar", () => {
    const { runs } = renderCard(RUNNING, "live");
    const card = screen.getByTestId("research-card");
    expect(card).toHaveAttribute("data-phase", "running");
    expect(card).toHaveAccessibleName("Research: EU AI Act for SMEs, Researching…");
    expect(within(card).getByTestId("research-title")).toHaveTextContent("EU AI Act for SMEs");
    // The newest log line is the one live step.
    expect(within(card).getByTestId("research-line")).toHaveTextContent("Reading eur-lex.europa.eu…");
    expect(within(card).getByRole("progressbar", { name: "Research progress" })).toHaveAttribute("aria-valuenow", "45");
    // The plan, the log, the meters and the sources live in the sheet, not on the card.
    expect(within(card).queryByText("Which obligations apply to SMEs?")).toBeNull();
    expect(within(card).queryByText("Searching the AI Act's dates")).toBeNull();
    expect(within(card).queryByRole("meter")).toBeNull();
    expect(within(card).getByRole("button", { name: "Details" })).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Stop the research" }));
    expect(runs.onStop).toHaveBeenCalledOnce();
  });

  it("names its mode: Deep research on the row and the tile", () => {
    const deep = progress({ stage: "reading", mode: "deep", progress: 0.3 });
    renderCard([...RUNNING, deep], "live");
    expect(screen.getByTestId("research-card")).toHaveAccessibleName("Deep research: EU AI Act for SMEs, Researching…");
  });

  it("calls a Deep research report so on its tile", () => {
    renderCard([...RUNNING, progress({ stage: "writing", mode: "deep" }), REPORT], "completed");
    expect(screen.getByTestId("research-subline")).toHaveTextContent(/^Deep research report\s*· 14 sources$/);
  });

  it("turns into a document tile: title, the mode's report kind, sources, Open into the canvas", () => {
    const { opener } = renderCard([...RUNNING, REPORT], "completed");
    const tile = screen.getByTestId("research-report-tile");
    expect(within(tile).getByTestId("research-title")).toHaveTextContent("EU AI Act for SMEs");
    expect(within(tile).getByTestId("research-subline")).toHaveTextContent(/^Research report\s*· 14 sources$/);
    expect(within(tile).queryByTestId("research-flag")).toBeNull();
    // The gist and the open questions are the sheet's, not the tile's.
    expect(within(tile).queryByText("Most SME obligations start in August 2026.")).toBeNull();
    fireEvent.click(within(tile).getByRole("button", { name: "Open report: EU AI Act for SMEs" }));
    expect(opener).toHaveBeenCalledWith("/conversation/output/eu-ai-act.md", expect.any(HTMLElement));
  });

  it("marks a partial report and names the budget that ended it", () => {
    const partial = custom("RESEARCH_REPORT", { ...(REPORT.value as object), status: "partial", exhaustedBy: "sources" });
    renderCard([...RUNNING, partial], "completed");
    const flag = screen.getByTestId("research-flag");
    expect(flag).toHaveTextContent("· Partial: Source budget reached");
    expect(flag).toHaveAttribute("title", "Source budget reached");
  });

  it("stopped by the user is the same row, with Open draft for the draft it kept", () => {
    const { opener } = renderCard(RUNNING, "cancelled");
    const card = screen.getByTestId("research-card");
    expect(card).toHaveAttribute("data-phase", "stopped");
    expect(within(card).getByTestId("research-line")).toHaveTextContent("Stopped · draft kept");
    expect(within(card).queryByRole("progressbar")).toBeNull();
    expect(within(card).queryByRole("button", { name: "Stop the research" })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Open draft: EU AI Act for SMEs" }));
    expect(opener).toHaveBeenCalledOnce();
  });

  it("opens the report from anywhere on the tile; Details stays its own button", () => {
    const { opener } = renderCard([...RUNNING, REPORT], "completed");
    const tile = screen.getByTestId("research-report-tile");
    const open = within(tile).getByRole("button", { name: "Open report: EU AI Act for SMEs" });
    const details = within(tile).getByRole("button", { name: "Details of “EU AI Act for SMEs”" });
    // Two tab stops, siblings: never a button inside a button.
    expect(within(tile).getAllByRole("button")).toEqual([open, details]);
    expect(open.contains(details) || details.contains(open)).toBe(false);
    // Open is only the visual cue now: the tile is the button.
    expect(within(tile).getByText("Open")).toHaveAttribute("aria-hidden", "true");
    // The content lets a click on the title, the subline or the thumbnail through to the tile.
    expect(within(tile).getByTestId("research-title").closest(".pointer-events-none")).not.toBeNull();
    // A native button: focusable (one stop), Enter and Space press it.
    open.focus();
    expect(document.activeElement).toBe(open);
    expect(open.tagName).toBe("BUTTON");
    fireEvent.click(open);
    expect(opener).toHaveBeenCalledWith("/conversation/output/eu-ai-act.md", open);
    // Details opens its sheet, not the canvas.
    opener.mockClear();
    fireEvent.click(details);
    expect(opener).not.toHaveBeenCalled();
  });

  it("opens the kept draft from anywhere on a stopped row", () => {
    const { opener } = renderCard(RUNNING, "cancelled");
    const card = screen.getByTestId("research-card");
    const open = within(card).getByRole("button", { name: "Open draft: EU AI Act for SMEs" });
    expect(within(card).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Open draft: EU AI Act for SMEs",
      "Details",
    ]);
    expect(within(card).getByText("Open draft")).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(within(card).getByRole("button", { name: "Details" }));
    expect(opener).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(opener).toHaveBeenCalledOnce();
  });

  it("answered in chat is a row too, never a failure", () => {
    renderCard([progress({ stage: "done" })], "completed");
    expect(screen.getByTestId("research-card")).toHaveAttribute("data-phase", "answered");
    expect(screen.getByTestId("research-line")).toHaveTextContent("Answered in chat, no report");
  });
});

describe("the details sheet", () => {
  it("carries the report's gist, counts and open questions in its Overview", async () => {
    renderCard([...RUNNING, REPORT], "completed");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Details of “EU AI Act for SMEs”" })));
    const sheet = await screen.findByTestId("research-details");
    expect(within(sheet).getByTestId("research-gist")).toHaveTextContent("Most SME obligations start in August 2026.");
    expect(within(sheet).getByTestId("research-counts")).toHaveTextContent("14 sources · 9 cited");
    expect(within(sheet).getByTestId("research-open-questions")).toHaveTextContent("Will the delay pass?");
    // The Overview names the mode; there is no depth or format any more.
    expect(within(sheet).getByText("Mode").closest("div")?.parentElement).toHaveTextContent("Research");
    expect(within(sheet).queryByText("Format")).toBeNull();
    // No source named by the run, no line.
    expect(within(sheet).queryByTestId("research-search-source")).toBeNull();
  });

  it("names the web search the run used, in the Overview and the Activity", async () => {
    for (const [source, label] of [
      [{ kind: "native", name: "OpenAI" }, "OpenAI"],
      [{ kind: "mcp", name: "tavily" }, "tavily (connector)"],
    ] as const) {
      renderCard([progress({ stage: "searching", title: "EU AI Act", mode: "research", searchSource: source })], "live");
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Details" })));
      const sheet = await screen.findByTestId("research-details");
      expect(within(sheet).getByTestId("research-search-source")).toHaveTextContent(label);
      await act(async () => fireEvent.click(within(sheet).getByRole("tab", { name: /Activity/ })));
      expect(within(sheet).getByTestId("research-activity-source")).toHaveTextContent(`Web search: ${label}`);
      cleanup();
    }
  });

  it("lists the sources as the answer's Sources panel does, cited first with their number, then the log", async () => {
    const withSnippet = sources({ ...SOURCE_B, snippet: "The Commission proposed a delay." });
    const report = custom("RESEARCH_REPORT", { ...(REPORT.value as object), citedIds: ["bbb222"] });
    renderCard([...RUNNING, withSnippet, report], "completed");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Details of “EU AI Act for SMEs”" })),
    );
    const sheet = await screen.findByTestId("research-details");
    fireEvent.click(within(sheet).getByRole("tab", { name: /Sources/ }));
    // The same list as an answer's Sources panel: cited rows with no heading, then "More".
    const cited = within(sheet).getByRole("list", { name: "Sources of this answer" });
    const rows = within(cited).getAllByTestId("source-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("reuters.com· [1]Cited as [1] in the report");
    expect(rows[0]).not.toHaveTextContent(/Reputable|Primary|Other/);
    expect(rows[0]).toHaveTextContent("The Commission proposed a delay.");
    const more = within(within(sheet).getByRole("region", { name: "More" })).getAllByTestId("source-row");
    // The rest in the order found, unnumbered and untagged; no snippet, no excerpt line.
    expect(more.map((row) => row.textContent)).toEqual(["eur-lex.europa.euAI Act", "blog.example.comA blog"]);
    const link = within(rows[0]).getByRole("link");
    expect(link).toHaveAttribute("href", SOURCE_B.url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(within(sheet).queryByText(/blocked/i)).toBeNull();
    fireEvent.click(within(sheet).getByRole("tab", { name: /Activity/ }));
    await waitFor(() => expect(within(sheet).getByTestId("research-activity-steps")).toBeInTheDocument());
    expect(within(sheet).getByText("Searching the AI Act's dates")).toBeInTheDocument();
  });
});

describe("the answer", () => {
  it("says when a question waited too long, with no card", () => {
    const timeline = finalizeTimeline(
      fold([custom("BRIDGE_RUN_EXPIRED", { reason: "pause_timeout", seconds: 1800 })]),
      "cancelled",
    ) as RunTimeline;
    render(
      <TimelineSequence timeline={timeline} runId="a1" isStreaming={false} expandedThinking={{}} onToggleThinking={() => {}} />,
    );
    expect(screen.queryByTestId("research-card")).toBeNull();
    expect(screen.getByTestId("pause-expired")).toHaveTextContent(
      "This waited 30 minutes for your answer and was closed. Send your message again to continue.",
    );
  });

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
    expect(screen.getByTestId("research-card")).toHaveAttribute("data-phase", "answered");
    expect(document.body.textContent).not.toMatch(/Used Web search/);
    expect(screen.queryByTestId("artifact-tile")).toBeNull();
  });
});

describe("docked beside the chat, or an overlay", () => {
  const renderInDock = (dock: SideDock) => {
    const timeline = fold([...RUNNING, REPORT]);
    const runs: AgentCommandContextValue = { userId: "u", turnOf: () => null, onStop: vi.fn() };
    const tree = (value: SideDock) => (
      <SideDockContext.Provider value={value}>
        <ResearchRunsContext.Provider value={runs}>
          <ResearchCard block={researchBlockOf(timeline)!} run="completed" messageId="a1" timeline={timeline} />
        </ResearchRunsContext.Provider>
      </SideDockContext.Provider>
    );
    const view = render(tree(dock));
    return { rerender: (value: SideDock) => view.rerender(tree(value)) };
  };

  it("docks the details in the chat's side slot when there is room: no dialog, Escape-free close", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dock: SideDock = { canDock: true, openId: null, host, open: vi.fn(), close: vi.fn() };
    const { rerender } = renderInDock(dock);
    fireEvent.click(screen.getByRole("button", { name: "Details of “EU AI Act for SMEs”" }));
    // The card asks the slot for itself, with what was clicked to hold in place…
    expect(dock.open).toHaveBeenCalledWith(expect.any(String), expect.any(HTMLElement));
    const id = (dock.open as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    // …and once it holds the slot, renders there: a region beside the chat, not a dialog.
    rerender({ ...dock, openId: id });
    const panel = await within(host).findByTestId("research-details");
    expect(panel).toHaveAttribute("data-layout", "docked");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(panel).getByTestId("research-gist")).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Close details" }));
    expect(dock.close).toHaveBeenCalledWith(id);
    host.remove();
  });

  it("is the overlay sheet where the chat has no room to share (a phone, a narrow window)", async () => {
    const dock: SideDock = { canDock: false, openId: null, host: null, open: vi.fn(), close: vi.fn() };
    renderInDock(dock);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Details of “EU AI Act for SMEs”" })));
    expect(dock.open).not.toHaveBeenCalled();
    const sheet = await screen.findByRole("dialog");
    expect(sheet).toHaveAttribute("data-layout", "overlay");
  });
});

describe("the reading place across a panel opening or closing", () => {
  it("holds the line at the top of the view, not the pixel offset", async () => {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    Object.defineProperty(scroller, "scrollHeight", { value: 4000 });
    Object.defineProperty(scroller, "clientHeight", { value: 600 });
    const column = document.createElement("div");
    const above = document.createElement("div");
    above.dataset.messageId = "m1";
    const reading = document.createElement("div");
    reading.dataset.messageId = "m2";
    const line = document.createElement("p");
    reading.appendChild(line);
    column.append(above, reading);
    scroller.appendChild(column);
    document.body.appendChild(scroller);
    let shift = 0;
    vi.spyOn(scroller, "getBoundingClientRect").mockImplementation(() => ({ top: 0, bottom: 600, height: 600 }) as DOMRect);
    vi.spyOn(above, "getBoundingClientRect").mockImplementation(() => ({ top: -900 + shift, bottom: -20 + shift, height: 880 }) as DOMRect);
    vi.spyOn(reading, "getBoundingClientRect").mockImplementation(() => ({ top: -20 + shift, bottom: 900 + shift, height: 920 }) as DOMRect);
    vi.spyOn(line, "getBoundingClientRect").mockImplementation(() => ({ top: 40 + shift, bottom: 80 + shift, height: 40 }) as DOMRect);

    // The message on screen, and inside it the line just under the top edge.
    expect(readingAnchor(column)).toBe(line);
    scroller.scrollTop = 1000;
    // The column widens: everything above re-wraps shorter and the line moves up by 180px.
    keepInView(readingAnchor(column), () => {
      shift = -180;
    });
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(scroller.scrollTop).toBe(820);
    scroller.remove();
  });
});
