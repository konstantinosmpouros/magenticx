/**
 * Deep research's turns in a conversation (plan 06) — its card read from an
 * answer's stored card events, and its spec for the shared agent-command
 * rules (`agentCommandTurns.ts`). No React.
 *
 * `/research` runs one turn on the hidden `deep-research-v1` agent; while its
 * answer is the last message, a send without a command goes back to it and
 * revises the same report (the bridge passes the report's path on).
 */
import { i18n } from "@/shared/lib/i18n";
import { RESEARCH_PROGRESS_EVENT_TYPE, RESEARCH_REPORT_EVENT_TYPE } from "@/features/inference/agui";
import type { AgentCommandSpec } from "@/features/chat/lib/agentCommandTurns";
import type { MessageOut, ResearchBlock, ResearchCardRef, RunTimeline } from "@/shared/lib/types";

/** The `/research` command's name (the catalogue's built-in, plan 06). */
export const RESEARCH_COMMAND = "research";

const CARD_EVENTS = new Set<string>([RESEARCH_PROGRESS_EVENT_TYPE, RESEARCH_REPORT_EVENT_TYPE]);

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** A timeline's research card (one per answer), or null. */
export function researchBlockOf(timeline: RunTimeline | null | undefined): ResearchBlock | null {
  return (timeline?.blocks.find((block) => block.kind === "research") as ResearchBlock | undefined) ?? null;
}

/**
 * An answer's research card as the mode needs it: the newest report path and
 * title its card events name, or null when it has none (not a research answer).
 * The live answer reads its folded card (its events are not stored yet).
 */
export function messageResearch(message: MessageOut, liveTimeline?: RunTimeline | null): ResearchCardRef | null {
  const live = researchBlockOf(liveTimeline);
  if (live) return { documentPath: live.documentPath, title: live.title };
  let found = false;
  let documentPath: string | null = null;
  let title: string | null = null;
  for (const event of message.rawEvents ?? []) {
    if (!event || event.type !== "CUSTOM" || !CARD_EVENTS.has(String(event.name))) continue;
    found = true;
    const value = (event.value ?? {}) as Record<string, unknown>;
    documentPath = text(value.documentPath) ?? documentPath;
    title = text(value.title) ?? title;
  }
  return found ? { documentPath, title } : null;
}

/** Deep research's turn rules: the shared agent-command rules read through its cards. */
export const RESEARCH_COMMAND_SPEC: AgentCommandSpec<ResearchCardRef> = {
  command: RESEARCH_COMMAND,
  resultOf: (card) => card.documentPath,
  titleOf: (card) => card.title,
  fallbackName: () => i18n.t("chat:deepResearch.name"),
};
