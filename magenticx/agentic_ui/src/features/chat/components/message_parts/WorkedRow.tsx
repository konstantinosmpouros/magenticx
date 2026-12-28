import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import { cn } from "@/shared/lib/utils";
import { FadingLine } from "./FadingLine";
import type { WorkedTitle } from "@/features/chat/lib/workedRow";

type WorkedRowProps = {
  title: WorkedTitle;
  /** What the run did, counted ("Read 3 files, messaged 2 agents"). */
  summary?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The run's steps (the timeline's own blocks), shown when open. */
  children: ReactNode;
};

/**
 * The row an answer opens with — "Worked for 1m 12s" — folding the run's steps
 * (thinking, tool calls, sub-agents, and the text between them) away above the
 * answer. Built on the shared (height-animated) Collapsible, styled like the thinking
 * blocks' own header (CoTBlock) so the two read as one family: the same size,
 * weight and muted tone, a leading chevron that turns as it opens. Drawn only
 * once the answer is done (while it works its steps render flat); the caller
 * decides that.
 */
export function WorkedRow({ title, summary, open, onOpenChange, children }: WorkedRowProps) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="flex w-full min-w-0 flex-col">
      <CollapsibleTrigger
        className={cn(
          // The whole line opens it. `relative touch-hit`: a 44px tap area on phones without a taller row.
          "relative touch-hit focus-ring flex w-full items-center gap-1.5 rounded-sm text-left",
          "text-sm md:text-[15px] font-medium text-muted-foreground transition-colors hover:text-foreground",
        )}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        {/* `min-w-0` lets the label clip instead of widening the page on phones.
            The `{" "}` between the parts are for the button's accessible name
            ("Worked for 12s · Cancelled"); the flex gap does the spacing. */}
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className={summary ? "shrink-0" : "truncate"}>{title.label}</span>
          {title.time ? (
            <>
              {" "}
              <span className="shrink-0 tabular-nums">{title.time}</span>
            </>
          ) : null}
          {title.ended ? (
            <>
              {" "}
              <span className="shrink-0 font-normal text-muted-foreground/70">· {title.ended}</span>
            </>
          ) : null}
          {summary ? (
            <>
              {" "}
              <span className="shrink-0 font-normal text-muted-foreground/70">·</span>{" "}
              <FadingLine text={summary} className="font-normal text-muted-foreground/70" />
            </>
          ) : null}
        </span>
      </CollapsibleTrigger>
      {/* Opens and folds as a height animation (the shared Collapsible), so the
          answer below slides instead of jumping. */}
      <CollapsibleContent className="outline-none">
        {/* The rule on the left ties the steps to the row; it starts under the
            chevron's centre (8px) so the two line up. */}
        <div className="ml-2 mt-3 flex min-w-0 flex-col gap-3 border-l border-border pl-3 md:pl-4">
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
