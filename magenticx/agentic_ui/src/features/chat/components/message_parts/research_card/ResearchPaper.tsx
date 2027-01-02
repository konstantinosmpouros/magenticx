/**
 * Research's card: a sheet of paper. Its head says what it is and how much it
 * stands on, then the title. Under it, always in the same room, what there is of
 * the report: the question it looks into with the sites it reads round it
 * (`ResearchScene`), lines of text while it is written, its summary at the end.
 * At the foot the live step over a bar with a piece per question, then the
 * sites it stands on (`SiteStack`) and Open report.
 */
import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslation } from "react-i18next";

import {
  planProgressLabel,
  readingSite,
  RESEARCH_MODE_ICONS,
  researchLiveLine,
  researchModeLabel,
  researchProgress,
  researchQuestionNumber,
  researchQuestions,
  researchSegments,
  researchStillOpen,
  type ResearchQuestion,
} from "@/features/chat/lib/researchView";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import type { ResearchBlock } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { CommandCardCue, CommandCardScene, CommandCardSurface } from "../command_card/CommandCard";
import { CommandCardFace, CommandCardLine, CommandCardStop } from "../command_card/CommandCardParts";
import { useCardTransition } from "../command_card/cardMotion";
import { FittedText } from "../command_card/FittedText";
import { ResearchScene } from "../command_card/scenes/ResearchScene";
import { SiteStack } from "../SiteStack";
import {
  ReportDownloadButton,
  ReportNotice,
  ResearchDetailsButton,
  ResearchTime,
  type ResearchWholeProps,
} from "./ResearchCardParts";
import { useReportPress, useResearchFrame } from "./useResearchFrame";

const TITLE_LOOKS = [
  { className: "text-[21px] leading-7", lines: 1 },
  { className: "text-[18px] leading-[23px]", lines: 2 },
  { className: "text-[16.5px] leading-[23px]", lines: 2 },
];
const GIST_LOOKS = [{ className: "text-[15px] leading-[26px]" }];

