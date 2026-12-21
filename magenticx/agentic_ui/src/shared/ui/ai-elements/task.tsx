/**
 * AI Elements' `Task` (ai-sdk.dev/elements, `task`): a collapsible list of an
 * agent's tasks — a trigger line, then the items under a hairline. Brought in
 * for Deep research's plan rows (plan 06) and made ours: the shared
 * `Collapsible`, semantic tokens, a status mark per item (pending, active,
 * done, skipped — an icon and its words, never colour alone) and no
 * height-animating open (the content just shows, so nothing animates layout).
 */
import type { ComponentProps, ReactNode } from "react";
import { CheckCircle2, ChevronDown, CircleDashed, CircleMinus, LoaderCircle } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";

export type TaskProps = ComponentProps<typeof Collapsible>;

export function Task({ defaultOpen = true, className, ...props }: TaskProps) {
  return <Collapsible defaultOpen={defaultOpen} className={cn("min-w-0", className)} {...props} />;
}

export type TaskTriggerProps = Omit<ComponentProps<typeof CollapsibleTrigger>, "title"> & {
  /** The line's words (e.g. "Plan · 2 of 5 done"). */
  title: ReactNode;
};

export function TaskTrigger({ title, className, ...props }: TaskTriggerProps) {
  return (
    <CollapsibleTrigger
      className={cn(
        "group/task flex w-full min-w-0 items-center gap-2 rounded-md text-left text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring",
        className,
      )}
      {...props}
    >
      <span className="min-w-0 truncate">{title}</span>
      <ChevronDown
        className="h-3.5 w-3.5 shrink-0 transition-transform duration-200 ease-out group-data-[state=open]/task:rotate-180 motion-reduce:transition-none"
        aria-hidden
      />
    </CollapsibleTrigger>
  );
}

export function TaskContent({ className, children, ...props }: ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent className={cn("outline-none", className)} {...props}>
      <ul className="mt-1.5 space-y-1 border-l-2 border-border/70 pl-3">{children}</ul>
    </CollapsibleContent>
  );
}

export type TaskItemStatus = "pending" | "active" | "done" | "skipped";

const STATUS_ICON = {
  pending: CircleDashed,
  active: LoaderCircle,
  done: CheckCircle2,
  skipped: CircleMinus,
} as const;

const STATUS_TONE: Record<TaskItemStatus, string> = {
  pending: "text-muted-foreground/70",
  active: "text-primary",
  done: "text-success",
  skipped: "text-muted-foreground/70",
};

export type TaskItemProps = ComponentProps<"li"> & {
  status: TaskItemStatus;
  /** The status in words, for screen readers ("In progress"). */
  statusLabel: string;
};

/** One task: its status mark (spinning while active, unless reduced motion) and its text. */
export function TaskItem({ status, statusLabel, className, children, ...props }: TaskItemProps) {
  const Icon = STATUS_ICON[status];
  return (
    <li
      data-status={status}
      className={cn(
        "flex min-w-0 items-start gap-2 text-[12.5px] leading-5",
        status === "active" ? "text-foreground" : "text-muted-foreground",
        status === "skipped" && "line-through decoration-muted-foreground/50",
        className,
      )}
      {...props}
    >
      <Icon
        className={cn("mt-[3px] h-3.5 w-3.5 shrink-0", STATUS_TONE[status], status === "active" && "motion-safe:animate-spin")}
        aria-hidden
      />
      <span className="sr-only">{statusLabel}: </span>
      <span className="min-w-0 break-words">{children}</span>
    </li>
  );
}
