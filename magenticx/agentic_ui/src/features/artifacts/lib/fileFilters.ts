/**
 * The Artifacts page's filters and per-type presentation: which origins and
 * types can be picked, what each file type looks like (icon, icon colour),
 * how the list is grouped by date, and how a file's age reads.
 *
 * The type list mirrors the bridge's (`engine/conversations/user_files.py`),
 * which derives a file's type from its MIME type or extension; the page only
 * labels it.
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

import type { UserFileKind, UserFileType } from "@/shared/lib/types";

/** "All" is no filter; the others are the bridge's `kind` values. */
export type KindFilter = "all" | UserFileKind;
/** "all" is no filter; the others are the bridge's `type` values. */
export type TypeFilter = "all" | UserFileType;

/** Where a file came from, in the words the page uses: the user attached it, or an agent made it. */
export const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "input", label: "Attached" },
  { id: "output", label: "Made by agent" },
];

/** The Type menu and the phone sheet's type pills; images first, the most visual. */
export const TYPE_FILTERS: { id: TypeFilter; label: string }[] = [
  { id: "all", label: "All types" },
  { id: "image", label: "Images" },
  { id: "doc", label: "Documents" },
  { id: "sheet", label: "Sheets" },
  { id: "slides", label: "Slides" },
  { id: "pdf", label: "PDFs" },
  { id: "text", label: "Text" },
  { id: "other", label: "Other" },
];

/** Each type's icon and short label, for a row's leading tile. */
export const FILE_TYPE_META: Record<UserFileType, { icon: LucideIcon; label: string }> = {
  doc: { icon: FileText, label: "Document" },
  sheet: { icon: FileSpreadsheet, label: "Sheet" },
  slides: { icon: Presentation, label: "Slides" },
  pdf: { icon: FileType2, label: "PDF" },
  image: { icon: FileImage, label: "Image" },
  text: { icon: FileText, label: "Text" },
  other: { icon: File, label: "File" },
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

/** The row's icon: the type's, except code and data files read as code. */
export function fileIcon(type: UserFileType, fileName: string): LucideIcon {
  if (isCode(type, fileName)) return FileCode2;
  return FILE_TYPE_META[type].icon;
}

/** A file's family for its icon colour: the bridge's type, with code split out of text. */
type FileVisual = UserFileType | "code";

function fileVisual(type: UserFileType, fileName: string): FileVisual {
  return isCode(type, fileName) ? "code" : type;
}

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
  return ICON_TONES[fileVisual(type, fileName)];
}

/** How long the search box waits after the last keystroke before it asks the bridge. */
export const SEARCH_DEBOUNCE_MS = 250;

/** Rows per bridge page ("Load more" fetches the next one). */
export const FILES_PAGE_SIZE = 30;

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const MONTH_FORMAT = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const RELATIVE_FORMAT = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

const DAY_MS = 86_400_000;

/** A row's date: "18 Nov 2026"; an unparseable stamp shows nothing rather than "Invalid Date". */
export function formatFileDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : DATE_FORMAT.format(date);
}

/**
 * A file's age as people say it — "just now", "5 minutes ago", "yesterday",
 * "3 days ago" — and its date once it is a week old, when "23 days ago" stops
 * being easier to place than the date itself. Empty for an unparseable stamp.
 */
export function formatFileAge(iso: string, now: number = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  const seconds = Math.round((time - now) / 1000);
  const elapsed = Math.abs(seconds);
  if (elapsed < 60) return "Just now";
  if (elapsed < 3600) return RELATIVE_FORMAT.format(Math.round(seconds / 60), "minute");
  if (elapsed < 86_400) return RELATIVE_FORMAT.format(Math.round(seconds / 3600), "hour");
  if (elapsed < 7 * 86_400) return RELATIVE_FORMAT.format(Math.round(seconds / 86_400), "day");
  return formatFileDate(iso);
}

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/**
 * The date section a file falls in — Today, Yesterday, Previous 7 days,
 * Previous 30 days, then one per month ("October 2026") — the buckets the chat
 * sidebar taught people. The list comes newest first, so consecutive files
 * share a section and a section never repeats.
 */
export function dateGroupLabel(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Earlier";
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "Previous 7 days";
  if (days < 30) return "Previous 30 days";
  return MONTH_FORMAT.format(date);
}
