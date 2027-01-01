import { forwardRef, type ReactNode } from "react";
import { motion, useIsPresent, useReducedMotion } from "framer-motion";

import { APPROVAL_EASE, APPROVAL_FOLD } from "@/features/chat/lib/approvalMotion";
import { CLIP_CARD } from "@/features/chat/lib/paneHeight";
import { cn } from "@/shared/lib/utils";

type ApprovalSurfaceProps = {
  /** The border's tone: the ask's, or its outcome's. */
  className: string;
  /** In the composer's slot, which stands on its bottom edge; inline, a card hangs from its top. */
  takeover: boolean;
  /** It takes the place of the ask just answered: under reduced motion, with no entrance. */
  replaces?: boolean;
  busy?: boolean;
  labelledBy?: string;
  label?: string;
  children: ReactNode;
};

/**
 * The approval card's box, one for the ask and one for its receipt, so the two
 * can hand over inside an `AnimatePresence`. The answered ask leaves the flow at
 * the size it had and fades while it glides towards the line that replaces it,
 * held by the edge both share. Only transform and opacity move: the room the
 * receipt gives back is given at once, under the fading ask. While it leaves it
 * cannot be pressed, focused or read out.
 */
export const ApprovalSurface = forwardRef<HTMLElement, ApprovalSurfaceProps>(function ApprovalSurface(
  { className, takeover, replaces = false, busy, labelledBy, label, children },
  ref,
) {
  const reduceMotion = useReducedMotion();
  const leaving = !useIsPresent();
  return (
    <motion.section
      ref={ref}
      tabIndex={-1}
      initial={reduceMotion ? (replaces ? false : { opacity: 0 }) : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{
        opacity: 0,
        y: reduceMotion ? 0 : takeover ? APPROVAL_FOLD.glide : -APPROVAL_FOLD.glide,
        transition: { duration: reduceMotion ? 0 : APPROVAL_FOLD.seconds, ease: "easeOut" },
      }}
      transition={{ duration: 0.24, ease: APPROVAL_EASE }}
      aria-labelledby={labelledBy}
      aria-label={label}
      data-busy={busy}
      {...(leaving ? { inert: "", "aria-hidden": true } : {})}
      {...CLIP_CARD}
      className={cn(
        "overflow-hidden rounded-[1.4rem] border bg-card [container-type:inline-size] outline-none shadow-[0_1px_2px_hsl(var(--foreground)/0.04),0_8px_24px_-12px_hsl(var(--foreground)/0.12)] transition-colors duration-200",
        takeover && "z-20",
        leaving && cn("pointer-events-none absolute inset-x-0 z-20", takeover ? "bottom-0" : "top-0"),
        className,
      )}
    >
      {children}
    </motion.section>
  );
});
