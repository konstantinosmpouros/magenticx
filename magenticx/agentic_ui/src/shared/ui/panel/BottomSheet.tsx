/**
 * The phone's bottom sheet with a drag handle: up to 90% of its box high,
 * dragged down (or flicked) to close. A Radix Dialog underneath gives it the
 * focus trap, Escape and the scrim's click-to-close; Framer Motion slides it
 * (transform only; a fade under reduced motion).
 *
 * Not `shared/ui/sheet.tsx`: that Sheet animates with CSS on Radix's
 * `data-state`, which fights a drag gesture, and has no handle. Same Radix
 * primitive, so it behaves the same otherwise.
 *
 * It renders in place (no portal), absolutely positioned: the caller's box
 * must be `relative` (the builder's canvas, a page), so the sheet covers that
 * box and not the whole app.
 */
import type { ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  AnimatePresence,
  motion,
  useDragControls,
  useReducedMotion,
  type PanInfo,
} from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { focusSelf } from "@/shared/lib/focus-return";
import { sheetMotion } from "@/shared/lib/motion/panels";
import { PANEL_SCRIM } from "@/shared/lib/consts/panel";

/** How far (px) or how fast (px/s) a downward drag must go to close the sheet. */
const CLOSE_OFFSET = 120;
const CLOSE_VELOCITY = 600;

/** Whether a drag that ended with this offset and velocity closes the sheet. */
const dragCloses = (info: Pick<PanInfo, "offset" | "velocity">) =>
  info.offset.y > CLOSE_OFFSET || info.velocity.y > CLOSE_VELOCITY;

export function BottomSheet({
  open,
  onClose,
  label,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  /** The dialog's accessible name. */
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const drag = useDragControls();
  const reduce = useReducedMotion() ?? false;
  const motionSet = sheetMotion("bottom", reduce);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <AnimatePresence>
        {open ? (
          <>
            <DialogPrimitive.Overlay asChild forceMount>
              <motion.div
                key="sheet-scrim"
                className={cn("absolute inset-0 z-40", PANEL_SCRIM)}
                {...motionSet.backdrop}
              />
            </DialogPrimitive.Overlay>
            <DialogPrimitive.Content
              asChild
              forceMount
              aria-describedby={undefined}
              // Focus the panel itself, not its first button (a ring on the close
              // button the user never aimed at); Tab still walks inside it.
              onOpenAutoFocus={focusSelf}
            >
              <motion.section
                key="sheet"
                className={cn(
                  "absolute inset-x-0 bottom-0 z-50 flex max-h-[90%] flex-col overflow-hidden rounded-t-[1.6rem] border-t border-border/60 bg-card shadow-[0_-18px_48px_-24px_hsl(var(--foreground)/0.5)] focus:outline-none",
                  className,
                )}
                {...motionSet.content}
                drag="y"
                dragControls={drag}
                dragListener={false}
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 0.6 }}
                onDragEnd={(_, info) => {
                  if (dragCloses(info)) onClose();
                }}
              >
                <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
                <div
                  data-sheet-handle=""
                  className="flex flex-shrink-0 cursor-grab touch-none justify-center pb-1 pt-2.5 active:cursor-grabbing"
                  onPointerDown={(e) => drag.start(e)}
                  aria-hidden
                >
                  <span className="h-1 w-10 rounded-full bg-muted-foreground/30" />
                </div>
                <div className="flex min-h-0 flex-1 flex-col">{children}</div>
              </motion.section>
            </DialogPrimitive.Content>
          </>
        ) : null}
      </AnimatePresence>
    </DialogPrimitive.Root>
  );
}
