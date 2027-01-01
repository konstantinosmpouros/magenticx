/**
 * One version of a live page in the chat: a work card (`command_card/`) whose
 * scene is the code the agent writes with the page growing out of it
 * (`PageScene`). Under it the title and the time, what is being done now and
 * Stop (it stops the whole answer), and the files with their lines, which open
 * the steps (`livePageProgress`, from the answer's own tool calls, which are
 * then not drawn a second time under it).
 *
 * When the page is ready the sheet in the scene opens to the edges and is the
 * page itself in small, with what it shows of the user's, Open and a download;
 * the whole card opens it beside the chat. The quiet ends are the head alone:
 * the run ended before the page was ready, or a later version exists (it still
 * opens its own). Where the conversation's pages are not at hand
 * (`LivePagesContext`: a public share) the card is that too, without the page
 * and without actions.
 *
 * Its state is the answer's `LivePageBlock` (folded from the card events, so it
 * replays on reload) and the run's status.
 */
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Download, LoaderCircle, PanelsTopLeft } from "lucide-react";

import { livePageProgress, livePageSketch, type LivePageProgress, type LivePageRun } from "@/features/chat/lib/livePageSteps";
import { CHAT_SCROLL_ROOT } from "@/features/chat/lib/thumbnailContext";
import { LivePagePreview } from "@/features/livepages/components/LivePagePreview";
import { useLivePageDownload } from "@/features/livepages/hooks/useLivePageDownload";
import { useLivePages, type LivePages } from "@/features/livepages/lib/livePagesContext";
import { pageSummary } from "@/features/livepages/lib/pageFiles";
import { hasLaterVersion } from "@/features/livepages/lib/pageVersions";
import type { LivePageBlock, RunTimeline } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { CommandCardScene, CommandCardSurface } from "./command_card/CommandCard";
import {
  CommandCardActions,
  CommandCardBody,
  CommandCardClock,
  CommandCardHead,
  CommandCardIconButton,
  CommandCardSteps,
  CommandCardStop,
  CommandCardSwap,
  CommandCardWork,
} from "./command_card/CommandCardParts";
import { OPEN_SURFACE, OpenCue } from "./command_card/OpenSurface";
import { PageScene } from "./command_card/scenes/PageScene";

