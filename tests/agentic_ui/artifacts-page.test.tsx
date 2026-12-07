// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Artifacts page (plan 44): every file of the user's, across conversations.
 *
 * Pinned: the contract drops rows the blob routes could not open and defaults
 * an unknown type; the filters and the debounced search go to the bridge (not
 * a client-side filter over one page) — from one filter menu (the same filter
 * icon at every width: origin and type, a dot while set, Clear filters); "Load more"
 * follows the cursor; the two empty states say different things and offer
 * different ways out; each file opens against its OWN conversation (not the
 * open chat), downloads with its own ids, and opens its chat. Files sit under
 * date headings, Grid / List is a remembered choice that renders the same
 * files, "/" focuses the search, and a card's preview comes from the bridge's
 * thumbnail route (never the download), only once its card nears the
 * viewport, a bounded few at a time, at the card's or the row's size — while
 * the lightbox always fetches the full file.
 */

const { api } = vi.hoisted(() => ({
  api: {
    listUserFiles: vi.fn(),
    downloadAttachment: vi.fn(),
    fetchAttachmentBlob: vi.fn(),
    fetchAttachmentPreviewBlob: vi.fn(),
    fetchAttachmentThumbnail: vi.fn(),
    fetchAttachmentTextHead: vi.fn(),
    fetchAttachmentGrid: vi.fn(),
    fetchDocxPreviewToken: vi.fn(),
  },
}));
vi.mock("@/shared/lib/api", () => api);

import ArtifactsPage from "@/features/artifacts/components/ArtifactsPage";
import { dateGroupLabel, formatFileAge } from "@/features/artifacts/lib/fileFilters";
import { pageSnippet, stripMarkdownLine } from "@/shared/lib/pageSnippet";
import { ARTIFACTS_PATH, isArtifactsPath } from "@/features/artifacts/lib/routes";
import { ThumbnailStore } from "@/shared/lib/thumbnailStore";
import { UserFilesPageSchema } from "@/shared/lib/schemas";
import type { ThumbnailFile } from "@/shared/lib/types";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

const file = (over: Record<string, unknown> = {}) => ({
  attachmentId: "att-1",
  blobId: "blob-1",
  fileName: "report.pdf",
  mime: "application/pdf",
  size: 2048,
  kind: "output",
  type: "pdf",
  conversationId: "conv-1",
  conversationTitle: "Quarterly numbers",
  messageId: "msg-1",
  createdAt: "2026-11-17T10:00:00Z",
  presented: true,
  title: "Q3 report",
  summary: null,
  ...over,
});

const image = (over: Record<string, unknown> = {}) =>
  file({
    attachmentId: "img-1",
    blobId: "blob-img",
    fileName: "chart.png",
    mime: "image/png",
    type: "image",
    title: "Revenue chart",
    ...over,
  });

const page = (items: Record<string, unknown>[], nextCursor: string | null = null) =>
  UserFilesPageSchema.parse({ items, nextCursor });

/**
 * A controllable IntersectionObserver: nothing intersects until a test says
 * so, and `intersectThumbnails` only ever wakes thumbnail boxes (not the
 * sticky bar's sentinel or the load-more sentinel).
 */
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly nodes = new Set<Element>();
  readonly options: IntersectionObserverInit | undefined;
  constructor(
    private readonly callback: IntersectionObserverCallback,
    options?: IntersectionObserverInit,
  ) {
    this.options = options;
    FakeIntersectionObserver.instances.push(this);
  }
  observe(node: Element) {
    this.nodes.add(node);
  }
  unobserve(node: Element) {
    this.nodes.delete(node);
  }
  disconnect() {
    this.nodes.clear();
  }
  takeRecords() {
    return [];
  }
  fire(nodes: Element[]) {
    if (nodes.length === 0) return;
    this.callback(
      nodes.map((target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry),
      this as unknown as IntersectionObserver,
    );
  }
}

const thumbnailObservers = () =>
  FakeIntersectionObserver.instances.filter((observer) =>
    [...observer.nodes].some((node) => node.hasAttribute("data-thumbnail-state")),
  );

function intersectThumbnails() {
  act(() => {
    thumbnailObservers().forEach((observer) => observer.fire([...observer.nodes]));
  });
}

function renderPage(props: Partial<React.ComponentProps<typeof ArtifactsPage>> = {}) {
  const onOpenConversation = vi.fn();
  const onOpenCanvas = vi.fn();
  const onStartChat = vi.fn();
  const view = render(
    <TooltipProvider>
      <SidebarProvider defaultOpen>
        <ArtifactsPage
          userId="user-1"
          onOpenConversation={onOpenConversation}
          onOpenCanvas={onOpenCanvas}
          onStartChat={onStartChat}
          {...props}
        />
      </SidebarProvider>
    </TooltipProvider>,
  );
  return { onOpenConversation, onOpenCanvas, onStartChat, unmount: view.unmount };
}

