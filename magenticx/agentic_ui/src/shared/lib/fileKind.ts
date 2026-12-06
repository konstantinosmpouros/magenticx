/**
 * What kind of file a stored file is, as every preview of it shows it: its
 * type (the bridge's seven), its extension, its icon and icon colour, and
 * whether it previews as its own picture, as its first lines, or as its icon.
 *
 * One place for the Artifacts page (whose listing already carries the bridge's
 * `type`) and the chat's artifact tiles (whose attachments carry only a name
 * and a MIME type, so `fileTypeOf` derives the type the way the bridge does),
 * so a file never looks one way in the chat and another on the Artifacts page.
 */
import {
  File,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType2,
  Presentation,
  type LucideIcon,
} from "lucide-react";

import type { UserFileType } from "@/shared/lib/types";

/** Each type's icon. */
const TYPE_ICONS: Record<UserFileType, LucideIcon> = {
  doc: FileText,
  sheet: FileSpreadsheet,
  slides: Presentation,
  pdf: FileType2,
  image: FileImage,
  text: FileText,
  other: File,
};

/** Extensions that are code or data rather than prose: they get the code icon, colour and cover. */
const CODE_EXTENSIONS = new Set([
  "json", "yaml", "yml", "xml", "html", "css", "js", "jsx", "ts", "tsx", "py", "sh", "sql", "toml", "ini",
]);

/** A file's extension in upper case (`MD`, `DOCX`), or "" when it has none. */
export function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1).toUpperCase() : "";
}

/** A text file that is code or data (JSON, YAML, a script) rather than prose. */
export const isCode = (type: UserFileType, fileName: string) =>
  type === "text" && CODE_EXTENSIONS.has(fileExtension(fileName).toLowerCase());

/** The file's icon: the type's, except code and data files read as code. */
export function fileIcon(type: UserFileType, fileName: string): LucideIcon {
  if (isCode(type, fileName)) return FileCode2;
  return TYPE_ICONS[type];
}

/** A file's family for its icon colour: the bridge's type, with code split out of text. */
type FileVisual = UserFileType | "code";

/**
 * Each family's icon colour, over the `--file-*` theme tokens
 * (styles/theme/light.css, obsidian.css): whole literal class names, so the
 * build keeps them. Only the icon carries the colour; tiles stay neutral.
 */
const ICON_TONES: Record<FileVisual, string> = {
  doc: "text-file-word",
  pdf: "text-file-pdf",
  sheet: "text-file-sheet",
  slides: "text-file-slides",
  image: "text-file-image",
  code: "text-file-code",
  text: "text-file-text",
  other: "text-muted-foreground",
};

/** The colour class for a file's type icon. */
export function fileIconTone(type: UserFileType, fileName: string): string {
  return ICON_TONES[isCode(type, fileName) ? "code" : type];
}

/**
 * The bridge's type rules (`engine/conversations/user_files.py`,
 * `_TYPE_RULES`), in its order: the first that matches names the file
 * ("text/csv" is a sheet, not text). Mirrored for files that reach the UI
 * without the listing's `type` (a chat message's attachments).
 */
const TYPE_RULES: [UserFileType, Set<string>, string[], Set<string>][] = [
  ["pdf", new Set(["application/pdf"]), [], new Set(["pdf"])],
  [
    "doc",
    new Set([
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.oasis.opendocument.text",
      "application/rtf",
      "text/rtf",
    ]),
    [],
    new Set(["doc", "docx", "odt", "rtf"]),
  ],
  [
    "sheet",
    new Set([
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-excel.sheet.macroenabled.12",
      "application/vnd.oasis.opendocument.spreadsheet",
      "text/csv",
      "text/tab-separated-values",
    ]),
    [],
    new Set(["xls", "xlsx", "xlsm", "ods", "csv", "tsv"]),
  ],
  [
    "slides",
    new Set([
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.oasis.opendocument.presentation",
    ]),
    [],
    new Set(["ppt", "pptx", "odp"]),
  ],
  ["image", new Set(), ["image/"], new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"])],
  [
    "text",
    new Set(["application/json", "application/xml", "application/x-yaml", "application/yaml"]),
    ["text/"],
    new Set(["txt", "md", "markdown", "json", "xml", "yaml", "yml", "log", "html", "py", "js", "ts", "sql"]),
  ],
];

/** A file's type from its MIME type and name, as the bridge would file it. */
export function fileTypeOf(mime: string, fileName: string): UserFileType {
  const base = mime.split(";")[0].trim().toLowerCase();
  const ext = fileExtension(fileName).toLowerCase();
  for (const [type, mimes, prefixes, exts] of TYPE_RULES) {
    if (mimes.has(base) || prefixes.some((prefix) => base.startsWith(prefix)) || exts.has(ext)) return type;
  }
  return "other";
}

/** Tabular text: the bridge files it as a sheet, but its bytes read as lines. */
const DELIMITED_EXTENSIONS = new Set(["CSV", "TSV"]);

/** Vector images: the thumbnail route refuses them (an SVG can carry script). */
const VECTOR_EXTENSIONS = new Set(["SVG", "SVGZ"]);

/**
 * How a file previews:
 * - `thumbnail` — an image the bridge thumbnails (any size: the route bounds
 *   the work). An SVG keeps its icon tile: the route never rasterises one.
 * - `snippet` — a text file whose first lines show as a page (any size: the
 *   route sends only its first 2 KB): `prose` (Markdown, plain text — syntax
 *   stripped) or `raw` (code, JSON, CSV — lines as written); null keeps the
 *   icon tile.
 */
export function filePreviewKind(
  type: UserFileType,
  mime: string,
  fileName: string,
): { thumbnail: boolean; snippet: "prose" | "raw" | null } {
  const extension = fileExtension(fileName);
  const vector = VECTOR_EXTENSIONS.has(extension) || mime.toLowerCase().startsWith("image/svg");
  let snippet: "prose" | "raw" | null = null;
  if (DELIMITED_EXTENSIONS.has(extension) || mime === "text/csv") snippet = "raw";
  else if (type === "text") snippet = isCode(type, fileName) ? "raw" : "prose";
  return { thumbnail: type === "image" && !vector, snippet };
}
