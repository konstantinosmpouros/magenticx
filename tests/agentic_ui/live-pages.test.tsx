// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Live pages in the agentic UI (plans/live-pages-contract.md).
 *
 * Pinned:
 * - the events fold into one card per version, live or replayed; a second
 *   build of the folder is a new card; a malformed event is dropped;
 * - the card: building with its steps, ready with what the page shows,
 *   stopped, an earlier version (opens its own), and without page or actions
 *   where the conversation is not at hand (a share);
 * - while it is written, the newest code in place of the sketch and each file
 *   with its lines;
 * - the steps come from the answer's own calls and are not drawn again there;
 *   a failed call and a command stay in the answer;
 * - the page in small: closed off, loaded near the view, dropped far from it,
 *   a few at once, the plain wash when it cannot open; one address for all;
 * - the panel: versions, Page | Files, the same frame through every change of
 *   its place, Try again; Escape;
 * - "Send to chat": only this very frame, only the agreed message, only after
 *   a press, never too long;
 * - a page whose code broke: one bar over it, its words cleaned, "Ask to fix"
 *   into the message box, a clean start for every load;
 * - the ask bar: what is picked in the page (only when picking, or after a
 *   press) is a quote over the words; nothing leaves without Send; the page
 *   has 300 ms to say where the user is; reasons, failure, Escape; the new
 *   version of this request, and of no other, opens by itself;
 * - `pageAsk` on the message: cleaned, sent, kept by an edit, drawn as a quote;
 * - the URL: a page and a document never open together.
 */
const api = vi.hoisted(() => ({ openLivePage: vi.fn(), downloadLivePage: vi.fn() }));
vi.mock("@/shared/lib/api", async (original) => ({ ...(await original<object>()), ...api }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/shared/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

import { useCanvasRoute } from "@/features/canvas/hooks/useCanvasRoute";
import { CanvasDock } from "@/features/canvas/components/CanvasDock";
import { LivePageCard } from "@/features/chat/components/message_parts/LivePageCard";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import { itemsToldByPages, livePageProgress } from "@/features/chat/lib/livePageSteps";
import { fixRequest } from "@/features/livepages/lib/pageError";
import { createTimeline, finalizeTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import { LivePagePanel } from "@/features/livepages/components/LivePagePanel";
import { useLivePageRoute } from "@/features/livepages/hooks/useLivePageRoute";
import { LivePagesContext } from "@/features/livepages/lib/livePagesContext";
import { pageTree, uploadsTree } from "@/features/livepages/lib/pageFiles";
import { pageVersions } from "@/features/livepages/lib/pageVersions";
import { MAX_LIVE_PREVIEWS } from "@/features/livepages/lib/previewSlots";
import { createInferenceHandlers, createMessageEditHandlers } from "@/features/inference/inference";
import { MessageContent } from "@/features/chat/components/message_parts/Content";
import { transformMessage } from "@/shared/lib/consts/transforms/message";
import { LivePageAddressSchema, LivePageErrorSchema, LivePagePickedSchema, toPageAsk } from "@/shared/lib/schemas";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type {
  LivePageAskControl,
  LivePageBlock,
  LivePageSlot,
  LivePageVersion,
  MessageOut,
  PageAskRef,
  RunTimeline,
} from "@/shared/lib/types";

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
type Event = Record<string, unknown>;
const custom = (name: string, value: unknown): Event => ({ type: "CUSTOM", name, value });
const V1 = "11111111-aaaa-4aaa-8aaa-111111111111";
const V2 = "22222222-bbbb-4bbb-8bbb-222222222222";
const STARTED = custom("PAGE_STARTED", { folder: "naxos", title: "A week on Naxos" });
const photo = (n: number) => ({ path: `input/IMG_${n}.jpg`, size: 1000, kind: "image" });
const ready = (versionId = V1, version = 1, extra: object = {}): Event =>
  custom("PAGE_READY", {
    folder: "naxos",
    title: "A week on Naxos",
    versionId,
    version,
    files: [
      { path: "output/naxos/images/map.svg", size: 500, kind: "image" },
      { path: "output/naxos/app.js", size: 300, kind: "script" },
      { path: "output/naxos/data.js", size: 100, kind: "script" },
      { path: "output/naxos/style.css", size: 200, kind: "style" },
      { path: "output/naxos/index.html", size: 400, kind: "page" },
    ],
    inputs: [...Array.from({ length: 18 }, (_, n) => photo(n + 1)), { path: "input/expenses.xlsx", size: 2000, kind: "sheet" }],
    totalBytes: 21_500,
    ...extra,
  });

let calls = 0;
/** A tool call: still running without a result. */
const call = (name: string, args: object, result?: string): Event[] => {
  const toolCallId = `call-${++calls}`;
  return [
    { type: "TOOL_CALL_START", toolCallId, toolCallName: name },
    { type: "TOOL_CALL_ARGS", toolCallId, delta: JSON.stringify(args) },
    { type: "TOOL_CALL_END", toolCallId },
    ...(result === undefined ? [] : [{ type: "TOOL_CALL_RESULT", toolCallId, content: result }]),
  ];
};
const look = (n: number, result?: string) => call("view_image", { path: `/conversation/input/IMG_${n}.jpg` }, result);
const writeFile = (name: string, content = "x", done = true) =>
  call(
    "write_file",
    { file_path: `/conversation/output/naxos/${name}`, content },
    done ? `Updated file /conversation/output/naxos/${name}` : undefined,
  );
const INDEX = '<link rel="stylesheet" href="style.css"><script src="app.js"></script><img src="../../input/IMG_1.jpg">';

const fold = (events: Event[]): RunTimeline => reduceTimelineEvents(createTimeline(), events);
const pagesOf = (timeline: RunTimeline) =>
  timeline.blocks.filter((block): block is LivePageBlock => block.kind === "live_page");
const versionOf = (event: Event): LivePageVersion => pagesOf(fold([event]))[0].ready!;
const stepsOf = (events: Event[]) => {
  const timeline = fold([STARTED, ...events]);
  const { steps, live } = livePageProgress(pagesOf(timeline)[0], timeline);
  return { steps: steps.map((step) => `${step.text}: ${step.state}`), live };
};

// ---------------------------------------------------------------------------
// What happy-dom has not: a view things are near to
// ---------------------------------------------------------------------------
const observers = new Set<{ node: Element; tell: (near: boolean) => void }>();
class FakeIntersectionObserver {
  private mine: { node: Element; tell: (near: boolean) => void }[] = [];
  constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(node: Element) {
    const entry = { node, tell: (near: boolean) => this.callback([{ isIntersecting: near }]) };
    this.mine.push(entry);
    observers.add(entry);
  }
  disconnect() {
    this.mine.forEach((entry) => observers.delete(entry));
  }
}
const near = (value: boolean, only?: Element) =>
  act(() => observers.forEach(({ node, tell }) => (!only || node === only) && tell(value)));

const ADDRESS = "/api/v1/pages/live/token/output/naxos/index.html";
const address = (url = ADDRESS) => ({ url, expiresAt: Date.now() + 8 * 3_600_000 });

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  api.openLivePage.mockReset().mockResolvedValue(address());
  api.downloadLivePage.mockReset();
  toast.mockReset();
});
afterEach(() => {
  cleanup();
  observers.clear();
  vi.unstubAllGlobals();
});

const withQueries = (children: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } })}>
    <TooltipProvider>{children}</TooltipProvider>
  </QueryClientProvider>
);

