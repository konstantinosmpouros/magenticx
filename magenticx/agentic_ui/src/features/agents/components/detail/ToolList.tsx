import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";

import type { AgentToolRow, McpServer } from "@/shared/lib/types";
import { Skeleton } from "@/shared/ui/skeleton";
import { agentToolGroups, isConnectorGroup, sourceBusyKey, type VisibleGroup } from "@/features/agents/lib/toolGroups";
import { useToolGroupFilter } from "@/features/agents/hooks/useToolGroupFilter";
import { EmptyNote } from "@/features/agents/components/builder/inspector/fields";
import {
  BuiltinsFoldCard,
  Eyebrow,
  FilterSummary,
  ToolGroupCard,
} from "@/features/agents/components/tools/ToolGroupList";
import { ToolsSearchBar } from "@/features/agents/components/tools/ToolsFilter";

/**
 * The agent page's Tools tab: whether the agent may use each tool, drawn with
 * the builder's own cards (`components/tools`) so the two read as one product.
 *
 * One card per MCP server the user has (logo with its status dot, "host · 3 of
 * 46 on", a switch for the whole server — one batch request — and an arrow that
 * opens its tools), then any server only the agent's definition names. A server
 * that is off, needs a sign-in or a key, or can't be reached says so, links to
 * Plugins and can't be switched. The user's connectors follow in
 * a section of their own, with the tools their own page leaves on: on for
 * every agent until switched off here for this one (plan 53). Search and filter A sit in one bar. The
 * built-ins are always on, so they are one folded card for reference. Every
 * switch applies at once (`useAgentTools`); the one being saved goes busy.
 */

export function ToolList({
  tools,
  servers = [],
  loading = false,
  togglingKey = null,
  onToggle,
  onSetAll,
  pluginsHref,
}: {
  tools: AgentToolRow[];
  /** The user's MCP servers (Plugins), for each card's logo, status and order. */
  servers?: McpServer[];
  loading?: boolean;
  /** The row (its key) or the source (`source:<id>`) being saved. */
  togglingKey?: string | null;
  onToggle?: (row: AgentToolRow) => void;
  /** Turn several tools of one source on or off in one request; `busyKey` is `source:<id>`. */
  onSetAll?: (busyKey: string, rows: AgentToolRow[], on: boolean) => void;
  /** Plugins: where servers are added, connected or switched on. */
  pluginsHref?: string;
}) {
  const { t } = useTranslation("agents");
  const navigate = useNavigate();
  const groups = useMemo(() => agentToolGroups(tools, servers, t), [tools, servers, t]);
  const builtins = useMemo(() => tools.filter((row) => row.kind === "builtin"), [tools]);
  const byKey = useMemo(() => new Map(tools.map((row) => [row.key, row])), [tools]);
  const filter = useToolGroupFilter(groups, { kind: "use" });
  const onCount = groups.reduce((sum, group) => sum + group.rows.filter((row) => row.on).length, 0);

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-2" aria-busy="true" aria-label={t("tools.loading")}>
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-[4.25rem] rounded-2xl" />
        ))}
      </div>
    );
  }

  const rowsFor = (keys: string[]) =>
    keys.map((key) => byKey.get(key)).filter((row): row is AgentToolRow => Boolean(row));
  // A row's switch is one tool; a card's switch is always one batch for the server.
  const setRow = (keys: string[], on: boolean) => {
    for (const row of rowsFor(keys)) if (row.enabled !== on) onToggle?.(row);
  };
  const setGroup = (groupId: string) => (keys: string[], on: boolean) => {
    const rows = rowsFor(keys).filter((row) => row.enabled !== on);
    if (rows.length) onSetAll?.(sourceBusyKey(groupId), rows, on);
  };
  // The "Plugins" link inside a translated sentence (`<plugins>…</plugins>`); plain text without a link.
  const pluginsTag = pluginsHref ? (
    <Link to={pluginsHref} className="font-medium text-primary hover:underline focus-ring" />
  ) : (
    <span />
  );

  // The user's connectors have a section of their own, below their MCP servers (plan 53).
  const own = filter.shown.filter((group) => !isConnectorGroup(group));
  const connected = filter.shown.filter(isConnectorGroup);
  const ownCount = groups.filter((group) => !isConnectorGroup(group)).length;
  const cards = (list: VisibleGroup[]) => (
    <ul className="flex flex-col gap-2">
      {list.map((group) => (
        <ToolGroupCard
          key={group.id}
          group={group}
          query={filter.query}
          open={filter.isOpen(group)}
          onToggleOpen={() => filter.toggleOpen(group.id)}
          word="on"
          rowLabel={(row) =>
            row.on
              ? t("tools.rowOnForAgent", { name: row.name })
              : t("tools.rowOffForAgent", { name: row.name })
          }
          groupLabel={(state) =>
            state === "on"
              ? t("tools.switchAllOff", { name: group.name })
              : t("tools.switchAllOn", { name: group.name })
          }
          onSetRows={setRow}
          onSetGroup={setGroup(group.id)}
          busyRowKey={togglingKey}
          busy={togglingKey === sourceBusyKey(group.id)}
          pluginsHref={pluginsHref}
          onOpenPlugins={(event) => {
            if (!pluginsHref) return;
            event.preventDefault();
            navigate(pluginsHref);
          }}
        />
      ))}
    </ul>
  );

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[15px] font-semibold text-foreground">{t("detail.tabs.tools")}</h3>
          <span className="flex-shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
            {t("tools.onCount", { count: onCount })}
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t("tools.detailIntro")}
        </p>
      </div>

      {groups.length ? (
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
      ) : null}
      <FilterSummary words={filter.words} count={filter.shownCount} onClear={filter.clearFilters} />

      <section aria-label={t("tools.mcpServers")} className="flex flex-col gap-2">
        <Eyebrow
          title={t("tools.mcpServers")}
          aside={ownCount ? t("tools.addedCount", { count: ownCount }) : null}
        />
        {!ownCount ? (
          <EmptyNote>
            <Trans
              t={t}
              i18nKey="tools.noServers"
              components={{ plugins: pluginsTag }}
            />
          </EmptyNote>
        ) : !own.length ? (
          <EmptyNote>
            {filter.query.trim()
              ? t("tools.noMatch", { query: filter.query.trim() })
              : t("tools.noFilterMatch")}
          </EmptyNote>
        ) : (
          cards(own)
        )}
      </section>

      {connected.length ? (
        <section aria-label={t("tools.connectors")} className="flex flex-col gap-2">
          <Eyebrow title={t("tools.connectors")} />
          {cards(connected)}
          <p className="px-1 text-xs leading-relaxed text-muted-foreground">
            <Trans t={t} i18nKey="tools.connectorsNote" components={{ plugins: pluginsTag }} />
          </p>
        </section>
      ) : null}

      {builtins.length ? (
        <section aria-label={t("approvals.builtInTools")} className="flex flex-col gap-2">
          <Eyebrow title={t("tools.builtIn")} aside={t("tools.alwaysOn")} />
          <BuiltinsFoldCard
            tools={builtins.map((row) => ({ name: row.name, description: row.description || row.group }))}
          />
        </section>
      ) : null}

      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        <Trans t={t} i18nKey="tools.addRemove" components={{ plugins: pluginsTag }} />
      </p>
    </div>
  );
}
