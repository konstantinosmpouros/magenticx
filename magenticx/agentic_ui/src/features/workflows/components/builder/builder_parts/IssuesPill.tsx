import { AlertTriangle, ChevronDown, Loader2 } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import type { WorkflowBuilderIssue } from "@/shared/lib/types";
import { KindTile } from "../../workflow_parts/KindTile";
import { HEADER_HIT } from "@/features/workflows/lib/builder/consts";

/**
 * The header's red outlined "⚠ N issues ▾" (plan 50 §3.2), hidden at 0:
 * a dropdown of each issue's step (its kind tile and name) and message.
 * Picking one selects the step, centres the camera on it and opens its
 * editor (`onPick`; a workflow-level issue opens the settings). While the
 * server's check is on its way with nothing to show, a quiet "Checking…".
 */
export function IssuesPill({
  issues,
  checking,
  compact,
  nodeName,
  nodeKind,
  onPick,
}: {
  issues: readonly WorkflowBuilderIssue[];
  checking: boolean;
  compact: boolean;
  nodeName: (nodeId: string) => string;
  nodeKind: (nodeId: string) => string | null;
  onPick: (issue: WorkflowBuilderIssue) => void;
}) {
  const reduce = useReducedMotion() ?? false;
  const count = issues.length;
  const word = count === 1 ? "issue" : "issues";
  return (
    <AnimatePresence initial={false} mode="wait">
      {count ? (
        <motion.div
          key="issues"
          className="flex-shrink-0"
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.16 }}
        >
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={cn(
                  HEADER_HIT,
                  "inline-flex h-6 items-center gap-1 rounded-full border border-destructive/45 bg-destructive/[0.07] pl-2 pr-1.5 text-[11.5px] font-medium tabular-nums text-destructive transition-colors hover:bg-destructive/[0.12] focus-ring data-[state=open]:bg-destructive/[0.12]",
                )}
                aria-label={`${count} ${word}: show them`}
                data-testid="workflow-issues-pill"
              >
                <AlertTriangle className="h-3 w-3" aria-hidden />
                {count}
                {compact ? null : ` ${word}`}
                <ChevronDown className="h-3 w-3 opacity-70" aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              collisionPadding={12}
              className="scrollbar-muted max-h-[min(26rem,70vh)] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto p-1"
              data-testid="workflow-issues-menu"
            >
              <DropdownMenuLabel className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground">
                Fix {count === 1 ? "this" : "these"} before saving
              </DropdownMenuLabel>
              {issues.map((issue) => {
                const kind = issue.nodeId ? nodeKind(issue.nodeId) : null;
                return (
                  <DropdownMenuItem
                    key={issue.id}
                    onSelect={() => onPick(issue)}
                    className="items-start gap-2.5 rounded-md px-2 py-1.5"
                  >
                    {kind ? (
                      <KindTile kind={kind} size="sm" />
                    ) : (
                      <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                        <AlertTriangle className="h-3 w-3" aria-hidden />
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-[12.5px] font-medium text-foreground">
                        {issue.nodeId ? nodeName(issue.nodeId) : "Workflow"}
                      </span>
                      <span
                        className={cn(
                          "block text-[11.5px] leading-4",
                          issue.severity === "error" ? "text-destructive" : "text-[hsl(var(--warning))]",
                        )}
                      >
                        {issue.message}
                      </span>
                    </span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </motion.div>
      ) : checking ? (
        <motion.span
          key="checking"
          className="hidden flex-shrink-0 items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          aria-live="polite"
        >
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          Checking…
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}
