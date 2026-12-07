/**
 * File previews: one object URL per picture and size (an image, or a PDF /
 * Word / PowerPoint file's first page), the head of a text file (its page
 * snippet), or a workbook's corner (its grid), fetched a few at a time from the
 * bridge's thumbnail route, kept for as long as the view that owns the store
 * is open. Two owners today: the Artifacts page (its cards and rows) and the
 * chat (its artifact tiles, one store per chat body).
 *
 * Why a store outside React: the Artifacts list is virtualized, so a card
 * unmounts as it scrolls away and mounts again on the way back, and a chat
 * re-renders its answers as they stream. The preview must outlive the tile
 * (no second fetch), and the number of fetches in flight must be bounded
 * across every tile at once (a fast scroll through a page of photos would
 * otherwise start dozens). The view owns one store; tiles read it through
 * `useLazyThumbnail` (`useSyncExternalStore`).
 *
 * - `load` queues a file (as an image at a width, or as text) and returns its
 *   release; a file whose card left before its turn came is dropped from the
 *   queue, never fetched.
 * - An image is cached per width: the grid's card and the list's row ask for
 *   different sizes, and each gets the one it asked for.
 * - At most `limit` fetches run; the queue is first come, first served,
 *   which is scroll order.
 * - A failure (the route refusing an SVG, a file too large, a network error)
 *   is remembered, so the card keeps its icon tile and is not retried on
 *   every scroll past it.
 * - Text is kept as the string the route sent (already cut to 2 KB by the
 *   bridge), a grid as its validated rows: no object URL, nothing to revoke.
 * - `close` (the page unmounting) revokes every URL; a fetch that finishes
 *   after it is dropped rather than leak a URL nobody will revoke. `open`
 *   re-arms it, for React's StrictMode remount.
 *
 * These are previews only: the lightbox fetches the full file itself, never
 * one of these URLs (it would show the small picture).
 */
import { THUMBNAIL_MAX_PARALLEL, THUMBNAIL_MIME } from "@/shared/lib/consts";
import type { SheetGrid, ThumbnailFetchers, ThumbnailFile, ThumbnailMode } from "@/shared/lib/types";

type Job = { file: ThumbnailFile; mode: ThumbnailMode; width: number; wanted: number; started: boolean };

const NOOP = () => {};

/** One cache entry per file and preview: `<id>@<width>` for a picture, `<id>#text` / `<id>#grid` otherwise. */
function previewKey(attachmentId: string, mode: ThumbnailMode, width: number): string {
  return mode === "image" ? `${attachmentId}@${width}` : `${attachmentId}#${mode}`;
}

export class ThumbnailStore {
  private readonly urls = new Map<string, string>();
  private readonly snippets = new Map<string, string>();
  private readonly grids = new Map<string, SheetGrid>();
  private readonly failed = new Set<string>();
  private readonly jobs = new Map<string, Job>();
  private queue: string[] = [];
  private active = 0;
  private closed = false;
  private readonly listeners = new Set<() => void>();

  /**
   * @param scrollRoot A selector for the owner's scroll box: a tile starts
   *   loading as it nears THAT box's edge (`useLazyThumbnail`), not the
   *   window's. Null: the viewport.
   */
  constructor(
    private readonly fetchers: ThumbnailFetchers,
    private readonly limit: number = THUMBNAIL_MAX_PARALLEL,
    readonly scrollRoot: string | null = null,
  ) {}

  /** For `useSyncExternalStore`: called whenever any preview lands or fails. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The image's object URL at `width`, once it has loaded. */
  peek = (attachmentId: string, width: number): string | undefined =>
    this.urls.get(previewKey(attachmentId, "image", width));

  /** The head of a text attachment (at most 2 KB, decoded), once it has loaded. */
  peekText = (attachmentId: string): string | undefined =>
    this.snippets.get(previewKey(attachmentId, "text", 0));

  /** A workbook's corner, once it has loaded. */
  peekGrid = (attachmentId: string): SheetGrid | undefined => this.grids.get(previewKey(attachmentId, "grid", 0));

  /** Whether this preview (the picture at `width`, or the text / grid; `width` is ignored for those) failed. */
  hasFailed = (attachmentId: string, mode: ThumbnailMode, width: number): boolean =>
    this.failed.has(previewKey(attachmentId, mode, width));

  /** Fetches in flight right now (for tests and the parallel bound). */
  get inFlight(): number {
    return this.active;
  }

  /**
   * Ask for a file's preview — a picture at `width`, or its text or grid
   * (`width` ignored). Returns the
   * release: call it when the card no longer wants it (unmounted). A request
   * already running is let finish — its result is cached for the card's return.
   */
  load(file: ThumbnailFile, mode: ThumbnailMode, width: number): () => void {
    const key = previewKey(file.attachmentId, mode, width);
    if (this.urls.has(key) || this.snippets.has(key) || this.grids.has(key) || this.failed.has(key)) return NOOP;
    let job = this.jobs.get(key);
    if (!job) {
      job = { file, mode, width, wanted: 0, started: false };
      this.jobs.set(key, job);
      this.queue.push(key);
    }
    job.wanted += 1;
    const claimed = job;
    this.pump();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      claimed.wanted -= 1;
      if (!claimed.started && claimed.wanted === 0 && this.jobs.get(key) === claimed) {
        this.jobs.delete(key);
        this.queue = this.queue.filter((queued) => queued !== key);
      }
    };
  }

  /** The page is (back) on screen: the store takes requests again. */
  open(): void {
    this.closed = false;
    this.pump();
  }

  /** The page is gone: every URL is revoked and nothing waiting is fetched. */
  close(): void {
    this.closed = true;
    this.urls.forEach((url) => URL.revokeObjectURL(url));
    this.urls.clear();
    this.snippets.clear();
    this.grids.clear();
    this.failed.clear();
    this.jobs.clear();
    this.queue = [];
  }

  private pump(): void {
    while (!this.closed && this.active < this.limit && this.queue.length > 0) {
      const key = this.queue.shift() as string;
      const job = this.jobs.get(key);
      if (!job) continue;
      job.started = true;
      this.active += 1;
      void this.run(key, job);
    }
  }

  private async run(key: string, job: Job): Promise<void> {
    try {
      if (job.mode === "text") {
        const head = await this.fetchers.text(job.file);
        if (!this.closed) this.snippets.set(key, head);
      } else if (job.mode === "grid") {
        const grid = await this.fetchers.grid(job.file);
        if (!this.closed) this.grids.set(key, grid);
      } else {
        const bytes = await this.fetchers.image(job.file, job.width);
        // A fixed image type: the URL's bytes can never render as a page.
        if (!this.closed) this.urls.set(key, URL.createObjectURL(new Blob([bytes], { type: THUMBNAIL_MIME })));
      }
    } catch {
      // The card shows its type preview instead: the route refuses what it
      // cannot thumbnail (415 / 413 / 404), and the full file is still one
      // click away in the preview.
      if (!this.closed) this.failed.add(key);
    } finally {
      this.active -= 1;
      if (this.jobs.get(key) === job) this.jobs.delete(key);
      this.listeners.forEach((listener) => listener());
      this.pump();
    }
  }
}
