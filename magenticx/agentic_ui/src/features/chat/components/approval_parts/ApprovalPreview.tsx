import { useId, useState } from "react";
import { FileText } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import {
  hasApprovalDetail,
  isFilePreview,
  isLongPreview,
  splitApprovalTarget,
  type ApprovalSummary,
} from "@/features/chat/lib/approvalPresentation";
import { HitlActionSummary } from "@/features/chat/components/message_parts/HitlActionSummary";

/**
 * What is being approved, always in view: the target as a mono chip (a path,
 * an identifier) and the rest of the action's detail under it — the file's
 * content, the diff, the command, the arguments. A long preview starts clamped
 * behind a fade with one toggle for the whole of it ("Show full file" /
 * "Show less"); a command to run is never clamped. Opening it swaps the clamp
 * for a scroll area instead of animating a height.
 */
export function ApprovalPreview({ summary }: { summary: ApprovalSummary }) {
  const [open, setOpen] = useState(false);
  const previewId = useId();
  const { target, rest } = splitApprovalTarget(summary);
  const hasDetail = hasApprovalDetail(rest);
  const long = hasDetail && isLongPreview(rest);
  const clamped = long && !open;

  if (!target && !hasDetail) return null;
  return (
    <div className="mt-2.5 min-w-0">
      {target ? (
        <span className="inline-flex max-w-full items-start gap-1.5 rounded-lg bg-muted px-2 py-1 font-mono text-xs leading-5 text-muted-foreground">
          <FileText className="mt-[3px] h-3 w-3 shrink-0" aria-hidden />
          <span className="min-w-0 break-all">{target}</span>
        </span>
      ) : null}
      {hasDetail ? (
        <div className={cn(target && "mt-3")}>
          <div
            id={previewId}
            className={cn(
              "scrollbar-muted relative min-w-0 overscroll-contain",
              clamped
                ? "max-h-[8.25rem] overflow-hidden [&_.scrollbar-muted]:overflow-hidden"
                : "max-h-[min(22rem,45vh)] overflow-y-auto",
            )}
          >
            <HitlActionSummary summary={rest} clip={false} />
            {clamped ? (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent"
              />
            ) : null}
          </div>
          {long ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={previewId}
              onClick={() => setOpen((value) => !value)}
              className="mt-1 inline-flex min-h-8 items-center rounded-md text-[13px] font-semibold text-primary hover:underline focus-ring [@media(pointer:coarse)]:min-h-11"
            >
              {open ? "Show less" : isFilePreview(rest) ? "Show full file" : "Show more"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
