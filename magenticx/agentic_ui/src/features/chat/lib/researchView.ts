/**
 * What the chat's Deep research card shows (plan 06 §5) — pure, so every
 * state is unit-tested without rendering.
 *
 * One research is one card: while the run goes it is the **working card** (the
 * question it is at, one live line, how far it is; the log and the meters live
 * in the details panel); once `RESEARCH_REPORT` arrives the same card is the
 * **report tile**. A run that ended without a report is the same card, compact, with
 * its own line: **answered** (stage `done`, no report: the agent replied in
 * chat — never a failure), **stopped** (the
 * user's Stop: no report event, the run's own status says it; the draft is
 * kept when its path is known), **expired** (the bridge cancelled a pause
 * that outlived its limit, `BRIDGE_RUN_EXPIRED`) or **failed**.
 */
import { Search, Telescope, type LucideIcon } from "lucide-react";

import { canvasDocumentPath } from "@/shared/lib/canvasDocuments";
import { citationHostname } from "@/shared/lib/citations";
import { i18n } from "@/shared/lib/i18n";
import { formatNumber } from "@/shared/lib/i18n/format";
import { isHttpUrl } from "@/shared/lib/schemas";
import { siteHost } from "@/shared/lib/siteIcons";
import type {
  AttachmentOut,
  CitationSource,
  MessageOut,
  ResearchBlock,
  ResearchExhaustedBy,
  ResearchMode,
  ResearchReport,
  ResearchSearchSource,
  ResearchStage,
  RunTimeline,
  ThinkingBlock,
  TimelineTerminalStatus,
  TimelineToolExecution,
} from "@/shared/lib/types";

/** The run the card belongs to: still going, or how it ended (unknown on an old answer). */
export type ResearchRunStatus = "live" | TimelineTerminalStatus | undefined;

export type ResearchCardPhase =
  /** Working: the research card. */
  | "running"
  /** The report is in: the tile. */
  | "tile"
  /** It ended `done` with no report: it answered in chat. */
  | "answered"
  /** The user stopped it before a report. */
  | "stopped"
  /** A `failed` stage, or the run failed. */
  | "failed";

export function researchCardPhase(block: ResearchBlock, run: ResearchRunStatus): ResearchCardPhase {
  if (block.report) return "tile";
  if (block.stage === "failed" || run === "failed") return "failed";
  if (run === "cancelled") return "stopped";
  if (block.stage === "done" || run === "completed") return "answered";
  if (run === "live") return "running";
  // Not live and not ended (a reload mid-run, a dropped stream): it stopped.
  return "stopped";
}

/** The card's status, in words: its accessible name says it on every shape of the card. */
export type ResearchCardStatus =
  | "running"
  | "answered"
  | "updating"
  | "done"
  | "partial"
  | "stopped"
  | "failed";

const STATUS_KEYS = {
  running: "chat:research.status.running",
  answered: "chat:research.status.answered",
  updating: "chat:research.status.updating",
  done: "chat:research.status.done",
  partial: "chat:research.status.partial",
  stopped: "chat:research.status.stopped",
  failed: "chat:research.status.failed",
} as const satisfies Record<ResearchCardStatus, string>;

export function researchStatusLabel(status: ResearchCardStatus): string {
  return i18n.t(STATUS_KEYS[status]);
}

const STAGE_KEYS = {
  searching: "chat:research.stage.searching",
  reading: "chat:research.stage.reading",
  writing: "chat:research.stage.writing",
  done: "chat:research.stage.done",
  failed: "chat:research.stage.failed",
} as const satisfies Record<ResearchStage, string>;

/**
 * The card's stage line: "Searching the web"; after a budget ended the
 * gathering, "Source budget reached · writing the report".
 */
export function researchStageLabel(block: Pick<ResearchBlock, "stage" | "exhaustedBy">): string {
  if (block.exhaustedBy && block.stage === "writing") {
    return i18n.t("chat:research.writingAfterBudget", { reason: exhaustedLabel(block.exhaustedBy) });
  }
  return i18n.t(STAGE_KEYS[block.stage]);
}

const EXHAUSTED_KEYS = {
  sources: "chat:research.exhausted.sources",
  tool_calls: "chat:research.exhausted.tool_calls",
  time: "chat:research.exhausted.time",
  tokens: "chat:research.exhausted.tokens",
} as const satisfies Record<ResearchExhaustedBy, string>;

/** "Source budget reached". */
export function exhaustedLabel(by: ResearchExhaustedBy): string {
  return i18n.t(EXHAUSTED_KEYS[by]);
}

/** Each mode's icon: a search for Research, a telescope for the deeper Deep research. */
export const RESEARCH_MODE_ICONS: Record<ResearchMode, LucideIcon> = { research: Search, deep: Telescope };

