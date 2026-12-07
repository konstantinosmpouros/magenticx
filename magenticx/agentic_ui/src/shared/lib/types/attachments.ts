// ------------------------------------------------------
// Attachment Schemas
// ------------------------------------------------------
// `DocxPreviewTokenResponse` is inferred from its Zod schema (see `../schemas`).
export type { DocxPreviewTokenResponse } from "../schemas";
// The Artifacts page's listing (plan 44), inferred the same way.
export type { SheetGrid, UserFile, UserFileKind, UserFileType, UserFilesPage } from "../schemas";
import type { MutableRefObject } from "react";
import type { SheetGrid, UserFile } from "../schemas";

/** The Artifacts page's two layouts: cards in a grid, or one row per file. */
export type ArtifactsView = "grid" | "list";

/** What a file on the Artifacts page can do, as its card, its row and its menu call it. */
export type ArtifactHandlers = {
  onPreview: (file: UserFile) => void;
  onDownload: (file: UserFile) => void;
  /** The chat the file came from, at the message it belongs to. */
  onOpenConversation: (conversationId: string, messageId: string) => void;
  onOpenCanvas: (conversationId: string, path: string) => void;
};

/**
 * The least a preview needs to know about a stored file, whichever feature
 * shows it: the Artifacts page maps its `UserFile` onto it, the chat's
 * artifact tiles their `AttachmentOut`. `attachmentId` is what the bridge's
 * thumbnail route is asked for; the rest is for the tile around it.
 */
export type ThumbnailFile = {
  attachmentId: string;
  name: string;
  mime: string;
  size?: number | null;
};

/**
 * Fetches one file's preview from the bridge's thumbnail route: a WebP at a
 * longest edge (an image, or a PDF / Word / PowerPoint file's first page), a
 * text file's first 2 KB, or a workbook's top-left corner.
 */
export type ThumbnailFetchers = {
  image: (file: ThumbnailFile, width: number) => Promise<Blob>;
  text: (file: ThumbnailFile) => Promise<string>;
  grid: (file: ThumbnailFile) => Promise<SheetGrid>;
};

/**
 * What a preview shows of a file: a picture (an image's own, or a document's
 * first page), a text file's first lines, or a workbook's corner as a grid.
 */
export type ThumbnailMode = "image" | "text" | "grid";

/**
 * What a preview tile reads from `useLazyThumbnail`: attach `ref` to its box;
 * `value` is null until the preview lands; `cached` says it was already there
 * when the tile mounted (so it shows at once, without its entrance).
 */
export type LazyThumbnail<T extends HTMLElement, V> = {
  ref: MutableRefObject<T | null>;
  value: V | null;
  failed: boolean;
  cached: boolean;
};

// Backend attachment type from API response
export type AttachmentOut = {
  id: string;
  name: string;
  mime: string;
  size?: number;
  timestamp: Date;
  blobId?: string;
  data?: string; // Base64 encoded data for images and public share downloads
  // Provenance + agent-supplied display metadata. "upload" (default) for
  // user-attached files, "generated" for every file the agent wrote;
  // `presented` marks the ones it showed via present_artifact (they have a
  // card and title/summary). "remote_image" is a picture from another site an
  // answer's Markdown showed, saved on the answer so it is never fetched again:
  // it appears only inline in the answer, never in a list of files.
  origin?: "upload" | "generated" | "remote_image";
  title?: string;
  summary?: string;
  presented?: boolean;
  // The virtual path a generated file was presented at (e.g.
  // `/conversation/output/brief.md`); undefined for uploads and older rows.
  sourcePath?: string;
  // Where a "remote_image" came from: the `![…](url)` of the answer it is
  // saved on, which is how the answer finds it again. Undefined otherwise.
  sourceUrl?: string;
};

/**
 * What an answer's Markdown images know about the answer they sit in
 * (`MessageImagesContext`, provided around an assistant message's text). With
 * it, a picture from another site is saved on the message once and shown from
 * the conversation ever after; without it (a thought, a preview, a public
 * share) the image is only displayed through the bridge, as before.
 */
export type MessageImages = {
  userId: string;
  conversationId: string;
  /** The saved message's id; null while it exists only on this screen. */
  messageId: string | null;
  /** The answer is still being written: nothing is saved to it until it is done. */
  streaming: boolean;
  /** The message's saved remote images, keyed by `remoteImageKey(sourceUrl)`. */
  saved: ReadonlyMap<string, AttachmentOut>;
  /**
   * Save the image at `url` on this message, at most once per URL and message
   * (repeat calls share the first request). Resolves to the saved attachment,
   * or null when there is no image to show (the caller shows the link chip).
   */
  save: (url: string) => Promise<AttachmentOut | null>;
  /** A saved image's bytes, for an object URL. */
  load: (attachment: AttachmentOut) => Promise<Blob>;
};

/**
 * The open conversation's side of `MessageImages` (`RemoteImageSaverContext`,
 * provided by the chat page): it saves an image on any of the conversation's
 * messages, de-duplicates the requests and puts the result in the messages on
 * screen. Each answer narrows it to itself.
 */
export type RemoteImageSaver = {
  userId: string;
  conversationId: string;
  save: (messageId: string, url: string) => Promise<AttachmentOut | null>;
  load: (messageId: string, attachment: AttachmentOut) => Promise<Blob>;
};

/**
 * The files an edited message will carry: the ids of the edited message's
 * uploads the user kept, and the new files they added. An edit is a new
 * message, so anything not kept here stays on the old branch only.
 */
export type EditAttachments = {
  keptIds: string[];
  files: File[];
};

// Attachment input for API requests (base64 format)
export type AttachmentIn = {
  name: string;
  mime: string;
  dataB64: string;
  size?: number;
};

// Parameters required to download an attachment from the backend
export type DownloadAttachmentParams = {
  userId: string;
  conversationId: string;
  messageId: string;
  blobId: string;
  filename?: string;
};

// File upload attachment type for UI
export type FileAttachment = {
  file: File;
  url: string;
  name: string;
  type: string;
};
