import { useCallback, useMemo, useRef, useState } from "react";

import { createAttachmentHandlers } from "@/features/attachments/handlers/attachments";
import { type DictationStatus } from "@/features/chat/components/ChatInputBar";
import { useCenteredComposerLayout } from "@/features/chat/hooks/useChatEffects";
import { createVoiceDictationHandlers } from "@/features/voice/handlers/voice";
import type { CommandRef, ConversationDetail, ToastFn } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

type UseComposerOptions = {
  userId: string | null;
  currentConversation: ConversationDetail | null;
  toast: ToastFn;
  /**
   * From `useInferenceRuns`. Combined with the local send flag to form `isBusy`,
   * which is what actually gates input — a server-owned run still streaming into
   * this conversation must block a second send just as a local one does.
   */
  isConversationStreaming: boolean;
};

/**
 * Everything the message composer owns: the draft, its attachments, the
 * in-flight send flag, the dictation state machine, and the centered-empty-state
 * layout.
 *
 * It deliberately stops short of *sending*. `createInferenceHandlers` needs the
 * conversation, the agent list and the run machinery to start a run, so the send
 * pipeline stays with the caller and this hook hands it the setters it writes
 * through (`setCurrentMessage`, `setAttachments`, `setIsSendingMessage`). The
 * same setters are what conversation-switch and shared-conversation handlers use
 * to clear the composer, which is the other reason they are exposed rather than
 * sealed in here.
 */
export function useComposer({
  userId,
  currentConversation,
  toast,
  isConversationStreaming,
}: UseComposerOptions) {
  // The draft lives in the workspace store (plan 45). This hook — which runs
  // in the shell — reads only whether it is empty, so typing never re-renders
  // the shell; the input bar subscribes to the text itself (DraftComposer),
  // and handlers read it when they run through `getCurrentMessage`.
  const setCurrentMessage = useWorkspaceStore((s) => s.setDraft);
  const draftIsEmpty = useWorkspaceStore((s) => s.draft.trim() === "");
  const getCurrentMessage = useCallback(() => useWorkspaceStore.getState().draft, []);
  // The part of an answer the next message is about (AnswerSelectionBar).
  const setQuote = useWorkspaceStore((s) => s.setQuote);
  const getQuote = useCallback(() => useWorkspaceStore.getState().quote, []);
  // The slash command picked for the next send (plan 35), shown as a chip in
  // the composer. One send only: the send handler clears it.
  const [pendingCommand, setPendingCommand] = useState<CommandRef | null>(null);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [isSendingMessage, setIsSendingMessage] = useState(false);

  // Dictation state machine. The two signals are counters, not booleans: the
  // recorder lives inside ChatInputBar, so the only way to ask it to start or
  // cancel is to hand it a value that changed.
  const [dictationStatus, setDictationStatus] = useState<DictationStatus>("idle");
  const [dictationRequestSignal, setDictationRequestSignal] = useState(0);
  const [dictationCancelSignal, setDictationCancelSignal] = useState(0);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  /** A local send OR a run already streaming server-side. */
  const isBusy = isSendingMessage || isConversationStreaming;
  const isMessagesEmpty = (currentConversation?.messages?.length ?? 0) === 0;
  const currentConversationId = currentConversation?.id ?? null;

  const focusComposer = useCallback(() => {
    textareaRef.current?.focus();
  }, []);

  const openAttachments = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  /**
   * The composer can take files: its file input is mounted (the chat bar is
   * showing — not voice mode, an approval takeover or another page) and no
   * dialog or menu sits over it. Ctrl/Cmd+U asks this at the key press, so
   * the browser keeps its own Ctrl+U (view source) everywhere else.
   */
  const canOpenAttachments = useCallback(() => {
    if (!fileInputRef.current) return false;
    if (typeof document === "undefined") return true;
    return !document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [aria-modal="true"], [role="menu"][data-state="open"]',
    );
  }, []);

  const startDictation = useCallback(() => {
    if (isBusy || dictationStatus !== "idle") {
      return;
    }
    setDictationRequestSignal((prev) => prev + 1);
  }, [dictationStatus, isBusy]);

  const cancelDictation = useCallback(() => {
    // "submitting" is past the point of no return — the audio is already on its
    // way to transcription, so cancelling would strand the status.
    if (dictationStatus === "idle" || dictationStatus === "submitting") {
      return;
    }
    setDictationCancelSignal((prev) => prev + 1);
  }, [dictationStatus]);

  const { handleDictationSubmit, handleDictationStatusChange } = useMemo(
    () =>
      createVoiceDictationHandlers({
        userId,
        setCurrentMessage,
        setDictationStatus,
        textareaRef,
        toast,
      }),
    [userId, setCurrentMessage, toast],
  );

  // Whether the text landed in the conversation it was spoken in: only then may
  // the composer send it by itself.
  const conversationIdRef = useRef(currentConversationId);
  conversationIdRef.current = currentConversationId;
  const submitDictation = useCallback(
    async (audio: Blob) => {
      const spokenIn = conversationIdRef.current;
      return (await handleDictationSubmit(audio)) && conversationIdRef.current === spokenIn;
    },
    [handleDictationSubmit],
  );

  const {
    handleFileUpload,
    handlePaste,
    removeAttachment,
    isImageFile,
    getImageUrl,
    handleFileDownload,
    handleFileLoad,
  } = useMemo(
    () =>
      createAttachmentHandlers({
        attachments,
        setAttachments,
        toast,
        userId,
        conversationId: currentConversationId,
      }),
    [attachments, toast, userId, currentConversationId],
  );

  const {
    containerRef: composerContainerRef,
    containerEl: composerContainerEl,
    liftY,
    textareaMaxHeight,
  } = useCenteredComposerLayout({
    isMessagesEmpty,
    draftIsEmpty,
    attachmentsCount: attachments.length,
  });

  /** Fill the draft from a starter chip and put the caret in it. */
  const applyDraft = useCallback(
    (text: string) => {
      setCurrentMessage(text);
      requestAnimationFrame(() => textareaRef.current?.focus());
    },
    [setCurrentMessage],
  );

  return {
    getCurrentMessage,
    draftIsEmpty,
    setCurrentMessage,
    getQuote,
    setQuote,
    pendingCommand,
    setPendingCommand,
    attachments,
    setAttachments,
    isSendingMessage,
    setIsSendingMessage,
    isBusy,
    isMessagesEmpty,
    applyDraft,
    // refs
    fileInputRef,
    textareaRef,
    composerContainerRef,
    composerContainerEl,
    // layout
    liftY,
    textareaMaxHeight,
    // dictation
    dictationStatus,
    dictationRequestSignal,
    dictationCancelSignal,
    startDictation,
    cancelDictation,
    submitDictation,
    handleDictationStatusChange,
    // input affordances
    focusComposer,
    openAttachments,
    canOpenAttachments,
    handleFileUpload,
    handlePaste,
    removeAttachment,
    isImageFile,
    getImageUrl,
    handleFileDownload,
    handleFileLoad,
  };
}
