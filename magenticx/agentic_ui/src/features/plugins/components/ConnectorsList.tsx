import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { McpServerTile } from "@/shared/ui/McpServerTile";
import type { McpCatalogueEntry, McpServer } from "@/shared/lib/types";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import type { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import {
  browseEntries,
  connectorSections,
  connectorSectionTitle,
  laterEntries,
  searchEntries,
  shownRows,
  yourConnectors,
} from "@/features/plugins/lib/browse";
import { AddMark } from "./browse_parts/AddMark";
import { RowSkeletons } from "./browse_parts/RowSkeletons";
import { McpServersError } from "./mcp_parts/McpServersStates";
import { ConnectorsLater } from "./plugins_parts/ConnectorsLater";
import { BrowseHeading, ListHeading, ListSection } from "./plugins_parts/ListSection";
import { NothingMatches } from "./plugins_parts/NothingMatches";
import { PluginRow, RowGrid } from "./plugins_parts/PluginRow";
import { YourConnectorRow } from "./plugins_parts/YourConnectorRow";

/**
 * The Connectors tab (plan 58): "Your connectors" on top — what needs the user
 * first, each with the button that settles it — and Browse under them by
 * category. What the user has is never listed again in Browse. A "See all"
 * opens one list whole; a search shows the user's matches, then the
 * catalogue's.
 */
export function ConnectorsList({
  pmcp,
  compact,
  browse,
  onOpen,
  onAddOwn,
}: {
  pmcp: PluginsMcp;
  compact: boolean;
  browse: ReturnType<typeof useBrowseState>;
  onOpen: (serverId: string) => void;
  /** Add a connector by its URL. */
  onAddOwn: () => void;
}) {
  const { t } = useTranslation("plugins");
  const { query, setQuery, section, setSection } = browse;
  const rowMotion = useRowMotion(0.025);
  const { mcp } = pmcp;
  const searching = Boolean(query.trim());
  const mine = useMemo(() => yourConnectors(mcp.data?.servers ?? [], query), [mcp.data, query]);
  const open = useMemo(() => searchEntries(browseEntries(mcp.data?.catalogue ?? []), query), [mcp.data, query]);
  const sections = useMemo(() => connectorSections(open), [open]);

  if (!mcp.data) {
    return mcp.loading ? (
      <RowGrid label={t("browse.loadingConnectors")}>
        <RowSkeletons />
      </RowGrid>
    ) : (
      <McpServersError onRetry={mcp.retry} />
    );
  }

  const mineRow = (server: McpServer, index: number) => (
    <YourConnectorRow
      key={server.id}
      server={server}
      busy={mcp.isBusy(server.id) || pmcp.isConnecting(server.id)}
      onOpen={() => onOpen(server.id)}
      onSettle={() => {
        if (!pmcp.settle(server)) onOpen(server.id);
      }}
      motionProps={rowMotion(index)}
    />
  );
  const openRow = (entry: McpCatalogueEntry, index: number) => (
    <PluginRow
      key={entry.id}
      tile={<McpServerTile host={entry.logoHost} name={entry.name} size="lg" />}
      name={entry.name}
      line={entry.description}
      onOpen={() => onOpen(entry.id)}
      motionProps={rowMotion(index)}
      end={
        <AddMark
          busy={pmcp.catalogueAdd.addingId === entry.id || pmcp.isConnecting(entry.id)}
          label={entry.authType === "oauth" ? t("browse.connectName", { name: entry.name }) : t("browse.addName", { name: entry.name })}
          onAdd={() => pmcp.addEntry(entry)}
        />
      }
    />
  );

  const yours = t("yours.title.connector");

  if (searching) {
    if (!mine.length && !open.length) {
      return <NothingMatches onClear={() => setQuery("")} action={{ label: t("browse.addByUrl"), onClick: onAddOwn }} body={t("browse.nothingConnector")} />;
    }
    return (
      <>
        {mine.length ? (
          <ListSection title={yours} total={mine.length} lead>
            <RowGrid label={yours}>{mine.map(mineRow)}</RowGrid>
          </ListSection>
        ) : null}
        {open.length ? (
          <section aria-label={t("browse.title")}>
            <ListHeading title={t("browse.title")} count={open.length} />
            <RowGrid label={t("browse.title")}>{open.map(openRow)}</RowGrid>
          </section>
        ) : null}
      </>
    );
  }

  const opened = sections.find((item) => item.id === section);
  if (section === "yours" || opened) {
    const title = opened ? connectorSectionTitle(opened.id) : yours;
    return (
      <section aria-label={title}>
        <ListHeading
          title={title}
          count={opened ? opened.entries.length : mine.length}
          back={{ label: t("kinds.connector"), onBack: () => setSection(null) }}
        />
        {opened || mine.length ? (
          <RowGrid label={title}>{opened ? opened.entries.map(openRow) : mine.map(mineRow)}</RowGrid>
        ) : (
          <p className="text-[13px] text-muted-foreground">{t("yours.empty.connector")}</p>
        )}
      </section>
    );
  }

  const shown = shownRows(compact);
  return (
    <>
      <ListSection title={yours} total={mine.length} lead onSeeAll={mine.length > shown ? () => setSection("yours") : undefined}>
        {mine.length ? (
          <RowGrid label={yours}>{mine.slice(0, shown).map(mineRow)}</RowGrid>
        ) : (
          <p className="text-[13px] text-muted-foreground">{t("yours.empty.connector")}</p>
        )}
      </ListSection>
      <BrowseHeading />
      {sections.map((item) => {
        const title = connectorSectionTitle(item.id);
        return (
          <ListSection
            key={item.id}
            title={title}
            total={item.entries.length}
            onSeeAll={item.entries.length > shown ? () => setSection(item.id) : undefined}
          >
            <RowGrid label={title}>{item.entries.slice(0, shown).map(openRow)}</RowGrid>
          </ListSection>
        );
      })}
      <ConnectorsLater entries={laterEntries(mcp.data.catalogue)} onOpen={onOpen} />
    </>
  );
}
