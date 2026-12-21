/**
 * Deep research's turns in a conversation (plan 06) — its card read from an
 * answer's stored card events, and the specs of its two modes for the shared
 * agent-command rules (`agentCommandTurns.ts`). No React.
 *
 * `/research` (Research) and `/deep-research` (Deep research) run one turn on
 * the same hidden `deep-research-v1` agent; the mode only sets its budget.
 * While an answer is the last message, a send without a command goes back to
 * the agent and revises the same report (the bridge passes the report's path
 * on) — in the mode that answer ran in, which its card events name.
 */
import { RESEARCH_PROGRESS_EVENT_TYPE, RESEARCH_REPORT_EVENT_TYPE } from "@/features/inference/agui";
import type { AgentCommandSpec } from "@/features/chat/lib/agentCommandTurns";
import { researchModeLabel } from "@/features/chat/lib/researchView";
import type { MessageOut, ResearchBlock, ResearchCardRef, ResearchMode, RunTimeline } from "@/shared/lib/types";

/** Each mode's command (the catalogue's built-ins, plan 06). */
export const RESEARCH_COMMANDS: Record<ResearchMode, string> = { research: "research", deep: "deep-research" };

const CARD_EVENTS = new Set<string>([RESEARCH_PROGRESS_EVENT_TYPE, RESEARCH_REPORT_EVENT_TYPE]);

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

const modeOf = (value: unknown): ResearchMode | null => (value === "deep" || value === "research" ? value : null);

/** A timeline's research card (one per answer), or null. */
export function researchBlockOf(timeline: RunTimeline | null | undefined): ResearchBlock | null {
  return (timeline?.blocks.find((block) => block.kind === "research") as ResearchBlock | undefined) ?? null;
}

/**
 * An answer's research card as the modes need it: the newest report path and
 * title its card events name, and the mode it ran in (Research unless an event
 * says Deep research), or null when it has none (not a research answer). The
 * live answer reads its folded card (its events are not stored yet).
 */
export function messageResearch(message: MessageOut, liveTimeline?: RunTimeline | null): ResearchCardRef | null {
  const live = researchBlockOf(liveTimeline);
  if (live) return { documentPath: live.documentPath, title: live.title, mode: live.mode ?? "research" };
  let found = false;
  let documentPath: string | null = null;
  let title: string | null = null;
  let mode: ResearchMode = "research";
  for (const event of message.rawEvents ?? []) {
    if (!event || event.type !== "CUSTOM" || !CARD_EVENTS.has(String(event.name))) continue;
    found = true;
    const value = (event.value ?? {}) as Record<string, unknown>;
    documentPath = text(value.documentPath) ?? documentPath;
    title = text(value.title) ?? title;
    mode = modeOf(value.mode) ?? mode;
  }
  return found ? { documentPath, title, mode } : null;
}

/**
 * One mode's turn rules: the shared agent-command rules read through the
 * answers of that mode only, so each answer is followed up in the mode it ran
 * in, and the chip names the mode, not the agent.
 */
export function researchCommandSpec(mode: ResearchMode): AgentCommandSpec<ResearchCardRef> {
  return {
    command: RESEARCH_COMMANDS[mode],
    // The other mode's command runs the same agent: a turn carrying it is a new research, not a follow-up.
    siblingCommands: Object.values(RESEARCH_COMMANDS),
    // Before the research starts there is no card: the answers to the command are still its turns.
    turnWithoutCard: true,
    resultOf: (card) => card.documentPath,
    titleOf: (card) => card.title,
    fallbackName: () => researchModeLabel(mode),
    displayName: () => researchModeLabel(mode),
  };
}

/** An answer's card in `mode`, or null — the other mode's answers are not this mode's turns. */
export function messageResearchIn(mode: ResearchMode) {
  return (message: MessageOut, liveTimeline?: RunTimeline | null): ResearchCardRef | null => {
    const card = messageResearch(message, liveTimeline);
    return card && card.mode === mode ? card : null;
  };
}
