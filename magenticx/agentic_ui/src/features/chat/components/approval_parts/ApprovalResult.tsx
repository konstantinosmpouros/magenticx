import { motion, useReducedMotion } from "framer-motion";
import { Check, CheckCheck, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";

/**
 * An approval card after its decision, collapsed to one line: a tick that pops
 * in for an approval, a muted cross for a rejection (its reason quoted, or "No
 * reason given"), a neutral double tick when the outcome is not known yet. A
 * status region, so the outcome is announced as well as shown.
 */
export function ApprovalResult({
  outcome,
  title,
  detail,
}: {
  outcome: "approved" | "rejected" | "sent";
  title: string;
  detail?: string;
}) {
  const reduceMotion = useReducedMotion();
  const Icon = outcome === "approved" ? Check : outcome === "rejected" ? X : CheckCheck;
  return (
    <motion.div
      role="status"
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0.15 : 0.3, ease: [0.23, 1, 0.32, 1] }}
      className="flex min-w-0 items-center gap-2.5"
    >
      <motion.span
        aria-hidden
        // The tick pops (a slight overshoot), on transform and opacity only.
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.5 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={
          reduceMotion
            ? { duration: 0.15 }
            : { duration: 0.35, ease: [0.34, 1.56, 0.64, 1], delay: 0.05 }
        }
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
          outcome === "approved" ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
        )}
      >
        <motion.span
          initial={
            reduceMotion || outcome !== "approved" ? false : { opacity: 0, scale: 0.4, rotate: -20 }
          }
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1], delay: 0.15 }}
          className="flex"
        >
          <Icon className="h-4 w-4" strokeWidth={2.6} />
        </motion.span>
      </motion.span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-foreground">{title}</span>
        {detail ? (
          <span className="block truncate text-xs text-muted-foreground" title={detail}>
            {detail}
          </span>
        ) : null}
      </span>
    </motion.div>
  );
}
