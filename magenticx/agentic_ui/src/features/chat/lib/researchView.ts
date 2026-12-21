/**
 * What the chat's Deep research card shows (plan 06 §5) — pure, so every
 * state is unit-tested without rendering.
 *
 * One research is one card: while the run goes it is a compact **row** (its
 * title and one live line; everything else lives in the details sheet); once
 * `RESEARCH_REPORT` arrives it is the **report tile**, a document tile like a
 * presented file's. A run that ended without a report is the same row with
 * its own line: **answered** (stage `done`, no report: the agent replied in
 * chat — never a failure), **stopped** (the
 * user's Stop: no report event, the run's own status says it; the draft is
 * kept when its path is known), **expired** (the bridge cancelled a pause
 * that outlived its limit, `BRIDGE_RUN_EXPIRED`) or **failed**.
 */
import { citationHostname } from "@/shared/lib/citations";
import { i18n } from "@/shared/lib/i18n";
import { formatNumber } from "@/shared/lib/i18n/format";
import { isHttpUrl } from "@/shared/lib/schemas";
import type {
  CitationSource,
  ResearchBlock,
  ResearchDepth,
  ResearchExhaustedBy,
  ResearchStage,
  ResearchTemplate,
  ResearchTier,
  RunTimeline,
  ThinkingBlock,
  TimelineTerminalStatus,
  TimelineToolExecution,
} from "@/shared/lib/types";

/** The research row's and report tile's width on a wide screen (px); a phone gets the message's width. */
export const RESEARCH_CARD_WIDTH = 480;

/** The run the card belongs to: still going, or how it ended (unknown on an old answer). */
export type ResearchRunStatus = "live" | TimelineTerminalStatus | undefined;

export type ResearchCardPhase =
  /** Working: the research card. */
  | "running"
  /** Paused on the user (its questions, or the plan to start). */
  | "waiting"
  /** The report is in: the tile. */
  | "tile"
  /** It ended `done` with no report: it answered in chat. */
  | "answered"
  /** The user stopped it before a report. */
  | "stopped"
  /** The bridge cancelled a pause that outlived its limit. */
  | "expired"
  /** A `failed` stage, or the run failed. */
  | "failed";

export function researchCardPhase(block: ResearchBlock, run: ResearchRunStatus): ResearchCardPhase {
  if (block.report) return "tile";
  if (block.expiredAfter !== null) return "expired";
  if (block.stage === "failed" || run === "failed") return "failed";
  if (run === "cancelled") return "stopped";
  // A paused run (on the user) is neither live nor ended: it waits.
  if (block.stage === "waiting") return run === "completed" ? "answered" : "waiting";
  if (block.stage === "done" || run === "completed") return "answered";
  if (run === "live") return "running";
  // Not live and not ended (a reload mid-run, a dropped stream): it stopped.
  return "stopped";
}

/** The card's status, in words: its accessible name says it on every shape of the card. */
export type ResearchCardStatus =
  | "running"
  | "answered"
  | "waiting"
  | "updating"
  | "done"
  | "partial"
  | "stopped"
  | "expired"
  | "failed";

const STATUS_KEYS = {
  running: "chat:research.status.running",
  answered: "chat:research.status.answered",
  waiting: "chat:research.status.waiting",
  updating: "chat:research.status.updating",
  done: "chat:research.status.done",
  partial: "chat:research.status.partial",
  stopped: "chat:research.status.stopped",
  expired: "chat:research.status.expired",
  failed: "chat:research.status.failed",
} as const satisfies Record<ResearchCardStatus, string>;

export function researchStatusLabel(status: ResearchCardStatus): string {
  return i18n.t(STATUS_KEYS[status]);
}

const STAGE_KEYS = {
  clarifying: "chat:research.stage.clarifying",
  waiting: "chat:research.stage.waiting",
  planning: "chat:research.stage.planning",
  searching: "chat:research.stage.searching",
  reading: "chat:research.stage.reading",
  writing: "chat:research.stage.writing",
  done: "chat:research.stage.done",
  failed: "chat:research.stage.failed",
} as const satisfies Record<ResearchStage, string>;

