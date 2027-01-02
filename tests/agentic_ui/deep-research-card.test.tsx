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
 * - the working card: title, a time that ticks and never goes back, the one
 *   live step and Stop; the question it is at in the scene; a bar piece per
 *   question (Research) or the question and its number (Deep research), which
 *   opens the plan's questions with their state, the sources and Details; no
 *   log or meters on it;
 * - the scenes: a site once per host, in the order found; a star per question;
 * - its compact endings: stopped (Open draft), failed, answered, revised below;
 * - the report, in the same card: what it holds in one line, "· Partial" naming
 *   its budget, Open into the canvas, and a download only where the answer has
 *   the file and a handler;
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
import {
  logLineSite,
  researchCardPhase,
  researchMeters,
  researchSegments,
  researchSites,
  researchSourceRows,
} from "@/features/chat/lib/researchView";
import { researchBlockOf } from "@/features/chat/lib/researchRuns";
import { ResearchCard } from "@/features/chat/components/message_parts/ResearchCard";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import { ResearchRunsContext } from "@/features/chat/lib/researchContext";
import { CanvasOpenerContext } from "@/features/chat/lib/canvasOpener";
import { keepInView, readingAnchor } from "@/features/chat/lib/keepInView";
import { SideDockContext, type SideDock } from "@/shared/lib/sideDock";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import type { AgentCommandContextValue } from "@/features/chat/hooks/useAgentCommandMode";
import type { AttachmentOut, MessageOut, ResearchBlock, RunTimeline } from "@/shared/lib/types";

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

/** A progress bar's pieces, by state. */
const segmentsOf = (bar: HTMLElement) =>
  [...bar.querySelectorAll<HTMLElement>("[data-segment]")].map((piece) => piece.dataset.segment);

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
const ANSWER = { id: "a1", attachments: [] } as unknown as MessageOut;
type CardOptions = {
  message?: MessageOut;
  onDownload?: (attachment: AttachmentOut, message: MessageOut) => void;
  turn?: ReturnType<AgentCommandContextValue["turnOf"]>;
};

const renderCard = (
  events: Record<string, unknown>[],
  run: "live" | "completed" | "cancelled" | "failed" | undefined,
  opener = vi.fn(),
  { message = ANSWER, onDownload, turn = null }: CardOptions = {},
) => {
  const timeline = fold(events);
  const runs: AgentCommandContextValue = { userId: "u", turnOf: () => turn, onStop: vi.fn() };
  render(
    <CanvasOpenerContext.Provider value={opener}>
      <ResearchRunsContext.Provider value={runs}>
        <ResearchCard block={researchBlockOf(timeline)!} run={run} message={message} onDownload={onDownload} timeline={timeline} />
      </ResearchRunsContext.Provider>
    </CanvasOpenerContext.Provider>,
  );
  return { runs, opener };
};

