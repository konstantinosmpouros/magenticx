import { Building2 } from "lucide-react";
import {
  getConversationDetail,
  deleteConversation,
  getConversations,
  renameConversation,
  generateConversationTitle,
  archiveConversation,
  unarchiveConversation,
  setConversationPinned,
  getArchivedConversations,
  forkConversation,
  saveConversation,
} from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { reportProviderBlock } from "@/features/inference";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type { Dispatch, SetStateAction } from "react";
import type {
  Agent,
  ConversationDetail,
  ConversationSummary,
  MessageOut,
} from "@/shared/lib/types";

// Conversation handlers own chat navigation and sidebar state:
// selecting threads, clearing the current chat, pagination, and row-level mutations.
type ConversationMessagesUpdater = MessageOut[] | ((prev: MessageOut[]) => MessageOut[]);

export type SetConversationMessages = (updater: ConversationMessagesUpdater) => void;

export function createConversationMessageSetter({
  agents,
  selectedAgent,
  isPrivateMode,
  setCurrentConversation,
}: {
  agents: Agent[];
  selectedAgent: string;
  isPrivateMode: boolean;
  setCurrentConversation: Dispatch<SetStateAction<ConversationDetail | null>>;
}): SetConversationMessages {
  return (updater) => {
    setCurrentConversation((prev) => {
      const prevMessages = prev?.messages ?? [];
      const nextMessages = typeof updater === "function" ? updater(prevMessages) : updater;

      if (prev) {
        // Existing conversation detail only needs its message list swapped in place.
        return { ...prev, messages: nextMessages };
      }
      if (nextMessages.length === 0) return prev;

      // Optimistic flows can need a temporary conversation shell before the server detail arrives.
      const agentMeta = agents.find((agent) => agent.id === selectedAgent);
      const now = new Date();
      return {
        id: "",
        // The fallback branch is only reached when `agentMeta` is undefined, so it
        // must not read fields off it — the previous `agentMeta?.name || …` chain
        // could only ever yield the literal defaults anyway.
        agent: agentMeta ?? {
          id: selectedAgent,
          name: i18n.t("chat:agent.unknown"),
          description: "",
          icon: Building2,
          iconName: null,
          version: undefined,
          isActive: true,
        },
        title: "",
        isPrivate: isPrivateMode,
        created_at: now,
        updated_at: now,
        messages: nextMessages,
      };
    });
  };
}

type ConversationsCtx = {
  userId: string | null;
  setConversations: Dispatch<SetStateAction<ConversationSummary[]>>;
  currentConversation: ConversationDetail | null;
  // The URL is the single source of truth for which conversation is shown.
  // Selecting / creating / clearing a conversation only changes the route;
  // a generation-guarded effect in useConversationRouting loads the conversation
  // for the current route. Never block navigation on in-flight loads or animations.
  navigate: (to: string) => void;

  convPage: number;
  setConvPage: Dispatch<SetStateAction<number>>;
  convHasMore: boolean;
  setConvHasMore: Dispatch<SetStateAction<boolean>>;
  convIsLoadingMore: boolean;
  setConvIsLoadingMore: Dispatch<SetStateAction<boolean>>;
  pageSize: number;
  setArchivedConversations: Dispatch<SetStateAction<ConversationSummary[]>>;
  archivedConvPage: number;
  setArchivedConvPage: Dispatch<SetStateAction<number>>;
  archivedConvHasMore: boolean;
  setArchivedConvHasMore: Dispatch<SetStateAction<boolean>>;
  archivedConvIsLoading: boolean;
  setArchivedConvIsLoading: Dispatch<SetStateAction<boolean>>;
  archivedPageSize: number;

  setLoadingConversation: (v: boolean) => void;
  setSelectedAgent: (v: string) => void;
  setCurrentConversation: Dispatch<SetStateAction<ConversationDetail | null>>;
  setBranchSelections?: Dispatch<SetStateAction<Record<string, number>>>;
  setIsPrivateMode: (v: boolean) => void;
  setAttachments: (v: File[] | ((prev: File[]) => File[])) => void;
  setCurrentMessage: (v: string) => void;
  toast: (opts: {
    title: string;
    description?: string;
    variant?: string;
    duration?: number;
  }) => { dismiss: () => void } | undefined;
  onSearch?: () => void;
  persistUIState: () => void;
  /** A conversation was deleted: forget anything cached for it (plan 45). */
  onConversationDeleted?: (conversationId: string) => void;
};

