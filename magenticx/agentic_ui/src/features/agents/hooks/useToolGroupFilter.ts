import { useCallback, useMemo, useState } from "react";

import {
  BUILT_IN_GROUP,
  visibleGroups,
  type ToolGroup,
  type ToolShow,
  type VisibleGroup,
} from "@/features/agents/lib/toolGroups";

/**
 * The search, filter and open cards of one of the builder's tool lists (Tools,
 * Approvals): one hook so both tabs narrow, open and describe their cards the
 * same way. `summaries` are the filter line's words for each Show value;
 * `defaultOpen` names the cards open at first (Approvals opens the built-ins).
 */
export function useToolGroupFilter(
  groups: ToolGroup[],
  {
    summaries,
    defaultOpen = [],
  }: { summaries: Record<Exclude<ToolShow, "all">, string>; defaultOpen?: string[] },
) {
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<ToolShow>("all");
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set(defaultOpen));

  const shown = useMemo(() => visibleGroups(groups, { query, show, picked }), [groups, query, show, picked]);
  const shownCount = shown.reduce((sum, group) => sum + group.visible.length, 0);
  const words = [
    show === "all" ? null : summaries[show],
    picked.size
      ? groups
          .filter((group) => picked.has(group.id))
          .map((group) => (group.id === BUILT_IN_GROUP ? "Built-in" : group.name))
          .join(", ")
      : null,
  ].filter((word): word is string => Boolean(word));

  const toggleOpen = useCallback(
    (id: string) =>
      setOpenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );
  /** A card narrowed by a search or filter opens to its matches by itself. */
  const isOpen = (group: VisibleGroup) => group.narrowed || openIds.has(group.id);
  const clearFilters = () => {
    setShow("all");
    setPicked(new Set());
  };

  return { query, setQuery, show, setShow, picked, setPicked, shown, shownCount, words, toggleOpen, isOpen, clearFilters };
}
