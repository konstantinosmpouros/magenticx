/**
 * The Artifacts page's filters and per-type labels: which origins and types
 * can be picked, what each file type is called, how the list is grouped by
 * date, and how a file's age reads. A type's icon and colour are shared with
 * the chat's artifact tiles (`shared/lib/fileKind.ts`).
 *
 * The type list mirrors the bridge's (`engine/conversations/user_files.py`),
 * which derives a file's type from its MIME type or extension; the page only
 * labels it.
 */
import { currentIntlLocale, i18n } from "@/shared/lib/i18n";
import { formatDate } from "@/shared/lib/i18n/format";
import type { UserFileKind, UserFileType } from "@/shared/lib/types";

/** "All" is no filter; the others are the bridge's `kind` values. */
export type KindFilter = "all" | UserFileKind;
/** "all" is no filter; the others are the bridge's `type` values. */
export type TypeFilter = "all" | UserFileType;

/**
 * Where a file came from, in the words the page uses: the user attached it, or
 * an agent made it. Labels are "artifacts" keys, resolved at render.
 */
export const KIND_FILTERS: { id: KindFilter; labelKey: `filters.kind.${KindFilter}` }[] = [
  { id: "all", labelKey: "filters.kind.all" },
  { id: "input", labelKey: "filters.kind.input" },
  { id: "output", labelKey: "filters.kind.output" },
];

/** The Type menu and the phone sheet's type pills; images first, the most visual. */
export const TYPE_FILTERS: { id: TypeFilter; labelKey: `filters.type.${TypeFilter}` }[] = [
  { id: "all", labelKey: "filters.type.all" },
  { id: "image", labelKey: "filters.type.image" },
  { id: "doc", labelKey: "filters.type.doc" },
  { id: "sheet", labelKey: "filters.type.sheet" },
  { id: "slides", labelKey: "filters.type.slides" },
  { id: "pdf", labelKey: "filters.type.pdf" },
  { id: "text", labelKey: "filters.type.text" },
  { id: "other", labelKey: "filters.type.other" },
];

/** Each type's short label (an "artifacts" key), for a card's badge. */
export const FILE_TYPE_META: Record<UserFileType, { labelKey: `fileType.${UserFileType}` }> = {
  doc: { labelKey: "fileType.doc" },
  sheet: { labelKey: "fileType.sheet" },
  slides: { labelKey: "fileType.slides" },
  pdf: { labelKey: "fileType.pdf" },
  image: { labelKey: "fileType.image" },
  text: { labelKey: "fileType.text" },
  other: { labelKey: "fileType.other" },
};

/** How long the search box waits after the last keystroke before it asks the bridge. */
export const SEARCH_DEBOUNCE_MS = 250;

/** Rows per bridge page ("Load more" fetches the next one). */
export const FILES_PAGE_SIZE = 30;

const DATE_OPTIONS: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
const MONTH_OPTIONS: Intl.DateTimeFormatOptions = { month: "long", year: "numeric" };

/** A relative time in the interface language ("5 minutes ago" / "πριν από 5 λεπτά"). */
function formatRelative(value: number, unit: Intl.RelativeTimeFormatUnit): string {
  return new Intl.RelativeTimeFormat(currentIntlLocale(), { numeric: "auto" }).format(value, unit);
}

const DAY_MS = 86_400_000;

/** A row's date: "18 Nov 2026"; an unparseable stamp shows nothing rather than "Invalid Date". */
export function formatFileDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : formatDate(date, DATE_OPTIONS);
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
  if (elapsed < 60) return i18n.t("artifacts:age.justNow");
  if (elapsed < 3600) return formatRelative(Math.round(seconds / 60), "minute");
  if (elapsed < 86_400) return formatRelative(Math.round(seconds / 3600), "hour");
  if (elapsed < 7 * 86_400) return formatRelative(Math.round(seconds / 86_400), "day");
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
  if (Number.isNaN(date.getTime())) return i18n.t("artifacts:groups.earlier");
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (days <= 0) return i18n.t("artifacts:groups.today");
  if (days === 1) return i18n.t("artifacts:groups.yesterday");
  if (days < 7) return i18n.t("artifacts:groups.previous7");
  if (days < 30) return i18n.t("artifacts:groups.previous30");
  return formatDate(date, MONTH_OPTIONS);
}
