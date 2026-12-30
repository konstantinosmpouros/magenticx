// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The markdown renderer pulls in KaTeX's stylesheet, which Node cannot import.
vi.mock("@/shared/ui/ai-elements/response", () => ({
  Response: ({ children }: { children?: unknown }) => <div>{String(children ?? "")}</div>,
}));

import { ArtifactCard } from "@/features/chat/components/message_parts/ArtifactCard";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import { ChatThumbnailContext } from "@/features/chat/lib/thumbnailContext";
import { ThumbnailStore } from "@/shared/lib/thumbnailStore";
import type { ArtifactBlock, MessageOut, RunTimeline } from "@/shared/lib/types";

/**
 * A presented file in the run timeline is a small "paper thumbnail" tile: a
 * preview box (an image's own thumbnail, a document's first lines, else the
 * type's icon) with the title and "EXT · size" under it. The whole tile is
 * one button — larger image, preview, or download — with a corner download
 * beside it; mid-stream it is a skeleton; on a read-only share it has no
 * actions. Consecutive presented files share one wrapping row.
 */
const message = (name: string, mime: string, size = 2048) =>
  ({
    id: "m1",
    attachments: [{ id: "a1", name, mime, size, blobId: "b1", origin: "generated", presented: true }],
  }) as unknown as MessageOut;

const block = (filename: string, mime: string, id = "blk-1") =>
  ({
    kind: "artifact",
    id,
    artifactId: id,
    path: `/conversation/output/${filename}`,
    filename,
    mime,
    title: "Flipped photo",
    summary: "Mirrored.",
  }) as ArtifactBlock;

/** A store whose fetches resolve at once, provided as the chat's. */
function withStore(
  node: ReactNode,
  fetchers = {
    image: vi.fn(async () => new Blob(["x"])),
    text: vi.fn(async () => ""),
    grid: vi.fn(async () => ({ rows: [["Region", "Q1"], ["North", "12"]] })),
  },
) {
  const store = new ThumbnailStore(fetchers);
  return { fetchers, ui: <ChatThumbnailContext.Provider value={store}>{node}</ChatThumbnailContext.Provider> };
}

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => "blob:flipped");
  URL.revokeObjectURL = vi.fn();
});