describe("the research card", () => {
  /** Deep research's card: the same work, in the other mode. */
  const deep = (over: Record<string, unknown> = {}) => [...RUNNING, progress({ stage: "reading", mode: "deep", ...over })];

  it("shows the work while running: title, time, the question, the live step, how far it is, and Stop", () => {
    const { runs } = renderCard(RUNNING, "live");
    const card = screen.getByTestId("research-card");
    expect(card).toHaveAttribute("data-phase", "running");
    expect(card).toHaveAccessibleName("Research: EU AI Act for SMEs, Researching…");
    expect(within(card).getByTestId("research-title")).toHaveTextContent("EU AI Act for SMEs");
    // The newest log line is the one live step.
    expect(within(card).getByTestId("research-line")).toHaveTextContent("Reading eur-lex.europa.eu…");
    expect(within(card).getByTestId("command-card-time")).toHaveTextContent(/^1m 35s$/);
    expect(card).toHaveTextContent("Research · 12 sources · 1m 35s");
    // The scene is only for the eye: the question it is at, and the sites found so far.
    const scene = within(card).getByTestId("command-card-scene");
    expect(scene).toHaveAttribute("aria-hidden", "true");
    expect(scene).toHaveTextContent("Which obligations apply to SMEs?");
    expect(within(scene).getAllByTestId("research-site")).toHaveLength(3);
    // The bar: one piece per question, and its value for a screen reader.
    const bar = within(card).getByRole("progressbar", { name: "Research progress" });
    expect(bar).toHaveAttribute("aria-valuenow", "45");
    expect(bar).toHaveAttribute("aria-valuetext", "1 of 3 done");
    expect(segmentsOf(bar)).toEqual(["done", "live", "ahead"]);
    fireEvent.click(within(card).getByRole("button", { name: "Stop the research" }));
    expect(runs.onStop).toHaveBeenCalledOnce();
  });

  it("keeps one piece live while the report is written, and shows lines in place of the scene", () => {
    renderCard([...RUNNING, progress({ stage: "writing", progress: 0.85 })], "live");
    const card = screen.getByTestId("research-card");
    const bar = within(card).getByRole("progressbar");
    // The question left active is over; one never started stays ahead.
    expect(segmentsOf(bar)).toEqual(["done", "done", "live"]);
    expect(bar).toHaveAttribute("aria-valuenow", "85");
    expect(within(card).getByTestId("research-lines")).toBeInTheDocument();
    expect(within(card).queryByTestId("command-card-scene")).toBeNull();
    expect(within(card).getByTestId("site-stack")).toBeInTheDocument();
  });

  it("gets every site's icon through our own backend, never from the site", () => {
    useWorkspaceStore.setState({ isLoggedIn: true, userId: "u", pendingDeletion: null });
    const asked: string[] = [];
    // The scene shows an icon once it has loaded.
    vi.stubGlobal(
      "Image",
      class {
        onload = () => {};
        set src(url: string) {
          asked.push(url);
          this.onload();
        }
      },
    );
    for (const events of [RUNNING, [...RUNNING, REPORT]]) {
      renderCard(events, events.includes(REPORT) ? "completed" : "live");
      const icons = screen.getAllByTestId("site-icon");
      expect(icons).toHaveLength(3);
      for (const icon of icons) expect(icon.getAttribute("src")).toMatch(/^\/api\/.*favicon/);
      cleanup();
    }
    vi.unstubAllGlobals();
    expect(asked).toHaveLength(3);
    for (const url of asked) expect(url).toMatch(/^\/api\/.*favicon/);
    useWorkspaceStore.setState({ isLoggedIn: false, userId: null });
    // Without a session (a share) nothing is asked for: the sites' first letters.
    renderCard([...RUNNING, REPORT], "completed");
    expect(screen.queryByTestId("site-icon")).toBeNull();
    expect(screen.getAllByTestId("site-icon-fallback")).toHaveLength(3);
  });

  it("shows each site once, in the order it was found", () => {
    const again = { ...SOURCE_A, id: "ddd444", url: "https://eur-lex.europa.eu/other" };
    expect(researchSites([SOURCE_B, SOURCE_A, again, SOURCE_C])).toEqual([
      "reuters.com",
      "eur-lex.europa.eu",
      "blog.example.com",
    ]);
  });

  it("never fills the bar before the report is in", () => {
    const question = (status: "done" | "skipped") => ({ id: status, text: status, status });
    expect(researchSegments([question("skipped"), question("done"), question("done")])).toEqual(["done", "done", "live"]);
    expect(researchSegments([])).toEqual([]);
  });

  it("has one continuous bar and the live step alone without a plan (a follow-up)", () => {
    renderCard([progress({ stage: "writing", title: "EU AI Act", progress: 0.6 })], "live");
    const card = screen.getByTestId("research-card");
    expect(within(card).queryByRole("list")).toBeNull();
    const bar = within(card).getByRole("progressbar");
    expect(segmentsOf(bar)).toEqual([]);
    expect(bar).toHaveAttribute("aria-valuenow", "60");
    expect(bar).not.toHaveAttribute("aria-valuetext");
    expect(within(card).getByTestId("research-line")).toHaveTextContent(/^Writing the report$/);
  });

  it("ticks between events and never jumps back", () => {
    vi.useFakeTimers();
    try {
      const card = (elapsedS: number) => (
        <ResearchCard
          block={blockOf([progress({ stage: "reading", counters: { ...counters(), elapsedS } })])}
          run="live"
          timeline={null}
        />
      );
      const { rerender } = render(card(58));
      const time = screen.getByTestId("command-card-time");
      expect(time).toHaveTextContent(/^58s$/);
      act(() => void vi.advanceTimersByTime(5000));
      expect(time).toHaveTextContent(/^1m 03s$/);
      // The service counted less (a wait it leaves out): the number holds, then goes on.
      rerender(card(60));
      expect(time).toHaveTextContent(/^1m 03s$/);
      act(() => void vi.advanceTimersByTime(2000));
      expect(time).toHaveTextContent(/^1m 03s$/);
      act(() => void vi.advanceTimersByTime(3000));
      expect(time).toHaveTextContent(/^1m 05s$/);
      rerender(card(90));
      expect(time).toHaveTextContent(/^1m 30s$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is a book for Deep research: the plan with each question's state, the light on the one it studies", () => {
    const { opener } = renderCard(deep(), "live");
    const card = screen.getByTestId("research-card");
    expect(card).toHaveAccessibleName("Deep research: EU AI Act for SMEs, Researching…");
    const items = within(within(card).getByRole("list", { name: "Plan" })).getAllByRole("listitem");
    expect(items.map((item) => item.dataset.state)).toEqual(["done", "active", "ahead"]);
    expect(items[0]).toHaveTextContent("What changed in the EU AI Act timeline?Done");
    expect(items[2]).toHaveTextContent("What do the regulators say?Not started");
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(within(card).getAllByTestId("research-beam").map((beam) => beam.dataset.on ?? "")).toEqual(["", "true", ""]);
    expect(within(card).getByTestId("research-telescope")).toBeInTheDocument();
    // The log and the meters live in the details, one press on the card away.
    expect(within(card).queryByText("Searching the AI Act's dates")).toBeNull();
    fireEvent.click(within(card).getByTestId("research-details-surface"));
    expect(screen.getByTestId("research-details")).toBeInTheDocument();
    expect(opener).not.toHaveBeenCalled();
  });

  it("turns the light off while a Deep research writes", () => {
    renderCard(deep({ stage: "writing" }), "live");
    expect(screen.getAllByTestId("research-beam").some((beam) => beam.dataset.on)).toBe(false);
    expect(screen.getAllByRole("listitem").some((item) => item.hasAttribute("aria-current"))).toBe(false);
  });

  it("gives a Deep research report as its book: every question, what it stands on, Open report", () => {
    renderCard([...deep({ stage: "writing" }), REPORT], "completed");
    const tile = screen.getByTestId("research-report-tile");
    expect(within(tile).getByTestId("research-subline")).toHaveTextContent(/^Deep research\s?·14 sources· 1 still open$/);
    expect(within(tile).getAllByRole("listitem").map((item) => item.textContent)).toContain("3What do the regulators say?");
    expect(within(tile).getByText("Open report")).toBeInTheDocument();
  });

  it("says what the report is about in the book when there was no plan, and its last steps until then", () => {
    renderCard([progress({ stage: "writing", mode: "deep", title: "EU AI Act" }), REPORT], "completed");
    expect(screen.getByTestId("research-gist")).toHaveTextContent("Most SME obligations start in August 2026.");
  });

  it("turns into the finished report: its summary, what it holds, Open into the canvas", () => {
    const { opener } = renderCard([...RUNNING, REPORT], "completed");
    const tile = screen.getByTestId("research-report-tile");
    expect(within(tile).getByTestId("research-title")).toHaveTextContent("EU AI Act for SMEs");
    expect(within(tile).getByTestId("research-subline")).toHaveTextContent(/^Research · 14 sources · 1 still open$/);
    expect(within(tile).queryByTestId("research-flag")).toBeNull();
    expect(within(tile).getByTestId("research-gist")).toHaveTextContent("Most SME obligations start in August 2026.");
    // The sites it stands on, one over the other, then how many more there are.
    expect(within(tile).getByTestId("site-stack")).toHaveTextContent("+11");
    fireEvent.click(within(tile).getByRole("button", { name: "Open report: EU AI Act for SMEs" }));
    expect(opener).toHaveBeenCalledWith("/conversation/output/eu-ai-act.md", expect.any(HTMLElement));
  });

  it("leaves out the counts it has none of", () => {
    const bare = custom("RESEARCH_REPORT", { ...(REPORT.value as object), gist: "", openQuestions: [] });
    renderCard([bare], "completed");
    expect(screen.getByTestId("research-subline")).toHaveTextContent(/^Research · 14 sources$/);
    expect(screen.queryByTestId("research-gist")).toBeNull();
    expect(screen.getByTestId("research-lines")).toHaveTextContent(/^$/);
  });

  it("downloads the report's file where the answer has it and a handler, else shows no button", () => {
    const file = {
      id: "f1",
      name: "eu-ai-act.md",
      origin: "generated",
      blobId: "b1",
      sourcePath: "/conversation/output/eu-ai-act.md",
    } as unknown as AttachmentOut;
    const other = { ...file, id: "f2", sourcePath: "/conversation/output/notes/eu-ai-act.md" } as AttachmentOut;
    const answer = (...attachments: AttachmentOut[]) => ({ ...ANSWER, attachments }) as MessageOut;
    const name = "Download EU AI Act for SMEs";
    const onDownload = vi.fn();
    const message = answer(other, file);
    const { opener } = renderCard([...RUNNING, REPORT], "completed", vi.fn(), { message, onDownload });
    fireEvent.click(screen.getByRole("button", { name }));
    expect(onDownload).toHaveBeenCalledWith(file, message);
    expect(opener).not.toHaveBeenCalled();
    // Another file of the same name, a file not stored yet, a share (no handler): no button.
    for (const options of [
      { message: answer(other), onDownload },
      { message: answer({ ...file, blobId: undefined } as unknown as AttachmentOut), onDownload },
      { message },
    ]) {
      cleanup();
      renderCard([...RUNNING, REPORT], "completed", vi.fn(), options);
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("shows the finished report without an Open where there is no canvas", () => {
    const timeline = fold([...RUNNING, REPORT]);
    render(<ResearchCard block={researchBlockOf(timeline)!} run="completed" timeline={timeline} />);
    const tile = screen.getByTestId("research-report-tile");
    expect(within(tile).queryByText("Open report")).toBeNull();
    expect(within(tile).getAllByRole("button")).toHaveLength(1);
  });

  it("says a hard limit stopped the report, and that a follow-up is revising it", () => {
    const stopped = custom("RESEARCH_REPORT", { ...(REPORT.value as object), status: "stopped" });
    renderCard([...RUNNING, stopped], "completed");
    expect(screen.getByTestId("research-flag")).toHaveTextContent(/^· Stopped$/);
    cleanup();
    const turn = { followUp: false, previousTitle: null, supersededBy: "updating" } as unknown as CardOptions["turn"];
    renderCard([...RUNNING, stopped], "completed", vi.fn(), { turn });
    expect(screen.getByText("· Updating…")).toBeInTheDocument();
    expect(screen.queryByTestId("research-flag")).toBeNull();
  });

  it("is one quiet line once a later answer revised it", () => {
    const turn = { followUp: false, previousTitle: null, supersededBy: "updated" } as unknown as CardOptions["turn"];
    renderCard([...RUNNING, REPORT], "completed", vi.fn(), { turn });
    expect(screen.queryByTestId("research-report-tile")).toBeNull();
    expect(screen.getByTestId("research-superseded")).toHaveTextContent("EU AI Act for SMEsEarlier version, the new report is below");
  });

  it("marks a partial report and names the budget that ended it", () => {
    const partial = custom("RESEARCH_REPORT", { ...(REPORT.value as object), status: "partial", exhaustedBy: "sources" });
    renderCard([...RUNNING, partial], "completed");
    const flag = screen.getByTestId("research-flag");
    expect(flag).toHaveTextContent("· Partial: Source budget reached");
    expect(flag).toHaveAttribute("title", "Source budget reached");
  });

  it("stopped by the user is a compact card, with Open draft for the draft it kept", () => {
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
    // Open report is only the visual cue: the tile is the button.
    expect(within(tile).getByText("Open report")).toHaveAttribute("aria-hidden", "true");
    // The content lets a click on the title, the line or the scene through to the tile.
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

  it("opens the kept draft from anywhere on a stopped card", () => {
    const { opener } = renderCard(RUNNING, "cancelled");
    const card = screen.getByTestId("research-card");
    const open = within(card).getByRole("button", { name: "Open draft: EU AI Act for SMEs" });
    expect(within(card).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Open draft: EU AI Act for SMEs",
      "Details of “EU AI Act for SMEs”",
    ]);
    expect(within(card).getByText("Open draft")).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(within(card).getByRole("button", { name: "Details of “EU AI Act for SMEs”" }));
    expect(opener).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(opener).toHaveBeenCalledOnce();
  });

  it("answered in chat is a compact card too, never a failure", () => {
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
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Details of “EU AI Act”" })));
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
          <ResearchCard block={researchBlockOf(timeline)!} run="completed" message={ANSWER} timeline={timeline} />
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
