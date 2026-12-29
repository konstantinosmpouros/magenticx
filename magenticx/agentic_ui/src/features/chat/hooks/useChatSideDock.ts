import { startTransition, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CanvasDockAside } from "@/features/canvas/components/CanvasDock";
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
 * at once and re-wraps, and without this the chat lands somewhere else. A
 * chat pinned to a live run stays pinned: `keepInView` stands down for it.
 *
 * `conversationKey` closes the panel when the conversation changes: its
 * content belongs to a message of the one that was open.
 *
 * A handover (canvas → panel, panel → canvas) must land in one commit, or the
 * slot empties for a frame between the two and the chat widens and narrows
 * again. The canvas lives in the URL, and the router applies a URL change as
 * a transition; so the panel's side of a handover is a transition too, and
 * React commits the two together.
 */
export function useChatSideDock({
  conversationKey,
  closeCanvas,
}: {
  conversationKey: string | null;
  closeCanvas: () => void;
}) {
  const { t } = useTranslation("chat");
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => setOpenId(null), [conversationKey]);

  const onOpen = useCallback(
    (id: string, anchor?: HTMLElement | null) =>
      keepInView(anchor, () => {
        closeCanvas();
        startTransition(() => setOpenId(id));
      }),
    [closeCanvas],
  );
  const onClose = useCallback(
    (id: string) =>
      keepInView(readingAnchor(chatColumn()), () => setOpenId((current) => (current === id ? null : current))),
    [],
  );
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

  return { aside, panelOpen, openPanel, togglePanel, yieldToCanvas, closeCanvasInPlace };
}
