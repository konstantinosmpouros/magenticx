/**
 * An Automations row's one status chip (Active / Paused, or a workflow's last
 * run: Running / Waiting / Succeeded / Failed …). A word and, while live, a
 * pulsing dot — never colour alone. `compact` is the preview's `wf-status`
 * size, the one rows use since plan 50 (the chip sits on the row's right,
 * beside its actions). It fades in when the status changes (Pause → Paused).
 *
 * Not `shared/ui/status-chip.tsx`: that chip leads every tone with an icon
 * (provider states); a row's status is a word with a live dot, as in the
 * approved preview, in the row's own tones.
 */
import { motion } from "framer-motion";

import type { AutomationRowStatus, AutomationRowTone } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

/** The chip's colours per tone (semantic tokens, so light and dark both hold). */
const TONE: Record<AutomationRowTone, string> = {
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning",
  running: "bg-primary/10 text-primary",
  danger: "bg-destructive/10 text-destructive",
  neutral: "bg-muted text-muted-foreground",
};

export function RowStatusChip({
  status,
  compact = false,
}: {
  status: AutomationRowStatus;
  /** The row's right-side size (18px high, 10.5px type). */
  compact?: boolean;
}) {
  return (
    <motion.span
      key={status.label}
      data-status={status.label}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className={cn(
        "inline-flex flex-shrink-0 items-center whitespace-nowrap rounded-full font-medium",
        compact
          ? "h-[18px] gap-1 px-1.5 text-[10.5px] leading-none"
          : "gap-1.5 px-2 py-0.5 text-[11.5px]",
        TONE[status.tone],
      )}
    >
      {status.pulse ? (
        <span
          aria-hidden
          className={cn(
            "rounded-full bg-current motion-safe:animate-pulse",
            compact ? "h-[5px] w-[5px]" : "h-1.5 w-1.5",
          )}
        />
      ) : null}
      {status.label}
    </motion.span>
  );
}
