/**
 * The composer's agent-mode chip (plan 50 §3.8, the shared pattern for
 * agent-kind commands: `/workflow` now, `/research` and `/plan` later), as in
 * ChatGPT's Deep Research: right of the "+", the answering agent's icon and
 * name with a small ✕. While it shows, the next message goes to that agent;
 * the ✕ leaves the mode. Built here because no ready-made component is a
 * dismissible composer mode (shadcn's Badge has no icon or close slot); the
 * pill is StatusChip's neutral tone at the composer controls' height.
 *
 * Switching modes replaces the chip in place: the leaving chip is popped out
 * of the row (`popLayout`: pinned where it was, out of the flow) and fades
 * over the new one, so the row never holds room for two chips and the text
 * after it moves once. The caller's row must be `position: relative`.
 */
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { EASE_ENTER } from "@/shared/lib/motion/panels";
import type { ComposerAgentMode } from "@/shared/lib/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

export function ComposerModeChip({
  mode,
  onExited,
}: {
  mode: ComposerAgentMode | null;
  /** After the ✕: the composer puts the caret back in its text. */
  onExited?: () => void;
}) {
  const { t } = useTranslation("common");
  const reduce = useReducedMotion() ?? false;
  const exitLabel = mode ? t("composerMode.stopUsing", { mode: mode.label }) : "";
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {mode ? (
        <motion.span
          key={`${mode.command}:${mode.agentId ?? "armed"}`}
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          // Out quicker than in, and without the shrink: a cross-fade in place.
          exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.12, ease: EASE_ENTER } }}
          transition={{ duration: 0.18, ease: EASE_ENTER }}
          className="inline-flex h-8 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-primary/10 pl-2.5 pr-1 text-[13px] font-medium leading-none text-primary"
          data-testid="composer-mode-chip"
          data-command={mode.command}
          data-agent-id={mode.agentId ?? undefined}
        >
          <mode.icon className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
          {/* A narrow phone row truncates the name; the ✕ always stays in view. */}
          <span className="min-w-0 truncate">{mode.label}</span>
          <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => {
                  mode.onExit();
                  onExited?.();
                }}
                aria-label={exitLabel}
                // 24px visible; the 44px touch target stops at the gap to the next control.
                className="touch-hit relative inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-primary/80 transition-colors duration-150 [--touch-hit-w:2.5rem] hover:bg-primary/15 hover:text-primary focus-ring"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" align="center">
              <p>{exitLabel}</p>
            </TooltipContent>
          </Tooltip>
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}
