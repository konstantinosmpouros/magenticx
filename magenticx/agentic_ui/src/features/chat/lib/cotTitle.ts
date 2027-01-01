import { i18n } from "@/shared/lib/i18n";
import type { ThinkingBlockItem } from "@/shared/lib/types";

import type { McpToolOriginOf } from "./mcpToolDirectory";
import { mcpToolTitle } from "./mcpToolPresentation";
import { filesBeingWritten } from "./liveSteps";
import { DISCOVER_TOOLS, lookTitle } from "./onDemandTools";

import { executeTitle, failureLead, isBeingWritten, isFileBack, liveStepTitle, stepFailed, streamingToolTitle } from "./toolOutcome";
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
import { formatWorkedDuration } from "./workedRow";
import { workSummary } from "./workSummary";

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

/** A running block's header: its thought stands right under it, so only a headline names it. */
const liveThought: NameThought = (text) => (text.trim() ? thoughtHeadline(text) || null : "");

/** A step that failed or was turned down. */
const isFailedStep = (item: ThinkingBlockItem): boolean =>
  item.kind === "tool" && (stepFailed(item) || item.approval?.status === "rejected");

/** Anything done in it, not only thoughts (and the agent's own questions, which have their words). */
const isWorkItem = (item: ThinkingBlockItem): boolean =>
  item.kind === "tool" || item.kind === "delegation" || (item.kind === "hitl" && !item.questions);

export type WorkTitle = {
  /** "Worked for 9s", or "Thought for 4s" when it only thought. */
  label: string;
  /** What was done, counted; null when there is nothing to count. */
  detail: string | null;
};

/**
 * What a finished stretch of work says (`CoTBlock`): with a tool in it,
 * "Worked for 9s" and beside it what it did, counted; with thoughts alone, "Thought for 4s". Never a thought's own
 * words, which the opened row shows. When nothing in it went through, what
 * could not be done stands in place of the counts ("Couldn't start the
 * analyst sub-agent").
 */
export function workTitle(
  items: readonly ThinkingBlockItem[],
  ms: number | null,
  originOf?: McpToolOriginOf | null,
): WorkTitle {
  const duration = formatWorkedDuration(ms);
  if (!items.some(isWorkItem)) {
    return {
      label: duration ? i18n.t("chat:cot.thoughtForTitle", { duration }) : i18n.t("chat:cot.reasoning"),
      detail: null,
    };
  }
  return {
    label: duration ? i18n.t("chat:worked.workedFor", { duration }) : i18n.t("chat:worked.worked"),
    detail: workSummary(items, originOf) ?? failedTitle(items),
  };
}

function failedTitle(items: readonly ThinkingBlockItem[]): string | null {
  const failed = [...items].reverse().find(isFailedStep);
  if (!failed || failed.kind !== "tool") return null;
  const args = parseToolArgs(failed.argsText);
  return clipTitle(failureLead(failed, asToolArgs(args), toolTitle(failed.name, args)));
}

/**
 * What a live chain of thought says it is doing: its latest step, while the
 * block still runs. A thought → its headline (null without one: its text
 * already stands under the header); a tool call → its step title
 * as an action ("Reading report.pdf…", "Running a command…", "Writing 3 files…";
 * the step under the header has the details), else "Using <tool>"; a hand-off
 * → "Delegating to the … sub-agent". Null when there is nothing to say yet, or
 * the files it wrote are back —
 * the caller keeps its generic "Reasoning...".
 */
export const liveCoTTitle = (items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): string | null =>
  filesBeingWritten(items) ?? (isWritten(items.at(-1)) ? null : stepTitle(items, liveThought, originOf, true));

const isWritten = (newest?: ThinkingBlockItem): boolean => newest?.kind === "tool" && isFileBack(newest);

/**
 * `liveCoTTitle` for a place that shows the title alone (a card of the agent
 * map): a thought without a headline gives its first line.
 */
export const latestStepTitle = (items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): string | null =>
  stepTitle(items, thoughtTitle, originOf);

/**
 * The latest step's title, worded as in progress.
 * ``asAction``: a running tool by what it does, not by its step's title.
 */
function stepTitle(
  items: readonly ThinkingBlockItem[],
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
        isBeingWritten(item, args) ? streamingToolTitle(item.name, item.argsText) : null;
      if (streamingTitle) return clipTitle(streamingTitle);
      // A command is titled by what it is for, as its step is.
      if (item.name === "execute") return clipTitle(executeTitle(asToolArgs(args)));
      // Worded by where it stands: "Reviewing your suggestions…", then its outcome.
      if (item.name === REVIEW_SUGGESTIONS_TOOL) return clipTitle(reviewSuggestionsTitle(args, item));
      const look = item.name === DISCOVER_TOOLS ? lookTitle(args, item.result, originOf ?? null) : null;
      const known = look ?? knownToolTitle(item.name, args);
      if (known) return clipTitle(known);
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
      if (!item.type) return i18n.t("chat:cotTitle.delegatingAny");
      return i18n.t("chat:cotTitle.delegatingTo", { name: subagentName(item.type) });
    }
    return null; // an approval or a question: the caller has its own words for those
  }
  return null;
}
