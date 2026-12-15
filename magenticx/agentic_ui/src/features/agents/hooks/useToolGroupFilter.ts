import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  BUILT_IN_GROUP,
  visibleGroups,
  type ToolGroup,
  type ToolShow,
  type VisibleGroup,
} from "@/features/agents/lib/toolGroups";
import type { ShowOption, SourceWords } from "@/features/agents/components/tools/ToolsFilter";

/**
 * The search, filter and open cards of one of the builder's tool lists (Tools,
 * Approvals): one hook so both tabs narrow, open and describe their cards the
 * same way. `kind` picks the words: "use" (Tools: on / off, by server) or
 * "ask" (Approvals: asks / doesn't ask, by source); `defaultOpen` names the
 * cards open at first (Approvals opens the built-ins).
 */
export function useToolGroupFilter(
  groups: ToolGroup[],
  { kind, defaultOpen = [] }: { kind: "use" | "ask"; defaultOpen?: string[] },
) {
  const { t } = useTranslation("agents");
  const showOptions: ShowOption[] =
    kind === "use"
      ? [
          { id: "all", label: t("tools.show.all"), summary: t("tools.show.allSummary") },
          { id: "on", label: t("tools.show.on"), summary: t("tools.show.onSummary") },
          { id: "off", label: t("tools.show.off"), summary: t("tools.show.offSummary") },
        ]
      : [
          { id: "all", label: t("tools.show.all"), summary: t("tools.show.allSummary") },
          { id: "on", label: t("tools.show.asks"), summary: t("tools.show.asksSummary") },
          { id: "off", label: t("tools.show.doesntAsk"), summary: t("tools.show.doesntAskSummary") },
        ];
  const summaries: Record<Exclude<ToolShow, "all">, string> = {
    on: showOptions[1].summary,
    off: showOptions[2].summary,
  };
  const sourceWords: SourceWords =
    kind === "use"
      ? { heading: t("tools.source.server"), all: t("tools.source.allServers"), find: t("tools.source.findServer") }
      : { heading: t("tools.source.source"), all: t("tools.source.allSources"), find: t("tools.source.findSource") };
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
          .map((group) => (group.id === BUILT_IN_GROUP ? t("tools.builtIn") : group.name))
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

  return {
    query,
    setQuery,
    show,
    setShow,
    picked,
    setPicked,
    shown,
    shownCount,
    words,
    toggleOpen,
    isOpen,
    clearFilters,
    showOptions,
    sourceWords,
  };
}