beforeEach(() => {
  // No observer: a tile asks at once (the store's queue still bounds it).
  vi.stubGlobal("IntersectionObserver", undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("artifact tile", () => {
  it("shows an image as its bridge thumbnail and opens the full file in the lightbox", async () => {
    const onLoad = vi.fn(async () => new Blob(["x"], { type: "image/jpeg" }));
    const { fetchers, ui } = withStore(
      <ArtifactCard
        block={block("flipped.jpg", "image/jpeg")}
        message={message("flipped.jpg", "image/jpeg")}
        onLoad={onLoad}
        onDownload={vi.fn()}
      />,
    );
    render(ui);
    // The tile's thumbnail, by attachment id at the tile's width — not the file.
    await waitFor(() => expect(fetchers.image).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: "a1" }), 320));
    expect(onLoad).not.toHaveBeenCalled();
    expect(screen.getByText("JPG · 2.0 KB")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download Flipped photo" })).toBeInTheDocument();
    expect(screen.queryByText("Generated document")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View Flipped photo larger" }));
    await waitFor(() => expect(onLoad).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "Close image preview" })).toBeInTheDocument();
  });

  it("shows a document's first lines, with the summary as its tooltip", async () => {
    const text = vi.fn(async () => "# Quarterly brief\nRevenue grew 12%.");
    const { ui } = withStore(
      <ArtifactCard block={block("brief.md", "text/markdown")} message={message("brief.md", "text/markdown")} onDownload={vi.fn()} />,
      { image: vi.fn(), text, grid: vi.fn() },
    );
    render(ui);
    expect(await screen.findByText("Revenue grew 12%.")).toBeInTheDocument();
    expect(screen.getByText("Quarterly brief")).toBeInTheDocument();
    expect(screen.getByText("MD · 2.0 KB")).toBeInTheDocument();
    // No canvas here: the tile downloads, so there is no second download button.
    const tile = screen.getByRole("button", { name: "Download Flipped photo" });
    expect(tile).toHaveAttribute("title", "Flipped photo\nMirrored.");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("shows the type icon for a PDF and offers its download beside the tile's own action", () => {
    const onDownload = vi.fn();
    render(
      <ArtifactCard
        block={block("report.pdf", "application/pdf")}
        message={message("report.pdf", "application/pdf")}
        onDownload={onDownload}
      />,
    );
    // No preview handler: the tile itself downloads.
    fireEvent.click(screen.getByRole("button", { name: "Download Flipped photo" }));
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("PDF · 2.0 KB")).toBeInTheDocument();
  });

  it("shows a PDF as its first page, which previews as the document rather than opening larger", async () => {
    const onLoad = vi.fn(async () => new Blob(["x"]));
    const onPreview = vi.fn();
    const { fetchers, ui } = withStore(
      <ArtifactCard
        block={block("report.pdf", "application/pdf")}
        message={message("report.pdf", "application/pdf")}
        onLoad={onLoad}
        onPreview={onPreview}
        onDownload={vi.fn()}
      />,
    );
    URL.createObjectURL = vi.fn(() => "blob:page");
    render(ui);
    await waitFor(() => expect(fetchers.image).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: "a1" }), 320));
    await waitFor(() => expect(document.querySelector("img.object-top")).not.toBeNull());
    expect(screen.queryByRole("button", { name: "View Flipped photo larger" })).toBeNull();
    expect(onLoad).not.toHaveBeenCalled();
  });

  it("shows a workbook as a small grid of its first cells", async () => {
    const { fetchers, ui } = withStore(
      <ArtifactCard block={block("q3.xlsx", "application/octet-stream")} message={message("q3.xlsx", "application/octet-stream")} onDownload={vi.fn()} />,
    );
    render(ui);
    expect(await screen.findByText("North")).toBeInTheDocument();
    expect(screen.getByText("Region")).toHaveClass("font-semibold");
    expect(fetchers.image).not.toHaveBeenCalled();
    expect(fetchers.text).not.toHaveBeenCalled();
  });

  it("is a skeleton saying Preparing… until the attachment exists", () => {
    render(
      <ArtifactCard
        block={block("report.pdf", "application/pdf")}
        message={{ id: "m1", attachments: [] } as unknown as MessageOut}
        onDownload={vi.fn()}
      />,
    );
    expect(screen.getByText("Preparing…")).toBeInTheDocument();
    expect(screen.getByTestId("artifact-tile")).toHaveAttribute("data-state", "preparing");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("has no actions and fetches nothing in a read-only render", () => {
    const { fetchers, ui } = withStore(
      <ArtifactCard block={block("x.png", "image/png")} message={message("x.png", "image/png")} />,
    );
    render(ui);
    expect(screen.getByText("Flipped photo")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(fetchers.image).not.toHaveBeenCalled();
  });
});

describe("a run's presented files", () => {
  it("share one wrapping row of tiles when they come one after another", () => {
    const timeline = {
      blocks: [block("a.pdf", "application/pdf", "b1"), block("b.pdf", "application/pdf", "b2"), block("c.pdf", "application/pdf", "b3")],
      plan: null,
      interrupts: [],
      subagentCount: 0,
      terminal: true,
      terminalStatus: "completed",
    } as unknown as RunTimeline;
    render(
      <TimelineSequence timeline={timeline} runId="r1" isStreaming={false} expandedThinking={{}} onToggleThinking={() => {}} />,
    );
    const rows = screen.getAllByTestId("artifact-tile-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveClass("flex-wrap");
    expect(within(rows[0]).getAllByTestId("artifact-tile")).toHaveLength(3);
  });
});