/**
 * The card's stage line: "Searching the web"; while waiting, what on ("Waiting
 * for your answers" / "Waiting for you to start the plan"); after a budget
 * ended the gathering, "Source budget reached · writing the report".
 */
export function researchStageLabel(block: Pick<ResearchBlock, "stage" | "waitingFor" | "exhaustedBy">): string {
  if (block.stage === "waiting") {
    return block.waitingFor === "plan"
      ? i18n.t("chat:research.waitingPlan")
      : i18n.t("chat:research.waitingAnswers");
  }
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

const DEPTH_KEYS = {
  quick: "chat:research.depth.quick",
  standard: "chat:research.depth.standard",
  deep: "chat:research.depth.deep",
} as const satisfies Record<ResearchDepth, string>;

export const depthLabel = (depth: ResearchDepth): string => i18n.t(DEPTH_KEYS[depth]);

const TEMPLATE_KEYS = {
  executive_summary: "chat:research.template.executive_summary",
  annotated_bibliography: "chat:research.template.annotated_bibliography",
  comparison_matrix: "chat:research.template.comparison_matrix",
  decision_memo: "chat:research.template.decision_memo",
} as const satisfies Record<ResearchTemplate, string>;

export const templateLabel = (template: ResearchTemplate): string => i18n.t(TEMPLATE_KEYS[template]);

/**
 * The card's one live line (the running row, plan 06 A): while it waits, what
 * on ("Waiting for your answers"); while it runs, its newest log line
 * ("Reading eur-lex.europa.eu…"), else the stage's own words.
 */
export function researchLiveLine(block: Pick<ResearchBlock, "stage" | "waitingFor" | "exhaustedBy" | "log">): string {
  if (block.stage === "waiting") return researchStageLabel(block);
  const last = block.log[block.log.length - 1];
  if (!last) return researchStageLabel(block);
  // A line that already ends in punctuation keeps it; otherwise "…" says it is under way.
  return /[.…!?:]$/.test(last.text) ? last.text : `${last.text}…`;
}

/** How many sources the research has, by the best count known: the report's, the run's, the answer's. */
export function researchSourceCount(block: Pick<ResearchBlock, "report" | "counters">, answerCount: number): number {
  return block.report?.sourceCount ?? Math.max(block.counters?.sources ?? 0, answerCount);
}

/** "2 of 5 done" for the plan's trigger line. */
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
export function clockLabel(seconds: number): string {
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

/** One source on the Sources tab: its tier and, when the report cites it, its number there. */
export type ResearchSourceRow = { source: CitationSource; tier: ResearchTier; number: number | null };

const TIER_ORDER: readonly ResearchTier[] = ["primary", "reputable", "other"];

/**
 * The Sources tab, one card per source: the ones the report cites first, by
 * their number (`citedIds`, the order of first citation in the report), then
 * the rest by trust tier (`sourceTiers`; a source never tiered reads as
 * `other`), each tier in the order the research found them.
 */
export function researchSourceRows(
  block: Pick<ResearchBlock, "tiers" | "report">,
  sources: readonly CitationSource[],
): ResearchSourceRow[] {
  const numbers = new Map((block.report?.citedIds ?? []).map((id, index) => [id, index + 1]));
  const rows = sources.map((source) => ({
    source,
    tier: block.tiers[source.id] ?? "other",
    number: numbers.get(source.id) ?? null,
  }));
  const cited = rows.filter((row) => row.number !== null).sort((a, b) => a.number! - b.number!);
  const rest = TIER_ORDER.flatMap((tier) => rows.filter((row) => row.number === null && row.tier === tier));
  return [...cited, ...rest];
}

/** "Primary", "Reputable", "Other". */
export function tierLabel(tier: ResearchTier): string {
  return i18n.t(`chat:research.tier.${tier}`);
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
