import { Check, Loader2 } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { HEADER_HIT } from "@/features/workflows/lib/builder/consts";


/**
 * The header's save status (plan 50 §3.2): an amber dot and "Unsaved
 * changes" while the draft has edits, a quiet ✓ "Saved" once stored, a
 * spinner while it saves. A click saves now (as Ctrl+S). A never-saved,
 * untouched workflow shows nothing. On a phone the words are for screen
 * readers only.
 */
export function SaveStatus({
  dirty,
  saving,
  saved,
  version,
  compact,
  onSave,
}: {
  dirty: boolean;
  saving: boolean;
  /** The workflow exists on the server (it has been created). */
  saved: boolean;
  /** The saved version, for the tooltip. */
  version: number | null;
  compact: boolean;
  onSave: () => void;
}) {
  if (!dirty && !saved && !saving) return null;
  const label = saving ? "Saving…" : dirty ? "Unsaved changes" : "Saved";
  const tip = dirty ? "Save now · Ctrl S" : version !== null ? `Saved · version ${version}` : "Saved";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          aria-live="polite"
          data-testid="workflow-save-status"
          data-state={saving ? "saving" : dirty ? "dirty" : "saved"}
          className={cn(
            HEADER_HIT,
            "inline-flex flex-shrink-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground focus-ring disabled:cursor-default",
          )}
        >
          {saving ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          ) : dirty ? (
            <span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--warning))]" aria-hidden />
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