const open = vi.fn();
const stop = vi.fn();
/** The answer's first card, as in a conversation with `versions`; null: no conversation around it. */
const renderCard = (events: Event[], run: "live" | "completed" | undefined, versions: LivePageVersion[] | null) => {
  const timeline = fold(events);
  render(
    withQueries(
      <LivePagesContext.Provider value={versions && { userId: "u", conversationId: "c", versions, open, onStop: run === "live" ? stop : null }}>
        <LivePageCard block={pagesOf(timeline)[0]} run={run} timeline={timeline} />
      </LivePagesContext.Provider>,
    ),
  );
  return screen.getByTestId("live-page-card");
};

describe("the events", () => {
  it("make one card, opened at the start and completed by its version", () => {
    const [building] = pagesOf(fold([STARTED]));
    expect(building).toMatchObject({ folder: "naxos", title: "A week on Naxos", ready: null, toolsUntil: null });
    const cards = pagesOf(fold([STARTED, ...look(1, "ok"), ready()]));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: building.id, ready: { versionId: V1, version: 1 } });
  });

  it("give the same when replayed one by one", () => {
    const events = [STARTED, ...look(1, "ok"), ...writeFile("index.html"), ready(), STARTED, ready(V2, 2)];
    const live = events.reduce<RunTimeline>((timeline, event) => reduceTimelineEvents(timeline, [event]), createTimeline());
    expect(pagesOf(live)).toEqual(pagesOf(fold(events)));
  });

  it("open a new card for the folder presented again, also without a start", () => {
    expect(pagesOf(fold([STARTED, ready(), STARTED])).map((one) => Boolean(one.ready))).toEqual([true, false]);
    expect(pagesOf(fold([STARTED, ready(), ready(V2, 2)])).map((one) => one.ready?.version)).toEqual([1, 2]);
  });

  it("keep one card for a start said twice, with the newer title", () => {
    const cards = pagesOf(fold([STARTED, custom("PAGE_STARTED", { folder: "naxos", title: "Naxos" })]));
    expect(cards.map((one) => one.title)).toEqual(["Naxos"]);
  });

  it("are dropped when they are not what was agreed; an unknown kind of file is not", () => {
    expect(pagesOf(fold([custom("PAGE_STARTED", { folder: "../x", title: "t" })]))).toEqual([]);
    expect(pagesOf(fold([ready("no/id")]))).toEqual([]);
    const page = versionOf(ready(V1, 1, { inputs: undefined, files: [{ path: "output/naxos/a.x", size: 1, kind: "new" }] }));
    expect(page).toMatchObject({ inputs: [], files: [{ kind: "other" }] });
  });
});

describe("the steps", () => {
  it("say what the answer's own calls do, one under way at a time", () => {
    expect(stepsOf([])).toEqual({ steps: ["Write the page: ahead", "Check the page: ahead"], live: "Getting started" });
    expect(stepsOf([...look(1, "ok"), ...look(2)])).toEqual({
      steps: ["Look at your 2 photos: active", "Write the page: ahead", "Check the page: ahead"],
      live: "IMG_2.jpg",
    });
    const read = [...look(1, "ok"), ...call("execute", { command: "python -c \"open('/conversation/input/my expenses.xlsx')\"" })];
    expect(stepsOf(read).steps).toEqual([
      "Look at your photo: done",
      "Read my expenses.xlsx: active",
      "Write the page: ahead",
      "Check the page: ahead",
    ]);
  });

  it("write until all that the page names is there, then check", () => {
    const index = writeFile("index.html", INDEX);
    expect(stepsOf(index).steps).toEqual(["Write the page: active", "Check the page: ahead"]);
    const styled = [...index, ...writeFile("style.css")];
    expect(stepsOf(styled)).toMatchObject({ live: "Writing style.css…" });
    expect(stepsOf([...styled, ...writeFile("app.js", "x", false)]).steps[0]).toBe("Write the page: active");
    expect(stepsOf([...styled, ...writeFile("app.js")]).steps).toEqual(["Write the page: done", "Check the page: active"]);
  });

  it("put many files in one step", () => {
    const files = ["a.csv", "b.csv", "c.csv", "d.csv"].flatMap((name) =>
      call("read_file", { file_path: `/conversation/input/${name}` }, "1"),
    );
    expect(stepsOf(files)).toMatchObject({ live: "d.csv" });
    expect(stepsOf(files).steps[0]).toBe("Read your 4 files: active");
  });
});

describe("the answer around the card", () => {
  const drawn = (events: Event[], ended?: "cancelled") => {
    const timeline = ended ? finalizeTimeline(fold(events), ended) : fold(events);
    const { container } = render(
      withQueries(
        <TimelineSequence
          timeline={timeline}
          runId="r"
          isStreaming={!ended}
          expandedThinking={Object.fromEntries(timeline.blocks.map((block) => [`r:${block.id}`, true]))}
          onToggleThinking={vi.fn()}
        />,
      ),
    );
    return container;
  };
  const MADE = [STARTED, ...look(1, "ok"), ...writeFile("style.css")];

  it("does not draw the told steps a second time", () => {
    const container = drawn(MADE);
    expect(screen.getByTestId("live-page-card")).toHaveAttribute("data-phase", "building");
    expect(container).not.toHaveTextContent("IMG_1.jpg");
    // The file is named by the card alone.
    const named = (text: string | null) => text?.match(/style\.css/g)?.length;
    expect(named(container.textContent)).toBe(named(screen.getByTestId("live-page-card").textContent));
  });

  it("keeps what the card does not tell: before it, a failure, a command", () => {
    const container = drawn([
      ...look(7, "ok"),
      STARTED,
      ...look(8, "Could not view the image: not there"),
      ...call("execute", { command: "ls /conversation/input/plan.xlsx" }, "ok"),
    ]);
    expect(container).toHaveTextContent("IMG_7.jpg");
    expect(container).toHaveTextContent("IMG_8.jpg");
    expect(container).toHaveTextContent("ls /conversation/input/plan.xlsx");
  });

  it("shows the steps again once the run ended without a page", () => {
    const container = drawn(MADE, "cancelled");
    expect(screen.getByTestId("live-page-card")).toHaveAttribute("data-phase", "stopped");
    expect(container).toHaveTextContent("IMG_1.jpg");
  });
});

