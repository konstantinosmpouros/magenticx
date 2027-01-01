import { i18n } from "@/shared/lib/i18n";

import { toastStartError } from "./inferenceErrors";
import { convertFileAttachments, escapeRegExp } from "@/shared/lib/utils";
import { validateAttachmentsForUpload } from "@/shared/lib/uploadGuards";
import type {
  Agent,
  AgentEffortChoice,
  CanvasEditRef,
  CommandRef,
  ConversationDetail,
  EditAttachments,
  EffortLevel,
  MessageIn,
  MessageOut,
  InferenceStartOutcome,
  InferenceStartRequest,
  InferenceStartResponse,
  PageAskRef,
  QueuedMessage,
  ToastFn,
} from "@/shared/lib/types";
import type { MutableRefObject, Dispatch, SetStateAction } from "react";
import { updateSession } from "@/shared/lib/authStorage";
import { withQuote, type ComposerQuote } from "@/shared/lib/quote";
import { buildUserMessage, effortForAgent, effortForEdit, rerunAgent, VOICE_EFFORT } from "./messagePayload";

// Inference handlers own every flow that starts an agent run:
// send, edit-submit, retry, and stop-streaming.
/** `text` without the first `/name` that stands as its own word. The name comes
 *  from the command catalog over the network, so it is escaped rather than
 *  trusted to be command-shaped: a stray `(`, `+` or `*` must not break the
 *  pattern or make it backtrack. */