const lastParams = () => api.listUserFiles.mock.calls.at(-1)?.[1];

/** Radix opens a dropdown on Enter from its trigger. */
function openFilterMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Filter/ }), { key: "Enter" });
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  FakeIntersectionObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
  // The Grid / List choice is remembered; every test starts on the default.
  window.localStorage.removeItem("mx_artifacts_view");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the files contract and route", () => {
  it("drops rows the blob routes could not open and defaults the rest", () => {
    const parsed = page([
      file(),
      file({ attachmentId: "att-2", blobId: "" }),
      file({ attachmentId: "att-3", messageId: undefined }),
      file({ attachmentId: "att-4", type: "video", kind: "weird", size: "big", conversationTitle: "" }),
    ]);
    expect(parsed.items.map((item) => item.attachmentId)).toEqual(["att-1", "att-4"]);
    expect(parsed.items[1]).toMatchObject({ type: "other", kind: "input", size: null, conversationTitle: null });
    expect(parsed.nextCursor).toBeNull();
  });

  it("matches the Artifacts path and nothing that merely starts with the word", () => {
    expect(ARTIFACTS_PATH).toBe("/artifacts");
    expect(isArtifactsPath("/artifacts")).toBe(true);
    expect(isArtifactsPath("/artifacts/x")).toBe(true);
    expect(isArtifactsPath("/artifactsx")).toBe(false);
    expect(isArtifactsPath("/c/artifacts")).toBe(false);
  });
});

