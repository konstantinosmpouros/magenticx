/**
 * The Plugins page's tabs: Browse · Installed (plan 51). Installed carries
 * how many items the user added and, when any of them needs the user (a tool
 * change, a sign-in), a warning dot with its count in words.
 *
 * Written here rather than taken from shadcn's Tabs (not in shared/ui) so it
 * reads exactly like the Automations page's area switch beside it — quiet text
 * tabs, the chosen one on a soft fill that appears in place — while carrying real tab
 * semantics: a `tablist`, one tab stop on the chosen tab, arrow keys and
 * Home / End move the choice, each tab controls the page's one `tabpanel`. The
 * chosen tab lives in the URL (`?tab=`), so the page owns it.
 */
import * as React from "react";

import { cn } from "@/shared/lib/utils";
import type { PluginsTab, PluginsTabItem } from "@/shared/lib/types";
import { PLUGINS_PANEL_ID, pluginsTabId } from "@/features/plugins/lib/tabs";
import { SelectedIndicator } from "@/shared/ui/selected-indicator";

export function PluginsTabs({
  tabs,
  value,
  onChange,
  installed,
  attention,
}: {
  tabs: readonly PluginsTabItem[];
  value: PluginsTab;
  onChange: (tab: PluginsTab) => void;
  /** How many items Installed holds (null while still loading). */
  installed: number | null;
  /** How many of them need the user. */
  attention: number;
}) {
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
      data-tour="plugins-tabs"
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
              "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors [@media(pointer:coarse)]:min-h-11",
              "focus-ring",
              selected
                ? "text-foreground"
                : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
            )}
          >
            {selected ? (
              // The chosen tab's soft fill, in place.
              <SelectedIndicator className="absolute inset-0 rounded-lg bg-secondary shadow-[inset_0_0_0_1px_hsl(var(--border)/0.6)]" />
            ) : null}
            <span className="relative">{tab.label}</span>
            {tab.id === "installed" && installed !== null ? (
              <span className="relative inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
                {installed}
                {attention ? (
                  <>
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-warning" />
                    <span className="sr-only">{`, ${attention} need${attention === 1 ? "s" : ""} you`}</span>
                  </>
                ) : null}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
