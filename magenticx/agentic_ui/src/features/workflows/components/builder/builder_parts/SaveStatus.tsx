import { AlertTriangle, Check, Loader2 } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type { WorkflowSaveStatus } from "@/shared/lib/types";
import { HEADER_HIT } from "@/features/workflows/lib/builder/consts";
import { saveStatusText } from "@/features/workflows/lib/builder/draftState";

/**
 * The header's save status (plan 50 §3.2, R5 D1): an amber dot and
 * "Unsaved changes" while the draft has edits not yet on the server (it saves
 * itself ~1.5 s after the last one), a spinner while it saves, a quiet ✓
 * "Saved" after each autosave (tooltip "Draft saved · live: vN" / "never
 * published"). "Not saved" (a failed save) and "Changed elsewhere" (another
 * tab saved; reload) in red. A click saves now (as Ctrl+S) — or, after a
 * conflict, offers the reload again. A never-saved, untouched workflow shows
 * nothing. On a phone the words are for screen readers only.
 */
export function SaveStatus({
  status,
  liveVersionNo,
  compact,
  onClick,
}: {
  status: WorkflowSaveStatus;
  liveVersionNo: number | null;
  compact: boolean;
  onClick: () => void;
}) {
  if (status === "none") return null;
  const { label, tip } = saveStatusText(status, liveVersionNo);
  const alarm = status === "error" || status === "conflict";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          disabled={status === "saving"}
          aria-live="polite"
          data-testid="workflow-save-status"
          data-state={status}
          className={cn(
            HEADER_HIT,
            "inline-flex flex-shrink-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-[12px] transition-colors hover:text-foreground focus-ring disabled:cursor-default",
            alarm ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {status === "saving" ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          ) : status === "unsaved" ? (
            <span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--warning))]" aria-hidden />
          ) : alarm ? (
            <AlertTriangle className="h-3 w-3" aria-hidden />
          ) : (
            <Check className="h-3 w-3 text-muted-foreground/70" aria-hidden />
          )}
          <span className={cn(compact && "sr-only")}>{label}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="text-xs">
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}
