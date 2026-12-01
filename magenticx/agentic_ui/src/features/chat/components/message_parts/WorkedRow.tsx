import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import { ShimmeringText } from "@/shared/ui/shadcn-io/shimmering-text";
import { cn } from "@/shared/lib/utils";
import type { WorkedTitle } from "@/features/chat/lib/workedRow";

type WorkedRowProps = {
  title: WorkedTitle;
  live: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The run's steps (the timeline's own blocks), shown when open. */
  children: ReactNode;
};

/**
 * The row an answer opens with — "Worked for 1m 12s" — folding the run's steps
 * (thinking, tool calls, sub-agents, and the text between them) away above the
 * answer. Built on the shadcn Radix Collapsible, styled like the thinking
 * blocks' own header (CoTBlock) so the two read as one family: the same size,
 * weight and muted tone, a leading chevron that turns as it opens. Open while
 * the run works, so its steps stream in view; the caller decides that.
 */
export function WorkedRow({ title, live, open, onOpenChange, children }: WorkedRowProps) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="flex w-full min-w-0 flex-col">
      <CollapsibleTrigger
        className={cn(
          // `relative touch-hit`: a 44px tap area on phones without a taller row.
          "relative touch-hit focus-ring flex max-w-full items-center gap-1.5 self-start rounded-sm",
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
          {live ? (
            <ShimmeringText
              text={title.label}
              duration={1.1}
              pause={1.4}
              color="hsl(var(--muted-foreground))"
              shimmeringColor="hsl(var(--foreground))"
              className="min-w-0 whitespace-nowrap text-sm md:text-[15px] font-medium"
            />
          ) : (
            <span className="truncate">{title.label}</span>
          )}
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
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent
        className={cn(
          "outline-none motion-reduce:animate-none",
          "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-top-2",
          "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-top-2",
        )}
      >
        {/* The rule on the left ties the steps to the row; it starts under the
            chevron's centre (8px) so the two line up. */}
        <div className="ml-2 mt-3 flex min-w-0 flex-col gap-3 border-l border-border pl-3 md:pl-4">
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
