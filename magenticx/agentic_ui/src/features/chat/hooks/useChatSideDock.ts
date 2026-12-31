import { startTransition, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CanvasDockAside } from "@/features/canvas/components/CanvasDock";
import { isSchedulePanelClosed, setSchedulePanelClosed } from "@/features/chat/lib/closedSchedulePanels";
import { keepInView, readingAnchor } from "@/features/chat/lib/keepInView";

/** The conversation's own panel (`ConversationPanel`) among the panels the slot can hold. */
const CONVERSATION_PANEL_ID = "conversation";

/** The chat column `CanvasDock` lays out (its reading place is held across a change). */
function chatColumn(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-chat-column]");
}

/**
 * Who holds the slot beside the chat (`CanvasDock`): the document canvas (in
 * the URL) or one of the chat's side panels (here). Opening either closes the
 * other. Every change keeps the reader's place: what was clicked when a panel
 * opens, the line being read when one closes — the column narrows or widens
 * and re-wraps, and without this the chat lands somewhere else. A
 * chat pinned to a live run stays pinned: `keepInView` stands down for it.
 *
 * The panel closes when the conversation changes: its content belongs to a
 * message of the one that was open. The chats of one schedule count as one
 * conversation here, so it stays while the user goes from run to run.
 *
 * In a schedule's chat the panel opens by itself (`enterSchedule`, called by
 * `SchedulePanelEntry` where it fits) unless the user closed it in that
 * schedule's chats before.
 *
 * A handover (canvas → panel, panel → canvas) must land in one commit, or the
 * slot empties for a frame between the two and the chat widens and narrows
 * again. The canvas lives in the URL, and the router applies a URL change as
 * a transition; so the panel's side of a handover is a transition too, and
 * React commits the two together.
 */
export function useChatSideDock({
  conversationId,
  scheduleId,
  canvasOpen,
  closeCanvas,
}: {
  conversationId: string | null;
  /** The schedule whose run made the conversation. */
  scheduleId: string | null;
  canvasOpen: boolean;
  closeCanvas: () => void;
}) {
  const { t } = useTranslation("chat");
  const [openId, setOpenId] = useState<string | null>(null);
  const [openedItself, setOpenedItself] = useState(false);

  // During render, not in an effect: the new chat never shows the other's panel.
  const chatKey = scheduleId ? `schedule:${scheduleId}` : conversationId;
  const [lastChatKey, setLastChatKey] = useState(chatKey);
  if (chatKey !== lastChatKey) {
    setLastChatKey(chatKey);
    setOpenId(null);
  }

  const onOpen = useCallback(
    (id: string, anchor?: HTMLElement | null) => {
      if (scheduleId && id === CONVERSATION_PANEL_ID) setSchedulePanelClosed(scheduleId, false);
      setOpenedItself(false);
      keepInView(anchor, () => {
        closeCanvas();
        startTransition(() => setOpenId(id));
      });
    },
    [closeCanvas, scheduleId],
  );
  const onClose = useCallback(
    (id: string) => {
      if (scheduleId && id === CONVERSATION_PANEL_ID) setSchedulePanelClosed(scheduleId, true);
      keepInView(readingAnchor(chatColumn()), () => setOpenId((current) => (current === id ? null : current)));
    },
    [scheduleId],
  );
  const enterSchedule = () => {
    if (!scheduleId || canvasOpen || openId || isSchedulePanelClosed(scheduleId)) return;
    setOpenedItself(true);
    keepInView(readingAnchor(chatColumn()), () => setOpenId(CONVERSATION_PANEL_ID));
  };
  /** The window became too narrow for a panel nobody asked for. */
  const leaveNarrow = () => {
    if (openedItself) setOpenId((current) => (current === CONVERSATION_PANEL_ID ? null : current));
  };
  const panelOpen = openId === CONVERSATION_PANEL_ID;
  const openPanel = useCallback(() => onOpen(CONVERSATION_PANEL_ID, readingAnchor(chatColumn())), [onOpen]);
  /** The header's button: opens the conversation's panel, or closes it. */
  const togglePanel = useCallback(
    () => (panelOpen ? onClose(CONVERSATION_PANEL_ID) : openPanel()),
    [panelOpen, onClose, openPanel],
  );
  const aside = useMemo<CanvasDockAside>(
    () => ({ openId, label: t("sideDock.label"), onOpen, onClose }),
    [openId, t, onOpen, onClose],
  );

  /** Run before the canvas opens: the canvas takes the slot (in the URL change's commit). */
  const yieldToCanvas = useCallback(() => startTransition(() => setOpenId(null)), []);
  /** Closes the canvas, keeping the line being read in place as the chat widens. */
  const closeCanvasInPlace = useCallback(() => keepInView(readingAnchor(chatColumn()), closeCanvas), [closeCanvas]);

  return {
    aside,
    panelOpen,
    openedItself,
    openPanel,
    togglePanel,
    enterSchedule,
    leaveNarrow,
    yieldToCanvas,
    closeCanvasInPlace,
  };
}
