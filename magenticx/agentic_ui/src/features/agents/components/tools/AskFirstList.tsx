import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { HelpTip } from "@/shared/ui/help-tip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";
import { BUILT_IN_GROUP, type ToolGroup } from "@/features/agents/lib/toolGroups";
import { useToolGroupFilter } from "@/features/agents/hooks/useToolGroupFilter";
import { EmptyNote } from "@/features/agents/components/builder/inspector/fields";
import { Eyebrow, FilterSummary, ToolGroupCard } from "./ToolGroupList";
import { ToolsSearchBar } from "./ToolsFilter";

/** How many of a card's tools ask ("5 of 17 ask"), as the count values. */
const askCount = (group: ToolGroup) => ({ on: group.rows.filter((row) => row.on).length, total: group.rows.length });

/**
 * "Ask first", one list for the builder's Approvals tab and the agent page's:
 * the heading with its help and "N ask", search and filter A (Show: All · Asks
 * · Doesn't ask; sources: the servers the agent uses and Built-in), one card
 * per MCP server ("MCP servers · N used"), then the built-ins' card, open at
 * first ("Built-in · 5 of 17 ask"). The switch means "asks first"; `execute`
 * (held on) and a tool that is itself a question (held off) show greyed.
 *
 * Each page hands in its cards and what a switch does; `children` sits under
 * the heading (the builder's field issues).
 */
export function AskFirstList({
  servers,
  builtin,
  onSetRows,
  onSetGroup,
  busyRowKey = null,
  busyGroupKey,
  empty,
  children,
}: {
  servers: ToolGroup[];
  builtin: ToolGroup | null;
  /** Switch these rows of this card (a row's switch, or the card's when `onSetGroup` is absent). */
  onSetRows: (groupId: string, keys: string[], on: boolean) => void;
  /** The card's switch, when it is its own request. */
  onSetGroup?: (groupId: string, keys: string[], on: boolean) => void;
  busyRowKey?: string | null;
  /** The card whose switch is being saved, from its id. */
  busyGroupKey?: (groupId: string) => boolean;
  /** Said when there are no tools at all. */
  empty: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation("agents");
  const groups = useMemo(() => (builtin ? [...servers, builtin] : servers), [servers, builtin]);
  const filter = useToolGroupFilter(groups, { kind: "ask", defaultOpen: [BUILT_IN_GROUP] });
  const asking = groups.reduce((sum, group) => sum + group.rows.filter((row) => row.on).length, 0);
  const shownServers = filter.shown.filter((group) => group.id !== BUILT_IN_GROUP);
  const shownBuiltin = filter.shown.find((group) => group.id === BUILT_IN_GROUP) ?? null;

  const card = (group: (typeof filter.shown)[number]) => (
    <ToolGroupCard
      key={group.id}
      group={group}
      query={filter.query}
      open={filter.isOpen(group)}
      onToggleOpen={() => filter.toggleOpen(group.id)}
      word="ask"
      rowLabel={(row) => t("approvals.rowLabel", { name: row.name })}
      groupLabel={(state) => {
        const name = group.id === BUILT_IN_GROUP ? t("approvals.builtInTools") : group.name;
        return state === "on" ? t("approvals.stopAskingAll", { name }) : t("approvals.askAll", { name });
      }}
      onSetRows={(keys, on) => onSetRows(group.id, keys, on)}
      onSetGroup={(keys, on) => (onSetGroup ?? onSetRows)(group.id, keys, on)}
      busyRowKey={busyRowKey}
      busy={busyGroupKey?.(group.id) ?? false}
    />
  );

  return (
    <>
      <div>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="text-[15px] font-semibold text-foreground">{t("approvals.title")}</h3>
            <HelpTip label={t("approvals.title")} contentClassName={PREMIUM_MENU_CLASS}>
              <p>{t("approvals.help")}</p>
            </HelpTip>
          </div>
          <span className="flex-shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
            {t("approvals.askingCount", { count: asking })}
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t("approvals.intro")}
        </p>
      </div>
      {children}

      {!groups.length ? (
        <EmptyNote>{empty}</EmptyNote>
      ) : (
        <>
          <ToolsSearchBar
            query={filter.query}
            onQuery={filter.setQuery}
            show={filter.show}
            onShow={filter.setShow}
            showOptions={filter.showOptions}
            sources={groups}
            sourceWords={filter.sourceWords}
            picked={filter.picked}
            onPicked={filter.setPicked}
          />
          <FilterSummary words={filter.words} count={filter.shownCount} onClear={filter.clearFilters} />

          {!filter.shown.length ? (
            <EmptyNote>
              {filter.query.trim()
                ? t("tools.noMatch", { query: filter.query.trim() })
                : t("tools.noFilterMatch")}
            </EmptyNote>
          ) : null}

          {shownServers.length ? (
            <section aria-label={t("tools.mcpServers")} className="flex flex-col gap-2">
              <Eyebrow title={t("tools.mcpServers")} aside={t("approvals.usedCount", { count: servers.length })} />
              <ul className="flex flex-col gap-2">{shownServers.map(card)}</ul>
            </section>
          ) : null}

          {shownBuiltin && builtin ? (
            <section aria-label={t("approvals.builtInTools")} className="flex flex-col gap-2">
              <Eyebrow title={t("tools.builtIn")} aside={t("tools.card.countAsk", askCount(builtin))} />
              <ul className="flex flex-col gap-2">{card(shownBuiltin)}</ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
