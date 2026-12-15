import { useMemo, useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import type {
  MessageOut,
  ConversationDetail,
  EditAttachments,
  ThinkingState,
} from "@/shared/lib/types";
import {
  likeMessage as apiLikeMessage,
  dislikeMessage as apiDislikeMessage,
  generateMessageReadAloudAudio,
} from "@/shared/lib/api";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";

// Message handlers cover chat actions that stay within the current UI shell
// and do not start a brand new inference pipeline.

// ------------------------------------------------------------------------------
// Message Edit UI Handlers
// ------------------------------------------------------------------------------
type ConfirmEditMessageArgs = {
  editingMessageId: string | null;
  editingDraft: string;
  editingAttachments: EditAttachments;
  setEditingMessageId: Dispatch<SetStateAction<string | null>>;
  setEditingDraft: Dispatch<SetStateAction<string>>;
  setEditingAttachments: Dispatch<SetStateAction<EditAttachments>>;
  setEditingBusy: Dispatch<SetStateAction<boolean>>;
};

type MessageEditUiHandlersCtx = {
  editingMessageId: string | null;
  editingDraft: string;
  editingAttachments: EditAttachments;
  setEditingMessageId: Dispatch<SetStateAction<string | null>>;
  setEditingDraft: Dispatch<SetStateAction<string>>;
  setEditingAttachments: Dispatch<SetStateAction<EditAttachments>>;
  setEditingBusy: Dispatch<SetStateAction<boolean>>;
  setStickyUserBarId: Dispatch<SetStateAction<string | null>>;
  handleConfirmEditMessage: (args: ConfirmEditMessageArgs) => Promise<void> | void;
};

export function createMessageEditUiHandlers(ctx: MessageEditUiHandlersCtx) {
  const {
    editingMessageId,
    editingDraft,
    editingAttachments,
    setEditingMessageId,
    setEditingDraft,
    setEditingAttachments,
    setEditingBusy,
    setStickyUserBarId,
    handleConfirmEditMessage,
  } = ctx;

  const handleEditDraftChange = (value: string) => {
    setEditingDraft(value);
  };

  const handleEditAttachmentsChange = (value: EditAttachments) => {
    setEditingAttachments(value);
  };

  const handleRequestEditMessage = (message: MessageOut) => {
    if (message.sender !== "user") return;
    setEditingMessageId(message.id);
    setEditingDraft(message.content ?? "");
    // The editor opens with every file the user sent; they take out what the
    // new version should not carry. Only uploads: the agent's files are not
    // the user's to resend.
    setEditingAttachments({
      keptIds: (message.attachments ?? [])
        .filter((attachment) => (attachment.origin ?? "upload") === "upload")
        .map((attachment) => attachment.id),
      files: [],
    });
    setEditingBusy(false);
    setStickyUserBarId(message.id);
  };

  const handleCancelEditMessage = () => {
    setEditingMessageId(null);
    setEditingDraft("");
    setEditingAttachments({ keptIds: [], files: [] });
    setEditingBusy(false);
    setStickyUserBarId(null);
  };

  const submitEditFromState = () =>
    handleConfirmEditMessage({
      editingMessageId,
      editingDraft,
      editingAttachments,
      setEditingMessageId,
      setEditingDraft,
      setEditingAttachments,
      setEditingBusy,
    });

  return {
    handleEditDraftChange,
    handleEditAttachmentsChange,
    handleRequestEditMessage,
    handleCancelEditMessage,
    submitEditFromState,
  };
}

// ------------------------------------------------------------------------------
// Feedback Handlers
// ------------------------------------------------------------------------------
type SetConversationMessages = (updater: (prev: MessageOut[]) => MessageOut[]) => void;
type ToastHandler = (opts: {
  title: string;
  description?: string;
  variant?: string;
  duration?: number;
}) => void;

export const createFeedbackHandlers = ({
  userId,
  currentConversation,
  setConversationMessages,
  toast,
}: {
  userId: string | null;
  currentConversation: ConversationDetail | null;
  setConversationMessages: SetConversationMessages;
  toast?: ToastHandler;
}) => {
  const handleLike = async (message: MessageOut) => {
    if (!userId || !currentConversation) return;
    try {
      // Swap only the touched message so feedback updates without reloading the whole thread.
      const updated = await apiLikeMessage(userId, currentConversation.id, message.id);
      setConversationMessages((prev) => prev.map((m) => (m.id === message.id ? updated : m)));
    } catch (error) {
      if (toast) {
        toastError(toast, i18n.t("chat:feedback.failed"), error, {
          description: i18n.t("chat:feedback.failedBody"),
          duration: 2500,
        });
      }
    }
  };

  const handleDislike = async (message: MessageOut) => {
    if (!userId || !currentConversation) return;
    try {
      // Like/dislike share the same local update pattern; only the API endpoint differs.
      const updated = await apiDislikeMessage(userId, currentConversation.id, message.id);
      setConversationMessages((prev) => prev.map((m) => (m.id === message.id ? updated : m)));
    } catch (error) {
      if (toast) {
        toastError(toast, i18n.t("chat:feedback.failed"), error, {
          description: i18n.t("chat:feedback.failedBody"),
          duration: 2500,
        });
      }
    }
  };

  return { handleLike, handleDislike };
};

// ------------------------------------------------------------------------------
// Read-aloud Handlers
// ------------------------------------------------------------------------------
type ReadAloudHandlersCtx = {
  userId: string | null;
  conversationId?: string | null;
  setSpeakingMessageId: (messageId: string | null) => void;
  toast?: ToastHandler;
};

let activeSpeechMessageId: string | null = null;
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let readAloudRequestId = 0;

export function createReadAloudHandlers(ctx: ReadAloudHandlersCtx) {
  const { userId, conversationId, setSpeakingMessageId, toast } = ctx;

  const setActiveSpeechMessage = (messageId: string | null) => {
    activeSpeechMessageId = messageId;
    setSpeakingMessageId(messageId);
  };

  const clearActiveAudio = () => {
    activeAudio?.pause();
    activeAudio = null;
    if (activeAudioUrl) {
      URL.revokeObjectURL(activeAudioUrl);
      activeAudioUrl = null;
    }
  };

  const stopReadAloud = () => {
    readAloudRequestId += 1;
    clearActiveAudio();
    setActiveSpeechMessage(null);
  };

  const handleReadAloud = async (message: MessageOut) => {
    if (!userId || !conversationId) {
      toast?.({
        title: i18n.t("chat:readAloud.unavailable"),
        description: i18n.t("chat:readAloud.unavailableBody"),
        variant: "destructive",
      });
      return;
    }

    if (activeSpeechMessageId === message.id) {
      stopReadAloud();
      return;
    }

    if (!(message.content ?? "").trim()) {
      toast?.({
        title: i18n.t("chat:readAloud.nothing"),
        description: i18n.t("chat:readAloud.nothingBody"),
      });
      return;
    }

    const requestId = readAloudRequestId + 1;
    readAloudRequestId = requestId;
    clearActiveAudio();
    setActiveSpeechMessage(message.id);

    let audioBlob: Blob;
    try {
      audioBlob = await generateMessageReadAloudAudio(userId, conversationId, message.id);
    } catch (error) {
      const description =
        error instanceof Error && error.message
          ? error.message
          : i18n.t("chat:readAloud.generateFailed");
      if (readAloudRequestId === requestId) {
        clearActiveAudio();
        setActiveSpeechMessage(null);
        if (toast) {
          toastError(toast, i18n.t("chat:readAloud.failed"), error, { description });
        }
      }
      return;
    }

    try {
      if (readAloudRequestId !== requestId) return;

      const audioUrl = URL.createObjectURL(audioBlob);
      const audio = new Audio(audioUrl);
      activeAudioUrl = audioUrl;
      activeAudio = audio;

      audio.onended = () => {
        if (readAloudRequestId === requestId && activeSpeechMessageId === message.id) {
          clearActiveAudio();
          setActiveSpeechMessage(null);
        }
      };
      audio.onerror = () => {
        if (readAloudRequestId === requestId && activeSpeechMessageId === message.id) {
          clearActiveAudio();
          setActiveSpeechMessage(null);
          toast?.({
            title: i18n.t("chat:readAloud.failed"),
            description: i18n.t("chat:readAloud.playFailed"),
            variant: "destructive",
          });
        }
      };

      await audio.play();
    } catch (error) {
      if (readAloudRequestId === requestId) {
        clearActiveAudio();
        setActiveSpeechMessage(null);
        if (toast) {
          toastError(toast, i18n.t("chat:readAloud.failed"), error, {
            description: i18n.t("chat:readAloud.playFailed"),
          });
        }
      }
    }
  };

  return { handleReadAloud, stopReadAloud };
}

// ------------------------------------------------------------------------------
// Branch selection handlers
// ------------------------------------------------------------------------------
type BranchSelections = Record<string, number>;

type BranchingHandlersCtx = {
  messages?: MessageOut[];
  branchSelections: BranchSelections;
  setBranchSelections: Dispatch<SetStateAction<BranchSelections>>;
  rootKey?: string;
};

export function useBranchingHandlers({
  messages,
  branchSelections,
  setBranchSelections,
  rootKey = "__root__",
}: BranchingHandlersCtx) {
  const { activeMessages, branchChildrenMap } = useMemo(() => {
    const allMessages = messages ?? [];
    // Return stable empty collections so callers do not need null checks.
    if (!allMessages.length) {
      return {
        activeMessages: [] as MessageOut[],
        branchChildrenMap: {} as Record<string, MessageOut[]>,
      };
    }

    const byParent = new Map<string | null, MessageOut[]>();
    for (const message of allMessages) {
      // Group siblings by parent id so branch selectors can be resolved at every node.
      const key = message.parentMessageId ?? null;
      if (!byParent.has(key)) {
        byParent.set(key, []);
      }
      byParent.get(key)!.push(message);
    }

    const selectChild = (parentId: string | null, options: MessageOut[]) => {
      if (!options.length) return undefined;
      // Clamp persisted selection indices so retries/deletes cannot push us out of range.
      const selectionKey = parentId ?? rootKey;
      const desiredIndex = branchSelections[selectionKey] ?? 0;
      const clampedIndex = Math.min(Math.max(desiredIndex, 0), options.length - 1);
      return options[clampedIndex];
    };

    const visited = new Set<string>();
    const activePath: MessageOut[] = [];
    const traverse = (node?: MessageOut) => {
      if (!node || visited.has(node.id)) return;
      visited.add(node.id);
      activePath.push(node);
      const children = byParent.get(node.id) ?? [];
      if (!children.length) return;
      // Only follow the currently selected branch child so the UI renders one linear path.
      traverse(selectChild(node.id, children));
    };

    const roots = byParent.get(null) ?? [];
    // Root selection supports alternate first-message branches too.
    const rootNode = selectChild(null, roots) ?? roots[0];
    if (rootNode) {
      traverse(rootNode);
    }

    const branchRecord: Record<string, MessageOut[]> = {};
    byParent.forEach((value, key) => {
      branchRecord[key ?? rootKey] = value;
    });

    return {
      activeMessages: activePath.length ? activePath : allMessages,
      branchChildrenMap: branchRecord,
    };
  }, [messages, branchSelections, rootKey]);

  const handleBranchSelectionChange = useCallback(
    (parentId: string | null, index: number) => {
      setBranchSelections((prev) => {
        const key = parentId ?? rootKey;
        // Preserve referential equality when the selection is unchanged.
        if (prev[key] === index) return prev;
        return { ...prev, [key]: index };
      });
    },
    [setBranchSelections, rootKey],
  );

  const activeBranchPath = useMemo(
    () => (activeMessages ?? []).map((msg) => msg.id),
    [activeMessages],
  );

  return { activeMessages, branchChildrenMap, handleBranchSelectionChange, activeBranchPath };
}

// ------------------------------------------------------------------------------
// UI Handlers (copy + image preview)
// ------------------------------------------------------------------------------
type UIHandlersCtx = {
  toast: (opts: {
    title: string;
    description?: string;
    variant?: string;
    duration?: number;
  }) => void;
  setCopiedId: (id: string | null) => void;
  setSelectedImage?: (value: string | null) => void;
};

export function createUIHandlers(ctx: UIHandlersCtx) {
  const { toast, setCopiedId, setSelectedImage } = ctx;

  const handleCopy = async (text: string, id: string) => {
    try {
      // Track which row was copied so the UI can show transient success state on that message only.
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1200);
    } catch (err) {
      toastError(toast, i18n.t("chat:copyFailed"), err);
    }
  };

  const handleImageClick = (imageUrl: string) => {
    // The preview modal is driven entirely by the currently selected image url.
    setSelectedImage?.(imageUrl);
  };

  const handleCloseImagePreview = () => {
    // Clearing the selected url is enough to close the shared preview surface.
    setSelectedImage?.(null);
  };

  return { handleCopy, handleImageClick, handleCloseImagePreview };
}

