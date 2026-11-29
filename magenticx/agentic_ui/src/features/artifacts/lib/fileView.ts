/**
 * What a card or a row of the Artifacts page shows for one file, derived in
 * one place so the grid and the list never disagree about a file's title, its
 * badge, whether it gets a thumbnail or a page snippet, or whether it opens
 * in the canvas.
 */
import type { LucideIcon } from "lucide-react";

import { canvasDocumentPath } from "@/shared/lib/canvasDocuments";
import type { ArtifactHandlers, UserFile } from "@/shared/lib/types";
import { formatBytes } from "@/features/attachments/components/attachment_preview_parts/registry";
import {
  FILE_TYPE_META,
  fileExtension,
  fileIcon,
  fileIconTone,
  formatFileAge,
  isCode,
  formatFileDate,
} from "@/features/artifacts/lib/fileFilters";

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
  /** "18.0 KB", or "" when the bridge sent no size. */
  size: string;
  /** "3 hours ago" / "18 Nov 2026". */
  age: string;
  /** The full date, for the age's tooltip. */
  date: string;
  /** A generated `.md` opens in its conversation's canvas (plan 44, Phase 4.1); null otherwise. */
  canvasPath: string | null;
  /**
   * An image the bridge thumbnails (any size: the route bounds the work). An
   * SVG keeps its icon tile — the route never rasterises one.
   */
  thumbnail: boolean;
  /**
   * A text file whose first lines show as a page (any size: the route sends
   * only its first 2 KB): `prose` (Markdown, plain text — syntax stripped) or
   * `raw` (code, JSON, CSV — lines as written); null keeps the icon tile.
   */
  snippet: "prose" | "raw" | null;
};

/** Tabular text: the bridge files it as a sheet, but its bytes read as lines. */
const DELIMITED_EXTENSIONS = new Set(["CSV", "TSV"]);

/** Vector images: the thumbnail route refuses them (an SVG can carry script). */
const VECTOR_EXTENSIONS = new Set(["SVG", "SVGZ"]);

function isVector(file: UserFile, extension: string): boolean {
  return VECTOR_EXTENSIONS.has(extension) || file.mime.toLowerCase().startsWith("image/svg");
}

function snippetFormat(file: UserFile, extension: string): FileView["snippet"] {
  if (DELIMITED_EXTENSIONS.has(extension) || file.mime === "text/csv") return "raw";
  if (file.type !== "text") return null;
  return isCode(file.type, file.fileName) ? "raw" : "prose";
}

export function describeFile(file: UserFile, now: number = Date.now()): FileView {
  const output = file.kind === "output";
  const extension = fileExtension(file.fileName);
  const image = file.type === "image";
  return {
    origin: output ? "Made by agent" : "Attached",
    title: file.title?.trim() || file.fileName,
    conversation: file.conversationTitle || "Untitled conversation",
    extension,
    badge: image && extension ? extension : FILE_TYPE_META[file.type].label,
    Icon: fileIcon(file.type, file.fileName),
    iconTone: fileIconTone(file.type, file.fileName),
    size: formatBytes(file.size ?? undefined),
    age: formatFileAge(file.createdAt, now),
    date: formatFileDate(file.createdAt),
    canvasPath: output ? canvasDocumentPath(file) : null,
    thumbnail: image && !isVector(file, extension),
    snippet: snippetFormat(file, extension),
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

/**
 * Opens a file the way its card, its row and its menu all do: a canvas
 * document in its conversation's canvas, anything else in the preview (an
 * image in the lightbox, the rest in the preview panel).
 */
export function openArtifact(
  file: UserFile,
  canvasPath: string | null,
  { onPreview, onOpenCanvas }: Pick<ArtifactHandlers, "onPreview" | "onOpenCanvas">,
): void {
  if (canvasPath) onOpenCanvas(file.conversationId, canvasPath);
  else onPreview(file);
}