// The shortest time the "loading more" row shows, so a near-instant page doesn't
// flash it for one frame. A floor, not a delay: a page that takes longer than
// this waits for nothing extra. (It used to be a fixed 1.2 s wait on every page,
// chained page after page when the sidebar fills a tall screen; plan 45.)
const LOAD_MORE_MIN_VISIBLE_MS = 250;

const getConversationUpdatedTime = (value: string | Date | undefined | null) => {
  if (!value) return 0;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : 0;
};

const sortConversationSummaries = (items: ConversationSummary[]) =>
  [...items].sort(
    (a, b) => getConversationUpdatedTime(b.updated_at) - getConversationUpdatedTime(a.updated_at),
  );

export function createConversationHandlers(ctx: ConversationsCtx) {
  const {
    userId,
    setConversations,
    currentConversation,
    navigate,
    convPage,
    setConvPage,
    convHasMore,
    setConvHasMore,
    convIsLoadingMore,
    setConvIsLoadingMore,
    pageSize,
    setArchivedConversations,
    archivedConvPage,
    setArchivedConvPage,
    archivedConvHasMore,
    setArchivedConvHasMore,
    archivedConvIsLoading,
    setArchivedConvIsLoading,
    archivedPageSize,
    setLoadingConversation,
    setSelectedAgent,
    setCurrentConversation,
    setBranchSelections,
    setIsPrivateMode,
    setAttachments,
    setCurrentMessage,
    toast,
    persistUIState,
    onConversationDeleted,
  } = ctx;

  // Going back to the empty new-chat state is just navigating to root. The
  // URL-driven load effect in useConversationRouting erases conversation state
  // when there is no :conversationId in the route — no timers, no animation gating.
  const clearChatAndStopThinking = () => {
    navigate("/");
  };

  const handleTitleClick = () => {
    // The title acts as a shortcut back to the empty-state composer.
    navigate("/");
  };

  const handleNewChat = () => {
    // "New chat" === navigate to root (empty state).
    navigate("/");
  };

  // Selecting a conversation only changes the URL. The generation-guarded load
  // effect in useConversationRouting fetches it; the latest navigation always wins, so this
  // is safe to call rapidly / mid-animation (the bug that caused the prior
  // revert was a blocking `if (loadingConversation) return` guard here).
  const handleConversationSelect = (conversation: ConversationSummary) => {
    navigate("/c/" + conversation.id);
  };

  const handleForkConversation = async (message: MessageOut) => {
    if (!userId || !currentConversation?.id) {
      toast({
        title: i18n.t("chat:conversationToasts.noneSelected"),
        description: i18n.t("chat:conversationToasts.forkOpenFirst"),
        duration: 2000,
      });
      return;
    }
    if (message.sender !== "ai") {
      toast({
        title: i18n.t("chat:conversationToasts.forkFailedTitle"),
        description: i18n.t("chat:conversationToasts.forkOnlyAi"),
        variant: "destructive",
        duration: 2500,
      });
      return;
    }

    try {
      setLoadingConversation(true);
      const summary = await forkConversation(userId, currentConversation.id, message.id);
      // A fork inherits the source conversation's privacy, and private
      // conversations are excluded from every listing endpoint — so a private
      // fork must not be inserted into the sidebar (see beginRun for the full note).
      setConversations((prev) => {
        const withoutFork = prev.filter((c) => c.id !== summary.id);
        return summary.isPrivate
          ? withoutFork
          : sortConversationSummaries([summary, ...withoutFork]);
      });

      // Seed the fetched detail so the route's load effect short-circuits
      // (currentConversation.id === :conversationId) instead of refetching,
      // then push the new conversation's URL.
      const detail = await getConversationDetail(userId, summary.id);
      setSelectedAgent(detail.agent?.id || "");
      setCurrentConversation(detail);
      setIsPrivateMode(detail.isPrivate || false);
      setBranchSelections?.({});
      setCurrentMessage("");
      setAttachments([]);
      navigate("/c/" + summary.id);
      toast({ title: i18n.t("chat:conversationToasts.forked"), duration: 2000 });
      persistUIState();
    } catch (error) {
      toastError(toast, i18n.t("chat:conversationToasts.forkFailed"), error, { duration: 3000 });
    } finally {
      setLoadingConversation(false);
    }
  };

  const handleLoadMoreConversations = async () => {
    if (!userId || convIsLoadingMore || !convHasMore) return;
    setConvIsLoadingMore(true);
    try {
      const nextPage = convPage + 1;
      const startedAt = Date.now();
      const items = await getConversations(userId, nextPage, pageSize);
      const remaining = LOAD_MORE_MIN_VISIBLE_MS - (Date.now() - startedAt);
      if (remaining > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, remaining));
      }
      if (!items || items.length === 0) {
        setConvHasMore(false);
      } else {
        setConversations((prev) => {
          const ids = new Set(prev.map((c) => c.id));
          // Defend against overlap between pages when recent mutations reorder the server list.
          const dedup = items.filter((item) => !ids.has(item.id));
          return [...prev, ...dedup];
        });
        persistUIState();
        setConvPage(nextPage);
        if (items.length < pageSize) {
          setConvHasMore(false);
        }
      }
    } catch (error) {
      console.error("Failed to load more conversations:", error);
      setConvHasMore(false);
    } finally {
      setTimeout(() => setConvIsLoadingMore(false), 120);
    }
  };

  const handleDeleteConversation = async (conversationId: string, event?: React.MouseEvent) => {
    event?.stopPropagation();
    if (!userId) return;
    try {
      await deleteConversation(userId, conversationId);
      // Remove the row locally as soon as the delete succeeds so sidebar and detail stay aligned.
      setConversations((prev) => prev.filter((c) => c.id !== conversationId));
      onConversationDeleted?.(conversationId);
      if (conversationId === currentConversation?.id) clearChatAndStopThinking();
      toast({
        title: i18n.t("chat:conversationToasts.deleted"),
        description: i18n.t("chat:conversationToasts.deletedBody"),
        duration: 2000,
      });
      persistUIState();
    } catch (error) {
      toastError(toast, i18n.t("chat:conversationToasts.deleteFailed"), error, {
        description: i18n.t("chat:conversationToasts.deleteFailedBody"),
        duration: 3000,
      });
    }
  };

  const handleDeleteCurrentConversation = () => {
    if (!currentConversation?.id) {
      toast({
        title: i18n.t("chat:conversationToasts.noneSelected"),
        description: i18n.t("chat:conversationToasts.deleteSelectFirst"),
        duration: 2000,
      });
      return;
    }
    // Route toolbar deletion through the shared delete logic.
    void handleDeleteConversation(currentConversation.id);
  };

  const handleRenameConversation = async (conversationId: string, newTitle: string) => {
    const trimmed = (newTitle || "").trim();
    if (!conversationId) {
      toast({
        title: i18n.t("chat:conversationToasts.noneSelected"),
        description: i18n.t("chat:conversationToasts.renameSelectFirst"),
        duration: 2000,
      });
      return;
    }
    if (!trimmed) {
      toast({
        title: i18n.t("chat:conversationToasts.titleRequired"),
        description: i18n.t("chat:conversationToasts.titleRequiredBody"),
        duration: 2000,
      });
      return;
    }
    if (!userId) {
      toast({
        title: i18n.t("chat:conversationToasts.notSignedIn"),
        description: i18n.t("chat:conversationToasts.renameSignIn"),
        duration: 2000,
      });
      return;
    }
    try {
      applyRenamedSummary(await renameConversation(userId, conversationId, trimmed));
    } catch (error) {
      toastError(toast, i18n.t("chat:conversationToasts.renameFailed"), error, {
        description: i18n.t("chat:conversationToasts.renameFailedBody"),
        duration: 3000,
      });
    }
  };

  // A renamed conversation, from either path: the sidebar row and the open
  // detail view take the new title without a refetch.
  const applyRenamedSummary = (summary: ConversationSummary) => {
    setConversations((prev) => {
      const updated = prev.map((c) => (c.id === summary.id ? { ...c, ...summary } : c));
      // Keep the list sorted by recent updates so the renamed chat stays current.
      return sortConversationSummaries(updated);
    });
    setCurrentConversation((prev) => {
      if (!prev || prev.id !== summary.id) return prev;
      return {
        ...prev,
        title: summary.title ?? prev.title,
        updated_at: new Date(summary.updated_at),
        agent: summary.agent ?? prev.agent,
      };
    });
    persistUIState();
  };

  // `/rename` with no text: the conversation agent's main model writes a title
  // for the branch on screen (its tip is `leafMessageId`). A loading toast
  // holds the wait; a provider that is off goes to the composer's banner,
  // which says what to turn on, instead of a generic error.
  const handleRetitleConversation = async (conversationId: string, leafMessageId: string) => {
    if (!userId || !conversationId || !leafMessageId) return;
    const pending = toast({ title: i18n.t("chat:conversationToasts.retitling"), variant: "loading" });
    try {
      const summary = await generateConversationTitle(userId, conversationId, leafMessageId);
      applyRenamedSummary(summary);
      pending?.dismiss();
      toast({
        title: i18n.t("chat:conversationToasts.renamedTo", { title: summary.title ?? "" }),
        variant: "success",
        duration: 3000,
      });
    } catch (error) {
      pending?.dismiss();
      if (!reportProviderBlock(error)) {
        toastError(toast, i18n.t("chat:conversationToasts.retitleFailed"), error);
      }
    }
  };

  const handleArchiveConversation = async (conversationId?: string | null) => {
    if (!conversationId) {
      toast({
        title: i18n.t("chat:conversationToasts.noneSelected"),
        description: i18n.t("chat:conversationToasts.archiveSelectFirst"),
        duration: 2000,
      });
      return;
    }
    if (!userId) {
      toast({
        title: i18n.t("chat:conversationToasts.notSignedIn"),
        description: i18n.t("chat:conversationToasts.archiveSignIn"),
        duration: 2000,
      });
      return;
    }
    try {
      const summary = await archiveConversation(userId, conversationId);
      setConversations((prev) => prev.filter((c) => c.id !== conversationId));
      setArchivedConversations((prev) => {
        const next = prev.filter((conversation) => conversation.id !== summary.id);
        return [summary, ...next];
      });
      if (conversationId === currentConversation?.id) {
        clearChatAndStopThinking();
      }
      toast({
        title: i18n.t("chat:conversationToasts.archived"),
        description: i18n.t("chat:conversationToasts.archivedBody"),
        duration: 2200,
      });
      persistUIState();
    } catch (error) {
      toastError(toast, i18n.t("chat:conversationToasts.archiveFailed"), error, {
        description: i18n.t("chat:conversationToasts.archiveFailedBody"),
        duration: 3000,
      });
    }
  };

  const handleUnarchiveConversation = async (conversationId?: string | null) => {
    if (!conversationId) {
      toast({
        title: i18n.t("chat:conversationToasts.noneSelected"),
        description: i18n.t("chat:conversationToasts.unarchiveSelectFirst"),
        duration: 2000,
      });
      return;
    }
    if (!userId) {
      toast({
        title: i18n.t("chat:conversationToasts.notSignedIn"),
        description: i18n.t("chat:conversationToasts.unarchiveSignIn"),
        duration: 2000,
      });
      return;
    }
    try {
      const summary = await unarchiveConversation(userId, conversationId);
      setArchivedConversations((prev) =>
        prev.filter((conversation) => conversation.id !== conversationId),
      );
      setConversations((prev) => {
        const next = prev.filter((conversation) => conversation.id !== summary.id);
        return sortConversationSummaries([summary, ...next]);
      });
      setCurrentConversation((prev) => {
        if (!prev || prev.id !== summary.id) return prev;
        return {
          ...prev,
          title: summary.title ?? prev.title,
          updated_at: new Date(summary.updated_at),
          agent: summary.agent ?? prev.agent,
          isArchived: false,
          archivedAt: null,
        };
      });
      toast({
        title: i18n.t("chat:conversationToasts.unarchived"),
        description: i18n.t("chat:conversationToasts.unarchivedBody"),
        duration: 2200,
      });
      persistUIState();
    } catch (error) {
      toastError(toast, i18n.t("chat:conversationToasts.unarchiveFailed"), error, {
        description: i18n.t("chat:conversationToasts.unarchiveFailedBody"),
        duration: 3000,
      });
    }
  };

  // Pinning moves the row between the sidebar's Pinned and Chats sections at
  // once; if the bridge refuses (the pin cap, a conversation archived in
  // another tab) the row goes back exactly as it was.
  const handleToggleConversationPin = async (conversation: ConversationSummary) => {
    if (!userId) return;
    const pinned = !conversation.isPinned;
    const setPin = (isPinned: boolean, pinnedAt: Date | null) =>
      setConversations((prev) =>
        prev.map((c) => (c.id === conversation.id ? { ...c, isPinned, pinnedAt } : c)),
      );
    setPin(pinned, pinned ? new Date() : null);
    try {
      const summary = await setConversationPinned(userId, conversation.id, pinned);
      setPin(Boolean(summary.isPinned), summary.pinnedAt ?? null);
      persistUIState();
    } catch (error) {
      setPin(Boolean(conversation.isPinned), conversation.pinnedAt ?? null);
      toastError(
        toast,
        pinned ? i18n.t("chat:conversationToasts.pinFailed") : i18n.t("chat:conversationToasts.unpinFailed"),
        error,
        {
          duration: 3500,
        },
      );
    }
  };

  // "Save chat": the open private conversation becomes a normal one. The bridge
  // queues its messages for memory, and from here on it is listed, searchable
  // and in Usage — so the summary goes to the top of Chats, the open detail and
  // the mode leave private (the card fades out of its incognito look), and
  // Share / Archive / Delete come back. A 409 means it was already saved (a
  // second tab, a double click): the same end state, so it lands the same way.
  // Resolves true once the chat is saved.
  const handleSaveCurrentConversation = async (): Promise<boolean> => {
    const conversation = currentConversation;
    if (!userId || !conversation?.id || !conversation.isPrivate) return false;
    let summary: ConversationSummary;
    try {
      summary = await saveConversation(userId, conversation.id);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) {
        toastError(toast, i18n.t("chat:conversationToasts.saveFailed"), error, { duration: 3500 });
        return false;
      }
      const { messages: _messages, created_at, ...rest } = conversation;
      summary = {
        ...rest,
        isPrivate: false,
        created_at: new Date(created_at).toISOString(),
        updated_at: new Date().toISOString(),
      };
    }
    setConversations((prev) =>
      sortConversationSummaries([summary, ...prev.filter((c) => c.id !== summary.id)]),
    );
    setCurrentConversation((prev) =>
      prev && prev.id === summary.id
        ? { ...prev, isPrivate: false, updated_at: new Date(summary.updated_at) }
        : prev,
    );
    setIsPrivateMode(false);
    toast({
      title: i18n.t("chat:conversationToasts.saved"),
      description: i18n.t("chat:conversationToasts.savedBody"),
      duration: 2600,
    });
    persistUIState();
    return true;
  };

  const handleArchiveCurrentConversation = () => {
    // Keep current-thread actions as thin wrappers over the shared row-level handlers.
    void handleArchiveConversation(currentConversation?.id);
  };

  const handleUnarchiveCurrentConversation = () => {
    // Keep current-thread actions as thin wrappers over the shared row-level handlers.
    void handleUnarchiveConversation(currentConversation?.id);
  };

  const handleOpenSearch = () => {
    if (ctx.onSearch) {
      ctx.onSearch();
      return;
    }
    // If the host shell has no search surface yet, fall back to a product placeholder toast.
    toast({
      title: i18n.t("chat:conversationToasts.searchSoon"),
      description: i18n.t("chat:conversationToasts.searchSoonBody"),
      duration: 2500,
    });
  };

  const loadArchivedConversationPage = async (page: number, options?: { reset?: boolean }) => {
    if (!userId || archivedConvIsLoading) {
      return;
    }

    setArchivedConvIsLoading(true);
    try {
      const items = await getArchivedConversations(userId, page, archivedPageSize);
      setArchivedConversations((prev) => {
        const base = options?.reset ? [] : prev;
        const seen = new Set(base.map((conversation) => conversation.id));
        const nextItems = items.filter((conversation) => !seen.has(conversation.id));
        return [...base, ...nextItems];
      });
      setArchivedConvPage(page);
      setArchivedConvHasMore(items.length >= archivedPageSize);
    } catch (error) {
      toastError(toast, i18n.t("chat:conversationToasts.archivedLoadFailed"), error, {
        description: i18n.t("chat:conversationToasts.archivedLoadFailedBody"),
        duration: 3000,
      });
      if (options?.reset) {
        setArchivedConversations([]);
      }
      setArchivedConvHasMore(false);
    } finally {
      setArchivedConvIsLoading(false);
    }
  };

  const refreshArchivedConversations = async () => {
    setArchivedConvPage(1);
    setArchivedConvHasMore(true);
    setArchivedConversations([]);
    await loadArchivedConversationPage(1, { reset: true });
  };

  const handleLoadMoreArchivedConversations = async () => {
    if (!archivedConvHasMore || archivedConvIsLoading) {
      return;
    }
    await loadArchivedConversationPage(archivedConvPage + 1);
  };

  return {
    handleConversationSelect,
    handleDeleteConversation,
    handleNewChat,
    handleTitleClick,
    handleLoadMoreConversations,
    clearChatAndStopThinking,
    handleDeleteCurrentConversation,
    handleRenameConversation,
    handleRetitleConversation,
    handleArchiveConversation,
    handleUnarchiveConversation,
    handleToggleConversationPin,
    handleSaveCurrentConversation,
    handleArchiveCurrentConversation,
    handleUnarchiveCurrentConversation,
    handleOpenSearch,
    handleForkConversation,
    refreshArchivedConversations,
    handleLoadMoreArchivedConversations,
  };
}