describe("the card", () => {
  it("shows the title and the step while the page is made, all the steps behind it, and Stop", () => {
    const card = renderCard([STARTED, ...look(1, "ok")], "live", []);
    expect(card).toHaveAttribute("data-phase", "building");
    expect(within(card).getByTestId("live-page-title")).toHaveTextContent("A week on Naxos");
    expect(within(card).getByTestId("live-page-line")).toHaveTextContent("IMG_1.jpg");
    expect(card).toHaveTextContent("Look at your photo");
    expect(within(card).queryByRole("list")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Show the steps" }));
    const items = within(within(card).getByRole("list", { name: "Steps" })).getAllByRole("listitem");
    expect(items.map((item) => item.dataset.state)).toEqual(["active", "ahead", "ahead"]);
    fireEvent.click(within(card).getByRole("button", { name: "Stop making the page: A week on Naxos" }));
    expect(stop).toHaveBeenCalledOnce();
  });

  it("keeps a file that has no name yet off the answer, until it is another's", () => {
    const begun = (args: string) => [
      { type: "TOOL_CALL_START", toolCallId: "new", toolCallName: "write_file" },
      { type: "TOOL_CALL_ARGS", toolCallId: "new", delta: args },
    ];
    const told = (events: Event[]) => itemsToldByPages(fold([STARTED, ...events]), true).has("new");
    expect(told(begun(""))).toBe(true);
    expect(told(begun('{"file_path": "/conversation/output/na'))).toBe(true);
    expect(told(begun('{"file_path": "/conversation/output/notes.md", "content": "'))).toBe(false);
  });

  it("shows the code being written, and each file with its lines", () => {
    const begun = (name: string, text: string) => {
      const [start, args] = call("write_file", { file_path: `/conversation/output/naxos/${name}`, content: text });
      // Cut before the closing quote: it is still being written.
      return [start, { ...args, delta: String(args.delta).slice(0, -2) }];
    };
    let card = renderCard([STARTED, ...begun("index.html", "")], "live", []);
    expect(within(card).queryByTestId("live-page-code")).toBeNull();
    cleanup();
    card = renderCard([STARTED, ...writeFile("index.html", INDEX, false), ...begun("style.css", "a {}\nb {}"), ...begun("app.js", "let x")], "live", []);
    expect(within(card).getByTestId("live-page-code")).toHaveTextContent("let x");
    expect(within(card).getByTestId("live-page-line")).toHaveTextContent("Writing app.js…");
    expect(within(card).getByTestId("command-card-count")).toHaveTextContent("4 lines");
    const files = within(card).getByTestId("live-page-files-written");
    expect(within(files).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "index.html1",
      "style.css2",
      "app.js1",
    ]);
  });

  it("shows what the finished page has of the user's, opens it whole and downloads it", async () => {
    const page = versionOf(ready());
    const card = renderCard([STARTED, ready()], "completed", [page]);
    expect(card).toHaveAttribute("data-phase", "ready");
    expect(within(card).getByTestId("live-page-summary")).toHaveTextContent(/^Live page · 18 photos · 1 Excel$/);
    fireEvent.click(within(card).getByRole("button", { name: "Open the page: A week on Naxos" }));
    expect(open).toHaveBeenLastCalledWith(V1, expect.any(HTMLElement));
    api.downloadLivePage.mockRejectedValue(new Error("no"));
    fireEvent.click(within(card).getByRole("button", { name: "Download A week on Naxos (ZIP)" }));
    expect(api.downloadLivePage).toHaveBeenCalledWith({ userId: "u", conversationId: "c", versionId: V1 }, "naxos.zip");
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  });

  it("draws the page beside its code, in its own colours once the style says them", () => {
    const shape = "<header><h1>Naxos</h1></header><section><h2>Day 1</h2></section>";
    const card = () => screen.getByTestId("live-page-card");
    renderCard([STARTED, ...writeFile("index.html", shape)], "live", []);
    expect(within(card()).getByTestId("live-page-sketch")).toBeInTheDocument();
    expect(within(card()).queryByTestId("live-page-colours")).toBeNull();
    cleanup();
    renderCard([STARTED, ...writeFile("index.html", shape), ...writeFile("style.css", "header{background:#0b5563}")], "live", []);
    expect(within(card()).getByTestId("live-page-colours")).toBeInTheDocument();
    cleanup();
    // A page its script builds has nothing to draw: the code alone.
    renderCard([STARTED, ...writeFile("index.html", INDEX.replace(/<img.*/, "<main></main>"))], "live", []);
    expect(within(card()).queryByTestId("live-page-sketch")).toBeNull();
    expect(within(card()).getByTestId("live-page-code")).toBeInTheDocument();
  });

  it("counts the page's own files when it shows none of the user's", () => {
    const card = renderCard([ready(V1, 1, { inputs: [] })], "completed", []);
    expect(within(card).getByTestId("live-page-summary")).toHaveTextContent(/^Live page · \d+ files$/);
  });

  it("says that it stopped, also when no run is known", () => {
    const card = renderCard([STARTED], undefined, []);
    expect(card).toHaveTextContent("Stopped before the page was ready");
    expect(within(card).queryByRole("button")).toBeNull();
  });

  it("is a quiet earlier version once there is a later one, and opens its own", () => {
    const versions = [versionOf(ready()), versionOf(ready(V2, 2))];
    const card = renderCard([STARTED, ready()], "completed", versions);
    expect(card).toHaveTextContent("Earlier version");
    expect(screen.queryByTestId("live-page-preview")).toBeNull();
    fireEvent.click(within(card).getByRole("button"));
    expect(open).toHaveBeenLastCalledWith(V1, expect.any(HTMLElement));
  });

  it("has no page and no action in a share", () => {
    const card = renderCard([STARTED, ready()], "completed", null);
    expect(card).toHaveTextContent("Live page · 18 photos · 1 Excel");
    expect(within(card).queryByRole("button")).toBeNull();
    expect(card).not.toHaveTextContent("Open");
    expect(document.querySelector("iframe")).toBeNull();
    expect(api.openLivePage).not.toHaveBeenCalled();
  });
});

