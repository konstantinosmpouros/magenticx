/**
 * One version of a live page in the chat. While it is built: a sketch of a
 * page on the soft wash, which becomes the code being written, the title and
 * the steps (`livePageProgress`, from the answer's own tool calls, which are
 * then not drawn a second time under it).
 * Ready, it becomes the page itself in small (the same `layoutId`), with what
 * it shows of the user's, a download and Open; the whole card opens it beside
 * the chat. The quiet ends are one row: the run ended before the page was ready,
 * or a later version exists (it still opens its own). Where the conversation's
 * pages are not at hand (`LivePagesContext`: a public share) the card is that
 * row too, without the page and without actions.
 *
 * Its state is the answer's `LivePageBlock` (folded from the card events, so it
 * replays on reload) and the run's status. Built from the shared parts of a
 * command's card (`command_card/`).
 */
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { CircleStop, Download, LoaderCircle, PanelsTopLeft } from "lucide-react";

import { livePageProgress, type LivePageFile, type LivePageRun } from "@/features/chat/lib/livePageSteps";
import { CHAT_SCROLL_ROOT } from "@/features/chat/lib/thumbnailContext";
import { LivePagePreview } from "@/features/livepages/components/LivePagePreview";
import { useLivePageDownload } from "@/features/livepages/hooks/useLivePageDownload";
import { useLivePages, type LivePages } from "@/features/livepages/lib/livePagesContext";
import { pageSummary } from "@/features/livepages/lib/pageFiles";
import { hasLaterVersion } from "@/features/livepages/lib/pageVersions";
import type { LivePageBlock, LivePageVersion, RunTimeline } from "@/shared/lib/types";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";
import { CommandCardSurface } from "./command_card/CommandCard";
import {
  CommandCardHead,
  CommandCardIconButton,
  CommandCardLiveLine,
  CommandCardPreview,
  CommandCardSteps,
} from "./command_card/CommandCardParts";
import { OPEN_SURFACE, OpenCue } from "./command_card/OpenSurface";

/** The card's width (px): as wide as a research's, so the chat's cards line up. */
const CARD_WIDTH = 440;

/** A page before there is one: its big picture and two smaller pieces, then the code it is written in, newest lines last. */
function PageSketch({ code }: { code: string }) {
  return (
    <CommandCardPreview>
      <div className="absolute left-1/2 top-5 h-[200px] w-4/5 -translate-x-1/2 overflow-hidden rounded-t-xl border-border/60 bg-background shadow-[0_10px_30px_-10px_hsl(var(--scrim)/0.28)] dark:border dark:border-b-0">
        {code ? (
          // As tall as the sheet is in view, and held at its end: that is where it is being written.
          <div
            className="flex h-[156px] flex-col justify-end overflow-hidden px-3.5 pb-2.5 motion-safe:animate-in motion-safe:fade-in"
            data-testid="live-page-code"
          >
            <pre className="shrink-0 whitespace-pre-wrap font-mono text-[9px] leading-[13px] text-muted-foreground [overflow-wrap:anywhere]">
              {code}
              <span className="ml-px inline-block h-2.5 w-[1.5px] translate-y-0.5 bg-primary motion-safe:animate-pulse" />
            </pre>
          </div>
        ) : (
          <div className="flex flex-col gap-3 p-4">
            <span className="h-[72px] rounded-lg bg-primary/15 motion-safe:animate-pulse" />
            <span className="flex gap-3">
              <span className="h-14 flex-1 rounded-lg bg-muted" />
              <span className="h-14 flex-1 rounded-lg bg-muted" />
            </span>
          </div>
        )}
      </div>
    </CommandCardPreview>
  );
}

