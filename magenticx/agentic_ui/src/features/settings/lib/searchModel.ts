import { providerName } from "@/shared/lib/providers";
import type { EmbeddingModelChoice } from "@/shared/lib/types";

/**
 * The words of Settings → Personalization → Memory's search model (plan 47
 * phase 4): the status line under the "Search model" row and why "Reference
 * chat history" cannot be switched on or is paused. Pure, so the states are
 * tested without rendering.
 *
 * A line that sends the user to Settings → Providers carries `link`; the row
 * renders `lead`, then that link, then `tail`.
 */
export type SearchModelLine = {
  kind: "indexing" | "paused" | "none" | "choose";
  lead: string;
  link: boolean;
  tail: string;
};

/** The words of the link a line carries. */
export const PROVIDERS_LINK = "Settings → Providers";

/**
 * The status line under the picker: indexing, paused (and why), or none to
 * pick. Null when everything is indexed: a line only appears when there is
 * something to know or do.
 */
export function searchModelLine(
  choice: EmbeddingModelChoice,
  providers: ReadonlyArray<{ id: string; name: string }>,
): SearchModelLine | null {
  if (choice.state === "unset" || !choice.spec) {
    return choice.providers.length === 0
      ? { kind: "none", lead: "Turn on OpenAI or Google in ", link: true, tail: " to choose one." }
      : { kind: "choose", lead: "Choose a model to turn on conversation search.", link: false, tail: "" };
  }
  const name = providerName(providers.length ? providers : choice.providers, choice.provider ?? "");
  switch (choice.state) {
    case "provider_inactive":
      return { kind: "paused", lead: `${name} is off — turn it on in `, link: true, tail: "." };
    case "provider_broken":
      return { kind: "paused", lead: `${name} rejected your key — replace it in `, link: true, tail: "." };
    case "model_unavailable":
      return { kind: "paused", lead: `${name} no longer offers this model — choose another one.`, link: false, tail: "" };
    default:
      return choice.pendingMessages > 0
        ? {
            kind: "indexing",
            lead: `Indexing ${choice.pendingMessages.toLocaleString("en-US")} ${
              choice.pendingMessages === 1 ? "message" : "messages"
            }…`,
            link: false,
            tail: "",
          }
        : null;
  }
}

/** A line as plain text (a tooltip, an aria description). */
export function searchModelLineText(line: SearchModelLine): string {
  return `${line.lead}${line.link ? PROVIDERS_LINK : ""}${line.tail}`;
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
    ? { kind: "none", lead: "Needs a search model: turn on OpenAI or Google in ", link: true, tail: "." }
    : { kind: "choose", lead: "Needs a search model: choose one below.", link: false, tail: "" };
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
  const why = searchModelLine(choice, providers);
  return why ? { ...why, kind: "paused", lead: `Paused. ${why.lead}` } : null;
}
