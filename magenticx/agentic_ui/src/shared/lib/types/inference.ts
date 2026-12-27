// ------------------------------------------------------
// Inference Run Schemas
// ------------------------------------------------------
import type { ConversationDetail, ConversationSummary } from "./conversations";
import type { MessageIn, MessageOut } from "./messages";
import type { RunTimeline } from "./timeline";
import type { ClientClock, ContextPart, EffortLevel, QueuedMessage } from "../schemas";

export type { ClientClock };

export type InferenceRunStatus =
  "queued" | "running" | "cancelling" | "completed" | "cancelled" | "failed";

export type InferenceRun = {
  id: string;
  userId: string;
  conversationId: string;
  assistantMessageId: string;
  parentMessageId?: string | null;
  status: InferenceRunStatus | string;
  // Set when this run was produced by a scheduled-task fire (lets the UI tie a
  // live run back to its task for the "running" badge).
  scheduledTaskId?: string | null;
  messagePath: string[];
  content?: string | null;
  thinking?: string[] | null;
  rawEvents?: Record<string, any>[];
  inputTokens?: number | null;
  outputTokens?: number | null;
  // The rest of the run's usage (plan: usage metrics). Summed over the run:
  // cached and reasoning tokens, time in the model. The main agent's context
  // on its last call: prompt size of the model's window, where it compacts.
  cachedInputTokens?: number;
  reasoningTokens?: number;
  modelLatencyMs?: number;
  contextTokens?: number;
  // What filled contextTokens, by part (adding up to it); absent on older answers.
  contextBreakdown?: ContextPart[];
  contextWindow?: number;
  compactionPercent?: number;
  modelName?: string;
  // Inference metrics (plan 41), absent on answers from before them. Cost is
  // micro-USD for the priced calls; `unpricedCalls` used a model with no price.
  // `truncatedCalls` ended at the output limit. `firstTokenMs` is the wait from
  // the run's start to the answer's first words; `ttftMs`/`ttftCalls` sum the
  // per-call first-token waits, and `genOutputTokens` over `genMs` is the
  // output speed of the calls that streamed.
  costMicros?: number;
  unpricedCalls?: number;
  truncatedCalls?: number;
  firstTokenMs?: number;
  ttftMs?: number;
  ttftCalls?: number;
  genMs?: number;
  genOutputTokens?: number;
  pendingInterrupts?: number;
  errorMessage?: string | null;
  startedAt: Date;
  completedAt?: Date | null;
  cancelRequestedAt?: Date | null;
  updatedAt: Date;
  timeline?: RunTimeline;
};

export type InferenceStartMode = "new" | "send" | "edit" | "retry" | "shared_continue";

export type InferenceStartRequest = {
  mode: InferenceStartMode;
  agentId?: string;
  isPrivate?: boolean;
  title?: string;
  sharedConversationToken?: string;
  conversationId?: string;
  /** New only: nest it under this conversation, which it knows up to `messageId` (`/btw`). */
  nestedIn?: { conversationId: string; messageId: string };
  parentMessageId?: string;
  targetMessageId?: string;
  messagePath?: string[];
  message?: MessageIn;
  /** Edit only: the edited message's uploads to carry onto the new one. */
  keepAttachmentIds?: string[];
  /**
   * Retry only: the effort of a retry handed to another agent (the picker's).
   * Every other mode carries its effort on `message.effort`.
   */
  effort?: EffortLevel;
};

/**
 * The start request's wire body: the request plus the browser's clock context
 * (`clientClock()`), which the API layer adds to every start.
 */
export type InferenceStartBody = Partial<InferenceStartRequest> & ClientClock & { mode: InferenceStartMode };

export type InferenceStartResponse = {
  detail: ConversationDetail;
  summary: ConversationSummary;
  run: InferenceRun;
  message: MessageOut;
};

/**
 * A send that may be queued (plan 41 §3.6): the run started, or — the
 * conversation had a run going — the message is held as its one queued message.
 */
export type InferenceStartOutcome =
  | { queued: false; response: InferenceStartResponse }
  | { queued: true; queuedMessages: QueuedMessage[] };

/**
 * A pending human-in-the-loop interrupt as the approval and ask-user cards
 * take it: the main run's (the composer takeover) or a sub-agent task's (its
 * card inline in the task).
 */
export type HitlInterrupt = {
  // LangGraph interrupt's unique id — distinguishes consecutive HITLs that
  // share the same conversation thread_id, so each is tracked and resolved on
  // its own rather than per-thread.
  interruptId: string;
  threadId: string;
  content: unknown;
};

/** The user's decision on one gated call: one per action_request, in order. */
export type HitlActionDecision = { decision: "approve" | "reject"; reason?: string };

// Wire frames from the inference run stream. "snapshot" carries the full
// state (terminal runs: DB-built run+message; in-flight runs: run.rawEvents
// holds the coalesced log so far). "events" carries the new seq-stamped AG-UI
// events of one upstream chunk plus run meta. "update" is client-local only —
// REST responses (cancel/resume) merged through the same code path.
export type InferenceRunEvent = {
  type: "snapshot" | "update" | "terminal" | "events";
  run: InferenceRun;
  message?: MessageOut | null;
  summary?: ConversationSummary | null;
  events?: Record<string, any>[];
};
