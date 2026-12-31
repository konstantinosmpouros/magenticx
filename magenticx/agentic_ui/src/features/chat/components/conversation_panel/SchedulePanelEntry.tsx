import { useEffect, useRef } from "react";

import { useSideDock } from "@/shared/lib/sideDock";

/** The dock says it fits until it has measured its room; that takes a frame or two. */
const MEASURED_MS = 100;

/**
 * Opens the side panel as the user enters a schedule's chat, where it fits
 * beside the chat. Asked once per entry (the parent keys this by schedule): a
 * window that becomes wide enough later does not pop it open, and one that
 * becomes too narrow puts away a panel that opened by itself, which would
 * otherwise turn into a sheet over the chat.
 */
export function SchedulePanelEntry({ onEnter, onNarrow }: { onEnter: () => void; onNarrow: () => void }) {
  const canDock = useSideDock()?.canDock ?? false;
  const latest = useRef({ canDock, onEnter, onNarrow });
  useEffect(() => {
    latest.current = { canDock, onEnter, onNarrow };
  });
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (latest.current.canDock) latest.current.onEnter();
    }, MEASURED_MS);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!canDock) latest.current.onNarrow();
  }, [canDock]);
  return null;
}