describe("the page in small", () => {
  const frame = () => document.querySelector("iframe");

  it("loads near the view, closed off, and goes when far", async () => {
    renderCard([ready()], "completed", [versionOf(ready())]);
    expect(api.openLivePage).not.toHaveBeenCalled();
    near(true);
    await waitFor(() => expect(frame()).not.toBeNull());
    const page = frame()!;
    expect(page.getAttribute("sandbox")).toBe("allow-scripts");
    expect(page.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(page).toHaveAttribute("aria-hidden", "true");
    expect(page).toHaveAttribute("tabindex", "-1");
    expect(page.title).toBe("A week on Naxos");
    expect(page.inert).toBe(true);
    expect(page.style.width).toBe("1280px");
    expect(screen.getByTestId("live-page-skeleton")).toBeInTheDocument();
    fireEvent.load(page);
    expect(screen.queryByTestId("live-page-skeleton")).toBeNull();
    near(false);
    expect(frame()).toBeNull();
    // Back again: the address is still good, so it is not asked for twice.
    near(true);
    expect(frame()).not.toBeNull();
    expect(api.openLivePage).toHaveBeenCalledOnce();
  });

  it("keeps the plain wash when it cannot open", async () => {
    api.openLivePage.mockRejectedValue(new Error("down"));
    renderCard([ready()], "completed", [versionOf(ready())]);
    near(true);
    await waitFor(() => expect(screen.queryByTestId("live-page-skeleton")).toBeNull());
    expect(frame()).toBeNull();
    expect(screen.getByTestId("live-page-open")).toBeInTheDocument();
  });

  it("runs only a few at once; the next takes the place of one that left", async () => {
    const ids = Array.from({ length: MAX_LIVE_PREVIEWS + 1 }, (_, n) => `${n}${V1.slice(1)}`);
    const events = ids.map((id, n) => ready(id, 1, { folder: `page-${n}` }));
    const timeline = fold(events);
    render(
      withQueries(
        <LivePagesContext.Provider value={{ userId: "u", conversationId: "c", versions: events.map(versionOf), open, onStop: null }}>
          {pagesOf(timeline).map((block) => (
            <LivePageCard key={block.id} block={block} run="completed" timeline={timeline} />
          ))}
        </LivePagesContext.Provider>,
      ),
    );
    near(true);
    const previews = screen.getAllByTestId("live-page-preview");
    const running = () => previews.map((one) => Boolean(one.querySelector("iframe")));
    await waitFor(() => expect(running()).toEqual([true, true, true, false]));
    near(false, previews[0]);
    await waitFor(() => expect(running()).toEqual([false, true, true, true]));
  });
});

describe("the address", () => {
  it("is only ever a page of ours, and its end is a time", () => {
    const expiresAt = "2026-12-31T20:00:00+00:00";
    expect(LivePageAddressSchema.parse({ url: ADDRESS, expiresAt }).expiresAt).toBe(Date.parse(expiresAt));
    for (const url of ["https://evil.example/x", "//evil.example/x", "javascript:alert(1)", "/api/v1/users", `${ADDRESS}?x=1`]) {
      expect(LivePageAddressSchema.safeParse({ url, expiresAt }).success).toBe(false);
    }
  });
});

describe("the files and the versions", () => {
  it("list the page first, folders last, and the uploads apart", () => {
    const page = versionOf(ready());
    const tree = pageTree(page);
    expect(tree).toMatchObject({ name: "naxos", size: 1500 });
    expect(tree.children.map((node) => node.name)).toEqual(["index.html", "style.css", "app.js", "data.js", "images"]);
    expect(uploadsTree(page)).toMatchObject({ name: "Your files", size: 20_000 });
    expect(uploadsTree({ ...page, inputs: [] })).toBeNull();
  });

  it("come from the branch's answers and the live run, each once", () => {
    const stored = { id: "a1", sender: "ai", rawEvents: [STARTED, ready()] } as unknown as MessageOut;
    const live = { id: "a2", sender: "ai", rawEvents: [] } as unknown as MessageOut;
    const timeline = fold([ready(V2, 2)]);
    const found = pageVersions([stored, live], { messageId: "a2", timeline });
    expect(found.map((one) => one.version)).toEqual([1, 2]);
    expect(pageVersions([stored], { messageId: "a1", timeline: fold([ready()]) })).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------
const VERSIONS = [versionOf(ready()), versionOf(ready(V2, 2))];
const slot = (extra: Partial<LivePageSlot> = {}): LivePageSlot => ({
  canToggleFullscreen: true,
  fullscreen: false,
  onToggleFullscreen: vi.fn(),
  onClose: vi.fn(),
  ...extra,
});

function Panel({ place, onText = vi.fn(), start = V1, versions = VERSIONS, loading = false, ask = null, onBack = null }: {
  place: LivePageSlot;
  onText?: ((text: string) => void) | null;
  start?: string;
  versions?: LivePageVersion[];
  loading?: boolean;
  ask?: LivePageAskControl | null;
  onBack?: (() => void) | null;
}) {
  const [versionId, setVersionId] = useState(start);
  return (
    <LivePagePanel
      target={{ userId: "u", conversationId: "c", versionId }}
      versions={versions}
      loading={loading}
      slot={place}
      onSelectVersion={setVersionId}
      onText={onText}
      onBack={onBack}
      ask={ask}
    />
  );
}
const panelFrame = async () => {
  await waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
  return document.querySelector("iframe")!;
};

describe("the panel", () => {
  it("shows the page in a closed frame, and its files over it without losing it", async () => {
    render(withQueries(<Panel place={slot()} />));
    const page = await panelFrame();
    expect(page.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(page.getAttribute("src")).toBe(ADDRESS);
    expect(screen.getByTestId("live-page-loading")).toBeInTheDocument();
    fireEvent.load(page);
    expect(screen.queryByTestId("live-page-loading")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Files" }));
    const files = screen.getByTestId("live-page-files");
    expect(files).toHaveTextContent("index.htmlthe page · 400 byte");
    expect(files).toHaveTextContent("data.jsits numbers and texts");
    expect(files).toHaveTextContent("Your files18 photos, 1 Excel");
    expect(files).not.toHaveTextContent("expenses.xlsx");
    fireEvent.click(within(files).getByRole("button", { name: /Your files/ }));
    expect(files).toHaveTextContent("expenses.xlsxtable");
    expect(screen.getByTestId("live-page-total")).toHaveTextContent("24 files · 21 kB");
    expect(within(files).getByRole("button", { name: "Download all (ZIP)" })).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBe(page);
  });

  it("goes to another version of the same page", async () => {
    render(withQueries(<Panel place={slot()} />));
    const first = await panelFrame();
    fireEvent.keyDown(screen.getByRole("button", { name: "A week on Naxos, version 1. Choose a version" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Version 2 (latest)" }));
    await waitFor(() =>
      expect(api.openLivePage).toHaveBeenLastCalledWith({ userId: "u", conversationId: "c", versionId: V2 }, expect.anything()),
    );
    await waitFor(() => expect(document.querySelector("iframe")).not.toBe(first));
  });

  it("offers another try when it could not open", async () => {
    api.openLivePage.mockRejectedValue(new Error("down"));
    render(withQueries(<Panel place={slot()} />));
    expect(await screen.findByRole("alert")).toHaveTextContent("The page could not open");
    api.openLivePage.mockResolvedValue(address());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await panelFrame();
  });

  it("waits for the conversation, then says that the page is not here", () => {
    const { rerender } = render(withQueries(<Panel place={slot()} versions={[]} loading />));
    expect(screen.getByTestId("live-page-loading")).toBeInTheDocument();
    rerender(withQueries(<Panel place={slot()} versions={[]} />));
    expect(screen.getByRole("status")).toHaveTextContent("This page is not here");
    expect(api.openLivePage).not.toHaveBeenCalled();
  });

  it("leaves full screen, then closes, with Escape", () => {
    const place = slot({ fullscreen: true });
    const { rerender } = render(withQueries(<Panel place={place} />));
    fireEvent.keyDown(screen.getByTestId("live-page-panel"), { key: "Escape" });
    expect(place.onToggleFullscreen).toHaveBeenCalledOnce();
    expect(place.onClose).not.toHaveBeenCalled();
    const docked = slot();
    rerender(withQueries(<Panel place={docked} />));
    fireEvent.keyDown(screen.getByTestId("live-page-panel"), { key: "Escape" });
    expect(docked.onClose).toHaveBeenCalledOnce();
  });

  it("leads back to the side panel it was opened from, out of full screen; the X closes it", () => {
    const place = slot({ fullscreen: true });
    const onBack = vi.fn();
    const { rerender } = render(withQueries(<Panel place={place} onBack={onBack} />));
    fireEvent.click(screen.getByRole("button", { name: "Back to the side panel" }));
    expect(place.onToggleFullscreen).toHaveBeenCalledOnce();
    expect(onBack).toHaveBeenCalledOnce();
    const docked = slot();
    rerender(withQueries(<Panel place={docked} onBack={onBack} />));
    fireEvent.keyDown(screen.getByTestId("live-page-panel"), { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(2);
    expect(docked.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close the page" }));
    expect(docked.onClose).toHaveBeenCalledOnce();
    rerender(withQueries(<Panel place={docked} />));
    expect(screen.queryByRole("button", { name: "Back to the side panel" })).toBeNull();
  });

  it("keeps the same frame when it covers the chat and comes back", async () => {
    const page = { label: "page", render: (place: LivePageSlot) => <Panel place={place} />, onClose: vi.fn() };
    render(withQueries(<CanvasDock document={null} page={page} aside={null}><p>chat</p></CanvasDock>));
    const before = await panelFrame();
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    expect(screen.getByRole("button", { name: "Leave full screen" })).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Close the page" }));
    expect(page.onClose).toHaveBeenCalledOnce();
  });
});

const send = (data: unknown, source: unknown) =>
  act(() => void window.dispatchEvent(new MessageEvent("message", { data, source: source as Window })));

describe("send to chat", () => {
  const message = (text: unknown) => ({ type: "magenticx:send-to-chat", text });
  const setup = async (extra: Partial<LivePageSlot> = {}) => {
    const onText = vi.fn();
    const place = slot(extra);
    render(withQueries(<Panel place={place} onText={onText} />));
    const page = await panelFrame();
    const inside = {};
    Object.defineProperty(page, "contentWindow", { value: inside });
    return { onText, place, inside };
  };

  it("hands over the text of this very frame, trimmed", async () => {
    const { onText, place, inside } = await setup();
    send(message("  Two beds, by the sea  "), inside);
    expect(onText).toHaveBeenCalledExactlyOnceWith("Two beds, by the sea");
    expect(place.onClose).not.toHaveBeenCalled();
  });

  it("hears no other window and no other message", async () => {
    const { onText, inside } = await setup();
    send(message("hello"), window);
    send(message("hello"), null);
    for (const data of ["hello", null, message(5), message("  "), { type: "other", text: "x" }, { ...message("x"), send: true }]) {
      send(data, inside);
    }
    expect(onText).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("refuses a text over the limit whole, and says so", async () => {
    const { onText, inside } = await setup();
    send(message("x".repeat(4000)), inside);
    expect(onText).toHaveBeenCalledOnce();
    send(message("x".repeat(4001)), inside);
    expect(onText).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "A page can send up to 4,000 characters." }));
  });

  it("ignores a page that writes without a press", async () => {
    const { onText, inside } = await setup();
    vi.stubGlobal("navigator", Object.create(navigator, { userActivation: { value: { isActive: false } } }));
    send(message("hello"), inside);
    expect(onText).not.toHaveBeenCalled();
  });

  it("makes room for the message box where the page covers it", async () => {
    const { place, inside } = await setup({ canToggleFullscreen: false });
    send(message("hello"), inside);
    expect(place.onClose).toHaveBeenCalledOnce();
  });
});

describe("a page whose code broke", () => {
  const error = (extra: object = {}) => ({
    type: "magenticx:page-error",
    message: "dayFilter is not defined",
    file: "app.js",
    line: 42,
    ...extra,
  });
  const ASK = "Something on the page “A week on Naxos” isn't working. Please find what is wrong and fix it.";
  const bar = () => screen.queryByText("Something on this page isn't working.");
  const ask = () => screen.getByRole("button", { name: "Ask to fix" });
  /** The window of the frame on screen. */
  const inside = async () => {
    const page = await panelFrame();
    const existing = Object.getOwnPropertyDescriptor(page, "contentWindow")?.value as object | undefined;
    if (existing) return existing;
    const value = {};
    Object.defineProperty(page, "contentWindow", { value });
    return value;
  };
  const setup = async (extra: Partial<LivePageSlot> = {}, onText: ((text: string) => void) | null = vi.fn()) => {
    const place = slot(extra);
    render(withQueries(<Panel place={place} onText={onText} />));
    return { place, onText, window: await inside() };
  };

  it("says so once in a quiet bar, without taking the focus", async () => {
    const { window: page } = await setup();
    expect(bar()).toBeNull();
    const focused = document.activeElement;
    send(error(), page);
    expect(screen.getByTestId("live-page-trouble")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("live-page-trouble")).toContainElement(bar());
    expect(document.activeElement).toBe(focused);
    send(error({ message: "another" }), page);
    expect(screen.getAllByText("Something on this page isn't working.")).toHaveLength(1);
  });

  it("puts the request with the first error in the message box, and goes", async () => {
    const { onText, place, window: page } = await setup({ fullscreen: true });
    send(error(), page);
    send(error({ message: "another" }), page);
    fireEvent.click(ask());
    expect(onText).toHaveBeenCalledExactlyOnceWith(`${ASK}\nThe page said: “dayFilter is not defined” (app.js, line 42)`);
    expect(place.onToggleFullscreen).toHaveBeenCalledOnce();
    await waitFor(() => expect(bar()).toBeNull());
    send(error(), page);
    expect(bar()).toBeNull();
  });

  it("hears no other window, and offers no request where there is no message box", async () => {
    const { window: page } = await setup({}, null);
    send(error(), window);
    send({ ...error(), type: "magenticx:other" }, page);
    expect(bar()).toBeNull();
    send(error(), page);
    expect(bar()).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Ask to fix" })).toBeNull();
  });

  it("waits under the files, stays closed for its load, and starts clean with another version", async () => {
    const { window: page } = await setup();
    send(error(), page);
    fireEvent.click(screen.getByRole("radio", { name: "Files" }));
    await waitFor(() => expect(bar()).toBeNull());
    fireEvent.click(screen.getByRole("radio", { name: "Page" }));
    fireEvent.click(screen.getByRole("button", { name: "Close this notice" }));
    await waitFor(() => expect(bar()).toBeNull());
    send(error(), page);
    expect(bar()).toBeNull();

    const choose = async (from: number, to: string) => {
      const before = document.querySelector("iframe");
      fireEvent.keyDown(screen.getByRole("button", { name: `A week on Naxos, version ${from}. Choose a version` }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitemradio", { name: to }));
      await waitFor(() => expect(document.querySelector("iframe")).not.toBe(before));
      return inside();
    };
    const second = await choose(1, "Version 2 (latest)");
    expect(bar()).toBeNull();
    send(error(), second);
    expect(bar()).not.toBeNull();
    // The earlier version is loaded again: nothing of the last time is left.
    const again = await choose(2, "Version 1");
    await waitFor(() => expect(bar()).toBeNull());
    send(error(), again);
    expect(bar()).not.toBeNull();
  });

  it("is not listened to from the page in small", async () => {
    renderCard([ready()], "completed", [versionOf(ready())]);
    near(true);
    send(error(), await inside());
    expect(bar()).toBeNull();
  });

  it("is taken as plain, short words, and nonsense as unknown", () => {
    const read = (extra: object) => LivePageErrorSchema.parse(error(extra));
    expect(read({ message: "  a\n\tb\u202ec\u0000 ", file: "x".repeat(500) })).toMatchObject({ message: "a b c", file: "x".repeat(80) });
    expect(read({ message: "é".repeat(5000) }).message).toHaveLength(200);
    expect(read({ message: { a: 1 }, file: 7, line: "x" })).toMatchObject({ message: null, file: null, line: null });
    expect(read({ line: -1 }).line).toBeNull();
    expect(read({ line: 1.5 }).line).toBeNull();
    expect(LivePageErrorSchema.parse({ type: "magenticx:page-error" })).toMatchObject({ message: null, file: null, line: null });
  });

  it("asks only with what is known", () => {
    const request = (extra: object) => fixRequest("A week on Naxos", LivePageErrorSchema.parse(error(extra)));
    expect(request({ line: null })).toBe(`${ASK}\nThe page said: “dayFilter is not defined” (app.js)`);
    expect(request({ file: null })).toBe(`${ASK}\nThe page said: “dayFilter is not defined” (line 42)`);
    expect(request({ file: null, line: null })).toBe(`${ASK}\nThe page said: “dayFilter is not defined”`);
    expect(request({ message: null })).toBe(ASK);
    expect(request({ message: "Script error." })).toBe(ASK);
  });
});

describe("the ask bar", () => {
  const V3 = "33333333-cccc-4ccc-8ccc-333333333333";
  const FOOD = { kind: "button", label: "Food", path: "main > button:nth-of-type(3)", html: '<button class="chip">' };
  const PLACE = { file: "index.html", section: "Category", inView: ["What the trip cost", "Category"] };
  const picked = (by: "pick" | "menu", extra: object = {}) => ({
    type: "magenticx:page-picked",
    by,
    at: { x: 40, y: 60 },
    ...PLACE,
    element: FOOD,
    ...extra,
  });
  const setup = async (over: Partial<LivePageAskControl> = {}, versions = VERSIONS, start = V1, covers: Partial<LivePageSlot> = {}) => {
    const ask: LivePageAskControl = { runActive: false, waiting: null, blockedReason: null, send: vi.fn().mockResolvedValue(true), ...over };
    const place = slot(covers);
    const draw = (next: Partial<LivePageAskControl> = {}, known = versions) =>
      withQueries(<Panel place={place} ask={{ ...ask, ...next }} versions={known} start={start} />);
    const view = render(draw());
    const frame = await panelFrame();
    const page = { postMessage: vi.fn() };
    Object.defineProperty(frame, "contentWindow", { value: page });
    return { ask, place, page, view, draw, told: () => page.postMessage.mock.calls.map(([message]) => message as object) };
  };
  const button = (name: string) => screen.getByRole("button", { name });
  const line = () => screen.queryByTestId("live-page-ask-line");
  const field = () => screen.getByRole("textbox", { name: "What the agent should change on the page" });
  const face = () => screen.getByTestId("live-page-ask-bar").dataset.face;
  const write = (text: string) => fireEvent.change(field(), { target: { value: text } });
  const submit = () => act(async () => void fireEvent.submit(line()!));
  const noPress = () =>
    vi.stubGlobal("navigator", Object.create(navigator, { userActivation: { value: { isActive: false } } }));

  it("picks a part with the button, and sends it with the words", async () => {
    const { ask, page, told } = await setup();
    fireEvent.click(button("Choose something on the page"));
    expect(told()).toEqual([{ type: "magenticx:page-pick", on: true }]);
    expect(button("Choose something on the page")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("live-page-ask-status")).toHaveTextContent("Choose something on the page");
    noPress();
    send(picked("pick"), page);
    expect(line()).toHaveTextContent("Button “Food” in Category");
    expect(line()).not.toHaveTextContent(/nth-of-type|class=|index\.html/);
    expect(field()).toHaveFocus();
    expect(ask.send).not.toHaveBeenCalled();
    write("  Make these smaller  ");
    await submit();
    expect(ask.send).toHaveBeenCalledExactlyOnceWith("Make these smaller", {
      versionId: V1,
      folder: "naxos",
      version: 1,
      title: "A week on Naxos",
      ...PLACE,
      element: FOOD,
    });
    expect(told().at(-1)).toEqual({ type: "magenticx:page-clear" });
  });

  it("offers the menu on a right click; Enter asks, Escape takes the outline away", async () => {
    const { page, told } = await setup();
    send(picked("menu"), page);
    const item = await screen.findByRole("menuitem", { name: "Ask about this" });
    await waitFor(() => expect(item).toHaveFocus());
    // Placed in what the frame fills, so the page's coordinates are its own.
    const point = document.querySelector("span[aria-haspopup='menu']");
    expect(point?.parentElement).toBe(document.querySelector("iframe")!.parentElement);
    expect(line()).toBeNull();
    fireEvent.keyDown(item, { key: "Enter" });
    expect(told()).toEqual([{ type: "magenticx:page-keep" }]);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(line()).toHaveTextContent("Button “Food” in Category");
    await waitFor(() => expect(field()).toHaveFocus());

    send(picked("menu"), page);
    fireEvent.keyDown(await screen.findByRole("menuitem"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(told().at(-1)).toEqual({ type: "magenticx:page-clear" });
  });

  it("closes the menu when the page is pressed or the window resized", async () => {
    const { page, told } = await setup();
    send(picked("menu"), page);
    await screen.findByRole("menu");
    send({ type: "magenticx:page-press" }, page);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(told()).toEqual([]);
    send(picked("menu"), page);
    await screen.findByRole("menu");
    act(() => void window.dispatchEvent(new Event("resize")));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("believes no pick it did not ask for, no click nobody made, no other window", async () => {
    const { page, told } = await setup();
    send(picked("pick"), page);
    expect(line()).toBeNull();
    expect(told()).toEqual([{ type: "magenticx:page-clear" }]);
    send(picked("menu"), window);
    send(picked("menu", { at: { x: "1", y: 2 } }), page);
    send(picked("menu", { element: null }), page);
    noPress();
    send(picked("menu"), page);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(line()).toBeNull();
  });

  it("asks the page where the user is when nothing is picked", async () => {
    const { ask, page, told } = await setup();
    fireEvent.click(button("Ask agent"));
    expect(line()).toHaveTextContent("A week on Naxos");
    write("Bigger photos");
    await submit();
    const { id } = told().find((one) => "id" in one) as { id: number };
    expect(ask.send).not.toHaveBeenCalled();
    send({ type: "magenticx:page-here", id: id + 1, file: null, section: "Wrong", inView: [] }, page);
    send({ type: "magenticx:page-here", id, ...PLACE, file: "../../secret.html" }, page);
    await waitFor(() => expect(ask.send).toHaveBeenCalledOnce());
    // A file the version does not have is not passed on.
    expect(ask.send).toHaveBeenCalledWith("Bigger photos", expect.objectContaining({ ...PLACE, file: null, element: null }));
  });

  it("sends without it when the page does not say", async () => {
    const { ask } = await setup();
    fireEvent.click(button("Ask agent"));
    write("Bigger photos");
    await submit();
    await waitFor(() => expect(ask.send).toHaveBeenCalledOnce());
    expect(ask.send).toHaveBeenCalledWith(
      "Bigger photos",
      expect.objectContaining({ versionId: V1, file: null, section: null, inView: [], element: null }),
    );
  });

  it("keeps the words and the pick when it could not be sent", async () => {
    const { page } = await setup({ send: vi.fn().mockResolvedValue(false) });
    send(picked("menu"), page);
    fireEvent.click(await screen.findByRole("menuitem"));
    write("Smaller");
    await submit();
    await waitFor(() => expect(line()).not.toBeNull());
    expect(field()).toHaveValue("Smaller");
    expect(line()).toHaveTextContent("Button “Food” in Category");
  });

  it("closes with Escape step by step: the picking, the line, then the panel", async () => {
    const { place, told } = await setup();
    fireEvent.click(button("Ask agent"));
    fireEvent.click(button("Choose something on the page"));
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(told().at(-1)).toEqual({ type: "magenticx:page-pick", on: false });
    expect(line()).not.toBeNull();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(line()).toBeNull();
    expect(button("Ask agent")).toHaveFocus();
    expect(place.onClose).not.toHaveBeenCalled();
    // The focus opened the button's hint, and Escape closes that first, as everywhere.
    fireEvent.keyDown(button("Ask agent"), { key: "Escape" });
    fireEvent.keyDown(button("Ask agent"), { key: "Escape" });
    expect(place.onClose).toHaveBeenCalledOnce();
  });

  it("stops picking when Escape was pressed in the page", async () => {
    const { page } = await setup();
    fireEvent.click(button("Choose something on the page"));
    send({ type: "magenticx:page-pick-off" }, page);
    expect(button("Choose something on the page")).toHaveAttribute("aria-pressed", "false");
    expect(button("Choose something on the page")).toHaveFocus();
  });

  it("takes the pick out with the ×, then closes", async () => {
    const { page } = await setup();
    send(picked("menu"), page);
    fireEvent.click(await screen.findByRole("menuitem"));
    fireEvent.click(button("Remove the quote"));
    expect(line()).toHaveTextContent("A week on Naxos");
    fireEvent.click(within(line()!).getByRole("button", { name: "Close" }));
    expect(line()).toBeNull();
  });

  it("forgets the pick, not the words, when a link opens another file of the page", async () => {
    const { page } = await setup();
    const frame = document.querySelector("iframe")!;
    fireEvent.click(button("Choose something on the page"));
    send(picked("pick"), page);
    write("Smaller");
    // The first load ends late, after the pick: nothing has changed.
    fireEvent.load(frame);
    expect(line()).toHaveTextContent("Button “Food” in Category");
    fireEvent.load(frame);
    expect(line()).toHaveTextContent("A week on Naxos");
    expect(field()).toHaveValue("Smaller");
  });

  it("says why it cannot ask now, and sends nothing", async () => {
    const { ask, page } = await setup({ runActive: true });
    expect(button("Ask agent")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button("Ask agent"));
    expect(line()).toBeNull();
    expect(await screen.findByText("Wait for the current reply")).toBeInTheDocument();
    send(picked("menu"), page);
    expect(await screen.findByRole("menu")).toHaveTextContent("Wait for the current reply");
    expect(screen.queryByRole("menuitem")).toBeNull();
    expect(ask.send).not.toHaveBeenCalled();
  });

  it("is not there without a conversation to write in, nor over the files", async () => {
    await setup();
    fireEvent.click(screen.getByRole("radio", { name: "Files" }));
    expect(screen.queryByTestId("live-page-ask-bar")).toBeNull();
    cleanup();
    render(withQueries(<Panel place={slot()} />));
    const frame = await panelFrame();
    expect(frame.getAttribute("allow")).toBe("clipboard-write");
    expect(screen.queryByTestId("live-page-ask-bar")).toBeNull();
  });

  it("stands under the notice of a mistake", async () => {
    const { page } = await setup();
    send({ type: "magenticx:page-error", message: "x is not defined" }, page);
    const notice = screen.getByTestId("live-page-trouble");
    expect(notice.parentElement).toContainElement(screen.getByTestId("live-page-ask-bar"));
    expect(notice.compareDocumentPosition(screen.getByTestId("live-page-ask-bar"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  const title = (version: number) => screen.getByRole("button", { name: new RegExp(`A week on Naxos, version ${version}\\.`) });
  it("shows the agent at work, and opens the version it makes, but no later message's", async () => {
    const { view, draw } = await setup();
    fireEvent.click(button("Ask agent"));
    write("Bigger photos");
    await submit();
    expect(face()).toBe("working");
    expect(screen.getByTestId("live-page-ask-status")).toHaveTextContent("The agent is changing the page");
    await waitFor(() => expect(api.openLivePage).toHaveBeenCalled());
    view.rerender(draw({ runActive: true }));
    expect(title(1)).toBeInTheDocument();
    const third = [...VERSIONS, versionOf(ready(V3, 3))];
    view.rerender(draw({ runActive: true }, third));
    await waitFor(() => expect(title(3)).toBeInTheDocument());
    await waitFor(() => expect(face()).toBe("working"));
    view.rerender(draw({ runActive: false }, third));
    await waitFor(() => expect(face()).toBe("pill"));
    // Asked in the message box: the page stays as it is.
    view.rerender(draw({ runActive: true }, third));
    const fourth = [...third, versionOf(ready(`4${V1.slice(1)}`, 4))];
    view.rerender(draw({ runActive: true }, fourth));
    view.rerender(draw({ runActive: false }, fourth));
    expect(title(3)).toBeInTheDocument();
  });

  it("says that the answer waits for the user, and leads to what it asks", async () => {
    const covering: [Partial<LivePageSlot>, "onToggleFullscreen" | "onClose" | null][] = [
      [{}, null],
      [{ fullscreen: true }, "onToggleFullscreen"],
      [{ canToggleFullscreen: false }, "onClose"],
    ];
    for (const [covers, uncovers] of covering) {
      const { place, view, draw } = await setup({}, VERSIONS, V1, covers);
      const show = vi.fn();
      // Another message's answer waits: this bar has asked nothing.
      view.rerender(draw({ runActive: true, waiting: { for: "approval", show } }));
      expect(face()).toBe("pill");
      view.rerender(draw());
      fireEvent.click(button("Ask agent"));
      write("Bigger photos");
      await submit();
      await waitFor(() => expect(face()).toBe("working"));
      view.rerender(draw({ runActive: true, waiting: { for: "approval", show } }));
      expect(screen.getByTestId("live-page-ask-status")).toHaveTextContent(/^Waiting for your OK$/);
      expect(screen.getByTestId("live-page-ask-bar").querySelector(".orb")).toHaveAttribute("data-state", "idle");
      fireEvent.click(button("Waiting for your OK"));
      expect(show).toHaveBeenCalledOnce();
      for (const way of ["onToggleFullscreen", "onClose"] as const) {
        expect(place[way]).toHaveBeenCalledTimes(way === uncovers ? 1 : 0);
      }
      view.rerender(draw({ runActive: true, waiting: { for: "question", show } }));
      expect(button("The agent has a question")).toBeInTheDocument();
      view.rerender(draw({ runActive: true }));
      expect(face()).toBe("working");
      expect(screen.getByTestId("live-page-ask-status")).toHaveTextContent("The agent is changing the page");
      cleanup();
    }
  });
});

describe("the part a message is about", () => {
  const ASK: PageAskRef = {
    versionId: V1,
    folder: "naxos",
    version: 1,
    title: "A week on Naxos",
    file: "index.html",
    section: "Category",
    inView: ["Category"],
    element: { kind: "button", label: "Food", path: "main > button", html: "<button>" },
  };

  it("is read cleaned and cut; anything else is none", () => {
    expect(toPageAsk(ASK)).toEqual(ASK);
    const { versionId, inView, ...rest } = ASK;
    expect(toPageAsk({ ...rest, version_id: versionId, in_view: inView })).toEqual(ASK);
    // As in a share: without the path and the tag.
    expect(toPageAsk({ ...ASK, element: { kind: "button", label: "Food" } })?.element).toMatchObject({ path: "", html: "" });
    for (const bad of [null, "x", [], { ...ASK, versionId: "../x" }, { ...ASK, version: 0 }, { ...ASK, title: " " }, { ...ASK, folder: "" }]) {
      expect(toPageAsk(bad)).toBeNull();
    }
    const part = LivePagePickedSchema.parse({
      type: "magenticx:page-picked",
      by: "pick",
      at: { x: 1, y: 2 },
      file: 7,
      section: " a\n\u202eb\u0000 ",
      inView: ["x".repeat(500), 5, "", ...Array.from({ length: 50 }, (_, n) => `h${n}`)],
      element: { kind: "script", label: "é".repeat(900), path: "p".repeat(900), html: {} },
      extra: true,
    });
    expect(part).toMatchObject({ file: null, section: "a b", element: { kind: "other", html: "" } });
    expect(part).not.toHaveProperty("extra");
    expect(part.inView).toEqual(["x".repeat(120), "h0", "h1", "h2"]);
    expect([part.element.label?.length, part.element.path.length]).toEqual([200, 400]);
  });

  it("stays on a user message only", () => {
    expect(transformMessage({ id: "m", sender: "user", pageAsk: ASK }).pageAsk).toEqual(ASK);
    expect(transformMessage({ id: "m", sender: "user", page_ask: ASK }).pageAsk).toEqual(ASK);
    expect(transformMessage({ id: "m", sender: "ai", pageAsk: ASK }).pageAsk).toBeNull();
  });

  const conversation = (messages: object[]) => ({ id: "c", agent: { id: "a1" }, messages }) as never;
  const shared = () => ({
    userId: "u",
    toast: vi.fn(),
    setIsSendingMessage: vi.fn(),
    setShowAiTransition: vi.fn(),
    beginInferenceRun: vi.fn().mockResolvedValue({}),
  });

  it("is sent like a message of the chat, and goes again when it fails", async () => {
    const messages = [{ id: "u1", sender: "user", parentMessageId: null }];
    let shown = messages as unknown as MessageOut[];
    const context = {
      ...shared(),
      selectedAgent: "a1",
      agents: [],
      messages,
      attachments: [],
      currentConversation: conversation(messages),
      isSendingMessage: false,
      setMessages: (next: (now: MessageOut[]) => MessageOut[]) => (shown = next(shown)),
      streamAbortRef: { current: null },
    };
    const { handleSendPageAsk } = createInferenceHandlers(context as never);
    await expect(handleSendPageAsk("Smaller", ASK)).resolves.toBe(true);
    const request = context.beginInferenceRun.mock.calls[0][0];
    expect(request).toMatchObject({ mode: "send", conversationId: "c", message: { content: "Smaller", pageAsk: ASK } });
    expect(request.message).not.toHaveProperty("canvasEdit");
    expect(shown.at(-1)).toMatchObject({ content: "Smaller", pageAsk: ASK });
    context.beginInferenceRun.mockRejectedValue(new Error("down"));
    await expect(handleSendPageAsk("Again", ASK)).resolves.toBe(false);
    expect(shown.some((message) => message.content === "Again")).toBe(false);
  });

  it("goes along when the message is edited", async () => {
    const messages = [{ id: "u1", sender: "user", parentMessageId: null, content: "Smaller", pageAsk: ASK }];
    const context = {
      ...shared(),
      currentConversation: conversation(messages),
      setConversationMessages: vi.fn(),
      setBranchSelections: vi.fn(),
      rootBranchKey: "root",
    };
    const { handleSubmitMessageEdit } = createMessageEditHandlers(context as never);
    await handleSubmitMessageEdit({ targetMessageId: "u1", newContent: "Bigger" });
    expect(context.beginInferenceRun).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "edit", message: expect.objectContaining({ content: "Bigger", pageAsk: ASK }) }),
    );
  });

  const drawn = (ask: PageAskRef, { editing = false, pages = true } = {}) =>
    render(
      withQueries(
        <LivePagesContext.Provider value={pages ? { userId: "u", conversationId: "c", versions: VERSIONS, open, onStop: null } : null}>
          <MessageContent
            message={{ id: "m", sender: "user", content: "Smaller", pageAsk: ask } as unknown as MessageOut}
            isEditing={editing}
            editingDraft="Smaller"
          />
        </LivePagesContext.Provider>,
      ),
    );

  it("is a quote over the words that opens its version, also while they are edited", () => {
    for (const editing of [false, true]) {
      const { unmount } = drawn(ASK, { editing });
      const quote = screen.getByRole("button", {
        name: "Open the page “A week on Naxos”, version 1. The message is about: Button “Food” in Category",
      });
      expect(quote).toHaveTextContent("Button “Food” in Category");
      fireEvent.click(quote);
      expect(open).toHaveBeenLastCalledWith(V1, quote);
      unmount();
    }
  });

  it("only says it in a share, in plain words", () => {
    const { unmount } = drawn(ASK, { pages: false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Button “Food” in Category")).toBeInTheDocument();
    unmount();
    const say = (over: Partial<PageAskRef>, words: string) => {
      const view = drawn({ ...ASK, ...over }, { pages: false });
      expect(screen.getByText(words)).toBeInTheDocument();
      view.unmount();
    };
    say({ element: null }, "A week on Naxos");
    say({ element: { ...ASK.element!, kind: "chart", label: null } }, "Chart in Category");
    say({ element: { ...ASK.element!, kind: "heading", label: "Category" } }, "Heading “Category”");
    say({ section: null, element: { ...ASK.element!, label: "<b>x</b>" } }, "Button “<b>x</b>”");
  });
});

describe("the URL", () => {
  it("holds a page or a document, never both", () => {
    const { result } = renderHook(
      () => ({ page: useLivePageRoute(), canvas: useCanvasRoute(), search: decodeURIComponent(useLocation().search) }),
      { wrapper: ({ children }) => <MemoryRouter initialEntries={["/c/1?doc=/conversation/output/a.md"]}>{children}</MemoryRouter> },
    );
    act(() => result.current.page.open(V1));
    expect(result.current.search).toBe(`?page=${V1}`);
    act(() => result.current.canvas.open("/conversation/output/a.md"));
    expect(result.current.search).toBe("?doc=/conversation/output/a.md");
    act(() => result.current.page.open(V1));
    act(() => result.current.canvas.close());
    expect(result.current.search).toBe("");
  });

  it("reads a hand-edited id as no page", () => {
    const { result } = renderHook(useLivePageRoute, {
      wrapper: ({ children }) => <MemoryRouter initialEntries={["/c/1?page=../../users"]}>{children}</MemoryRouter>,
    });
    expect(result.current.versionId).toBeNull();
  });
});
