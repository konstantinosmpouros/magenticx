/** What the ask bar says about a page: to the agent (`pageAsk`), and to the user in one line. Pure. */
import type { TFunction } from "i18next";

import { PAGE_ASK_LIMITS } from "@/shared/lib/livePages";
import type { LivePageElement, LivePagePlace, LivePageVersion, PageAskRef } from "@/shared/lib/types";

/** Cut by characters, not by half of one. */
const cut = (text: string, limit: number): string => [...text].slice(0, limit).join("");

const short = (text: string, limit: number): string =>
  [...text].length > limit ? `${cut(text, limit - 1).trimEnd()}…` : text;

/** What goes with the user's words: this version, where they were in it, and what they picked. */
export function pageAskOf(
  page: LivePageVersion,
  place: LivePagePlace | null,
  element: LivePageElement | null,
): PageAskRef {
  // The page's word for its file counts only if the version has such a file.
  const file = place?.file ?? null;
  const known = file !== null && page.files.some((one) => one.path === `output/${page.folder}/${file}`);
  return {
    versionId: page.versionId,
    folder: page.folder,
    version: page.version,
    title: cut(page.title, PAGE_ASK_LIMITS.title),
    file: known ? file : null,
    section: place?.section ?? null,
    inView: place?.inView ?? [],
    element,
  };
}

/** "Button “Food” in Category"; with nothing picked, the page's title. Never a path or a tag. */
export function pageAskQuote(
  t: TFunction<"livepages">,
  { title, section, element }: Pick<PageAskRef, "title" | "section" | "element">,
): string {
  if (!element) return title;
  const kind = t(`ask.kind.${element.kind}`);
  const label = element.label && short(element.label, 60);
  // A heading is its own section: once is enough.
  const where = section && section !== element.label ? short(section, 60) : null;
  if (label) return where ? t("ask.quote.namedIn", { kind, label, section: where }) : t("ask.quote.named", { kind, label });
  return where ? t("ask.quote.kindIn", { kind, section: where }) : kind;
}
