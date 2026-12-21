/**
 * Details of a Deep research card (plan 06 §5). Beside the chat when there is
 * room: docked in the chat's side slot (`SideDockContext`, the canvas's
 * slot), at the chat's level — no scrim, no focus trap, the chat narrowed and
 * still usable; Escape or the close button closes it, opening the canvas
 * replaces it. Where the chat cannot share its room (a phone, a narrow
 * window) it is an overlay instead: the shared shadcn `Sheet` from the bottom
 * on a phone, from the right otherwise (focus trap, Escape, the scrim closes
 * it). The panel pattern's parts (Option A: `PanelHeader`, `PanelBody`,
 * `PanelSection`, `Group`, `Row`) under the app's `UnderlineTabs`:
 *
 * - **Overview**: stage, depth, format, and the report once written;
 * - **Plan**: the plan's questions with their status, and the user's note;
 * - **Activity**: the answer's search and read steps (the chat's own tool
 *   rows, `TimelineToolItem`: open one for its pages) and the research log;
 * - **Sources**: the answer's own Sources list (`SourcesList`, as in its
 *   Sources panel) with the report's citation number on each cited row —
 *   cited first, the rest under "More" in the order found — then one quiet
 *   line for what the user's lists blocked;
 * - **Budget**: every meter against the depth's limits.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type { ResearchBlock, ResearchLogKind, RunTimeline } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { formatTime } from "@/shared/lib/i18n/format";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/shared/ui/sheet";
import { Group, PanelBody, PanelHeader, PanelSection, Row } from "@/shared/ui/panel";
import { UnderlineTabs } from "@/shared/ui/underline-tabs";
import { requestOpenSettings } from "@/shared/lib/consts";
import { SiteIcon } from "@/shared/ui/site-icon";
import { TimelineToolItem } from "./CoTBlock";
import { BudgetMeter, ResearchPlanRows, ResearchSourceNumber } from "./ResearchParts";
import { SourcesList } from "./SourcesList";
import {
  answerSources,
  depthLabel,
  exhaustedLabel,
  reportCountsLabel,
  researchMeters,
  researchSourceCount,
  researchStageLabel,
  researchToolSteps,
  templateLabel,
  researchSourceRows,
  logLineSite,
} from "@/features/chat/lib/researchView";

type DetailsTab = "overview" | "plan" | "activity" | "sources" | "budget";

const TABS: readonly DetailsTab[] = ["overview", "plan", "activity", "sources", "budget"];

const EMPTY = "text-[12.5px] text-muted-foreground";

/** Settings → Research, where the never-use and only-use lists live. */
const RESEARCH_SETTINGS_TAB = "research";