/** How far the page is: its files with their lines, or before there is one, the step under way; it opens onto all the steps. */
function PageWork({ progress }: { progress: LivePageProgress }) {
  const { t } = useTranslation(["livepages", "chat"]);
  const { steps, files, lineCount } = progress;
  const step = steps.find(({ state }) => state === "active") ?? steps[0];
  return (
    <CommandCardWork
      label={t("chat:workCard.showSteps")}
      count={lineCount ? t("chat:toolViews.lines", { count: lineCount }) : ""}
      steps={
        <CommandCardSteps
          label={t("steps.label")}
          steps={steps.map((one) => ({ ...one, stateLabel: t(`steps.state.${one.state}`) }))}
        />
      }
    >
      {files.length ? (
        <ul className="flex min-w-0 flex-1 gap-4 overflow-hidden font-mono text-xs" data-testid="live-page-files-written">
          {files.map((file, index) => (
            <li
              key={file.name}
              className={cn(
                "flex min-w-0 gap-1.5",
                file.writing ? "text-foreground" : "text-muted-foreground",
                // A phone has room for two: the older one is in the steps' count.
                index < files.length - 2 && "hidden [@container(min-width:25rem)]:flex",
              )}
            >
              <span className="truncate">{file.name}</span>
              {file.lines ? <span className="tabular-nums text-muted-foreground">{file.lines}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{step.text}</span>
      )}
    </CommandCardWork>
  );
}

/** The card from the page's start until it can be opened: the same one, so the scene passes from one to the other. */
function PageWhole({
  block,
  title,
  timeline,
  pages,
}: {
  block: LivePageBlock;
  title: string;
  timeline: RunTimeline | null;
  pages: LivePages | null;
}) {
  const { t } = useTranslation(["livepages", "common"]);
  const { downloading, download } = useLivePageDownload(pages);
  const page = pages ? block.ready : null;
  const progress = page ? null : livePageProgress(block, timeline);
  const sketch = livePageSketch(block, timeline);
  return (
    <CommandCardSurface
      entrance={!page}
      aria-label={t(page ? "card.aria" : "card.ariaBuilding", { title })}
      aria-busy={!page}
      data-testid="live-page-card"
      data-phase={page ? "ready" : "building"}
    >
      {page && pages ? (
        <button
          type="button"
          onClick={(event: MouseEvent<HTMLElement>) => pages.open(page.versionId, event.currentTarget)}
          aria-label={t("card.openAria", { title })}
          className={OPEN_SURFACE}
          data-testid="live-page-open"
        />
      ) : null}
      <div className={cn("relative", page && "pointer-events-none")}>
        <CommandCardScene className="border-b border-border/60">
          {(width) => (
            <PageScene
              width={width}
              code={progress?.code ?? ""}
              codeLine={progress?.codeLine ?? null}
              sketch={sketch}
              page={
                page && pages ? (
                  <LivePagePreview
                    userId={pages.userId}
                    conversationId={pages.conversationId}
                    versionId={page.versionId}
                    title={title}
                    scrollRoot={CHAT_SCROLL_ROOT}
                    // The drawing of the page is under it until the page itself has loaded.
                    skeleton={!sketch}
                  />
                ) : null
              }
            />
          )}
        </CommandCardScene>
        <CommandCardBody
          working={!page}
          head={
            <CommandCardHead
              icon={PanelsTopLeft}
              state={page ? "over" : "work"}
              title={title}
              titleTestId="live-page-title"
              time={progress ? <CommandCardClock startedAt={progress.startedAt} /> : null}
              line={page ? pageSummary(page) : (progress?.live ?? "")}
              lineTestId={page ? "live-page-summary" : "live-page-line"}
              action={!page && pages?.onStop ? <CommandCardStop label={t("card.stopAria", { title })} onStop={pages.onStop} /> : null}
            />
          }
          row={
            page ? (
              <CommandCardActions
                icons={
                  <CommandCardIconButton
                    icon={downloading ? LoaderCircle : Download}
                    iconClassName={cn("h-4 w-4", downloading && "motion-safe:animate-spin")}
                    label={t("download.label", { title })}
                    title={t("download.short")}
                    aria-busy={downloading || undefined}
                    onClick={() => void download(page)}
                    className="pointer-events-auto"
                  />
                }
              >
                <OpenCue>{t("common:actions.open")}</OpenCue>
              </CommandCardActions>
            ) : progress ? (
              <PageWork progress={progress} />
            ) : null
          }
        />
      </div>
    </CommandCardSurface>
  );
}

/** The head alone: a page not made, an earlier version, or a page that cannot be opened from here. */
function PageQuiet({
  phase,
  title,
  line,
  onOpen,
}: {
  phase: "stopped" | "earlier" | "plain";
  title: string;
  line: string;
  onOpen?: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation(["livepages", "common"]);
  return (
    <CommandCardSurface
      aria-label={t("card.ariaLine", { title, line })}
      data-testid="live-page-card"
      data-phase={phase}
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={t("card.openEarlierAria", { title })}
          className={OPEN_SURFACE}
          data-testid="live-page-open"
        />
      ) : null}
      <div className={cn("relative p-4", onOpen && "pointer-events-none")}>
        <CommandCardHead
          icon={PanelsTopLeft}
          state="over"
          title={title}
          titleTestId="live-page-title"
          line={line}
          lineTestId="live-page-summary"
          action={onOpen ? <OpenCue secondary>{t("common:actions.open")}</OpenCue> : null}
        />
      </div>
    </CommandCardSurface>
  );
}

export function LivePageCard({
  block,
  run,
  timeline,
}: {
  block: LivePageBlock;
  run: LivePageRun;
  /** The whole answer: the steps are read from its tool calls. */
  timeline: RunTimeline | null;
}) {
  const { t } = useTranslation(["livepages", "common"]);
  const pages = useLivePages();
  const title = block.title || t("card.untitled");
  const page = block.ready;

  let name: string;
  let body: ReactNode;
  if (!page && run !== "live") {
    name = "stopped";
    body = <PageQuiet phase="stopped" title={title} line={t("card.stopped")} />;
  } else if (page && !pages) {
    name = "plain";
    body = <PageQuiet phase="plain" title={title} line={pageSummary(page)} />;
  } else if (page && pages && hasLaterVersion(pages.versions, page)) {
    name = "earlier";
    body = (
      <PageQuiet
        phase="earlier"
        title={title}
        line={t("card.earlier")}
        onOpen={(event) => pages.open(page.versionId, event.currentTarget)}
      />
    );
  } else {
    name = "card";
    body = <PageWhole block={block} title={title} timeline={timeline} pages={pages} />;
  }
  return <CommandCardSwap name={name}>{body}</CommandCardSwap>;
}
