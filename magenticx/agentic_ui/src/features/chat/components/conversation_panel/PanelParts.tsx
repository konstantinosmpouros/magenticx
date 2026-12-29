/**
 * The rows the conversation panel's tabs are made of: a folding group with its
 * count, a one-line row, the line at the top of a tab, and an empty tab. Ours
 * rather than `shared/ui/panel`'s Group and Row: those are a form's cards, these
 * are a dense list that must hold thirty agents without becoming a wall.
 */
import { useId, useState, type ComponentType, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Collapse } from "../Collapse";

export const LIVE_TEXT = "text-[hsl(var(--subagent-active))]";
export const ROW_ICON = "h-4 w-4 shrink-0";
/** A small icon button in a row or at the top of a tab. */
export const SMALL_BUTTON =
  "relative grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-2 [@media(pointer:coarse)]:after:content-['']";

const ROW =
  "group/row flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] text-muted-foreground transition-colors [@media(pointer:coarse)]:h-11";
const ROW_HOVER = "hover:bg-[hsl(var(--hover-surface))]";

export function PanelGroup({
  title,
  count,
  live = false,
  waiting = false,
  defaultOpen = true,
  children,
}: {
  title: string;
  count: number;
  /** Something in it is at work: the count takes the live colour. */
  live?: boolean;
  /** It waits for the user: the whole line takes the colour of an approval. */
  waiting?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  if (!count) return null;
  return (
    <section>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        className="flex h-7 w-full items-center gap-2.5 rounded-lg px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:h-11"
      >
        <span className="grid w-4 place-items-center">
          <ChevronDown aria-hidden className={cn("h-3.5 w-3.5 transition-transform duration-200", !open && "-rotate-90")} />
        </span>
        <span className={cn("flex-1", waiting && "text-warning")}>{title}</span>
        <span className={cn("tabular-nums", live && LIVE_TEXT, waiting && "text-warning")}>{count}</span>
      </button>
      <Collapse open={open} id={listId}>
        <ul>{children}</ul>
      </Collapse>
    </section>
  );
}

export function PanelRow({
  icon,
  name,
  note,
  end,
  strong = false,
  waiting = false,
  label,
  onOpen,
  action,
}: {
  icon: ReactNode;
  name: string;
  /** What it is doing, after the name. */
  note?: string | null;
  end?: ReactNode;
  strong?: boolean;
  /** It waits for the user: tinted, so it is seen before the rest. */
  waiting?: boolean;
  /** The row's accessible name, when its text alone does not say what a click does. */
  label?: string;
  /** What a click does; without it the row only informs. */
  onOpen?: () => void;
  /** A button of the row's own (Stop), shown while it is pointed at or focused. */
  action?: ReactNode;
}) {
  const content = (
    <>
      <span className="grid w-4 shrink-0 place-items-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate" title={note ? `${name} · ${note}` : name}>
        <span className={cn(strong && "text-foreground")}>{name}</span>
        {note ? <span className="text-muted-foreground/70"> · {note}</span> : null}
      </span>
      {end ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground/80">{end}</span> : null}
    </>
  );
  if (!onOpen) return <li className={ROW}>{content}</li>;
  return (
    <li className={cn(ROW, "gap-1 px-0", waiting ? "my-0.5 bg-warning/10 hover:bg-warning/[0.16]" : ROW_HOVER)}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={label}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left focus-ring"
      >
        {content}
      </button>
      {action ? (
        <span className="mr-1 hidden shrink-0 group-focus-within/row:flex group-hover/row:flex [@media(hover:none)]:flex">
          {action}
        </span>
      ) : null}
    </li>
  );
}

/** The line at the top of a tab: what it holds on the left, its actions on the right. */
export function PanelBar({ children, end }: { children: ReactNode; end?: ReactNode }) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 px-2 text-[13px] text-muted-foreground">
      <span className="min-w-0 flex-1 truncate tabular-nums">{children}</span>
      {end ? <span className="flex shrink-0 items-center gap-1.5 text-xs">{end}</span> : null}
    </div>
  );
}

/** A text button in the bar ("Agent flow", "Full plan"). */
export function BarButton({
  icon: Icon,
  children,
  onClick,
}: {
  icon: ComponentType<{ className?: string }>;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-mr-1 flex h-7 items-center gap-1.5 rounded-md px-1.5 transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:h-11"
    >
      <Icon className="h-3.5 w-3.5" />
      {children}
    </button>
  );
}

export function EmptyTab({
  icon: Icon,
  title,
  text,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: string | number }>;
  title: string;
  text: string;
}) {
  return (
    <div className="m-auto flex max-w-[260px] flex-col items-center gap-1.5 py-10 text-center">
      <Icon className="mb-1 h-6 w-6 text-muted-foreground/60" strokeWidth={1.5} />
      <p className="text-sm text-foreground">{title}</p>
      <p className="text-[13px] leading-5 text-muted-foreground">{text}</p>
    </div>
  );
}

/** At work: a dot in the live colour with a ring going out of it. */
export function LiveDot() {
  return (
    <span aria-hidden className={cn("relative grid h-4 w-4 place-items-center", LIVE_TEXT)}>
      <span className="absolute h-3 w-3 rounded-full bg-current opacity-25 motion-safe:animate-ping" />
      <span className="h-2 w-2 rounded-full bg-current" />
    </span>
  );
}
