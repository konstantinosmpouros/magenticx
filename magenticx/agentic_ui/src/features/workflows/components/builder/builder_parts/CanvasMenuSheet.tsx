import * as React from "react";
import { Check, ChevronRight } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { BottomSheet } from "@/shared/ui/panel";
import type { WorkflowCanvasMenuItem, WorkflowCanvasMenuSection } from "@/shared/lib/types";

/** A sheet row: desktop density (36px), its 44px touch target an invisible hit area. */
const ROW =
  "relative flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[13px] transition-colors after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] active:bg-accent disabled:opacity-45 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0";

/**
 * The canvas menu on a phone (plan 50 §3.2.1): a long press opens the same
 * rows as the desktop's right-click menu, as a bottom sheet with a drag
 * handle. A row runs and closes the sheet; a submenu (Restructure) unfolds
 * in place; a radio submenu (Orientation) is a small segmented row.
 */
export function CanvasMenuSheet({
  open,
  title,
  sections,
  onClose,
}: {
  open: boolean;
  title: string;
  sections: WorkflowCanvasMenuSection[];
  onClose: () => void;
}) {
  const [unfolded, setUnfolded] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!open) setUnfolded(null);
  }, [open]);
  const run = (item: WorkflowCanvasMenuItem) => () => {
    onClose();
    item.onSelect?.();
  };
  const row = (item: WorkflowCanvasMenuItem, nested = false) => {
    const Icon = item.icon;
    return (
      <button
        key={item.id}
        type="button"
        role="menuitem"
        disabled={item.disabled}
        onClick={run(item)}
        data-item={item.id}
        className={cn(
          ROW,
          nested && "pl-9",
          item.destructive ? "text-destructive [&_svg]:text-destructive" : "text-foreground [&_svg]:text-muted-foreground",
        )}
      >
        {Icon ? <Icon aria-hidden /> : null}
        <span className="flex-1">{item.label}</span>
      </button>
    );
  };
  return (
    <BottomSheet open={open} onClose={onClose} label={title}>
      <div className="min-h-0 overflow-y-auto pb-[max(env(safe-area-inset-bottom),12px)]" role="menu" aria-label={title} data-testid="workflow-canvas-sheet">
        <p className="truncate px-5 pb-1 pt-1 text-[13px] font-semibold text-foreground">{title}</p>
        <div className="px-2">
          {sections.map((section, index) => (
            <div key={index} role="group" className={cn(index && "mt-1 border-t border-border/50 pt-1")}>
              {section.label ? (
                <p className="px-3 pb-0.5 pt-1.5 text-[11px] font-medium text-muted-foreground">{section.label}</p>
              ) : null}
              {section.items.map((item) => {
                const Icon = item.icon;
                if (item.sub) {
                  const sub = item.sub;
                  return (
                    <div key={item.id} className={cn("px-3 py-1.5", item.disabled && "opacity-45")}>
                      <p className="flex items-center gap-2.5 text-[13px] text-foreground [&_svg]:h-4 [&_svg]:w-4 [&_svg]:text-muted-foreground">
                        {Icon ? <Icon aria-hidden /> : null}
                        {item.label}
                      </p>
                      <div className="mt-1.5 flex gap-1 rounded-lg bg-muted/50 p-0.5">
                        {sub.options.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={sub.value === option.id}
                            disabled={item.disabled}
                            onClick={() => {
                              onClose();
                              sub.onChange(option.id);
                            }}
                            className={cn(
                              "relative flex h-7 flex-1 items-center justify-center gap-1 rounded-md text-[12px] font-medium after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2 after:content-['']",
                              sub.value === option.id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
                            )}
                          >
                            {sub.value === option.id ? <Check className="h-3 w-3" aria-hidden /> : null}
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                }
                if (item.items) {
                  const open = unfolded === item.id;
                  return (
                    <div key={item.id}>
                      <button
                        type="button"
                        role="menuitem"
                        aria-expanded={open}
                        disabled={item.disabled}
                        onClick={() => setUnfolded(open ? null : item.id)}
                        className={cn(ROW, "text-foreground [&_svg]:text-muted-foreground")}
                      >
                        {Icon ? <Icon aria-hidden /> : null}
                        <span className="flex-1">{item.label}</span>
                        <ChevronRight className={cn("transition-transform", open && "rotate-90")} aria-hidden />
                      </button>
                      {open ? item.items.map((child) => row(child, true)) : null}
                    </div>
                  );
                }
                return row(item);
              })}
            </div>
          ))}
        </div>
      </div>
    </BottomSheet>
  );
}
