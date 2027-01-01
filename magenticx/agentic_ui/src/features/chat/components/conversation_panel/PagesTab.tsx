/**
 * The panel's Live pages tab: every page the agent made on the branch on
 * screen, the latest first, and the one it is making now with what it does.
 * A page opens where its card opens it, beside the chat; its earlier versions
 * are under it, and it downloads without opening.
 */
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Download, History, LoaderCircle, PanelsTopLeft } from "lucide-react";

import type { PanelPage, PanelPageVersion } from "@/features/chat/lib/conversationPanel";
import { useLivePageDownload } from "@/features/livepages/hooks/useLivePageDownload";
import type { LivePages } from "@/features/livepages/lib/livePagesContext";
import { pageFileCount } from "@/features/livepages/lib/pageFiles";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { cn } from "@/shared/lib/utils";
import { Collapse } from "../Collapse";
import { EmptyTab, LiveDot, PanelRow, ROW_ICON, SMALL_BUTTON } from "./PanelParts";

/** Whose pages they are, and how one opens; null while the conversation is not at hand, and then the rows only inform. */
export type PageActions = Pick<LivePages, "userId" | "conversationId" | "open">;

export function PagesTab({
  pages,
  actions,
  onLeave,
}: {
  pages: readonly PanelPage[];
  actions: PageActions | null;
  /** The page opens where the panel stands over it: the panel steps aside. */
  onLeave: () => void;
}) {
  const { t } = useTranslation("chat");
  if (!pages.length) {
    return <EmptyTab icon={PanelsTopLeft} title={t("panel.empty.pages.title")} text={t("panel.empty.pages.text")} />;
  }
  return (
    <ul>
      {pages.map((page) => (
        <PageRow key={page.folder} page={page} actions={actions} onLeave={onLeave} />
      ))}
    </ul>
  );
}

function PageRow({ page, actions, onLeave }: { page: PanelPage; actions: PageActions | null; onLeave: () => void }) {
  const { t } = useTranslation(["chat", "livepages"]);
  const format = useFormatters();
  const { downloading, download } = useLivePageDownload(actions);
  const [showsEarlier, setShowsEarlier] = useState(false);
  const earlierId = useId();
  const { title, latest, earlier, building } = page;

  /** The hour for one of today, the day for an older one. */
  const madeAt = (at: Date) =>
    at.toDateString() === new Date().toDateString()
      ? format.time(at, { hour: "2-digit", minute: "2-digit" })
      : format.date(at, { day: "numeric", month: "short" });
  const opens = ({ version }: PanelPageVersion) =>
    actions
      ? () => {
          onLeave();
          actions.open(version.versionId);
        }
      : undefined;
  const versionOf = ({ version }: PanelPageVersion) => t("livepages:panel.version", { version: version.version });

  const note = building ?? (latest ? [pageFileCount(latest.version), versionOf(latest)].join(" · ") : null);
  return (
    <>
      <PanelRow
        icon={building ? <LiveDot /> : <PanelsTopLeft className={ROW_ICON} strokeWidth={1.8} aria-hidden />}
        name={title}
        note={note}
        end={building || !latest ? null : madeAt(latest.madeAt)}
        strong
        // While it is made again, a click still opens the version that is there.
        onOpen={latest ? opens(latest) : undefined}
        action={
          latest && actions ? (
            <button
              type="button"
              className={SMALL_BUTTON}
              aria-label={t("livepages:download.label", { title })}
              title={t("livepages:download.short")}
              aria-busy={downloading || undefined}
              onClick={() => void download(latest.version)}
            >
              {downloading ? (
                <LoaderCircle className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden />
              )}
            </button>
          ) : null
        }
      />
      {earlier.length ? (
        <li>
          <button
            type="button"
            onClick={() => setShowsEarlier(!showsEarlier)}
            aria-expanded={showsEarlier}
            aria-controls={showsEarlier ? earlierId : undefined}
            className="ml-[1.625rem] flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:h-11"
          >
            {t("panel.earlierVersions", { count: earlier.length })}
            <ChevronDown
              aria-hidden
              className={cn("h-3.5 w-3.5 transition-transform duration-200", !showsEarlier && "-rotate-90")}
            />
          </button>
          <Collapse open={showsEarlier} id={earlierId}>
            <ul aria-label={t("panel.earlierOf", { title })} className="pl-[1.625rem]">
              {earlier.map((one) => (
                <PanelRow
                  key={one.version.versionId}
                  icon={<History className={ROW_ICON} strokeWidth={1.8} aria-hidden />}
                  name={versionOf(one)}
                  note={pageFileCount(one.version)}
                  end={madeAt(one.madeAt)}
                  onOpen={opens(one)}
                />
              ))}
            </ul>
          </Collapse>
        </li>
      ) : null}
    </>
  );
}
