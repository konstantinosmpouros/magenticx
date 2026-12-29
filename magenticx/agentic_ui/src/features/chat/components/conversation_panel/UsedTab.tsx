/** The panel's Used here tab: the sites, the connectors and the memory the conversation's answers used. */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronsUpDown, NotebookPen, Plug } from "lucide-react";

import type { UsedHere } from "@/features/chat/lib/conversationPanel";
import { useBackgroundTasksContext } from "@/features/inference";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { SiteIcon } from "@/shared/ui/site-icon";
import { EmptyTab, PanelGroup, PanelRow, ROW_ICON } from "./PanelParts";

/** The sites shown before "Show all": a research reads hundreds, and the connectors come below them. */
const FIRST_SITES = 8;

export function UsedTab({ used }: { used: UsedHere }) {
  const { t } = useTranslation("chat");
  const [allSites, setAllSites] = useState(false);
  // The background agents' work is loaded only when somebody looks at it: here, all of it.
  const tasks = useBackgroundTasksContext();
  const viewTasks = tasks?.viewTasks;
  const taskKey = Object.keys(tasks?.tree.tasks ?? {}).join(" ");
  useEffect(() => {
    if (!viewTasks || !taskKey) return;
    viewTasks(taskKey.split(" "));
    return () => viewTasks([]);
  }, [taskKey, viewTasks]);

  if (!used.sites.length && !used.connectors.length && !used.memories.length) {
    return <EmptyTab icon={Plug} title={t("panel.empty.used.title")} text={t("panel.empty.used.text")} />;
  }
  return (
    <>
      <PanelGroup title={t("panel.web")} count={used.sites.length}>
        {(allSites ? used.sites : used.sites.slice(0, FIRST_SITES)).map(({ host, pages }) => (
          <PanelRow key={host} icon={<SiteIcon site={host} size={16} />} name={host} end={pages} />
        ))}
        {!allSites && used.sites.length > FIRST_SITES ? (
          <PanelRow
            icon={<ChevronsUpDown className={ROW_ICON} aria-hidden />}
            name={t("panel.showAll", { total: used.sites.length })}
            onOpen={() => setAllSites(true)}
          />
        ) : null}
      </PanelGroup>
      <PanelGroup title={t("panel.connectors")} count={used.connectors.length}>
        {used.connectors.map(({ name, site, times }) => (
          <PanelRow
            key={name}
            icon={<McpServerTile host={site} name={name} size="sm" className="-mx-0.5" />}
            name={name}
            end={t("panel.times", { count: times })}
          />
        ))}
      </PanelGroup>
      <PanelGroup title={t("panel.memory")} count={used.memories.length}>
        {used.memories.map(({ name, summary }) => (
          <PanelRow key={name} icon={<NotebookPen className={ROW_ICON} aria-hidden />} name={summary} />
        ))}
      </PanelGroup>
    </>
  );
}
