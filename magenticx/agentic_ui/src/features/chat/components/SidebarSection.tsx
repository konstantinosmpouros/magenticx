import * as React from "react";
import { ChevronRight } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel } from "@/shared/ui/sidebar";
import { sectionListMotion } from "@/features/chat/lib/sidebarMotion";

/**
 * A section heading that folds its list ("Pinned", a group, "Recent"): bold and
 * bright with its arrow beside the name, so it reads apart from the (indented,
 * greyer) rows under it.
 *
 * A plain disclosure button rather than Radix Collapsible: its Content hides
 * itself the instant `open` flips, which would cut the list's exit fade.
 * aria-expanded/-controls carry the state for assistive tech.
 */
function SectionToggle({
  label,
  open,
  controlsId,
  onToggle,
  ...props
}: {
  label: string;
  open: boolean;
  controlsId: string;
  onToggle: () => void;
} & Omit<React.ComponentProps<"button">, "onToggle" | "children">) {
  return (
    <SidebarGroupLabel asChild>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={controlsId}
        onClick={onToggle}
        className="group/section h-8 min-w-0 flex-1 gap-1 px-2.5 text-left text-[13px] font-semibold text-foreground transition-colors duration-150 hover:text-foreground focus-visible:text-foreground"
        {...props}
      >
        <span className="truncate">{label}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "!size-3.5 text-muted-foreground opacity-70 transition-[transform,opacity] duration-200 ease-out group-hover/section:opacity-100 group-focus-visible/section:opacity-100 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </button>
    </SidebarGroupLabel>
  );
}

/** Where something dragged would go: into the section, or (a group) above or below it. */
export type SectionDropMark = "into" | "above" | "below" | null;

/** A section's box: its place in the drag, and the mark of a drop. */
export function SectionBox({
  sectionId,
  dropMark = null,
  className,
  children,
}: {
  /** What a drop on it means (`useSidebarDrag`); absent where nothing can be dropped. */
  sectionId?: string;
  dropMark?: SectionDropMark;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <SidebarGroup
      data-drop-section={sectionId}
      data-drop-mark={dropMark ?? undefined}
      className={cn(
        "gap-2 rounded-xl pb-0 pl-0 pr-0 transition-colors duration-150",
        dropMark === "into" && "bg-primary/5 ring-1 ring-inset ring-primary/40",
        className,
      )}
    >
      {(dropMark === "above" || dropMark === "below") && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-primary",
            dropMark === "above" ? "top-0.5" : "-bottom-1",
          )}
        />
      )}
      {children}
    </SidebarGroup>
  );
}

/**
 * One folding section of the sidebar (Pinned, a group, Recent): the heading and
 * the list it folds. They share this one path, so they expand and collapse
 * alike: the list fades in and drops into place (`sectionListMotion`), its rows
 * fade in on a short stagger (`rowMotion`), and on collapse it all mirrors back
 * out. The sidebar scrolls as a whole; a section never scrolls on its own.
 */
export function SidebarSection({
  label,
  open,
  onToggle,
  toggleProps,
  heading,
  action,
  className,
  contentClassName,
  children,
  ...box
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  /** More for the heading's button. */
  toggleProps?: Omit<React.ComponentProps<"button">, "onToggle" | "children">;
  /** In place of the heading (the field that renames a group). */
  heading?: React.ReactNode;
  /** At the heading's right end. */
  action?: React.ReactNode;
  contentClassName?: string;
} & Pick<React.ComponentProps<typeof SectionBox>, "sectionId" | "dropMark" | "className" | "children">) {
  const reduceMotion = useReducedMotion();
  const listId = React.useId();
  return (
    <SectionBox className={className} {...box}>
      {heading ?? (
        <div className="group/heading flex items-center">
          <SectionToggle {...toggleProps} label={label} open={open} controlsId={listId} onToggle={onToggle} />
          {action}
        </div>
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="list" id={listId} data-motion="section-list" {...sectionListMotion(reduceMotion)}>
            {/* The rows hang under the heading like files under a folder:
                indented, along a faint guide line. */}
            <SidebarGroupContent
              className={cn("ml-3.5 w-auto border-l border-[hsl(var(--sidebar-border))] pl-1.5", contentClassName)}
            >
              {children}
            </SidebarGroupContent>
          </motion.div>
        )}
      </AnimatePresence>
    </SectionBox>
  );
}

/** The small icon button at a heading's right end (new group, a group's menu). */
export const SectionAction = React.forwardRef<HTMLButtonElement, React.ComponentProps<"button">>(
  ({ className, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      className={cn(
        "touch-hit relative mr-1 grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground transition-[color,opacity] duration-150 hover:text-foreground focus-ring",
        className,
      )}
      {...props}
    />
  ),
);
SectionAction.displayName = "SectionAction";
