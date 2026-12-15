import { i18n } from "@/shared/lib/i18n";
import { formatNumber } from "@/shared/lib/i18n/format";
import { providerName } from "@/shared/lib/providers";
import type { EmbeddingModelChoice } from "@/shared/lib/types";

/**
 * The words of Settings → Personalization → Memory's search model (plan 47
 * phase 4): the status line under the "Search model" row and why "Reference
 * chat history" cannot be switched on or is paused. Pure, so the states are
 * tested without rendering.
 *
 * A line that sends the user to Settings → Providers carries `link`; the row
 * renders `lead`, then that link (`linkText`), then `tail`. Each line is one
 * translated sentence ("settings" catalogue), cut at its link tag.
 */
export type SearchModelLine = {
  kind: "indexing" | "paused" | "none" | "choose";
  lead: string;
  link: boolean;
  /** The link's words (Settings → Providers), in the interface language; empty without a link. */
  linkText: string;
  tail: string;
};

type Kind = SearchModelLine["kind"];

/**
 * A whole translated sentence, cut at its `<link>…</link>` into lead, link and
 * tail. Translators see one sentence; the row still renders the link as a button.
 */
function lineFrom(kind: Kind, sentence: string): SearchModelLine {
  const match = /^([\s\S]*?)<link>([\s\S]*?)<\/link>([\s\S]*)$/.exec(sentence);
  return match
    ? { kind, lead: match[1], link: true, linkText: match[2], tail: match[3] }
    : { kind, lead: sentence, link: false, linkText: "", tail: "" };
}

/** The status line as one sentence (with its link tag), before it is cut. */
function searchModelSentence(
  choice: EmbeddingModelChoice,
  providers: ReadonlyArray<{ id: string; name: string }>,
): { kind: Kind; sentence: string } | null {
  if (choice.state === "unset" || !choice.spec) {
    return choice.providers.length === 0
      ? { kind: "none", sentence: i18n.t("settings:searchModel.none") }
      : { kind: "choose", sentence: i18n.t("settings:searchModel.choose") };
  }
  const name = providerName(providers.length ? providers : choice.providers, choice.provider ?? "");
  switch (choice.state) {
    case "provider_inactive":
      return { kind: "paused", sentence: i18n.t("settings:searchModel.providerOff", { name }) };
    case "provider_broken":
      return { kind: "paused", sentence: i18n.t("settings:searchModel.providerBroken", { name }) };
    case "model_unavailable":
      return { kind: "paused", sentence: i18n.t("settings:searchModel.modelGone", { name }) };
    default:
      return choice.pendingMessages > 0
        ? {
            kind: "indexing",
            sentence: i18n.t("settings:searchModel.indexing", {
              count: choice.pendingMessages,
              formatted: formatNumber(choice.pendingMessages),
            }),
          }
        : null;
  }
}

/**
 * The status line under the picker: indexing, paused (and why), or none to
 * pick. Null when everything is indexed: a line only appears when there is
 * something to know or do.
 */
export function searchModelLine(
  choice: EmbeddingModelChoice,
  providers: ReadonlyArray<{ id: string; name: string }>,
): SearchModelLine | null {
  const found = searchModelSentence(choice, providers);
  return found ? lineFrom(found.kind, found.sentence) : null;
}

/** A line as plain text (a tooltip, an aria description). */
export function searchModelLineText(line: SearchModelLine): string {
  return `${line.lead}${line.link ? line.linkText : ""}${line.tail}`;
}

/**
 * Why "Reference chat history" cannot be switched on: it needs a search
 * model. Null when it can, when it is already on (turning it off is always
 * allowed, and the preference is never flipped for the user), or while the
 * choice is still loading.
 */
export function historySwitchBlock(choice: EmbeddingModelChoice | null, on: boolean): SearchModelLine | null {
  if (on || !choice || (choice.state !== "unset" && choice.spec)) return null;
  return choice.providers.length === 0
    ? lineFrom("none", i18n.t("settings:searchModel.blockNone"))
    : lineFrom("choose", i18n.t("settings:searchModel.blockChoose"));
}

/**
 * Why "Reference chat history", switched on, does nothing right now: no
 * search model, or one that cannot run. Null when search works (or loads).
 */
export function historyPausedLine(
  choice: EmbeddingModelChoice | null,
  on: boolean,
  providers: ReadonlyArray<{ id: string; name: string }>,
): SearchModelLine | null {
  if (!on || !choice || choice.state === "ready") return null;
  const why = searchModelSentence(choice, providers);
  return why ? lineFrom("paused", i18n.t("settings:searchModel.paused", { why: why.sentence })) : null;
}