/** The files being written, each with its growing number of lines. A row of its own each, so a number that grows moves nothing. */
function PageFiles({ files }: { files: readonly LivePageFile[] }) {
  const { t } = useTranslation("chat");
  return (
    <ul className="text-[12px] leading-[18px] text-muted-foreground" data-testid="live-page-line">
      {files.map((file) => (
        <li key={file.name} className="flex gap-3">
          <span className={cn("min-w-0 flex-1 truncate", file.writing && "shimmer-text motion-safe:animate-shimmer-text")}>{file.name}</span>
          {file.lines ? <span className="shrink-0 tabular-nums">{t("toolViews.lines", { count: file.lines })}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function PageBuilding({ block, title, timeline }: { block: LivePageBlock; title: string; timeline: RunTimeline | null }) {
  const { t } = useTranslation(["livepages", "common"]);
  const { steps, live, files, code } = livePageProgress(block, timeline);
  return (
    <CommandCardSurface
      entrance
      width={CARD_WIDTH}
      aria-label={t("card.ariaBuilding", { title })}
      aria-busy
      data-testid="live-page-card"
      data-phase="building"
    >
      <PageSketch code={code} />
      <div className="px-4 pb-3 pt-3.5">
        <p
          className="line-clamp-2 text-[15px] font-semibold leading-5 text-foreground [overflow-wrap:anywhere]"
          data-testid="live-page-title"
        >
          {title}
        </p>
        <div className="mt-2.5">
          <CommandCardSteps
            label={t("steps.label")}
            steps={steps.map((step) => ({ ...step, stateLabel: t(`steps.state.${step.state}`) }))}
            live={files.length ? <PageFiles files={files} /> : <CommandCardLiveLine text={live} testId="live-page-line" />}
          />
        </div>
      </div>
    </CommandCardSurface>
  );
}

function PageReady({ page, title, pages }: { page: LivePageVersion; title: string; pages: LivePages }) {
  const { t } = useTranslation(["livepages", "common"]);
  const { downloading, download } = useLivePageDownload(pages);
  return (
    <CommandCardSurface
      width={CARD_WIDTH}
      aria-label={t("card.aria", { title })}
      className="relative"
      data-testid="live-page-card"
      data-phase="ready"
    >
      <button
        type="button"
        onClick={(event: MouseEvent<HTMLElement>) => pages.open(page.versionId, event.currentTarget)}
        aria-label={t("card.openAria", { title })}
        className={OPEN_SURFACE}
        data-testid="live-page-open"
      />
      <div className="pointer-events-none relative">
        <CommandCardPreview>
          <LivePagePreview
            userId={pages.userId}
            conversationId={pages.conversationId}
            versionId={page.versionId}
            title={title}
            scrollRoot={CHAT_SCROLL_ROOT}
          />
        </CommandCardPreview>
        <div className="border-t border-border/60 px-4 py-3">
          <CommandCardHead
            title={title}
            titleTestId="live-page-title"
            subline={<p data-testid="live-page-summary">{pageSummary(page)}</p>}
            action={
              <div className="flex shrink-0 items-center gap-1.5">
                <CommandCardIconButton
                  icon={downloading ? LoaderCircle : Download}
                  iconClassName={cn("h-4 w-4", downloading && "motion-safe:animate-spin")}
                  label={t("download.label", { title })}
                  title={t("download.short")}
                  aria-busy={downloading || undefined}
                  onClick={() => void download(page)}
                  className="pointer-events-auto"
                />
                <OpenCue secondary>{t("common:actions.open")}</OpenCue>
              </div>
            }
          />
        </div>
      </div>
    </CommandCardSurface>
  );
}

/** The one-row card: a page not made, an earlier version, or a page that cannot be opened from here. */
function PageRow({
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
      width={CARD_WIDTH}
      aria-label={t("card.ariaLine", { title, line })}
      className="relative"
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
      <div className={cn("relative px-4 py-3", onOpen && "pointer-events-none")}>
        <CommandCardHead
          icon={phase === "stopped" ? CircleStop : PanelsTopLeft}
          tone="muted"
          title={title}
          titleTestId="live-page-title"
          subline={<p data-testid="live-page-summary">{line}</p>}
          action={onOpen ? <OpenCue secondary>{t("common:actions.open")}</OpenCue> : null}
        />
      </div>
    </CommandCardSurface>
  );
}

export function LivePageCard({
  block,
  run,
  messageId,
  timeline,
}: {
  block: LivePageBlock;
  run: LivePageRun;
  messageId?: string;
  /** The whole answer: the steps are read from its tool calls. */
  timeline: RunTimeline | null;
}) {
  const { t } = useTranslation(["livepages", "common"]);
  const reduce = useReducedMotion() ?? false;
  const pages = useLivePages();
  const title = block.title || t("card.untitled");
  const layoutId = `live-page-${messageId ?? "answer"}-${block.id}`;
  const page = block.ready;

  let key: string;
  let body: ReactNode;
  if (!page) {
    key = run === "live" ? "building" : "stopped";
    body =
      run === "live" ? (
        <PageBuilding block={block} title={title} timeline={timeline} />
      ) : (
        <PageRow phase="stopped" title={title} line={t("card.stopped")} />
      );
  } else if (!pages) {
    key = "plain";
    body = <PageRow phase="plain" title={title} line={pageSummary(page)} />;
  } else if (hasLaterVersion(pages.versions, page)) {
    key = "earlier";
    body = (
      <PageRow
        phase="earlier"
        title={title}
        line={t("card.earlier")}
        onOpen={(event) => pages.open(page.versionId, event.currentTarget)}
      />
    );
  } else {
    key = "ready";
    body = <PageReady page={page} title={title} pages={pages} />;
  }

  return (
    <LayoutGroup id={layoutId}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={key}
          layoutId={layoutId}
          transition={{ layout: { duration: reduce ? 0 : 0.36, ease: EASE_ENTER } }}
        >
          {body}
        </motion.div>
      </AnimatePresence>
    </LayoutGroup>
  );
}
