/**
 * Deep research's card: a book, its cover beside its contents. The cover is the
 * night sky of `DeepResearchScene` with the title, a star for every source, and
 * the telescope whose light falls on the question being studied. The contents
 * are the plan: each question with its state, then the live step and Stop, or what
 * can be done with the report.
 *
 * On a phone the cover is on top and the contents under it (the card measures
 * itself, not the screen). While it works, pressing the card opens the details,
 * which the finished card keeps as a button beside Open report.
 */
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

import { BOOK, MAX_ROWS, rowHeight } from "@/features/chat/lib/researchBook";
import {
  RESEARCH_MODE_ICONS,
  researchLiveLine,
  researchModeLabel,
  researchQuestionNumber,
  researchQuestions,
  researchStillOpen,
  type ResearchQuestion,
} from "@/features/chat/lib/researchView";
import { cn } from "@/shared/lib/utils";
import { CommandCardCue, CommandCardSurface } from "../command_card/CommandCard";
import { CommandCardFace, CommandCardLine, CommandCardStop } from "../command_card/CommandCardParts";
import { FittedText } from "../command_card/FittedText";
import { BookSky } from "../command_card/scenes/DeepResearchScene";
import {
  ReportDownloadButton,
  ReportNotice,
  ResearchDetailsButton,
  ResearchTime,
  type ResearchWholeProps,
} from "./ResearchCardParts";
import { useReportPress, useResearchFrame } from "./useResearchFrame";

/** Without a plan: how many of its last steps stand in the contents' place. */
const LOG_ROWS = 5;

/** A long title is set smaller before anything of it is left out. */
const TITLE_LOOKS = [
  { className: "text-[20px] leading-[26px]", lines: 5 },
  { className: "text-[17px] leading-[22px]", lines: 6 },
];
const QUESTION_LOOKS = [{ className: "text-[13px] leading-[17px]", lines: 2 }];

/** One question of the contents: its number, or while the work goes on what has become of it. */
function ContentsRow({
  question,
  index,
  height,
  studied,
  over,
  ruled,
}: {
  question: ResearchQuestion;
  index: number;
  height: number;
  /** The telescope is on it. */
  studied: boolean;
  /** The report is in. */
  over: boolean;
  /** A rule under it. */
  ruled: boolean;
}) {
  const { t } = useTranslation("chat");
  const done = !over && question.status === "done";
  return (
    <li
      aria-current={studied ? "step" : undefined}
      data-state={studied ? "active" : question.status === "pending" ? "ahead" : question.status}
      className="relative flex items-center gap-2 pl-4 pr-3 text-[13px] leading-[17px]"
      style={{ height }}
    >
      {/* The light of the telescope goes on over the row, as strong as where it left the cover. */}
      <span
        aria-hidden
        className={cn(
          "absolute inset-0 bg-[linear-gradient(90deg,hsl(var(--night-star)/0.26),hsl(var(--night-star)/0.05))] transition-opacity duration-300 motion-reduce:transition-none",
          studied ? "opacity-100 delay-300" : "opacity-0",
        )}
      />
      {ruled ? <span aria-hidden className="absolute inset-x-4 bottom-0 h-px bg-border/70" /> : null}
      <span aria-hidden className="relative grid w-3.5 shrink-0 place-items-center tabular-nums text-muted-foreground">
        {done ? (
          <Check className="h-3.5 w-3.5 text-primary" />
        ) : studied ? (
          <span className="h-2 w-2 rounded-full bg-primary shadow-[0_0_0_4px_hsl(var(--primary)/0.18)]" />
        ) : (
          index + 1
        )}
      </span>
      <span className="relative min-w-0 flex-1">
        <FittedText
          text={question.text}
          looks={QUESTION_LOOKS}
          className={cn(
            studied ? "font-medium text-foreground" : over || done ? "text-foreground" : "text-muted-foreground",
          )}
        />
      </span>
      {over ? null : <span className="sr-only">{t(`research.planStatus.${question.status}`)}</span>}
    </li>
  );
}

