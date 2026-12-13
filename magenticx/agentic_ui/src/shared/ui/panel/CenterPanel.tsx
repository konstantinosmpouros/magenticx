/**
 * The editor's container (plan 50 §3.3): on desktop a central panel over the
 * canvas, 680px wide, as tall as its content up to 80vh, anchored 9vh from the
 * top with a scrim behind; on a phone the `BottomSheet` (up to 90% high, drag
 * handle, drag down to close).
 *
 * A Radix Dialog underneath gives the focus trap, Escape and the scrim's
 * click-to-close; Framer Motion animates it (transform and opacity; a fade
 * under reduced motion). It renders in place, absolutely positioned: the
 * caller's box (the canvas) must be `relative`.
 */
import type { ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { panelMotion } from "@/shared/lib/motion/panels";
import { PANEL_SCRIM } from "@/shared/lib/consts/panel";
import { cn } from "@/shared/lib/utils";
import { focusSelf } from "@/shared/lib/focus-return";
import { BottomSheet } from "./BottomSheet";

export function CenterPanel({
  open,
  compact,
  onClose,
  label,
  children,
}: {
  open: boolean;
  /** Phone layout: a bottom sheet. */
  compact: boolean;
  onClose: () => void;
  /** The dialog's accessible name. */
  label: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion() ?? false;
  if (compact) {
    return (
      <BottomSheet open={open} onClose={onClose} label={label}>
        {children}
      </BottomSheet>
    );
  }
  const motionSet = panelMotion(reduce);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <AnimatePresence>
        {open ? (
          <>
            <DialogPrimitive.Overlay asChild forceMount>
              <motion.div
                className={cn("absolute inset-0 z-40", PANEL_SCRIM)}
                {...motionSet.backdrop}
              />
            </DialogPrimitive.Overlay>
            <div className="pointer-events-none absolute inset-0 z-50 flex items-start justify-center p-6 pt-[9vh]">
              <DialogPrimitive.Content
                asChild
                forceMount
                aria-describedby={undefined}
                // Focus the panel itself, not its first button (a ring on the close
                // button the user never aimed at); Tab still walks inside it.
                onOpenAutoFocus={focusSelf}
              >
                <motion.section
                  className="pointer-events-auto flex max-h-[min(80vh,100%)] w-[min(680px,100%)] flex-col overflow-hidden rounded-[1.4rem] border border-border/60 bg-card shadow-[0_32px_80px_-32px_hsl(var(--foreground)/0.55)] focus:outline-none dark:shadow-[0_32px_80px_-24px_hsl(0_0%_0%/0.8)]"
                  {...motionSet.content}
                >
                  <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
                  {children}
                </motion.section>
              </DialogPrimitive.Content>
            </div>
          </>
        ) : null}
      </AnimatePresence>
    </DialogPrimitive.Root>
  );
}
