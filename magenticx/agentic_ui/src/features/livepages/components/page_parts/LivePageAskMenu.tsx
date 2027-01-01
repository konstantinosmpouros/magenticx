/**
 * The small menu of a right click in the page: "Ask about this". The click
 * happened inside the frame, so the app draws the menu over it, at the place
 * the page named, kept inside the panel. It is the app's own dropdown on an
 * invisible trigger at that point: Radix's context menu opens only from a
 * click of our own document.
 */
import { useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { Orb } from "@/shared/ui/orb";

const clamp = (value: number, max: number): number => Math.min(Math.max(value, 0), Math.max(max, 0));

export function LivePageAskMenu({
  at,
  stage,
  reason,
  onAsk,
  onClose,
  onDone,
}: {
  /** Where the page was clicked, in the frame; null while the menu is closed. */
  at: { x: number; y: number } | null;
  /** What the frame fills: its corner is the frame's, and the menu stays in it. */
  stage: RefObject<HTMLElement>;
  /** Why the agent cannot be asked now; shown in the item's place. */
  reason: string | null;
  onAsk: () => void;
  /** Closed without asking. */
  onClose: () => void;
  /** The menu is gone: the focus goes on, to the line to write in or back to the page. */
  onDone: () => void;
}) {
  const { t } = useTranslation("livepages");
  const item = useRef<HTMLDivElement>(null);
  const open = at !== null;
  // It stays where it was while it fades out.
  const last = useRef({ x: 0, y: 0 });
  if (at) last.current = at;
  const area = stage.current;

  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  // What was clicked has moved under it.
  useEffect(() => {
    if (!open) return;
    const onResize = () => close.current();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={(next) => !next && onClose()}>
      {/* In the stage itself, or its place would be measured from the bar at the foot. */}
      {area
        ? createPortal(
            <DropdownMenuTrigger asChild>
              <span
                aria-hidden
                aria-label={t("ask.menu")}
                tabIndex={-1}
                className="pointer-events-none absolute size-px"
                style={{
                  left: clamp(last.current.x, area.clientWidth),
                  top: clamp(last.current.y, area.clientHeight),
                }}
              />
            </DropdownMenuTrigger>,
            area,
          )
        : null}
      <DropdownMenuContent
        align="start"
        sideOffset={4}
        collisionBoundary={area}
        collisionPadding={8}
        className="max-w-64"
        data-testid="live-page-ask-menu"
        // The one item has the focus at once, so Enter asks.
        onFocus={(event) => {
          if (event.target === event.currentTarget) item.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onDone();
        }}
      >
        {reason ? (
          <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
            {reason}
          </p>
        ) : (
          <DropdownMenuItem ref={item} onSelect={onAsk} className="[@media(pointer:coarse)]:min-h-11">
            <Orb size={18} />
            {t("ask.about")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
