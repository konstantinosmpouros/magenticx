/**
 * Builder mode, above the composer (plan 50 R10): while the Workflow
 * builder's draft tile is the conversation's last answer, the next message
 * goes to the builder and changes that draft. This line says so — "Changes go
 * to the Workflow builder · Daily ops digest" — with the way out, "Back to
 * Omni", after which the next message goes to the conversation's own agent
 * again. Built from scratch like the composer's other notice rows (no
 * ready-made component is a composer notice); same chip look as theirs.
 */
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Workflow as WorkflowIcon, X } from "lucide-react";

import { EASE_ENTER } from "@/shared/lib/motion/panels";
import type { WorkflowFollowUpTarget } from "@/features/chat/lib/workflowBuilds";

export function WorkflowBuilderModeNotice({
  target,
  conversationAgentName,
  onLeave,
}: {
  target: WorkflowFollowUpTarget | null;
  /** The agent the next message goes to after leaving (the header picker's). */
  conversationAgentName?: string | null;
  onLeave: () => void;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <AnimatePresence initial={false}>
      {target ? (
        <motion.div
          key={target.messageId}
          initial={reduce ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: 4 }}
          transition={{ duration: 0.2, ease: EASE_ENTER }}
          className="mb-2 flex min-w-0 items-center gap-2 rounded-2xl border border-primary/30 bg-card px-3 py-1.5 text-xs shadow-card"
          role="status"
          data-testid="workflow-builder-mode"
        >
          <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-primary/[0.12] text-primary">
            <WorkflowIcon className="h-3 w-3" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 truncate text-foreground">
            <span className="font-medium">
              {/* A phone keeps only the name, so the draft's name still fits. */}
              <span className="hidden sm:inline">Changes go to the </span>
              {target.agentName}
            </span>
            {target.draftName ? <span className="text-muted-foreground"> · {target.draftName}</span> : null}
          </span>
          <button
            type="button"
            onClick={onLeave}
            className="relative inline-flex min-h-[1.75rem] flex-shrink-0 items-center gap-1 rounded-full px-2.5 font-medium text-primary transition-colors duration-150 after:absolute after:-inset-1.5 after:content-[''] hover:bg-primary/10 focus-ring"
            aria-label={`Leave the ${target.agentName}${conversationAgentName ? `: back to ${conversationAgentName}` : ""}`}
          >
            <X className="h-3.5 w-3.5" aria-hidden />
            {conversationAgentName ? `Back to ${conversationAgentName}` : "Leave"}
          </button>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
