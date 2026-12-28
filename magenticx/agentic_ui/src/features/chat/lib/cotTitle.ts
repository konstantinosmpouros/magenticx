import { i18n } from "@/shared/lib/i18n";
import type { ThinkingBlockItem } from "@/shared/lib/types";

import type { McpToolOriginOf } from "./mcpToolDirectory";
import { mcpToolTitle } from "./mcpToolPresentation";

import { executeTitle, failureLead, stepFailed, streamingToolTitle } from "./toolOutcome";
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
import { stepDone, stepsSummary } from "./workSummary";

/** Longest live title before it is clipped with an ellipsis. */
const MAX_TITLE = 72;

const clipTitle = (text: string): string =>
  text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…` : text;

/**
 * A thought's headline. A reasoning model's summary part opens with a bold
 * title (`**Weighing the sources**\n\n…`): that title. Any other thought: its
 * first line, without markdown markers. Empty when there is no text yet.
 */
export const thoughtTitle = (text: string): string => {
  const bold = /^\s*\*\*(.+?)\*\*/.exec(text);
  if (bold) return clipTitle(bold[1].trim());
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

/** A step that failed or was turned down: it must not name the finished block. */
const isFailedStep = (item: ThinkingBlockItem): boolean =>
  item.kind === "tool" && (stepFailed(item) || item.approval?.status === "rejected");

/**
 * What a finished chain of thought keeps as its title: what it did. Several
 * things done are counted ("Read 3 files, ran 2 commands", `stepsSummary`);
 * one alone is named ("Read report.pdf", "Used Tavily · Search", a command's
 * description), whatever was thought after it. A block that only thought keeps
 * its last thought's headline. Failed or rejected steps are skipped (a failed
 * update must not read "Update a background task"); a block of nothing but
 * failures says what could not be done ("Couldn't start the analyst
 * sub-agent"). Null when nothing names it; the caller falls back to "Thought
 * for Xs".
 */
export const finalCoTTitle = (items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): string | null => {
  const summary = stepsSummary(items, originOf);
  if (summary) return summary;
  const done = items.filter(stepDone);
  const title = stepTitle(done.length ? done : items.filter((item) => !isFailedStep(item)), true, originOf);
  if (title) return title;
  const failed = [...items].reverse().find(isFailedStep);
  if (!failed || failed.kind !== "tool") return null;
  return clipTitle(failureLead(failed, asToolArgs(parseToolArgs(failed.argsText)), toolTitle(failed.name, parseToolArgs(failed.argsText))));
};

/**
 * What a live chain of thought says it is doing: its latest step, while the
 * block still runs. A thought → its headline; a tool call → its step title
 * where the tool is known ("Read report.pdf"), else "Using <tool>"; a hand-off
 * → "Delegating to the … sub-agent". Null when there is nothing to say yet —
 * the caller keeps its generic "Reasoning...".
 */
export const liveCoTTitle = (items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): string | null =>
  stepTitle(items, false, originOf);

/** The latest step's title, worded as in progress or (``done``) as done. */
function stepTitle(
  items: readonly ThinkingBlockItem[],
  done: boolean,
  originOf?: McpToolOriginOf | null,
): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === "thought") {
      const title = thoughtTitle(item.text);
      if (title) return title;
      continue;
    }
    if (item.kind === "tool") {
      const args = parseToolArgs(item.argsText);
      // Arguments still arriving: words, never the partial JSON ("Writing summary.md…").
      const streamingTitle =
        item.state === "input-streaming" && typeof args === "string" ? streamingToolTitle(item.name, item.argsText) : null;
      if (streamingTitle) return clipTitle(streamingTitle);
      // A command is titled by what it is for, as its step is.
      if (item.name === "execute") return clipTitle(executeTitle(asToolArgs(args)));
      // Worded by where it stands: "Reviewing your suggestions…", then its outcome.
      if (item.name === REVIEW_SUGGESTIONS_TOOL) return clipTitle(reviewSuggestionsTitle(args, item));
      const known = knownToolTitle(item.name, args);
      if (known) return clipTitle(known);
      // An MCP server's tool, named as its step is: "Used Charts · Render team charts".
      const origin = originOf?.(item.name);
      if (origin) {
        const name = mcpToolTitle(origin.tool, origin.serverName);
        return clipTitle(done ? i18n.t("chat:cotTitle.used", { name }) : i18n.t("chat:cotTitle.using", { name }));
      }
      const title = toolTitle(item.name, args);
      // A tool that is not ours reads as words, not `fetch_weather`.
      const name = title === item.name ? humaniseName(item.name) : title;
      return clipTitle(done ? i18n.t("chat:cotTitle.used", { name }) : i18n.t("chat:cotTitle.using", { name }));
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
