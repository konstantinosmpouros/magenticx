/**
 * The bar over an open live page whose code broke: it says so and offers to ask
 * the agent for a fix. It floats over the page's foot, above the ask bar, so the
 * page stays where it is, and it never takes the focus. Only the first error of a load counts:
 * one mistake often brings a flood of others. Its state is one load's, so the
 * parent gives it a `key` per load and keeps it mounted while the files show
 * (`hidden`).
 *
 * Written here because the ready-made ones do not fit: a toast leaves by itself
 * and stands over the whole app, shadcn's `Alert` is part of the page's flow.
 */
import { useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { TriangleAlert, X } from "lucide-react";

import { EASE_ENTER, EASE_EXIT } from "@/shared/lib/motion/panels";
import { LivePageErrorSchema } from "@/shared/lib/schemas";
import type { LivePageError } from "@/shared/lib/types";
import { Button } from "@/shared/ui/button";

import { useFrameMessage } from "../../hooks/useFrameMessage";

export function LivePageTrouble({
  frame,
  hidden,
  onAskToFix,
  onDismiss,
}: {
  frame: RefObject<HTMLIFrameElement>;
  hidden: boolean;
  /** Asks the agent, through the message box; null where there is none. */
  onAskToFix: ((error: LivePageError) => void) | null;
  /** The bar was closed with its ×, which had the focus. */
  onDismiss: () => void;
}) {
  const { t } = useTranslation("livepages");
  const reduce = useReducedMotion() ?? false;
  const [error, setError] = useState<LivePageError | null>(null);
  const [closed, setClosed] = useState(false);
  useFrameMessage(frame, LivePageErrorSchema, (next) => setError((first) => first ?? next));

  return (
    // The region is there before its words, or a screen reader would not say them.
    <div
      role="status"
      className="pointer-events-none"
      data-testid="live-page-trouble"
    >
      <AnimatePresence>
        {error && !closed && !hidden ? (
          <motion.div
            initial={{ opacity: 0, y: reduce ? 0 : 8 }}
            animate={{ opacity: 1, y: 0, transition: { duration: 0.2, ease: EASE_ENTER } }}
            exit={{ opacity: 0, transition: { duration: 0.13, ease: EASE_EXIT } }}
            className="pointer-events-auto mx-auto flex max-w-[640px] flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card py-2.5 pl-4 pr-2.5 shadow-[0_10px_30px_-10px_hsl(var(--scrim)/0.28)]"
          >
            <p className="flex min-w-[9rem] flex-1 items-center gap-3 text-[13px] leading-5 text-foreground">
              <TriangleAlert className="size-[18px] shrink-0 text-warning" aria-hidden />
              {t("trouble.title")}
            </p>
            <div className="ml-auto flex items-center gap-1.5">
              {onAskToFix ? (
                <Button
                  type="button"
                  size="sm"
                  className="touch-hit relative text-[13px] font-semibold"
                  onClick={() => {
                    onAskToFix(error);
                    setClosed(true);
                  }}
                >
                  {t("trouble.ask")}
                </Button>
              ) : null}
              <button
                type="button"
                aria-label={t("trouble.dismiss")}
                className="touch-hit relative grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-ring"
                onClick={() => {
                  setClosed(true);
                  onDismiss();
                }}
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