const timeOf = (ts: number): string => formatTime(ts, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const LOG_DOT: Record<ResearchLogKind, string> = {
  clarify: "border-muted-foreground",
  plan: "border-primary",
  search: "border-primary",
  read: "border-success",
  note: "border-muted-foreground",
  write: "border-success",
  budget: "border-warning",
  error: "border-destructive",
};

export function ResearchDetails({
  open,
  onOpenChange,
  dockHost,
  compact,
  block,
  title,
  running,
  timeline,
  runId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The chat's side slot to render into, docked; null for the overlay sheet. */
  dockHost: HTMLElement | null;
  compact: boolean;
  block: ResearchBlock;
  title: string;
  running: boolean;
  timeline: RunTimeline | null;
  /** The answer's id: the tool rows read their approval state by it. */
  runId: string;
}) {
  const { t } = useTranslation("chat");
  const [tab, setTab] = useState<DetailsTab>("overview");
  const baseId = useId();
  const panelId = `${baseId}-panel`;
  const tabIdFor = (id: DetailsTab) => `${baseId}-tab-${id}`;
  const sources = answerSources(timeline);
  const steps = researchToolSteps(timeline);
  const rows = researchSourceRows(block, sources);
  const rowById = new Map(rows.map((row) => [row.source.id, row]));
  // Cited first (by their number in the report), then the rest as found: the list's "More".
  const sourceList = {
    cited: rows.filter((row) => row.number !== null).map((row) => row.source),
    more: rows.filter((row) => row.number === null).map((row) => row.source),
  };
  const report = block.report;
  const exhausted = report?.exhaustedBy ?? block.exhaustedBy;

  const tabs = TABS.map((id) => ({
    id,
    label: t(`research.details.tabs.${id}`),
    count:
      id === "sources" ? sources.length || null : id === "activity" ? steps.length + block.log.length || null : null,
  }));

  let panel;
  if (tab === "overview") {
    panel = (
      <>
        <PanelSection label={t("research.details.tabs.overview")}>
          <Group>
            <Row title={t("research.details.stage")} control={<span className="text-[13px]">{researchStageLabel(block)}</span>} />
            {block.depth ? (
              <Row title={t("research.details.depth")} control={<span className="text-[13px]">{depthLabel(block.depth)}</span>} />
            ) : null}
            {block.template ? (
              <Row
                title={t("research.details.format")}
                control={<span className="text-[13px]">{templateLabel(block.template)}</span>}
              />
            ) : null}
            <Row
              title={t("research.details.sources")}
              control={
                <span className="text-[13px] tabular-nums" data-testid="research-counts">
                  {report
                    ? reportCountsLabel(report)
                    : t("research.sourceCount", { count: researchSourceCount(block, sources.length) })}
                </span>
              }
            />
            {exhausted ? (
              <Row
                title={t("research.details.budgetReached")}
                control={<span className="text-[13px] text-warning">{exhaustedLabel(exhausted)}</span>}
              />
            ) : null}
          </Group>
        </PanelSection>
        {report ? (
          <PanelSection label={t("research.details.report")}>
            <Group>
              {report.gist ? (
                <Row>
                  <p className="text-[13px] leading-6 text-foreground" data-testid="research-gist">
                    {report.gist}
                  </p>
                </Row>
              ) : null}
              {report.openQuestions.length ? (
                <Row title={t("research.openQuestions", { count: report.openQuestions.length })} stack>
                  <ul className="space-y-1 text-[12.5px] leading-5 text-muted-foreground" data-testid="research-open-questions">
                    {report.openQuestions.map((question, index) => (
                      <li key={index}>· {question}</li>
                    ))}
                  </ul>
                </Row>
              ) : null}
            </Group>
          </PanelSection>
        ) : null}
      </>
    );
  } else if (tab === "plan") {
    panel = (
      <PanelSection label={t("research.plan")}>
        {block.plan?.questions.length ? (
          <Group>
            <Row>
              <ResearchPlanRows block={block} />
            </Row>
            {block.plan.note ? (
              <Row title={t("research.details.note")} stack>
                <p className="whitespace-pre-line text-[12.5px] leading-5 text-muted-foreground">{block.plan.note}</p>
              </Row>
            ) : null}
          </Group>
        ) : (
          <p className={EMPTY}>{t("research.details.noPlan")}</p>
        )}
      </PanelSection>
    );
  } else if (tab === "activity") {
    panel = (
      <>
        <PanelSection label={t("research.details.steps")}>
          {steps.length ? (
            <div className="space-y-3" data-testid="research-activity-steps">
              {steps.map((tool, index) => (
                <TimelineToolItem key={tool.id} tool={tool} runId={runId} isLast={index === steps.length - 1} />
              ))}
            </div>
          ) : (
            <p className={EMPTY}>{t("research.details.nothingYet")}</p>
          )}
        </PanelSection>
        <PanelSection label={t("research.details.log")}>
          {block.log.length ? (
            <ol className="relative space-y-3 border-l border-border pl-4" aria-label={t("research.details.log")}>
              {block.log.map((line, index) => {
                const now = running && index === block.log.length - 1;
                // A line about one of the answer's sites wears its logo in place of the dot.
                const site = logLineSite(line.text, sources);
                return (
                  <li key={`${index}:${line.ts}`} className="relative">
                    {site ? (
                      <span
                        className="absolute -left-[1.45rem] top-0.5 grid h-4 w-4 place-items-center rounded-full bg-card"
                        aria-hidden
                      >
                        <SiteIcon site={site} size={14} />
                      </span>
                    ) : (
                      <span
                        className={cn(
                          "absolute -left-[1.32rem] top-1 flex h-3 w-3 rounded-full border-2 bg-card",
                          now ? "border-primary" : LOG_DOT[line.kind],
                        )}
                        aria-hidden
                      />
                    )}
                    <p className="text-[12.5px] leading-5 text-foreground">
                      {line.text}
                      <span className="ml-2 text-[11px] tabular-nums text-muted-foreground">{timeOf(line.ts)}</span>
                    </p>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className={EMPTY}>{t("research.details.nothingYet")}</p>
          )}
        </PanelSection>
      </>
    );
  } else if (tab === "sources") {
    // The answer's own Sources list, with the report's citation number on each cited row.
    panel = (
      <div className="-mx-2" data-testid="research-sources">
        <SourcesList
          sources={sourceList}
          meta={(source) => {
            const number = rowById.get(source.id)?.number;
            return number ? <ResearchSourceNumber number={number} /> : null;
          }}
          footer={
            block.blocked ? (
              <p className="px-2 text-xs text-muted-foreground" data-testid="research-blocked">
                {t("research.details.blockedLine", { count: block.blocked })}{" "}
                <button
                  type="button"
                  onClick={() => requestOpenSettings(RESEARCH_SETTINGS_TAB)}
                  className="touch-hit relative rounded text-primary underline-offset-2 hover:underline focus-ring"
                >
                  {t("research.details.blockedSettings")}
                </button>
              </p>
            ) : null
          }
        />
      </div>
    );
  } else {
    const meters = researchMeters(block, true);
    panel = (
      <PanelSection label={t("research.details.tabs.budget")} description={t("research.details.budgetHint")}>
        {meters.length ? (
          <Group>
            {meters.map((meter) => (
              <Row key={meter.id}>
                <BudgetMeter meter={meter} />
              </Row>
            ))}
          </Group>
        ) : (
          <p className={EMPTY}>{t("research.details.nothingYet")}</p>
        )}
      </PanelSection>
    );
  }

  const tabsRow = (
    <UnderlineTabs
      tabs={tabs}
      value={tab}
      onChange={setTab}
      label={t("research.details.tabsLabel")}
      panelId={panelId}
      tabIdFor={tabIdFor}
      size="sm"
      className="-mx-1 overflow-x-auto"
    />
  );
  const subtitle = running ? t("research.details.running") : t("research.kicker");
  const body = (
    <div id={panelId} role="tabpanel" aria-labelledby={tabIdFor(tab)} className="flex min-h-0 flex-1 flex-col">
      <PanelBody>{panel}</PanelBody>
    </div>
  );

  if (dockHost) {
    return open
      ? createPortal(
          <DockedDetails
            title={title}
            subtitle={subtitle}
            closeLabel={t("research.details.close")}
            onClose={() => onOpenChange(false)}
            tabsRow={tabsRow}
          >
            {body}
          </DockedDetails>,
          dockHost,
        )
      : null;
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={compact ? "bottom" : "right"}
        hideClose
        className={cn(
          "flex flex-col gap-0 border-border bg-card p-0",
          compact ? "h-[85dvh] rounded-t-[1.6rem]" : "w-[26rem] max-w-[calc(100vw-2rem)] sm:max-w-[26rem]",
        )}
        data-testid="research-details"
        data-layout="overlay"
      >
        {compact ? <span className="mx-auto mt-2 block h-1 w-10 rounded-full bg-border" aria-hidden /> : null}
        <PanelHeader
          title={<SheetTitle className="truncate text-[15px] font-semibold">{title}</SheetTitle>}
          subtitle={
            <SheetDescription asChild>
              <span>{subtitle}</span>
            </SheetDescription>
          }
          onClose={() => onOpenChange(false)}
          closeLabel={t("research.details.close")}
        >
          {tabsRow}
        </PanelHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}

/**
 * The details docked beside the chat: a labelled region, not a dialog. It
 * takes focus when it opens (so Escape and Tab start there) and hands it
 * back to what had it when it closes, if focus was still inside.
 */
function DockedDetails({
  title,
  subtitle,
  closeLabel,
  onClose,
  tabsRow,
  children,
}: {
  title: string;
  subtitle: string;
  closeLabel: string;
  onClose: () => void;
  tabsRow: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const headingId = useId();
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = ref.current;
    node?.focus({ preventScroll: true });
    return () => {
      if (node?.contains(document.activeElement) && previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="flex h-full min-h-0 flex-col bg-card outline-none"
      data-testid="research-details"
      data-layout="docked"
    >
      <PanelHeader
        title={
          <h2 id={headingId} className="truncate text-[15px] font-semibold">
            {title}
          </h2>
        }
        subtitle={subtitle}
        onClose={onClose}
        closeLabel={closeLabel}
      >
        {tabsRow}
      </PanelHeader>
      {children}
    </section>
  );
}
