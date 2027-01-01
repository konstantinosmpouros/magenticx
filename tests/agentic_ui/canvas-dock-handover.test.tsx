// @vitest-environment happy-dom
import { act, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

/**
 * The slot beside the chat changing hands, and the canvas keeping up with runs.
 *
 * Pinned: the canvas and a side panel (Deep research's details) hand the slot
 * over at the width it had — the newcomer takes the old room, so the chat
 * never reflows, except for a live page, which has its own width — and only a handover fades (opening from nothing keeps the
 * canvas's own entrance); the canvas shows its skeleton in the very commit
 * it opens (its chunk is loaded without suspending); and when a run ends or
 * presents a document, a closed canvas's cached reads are dropped (the next
 * Open fetches the document as it is) and "not found" is a retry for a few
 * seconds (`capturePending`).
 */

vi.mock("@/features/canvas/components/DocumentCanvas", () => ({
  default: ({ path }: { path: string }) => <div data-testid="fake-canvas">{path}</div>,
}));

import { CanvasDock, type CanvasDockAside, type CanvasDockDocument } from "@/features/canvas/components/CanvasDock";
import { useCanvasRunSync } from "@/features/canvas/hooks/useCanvasRunSync";
import { canvasContentKey } from "@/features/canvas/lib/queryKeys";

const PATH = "/conversation/output/report.md";

const doc = (): CanvasDockDocument =>
  ({
    userId: "u",
    conversationId: "c",
    messageId: "m",
    path: PATH,
    revision: "0",
    onSelectPath: vi.fn(),
    onClose: vi.fn(),
    onPreviewFile: null,
  }) as unknown as CanvasDockDocument;

const asideOf = (openId: string | null): CanvasDockAside => ({
  openId,
  label: "Side panel",
  onOpen: vi.fn(),
  onClose: vi.fn(),
});

function Dock({ document, page = false, aside }: { document: CanvasDockDocument | null; page?: boolean; aside: CanvasDockAside }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <CanvasDock
        document={document}
        page={page ? { label: "page", render: () => <p>page</p>, onClose: vi.fn() } : null}
        aside={aside}
      >
        <p>chat</p>
      </CanvasDock>
    </QueryClientProvider>
  );
}

/** Lays an element out at `width` px (happy-dom lays nothing out). */
function measure(element: Element, width: number) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({ width } as DOMRect);
}

