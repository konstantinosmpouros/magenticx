import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import type { PluginsGroup } from "@/shared/lib/types";
import { PLUGINS_GROUPS } from "@/features/plugins/lib/groups";

const OPTIONS: readonly { id: PluginsGroup | "all"; label: string }[] = [
  { id: "all", label: "All" },
  ...PLUGINS_GROUPS.map((group) => ({ id: group.id, label: group.label })),
];

/**
 * Browse's group row (plan 51): the fifteen categories folded into six, as one
 * row of underline tabs (no icons, no counts). The underline slides to the
 * chosen tab; the row scrolls sideways on a phone.
 */
export function GroupRow({
  value,
  onChange,
}: {
  value: PluginsGroup | "all";
  onChange: (group: PluginsGroup | "all") => void;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <div className="-mx-4 mt-3 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
      <div role="tablist" aria-label="Browse by group" className="flex min-w-max gap-5 border-b border-border/60 sm:min-w-0 sm:gap-6">
        {OPTIONS.map((option) => {
          const selected = option.id === value;
          return (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onChange(option.id)}
              className={cn(
                "relative -mb-px h-10 shrink-0 rounded-sm text-[13.5px] font-medium transition-colors focus-ring [@media(pointer:coarse)]:h-11",
                selected ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
              {selected ? (
                <motion.span
                  layoutId="plugins-group-underline"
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
