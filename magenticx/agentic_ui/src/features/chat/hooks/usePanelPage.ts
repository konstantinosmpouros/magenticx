import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The way back from a live page that was opened from the side panel's Live
 * pages tab: to the panel, which still has that tab on show. A page opened
 * from its card has none; closing it leaves the chat.
 *
 * The back arrow and Escape go back themselves (`openPanel` closes the page in
 * the same commit, so the slot never empties). The browser's Back only takes
 * the page out of the URL, so that is noticed here. The page's X closes it for
 * good: whoever wants the chat is not given the panel.
 */
export function usePanelPage({
  conversationId,
  pageOpen,
  slotTaken,
  openPanel,
  closePage,
}: {
  conversationId: string | null;
  pageOpen: boolean;
  /** A document or a side panel stands beside the chat. */
  slotTaken: boolean;
  openPanel: () => void;
  closePage: () => void;
}) {
  // The conversation whose panel opened the page: another one's page has no way back here.
  const [from, setFrom] = useState<string | null>(null);
  const fromPanel = pageOpen && from !== null && from === conversationId;
  const wasFromPanel = useRef(false);
  const closedForGood = useRef(false);

  useEffect(() => {
    if (fromPanel) {
      wasFromPanel.current = true;
      closedForGood.current = false;
      return;
    }
    if (!wasFromPanel.current) return;
    wasFromPanel.current = false;
    const wentBack = !closedForGood.current && !pageOpen && !slotTaken && from === conversationId;
    setFrom(null);
    if (wentBack) openPanel();
  }, [fromPanel, pageOpen, slotTaken, from, conversationId, openPanel]);

  return {
    /** Said before a page opens: whether the panel's tab opens it. */
    opening: useCallback((byPanel: boolean) => setFrom(byPanel ? conversationId : null), [conversationId]),
    /** Back to the panel; null where the page did not come from it. */
    back: fromPanel ? openPanel : null,
    close: useCallback(() => {
      closedForGood.current = true;
      closePage();
    }, [closePage]),
  };
}