export function ResearchBook(props: ResearchWholeProps) {
  const { block, title, sourceCount, status, onStop, onDownload, onDetails } = props;
  const { t } = useTranslation("chat");
  const frame = useResearchFrame(props);
  const opens = useReportPress(props);
  const { report } = block;
  const questions = researchQuestions(block).slice(0, MAX_ROWS);
  const at = researchQuestionNumber(questions);
  const studied = report || block.stage === "writing" || at === null ? null : at - 1;
  const height = rowHeight(questions.length);
  const open = report ? researchStillOpen(report) : null;
  const sources = sourceCount ? t("research.sourceCount", { count: sourceCount }) : null;
  return (
    <CommandCardSurface
      {...frame}
      press={
        report
          ? opens
          : { label: t("research.detailsAria", { title }), onPress: onDetails, testId: "research-details-surface" }
      }
    >
      <div className="flex flex-col [@container(min-width:25rem)]:flex-row" style={{ minHeight: BOOK.height }}>
        <div className="relative flex shrink-0 flex-col overflow-hidden bg-[linear-gradient(165deg,hsl(var(--night-cover)),hsl(var(--night-sky))_85%)] p-5 text-[hsl(var(--night-ink))] [@container(min-width:25rem)]:w-[176px]">
          <BookSky sources={sourceCount} rows={questions.length} aim={studied} />
          <CommandCardFace
            icon={RESEARCH_MODE_ICONS.deep}
            state={report ? "over" : "work"}
            ring="ring-[hsl(var(--night-cover))]"
          />
          <div className="relative mt-4 pr-20 [@container(min-width:25rem)]:pr-0">
            <FittedText
              as="h3"
              text={title}
              looks={TITLE_LOOKS}
              nameFirst
              className="font-serif [text-wrap:balance]"
              testId="research-title"
            />
          </div>
          <div
            className="relative mt-4 flex flex-wrap gap-x-1 pr-20 text-[13px] leading-[18px] tabular-nums [@container(min-width:25rem)]:mt-auto [@container(min-width:25rem)]:pr-0"
            data-testid={report ? "research-subline" : undefined}
          >
            <span className="opacity-80 [@container(min-width:25rem)]:w-full">{researchModeLabel("deep")}</span>
            {sources || block.counters ? (
              <span className="[@container(min-width:25rem)]:hidden" aria-hidden>
                ·
              </span>
            ) : null}
            {sources ? <span>{sources}</span> : null}
            {report ? (
              <>
                {open ? <span>{`· ${open}`}</span> : null}
                <ReportNotice report={report} status={status} className="text-[hsl(var(--night-star))]" />
              </>
            ) : (
              <span>
                {sources && block.counters?.elapsedS ? "· " : null}
                <ResearchTime block={block} />
              </span>
            )}
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col pb-4" style={{ paddingTop: BOOK.top }}>
          {questions.length ? (
            <ol aria-label={t("research.plan")} className="flex-1">
              {questions.map((question, index) => (
                <ContentsRow
                  key={question.id}
                  question={question}
                  index={index}
                  height={height}
                  studied={index === studied}
                  over={report !== null}
                  ruled={index < questions.length - 1 && index !== studied && index + 1 !== studied}
                />
              ))}
            </ol>
          ) : report ? (
            // A follow-up has no plan: what came out of it stands in its place, and until then what it did last.
            <div className="flex-1 px-5 pt-2">
              <p className="line-clamp-[9] text-sm leading-[22px] text-foreground/85" data-testid="research-gist">
                {report.gist}
              </p>
            </div>
          ) : (
            <ul className="min-h-[230px] flex-1">
              {block.log.slice(-1 - LOG_ROWS, -1).map((line, index) => (
                <li key={`${line.ts}:${index}`} className="flex items-center gap-2.5 pl-5 pr-3 text-[13px] leading-[18px] text-muted-foreground" style={{ height: 38 }}>
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{line.text}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex h-9 items-center gap-2 px-5" data-testid="research-foot">
            {report ? (
              <>
                <span className="-ml-2.5 flex flex-1">
                  <ResearchDetailsButton title={title} onDetails={onDetails} />
                  {onDownload ? <ReportDownloadButton title={title} onDownload={onDownload} /> : null}
                </span>
                {opens ? <CommandCardCue>{t("research.openReport")}</CommandCardCue> : null}
              </>
            ) : (
              <>
                <CommandCardLine text={researchLiveLine(block)} className="flex-1 text-foreground" testId="research-line" />
                {onStop ? <CommandCardStop label={t("research.stopAria")} onStop={onStop} /> : null}
              </>
            )}
          </div>
        </div>
      </div>
    </CommandCardSurface>
  );
}