/** "Research" or "Deep research": the mode a research ran in (its command), Research when unknown. */
/** "Tavily (MCP)" for the user's server, "OpenAI" for the provider's own search. */
export const researchSearchSourceLabel = (source: ResearchSearchSource): string =>
  source.kind === "mcp" ? i18n.t("chat:research.searchSource.mcp", { name: source.name }) : source.name;

export const researchModeLabel = (mode: ResearchMode | null | undefined): string =>
  i18n.t(mode === "deep" ? "chat:research.mode.deep" : "chat:research.mode.research");

/**
 * The working card's one live line: its newest log line
 * ("Reading eur-lex.europa.eu…"), else the stage's own words.
 */
export function researchLiveLine(block: Pick<ResearchBlock, "stage" | "exhaustedBy" | "log">): string {
  const last = block.log[block.log.length - 1];
  if (!last) return researchStageLabel(block);
  // A line that already ends in punctuation keeps it; otherwise "…" says it is under way.
  return /[.…!?:]$/.test(last.text) ? last.text : `${last.text}…`;
}

/** The site the newest log line names, of those found (the longest: "ec.europa.eu", not "europa.eu"); null when it names none. */
export function readingSite(block: Pick<ResearchBlock, "log">, sites: readonly string[]): string | null {
  const line = block.log[block.log.length - 1]?.text.toLowerCase() ?? "";
  return sites.filter((site) => line.includes(site)).sort((a, b) => b.length - a.length)[0] ?? null;
}

/** How many sources the research has, by the best count known: the report's, the run's, the answer's. */
export function researchSourceCount(block: Pick<ResearchBlock, "report" | "counters">, answerCount: number): number {
  return block.report?.sourceCount ?? Math.max(block.counters?.sources ?? 0, answerCount);
}

export type ResearchQuestion = NonNullable<ResearchBlock["plan"]>["questions"][number];

/**
 * The plan's questions as the working card shows them. While the report is
 * being written no question is looked into any more, so the one the agent left
 * active reads done, as the service itself closes it at the end.
 */
export function researchQuestions(block: Pick<ResearchBlock, "plan" | "stage">): ResearchQuestion[] {
  const questions = block.plan?.questions ?? [];
  if (block.stage !== "writing") return questions;
  return questions.map((question) => (question.status === "active" ? { ...question, status: "done" } : question));
}

/** One piece of the working card's bar: behind, being worked on, or still ahead. */
type ResearchSegment = "done" | "live" | "ahead";

/**
 * The working card's bar, a piece per question (none without a plan). One piece
 * is always live, because a full bar would say the research is over: the active
 * question's, else the first one ahead, else the last (the report is being written).
 */
export function researchSegments(questions: readonly ResearchQuestion[]): ResearchSegment[] {
  const active = questions.findIndex((question) => question.status === "active");
  const ahead = questions.findIndex((question) => question.status === "pending");
  const live = active >= 0 ? active : ahead >= 0 ? ahead : questions.length - 1;
  return questions.map((question, index) =>
    index === live ? "live" : question.status === "pending" ? "ahead" : "done",
  );
}

/**
 * The report's stored file on its answer, or null: the generated attachment at
 * the report's path (by its name in the output folder when it has no path).
 * There is none while the run goes, or in a render without the answer's files.
 */
export function reportAttachment(message: MessageOut | undefined, path: string | null): AttachmentOut | null {
  if (!path) return null;
  const files = (message?.attachments ?? []) as AttachmentOut[];
  return (
    files.find(
      (file) =>
        file.origin === "generated" &&
        Boolean(file.blobId) &&
        canvasDocumentPath({ fileName: file.name, sourcePath: file.sourcePath }) === path,
    ) ?? null
  );
}

/** "2 of 5 done": the plan's trigger line, and the working card's bar in words. */
export function planProgressLabel(block: Pick<ResearchBlock, "plan">): string | null {
  const questions = block.plan?.questions ?? [];
  if (!questions.length) return null;
  const done = questions.filter((question) => question.status === "done").length;
  return i18n.t("chat:research.planProgress", { done, count: questions.length });
}

export type ResearchMeter = {
  id: "sources" | "searches" | "time" | "tokens";
  label: string;
  used: number;
  limit: number;
  /** 0-1, capped. */
  ratio: number;
  /** "12 / 25", "3:10 / 8:00". */
  value: string;
};

