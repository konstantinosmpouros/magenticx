/**
 * Attachment blob API — download to disk, fetch for in-browser preview, mint
 * the short-lived DOCX preview token, list the user's files across
 * conversations (the Artifacts page, plan 44), and fetch the Artifacts page's
 * card previews from the bridge's thumbnail route.
 */
import type {
  DocxPreviewTokenResponse,
  DownloadAttachmentParams,
  SheetGrid,
  UserFileKind,
  UserFileType,
  UserFilesPage,
} from "../types";
import { requestBlob, requestJson, requestRaw } from "../http";
import { triggerBrowserDownload } from "../download";
import { DocxPreviewTokenSchema, SheetGridSchema, UserFilesPageSchema } from "../schemas";
import { ATTACHMENTS_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

// Download an attachment blob
export async function downloadAttachment({
  userId,
  conversationId,
  messageId,
  blobId,
  filename,
}: DownloadAttachmentParams): Promise<void> {
  const blob = await fetchAttachmentBlob({
    userId,
    conversationId,
    messageId,
    blobId,
  });
  // deepcode ignore DOMXSS: triggerBrowserDownload links a fresh blob: URL; the server's filename only sets the download attribute, never HTML.
  triggerBrowserDownload(blob, filename);
}

// Fetch for preview an attachment blob from the backend
export async function fetchAttachmentBlob({
  userId,
  conversationId,
  messageId,
  blobId,
}: Omit<DownloadAttachmentParams, "filename">): Promise<Blob> {
  const url = `${ATTACHMENTS_BASE_PATH}/download/${userId}/${conversationId}/${messageId}/${blobId}`;
  return requestBlob(url, {
    accept: null,
    fallbackMessage: i18n.t("common:errors.api.failedDownloadAttachment"),
  });
}

export function getAttachmentPreviewUrl({
  userId,
  conversationId,
  messageId,
  blobId,
}: Omit<DownloadAttachmentParams, "filename">): string {
  const segments = [userId, conversationId, messageId, blobId].map((value) =>
    encodeURIComponent(value),
  );
  return `${ATTACHMENTS_BASE_PATH}/preview/${segments.join("/")}`;
}

// Fetch a blob through the inline preview endpoint for in-browser renderers.
export async function fetchAttachmentPreviewBlob({
  userId,
  conversationId,
  messageId,
  blobId,
}: Omit<DownloadAttachmentParams, "filename">): Promise<Blob> {
  return requestBlob(getAttachmentPreviewUrl({ userId, conversationId, messageId, blobId }), {
    accept: null,
    fallbackMessage: i18n.t("common:errors.api.failedPreviewAttachment"),
  });
}

/**
 * An Office attachment (docx / xlsx / pptx) rendered to PDF in the sandbox box
 * (plan 44, Phase 4.5), for the in-app PDF viewer instead of Microsoft's
 * online viewer. Owner-checked like the download; 503 when the box can't run
 * and 504 when it took too long — the caller falls back to the old preview.
 */
export async function fetchAttachmentPreviewPdf(
  userId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const segments = [userId, attachmentId].map(encodeURIComponent);
  return requestBlob(`${ATTACHMENTS_BASE_PATH}/${segments.join("/")}/preview.pdf`, {
    accept: "application/pdf",
    fallbackMessage: i18n.t("common:errors.api.failedRenderPreview"),
    signal,
  });
}

/** The thumbnail route's URL for one attachment, with its query. */
function thumbnailPath(userId: string, attachmentId: string, query: Record<string, string>): string {
  const segments = [userId, attachmentId].map(encodeURIComponent);
  return `${ATTACHMENTS_BASE_PATH}/thumbnail/${segments.join("/")}?${new URLSearchParams(query)}`;
}

/**
 * A file's picture for the Artifacts page and the chat's tiles: a WebP the
 * bridge renders with its longest edge at most `width` (clamped to 64–960
 * there) — an image's own (PNG / JPEG / WebP / GIF; SVG never), or the first
 * page of a PDF, Word or PowerPoint file. Owner-checked like the download;
 * 415 for anything else, 413 when too large, 503 when busy or the sandbox
 * cannot convert an Office file — the caller shows its icon tile. The browser
 * caches it (private, a day, then an ETag revalidation).
 */
export async function fetchAttachmentThumbnail(
  userId: string,
  attachmentId: string,
  width: number,
  signal?: AbortSignal,
): Promise<Blob> {
  const blob = await requestBlob(thumbnailPath(userId, attachmentId, { kind: "image", w: String(Math.round(width)) }), {
    accept: "image/webp",
    fallbackMessage: i18n.t("common:errors.api.failedLoadThumbnail"),
    signal,
  });
  // The contract: a WebP, or nothing — never whatever else answered the URL.
  if (blob.type && blob.type !== "image/webp") throw new Error("The thumbnail is not an image");
  return blob;
}

/**
 * A text attachment's first 2 KB (cut at a UTF-8 boundary by the bridge), for
 * an Artifacts card's page snippet. Owner-checked like the download; 415 for a
 * file that is not text.
 */
export async function fetchAttachmentTextHead(
  userId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await requestRaw(thumbnailPath(userId, attachmentId, { kind: "text" }), {
    accept: "text/plain",
    fallbackMessage: i18n.t("common:errors.api.failedLoadFileSFirst"),
    signal,
  });
  const type = res.headers.get("content-type") ?? "";
  if (type && !type.toLowerCase().startsWith("text/plain")) throw new Error("The snippet is not text");
  return res.text();
}

/**
 * A workbook's (`.xlsx` / `.xlsm`) grid snippet: its first sheet's first 8 rows
 * × 5 columns as short text, formulas never evaluated by the bridge.
 * Owner-checked like the download; 415 for anything else (`.xls` / `.ods`
 * included), 413 when too large. Cached by the browser like the text head.
 */
export async function fetchAttachmentGrid(
  userId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<SheetGrid> {
  const body = await requestJson(thumbnailPath(userId, attachmentId, { kind: "grid" }), {
    fallbackMessage: i18n.t("common:errors.api.failedLoadSheetSFirst"),
    signal,
  });
  // Fail closed (unlike `requestJson`'s production fail-open): a reply past
  // the bounds is drawn as nothing, and the card keeps its icon tile.
  return SheetGridSchema.parse(body);
}

export async function fetchDocxPreviewToken({
  userId,
  conversationId,
  messageId,
  blobId,
}: Omit<DownloadAttachmentParams, "filename">): Promise<DocxPreviewTokenResponse> {
  const segments = [userId, conversationId, messageId, blobId].map(encodeURIComponent);
  return requestJson(`${ATTACHMENTS_BASE_PATH}/preview-token/${segments.join("/")}`, {
    schema: DocxPreviewTokenSchema,
    fallbackMessage: i18n.t("common:errors.api.failedObtainPreviewToken"),
  });
}

export type ListUserFilesParams = {
  kind?: UserFileKind | null;
  type?: UserFileType | null;
  q?: string | null;
  cursor?: string | null;
  limit?: number;
};

/**
 * One keyset page of the user's files, newest first — uploads ("input") and
 * the files agents presented ("output"), across every conversation the user
 * can open. Metadata only: open a file through the download / preview calls
 * above with the ids each row carries.
 */
export async function listUserFiles(
  userId: string,
  params: ListUserFilesParams = {},
  signal?: AbortSignal,
): Promise<UserFilesPage> {
  const query = new URLSearchParams();
  if (params.kind) query.set("kind", params.kind);
  if (params.type) query.set("type", params.type);
  const q = params.q?.trim();
  if (q) query.set("q", q);
  if (params.cursor) query.set("cursor", params.cursor);
  if (params.limit) query.set("limit", String(params.limit));
  const text = query.toString();
  const path = `${ATTACHMENTS_BASE_PATH}/files/${encodeURIComponent(userId)}`;
  return requestJson(text ? `${path}?${text}` : path, {
    schema: UserFilesPageSchema,
    signal,
    fallbackMessage: i18n.t("common:errors.api.failedLoadFiles"),
  });
}