/** How far it is: a piece per question, the one at work half lit; without a plan one bar that fills. */
function ResearchBar({ block, questions }: { block: ResearchBlock; questions: readonly ResearchQuestion[] }) {
  const { t } = useTranslation("chat");
  const transition = useCardTransition();
  const value = researchProgress(block);
  const fill = (key: number | string, state: "done" | "live" | "ahead" | undefined, share: number) => (
    <span key={key} data-segment={state} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted-foreground/20">
      <motion.span
        className="block h-full w-full origin-left rounded-full bg-[hsl(var(--research))]"
        initial={false}
        animate={state ? { opacity: share } : { scaleX: share }}
        transition={transition({ duration: 0.3, ease: EASE_ENTER })}
      />
    </span>
  );
  return (
    <span
      className="flex gap-1.5"
      role="progressbar"
      aria-label={t("research.progress")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={planProgressLabel({ plan: { questions: [...questions], note: null } }) ?? undefined}
    >
      {questions.length
        ? researchSegments(questions).map((state, index) =>
            fill(index, state, state === "done" ? 1 : state === "live" ? 0.45 : 0),
          )
        : fill("all", undefined, value)}
    </span>
  );
}

/** Lines standing for the report's text: while it is written, and for a report that has no summary. */
const Lines = () => (
  <span aria-hidden className="flex flex-col gap-3.5 pt-2.5" data-testid="research-lines">
    {["w-full", "w-[96%]", "w-[99%]", "w-[90%]", "w-[46%]"].map((width, index, all) => (
      <span
        key={index}
        className={cn(
          "h-2 rounded-full",
          width,
          index === all.length - 1 ? "bg-[hsl(var(--research)/0.55)]" : "bg-[hsl(var(--foreground)/0.13)]",
        )}
      />
    ))}
  </span>
);

export function ResearchPaper(props: ResearchWholeProps) {
  const { block, title, sites, sourceCount, status, onStop, onDownload, onDetails } = props;
  const { t } = useTranslation("chat");
  const transition = useCardTransition();
  const frame = useResearchFrame(props);
  const press = useReportPress(props);
  const { report } = block;
  const questions = researchQuestions(block);
  const at = researchQuestionNumber(questions);
  const writing = !report && block.stage === "writing";
  const gist = report?.gist.trim();
  const open = report ? researchStillOpen(report) : null;
  const shown = report ? "report" : writing ? "writing" : "reading";
  let sheet: ReactNode;
  if (gist) {
    sheet = (
      <FittedText as="p" text={gist} looks={GIST_LOOKS} className="text-foreground/85" testId="research-gist" />
    );
  } else if (report || writing) sheet = <Lines />;
  else {
    sheet = (
      <CommandCardScene className="h-full rounded-xl ring-1 ring-inset ring-border/60">
        {(width, height) => (
          <ResearchScene
            width={width}
            height={height}
            question={at === null ? title : questions[at - 1].text}
            sites={sites}
            reading={readingSite(block, sites)}
          />
        )}
      </CommandCardScene>
    );
  }
  return (
    <CommandCardSurface {...frame} press={press}>
      <div className="p-5 pb-4">
        <div className="flex h-9 items-center gap-3">
          <CommandCardFace icon={RESEARCH_MODE_ICONS.research} state={report ? "over" : "work"} />
          <p className="flex min-w-0 flex-1 items-center gap-1 text-[13px] leading-[18px] tabular-nums text-muted-foreground">
            {report ? (
              <>
                <span className="truncate" data-testid="research-subline">
                  {`${researchModeLabel(block.mode)} · ${t("research.sourceCount", { count: sourceCount })}`}
                  {open ? <span className="hidden [@container(min-width:25rem)]:inline">{` · ${open}`}</span> : null}
                </span>
                <ReportNotice report={report} status={status} />
              </>
            ) : (
              <span className="truncate">
                {researchModeLabel(block.mode)}
                {sourceCount ? ` · ${t("research.sourceCount", { count: sourceCount })}` : null}
                {block.counters?.elapsedS ? " · " : null}
                <ResearchTime block={block} />
              </span>
            )}
          </p>
          <span className="-mr-2.5 flex shrink-0">
            <ResearchDetailsButton title={title} onDetails={onDetails} />
            {report && onDownload ? <ReportDownloadButton title={title} onDownload={onDownload} /> : null}
          </span>
        </div>
        {/* One height for both: a title of two lines takes a line of what is under it, the card stays as it is. */}
        <div className="mt-3.5 flex h-[170px] flex-col gap-2.5">
          <FittedText
            as="h3"
            text={title}
            looks={TITLE_LOOKS}
            className="shrink-0 font-semibold tracking-tight text-foreground"
            testId="research-title"
          />
          <div className="relative min-h-0 flex-1">
            <AnimatePresence initial={false}>
              <motion.div
                key={shown}
                className="absolute inset-0"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={transition({ duration: 0.25, ease: EASE_ENTER })}
              >
                {sheet}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
        <div className="mt-3.5 flex h-[50px] items-end gap-3 border-t border-border/70" data-testid="research-foot">
          {report || writing ? (
            <span className="flex h-9 items-center">
              <SiteStack sites={sites} total={sourceCount} />
            </span>
          ) : null}
          {report ? (
            <span className="ml-auto flex">{press ? <CommandCardCue>{t("research.openReport")}</CommandCardCue> : null}</span>
          ) : (
            <>
              <span className="flex h-9 min-w-0 flex-1 flex-col justify-center gap-1.5">
                <CommandCardLine text={researchLiveLine(block)} className="text-foreground" testId="research-line" />
                <ResearchBar block={block} questions={questions} />
              </span>
              {onStop ? <CommandCardStop label={t("research.stopAria")} onStop={onStop} /> : null}
            </>
          )}
        </div>
      </div>
    </CommandCardSurface>
  );
}