describe("the Artifacts page", () => {
  it("shows the grid by default: a type badge, the title and one meta line per card", async () => {
    api.listUserFiles.mockResolvedValue(
      page([file(), file({ attachmentId: "att-2", fileName: "notes.md", type: "text", kind: "input", title: null })]),
    );
    renderPage();

    const cards = await screen.findAllByTestId("artifact-item");
    expect(cards).toHaveLength(2);
    expect(api.listUserFiles).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ kind: null, type: null, q: null, cursor: null }),
    );
    expect(screen.getByRole("button", { name: "Grid view" })).toHaveAttribute("aria-pressed", "true");
    // The agent's title heads the card; the badge says the type.
    expect(within(cards[0]).getByRole("button", { name: "Q3 report" })).toBeInTheDocument();
    expect(within(cards[0]).getByText("PDF")).toBeInTheDocument();
    expect(cards[0].querySelector("p")?.textContent).toMatch(/^Made by agent · .+ · 2\.0 KB$/);
    expect(cards[0].querySelector("time")).toHaveAttribute("dateTime", "2026-11-17T10:00:00Z");
    expect(within(cards[1]).getByRole("button", { name: "notes.md" })).toBeInTheDocument();
    expect(cards[1].querySelector("p")?.textContent).toMatch(/^Attached · /);
    // No hero: the title is the page's only heading copy.
    expect(screen.getByRole("heading", { level: 1, name: "Artifacts" })).toBeInTheDocument();
    expect(screen.queryByText(/Your library/i)).toBeNull();
  });

  it("sends the origin and type filters to the bridge from one filter menu", async () => {
    api.listUserFiles.mockResolvedValue(page([file()]));
    renderPage();
    await screen.findAllByTestId("artifact-item");
    expect(screen.getByRole("button", { name: "Filter files" })).toBeInTheDocument();

    openFilterMenu();
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      "All",
      "Attached",
      "Made by agent",
      "All types",
      "Images",
      "Documents",
      "Sheets",
      "Slides",
      "PDFs",
      "Text",
      "Other",
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Made by agent" }));
    await waitFor(() => expect(lastParams()).toMatchObject({ kind: "output", type: null }));

    openFilterMenu();
    expect(await screen.findByRole("menuitemradio", { name: "Made by agent" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Images" }));
    await waitFor(() => expect(lastParams()).toMatchObject({ kind: "output", type: "image" }));
    // The trigger names the filters in use.
    expect(screen.getByRole("button", { name: "Filter: Made by agent, Images" })).toBeInTheDocument();

    openFilterMenu();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Attached" }));
    await waitFor(() => expect(lastParams()).toMatchObject({ kind: "input", type: "image" }));
  });

  it("clears both filters from the menu", async () => {
    api.listUserFiles.mockResolvedValue(page([file()]));
    renderPage();
    await screen.findAllByTestId("artifact-item");

    openFilterMenu();
    expect(screen.queryByRole("menuitem", { name: "Clear filters" })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Sheets" }));
    await waitFor(() => expect(lastParams()).toMatchObject({ type: "sheet" }));

    openFilterMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Clear filters" }));
    await waitFor(() => expect(lastParams()).toMatchObject({ kind: null, type: null }));
    expect(screen.getByRole("button", { name: "Filter files" })).toBeInTheDocument();
  });

  it("searches by name once typing pauses", async () => {
    api.listUserFiles.mockResolvedValue(page([file()]));
    renderPage();
    await screen.findAllByTestId("artifact-item");
    const callsBefore = api.listUserFiles.mock.calls.length;

    fireEvent.change(screen.getByLabelText("Search files"), { target: { value: "rep" } });
    fireEvent.change(screen.getByLabelText("Search files"), { target: { value: "report" } });

    await waitFor(() => expect(lastParams()).toMatchObject({ q: "report" }));
    // One request for the pause, not one per keystroke.
    expect(api.listUserFiles.mock.calls.length).toBe(callsBefore + 1);
  });

  it("loads the next page through the cursor", async () => {
    api.listUserFiles
      .mockResolvedValueOnce(page([file()], "cursor-2"))
      .mockResolvedValueOnce(page([file({ attachmentId: "att-2", fileName: "older.pdf" })]));
    renderPage();
    await screen.findAllByTestId("artifact-item");

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() => expect(screen.getAllByTestId("artifact-item")).toHaveLength(2));
    expect(lastParams()).toMatchObject({ cursor: "cursor-2" });
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("keeps a bounded number of rows in the DOM however many pages load (plan 45)", async () => {
    const files = Array.from({ length: 200 }, (_, i) =>
      file({ attachmentId: `att-${i}`, fileName: `file-${i}.pdf`, title: null }),
    );
    api.listUserFiles.mockResolvedValue(page(files));
    renderPage();

    const rows = await screen.findAllByTestId("artifact-item");
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.length).toBeLessThan(40);
    expect(screen.getByText("file-0.pdf")).toBeInTheDocument();
    expect(screen.queryByText("file-199.pdf")).toBeNull();
  });

  it("with no files at all, says where files come from and offers a new chat", async () => {
    api.listUserFiles.mockResolvedValue(page([]));
    const { onStartChat } = renderPage();

    const empty = await screen.findByTestId("artifacts-empty");
    expect(within(empty).getByText("No files yet")).toBeInTheDocument();
    fireEvent.click(within(empty).getByRole("button", { name: "New chat" }));
    expect(onStartChat).toHaveBeenCalled();
  });

  it("with filters that match nothing, offers to clear them", async () => {
    api.listUserFiles.mockResolvedValueOnce(page([file()])).mockResolvedValue(page([]));
    renderPage();
    await screen.findAllByTestId("artifact-item");

    openFilterMenu();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Attached" }));
    const empty = await screen.findByTestId("artifacts-empty");
    expect(within(empty).getByText("No files match.")).toBeInTheDocument();

    fireEvent.click(within(empty).getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(lastParams()).toMatchObject({ kind: null, type: null, q: null }));
    expect(screen.getByRole("button", { name: "Filter files" })).toBeInTheDocument();
  });

  it("shows the error with a retry when the list cannot load", async () => {
    api.listUserFiles.mockRejectedValueOnce(new Error("Bridge down")).mockResolvedValue(page([file()]));
    renderPage();

    expect(await screen.findByText("Bridge down")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findAllByTestId("artifact-item")).toHaveLength(1);
  });

  it("in the list, downloads with the file's own ids and opens its chat", async () => {
    api.listUserFiles.mockResolvedValue(page([file()]));
    api.downloadAttachment.mockResolvedValue(undefined);
    const { onOpenConversation } = renderPage();
    await screen.findAllByTestId("artifact-item");
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    const row = (await screen.findAllByTestId("artifact-item"))[0];

    // One meta line: origin · chat · age · size.
    expect(row.querySelector("p")?.textContent).toMatch(/^Made by agent·Quarterly numbers·.+·2\.0 KB$/);

    fireEvent.click(within(row).getByRole("button", { name: "Download report.pdf" }));
    await waitFor(() =>
      expect(api.downloadAttachment).toHaveBeenCalledWith({
        userId: "user-1",
        conversationId: "conv-1",
        messageId: "msg-1",
        blobId: "blob-1",
        filename: "report.pdf",
      }),
    );

    fireEvent.click(within(row).getByRole("button", { name: "Open chat Quarterly numbers" }));
    expect(onOpenConversation).toHaveBeenCalledWith("conv-1", "msg-1");
  });

  it("offers every action in one menu on a card", async () => {
    api.listUserFiles.mockResolvedValue(page([file()]));
    api.downloadAttachment.mockResolvedValue(undefined);
    const { onOpenConversation } = renderPage();
    await screen.findAllByTestId("artifact-item");

    // A finger: the menu opens on the tap's click (useTouchMenuTrigger).
    const trigger = screen.getByRole("button", { name: "Actions for report.pdf" });
    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    fireEvent.click(trigger, { detail: 1 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Download" }));
    await waitFor(() => expect(api.downloadAttachment).toHaveBeenCalledTimes(1));

    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    fireEvent.click(trigger, { detail: 1 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in chat" }));
    // At the file's own message.
    expect(onOpenConversation).toHaveBeenCalledWith("conv-1", "msg-1");
  });

  it("previews a generated .md on click, and opens it in its canvas only from the menu", async () => {
    api.listUserFiles.mockResolvedValue(
      page([
        file({ attachmentId: "a-md", fileName: "brief.md", mime: "text/markdown", type: "text", conversationId: "conv-9", title: null }),
        file({
          attachmentId: "a-nested",
          fileName: "plan.md",
          mime: "text/markdown",
          type: "text",
          title: null,
          source_path: "/conversation/output/drafts/plan.md",
        }),
        file({ attachmentId: "a-in", fileName: "notes.md", mime: "text/markdown", type: "text", kind: "input", title: null }),
      ]),
    );
    const { onOpenCanvas } = renderPage();
    await screen.findAllByTestId("artifact-item");

    // A click only previews, even a canvas document: the card never leaves the page.
    fireEvent.click(screen.getByRole("button", { name: "brief.md" }));
    expect(onOpenCanvas).not.toHaveBeenCalled();

    // The canvas is the menu's; the presented path wins over the name.
    const openMenu = (name: string) => {
      const trigger = screen.getByRole("button", { name: `Actions for ${name}` });
      fireEvent.pointerDown(trigger, { pointerType: "touch" });
      fireEvent.click(trigger, { detail: 1 });
    };
    openMenu("brief.md");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in canvas" }));
    expect(onOpenCanvas).toHaveBeenLastCalledWith("conv-9", "/conversation/output/brief.md");
    openMenu("plan.md");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in canvas" }));
    expect(onOpenCanvas).toHaveBeenLastCalledWith("conv-1", "/conversation/output/drafts/plan.md");
    // An upload is never a canvas document.
    openMenu("notes.md");
    await screen.findByRole("menuitem", { name: "Preview" });
    expect(screen.queryByRole("menuitem", { name: "Open in canvas" })).toBeNull();
    expect(onOpenCanvas).toHaveBeenCalledTimes(2);
  });

  it("opens a document in the preview panel, against the file's own conversation", async () => {
    // A markdown upload, not a PDF: the PDF renderer draws with pdf.js on
    // canvases, which the test DOM does not have (attachment-preview.test.tsx
    // covers it with pdf.js mocked).
    api.listUserFiles.mockResolvedValue(
      page([file({ fileName: "brief.md", mime: "text/markdown", type: "text", kind: "input", conversationId: "conv-9" })]),
    );
    api.fetchAttachmentPreviewBlob.mockResolvedValue(new Blob(["# The brief"], { type: "text/markdown" }));
    renderPage();
    await screen.findAllByTestId("artifact-item");

    fireEvent.click(screen.getByRole("button", { name: "Q3 report" }));

    await waitFor(() =>
      expect(api.fetchAttachmentPreviewBlob).toHaveBeenCalledWith({
        userId: "user-1",
        conversationId: "conv-9",
        messageId: "msg-1",
        blobId: "blob-1",
      }),
    );
    expect(await screen.findByRole("button", { name: "Close preview" })).toBeInTheDocument();
    expect(await screen.findByText("The brief")).toBeInTheDocument();
  });

  it("opens an image in the lightbox through the download route", async () => {
    api.listUserFiles.mockResolvedValue(page([image()]));
    api.fetchAttachmentBlob.mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    renderPage();
    await screen.findAllByTestId("artifact-item");

    fireEvent.click(screen.getByRole("button", { name: "Revenue chart" }));

    await waitFor(() =>
      expect(api.fetchAttachmentBlob).toHaveBeenCalledWith({
        userId: "user-1",
        conversationId: "conv-1",
        messageId: "msg-1",
        blobId: "blob-img",
      }),
    );
    expect(api.fetchAttachmentPreviewBlob).not.toHaveBeenCalled();
    await waitFor(() => expect(document.querySelector('img[src="blob:preview"]')).not.toBeNull());
  });

  it("puts files under date headings", async () => {
    const now = new Date();
    const longAgo = new Date(now.getFullYear(), now.getMonth() - 3, 15, 12);
    api.listUserFiles.mockResolvedValue(
      page([
        file({ createdAt: now.toISOString() }),
        file({ attachmentId: "att-2", fileName: "old.pdf", title: null, createdAt: longAgo.toISOString() }),
      ]),
    );
    renderPage();
    await screen.findAllByTestId("artifact-item");

    expect(screen.getByRole("heading", { name: "Today" })).toBeInTheDocument();
    const month = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(longAgo);
    expect(screen.getByRole("heading", { name: month })).toBeInTheDocument();
  });

  it("switches to the list layout, remembers it, and keeps every action", async () => {
    api.listUserFiles.mockResolvedValue(page([file()]));
    renderPage();
    await screen.findAllByTestId("artifact-item");

    fireEvent.click(screen.getByRole("button", { name: "List view" }));

    expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute("aria-pressed", "true");
    expect(window.localStorage.getItem("mx_artifacts_view")).toBe("list");
    expect(await screen.findAllByTestId("artifact-item")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Open report.pdf" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download report.pdf" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for report.pdf" })).toBeInTheDocument();
  });

  it("focuses the search on '/', and Escape clears it", async () => {
    api.listUserFiles.mockResolvedValue(page([file()]));
    renderPage();
    await screen.findAllByTestId("artifact-item");
    const search = screen.getByLabelText("Search files");

    fireEvent.keyDown(document.body, { key: "/" });
    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: "report" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
  });
});

describe("image thumbnails", () => {
  it("fetches an image's thumbnail only once its card nears the viewport, then shows it", async () => {
    api.listUserFiles.mockResolvedValue(
      page([image(), file({ fileName: "bundle.zip", mime: "application/zip", type: "other" })]),
    );
    api.fetchAttachmentThumbnail.mockResolvedValue(new Blob(["webp"], { type: "image/webp" }));
    URL.createObjectURL = vi.fn(() => "blob:thumb-1");
    renderPage();
    const cards = await screen.findAllByTestId("artifact-item");

    // A quiet placeholder with a fixed 16:10 box until then; nothing fetched.
    const box = cards[0].querySelector("[data-thumbnail-state]") as HTMLElement;
    expect(box).toHaveAttribute("data-thumbnail-state", "loading");
    expect(box.closest(".aspect-\\[16\\/10\\]")).not.toBeNull();
    expect(box.querySelector(".loading-skeleton")).not.toBeNull();
    expect(api.fetchAttachmentThumbnail).not.toHaveBeenCalled();
    // Only the image has a thumbnail; the zip shows its type preview.
    expect(cards[1].querySelector("[data-thumbnail-state]")).toBeNull();
    // It loads ahead of the scroll box's edge, not on it.
    expect(thumbnailObservers()[0].options?.rootMargin).toBe("320px 0px");

    intersectThumbnails();

    await waitFor(() => expect(box).toHaveAttribute("data-thumbnail-state", "ready"));
    // The thumbnail route at the grid card's size, never the whole file.
    expect(api.fetchAttachmentThumbnail).toHaveBeenCalledTimes(1);
    expect(api.fetchAttachmentThumbnail).toHaveBeenCalledWith("user-1", "img-1", 480);
    expect(api.fetchAttachmentBlob).not.toHaveBeenCalled();
    expect(box.querySelector('img[src="blob:thumb-1"]')).not.toBeNull();
    // The object URL only ever carries an image type.
    const blob = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob;
    expect(blob.type).toBe("image/webp");
  });

  it("opens the full file in the lightbox even when its thumbnail loaded, and revokes both on leave", async () => {
    api.listUserFiles.mockResolvedValue(page([image()]));
    api.fetchAttachmentThumbnail.mockResolvedValue(new Blob(["webp"], { type: "image/webp" }));
    api.fetchAttachmentBlob.mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    URL.createObjectURL = vi.fn().mockReturnValueOnce("blob:thumb-1").mockReturnValue("blob:full-1");
    const { unmount } = renderPage();
    await screen.findAllByTestId("artifact-item");
    intersectThumbnails();
    await waitFor(() => expect(document.querySelector('img[src="blob:thumb-1"]')).not.toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Revenue chart" }));
    // The small WebP would look soft: the lightbox downloads the whole image.
    await waitFor(() => expect(document.querySelector('img[src="blob:full-1"]')).not.toBeNull());
    expect(api.fetchAttachmentBlob).toHaveBeenCalledTimes(1);
    expect(api.fetchAttachmentBlob).toHaveBeenCalledWith({
      userId: "user-1",
      conversationId: "conv-1",
      messageId: "msg-1",
      blobId: "blob-img",
    });
    const full = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[1][0] as Blob;
    expect(full.type).toBe("image/png");

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:thumb-1");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:full-1");
  });

  it("shows the list row's 48×36 thumbnail the same lazy way", async () => {
    window.localStorage.setItem("mx_artifacts_view", "list");
    api.listUserFiles.mockResolvedValue(page([image()]));
    api.fetchAttachmentThumbnail.mockResolvedValue(new Blob(["webp"], { type: "image/webp" }));
    URL.createObjectURL = vi.fn(() => "blob:thumb-row");
    renderPage();
    const row = (await screen.findAllByTestId("artifact-item"))[0];

    expect(row.querySelector(".h-9.w-12 [data-thumbnail-state]")).not.toBeNull();
    expect(api.fetchAttachmentThumbnail).not.toHaveBeenCalled();
    intersectThumbnails();
    await waitFor(() => expect(row.querySelector('img[src="blob:thumb-row"]')).not.toBeNull());
    // The row asks for its own, smaller size.
    expect(api.fetchAttachmentThumbnail).toHaveBeenCalledWith("user-1", "img-1", 96);
  });

  it("falls back to the type preview when the route refuses an image, never skips a big one, and keeps SVGs on their icon", async () => {
    api.listUserFiles.mockResolvedValue(
      page([
        image(),
        image({ attachmentId: "img-big", title: "Poster", size: 50 * 1024 * 1024 }),
        image({ attachmentId: "img-svg", title: "Logo", fileName: "logo.svg", mime: "image/svg+xml" }),
      ]),
    );
    // A 415 / 413 / 404 from the thumbnail route is a failure like any other.
    api.fetchAttachmentThumbnail.mockRejectedValue(new Error("Unsupported Media Type"));
    renderPage();
    const cards = await screen.findAllByTestId("artifact-item");
    // The server bounds the work now: a 50 MB image still gets a thumbnail box.
    expect(cards[1].querySelector("[data-thumbnail-state]")).not.toBeNull();
    // The route never rasterises an SVG, so it is never asked.
    expect(cards[2].querySelector("[data-thumbnail-state]")).toBeNull();

    intersectThumbnails();
    await waitFor(() =>
      expect(cards[0].querySelector("[data-thumbnail-state]")).toHaveAttribute("data-thumbnail-state", "failed"),
    );
    expect(cards[0].querySelector("img")).toBeNull();
    expect(api.fetchAttachmentThumbnail).toHaveBeenCalledTimes(2);
    expect(api.fetchAttachmentBlob).not.toHaveBeenCalled();
  });
});

describe("the page snippet", () => {
  it("takes the opening heading and strips Markdown from the body", () => {
    const snippet = pageSnippet(
      [
        "---",
        "title: hidden",
        "---",
        "",
        "# Agent **Self-Improvement** Brief",
        "",
        "> A *short* summary with `code` and a [link](https://example.com).",
        "- first point",
        "1. second point",
        "- [x] done item",
        "***",
        "```python",
        "print('x')",
        "```",
        "![chart](chart.png) under __strong__ text",
        "snake_case_name stays",
      ].join("\r\n"),
    );
    expect(snippet.heading).toBe("Agent Self-Improvement Brief");
    expect(snippet.lines).toEqual([
      "A short summary with code and a link.",
      "first point",
      "second point",
      "done item",
      "print('x')",
      "chart under strong text",
      "snake_case_name stays",
    ]);
  });

  it("has no heading when the file opens with prose, and shows at most eight lines", () => {
    const snippet = pageSnippet(Array.from({ length: 20 }, (_, i) => `Line ${i}`).join("\n"));
    expect(snippet.heading).toBeNull();
    expect(snippet.lines).toHaveLength(8);
    expect(snippet.lines[0]).toBe("Line 0");
    // A later heading is body text, not the page's title.
    expect(pageSnippet("Intro\n## Later").lines).toEqual(["Intro", "Later"]);
  });

  it("keeps code and data lines as written, and drops a byte slice's cut character", () => {
    const snippet = pageSnippet('{\n  "# not": "a heading",\n\n  "n": 1\n}�', { raw: true });
    expect(snippet).toEqual({ heading: null, lines: ["{", '  "# not": "a heading",', '  "n": 1', "}"] });
    expect(stripMarkdownLine("### **Bold** `tick`")).toBe("Bold tick");
  });
});

describe("text page snippets", () => {
  const markdown = (over: Record<string, unknown> = {}) =>
    file({
      attachmentId: "md-1",
      blobId: "blob-md",
      fileName: "brief.md",
      mime: "text/markdown",
      type: "text",
      title: "Weekly brief",
      size: 900,
      ...over,
    });

  it("shows a text file's first lines as a page once its card nears the viewport", async () => {
    api.listUserFiles.mockResolvedValue(
      page([markdown(), file({ fileName: "bundle.zip", mime: "application/zip", type: "other" })]),
    );
    // The bridge sends only the head (2 KB), already cut at a UTF-8 boundary.
    api.fetchAttachmentTextHead.mockResolvedValue(
      "# Weekly **status**\n\nShipped the [new page](x).\n- Fixed the cache\n" + "x".repeat(1900),
    );
    renderPage();
    const cards = await screen.findAllByTestId("artifact-item");

    const box = cards[0].querySelector("[data-snippet]") as HTMLElement;
    expect(box).toHaveAttribute("data-thumbnail-state", "loading");
    expect(box.querySelector(".loading-skeleton")).not.toBeNull();
    expect(api.fetchAttachmentTextHead).not.toHaveBeenCalled();
    // A file with no preview keeps its icon tile.
    expect(cards[1].querySelector("[data-snippet]")).toBeNull();

    intersectThumbnails();

    await waitFor(() => expect(box).toHaveAttribute("data-thumbnail-state", "ready"));
    expect(api.fetchAttachmentTextHead).toHaveBeenCalledWith("user-1", "md-1");
    expect(api.fetchAttachmentBlob).not.toHaveBeenCalled();
    const heading = within(box).getByText("Weekly status");
    expect(heading).toHaveClass("font-semibold");
    expect(within(box).getByText("Shipped the new page.")).toBeInTheDocument();
    expect(within(box).getByText("Fixed the cache")).toBeInTheDocument();
    // A string, not an object URL.
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("draws a PDF's and a Word file's first page, a deck's first slide, and a workbook as a grid", async () => {
    api.listUserFiles.mockResolvedValue(
      page([
        file(),
        file({ attachmentId: "d-1", fileName: "brief.docx", type: "doc", mime: "application/octet-stream" }),
        file({ attachmentId: "p-1", fileName: "deck.pptx", type: "slides", mime: "application/octet-stream" }),
        file({ attachmentId: "x-1", fileName: "budget.xlsx", type: "sheet", mime: "application/octet-stream" }),
        file({ attachmentId: "l-1", fileName: "legacy.xls", type: "sheet", mime: "application/vnd.ms-excel" }),
      ]),
    );
    api.fetchAttachmentThumbnail.mockResolvedValue(new Blob(["webp"], { type: "image/webp" }));
    api.fetchAttachmentGrid.mockResolvedValue({ rows: [["Region", "Q1"], ["North", "1,200"]] });
    URL.createObjectURL = vi.fn(() => "blob:page");
    renderPage();
    const cards = await screen.findAllByTestId("artifact-item");
    intersectThumbnails();

    await waitFor(() => expect(api.fetchAttachmentThumbnail).toHaveBeenCalledTimes(3));
    expect(api.fetchAttachmentThumbnail.mock.calls.map(([, id, width]) => [id, width])).toEqual([
      ["att-1", 480],
      ["d-1", 480],
      ["p-1", 480],
    ]);
    // A page shows from its top on an inset sheet; a slide floats whole.
    await waitFor(() => expect(cards[0].querySelector("img.object-top")).not.toBeNull());
    expect(cards[2].querySelector("img.max-w-full")).not.toBeNull();
    // The workbook is drawn as a spreadsheet, never fetched as a picture.
    await waitFor(() => expect(within(cards[3]).getByText("North")).toBeInTheDocument());
    expect(api.fetchAttachmentGrid).toHaveBeenCalledWith("user-1", "x-1");
    expect(within(cards[3]).getByText("1,200")).toHaveClass("text-right");
    // An .xls has no cheap safe reader: its icon tile.
    expect(cards[4].querySelector("[data-thumbnail-state]")).toBeNull();
    expect(api.fetchAttachmentBlob).not.toHaveBeenCalled();
  });

  it("snippets a big text file too, keeps sheets and slides off the snippet, and none in the list", async () => {
    api.listUserFiles.mockResolvedValue(
      page([
        markdown({ attachmentId: "md-big", size: 3 * 1024 * 1024 }),
        file({ attachmentId: "x-1", fileName: "budget.xlsx", type: "sheet", mime: "application/octet-stream" }),
        file({ attachmentId: "p-1", fileName: "deck.pptx", type: "slides", mime: "application/octet-stream" }),
        file({ attachmentId: "c-1", fileName: "rows.csv", type: "sheet", mime: "text/csv" }),
      ]),
    );
    renderPage();
    const cards = await screen.findAllByTestId("artifact-item");
    // Only its head is ever fetched, so a 3 MB Markdown file still shows its page.
    expect(cards.map((card) => card.querySelector("[data-snippet]") !== null)).toEqual([true, false, false, true]);

    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await screen.findByRole("button", { name: "Open rows.csv" });
    expect(document.querySelector("[data-snippet]")).toBeNull();
  });

  it("falls back to the icon tile when the text cannot load", async () => {
    api.listUserFiles.mockResolvedValue(page([markdown()]));
    api.fetchAttachmentTextHead.mockRejectedValue(new Error("gone"));
    renderPage();
    const card = (await screen.findAllByTestId("artifact-item"))[0];

    intersectThumbnails();
    await waitFor(() =>
      expect(card.querySelector("[data-snippet]")).toHaveAttribute("data-thumbnail-state", "failed"),
    );
    expect(card.querySelector(".loading-skeleton")).toBeNull();
  });
});

describe("the thumbnail store", () => {
  const userFile = (i: number): ThumbnailFile => ({ attachmentId: `img-${i}`, name: `img-${i}.png`, mime: "image/png" });

  function deferredFetchers() {
    const pending = new Map<string, (blob: Blob) => void>();
    const image = vi.fn(
      (f: ThumbnailFile, width: number) =>
        new Promise<Blob>((resolve) => pending.set(`${f.attachmentId}@${width}`, resolve)),
    );
    const text = vi.fn((_f: ThumbnailFile) => Promise.resolve(""));
    const grid = vi.fn((_f: ThumbnailFile) => Promise.resolve({ rows: [] }));
    return { fetchers: { image, text, grid }, image, pending };
  }

  it("runs at most three fetches at once and drops what nobody waits for", async () => {
    const { fetchers, image: fetcher, pending } = deferredFetchers();
    let n = 0;
    URL.createObjectURL = vi.fn(() => `blob:${++n}`);
    const store = new ThumbnailStore(fetchers);
    const releases = Array.from({ length: 6 }, (_, i) => store.load(userFile(i), "image", 480));

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(store.inFlight).toBe(3);
    // The card for img-4 scrolled away before its turn: it is never fetched.
    releases[4]();

    pending.get("img-0@480")?.(new Blob(["a"]));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
    expect(fetcher.mock.calls.map(([f]) => f.attachmentId)).toEqual(["img-0", "img-1", "img-2", "img-3"]);
    expect(store.peek("img-0", 480)).toBe("blob:1");

    pending.get("img-1@480")?.(new Blob(["b"]));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(5));
    expect(fetcher.mock.calls.at(-1)?.[0].attachmentId).toBe("img-5");
    expect(store.inFlight).toBeLessThanOrEqual(3);
  });

  it("reuses a loaded URL, never fetches twice, and revokes everything on close", async () => {
    const { fetchers, image: fetcher, pending } = deferredFetchers();
    URL.createObjectURL = vi.fn(() => "blob:only");
    const store = new ThumbnailStore(fetchers);
    store.load(userFile(1), "image", 480);
    store.load(userFile(1), "image", 480);
    expect(fetcher).toHaveBeenCalledTimes(1);

    pending.get("img-1@480")?.(new Blob(["a"]));
    await waitFor(() => expect(store.peek("img-1", 480)).toBe("blob:only"));
    store.load(userFile(1), "image", 480);
    expect(fetcher).toHaveBeenCalledTimes(1);

    store.close();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:only");
    expect(store.peek("img-1", 480)).toBeUndefined();
  });

  it("keeps one picture per size: the card's and the row's are fetched apart", async () => {
    const { fetchers, image: fetcher, pending } = deferredFetchers();
    let n = 0;
    URL.createObjectURL = vi.fn(() => `blob:size-${++n}`);
    const store = new ThumbnailStore(fetchers);
    store.load(userFile(1), "image", 480);
    store.load(userFile(1), "image", 96);

    expect(fetcher.mock.calls.map(([, width]) => width)).toEqual([480, 96]);
    pending.get("img-1@480")?.(new Blob(["big"]));
    await waitFor(() => expect(store.peek("img-1", 480)).toBe("blob:size-1"));
    expect(store.peek("img-1", 96)).toBeUndefined();
    pending.get("img-1@96")?.(new Blob(["small"]));
    await waitFor(() => expect(store.peek("img-1", 96)).toBe("blob:size-2"));
  });

  it("keeps a text head as the string the route sent, and remembers a failure", async () => {
    const image = vi.fn(() => Promise.reject(new Error("415")));
    const text = vi.fn(() => Promise.resolve("# Head"));
    const grid = vi.fn(() => Promise.resolve({ rows: [["a"]] }));
    const store = new ThumbnailStore({ image, text, grid });
    store.load(userFile(1), "text", 0);
    store.load(userFile(2), "image", 480);

    await waitFor(() => expect(store.peekText("img-1")).toBe("# Head"));
    await waitFor(() => expect(store.hasFailed("img-2", "image", 480)).toBe(true));
    store.load(userFile(2), "image", 480);
    expect(image).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("drops a fetch that lands after close instead of leaking its URL", async () => {
    const { fetchers, pending } = deferredFetchers();
    URL.createObjectURL = vi.fn(() => "blob:late");
    const store = new ThumbnailStore(fetchers);
    store.load(userFile(1), "image", 480);
    store.close();

    pending.get("img-1@480")?.(new Blob(["a"]));
    await waitFor(() => expect(store.inFlight).toBe(0));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

describe("dates on the Artifacts page", () => {
  const now = new Date(2026, 10, 23, 15, 0);

  it("groups files the way the sidebar does", () => {
    expect(dateGroupLabel(new Date(2026, 10, 23, 9).toISOString(), now)).toBe("Today");
    expect(dateGroupLabel(new Date(2026, 10, 22, 23).toISOString(), now)).toBe("Yesterday");
    expect(dateGroupLabel(new Date(2026, 10, 19).toISOString(), now)).toBe("Previous 7 days");
    expect(dateGroupLabel(new Date(2026, 10, 2).toISOString(), now)).toBe("Previous 30 days");
    expect(dateGroupLabel(new Date(2026, 6, 4).toISOString(), now)).toBe(
      new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(new Date(2026, 6, 4)),
    );
    expect(dateGroupLabel("not a date", now)).toBe("Earlier");
  });

  it("says a file's age in words for a week, then its date", () => {
    const at = now.getTime();
    expect(formatFileAge(new Date(at - 20_000).toISOString(), at)).toBe("Just now");
    expect(formatFileAge(new Date(at - 5 * 60_000).toISOString(), at)).toMatch(/5/);
    expect(formatFileAge(new Date(at - 3 * 86_400_000).toISOString(), at)).toMatch(/3/);
    expect(formatFileAge(new Date(at - 20 * 86_400_000).toISOString(), at)).toMatch(/2026/);
    expect(formatFileAge("nope", at)).toBe("");
  });
});
