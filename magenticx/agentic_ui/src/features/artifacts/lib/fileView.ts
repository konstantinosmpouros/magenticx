/**
 * What a card or a row of the Artifacts page shows for one file, derived in
 * one place so the grid and the list never disagree about a file's title, its
 * badge, whether it gets a picture, a page snippet or a sheet grid, or whether it opens
 * in the canvas.
 */
import type { TFunction } from "i18next";
import type { LucideIcon } from "lucide-react";

import { canvasDocumentPath } from "@/shared/lib/canvasDocuments";
import { fileExtension, fileIcon, fileIconTone, filePreviewKind, type FilePicture } from "@/shared/lib/fileKind";
import type { ThumbnailFile, UserFile } from "@/shared/lib/types";
import { formatBytes } from "@/shared/lib/i18n/format";
import { FILE_TYPE_META, formatFileAge, formatFileDate } from "@/features/artifacts/lib/fileFilters";

export type FileView = {
  /** "Made by agent" or "Attached": the meta line's first word. */
  origin: string;
  /** The heading: the title the agent gave it, else its file name. */
  title: string;
  conversation: string;
  extension: string;
  /** The preview's corner badge: an image's format (PNG), else its type (Document). */
  badge: string;
  Icon: LucideIcon;
  /** The icon's colour class (a `--file-*` token). */
  iconTone: string;
  /** "18 kB" in the interface language, or "" when the bridge sent no size. */
  size: string;
  /** "3 hours ago" / "18 Nov 2026". */
  age: string;
  /** The full date, for the age's tooltip. */
  date: string;
  /** A generated `.md` can open in its conversation's canvas (the ⋯ menu; plan 44, Phase 4.1); null otherwise. */
  canvasPath: string | null;
  /**
   * A picture the bridge renders (any size: the route bounds the work): an
   * image's own (`image`; an SVG keeps its icon tile — the route never
   * rasterises one), a PDF's or Word file's first page (`page`), or a
   * presentation's first slide (`slide`); null for none.
   */
  thumbnail: FilePicture | null;
  /**
   * A text file whose first lines show as a page (any size: the route sends
   * only its first 2 KB): `prose` (Markdown, plain text — syntax stripped) or
   * `raw` (code, JSON, CSV — lines as written); null keeps the icon tile.
   */
  snippet: "prose" | "raw" | null;
  /** A workbook whose first sheet's corner shows as a tiny spreadsheet. */
  grid: boolean;
  /** The file as the shared previews (`FileThumbnail`, `FilePageSnippet`, `FileSheetGrid`) take it. */
  preview: ThumbnailFile;
};

/** `t` is the caller's "artifacts" translator, so the words follow the interface language. */
export function describeFile(file: UserFile, t: TFunction<"artifacts">, now: number = Date.now()): FileView {
  const output = file.kind === "output";
  const extension = fileExtension(file.fileName);
  const image = file.type === "image";
  const { thumbnail, snippet, grid } = filePreviewKind(file.type, file.mime, file.fileName);
  return {
    origin: output ? t("filters.kind.output") : t("filters.kind.input"),
    title: file.title?.trim() || file.fileName,
    conversation: file.conversationTitle || t("untitledConversation"),
    extension,
    badge: image && extension ? extension : t(FILE_TYPE_META[file.type].labelKey),
    Icon: fileIcon(file.type, file.fileName),
    iconTone: fileIconTone(file.type, file.fileName),
    size: typeof file.size === "number" && !Number.isNaN(file.size) ? formatBytes(file.size) : "",
    age: formatFileAge(file.createdAt, now),
    date: formatFileDate(file.createdAt),
    canvasPath: output ? canvasDocumentPath(file) : null,
    thumbnail,
    snippet,
    grid,
    preview: { attachmentId: file.attachmentId, name: file.fileName, mime: file.mime, size: file.size },
  };
}

/**
 * The type an image's object URL carries. The listing calls a file "image" by
 * MIME or by extension; the URL only ever gets an image type, so its bytes can
 * never render as a page, and an `<img>` never runs script (an SVG included).
 */
export function imageMimeType(file: UserFile): string {
  return file.mime.startsWith("image/") ? file.mime : "image/png";
}
