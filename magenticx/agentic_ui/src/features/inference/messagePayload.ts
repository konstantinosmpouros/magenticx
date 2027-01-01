import type {
  AgentEffortChoice,
  AttachmentIn,
  CanvasEditRef,
  CommandRef,
  EffortLevel,
  MessageIn,
  MessageOut,
  PageAskRef,
} from "@/shared/lib/types";

/**
 * The user message of an inference start (modes new, send, edit and
 * shared_continue, and the queued send). `effort` goes on the wire only when
 * one is given — never as an empty key — so an agent whose model takes no
 * effort never receives one.
 */
export function buildUserMessage({
  parentMessageId,
  content,
  attachments,
  command,
  effort,
  canvasEdit,
  pageAsk,
}: {
  parentMessageId: string | null;
  content?: string;
  attachments?: AttachmentIn[];
  command?: CommandRef;
  effort?: EffortLevel | null;
  /** Ask agent on a canvas selection (plan 44, Phase 4.3). */
  canvasEdit?: CanvasEditRef;
  /** The part of a live page it is about (the ask bar). */
  pageAsk?: PageAskRef;
}): MessageIn {
  return {
    sender: "user",
    parentMessageId,
    content,
    ...(attachments !== undefined ? { attachments } : {}),
    ...(command ? { command } : {}),
    ...(effort ? { effort } : {}),
    ...(canvasEdit ? { canvasEdit } : {}),
    ...(pageAsk ? { pageAsk } : {}),
  };
}

/**
 * The effort a spoken turn runs with: reasoning off. A model without "none"
 * runs on its lowest level (the agents service's `nearest_effort`), so voice
 * mode answers as fast as the agent's model can.
 */
export const VOICE_EFFORT: EffortLevel = "none";

/** The picked effort when the run goes to the agent it was picked for; otherwise none. */
export function effortForAgent(
  choice: AgentEffortChoice | null | undefined,
  agentId: string | null | undefined,
): EffortLevel | undefined {
  return choice && agentId && choice.agentId === agentId ? (choice.level ?? undefined) : undefined;
}

/**
 * The agent a retry or an edit runs with. Like a send, it goes to the header
 * picker's agent; with none picked the bridge keeps the agent of the original
 * answer (`originalAgentId`). `changed` is true when that is not the agent
 * that answered before — the "Try again with …" case.
 */
export function rerunAgent(
  pickerAgentId: string | null | undefined,
  originalAgentId: string | null | undefined,
): { agentId: string | null; changed: boolean } {
  const agentId = pickerAgentId || originalAgentId || null;
  return { agentId, changed: Boolean(pickerAgentId) && pickerAgentId !== originalAgentId };
}

/**
 * The effort an edited message runs with. The composer's pick decides
 * whenever the edit goes to the agent it was picked for — always the case
 * once the picker's agent answers, exactly as on a send (no level: none);
 * otherwise (no agent picked, the original agent answers) the edit keeps the
 * effort the original was sent with, like it keeps its command.
 */
export function effortForEdit(
  choice: AgentEffortChoice | null | undefined,
  target: MessageOut,
  runAgentId: string | null | undefined,
): EffortLevel | undefined {
  if (choice && runAgentId && choice.agentId === runAgentId) {
    return choice.level ?? undefined;
  }
  return target.effort ?? undefined;
}
