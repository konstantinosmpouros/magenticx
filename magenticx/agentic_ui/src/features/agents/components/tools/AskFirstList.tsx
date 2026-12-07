import { useMemo, type ReactNode } from "react";

import { HelpTip } from "@/shared/ui/help-tip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";
import { BUILT_IN_GROUP, type ToolGroup } from "@/features/agents/lib/toolGroups";
import { useToolGroupFilter } from "@/features/agents/hooks/useToolGroupFilter";
import { EmptyNote } from "@/features/agents/components/builder/inspector/fields";
import { Eyebrow, FilterSummary, ToolGroupCard } from "./ToolGroupList";
import { ToolsSearchBar, type ShowOption, type SourceWords } from "./ToolsFilter";

const SHOW: ShowOption[] = [
  { id: "all", label: "All", summary: "All tools" },
  { id: "on", label: "Asks", summary: "Showing tools that ask" },
  { id: "off", label: "Doesn't ask", summary: "Showing tools that don't ask" },
];
const SUMMARIES = { on: SHOW[1].summary, off: SHOW[2].summary };
const SOURCE_WORDS: SourceWords = { heading: "Source", all: "All sources", find: "Find a source" };

/** How many of a card's tools ask ("5 of 17 ask"). */
const askCount = (group: ToolGroup) => `${group.rows.filter((row) => row.on).length} of ${group.rows.length} ask`;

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
  const groups = useMemo(() => (builtin ? [...servers, builtin] : servers), [servers, builtin]);
  const filter = useToolGroupFilter(groups, { summaries: SUMMARIES, defaultOpen: [BUILT_IN_GROUP] });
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
      rowLabel={(row) => `${row.name}: asks you`}
      groupLabel={(state) =>
        `${group.id === BUILT_IN_GROUP ? "Built-in tools" : group.name}: ${state === "on" ? "stop asking before every tool" : "ask before every tool"}`
      }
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
            <h3 className="text-[15px] font-semibold text-foreground">Ask first</h3>
            <HelpTip label="Ask first" contentClassName={PREMIUM_MENU_CLASS}>
              <p>
                A tool switched on here pauses the run each time the agent calls it, until you approve.
                It applies in Ask before changes and Ask for selected tools; switch the chat&apos;s mode
                with Shift+Tab. Scheduled runs use the mode set on their task.
              </p>
            </HelpTip>
          </div>
          <span className="flex-shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
            {asking} ask
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Switch on the tools that wait for your OK before they run. They pause in the chat&apos;s Ask
          before changes and Ask for selected tools modes.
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
            showOptions={SHOW}
            sources={groups}
            sourceWords={SOURCE_WORDS}
            picked={filter.picked}
            onPicked={filter.setPicked}
          />
          <FilterSummary words={filter.words} count={filter.shownCount} onClear={filter.clearFilters} />

          {!filter.shown.length ? (
            <EmptyNote>
              {filter.query.trim() ? `No tool matches “${filter.query.trim()}”.` : "No tool fits these filters."}
            </EmptyNote>
          ) : null}

          {shownServers.length ? (
            <section aria-label="MCP servers" className="flex flex-col gap-2">
              <Eyebrow title="MCP servers" aside={`${servers.length} used`} />
              <ul className="flex flex-col gap-2">{shownServers.map(card)}</ul>
            </section>
          ) : null}

          {shownBuiltin && builtin ? (
            <section aria-label="Built-in tools" className="flex flex-col gap-2">
              <Eyebrow title="Built-in" aside={askCount(builtin)} />
              <ul className="flex flex-col gap-2">{card(shownBuiltin)}</ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