const withoutCommandWord = (text: string, name: string): string =>
  text
    .replace(new RegExp(`(^|\\s)/${escapeRegExp(name)}(?=\\s|$)`), "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

type SetConversationMessages = (updater: (prev: MessageOut[]) => MessageOut[]) => void;

// Input-bar send flow dependencies.
type InferenceCtx = {
  userId: string | null;
  selectedAgent: string;
  isPrivateMode: boolean;
  messages: MessageOut[];
  attachments: File[];
  agents: Agent[];
  currentConversation: ConversationDetail | null;
  /** The draft, or a getter for it: the shell passes a getter so it reads the
   *  draft when the send runs instead of holding a copy (plan 45). */
  currentMessage: string | (() => string);
  /** The slash command picked for this send (plan 35), if any. */
  pendingCommand: CommandRef | null;
  /**
   * Plan 50 R10 / plan 06, an agent-command mode: the hidden agent's id
   * (Workflow builder, Deep research) while its answer is the conversation's
   * last message. A send without a command then goes to that agent (a
   * follow-up that continues the same draft or report) rather than to the
   * picker's agent; null for a normal turn.
   */
  followUpAgentId?: string | null;
  /**
   * Plan 50 R10 / plan 06: the command a composer mode adds when the draft
   * has none — `/workflow` or `/research` while that mode is armed from the
   * "+" menu. Never put back into `pendingCommand` (which mirrors the draft's
   * own `/name`).
   */
  modeCommand?: CommandRef | null;
  /** The composer's effort pick; sent only when the run goes to the agent it is for. */
  effort?: AgentEffortChoice | null;
  isSendingMessage?: boolean;
  sharedConversationToken?: string;

  // setters
  setMessages: (
    updater: (prev: MessageOut[]) => MessageOut[],
  ) => void | ((v: MessageOut[]) => void);
  setCurrentMessage: Dispatch<SetStateAction<string>>;
  /** The part of an answer the composer's message is about, read when the send runs. */
  getQuote: () => ComposerQuote | null;
  setQuote: (quote: ComposerQuote | null) => void;
  setPendingCommand: (v: CommandRef | null) => void;
  setAttachments: (v: File[] | ((prev: File[]) => File[])) => void;
  setIsSendingMessage: (v: boolean) => void;
  setCurrentConversation: Dispatch<SetStateAction<ConversationDetail | null>>;
  setConversations: (updater: (prev: any[]) => any[]) => void;
  toast: ToastFn;

  // thinking
  setThinkingState: (updater: any) => void;
  // UI transition indicator between persistence and thinking start
  setShowAiTransition?: (v: boolean) => void;
  streamAbortRef: MutableRefObject<AbortController | null>;
  persistUIState?: () => void;
  beginInferenceRun: (request: InferenceStartRequest) => Promise<InferenceStartResponse>;
  stopActiveInferenceRun?: () => void | Promise<void>;
  /**
   * Plan 41 §3.6: a run is going in this conversation, and a send is queued
   * rather than refused. Only for a persisted conversation. Every send there
   * goes through `queueInferenceSend`, since a run may be going that only
   * another of the user's screens knows; a 202 hands the held message to
   * `onMessageQueued` (the composer's chip).
   */
  isConversationStreaming?: boolean;
  /** Put a conversation that was just started on screen, at its own address. */
  openStartedConversation?: (detail: ConversationDetail) => void;
  queueInferenceSend?: (request: InferenceStartRequest) => Promise<InferenceStartOutcome>;
  onMessageQueued?: (messages: QueuedMessage[]) => void;
};

// Edit flow dependencies for turning a user message edit into a fresh branch.
type MessageEditHandlersCtx = {
  userId: string | null;
  currentConversation: ConversationDetail | null;
  setConversationMessages: SetConversationMessages;
  setCurrentConversation: (updater: any) => void;
  setConversations: (updater: (prev: any[]) => any[]) => void;
  toast: ToastFn;
  setThinkingState: (updater: any) => void;
  setShowAiTransition?: (v: boolean) => void;
  streamAbortRef: MutableRefObject<AbortController | null>;
  rootBranchKey: string;
  setBranchSelections: Dispatch<SetStateAction<Record<string, number>>>;
  setIsSendingMessage?: (value: boolean) => void;
  persistUIState?: () => void;
  beginInferenceRun: (request: InferenceStartRequest) => Promise<InferenceStartResponse>;
  /** The composer's effort pick; see `effortForEdit` for when an edit uses it. */
  effort?: AgentEffortChoice | null;
  /** The header picker's agent (an active one), which the edit runs with; null → the original's. */
  pickerAgentId?: string | null;
};

// Retry flow dependencies for starting a fresh AI sibling under the same parent prompt.
type RetryHandlersCtx = {
  userId: string | null;
  currentConversation: ConversationDetail | null;
  setConversationMessages: SetConversationMessages;
  setCurrentConversation: (updater: any) => void;
  setConversations: (updater: (prev: any[]) => any[]) => void;
  toast: ToastFn;
  setThinkingState: (updater: any) => void;
  setShowAiTransition?: (v: boolean) => void;
  streamAbortRef: MutableRefObject<AbortController | null>;
  rootBranchKey: string;
  setBranchSelections: Dispatch<SetStateAction<Record<string, number>>>;
  setIsSendingMessage?: (value: boolean) => void;
  persistUIState?: () => void;
  beginInferenceRun: (request: InferenceStartRequest) => Promise<InferenceStartResponse>;
  /** The header picker's agent (an active one), which the retry runs with; null → the original's. */
  pickerAgentId?: string | null;
  /** The composer's effort pick: a retry handed to the picker's agent runs with it, like a send. */
  effort?: AgentEffortChoice | null;
};

// Resolve the lineage from the root message to a specific node.
// Streaming needs this so optimistic UI state matches the branch that the backend is answering on.
const buildPathToMessage = (messages: MessageOut[], messageId: string | null): string[] => {
  if (!messageId) return [];
  const map = new Map(messages.map((m) => [m.id, m]));
  const path: string[] = [];
  let current: MessageOut | undefined = map.get(messageId);
  while (current) {
    path.unshift(current.id);
    if (!current.parentMessageId) {
      break;
    }
    current = map.get(current.parentMessageId);
  }
  return path;
};

/** An id for an optimistic row; `temp-` marks it as not stored yet everywhere in the chat. */
const tempMessageId = (now: Date): string =>
  `temp-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * Move the chat onto the branch an edit or a retry is about to create, before
 * the server has it: `row` (the edited prompt, or an empty placeholder for the
 * retried answer) joins its parent's children as the newest sibling and is
 * selected at once. The old branch's later messages leave the screen and the
 * reply-wait orb, shown right after, sits under the new branch instead of the
 * old one. The stored detail replaces the row when the run starts (it lands at
 * the same index, as the newest sibling); the returned undo takes it back out
 * and restores the selection when the start fails.
 */
const showOptimisticBranch = ({
  row,
  parentKey,
  siblingCount,
  setConversationMessages,
  setBranchSelections,
}: {
  row: MessageOut;
  parentKey: string;
  siblingCount: number;
  setConversationMessages: SetConversationMessages;
  setBranchSelections: Dispatch<SetStateAction<Record<string, number>>>;
}): (() => void) => {
  let previous: number | undefined;
  setConversationMessages((prev) => [...prev, row]);
  setBranchSelections((prev) => {
    previous = prev[parentKey];
    return { ...prev, [parentKey]: siblingCount };
  });
  return () => {
    setConversationMessages((prev) => prev.filter((m) => m.id !== row.id));
    setBranchSelections((prev) => {
      // Someone picked another branch meanwhile: leave their choice alone.
      if (prev[parentKey] !== siblingCount) return prev;
      const next = { ...prev };
      if (previous === undefined) delete next[parentKey];
      else next[parentKey] = previous;
      return next;
    });
  };
};

// Main entry point for the composer. This wires optimistic user messages,
// placeholder AI rows, and the AG-UI stream into one send pipeline.
export function createInferenceHandlers(ctx: InferenceCtx) {
  const {
    userId,
    selectedAgent,
    isPrivateMode,
    messages,
    attachments,
    agents,
    currentConversation,
    setMessages,
    setCurrentMessage,
    setAttachments,
    setIsSendingMessage,
    setCurrentConversation,
    toast,
    setThinkingState,
    setShowAiTransition,
    streamAbortRef,
    sharedConversationToken,
    persistUIState,
    beginInferenceRun,
    stopActiveInferenceRun,
    queueInferenceSend,
    onMessageQueued,
  } = ctx;

  const resolveLastPersistedMessageId = () => {
    // Ignore optimistic temp rows when selecting the parent for a new server-side message.
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const candidate = messages[i];
      const id = candidate?.id;
      if (!id) continue;
      if (String(id).startsWith("temp-")) continue;
      return id;
    }
    return null;
  };

  /**
   * Send the composer's message — or, from voice mode, `voiceText`: a spoken
   * turn, sent through this same path (queue, branch, new conversation, the
   * agent run) without touching the composer's draft, command or attachments.
   */
  const handleSendMessage = async (voiceText?: string) => {
    const fromVoice = typeof voiceText === "string";
    const currentMessage = fromVoice
      ? voiceText.trim()
      : typeof ctx.currentMessage === "function"
        ? ctx.currentMessage()
        : ctx.currentMessage;
    // A slash command lasts this one send; it may run with no text (`/summarize`).
    const draftCommand = fromVoice ? undefined : (ctx.pendingCommand ?? undefined);
    // The draft's own `/name` wins; else the composer mode's (armed `/workflow`, `/research`).
    const command = draftCommand ?? (fromVoice ? undefined : (ctx.modeCommand ?? undefined));
    // A spoken turn carries no attachments: the composer's stay where they are.
    const sendAttachments = fromVoice ? [] : attachments;
    // A spoken turn runs with reasoning off ("none"; a model without it runs
    // on its lowest level): a conversation can't wait for the model to think.
    const effortFor = (agentId: string | null | undefined): EffortLevel | undefined =>
      fromVoice ? VOICE_EFFORT : effortForAgent(ctx.effort, agentId);
    // The `/name` in the draft is the composer's highlight, nothing more: the
    // command travels as `message.command`, and the prompt is the text without
    // it. The draft itself stays whole, so a failed send restores it as typed.
    // A mode's command is not in the text: there is nothing to take out.
    // The quote goes in the text, in front of the question.
    const quote = fromVoice ? null : ctx.getQuote();
    const promptText = withQuote(
      quote?.text,
      draftCommand ? withoutCommandWord(currentMessage, draftCommand.name) : currentMessage,
    );

    // Ignore empty sends and duplicate submissions while another send is still in flight.
    if (!currentMessage && sendAttachments.length === 0 && !command) return;
    if (ctx.isSendingMessage) return;

    // Asked in a side chat: this conversation stays as it is.
    const askedFrom = quote?.aside && currentConversation?.id ? resolveLastPersistedMessageId() : null;
    if (askedFrom) {
      setCurrentMessage("");
      ctx.setPendingCommand(null);
      setAttachments([]);
      await handleAskAside(askedFrom, currentMessage, { files: sendAttachments, command: draftCommand });
      return;
    }

    // Validate attachments upfront
    if (sendAttachments.length) {
      const sizeErr = validateAttachmentsForUpload(sendAttachments);
      if (sizeErr) {
        toast({ title: i18n.t("inference:toasts.attachmentTooLarge"), description: sizeErr, variant: "destructive" });
        return;
      }
    }

    if (!userId) {
      toast({
        title: i18n.t("inference:toasts.authRequired.title"),
        description: i18n.t("inference:toasts.authRequired.description"),
        variant: "destructive",
      });
      return;
    }

    // Mark sending state
    setIsSendingMessage(true);
    // Selected agent metadata is only needed if this send creates a brand new conversation.
    const currentAgent = agents.find((a) => a.id === selectedAgent);

    // Prepare attachments once for the backend-owned start flow.
    const apiAttachments = await convertFileAttachments(sendAttachments);

    const lastPersistedMessageId = resolveLastPersistedMessageId();

    if (!fromVoice) {
      setCurrentMessage("");
      ctx.setQuote(null);
      ctx.setPendingCommand(null);
      setAttachments([]);
    }

    // A run is going in this conversation (plan 41 §3.6): the message is held
    // as the conversation's one queued message — no optimistic bubble and no
    // thinking dot, since nothing answers it yet. If the run ended meanwhile,
    // the bridge starts it at once and it is taken in like any send.
    if (
      ctx.isConversationStreaming &&
      queueInferenceSend &&
      currentConversation?.id &&
      lastPersistedMessageId &&
      messages.length > 0
    ) {
      try {
        const queuedAgentId = currentAgent?.id ?? currentConversation.agent.id;
        const outcome = await queueInferenceSend({
          mode: "send",
          agentId: queuedAgentId,
          conversationId: currentConversation.id,
          parentMessageId: lastPersistedMessageId,
          messagePath: buildPathToMessage(
            currentConversation.messages ?? messages,
            lastPersistedMessageId,
          ),
          message: buildUserMessage({
            parentMessageId: lastPersistedMessageId,
            content: promptText || undefined,
            attachments: apiAttachments,
            command,
            effort: effortFor(queuedAgentId),
          }),
        });
        if (outcome.queued) {
          // The bridge answers with the whole queue, the new message last.
          onMessageQueued?.(outcome.queuedMessages);
        } else if (setShowAiTransition) {
          setShowAiTransition(true);
        }
        persistUIState?.();
      } catch (error) {
        if (!fromVoice) {
          setCurrentMessage(currentMessage);
          ctx.setQuote(quote);
          ctx.setPendingCommand(draftCommand ?? null);
          setAttachments(attachments);
        }
        toastStartError(toast, error, {
          title: i18n.t("inference:toasts.error"),
          description: i18n.t("inference:toasts.sendFailed"),
        });
      } finally {
        setIsSendingMessage(false);
      }
      return;
    }

    // Optimistic echo (ChatGPT-style): the user's bubble renders the instant
    // they hit send — before the /start round-trip — with the transition dot
    // pulsing under it. The temp row is replaced wholesale when the server
    // detail lands; on a brand-new chat the message setter builds a temporary
    // conversation shell (empty id) so the hero view swaps immediately too.
    const now = new Date();
    const tempId = tempMessageId(now);
    const tempMessage: MessageOut = {
      id: tempId,
      parentMessageId: lastPersistedMessageId,
      sender: "user",
      content: promptText || undefined,
      command: command ?? null,
      created_at: now,
      updated_at: now,
      attachments: apiAttachments.map((att, index) => ({
        id: `${tempId}-att-${index}`,
        name: att.name,
        mime: att.mime,
        size: att.size,
        timestamp: now,
        data: att.dataB64,
      })),
    };
    setMessages((prev) => [...prev, tempMessage]);
    // Show the transition dot until the agent's FIRST real signal arrives over
    // the run stream (thinking/tool/content) — not merely until /start returns.
    if (setShowAiTransition) setShowAiTransition(true);

    try {
      // Create new conversation if needed
      if (messages.length === 0) {
        if (!currentAgent) {
          throw new Error("No agent selected for new conversation.");
        }
        await beginInferenceRun({
          mode: "new",
          agentId: currentAgent.id,
          isPrivate: isPrivateMode,
          message: buildUserMessage({
            parentMessageId: null,
            content: promptText || undefined,
            attachments: apiAttachments,
            command,
            effort: effortFor(currentAgent.id),
          }),
        });
        persistUIState?.();
      }

      // Full shared conversation: first reply imports the share into the user's workspace.
      else if (
        sharedConversationToken &&
        currentConversation?.id === `shared:${sharedConversationToken}`
      ) {
        const response = await beginInferenceRun({
          mode: "shared_continue",
          sharedConversationToken,
          message: {
            parentMessageId: null,
            sender: "user",
            content: promptText || undefined,
            attachments: apiAttachments,
            command,
          },
        });
        setCurrentConversation(response.detail);
        setMessages(() => response.detail.messages);
        updateSession({ lastConversationId: response.detail.id });
        persistUIState?.();
      }

      // Existing conversation: send message normally
      else {
        if (!currentConversation) {
          throw new Error("No active conversation for this send.");
        }
        if (!lastPersistedMessageId) {
          throw new Error("Unable to determine parent message for the new entry.");
        }
        // Per-message agent: this turn goes to the currently-selected agent
        // (falling back to the conversation's last-used agent) — or, in an
        // agent-command mode, to that hidden agent, under its answer (the last
        // message): a follow-up that continues its draft or report. A command
        // always runs on the conversation's agent (the bridge routes it).
        const sendAgentId =
          (!command && ctx.followUpAgentId) || currentAgent?.id || currentConversation.agent.id;
        const messagePayload: MessageIn = buildUserMessage({
          parentMessageId: lastPersistedMessageId,
          content: promptText || undefined,
          attachments: apiAttachments,
          command,
          effort: effortFor(sendAgentId),
        });

        const request: InferenceStartRequest = {
          mode: "send",
          agentId: sendAgentId,
          conversationId: currentConversation.id,
          parentMessageId: lastPersistedMessageId,
          messagePath: buildPathToMessage(
            currentConversation.messages ?? messages,
            lastPersistedMessageId,
          ),
          message: messagePayload,
        };
        const outcome = queueInferenceSend ? await queueInferenceSend(request) : null;
        if (!outcome) {
          await beginInferenceRun(request);
        } else if (outcome.queued) {
          // Another of the user's screens has a run going here: the message
          // waits in the queue, so its bubble and the dot under it go.
          setMessages((prev) => prev.filter((m) => m.id !== tempId));
          setShowAiTransition?.(false);
          onMessageQueued?.(outcome.queuedMessages);
        }
        persistUIState?.();
      }
    } catch (error) {
      // Roll back the optimistic echo so no phantom message survives the failure:
      // drop the temp row, dissolve a temporary conversation shell (empty id)
      // back to the hero view, and put the draft back so nothing the user typed
      // is lost.
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setCurrentConversation((prev) => (prev && !prev.id ? null : prev));
      if (!fromVoice) {
        setCurrentMessage(currentMessage);
        ctx.setQuote(quote);
        ctx.setPendingCommand(draftCommand ?? null);
        setAttachments(attachments);
      }
      if (setShowAiTransition) setShowAiTransition(false);
      toastStartError(toast, error, {
        title: i18n.t("inference:toasts.error"),
        description: i18n.t("inference:toasts.sendFailed"),
      });
    } finally {
      // Always release the shared streaming state, even if the failure happened
      // before streaming began. The transition dot is deliberately NOT cleared
      // here on success — it lives until the first agent frame (applyRunEvent).
      streamAbortRef.current = null;
      setIsSendingMessage(false);
    }
  };

  /**
   * A message written beside the chat, about a passage of the open document or
   * a part of the open live page: a user message in the open conversation
   * whose text is the user's words and whose `about` says what they mean. It
   * goes through the same start as a send (optimistic bubble, run status,
   * Stop), but leaves the composer alone: its draft, slash command and
   * attachments are not this message's. Resolves true once the run has
   * started; false when it could not (the user can then try again). Never
   * queued: it is offered only while no run is going.
   */
  const sendFromBeside = async (
    content: string,
    about: { canvasEdit: CanvasEditRef } | { pageAsk: PageAskRef },
  ): Promise<boolean> => {
    if (ctx.isSendingMessage) return false;
    if (!userId) {
      toast({
        title: i18n.t("inference:toasts.authRequired.title"),
        description: i18n.t("inference:toasts.authRequired.description"),
        variant: "destructive",
      });
      return false;
    }
    const lastPersistedMessageId = resolveLastPersistedMessageId();
    if (!currentConversation?.id || !lastPersistedMessageId || messages.length === 0) return false;

    setIsSendingMessage(true);
    const now = new Date();
    const tempId = tempMessageId(now);
    setMessages((prev) => [
      ...prev,
      {
        id: tempId,
        parentMessageId: lastPersistedMessageId,
        sender: "user",
        content,
        ...about,
        created_at: now,
        updated_at: now,
        attachments: [],
      },
    ]);
    if (setShowAiTransition) setShowAiTransition(true);

    try {
      const agentId = agents.find((a) => a.id === selectedAgent)?.id ?? currentConversation.agent.id;
      await beginInferenceRun({
        mode: "send",
        agentId,
        conversationId: currentConversation.id,
        parentMessageId: lastPersistedMessageId,
        messagePath: buildPathToMessage(
          currentConversation.messages ?? messages,
          lastPersistedMessageId,
        ),
        message: buildUserMessage({
          parentMessageId: lastPersistedMessageId,
          content,
          attachments: [],
          ...about,
          effort: effortForAgent(ctx.effort, agentId),
        }),
      });
      persistUIState?.();
      return true;
    } catch (error) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      if (setShowAiTransition) setShowAiTransition(false);
      toastStartError(toast, error, {
        title: i18n.t("inference:toasts.error"),
        description: i18n.t("inference:toasts.askFailed"),
      });
      return false;
    } finally {
      streamAbortRef.current = null;
      setIsSendingMessage(false);
    }
  };

  /** Ask agent on a canvas selection (plan 44, Phase 4.3): its instruction is the message. */
  const handleSendCanvasEdit = (canvasEdit: CanvasEditRef): Promise<boolean> =>
    sendFromBeside(canvasEdit.instruction, { canvasEdit });

  /** The ask bar of a live page: the user's words about the part of it in `pageAsk`. */
  const handleSendPageAsk = (words: string, pageAsk: PageAskRef): Promise<boolean> =>
    sendFromBeside(words, { pageAsk });

  /**
   * `/btw <question>`, or a question about a quoted passage: starts a
   * conversation nested under this one, which knows it up to `messageId` (also
   * a half-written answer), and opens it. The run going here goes on. A quote
   * in the composer goes with the question either way.
   */
  const handleAskAside = async (
    messageId: string,
    question: string,
    { files = [], command }: { files?: File[]; command?: CommandRef } = {},
  ) => {
    if (!userId || !currentConversation?.id) return;
    const quote = ctx.getQuote();
    ctx.setQuote(null);
    const agentId = agents.find((a) => a.id === selectedAgent)?.id ?? currentConversation.agent.id;
    try {
      const { detail } = await beginInferenceRun({
        mode: "new",
        agentId,
        nestedIn: { conversationId: currentConversation.id, messageId },
        message: buildUserMessage({
          parentMessageId: null,
          content: withQuote(quote?.text, command ? withoutCommandWord(question, command.name) : question),
          attachments: await convertFileAttachments(files),
          command,
          effort: effortForAgent(ctx.effort, agentId),
        }),
      });
      ctx.openStartedConversation?.(detail);
      persistUIState?.();
    } catch (error) {
      setCurrentMessage((draft) => draft || (quote?.aside ? question : `/btw ${question}`));
      ctx.setQuote(quote);
      if (files.length) setAttachments(files);
      if (command) ctx.setPendingCommand(command);
      toastStartError(toast, error, {
        title: i18n.t("inference:toasts.error"),
        description: i18n.t("inference:toasts.askFailed"),
      });
    }
  };

  // Handler to abort ongoing streaming
  const handleStopStreaming = () => {
    void stopActiveInferenceRun?.();
    setIsSendingMessage(false);
    setThinkingState((prev: any) =>
      prev ? { ...prev, isActive: false, isDone: true, endTime: Date.now() } : prev,
    );
    if (setShowAiTransition) setShowAiTransition(false);
  };

  return {
    handleSendMessage,
    handleSendCanvasEdit,
    handleSendPageAsk,
    handleAskAside,
    handleStopStreaming,
  };
}

// Editing a user message creates a new user branch and immediately starts a fresh AI run beneath it.
export function createMessageEditHandlers(ctx: MessageEditHandlersCtx) {
  const {
    userId,
    currentConversation,
    setConversationMessages,
    toast,
    setShowAiTransition,
    rootBranchKey,
    setBranchSelections,
    setIsSendingMessage,
    persistUIState,
    beginInferenceRun,
  } = ctx;

  const handleSubmitMessageEdit = async ({
    targetMessageId,
    newContent,
    attachments = { keptIds: [], files: [] },
  }: {
    targetMessageId: string;
    newContent: string;
    /** The edited message's uploads to keep, and the new files to add. */
    attachments?: EditAttachments;
  }) => {
    // Edits must become real persisted user messages so branch history stays recoverable across refreshes.
    if (!userId) {
      toast({
        title: i18n.t("inference:toasts.authRequired.title"),
        description: i18n.t("inference:toasts.authRequired.description"),
        variant: "destructive",
      });
      throw new Error("User is not authenticated");
    }
    if (!currentConversation) {
      toast({
        title: i18n.t("inference:toasts.noConversation"),
        description: i18n.t("inference:toasts.selectBeforeEdit"),
        variant: "destructive",
      });
      throw new Error("No active conversation");
    }

    const trimmed = newContent.trim();
    if (!trimmed) {
      toast({
        title: i18n.t("inference:toasts.emptyEdit.title"),
        description: i18n.t("inference:toasts.emptyEdit.description"),
        variant: "destructive",
      });
      throw new Error("Empty edit content");
    }

    const allMessages = currentConversation.messages ?? [];
    const target = allMessages.find((m) => m.id === targetMessageId);
    // Only user-authored messages can be edited into a new branch.
    if (!target || target.sender !== "user") {
      toast({
        title: i18n.t("inference:toasts.invalidEdit.title"),
        description: i18n.t("inference:toasts.invalidEdit.description"),
        variant: "destructive",
      });
      throw new Error("Invalid target message");
    }

    // New files pass the same size checks as on a send, before any upload.
    if (attachments.files.length) {
      const sizeErr = validateAttachmentsForUpload(attachments.files);
      if (sizeErr) {
        toast({ title: i18n.t("inference:toasts.attachmentTooLarge"), description: sizeErr, variant: "destructive" });
        throw new Error("Attachment too large");
      }
    }

    const parentId = target.parentMessageId ?? null;
    const parentKey = parentId ?? rootBranchKey;
    // The new edit becomes the newest sibling under the original parent.
    const siblingCount = allMessages.filter((m) => (m.parentMessageId ?? null) === parentId).length;

    // The edit runs on the picker's agent, like a send; with none picked the
    // bridge keeps the agent that answered the original.
    const originalReply = allMessages.find(
      (m) => m.parentMessageId === target.id && m.sender === "ai",
    );
    const { agentId: runAgentId } = rerunAgent(
      ctx.pickerAgentId,
      originalReply?.agentId ?? currentConversation.agent?.id,
    );

    let undoBranch: (() => void) | null = null;
    try {
      setIsSendingMessage?.(true);
      const newFiles = await convertFileAttachments(attachments.files);
      const payload: MessageIn = buildUserMessage({
        parentMessageId: parentId,
        content: trimmed,
        attachments: newFiles,
        // An edit keeps the command the message ran; only its text changes.
        // The bridge checks it against the agent the edit runs on (422 if
        // that agent does not offer it).
        command: target.command ?? undefined,
        // And the part of a live page it is about.
        pageAsk: target.pageAsk ?? undefined,
        effort: effortForEdit(ctx.effort, target, runAgentId),
      });

      // First the new branch — the edited prompt alone, the old answers gone —
      // then the reply-wait orb under it (never under the old branch).
      const now = new Date();
      const tempId = tempMessageId(now);
      const keptIds = new Set(attachments.keptIds);
      undoBranch = showOptimisticBranch({
        row: {
          id: tempId,
          parentMessageId: parentId,
          sender: "user",
          content: trimmed,
          command: target.command ?? null,
          pageAsk: target.pageAsk ?? null,
          created_at: now,
          updated_at: now,
          attachments: [
            ...(target.attachments ?? []).filter((att) => keptIds.has(att.id)),
            ...newFiles.map((att, index) => ({
              id: `${tempId}-att-${index}`,
              name: att.name,
              mime: att.mime,
              size: att.size,
              timestamp: now,
              data: att.dataB64,
            })),
          ],
        },
        parentKey,
        siblingCount,
        setConversationMessages,
        setBranchSelections,
      });
      if (setShowAiTransition) setShowAiTransition(true);
      await beginInferenceRun({
        mode: "edit",
        ...(ctx.pickerAgentId ? { agentId: ctx.pickerAgentId } : {}),
        conversationId: currentConversation.id,
        targetMessageId,
        message: payload,
        // Always sent: an empty list means the user took every file out.
        keepAttachmentIds: attachments.keptIds,
      });

      // Switch the visible branch selection to the newly created edited sibling.
      setBranchSelections((prev) => ({
        ...prev,
        [parentKey]: siblingCount,
      }));
      persistUIState?.();
    } catch (error) {
      if (setShowAiTransition) setShowAiTransition(false);
      undoBranch?.();
      toastStartError(toast, error, {
        title: i18n.t("inference:toasts.editFailed"),
        description: i18n.t("inference:toasts.tryAgainSoon"),
      });
      throw error;
    } finally {
      // Edit submission owns the send/loading flags just like the main composer
      // send flow. On success the transition dot stays up until the first agent
      // frame (cleared in applyRunEvent), so it is only reset here on error.
      setIsSendingMessage?.(false);
    }
  };

  const handleConfirmEditMessage = async ({
    editingMessageId,
    editingDraft,
    editingAttachments,
    setEditingMessageId,
    setEditingDraft,
    setEditingAttachments,
    setEditingBusy,
  }: {
    editingMessageId: string | null;
    editingDraft: string;
    editingAttachments: EditAttachments;
    setEditingMessageId: Dispatch<SetStateAction<string | null>>;
    setEditingDraft: Dispatch<SetStateAction<string>>;
    setEditingAttachments: Dispatch<SetStateAction<EditAttachments>>;
    setEditingBusy: Dispatch<SetStateAction<boolean>>;
  }) => {
    if (!editingMessageId) return;
    // Snapshot local edit state up front so we can restore it if persistence or streaming fails.
    const targetId = editingMessageId;
    const draftSnapshot = editingDraft;
    const attachmentsSnapshot = editingAttachments;
    setEditingBusy(true);
    setEditingMessageId(null);
    setEditingDraft("");
    setEditingAttachments({ keptIds: [], files: [] });
    try {
      await handleSubmitMessageEdit({
        targetMessageId: targetId,
        newContent: draftSnapshot,
        attachments: attachmentsSnapshot,
      });
    } catch (error) {
      // Restore the draft and its files so the user can retry or adjust the edit.
      setEditingMessageId(targetId);
      setEditingDraft(draftSnapshot);
      setEditingAttachments(attachmentsSnapshot);
      throw error;
    } finally {
      setEditingBusy(false);
    }
  };

  return { handleSubmitMessageEdit, handleConfirmEditMessage };
}

// Retrying an AI message does not create a new user message; it creates a new AI sibling under the same parent prompt.
export function createRetryHandlers(ctx: RetryHandlersCtx) {
  const {
    userId,
    currentConversation,
    setConversationMessages,
    toast,
    setShowAiTransition,
    rootBranchKey,
    setBranchSelections,
    setIsSendingMessage,
    persistUIState,
    beginInferenceRun,
  } = ctx;

  const handleRetryAiMessage = async (message: MessageOut) => {
    // Retries only make sense for assistant messages because the parent prompt already exists.
    if (message.sender !== "ai") return;
    if (!userId) {
      toast({
        title: i18n.t("inference:toasts.authRequired.title"),
        description: i18n.t("inference:toasts.authRequired.description"),
        variant: "destructive",
      });
      return;
    }
    if (!currentConversation) {
      toast({
        title: i18n.t("inference:toasts.noConversation"),
        description: i18n.t("inference:toasts.selectBeforeRetry"),
        variant: "destructive",
      });
      return;
    }

    const parentId = message.parentMessageId ?? null;
    if (!parentId) {
      toast({
        title: i18n.t("inference:toasts.retryMissingParent.title"),
        description: i18n.t("inference:toasts.retryMissingParent.description"),
        variant: "destructive",
      });
      return;
    }

    const allMessages = currentConversation.messages ?? [];
    const siblingCount = allMessages.filter((m) => (m.parentMessageId ?? null) === parentId).length;
    const parentKey = parentId ?? rootBranchKey;

    let undoBranch: (() => void) | null = null;
    try {
      setIsSendingMessage?.(true);
      // First the new branch — the old answer and everything after it gone,
      // an empty placeholder (it renders nothing) in its place — then the
      // reply-wait orb under the prompt.
      const now = new Date();
      undoBranch = showOptimisticBranch({
        row: {
          id: tempMessageId(now),
          parentMessageId: parentId,
          sender: "ai",
          created_at: now,
          updated_at: now,
          attachments: [],
        },
        parentKey,
        siblingCount,
        setConversationMessages,
        setBranchSelections,
      });
      if (setShowAiTransition) setShowAiTransition(true);
      const parentPath = buildPathToMessage(allMessages, parentId);
      // The retry runs on the picker's agent, like a send. Handed to another
      // agent than the one that answered, it also takes the effort a send to
      // that agent would use; on the same agent the bridge keeps the effort
      // the retried answer ran with.
      const { agentId, changed } = rerunAgent(
        ctx.pickerAgentId,
        message.agentId ?? currentConversation.agent?.id,
      );
      const effort = changed ? effortForAgent(ctx.effort, agentId) : undefined;
      await beginInferenceRun({
        mode: "retry",
        ...(ctx.pickerAgentId ? { agentId: ctx.pickerAgentId } : {}),
        conversationId: currentConversation.id,
        targetMessageId: message.id,
        messagePath: parentPath,
        ...(effort ? { effort } : {}),
      });
      setBranchSelections((prev) => ({
        ...prev,
        [parentKey]: siblingCount,
      }));
      persistUIState?.();
    } catch (error) {
      if (setShowAiTransition) setShowAiTransition(false);
      undoBranch?.();
      toastStartError(toast, error, {
        title: i18n.t("inference:toasts.retryFailed"),
        description: i18n.t("inference:toasts.tryAgainSoon"),
      });
    } finally {
      // Retry owns the same send/loading cleanup contract as send and edit-submit;
      // the transition dot persists on success until the first agent frame.
      setIsSendingMessage?.(false);
    }
  };

  return { handleRetryAiMessage };
}
