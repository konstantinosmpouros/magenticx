import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";

import { cn } from "@/shared/lib/utils";
import { RADIX_MOTION, SCRIM } from "@/shared/lib/motion/panels";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { returnFocusOnlyForKeyboard } from "@/shared/lib/focus-return";

// The window of the conversation's two large views (the agent map, the plan),
// opened from its side panel. On a desktop it stands in the middle of the whole
// page over the dimmed app, as large as Settings; on a phone it is a bottom
// sheet. Modal (a Radix dialog): Esc or a click outside closes it, focus stays
// inside and goes back to the button only after keyboard use
// (shared/lib/focus-return). What goes inside (a header, the scrolling views)
// is the view's own.

type ConversationWindowProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Nothing to show yet: a shorter card on a desktop. */
  compact?: boolean;
  contentRef?: React.Ref<HTMLDivElement>;
  onOpenAutoFocus?: (event: Event) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** The panel's own entrance has finished. */
  onEntered?: () => void;
  children: React.ReactNode;
};

export function ConversationWindow({
  open,
  onOpenChange,
  compact = false,
  contentRef,
  onOpenAutoFocus,
  onEscapeKeyDown,
  onEntered,
  children,
}: ConversationWindowProps) {
  const isMobile = useIsMobile();

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        {/* Appears and leaves with the shared panel motion (shared/lib/motion/panels):
            a panel on a desktop, a bottom sheet on a phone. */}
        <DialogPrimitive.Overlay
          className={cn("fixed inset-0 z-[92]", SCRIM, RADIX_MOTION.backdrop)}
        />
        <DialogPrimitive.Content
          ref={contentRef}
          aria-describedby={undefined}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={returnFocusOnlyForKeyboard}
          onEscapeKeyDown={onEscapeKeyDown}
          className={cn(
            "fixed z-[92] flex flex-col overflow-hidden border border-border/70 bg-card text-card-foreground shadow-2xl focus:outline-none",
            isMobile
              ? cn(
                  "inset-x-0 bottom-0 h-[85dvh] rounded-t-[1.4rem] border-b-0",
                  RADIX_MOTION.sheet.bottom,
                )
              : cn(
                  "left-1/2 top-1/2 w-[min(72rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[1.4rem]",
                  compact ? "h-[min(24rem,90dvh)]" : "h-[min(54rem,90dvh)]",
                  RADIX_MOTION.panel,
                ),
          )}
          // Children's own animations bubble here too, hence the target check.
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) onEntered?.();
          }}
        >
          {/* A wash of the brand colour along the top edge. */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-primary/[0.07] to-transparent" />
          {isMobile ? (
            <div className="relative mx-auto mt-2.5 h-1 w-10 flex-shrink-0 rounded-full bg-muted-foreground/25" />
          ) : null}
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
