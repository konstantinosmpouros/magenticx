import type { ReactNode } from "react";
import { Shield } from "lucide-react";

/**
 * The top of an approval card, in two parts so a batch can slide its title
 * with each card while the eyebrow (and its steps) stays put:
 *
 * - `ApprovalEyebrow` — the quiet "Needs your approval" line and whatever
 *   belongs beside it (the queue position, a batch's steps). The warning
 *   colour stays in the small shield, nowhere else.
 * - `ApprovalTitle` — the action asked as a question, the line the eye lands
 *   on first.
 */
export function ApprovalEyebrow({
  label = "Needs your approval",
  aside = null,
}: {
  label?: string;
  aside?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 min-w-0 items-center gap-2">
      <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        <Shield className="h-3.5 w-3.5 shrink-0 text-warning" strokeWidth={2.2} aria-hidden />
        <span className="truncate">{label}</span>
      </p>
      {aside}
    </div>
  );
}

export function ApprovalTitle({ question, id }: { question: string; id?: string }) {
  return (
    <h3
      id={id}
      className="mt-1.5 break-words text-[17px] font-semibold leading-snug tracking-[-0.01em] text-foreground"
    >
      {question}
    </h3>
  );
}
