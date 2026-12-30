import { i18n } from "@/shared/lib/i18n";
import type { ThinkingBlockItem } from "@/shared/lib/types";

import type { McpToolOriginOf } from "./mcpToolDirectory";
import { mcpToolTitle } from "./mcpToolPresentation";
import { DISCOVER_TOOLS, lookTitle } from "./onDemandTools";

import { executeTitle, failureLead, liveStepTitle, stepFailed, streamingToolTitle } from "./toolOutcome";
import {
  asToolArgs,
  humaniseName,
  knownToolTitle,
  parseToolArgs,
  REVIEW_SUGGESTIONS_TOOL,
  reviewSuggestionsTitle,
  subagentName,
  toolTitle,
} from "./toolPresentation";
import { oneToolUsed, stepDone, stepsSummary } from "./workSummary";

/** Longest live title before it is clipped with an ellipsis. */
const MAX_TITLE = 72;

const clipTitle = (text: string): string =>
  text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…` : text;

/**
 * The bold title a reasoning model's summary part opens with (`**Weighing the
 * sources**\n\n…`). Empty when the thought has none.
 */
const thoughtHeadline = (text: string): string => {
  const bold = /^\s*\*\*(.+?)\*\*/.exec(text);
  return bold ? clipTitle(bold[1].trim()) : "";
};

/**
 * A thought in one line: its headline, else its first line without markdown
 * markers. Empty when there is no text yet.
 */
export const thoughtTitle = (text: string): string => {
  const headline = thoughtHeadline(text);
  if (headline) return headline;
  const firstLine = text.split("\n").find((line) => line.trim()) ?? "";
  return clipTitle(firstLine.replace(/[*_`#>]+/g, "").trim());
};

/**
 * A thought's text without its opening bold title (`**Weighing the sources**`),
 * for when the block's header already shows that title. Text without one is
 * returned as it is.
 */
export const withoutThoughtTitle = (text: string): string =>
  text.replace(/^\s*\*\*.+?\*\*[ \t]*(?:\r?\n)*/, "");

/** A thought that is nothing but its headline, so far or for good. */
export const isOnlyHeadline = (text: string): boolean => Boolean(thoughtHeadline(text)) && !withoutThoughtTitle(text).trim();

/**
 * How a thought names what it stands in; null ends the search without a name,
 * "" lets an earlier step give it.
 */
type NameThought = (text: string) => string | null;

/** A finished block's header: never words that the opened block repeats under it. */
const finishedThought: NameThought = (text) => (isOnlyHeadline(text) ? "" : thoughtHeadline(text));

/** A running block's header: its thought stands right under it, so only a headline names it. */
const liveThought: NameThought = (text) => (text.trim() ? thoughtHeadline(text) || null : "");

/** A step that failed or was turned down: it must not name the finished block. */
const isFailedStep = (item: ThinkingBlockItem): boolean =>
  item.kind === "tool" && (stepFailed(item) || item.approval?.status === "rejected");

/**
 * What a finished chain of thought keeps as its title: what it did. Several
 * things done are counted ("Read 3 files, used 2 tools", `stepsSummary`);
 * one alone is named ("Read report.pdf", a command's description), or counted
 * when its tool has no words of its own ("Used 1 tool"), whatever was thought
 * after it. A block that only thought keeps
 * its last thought's headline, never the thought's own first words: they are
 * what the opened block shows. Failed or rejected steps are skipped (a failed
 * update must not read "Update a background task"); a block of nothing but
 * failures says what could not be done ("Couldn't start the analyst
 * sub-agent"). Null when nothing names it; the caller falls back to "Thought
 * for Xs".
 */
export const finalCoTTitle = (items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): string | null => {
  const summary = stepsSummary(items);
  if (summary) return summary;
  const done = items.filter(stepDone);
  const title = stepTitle(done.length ? done : items.filter((item) => !isFailedStep(item)), true, finishedThought, originOf);
  if (title) return title;
  const failed = [...items].reverse().find(isFailedStep);
  if (!failed || failed.kind !== "tool") return null;
  return clipTitle(failureLead(failed, asToolArgs(parseToolArgs(failed.argsText)), toolTitle(failed.name, parseToolArgs(failed.argsText))));
};

/**
 * What a live chain of thought says it is doing: its latest step, while the
 * block still runs. A thought → its headline (null without one: its text
 * already stands under the header); a tool call → its step title
 * as an action ("Reading report.pdf…", "Running a command…";
 * the step under the header has the details), else "Using <tool>"; a hand-off
 * → "Delegating to the … sub-agent". Null when there is nothing to say yet —
 * the caller keeps its generic "Reasoning...".
 */
export const liveCoTTitle = (items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): string | null =>
  stepTitle(items, false, liveThought, originOf, true);

/**
 * `liveCoTTitle` for a place that shows the title alone (a card of the agent
 * map): a thought without a headline gives its first line.
 */
export const latestStepTitle = (items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): string | null =>
  stepTitle(items, false, thoughtTitle, originOf);

/**
 * The latest step's title, worded as in progress or (``done``) as done.
 * ``asAction``: a running tool by what it does, not by its step's title.
 */
function stepTitle(
  items: readonly ThinkingBlockItem[],
  done: boolean,
  nameThought: NameThought,
  originOf?: McpToolOriginOf | null,
  asAction = false,
): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === "thought") {
      const title = nameThought(item.text);
      if (title !== "") return title;
      continue;
    }
    if (item.kind === "tool") {
      const args = parseToolArgs(item.argsText);
      const action = asAction ? liveStepTitle(item.name, item.argsText) : null;
      if (action) return clipTitle(action);
      // Arguments still arriving: words, never the partial JSON ("Writing summary.md…").
      const streamingTitle =
        item.state === "input-streaming" && typeof args === "string" ? streamingToolTitle(item.name, item.argsText) : null;
      if (streamingTitle) return clipTitle(streamingTitle);
      // A command is titled by what it is for, as its step is.
      if (item.name === "execute") return clipTitle(executeTitle(asToolArgs(args)));
      // Worded by where it stands: "Reviewing your suggestions…", then its outcome.
      if (item.name === REVIEW_SUGGESTIONS_TOOL) return clipTitle(reviewSuggestionsTitle(args, item));
      const look = item.name === DISCOVER_TOOLS ? lookTitle(args, item.result, originOf ?? null) : null;
      const known = look ?? knownToolTitle(item.name, args);
      if (known) return clipTitle(known);
      if (done) return oneToolUsed();
      // A connector's tool, named as its step is: "Using Charts · Render team charts".
      const origin = originOf?.(item.name);
      if (origin) {
        const name = mcpToolTitle(origin.tool, origin.serverName);
        return clipTitle(i18n.t("chat:cotTitle.using", { name }));
      }
      const title = toolTitle(item.name, args);
      // A tool that is not ours reads as words, not `fetch_weather`.
      const name = title === item.name ? humaniseName(item.name) : title;
      return clipTitle(i18n.t("chat:cotTitle.using", { name }));
    }
    if (item.kind === "delegation") {
      if (!item.type) return done ? i18n.t("chat:cotTitle.delegatedAny") : i18n.t("chat:cotTitle.delegatingAny");
      const name = subagentName(item.type);
      return done ? i18n.t("chat:cotTitle.delegatedTo", { name }) : i18n.t("chat:cotTitle.delegatingTo", { name });
    }
    return null; // an approval or a question: the caller has its own words for those
  }
  return null;
}
