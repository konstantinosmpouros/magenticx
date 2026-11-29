/**
 * The Artifacts page's card previews: one object URL per image attachment,
 * or the decoded head of a text file (its page snippet), fetched a few at a
 * time, kept for as long as the page is open.
 *
 * Why a store outside React: the list is virtualized, so a card unmounts as
 * it scrolls away and mounts again on the way back. The bytes must outlive
 * the card (no second download), and the number of downloads in flight must
 * be bounded across every card at once (a fast scroll through a page of
 * photos would otherwise start dozens). The page owns one store; cards read
 * it through `useLazyThumbnail` (`useSyncExternalStore`).
 *
 * - `load` queues a file (as an image, or as text) and returns its release; a file whose card left
 *   before its turn came is dropped from the queue, never fetched.
 * - At most `limit` fetches run; the queue is first come, first served,
 *   which is scroll order.
 * - A failure is remembered, so a broken image is not retried on every
 *   scroll past it.
 * - Text keeps only its first `SNIPPET_READ_BYTES`, as a string: no object
 *   URL, nothing to revoke.
 * - `close` (the page unmounting) revokes every URL; a fetch that finishes
 *   after it is dropped rather than leak a URL nobody will revoke. `open`
 *   re-arms it, for React's StrictMode remount.
 */
import { SNIPPET_READ_BYTES, THUMBNAIL_MAX_PARALLEL } from "@/shared/lib/consts";
import type { ThumbnailFetcher, ThumbnailMode, UserFile } from "@/shared/lib/types";
import { imageMimeType } from "@/features/artifacts/lib/fileView";

type Job = { file: UserFile; mode: ThumbnailMode; wanted: number; started: boolean };

const NOOP = () => {};

export class ThumbnailStore {
  private readonly urls = new Map<string, string>();
  private readonly snippets = new Map<string, string>();
  private readonly failed = new Set<string>();
  private readonly jobs = new Map<string, Job>();
  private queue: string[] = [];
  private active = 0;
  private closed = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly fetchBytes: ThumbnailFetcher,
    private readonly limit: number = THUMBNAIL_MAX_PARALLEL,
  ) {}

  /** For `useSyncExternalStore`: called whenever any thumbnail lands or fails. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The attachment's object URL, once it has loaded. */
  peek = (attachmentId: string): string | undefined => this.urls.get(attachmentId);

  /** The head of a text attachment (decoded, at most `SNIPPET_READ_BYTES`), once it has loaded. */
  peekText = (attachmentId: string): string | undefined => this.snippets.get(attachmentId);

  hasFailed = (attachmentId: string): boolean => this.failed.has(attachmentId);

  /** Fetches in flight right now (for tests and the parallel bound). */
  get inFlight(): number {
    return this.active;
  }

  /**
   * Ask for a file's thumbnail. Returns the release: call it when the card no
   * longer wants it (unmounted). A request already running is let finish —
   * its bytes are cached for the card's return.
   */
  load(file: UserFile, mode: ThumbnailMode = "image"): () => void {
    const id = file.attachmentId;
    if (this.urls.has(id) || this.snippets.has(id) || this.failed.has(id)) return NOOP;
    let job = this.jobs.get(id);
    if (!job) {
      job = { file, mode, wanted: 0, started: false };
      this.jobs.set(id, job);
      this.queue.push(id);
    }
    job.wanted += 1;
    const claimed = job;
    this.pump();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      claimed.wanted -= 1;
      if (!claimed.started && claimed.wanted === 0 && this.jobs.get(id) === claimed) {
        this.jobs.delete(id);
        this.queue = this.queue.filter((queued) => queued !== id);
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
    this.failed.clear();
    this.jobs.clear();
    this.queue = [];
  }

  private pump(): void {
    while (!this.closed && this.active < this.limit && this.queue.length > 0) {
      const id = this.queue.shift() as string;
      const job = this.jobs.get(id);
      if (!job) continue;
      job.started = true;
      this.active += 1;
      void this.run(id, job);
    }
  }

  private async run(id: string, job: Job): Promise<void> {
    try {
      const bytes = await this.fetchBytes(job.file);
      if (job.mode === "text") {
        const head = await bytes.slice(0, SNIPPET_READ_BYTES).text();
        if (!this.closed) this.snippets.set(id, head);
      } else if (!this.closed) {
        this.urls.set(id, URL.createObjectURL(new Blob([bytes], { type: imageMimeType(job.file) })));
      }
    } catch {
      // The card shows its type preview instead; the error itself is the
      // download route's (it already reached the user if they open the file).
      if (!this.closed) this.failed.add(id);
    } finally {
      this.active -= 1;
      if (this.jobs.get(id) === job) this.jobs.delete(id);
      this.listeners.forEach((listener) => listener());
      this.pump();
    }
  }
}
