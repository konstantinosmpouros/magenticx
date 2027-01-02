/**
 * One version of a live page in the chat: a card that is the page
 * (`command_card/`, `PageScene`). While it is made the card shows the code the
 * agent writes with the page growing out of it, the files with their lines on a
 * tab strip that opens the steps (`livePageProgress`, from the answer's own tool
 * calls, which are then not drawn a second time under it), and on a bar of glass
 * at its foot the title, the time, what is done now and Stop. It is the
 * composer's Stop: it ends the whole answer.
 *
 * When the page is ready it fills the card, the strip goes, and the same bar
 * says what it shows, with a download and Open where Stop was. Pressing
 * anywhere on the card opens it beside the chat. The ends with nothing to show
 * are one row: the run ended before the page was ready, or a later version exists
 * (it still opens its own). Where the conversation's pages are not at hand
 * (`LivePagesContext`: a public share) the card is that too, without the page and
 * without actions.
 *
 * Its state is the answer's `LivePageBlock` (folded from the card events, so it
 * replays on reload) and the run's status.
 */
import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { ChevronDown, Download, FileCode2, LoaderCircle, PanelsTopLeft } from "lucide-react";

import { livePageProgress, livePageSketch, type LivePageProgress, type LivePageRun } from "@/features/chat/lib/livePageSteps";
import { CHAT_SCROLL_ROOT } from "@/features/chat/lib/thumbnailContext";
import { LivePagePreview } from "@/features/livepages/components/LivePagePreview";
import { useLivePageDownload } from "@/features/livepages/hooks/useLivePageDownload";
import { useLivePages, type LivePages } from "@/features/livepages/lib/livePagesContext";
import { pageSummary } from "@/features/livepages/lib/pageFiles";
import { hasLaterVersion } from "@/features/livepages/lib/pageVersions";
import type { LivePageBlock, RunTimeline } from "@/shared/lib/types";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import { CommandCardCue, CommandCardScene, CommandCardSurface } from "./command_card/CommandCard";
import {
  CommandCardClock,
  CommandCardEnded,
  CommandCardHead,
  CommandCardIconButton,
  CommandCardSteps,
  CommandCardStop,
  CommandCardSwap,
} from "./command_card/CommandCardParts";
import { useCardTransition } from "./command_card/cardMotion";
import { PAGE_CARD_HEIGHT, PageScene } from "./command_card/scenes/PageScene";

/** How wide the page is laid out in its card (px): narrower on a phone's card, so its words can still be made out. */
const pageWidthFor = (cardWidth: number): number => (cardWidth >= 400 ? 1080 : 820);

