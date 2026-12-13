import { X } from "lucide-react";

import type { PluginsFilter } from "@/shared/lib/types";
import { KIND_OPTIONS, NEED_OPTIONS } from "@/features/plugins/lib/browse";

/** What the Filter menu has on, as Linear-style tokens under the search ("Type: MCP servers ×"). */
export function FilterTokens({
  filter,
  onChange,
}: {
  filter: PluginsFilter;
  onChange: (filter: PluginsFilter) => void;
}) {
  const items = [
    ...(filter.kind !== "all"
      ? [
          {
            key: "kind",
            name: "Type",
            value: KIND_OPTIONS.find((option) => option.id === filter.kind)?.label ?? "",
            remove: () => onChange({ ...filter, kind: "all" }),
          },
        ]
      : []),
    ...(filter.need !== "any"
      ? [
          {
            key: "need",
            name: "Needs",
            value: NEED_OPTIONS.find((option) => option.id === filter.need)?.short ?? "",
            remove: () => onChange({ ...filter, need: "any" }),
          },
        ]
      : []),
    ...(filter.hideAdded
      ? [{ key: "hide", name: "", value: "Hide added", remove: () => onChange({ ...filter, hideAdded: false }) }]
      : []),
  ];
  if (!items.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5 pt-2.5" aria-label="Filters on">
      {items.map((item) => (
        <li
          key={item.key}
          className="inline-flex h-7 items-center overflow-hidden rounded-lg border border-border/70 bg-card text-xs"
        >
          {item.name ? (
            <span className="pl-2.5 pr-1 text-muted-foreground">{item.name}:</span>
          ) : (
            <span className="pl-1.5" />
          )}
          <span className="pr-1.5 font-medium text-foreground">{item.value}</span>
          <button
            type="button"
            onClick={item.remove}
            aria-label={`Remove ${item.name || item.value}`}
            className="relative grid h-7 w-7 place-items-center border-l border-border/60 text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
