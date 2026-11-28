/**
 * The Plugins page's tabs: Skills · MCP servers · Connectors (soon).
 *
 * Written here rather than taken from shadcn's Tabs (not in shared/ui) so it
 * reads exactly like the Automations page's area switch beside it — quiet text
 * tabs, the chosen one on a soft fill that glides — while carrying real tab
 * semantics: a `tablist`, one tab stop on the chosen tab, arrow keys and
 * Home / End move the choice, each tab controls the page's one `tabpanel`. The
 * chosen tab lives in the URL (`?tab=`), so the page owns it.
 */
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import type { PluginsTab, PluginsTabItem } from "@/shared/lib/types";
import { PLUGINS_PANEL_ID, pluginsTabId } from "@/features/plugins/lib/tabs";

export function PluginsTabs({
  tabs,
  value,
  onChange,
}: {
  tabs: readonly PluginsTabItem[];
  value: PluginsTab;
  onChange: (tab: PluginsTab) => void;
}) {
  const reduceMotion = useReducedMotion();
  const refs = React.useRef(new Map<PluginsTab, HTMLButtonElement>());
  const index = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === value),
  );

  const choose = (next: PluginsTab) => {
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
      aria-label="Plugins"
      onKeyDown={handleKeyDown}
      className="-mx-1 flex items-center gap-0.5 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
            id={pluginsTabId(tab.id)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={PLUGINS_PANEL_ID}
            tabIndex={selected ? 0 : -1}
            onClick={() => choose(tab.id)}
            className={cn(
              "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13.5px] font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
              selected
                ? "text-foreground"
                : "text-muted-foreground supports-[hover:hover]:hover:text-foreground",
            )}
          >
            {selected ? (
              // The chosen tab's soft fill, gliding to the next one.
              <motion.span
                layoutId="plugins-tab"
                aria-hidden
                className="absolute inset-0 rounded-lg bg-secondary shadow-[inset_0_0_0_1px_hsl(var(--border)/0.6)]"
                transition={
                  reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 40 }
                }
              />
            ) : null}
            <span className="relative">{tab.label}</span>
            {tab.badge ? (
              <span className="relative rounded-full bg-muted/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                {tab.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
