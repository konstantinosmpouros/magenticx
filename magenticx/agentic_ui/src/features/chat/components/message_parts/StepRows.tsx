/**
 * The one-line rows of an opened chain of thought: a thought ("Thought for 6s"
 * and its headline) and a group of same-kind steps ("Read 3 files"). Each opens
 * to what it holds, listed under a thin line. Written for this app: AI Elements'
 * chain of thought has steps, but no step that folds others.
 */
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Lightbulb, Wrench } from "lucide-react";

import { ChainOfThoughtStep } from "@/shared/ui/ai-elements/chain-of-thought";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { toolIconFor } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import type { TimelineThought } from "@/shared/lib/types";
import { isOnlyHeadline, thoughtTitle, withoutThoughtTitle } from "@/features/chat/lib/cotTitle";
import { useMcpToolOriginOf } from "@/features/chat/lib/mcpToolOriginContext";
import type { StepGroup } from "@/features/chat/lib/stepGroups";
import { formatWorkedDuration, workedMs } from "@/features/chat/lib/workedRow";
import { mcpStepIcon } from "./tool_views/mcpStepIcon";

/** The arrow of a row that opens: right when closed, down when open. */
export const StepChevron = ({ open }: { open: boolean }) => (
  <ChevronRight
    aria-hidden
    className={cn("size-3.5 shrink-0 opacity-60 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")}
  />
);

/** "✓ Approved", beside a step the user let through. */
export const ApprovedMark = () => {
  const { t } = useTranslation("chat");
  return (
    <span className="flex shrink-0 items-center gap-1 text-success text-xs font-medium">
      <Check className="size-3" aria-hidden />
      {t("cot.approved")}
    </span>
  );
};

/** The row's trigger: the whole line opens it. */
export const STEP_TRIGGER = "flex w-full min-w-0 items-center gap-2 rounded-sm text-left transition-colors hover:text-foreground focus-ring";

/** A row's words: its title, and beside it a quieter note that gives way first. The space is for the accessible name. */
const RowWords = ({ title, note }: { title: string; note: string }) => (
  <>
    <span className="shrink-0 font-medium">{title}</span>{" "}
    {note ? <span className="min-w-0 truncate text-muted-foreground text-xs">{note}</span> : null}
  </>
);

/** A finished thought as one line; opened, its text. A thought that is only its headline has nothing to open. */
export function ThoughtRow({ thought }: { thought: TimelineThought }) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const duration = formatWorkedDuration(workedMs(thought));
  const headline = thoughtTitle(thought.text);
  const text = withoutThoughtTitle(thought.text).trim();
  const words = <RowWords title={duration ? t("cot.thoughtForTitle", { duration }) : t("cot.thought")} note={headline} />;
  if (isOnlyHeadline(thought.text) || text === headline) {
    return (
      <ChainOfThoughtStep icon={Lightbulb} hideConnector label={<span className="flex min-w-0 items-center gap-2">{words}</span>} />
    );
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <ChainOfThoughtStep
        icon={Lightbulb}
        hideConnector
        rail={open}
        label={
          <CollapsibleTrigger className={STEP_TRIGGER}>
            {words}
            <StepChevron open={open} />
          </CollapsibleTrigger>
        }
      >
        <CollapsibleContent className="outline-none">
          <MarkdownRenderer content={text} className="text-muted-foreground text-[13px] leading-relaxed" />
        </CollapsibleContent>
      </ChainOfThoughtStep>
    </Collapsible>
  );
}

/**
 * Same-kind steps as one line. `children` are the steps, each a row that opens
 * to its own view. `sole`: the block holds nothing else, so it starts open.
 */
export function StepGroupRow({ group, sole, children }: { group: StepGroup; sole: boolean; children: ReactNode }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? sole;
  const name = group.steps[0].name;
  const origin = useMcpToolOriginOf()?.(name) ?? null;
  const hasMark = origin !== null;
  const logo = origin?.logo ?? null;
  const site = origin?.site ?? null;
  // One component per server, so the icon is not remounted on every render.
  const mark = useMemo(() => (hasMark ? mcpStepIcon(logo, site) : null), [hasMark, logo, site]);
  return (
    <Collapsible open={open} onOpenChange={setChoice}>
      <ChainOfThoughtStep
        icon={mark ?? toolIconFor(group.tool, null) ?? Wrench}
        hideConnector
        rail={open}
        label={
          <CollapsibleTrigger className={STEP_TRIGGER}>
            <RowWords title={group.title} note={group.note} />
            {group.approved ? <ApprovedMark /> : null}
            <StepChevron open={open} />
          </CollapsibleTrigger>
        }
      >
        <CollapsibleContent className="space-y-1.5 outline-none">{children}</CollapsibleContent>
      </ChainOfThoughtStep>
    </Collapsible>
  );
}
