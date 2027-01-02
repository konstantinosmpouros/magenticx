// @vitest-environment happy-dom
/**
 * What the scenes of the work cards are drawn from, and when they may move.
 *
 * Pinned:
 * - the page's sketch: its top and its pieces in the order written, half-written
 *   code included, nothing for a page its script builds; only plain colours are
 *   taken from its style, never an address or a second declaration;
 * - the workflow's board: words under the steps while they can be read, in two
 *   rows if need be, tiles alone for a longer or branchier one, every step and
 *   its words inside the board and apart whatever its width, every line from
 *   one step's edge to the other's;
 * - what is said of a step: the real thing it works with, else its kind;
 * - the telescope's light ends exactly on the row it studies, whichever it is;
 * - a card off screen stands still, and its clock with it.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandCardSurface } from "@/features/chat/components/message_parts/command_card/CommandCard";
import { CommandCardClock } from "@/features/chat/components/message_parts/command_card/CommandCardParts";
import { BookSky } from "@/features/chat/components/message_parts/command_card/scenes/DeepResearchScene";
import { MAX_SKETCH_PIECES, pageSketch } from "@/features/chat/lib/pageSketch";
import { BOOK, MAX_ROWS, rowHeight } from "@/features/chat/lib/researchBook";
import { workflowBoard } from "@/features/chat/lib/workflowBoard";
import { stepFact } from "@/features/chat/lib/workflowStepFact";

describe("the page's sketch", () => {
  it("has the top and the pieces that are written so far", () => {
    expect(pageSketch("<!doctype html><html><head><title>x</title>", "")).toBeNull();
    expect(pageSketch("<body><header>", "")).toMatchObject({ top: { title: false, text: false }, pieces: [] });
    const html = '<body><header><h1>Naxos</h1><p>Seven days</p></header><section class="day"><img src="a.jpg"><h2>Day 1</h2></section><section><h2';
    expect(pageSketch(html, "")).toEqual({
      top: { title: true, text: true },
      pieces: [
        { title: true, picture: true },
        { title: false, picture: false },
      ],
      colours: null,
    });
  });

  it("counts a box and what is right inside it once, and ends with the picture full", () => {
    expect(pageSketch('<section><div class="card"><h3>A</h3></div><div class="card"><h3>B</h3></div></section>', "")?.pieces).toHaveLength(2);
    expect(pageSketch("<article><h2>x</h2></article>".repeat(20), "")?.pieces).toHaveLength(MAX_SKETCH_PIECES);
  });

  it("has nothing for a page its script builds, and never reads the script as the page", () => {
    expect(pageSketch('<body><div id="root"></div><script>root.innerHTML = "<h1>x</h1><section></section>"</script>', "")).toBeNull();
    expect(pageSketch('<body><script>const a = "<section>', "")).toBeNull();
  });

  const coloursOf = (css: string, html = "<header><h1>x</h1></header>") => pageSketch(html, css)?.colours;

  it("takes its colours, variables followed, from files and from the page itself", () => {
    const css = ":root{--sea:#0b5563;--accent:var(--sea)} body{background:#faf6ee;color:#1d2b30} header{background:linear-gradient(120deg,var(--accent),#123)} .card{background:white}";
    expect(coloursOf(css)).toEqual({ main: "#0b5563", onMain: "white", ground: "#faf6ee", piece: "white", ink: "#1d2b30" });
    expect(coloursOf("", "<style>header{background:rgb(1 2 3)}</style><header>")).toMatchObject({ main: "rgb(1 2 3)" });
    expect(coloursOf("p{margin:0}")).toBeNull();
  });

  it("lets only a colour through", () => {
    const allowed = /^(#[0-9a-f]+|[a-z]+|(rgb|hsl)a?\([\d\s.,%/]+\)|color-mix\(in srgb, [^()]+\))$/i;
    for (const value of [
      "url(https://evil.example/x.png)",
      "url(https://evil.example/x.png) red",
      "red;position:fixed",
      "var(--a)",
      "image-set('https://evil.example/x' 1x)",
      "expression(alert(1))",
    ]) {
      const colours = coloursOf(`:root{--a:var(--b);--b:var(--a)} body{background:#fff} header{background:${value}}`);
      for (const colour of Object.values(colours!)) expect(colour).toMatch(allowed);
    }
  });
});

describe("the workflow's board", () => {
  const chain = (count: number) => ({
    nodes: Array.from({ length: count }, (_, i) => ({ id: `n${i}`, kind: "tool" })),
    edges: Array.from({ length: Math.max(0, count - 1) }, (_, i) => ({ source: `n${i}`, target: `n${i + 1}` })),
  });
  /** One step, then `count` side by side, then one. */
  const fan = (count: number) => ({
    nodes: ["a", ...Array.from({ length: count }, (_, i) => `b${i}`), "z"].map((id) => ({ id, kind: "tool" })),
    edges: Array.from({ length: count }, (_, i) => [{ source: "a", target: `b${i}` }, { source: `b${i}`, target: "z" }]).flat(),
  });

  const WIDE = 438;
  const PHONE = 356;

  it("puts words under the steps while they can be read, and keeps a place for the next", () => {
    expect(workflowBoard(chain(0), WIDE, 176)).toMatchObject({ modules: [], next: expect.any(Object) });
    expect(workflowBoard(chain(3), WIDE, 176)).toMatchObject({ caption: { lines: 4 }, next: expect.any(Object) });
    for (const [spec, width, lines] of [
      [chain(5), WIDE, 4],
      [chain(4), PHONE, 4],
      // More than one row has room for: a second one, with shorter words.
      [chain(8), WIDE, 2],
      [chain(8), PHONE, 2],
      [fan(2), PHONE, 2],
    ] as const) {
      expect(workflowBoard(spec, width, 176).caption).toMatchObject({ lines });
    }
    for (const spec of [chain(14), fan(3)]) expect(workflowBoard(spec, WIDE, 176).caption).toBeNull();
  });

  it("reads a second row from the left, like the first", () => {
    const { modules } = workflowBoard(chain(8), WIDE, 176);
    expect(modules.slice(4).map(({ x }) => x)).toEqual(modules.slice(0, 4).map(({ x }) => x));
    expect(modules[4]!.y).toBeGreaterThan(modules[0]!.y);
  });

  it("shows every step of any workflow whole, apart from the others, on a phone too", () => {
    for (const spec of [chain(1), chain(4), chain(5), chain(9), chain(14), chain(30), fan(2), fan(3), fan(8), fan(20)]) {
      for (const width of [300, PHONE, WIDE]) {
        const { size, caption, modules, wires } = workflowBoard(spec, width, 176);
        expect(modules).toHaveLength(spec.nodes.length);
        const reach = Math.max(size, caption?.width ?? 0);
        const low = size + (caption ? 5 + caption.lines * 15 : 0);
        for (const [index, { x, y }] of modules.entries()) {
          const left = x + size / 2 - reach / 2;
          expect(left).toBeGreaterThanOrEqual(0);
          expect(left + reach).toBeLessThanOrEqual(width);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y + low).toBeLessThanOrEqual(176);
          for (const other of modules.slice(index + 1)) {
            expect(Math.abs(other.x - x) >= reach || Math.abs(other.y - y) >= low).toBe(true);
          }
        }
        expect(wires).toHaveLength(spec.edges.length);
        // Each line starts and ends on the edge of a tile.
        for (const { ports } of wires) {
          for (const port of ports) {
            const on = modules.some(
              ({ x, y }) =>
                (Math.abs(port.y - y - size / 2) < 0.01 && Math.min(Math.abs(port.x - x), Math.abs(port.x - x - size)) < 0.01) ||
                (Math.abs(port.x - x - size / 2) < 0.01 && Math.min(Math.abs(port.y - y), Math.abs(port.y - y - size)) < 0.01),
            );
            expect(on).toBe(true);
          }
        }
      }
    }
  });
});

