import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

/**
 * The app's one tab bar: quiet text tabs on a hairline, the chosen one
 * underlined, the underline sliding to the new tab (instantly under reduced
 * motion). Every tab bar in the app uses it — Plugins (Browse · Installed and
 * the kind tabs), the agent page's sections, the builder's inspector, the
 * Automations areas, a workflow run's panel and a step's details, the YAML
 * import — so tabs look and move the same everywhere. Value pickers inside a
 * form stay on `Segmented`.
 *
 * Written here rather than taken from shadcn's Tabs (Radix Tabs is not a
 * dependency, and most callers keep the chosen tab in the URL and render the
 * panel far from the bar): a `tablist` with one tab stop on the chosen tab;
 * ←/→, Home and End move the choice (automatic activation). A caller that
 * renders the panel passes `panelId` and `tabIdFor` so each tab controls it
 * and the panel can point back with `aria-labelledby`.
 */

export type UnderlineTab<T extends string> = {
  id: T;
  label: React.ReactNode;
  /** A small trailing number, e.g. how many items the tab holds. */
  count?: number | null;
  /** A dot that marks something needing the user on that tab. */
  dot?: "warning" | "destructive";
  /** What the dot means, for screen readers (e.g. "2 need you"). */
  dotLabel?: string;
};

type UnderlineTabsProps<T extends string> = {
  tabs: readonly UnderlineTab<T>[];
  value: T;
  onChange: (id: T) => void;
  /** The tablist's accessible name. */
  label: string;
  /** The id of the panel the tabs control, when the caller renders one. */
  panelId?: string;
  /** Each tab's element id, so a panel can name its tab. */
  tabIdFor?: (id: T) => string;
  /** `sm` for narrow panels (the builder inspector, a step's details). */
  size?: "sm" | "md";
  /** False when the caller's row already draws the hairline (tabs + a toolbar). */
  bordered?: boolean;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "role">;

const DOT_TONE = { warning: "bg-warning", destructive: "bg-destructive" } as const;

export function UnderlineTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  panelId,
  tabIdFor,
  size = "md",
  bordered = true,
  className,
  ...rest
}: UnderlineTabsProps<T>) {
  const { t } = useTranslation("common");
  const reduceMotion = useReducedMotion();
  const underlineId = `underline-${React.useId()}`;
  const refs = React.useRef(new Map<T, HTMLButtonElement>());
  const index = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === value),
  );

  const choose = (next: T) => {
    if (next !== value) onChange(next);
    refs.current.get(next)?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const count = tabs.length;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % count;
    else if (event.key === "ArrowLeft") next = (index - 1 + count) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    if (next === null) return;
    event.preventDefault();
    choose(tabs[next].id);
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={handleKeyDown}
      className={cn(
        "overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
      {...rest}
    >
      <div
        className={cn("flex min-w-max", bordered && "border-b border-border/60", size === "sm" ? "gap-4" : "gap-6")}
      >
        {tabs.map((tab) => {
          const selected = tab.id === value;
          return (
            <button
              key={tab.id}
              ref={(element) => {
                if (element) refs.current.set(tab.id, element);
                else refs.current.delete(tab.id);
              }}
              id={tabIdFor?.(tab.id)}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => choose(tab.id)}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm font-medium transition-colors focus-ring [@media(pointer:coarse)]:h-11",
                bordered && "-mb-px",
                size === "sm" ? "h-9 text-[13px]" : "h-10 text-[13.5px]",
                selected
                  ? "text-foreground"
                  : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
              )}
            >
              {tab.label}
              {typeof tab.count === "number" ? (
                <span className="text-xs tabular-nums text-muted-foreground">{tab.count}</span>
              ) : null}
              {tab.dot ? (
                <span
                  role="img"
                  aria-label={tab.dotLabel ?? t("tabs.needsAttention")}
                  className={cn("h-1.5 w-1.5 rounded-full", DOT_TONE[tab.dot])}
                />
              ) : null}
              {selected ? (
                <motion.span
                  aria-hidden
                  layoutId={underlineId}
                  transition={reduceMotion ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-foreground"
                />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