describe("the side slot changing hands", () => {
  it("gives the canvas the panel's width, then the panel the canvas's, without a slide", () => {
    const view = render(<Dock document={null} aside={asideOf("details")} />);
    const panel = screen.getByTestId("side-dock");
    // Opened from nothing: the panel's own width, no handover.
    expect(panel).not.toHaveAttribute("data-held-width");
    expect(panel).not.toHaveAttribute("data-handover");
    measure(panel, 420);

    // Panel → canvas, one commit: the canvas takes the room the panel had.
    view.rerender(<Dock document={doc()} aside={asideOf(null)} />);
    const canvas = screen.getByTestId("canvas-dock-document");
    expect(canvas).toHaveAttribute("data-held-width", "420");
    expect(canvas.style.width).toBe("420px");
    // A handover fades: the canvas's own slide-in is for opening from nothing.
    expect(canvas.className).not.toContain("slide-in-from-right-4");
    // The skeleton is there in the same commit (no suspending lazy chunk).
    expect(screen.queryByLabelText("Loading the document") ?? screen.queryByTestId("fake-canvas")).not.toBeNull();
    measure(canvas, 420);

    // Canvas → panel: the panel keeps that width too.
    view.rerender(<Dock document={null} aside={asideOf("details")} />);
    const again = screen.getAllByTestId("side-dock").at(-1)!;
    expect(again).toHaveAttribute("data-held-width", "420");
    expect(again).toHaveAttribute("data-handover", "true");
  });

  it("opens a live page at the width it has from its card, and gives the panel its own back", () => {
    const fromCard = render(<Dock document={null} page aside={asideOf(null)} />);
    const width = screen.getByTestId("canvas-dock-document").style.width;
    fromCard.unmount();

    const view = render(<Dock document={null} aside={asideOf("conversation")} />);
    measure(screen.getByTestId("side-dock"), 420);
    view.rerender(<Dock document={null} page aside={asideOf(null)} />);
    const page = screen.getByTestId("canvas-dock-document");
    expect(page.style.width).toBe(width);
    // Still one step: it fades in where the panel was.
    expect(page.className).not.toContain("slide-in-from-right-4");
    measure(page, 704);
    view.rerender(<Dock document={null} aside={asideOf("conversation")} />);
    const panel = screen.getAllByTestId("side-dock").at(-1)!;
    expect(panel).not.toHaveAttribute("data-held-width");
    expect(panel).toHaveAttribute("data-handover", "true");
  });

  it("moves a panel that opens or closes together with the chat, never lifted over it", () => {
    const view = render(<Dock document={null} aside={asideOf(null)} />);
    const dock = screen.getByText("chat").parentElement!.parentElement!;
    view.rerender(<Dock document={null} aside={asideOf("details")} />);
    const panel = screen.getByTestId("side-dock");
    // At its full width from the first frame, all of it still past the edge.
    expect(panel.style.getPropertyValue("--dock-open")).toBe("0");
    expect(panel.style.marginRight).toContain("var(--dock-open");
    expect(dock).toHaveAttribute("data-slot", "aside");
    view.rerender(<Dock document={null} aside={asideOf(null)} />);
    // Still in the row while it leaves: only another holder of the slot lifts it.
    expect(screen.getByTestId("side-dock")).toBe(panel);
    expect(dock).not.toHaveAttribute("data-slot");
  });

  it("keeps a wide canvas's room for the panel that replaces it", () => {
    const view = render(<Dock document={doc()} aside={asideOf(null)} />);
    const canvas = screen.getByTestId("canvas-dock-document");
    // Opened from nothing: the canvas's own entrance.
    expect(canvas.className).toContain("slide-in-from-right-4");
    measure(canvas, 704);
    view.rerender(<Dock document={null} aside={asideOf("details")} />);
    expect(screen.getByTestId("side-dock")).toHaveAttribute("data-held-width", "704");
  });

  it("opens the panel at its own width again once the slot has closed", () => {
    const view = render(<Dock document={doc()} aside={asideOf(null)} />);
    measure(screen.getByTestId("canvas-dock-document"), 704);
    view.rerender(<Dock document={null} aside={asideOf(null)} />);
    view.rerender(<Dock document={null} aside={asideOf("details")} />);
    const panels = screen.getAllByTestId("side-dock");
    expect(panels.at(-1)!).not.toHaveAttribute("data-held-width");
  });
});

describe("the canvas keeping up with runs", () => {
  const wrapperFor = (client: QueryClient) =>
    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };

  it("drops a closed canvas's cached document when a run ends, and waits for its capture", () => {
    vi.useFakeTimers();
    try {
      const client = new QueryClient();
      const key = canvasContentKey("u", "c", "m", PATH, "latest");
      client.setQueryData(key, { content: "old" });
      const { result, rerender } = renderHook(
        (props: { busy: boolean; paths: string }) =>
          useCanvasRunSync({ userId: "u", conversationId: "c", busy: props.busy, documentPaths: props.paths }),
        { wrapper: wrapperFor(client), initialProps: { busy: true, paths: "" } },
      );
      expect(result.current.capturePending).toBe(true);
      expect(client.getQueryData(key)).toEqual({ content: "old" });

      // The report arrives mid-run: the cached copy goes, the next Open reads it fresh.
      rerender({ busy: true, paths: PATH });
      expect(client.getQueryData(key)).toBeUndefined();

      client.setQueryData(key, { content: "between" });
      rerender({ busy: false, paths: PATH });
      expect(client.getQueryData(key)).toBeUndefined();
      // Just ended: the capture may still be on its way.
      expect(result.current.capturePending).toBe(true);
      act(() => vi.advanceTimersByTime(8000));
      expect(result.current.capturePending).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves another conversation's canvas alone", () => {
    const client = new QueryClient();
    const other = canvasContentKey("u", "other", "m", PATH, "latest");
    client.setQueryData(other, { content: "kept" });
    const { rerender } = renderHook(
      (props: { busy: boolean }) =>
        useCanvasRunSync({ userId: "u", conversationId: "c", busy: props.busy, documentPaths: "" }),
      { wrapper: wrapperFor(client), initialProps: { busy: true } },
    );
    rerender({ busy: false });
    expect(client.getQueryData(other)).toEqual({ content: "kept" });
  });
});
