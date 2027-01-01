// @vitest-environment happy-dom
/**
 * What the scenes of the work cards are drawn from, and when they may move.
 *
 * Pinned:
 * - the page's sketch: its top and its pieces in the order written, half-written
 *   code included, nothing for a page its script builds; only plain colours are
 *   taken from its style, never an address or a second declaration;
 * - the workflow's board: named modules for a short one, small ones for a long
 *   or branching one, every step inside the board whatever its width;
 * - a card off screen stands still, and its clock with it.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandCardSurface } from "@/features/chat/components/message_parts/command_card/CommandCard";
import { CommandCardClock } from "@/features/chat/components/message_parts/command_card/CommandCardParts";
import { MAX_SKETCH_PIECES, pageSketch } from "@/features/chat/lib/pageSketch";
import { workflowBoard } from "@/features/chat/lib/workflowBoard";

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

  it("names the steps of a short workflow and keeps a place for the next", () => {
    expect(workflowBoard(chain(0), 438, 176)).toMatchObject({ named: true, modules: [], next: expect.any(Object) });
    expect(workflowBoard(chain(3), 438, 176)).toMatchObject({ named: true, next: expect.any(Object) });
    expect(workflowBoard(chain(4), 438, 176)).toMatchObject({ named: true, next: null });
    expect(workflowBoard(fan(2), 438, 176).named).toBe(true);
  });

  it("shows every step of any workflow whole, apart from the others, on a phone too", () => {
    for (const spec of [chain(1), chain(4), chain(5), chain(9), chain(14), chain(30), fan(2), fan(3), fan(8), fan(20)]) {
      for (const width of [300, 356, 438]) {
        const board = workflowBoard(spec, width, 176);
        expect(board.modules).toHaveLength(spec.nodes.length);
        for (const [index, { x, y }] of board.modules.entries()) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(x + board.width).toBeLessThanOrEqual(width);
          expect(y + board.height).toBeLessThanOrEqual(176);
          for (const other of board.modules.slice(index + 1)) {
            const apart = Math.abs(other.x - x) >= board.width || Math.abs(other.y - y) >= board.height;
            expect(apart).toBe(true);
          }
        }
        expect(board.wires).toHaveLength(spec.edges.length);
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