// ------------------------------------------------------------------------------
// AI Transition Indicator
// ------------------------------------------------------------------------------
type AiTransitionHandlersCtx = {
  showAiTransition: boolean;
  thinkingState: ThinkingState | null;
  activeBranchPath?: string[];
  /**
   * The live run's own message path, used when `thinkingState` has none.
   *
   * During the transition phase `thinkingState` is deliberately null (see
   * useInferenceRuns), and a null state carries no branchPath — so the dot
   * passed the visibility check on EVERY branch and appeared while the user was
   * reading a sibling. The run always knows which branch it is writing into,
   * so that is the authority whenever the thinking state cannot say.
   */
  runBranchPath?: string[];
};

/**
 * Is `branchPath` the branch currently on screen (or a prefix of it)?
 *
 * Exported because the transition orb and the HITL takeover must agree: both
 * belong to the run, and a run lives on ONE branch. An empty/absent path means
 * "unknown", which passes — callers that know the run's path should supply it.
 */
export const isBranchPathVisible = (branchPath?: string[], activePath?: string[]) => {
  if (!branchPath || branchPath.length === 0) return true;
  if (!activePath || activePath.length < branchPath.length) return false;
  for (let i = 0; i < branchPath.length; i += 1) {
    // The transition orb should only appear on the branch currently rendered in the body.
    if (branchPath[i] !== activePath[i]) {
      return false;
    }
  }
  return true;
};

export function createAiTransitionHandlers(ctx: AiTransitionHandlersCtx) {
  const { showAiTransition, thinkingState, activeBranchPath, runBranchPath } = ctx;
  // Prefer the thinking state's path (it is the more specific signal once the
  // agent has started), then fall back to the run's own.
  const branchPath = thinkingState?.branchPath ?? runBranchPath;
  const branchVisible = isBranchPathVisible(branchPath, activeBranchPath);
  // The bridge orb (AiTransitionIndicator) goes once real thinking starts, or
  // while the user is looking at a different branch.
  const showAiTransitionIndicator = showAiTransition && !thinkingState?.isActive && branchVisible;
  return { showAiTransitionIndicator };
}