/** The page's files with their lines, as an editor's tabs; the whole strip opens the steps over the code. */
function PageFiles({ progress }: { progress: LivePageProgress }) {
  const { t } = useTranslation(["livepages", "chat"]);
  const transition = useCardTransition();
  const [open, setOpen] = useState(false);
  const id = useId();
  const { steps, files } = progress;
  return (
    <div className="absolute inset-x-0 top-0">
      <div className="relative flex h-9 items-center gap-4 border-b border-border/70 bg-card pl-3.5 pr-3 text-muted-foreground">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={t("chat:workCard.showSteps")}
          onClick={() => setOpen((was) => !was)}
          className="touch-hit absolute inset-0 rounded-t-[inherit] transition-colors hover:bg-[hsl(var(--hover-surface)/0.5)] focus-ring ring-inset"
        />
        {files.length ? (
          <ul className="pointer-events-none relative flex h-full min-w-0 flex-1 gap-4 overflow-hidden font-mono text-xs" data-testid="live-page-files-written">
            {files.map((file, index) => (
              <li
                key={file.name}
                className={cn(
                  "flex h-full min-w-0 items-center gap-1.5 shadow-[inset_0_-2px_0_transparent] transition-[color,box-shadow] duration-200",
                  file.writing && "text-foreground shadow-[inset_0_-2px_0_hsl(var(--primary))]",
                  // A phone has room for two: the older ones are among the steps.
                  index < files.length - 2 && "hidden [@container(min-width:25rem)]:flex",
                )}
              >
                <FileCode2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="truncate">{file.name}</span>
                {file.lines ? <span className="tabular-nums text-muted-foreground">{file.lines}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <span className="pointer-events-none relative flex-1 truncate text-[13px]">{t("card.noFiles")}</span>
        )}
        <ChevronDown
          aria-hidden
          className={cn("pointer-events-none relative h-3.5 w-3.5 shrink-0 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")}
        />
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={id}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={transition({ duration: 0.2, ease: EASE_ENTER })}
            className="max-h-[186px] overflow-y-auto border-b border-border/70 bg-card px-4 py-2.5"
          >
            <CommandCardSteps
              label={t("steps.label")}
              steps={steps.map((one) => ({ ...one, stateLabel: t(`steps.state.${one.state}`) }))}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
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
  const { t } = useTranslation(["livepages", "common", "chat"]);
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
      press={
        page && pages
          ? {
              label: t("card.openAria", { title }),
              onPress: (event) => pages.open(page.versionId, event.currentTarget),
              testId: "live-page-open",
            }
          : null
      }
    >
      <div className="relative" style={{ height: PAGE_CARD_HEIGHT }}>
        <CommandCardScene className="h-full">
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
                    pageWidth={pageWidthFor(width)}
                    // The drawing of the page is under it until the page itself has loaded.
                    skeleton={!sketch}
                  />
                ) : null
              }
            />
          )}
        </CommandCardScene>
        {/* The page melts away under the bar, so nothing sharp is left at the glass's edge. It has the card's corners
            itself: drawn by the graphics card, a blur does not keep to the round clip of what is around it. */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[104px] rounded-b-[calc(1.4rem-1px)] backdrop-blur-[10px] [mask-image:linear-gradient(transparent,black_30%)]"
        />
        <div className="absolute inset-x-2.5 bottom-2.5 rounded-2xl border border-[hsl(var(--foreground)/0.14)] bg-[hsl(var(--card)/0.66)] p-2 shadow-[inset_0_1px_0_hsl(var(--foreground)/0.12),0_10px_30px_-10px_hsl(var(--scrim)/0.55)] backdrop-blur-md backdrop-saturate-[1.6]">
          <CommandCardHead
            icon={PanelsTopLeft}
            state={page ? "over" : "work"}
            title={title}
            titleTestId="live-page-title"
            time={progress ? <CommandCardClock startedAt={progress.startedAt} /> : null}
            line={page ? pageSummary(page) : (progress?.live ?? "")}
            lineTestId={page ? "live-page-summary" : "live-page-line"}
            lineClassName="text-foreground/90"
            action={
              page ? (
                <span className="flex shrink-0 items-center gap-1">
                  <CommandCardIconButton
                    icon={downloading ? LoaderCircle : Download}
                    iconClassName={cn("h-4 w-4", downloading && "motion-safe:animate-spin")}
                    label={t("download.label", { title })}
                    title={t("download.short")}
                    aria-busy={downloading || undefined}
                    onClick={() => void download(page)}
                    className="text-foreground/90"
                  />
                  <CommandCardCue>{t("common:actions.open")}</CommandCardCue>
                </span>
              ) : pages?.onStop ? (
                <span className="flex h-9 shrink-0 items-center pr-1">
                  <CommandCardStop look="round" label={t("chat:workCard.stop")} onStop={pages.onStop} />
                </span>
              ) : null
            }
          />
        </div>
        {progress ? <PageFiles progress={progress} /> : null}
      </div>
    </CommandCardSurface>
  );
}

/** One row: a page not made, an earlier version, or a page that cannot be opened from here. */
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
    <CommandCardEnded
      aria-label={t("card.ariaLine", { title, line })}
      data-testid="live-page-card"
      data-phase={phase}
      icon={PanelsTopLeft}
      title={title}
      titleTestId="live-page-title"
      line={line}
      lineTestId="live-page-summary"
      press={onOpen ? { label: t("card.openEarlierAria", { title }), onPress: onOpen, testId: "live-page-open" } : null}
      action={onOpen ? <CommandCardCue look="secondary">{t("common:actions.open")}</CommandCardCue> : null}
    />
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