describe("what is said of a step", () => {
  const node = (kind: string, uses?: Record<string, unknown>) => ({ id: "a", kind, label: "x", uses });
  const gmail = { serverName: "Gmail", logo: null, site: "gmail.com", tool: "send", readOnly: false, destructive: false };

  it("is the real thing it works with", () => {
    expect(stepFact(node("trigger.schedule", { cron: "30 8 * * 1" }), null)).toEqual({ text: "08:30", mark: null });
    expect(stepFact(node("fetch", { host: "www.ferryhopper.com" }), null).text).toBe("ferryhopper.com");
    expect(stepFact(node("llm", { model: "openai:gpt-5.4-mini" }), null).text).toBe("gpt-5.4-mini");
    expect(stepFact(node("tool", { tool: "gmail__send" }), () => gmail as never)).toEqual({
      text: "Gmail",
      mark: { logo: null, site: "gmail.com" },
    });
  });

  it("is its kind when there is nothing more to say: an older answer, a share", () => {
    expect(stepFact(node("trigger.schedule"), null)).toEqual({ text: "Schedule", mark: null });
    expect(stepFact(node("tool", { tool: "gmail__send" }), null)).toEqual({ text: "Tool", mark: null });
    expect(stepFact(node("trigger.schedule", { runAt: "nonsense" }), null).text).toBe("Schedule");
    expect(stepFact(node("something.new"), null).text).toBe("Step");
  });
});

