import type { ApprovalAction, ApprovalTone } from "@/features/chat/lib/approvalActions";
import { cn } from "@/shared/lib/utils";

/**
 * The pieces every approval row is made of: the tool's tile (its tone says how
 * far the call reaches, so no label has to), the ask as one sentence, and the
 * line of short facts under it.
 */

const TILE: Record<ApprovalTone, string> = {
  neutral: "bg-muted text-foreground/75",
  info: "bg-info/10 text-info",
  warning: "bg-warning/12 text-warning",
  danger: "bg-destructive/10 text-destructive",
};

export function ApprovalToolTile({ action, size = "md" }: { action: ApprovalAction; size?: "md" | "sm" }) {
  const Icon = action.icon;
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center",
        size === "md" ? "h-9 w-9 rounded-[0.7rem]" : "h-7 w-7 rounded-lg",
        TILE[action.tone],
      )}
    >
      <Icon className={size === "md" ? "h-[18px] w-[18px]" : "h-[15px] w-[15px]"} strokeWidth={1.9} />
    </span>
  );
}

/** The ask as one sentence, its subject set apart: a quoted query, a path in mono. */
export function ApprovalSentence({ action, className }: { action: ApprovalAction; className?: string }) {
  const { verb, subject } = action;
  return (
    <span className={cn("min-w-0 break-words", className)}>
      {verb}
      {subject ? " " : null}
      {subject?.style === "mono" ? (
        <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.86em] font-medium text-foreground">
          {subject.text}
        </code>
      ) : subject?.style === "quote" ? (
        <span className="text-foreground">“{subject.text}”</span>
      ) : subject ? (
        <span className="text-foreground">{subject.text}</span>
      ) : null}
    </span>
  );
}

/** "+16 · Markdown · 16 lines": the facts worth a glance, joined with dots. */
export function ApprovalMeta({ action, extra }: { action: ApprovalAction; extra?: string }) {
  const items = extra ? [...action.meta, extra] : action.meta;
  if (!items.length && !action.stats) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      {action.stats ? (
        <span className="font-mono tabular-nums">
          <span className="text-success">+{action.stats.add}</span>
          {action.stats.del ? <span className="text-destructive"> −{action.stats.del}</span> : null}
        </span>
      ) : null}
      {items.map((item, i) => (
        <span key={`${i}-${item}`} className="flex items-center gap-1.5">
          {i > 0 || action.stats ? (
            <span aria-hidden className="text-muted-foreground/50">
              ·
            </span>
          ) : null}
          {item}
        </span>
      ))}
    </span>
  );
}