/** "3:10" from seconds. */
function clockLabel(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * The budget meters: sources, searches + reads and time against the run's
 * limits (and output tokens with `withTokens`, for the details panel). Empty
 * before the first progress event.
 */
export function researchMeters(
  block: Pick<ResearchBlock, "counters" | "limits">,
  withTokens = false,
): ResearchMeter[] {
  const { counters, limits } = block;
  if (!counters || !limits) return [];
  const meter = (id: ResearchMeter["id"], used: number, limit: number, value: string): ResearchMeter => ({
    id,
    label: i18n.t(`chat:research.meter.${id}`),
    used,
    limit,
    ratio: limit > 0 ? Math.max(0, Math.min(1, used / limit)) : 0,
    value,
  });
  const count = (used: number, limit: number) =>
    i18n.t("chat:research.meterValue", { used: formatNumber(used), limit: formatNumber(limit) });
  const meters = [
    meter("sources", counters.sources, limits.sources, count(counters.sources, limits.sources)),
    meter("searches", counters.toolCalls, limits.toolCalls, count(counters.toolCalls, limits.toolCalls)),
    meter(
      "time",
      counters.elapsedS,
      limits.seconds,
      i18n.t("chat:research.meterValue", { used: clockLabel(counters.elapsedS), limit: clockLabel(limits.seconds) }),
    ),
  ];
  if (withTokens) {
    meters.push(meter("tokens", counters.outputTokens, limits.outputTokens, count(counters.outputTokens, limits.outputTokens)));
  }
  return meters;
}

/** The card's progress, 0-1: full once the report is in. */
export function researchProgress(block: Pick<ResearchBlock, "progress" | "report" | "stage">): number {
  if (block.report || block.stage === "done") return 1;
  return Math.max(0, Math.min(1, block.progress));
}

/** The answer's sources as a list (the `SOURCES` events), valid http(s) pages only, in first-seen order. */
export function answerSources(timeline: Pick<RunTimeline, "sources"> | null | undefined): CitationSource[] {
  return Object.values(timeline?.sources ?? {}).filter((source) => isHttpUrl(source.url));
}

/** One source on the Sources tab: when the report cites it, its number there. */
type ResearchSourceRow = { source: CitationSource; number: number | null };

/**
 * The Sources tab: the sources the report cites first, by their number
 * (`citedIds`, the order of first citation in the report), then the rest in
 * the order the research found them.
 */
export function researchSourceRows(
  block: Pick<ResearchBlock, "report">,
  sources: readonly CitationSource[],
): ResearchSourceRow[] {
  const numbers = new Map((block.report?.citedIds ?? []).map((id, index) => [id, index + 1]));
  const rows = sources.map((source) => ({ source, number: numbers.get(source.id) ?? null }));
  const cited = rows.filter((row) => row.number !== null).sort((a, b) => a.number! - b.number!);
  return [...cited, ...rows.filter((row) => row.number === null)];
}

/** The sites the research found, each once, in the order it found them. */
export function researchSites(sources: readonly CitationSource[]): string[] {
  return [...new Set(sources.map((source) => siteHost(source.url)).filter(Boolean))];
}

/** Which question the work is at, counted from 1; null without a plan. */
export function researchQuestionNumber(questions: readonly ResearchQuestion[]): number | null {
  const live = researchSegments(questions).indexOf("live");
  return live < 0 ? null : live + 1;
}

/**
 * What a finished report left open: "1 still open", or null. It is the report's
 * own list. The plan's statuses are not read for it: the service closes them
 * when the work ends, so a question a budget cut short reads done there, and one
 * the agent never marked reads skipped.
 */
export function researchStillOpen(report: Pick<ResearchReport, "openQuestions">): string | null {
  const count = report.openQuestions.length;
  return count ? i18n.t("chat:research.stillOpen", { count }) : null;
}

/**
 * The source a research log line is about, when the line names one of the
 * answer's sites ("Reading eur-lex.europa.eu — …"): the Activity tab shows that
 * site's logo beside it. Only a host the answer's sources really have — a
 * line that names none keeps its dot.
 */
export function logLineSite(text: string, sources: readonly CitationSource[]): string | null {
  const lowered = text.toLowerCase();
  for (const source of sources) {
    const host = citationHostname(source.url).toLowerCase();
    if (host && lowered.includes(host)) return source.url;
  }
  return null;
}

/** "12 sources · 9 cited". */
export function reportCountsLabel(report: { sourceCount: number; citedCount: number }): string {
  return [
    i18n.t("chat:research.sourceCount", { count: report.sourceCount }),
    i18n.t("chat:research.citedCount", { count: report.citedCount }),
  ].join(" · ");
}

/**
 * The answer's tool steps (searches, page reads, file writes): the research
 * card replaces them in the chat, and its details panel's Activity tab shows
 * them. In run order.
 */
export function researchToolSteps(timeline: Pick<RunTimeline, "blocks"> | null | undefined): TimelineToolExecution[] {
  const steps: TimelineToolExecution[] = [];
  for (const block of timeline?.blocks ?? []) {
    if (block.kind !== "thinking") continue;
    for (const item of (block as ThinkingBlock).items) if (item.kind === "tool") steps.push(item);
  }
  return steps;
}
