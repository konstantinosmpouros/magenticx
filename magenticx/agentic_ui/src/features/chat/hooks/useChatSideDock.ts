import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CanvasDockAside } from "@/features/canvas/components/CanvasDock";
import { keepInView, readingAnchor } from "@/features/chat/lib/keepInView";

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
        setOpenId(id);
      }),
    [closeCanvas],
  );
  const onClose = useCallback(
    (id: string) =>
      keepInView(readingAnchor(chatColumn()), () => setOpenId((current) => (current === id ? null : current))),
    [],
  );
  const aside = useMemo<CanvasDockAside>(
    () => ({ openId, label: t("sideDock.label"), onOpen, onClose }),
    [openId, t, onOpen, onClose],
  );

  /** Run before the canvas opens: the canvas takes the slot. */
  const yieldToCanvas = useCallback(() => setOpenId(null), []);
  /** Closes the canvas, keeping the line being read in place as the chat widens. */
  const closeCanvasInPlace = useCallback(() => keepInView(readingAnchor(chatColumn()), closeCanvas), [closeCanvas]);

  return { aside, yieldToCanvas, closeCanvasInPlace };
}
