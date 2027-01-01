/**
 * Contracts of live pages: a page the agent made in the conversation (its own
 * html, css and js beside the user's uploads, which it points to where they
 * are). What a version holds comes with the card event (`PAGE_READY`); the
 * address it opens at is asked for separately and expires.
 */
import type { LivePageAddress, PageAskRef } from "../schemas";

export type {
  LivePageAddress,
  LivePageElement,
  LivePageError,
  LivePagePicked,
  LivePagePlace,
  PageAskRef,
} from "../schemas";

/** What a file of a page is. */
export type LivePageFileKind =
  | "page"
  | "style"
  | "script"
  | "image"
  | "video"
  | "audio"
  | "sheet"
  | "document"
  | "other";

/** One file, by its path in the page's tree (`output/naxos/index.html`, `input/IMG_01.jpg`). */
export type LivePageFile = { path: string; size: number; kind: LivePageFileKind };

/** One stored version of a page. A page changed later is a new version of the same folder. */
export type LivePageVersion = {
  versionId: string;
  version: number;
  folder: string;
  title: string;
  /** What the agent wrote. */
  files: LivePageFile[];
  /** The user's uploads the page shows. */
  inputs: LivePageFile[];
  totalBytes: number;
};

/** Which conversation's page an address or a download is for. */
export type LivePageTarget = { userId: string; conversationId: string; versionId: string };

/** The address of one version as the browser holds it: in memory only. */
export type LivePageAddressState = {
  address: LivePageAddress | null;
  failed: boolean;
  retry: () => void;
};

/** What the slot beside the chat gives the page that fills it. */
export type LivePageSlot = {
  /** The page can cover the chat and come back (not where it always covers it). */
  canToggleFullscreen: boolean;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onClose: () => void;
};

/** What the ask bar needs of the conversation it sends to. */
export type LivePageAskControl = {
  /** An answer is being written there: a request waits for it. */
  runActive: boolean;
  /** That answer waits for the user, and how to bring what it asks to them; null while it goes on. */
  waiting: { for: "approval" | "question"; show: () => void } | null;
  /** Why no answer can start now (the agent's provider is off), or null. */
  blockedReason: string | null;
  /** Sends the user's words as a message about this part of the page; true once the answer has started. */
  send: (words: string, pageAsk: PageAskRef) => Promise<boolean>;
};