describe("the telescope's light", () => {
  it("ends on the two edges of the row it studies, the first as the last, and never leaves the cover", () => {
    for (let rows = 1; rows <= MAX_ROWS; rows += 1) {
      for (let aim = 0; aim < rows; aim += 1) {
        const { container, unmount } = render(<BookSky sources={3} rows={rows} aim={aim} />);
        const lit = [...container.querySelectorAll('[data-testid="research-beam"][data-on="true"]')];
        expect(lit).toHaveLength(1);
        const path = lit[0]!.matches("path") ? lit[0]! : lit[0]!.querySelector("path")!;
        const [lensX, lensY, edge, top, bottom, otherX, otherY] = path.getAttribute("d")!.match(/-?\d+(\.\d+)?/g)!.map(Number);
        expect([edge, top, bottom]).toEqual([BOOK.cover, BOOK.top + aim * rowHeight(rows), BOOK.top + (aim + 1) * rowHeight(rows)]);
        expect(bottom).toBeLessThanOrEqual(BOOK.height);
        for (const x of [lensX!, otherX!]) expect(x).toBeLessThan(BOOK.cover);
        for (const y of [lensY!, otherY!]) expect(y > 0 && y < BOOK.height).toBe(true);
        unmount();
      }
    }
  });
});

describe("a card off screen", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("stands still, and its clock with it", () => {
    vi.useFakeTimers({ now: 100_000 });
    let tell: (seen: boolean) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          tell = (seen) => callback([{ isIntersecting: seen }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    render(
      <CommandCardSurface data-testid="card">
        <p data-testid="clock">
          <CommandCardClock startedAt={95_000} />
        </p>
      </CommandCardSurface>,
    );
    const card = screen.getByTestId("card");
    const clock = screen.getByTestId("clock");
    expect(card).not.toHaveAttribute("data-still");
    act(() => void vi.advanceTimersByTime(2000));
    expect(clock).toHaveTextContent("7s");
    act(() => tell(false));
    expect(card).toHaveAttribute("data-still");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(clock).toHaveTextContent("7s");
    act(() => tell(true));
    act(() => void vi.advanceTimersByTime(1000));
    expect(card).not.toHaveAttribute("data-still");
    expect(clock).toHaveTextContent("1m 08s");
  });
});
