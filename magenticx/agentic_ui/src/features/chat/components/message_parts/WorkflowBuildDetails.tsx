/**
 * "Open details" of a Workflow builder card (plan 50 R10, the preview's
 * `DetailsPanel`): the build's full activity log as a timeline, the steps so
 * far, and — once drafted — the issues left, the assumptions it made and its
 * summary — and, for a workflow that was already published, the **changes**
 * its draft holds against the live version (`WorkflowDraftChanges`: the
 * build's and the user's own edits alike). A side sheet on a wide screen, a bottom sheet on a phone: the
 * shared shadcn `Sheet` (one Radix dialog: focus trap, Escape, the scrim
 * closes it).
 */
import { formatTime } from "@/shared/lib/i18n/format";
import { useTranslation } from "react-i18next";
import type { CSSProperties } from "react";
import { Check, LoaderCircle, TriangleAlert, X, type LucideIcon } from "lucide-react";

import type { Workflow, WorkflowBuildBlock, WorkflowStepTestStatus } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { humanizeKind, kindMeta, WORKFLOW_KIND_TILE } from "@/shared/lib/workflowKinds";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/shared/ui/sheet";
import { stageLabel } from "@/features/chat/lib/workflowBuildView";
import { WorkflowDraftChanges } from "@/features/workflows/components/WorkflowDraftChanges";

const SECTION_TITLE = "mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground";

/** How the agent's own test of a step went, beside its name. */
const TEST_LOOK: Record<WorkflowStepTestStatus, { icon: LucideIcon; tone: string }> = {
  running: { icon: LoaderCircle, tone: "text-muted-foreground" },
  passed: { icon: Check, tone: "text-success" },
  failed: { icon: TriangleAlert, tone: "text-destructive" },
};

const timeOf = (ts: number): string => formatTime(ts, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function WorkflowBuildDetails({
  open,
  onOpenChange,
  compact,
  block,
  title,
  running,
  workflow = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  block: WorkflowBuildBlock;
  title: string;
  running: boolean;
  /** The workflow as the server has it now, for its changes; null when not read (or none). */
  workflow?: Workflow | null;
}) {
  const { t } = useTranslation("chat");
  const draft = block.draft;
  const nodes = block.graph?.nodes ?? [];
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={compact ? "bottom" : "right"}
        hideClose
        className={cn(
          "flex flex-col gap-0 border-border bg-card p-0",
          compact ? "h-[78dvh] rounded-t-[1.6rem]" : "w-[24rem] max-w-[calc(100vw-2rem)] sm:max-w-[24rem]",
        )}
      >
        {compact ? <span className="mx-auto mt-2 block h-1 w-10 rounded-full bg-border" aria-hidden /> : null}
        <header className="flex items-start gap-3 px-4 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <SheetDescription className="text-[10px] font-semibold uppercase tracking-[0.16em] text-primary/80">
              {running ? t("wfCard.buildingWorkflow") : t("wfCard.workflowBuild")}
            </SheetDescription>
            <SheetTitle className="truncate text-[16px] font-semibold">{title}</SheetTitle>
          </div>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
            aria-label={t("wfCard.closeDetails")}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 pb-8">
          {workflow?.draft && workflow.liveVersionNo !== null ? (
            <section aria-label={t("wfCard.changes")}>
              <p className={SECTION_TITLE}>{t("wfCard.changes")}</p>
              <WorkflowDraftChanges
                draft={workflow.draft}
                live={workflow.spec}
                liveVersionNo={workflow.liveVersionNo}
              />
            </section>
          ) : draft?.existing && !draft.approval && !workflow ? (
            <section>
              <p className={SECTION_TITLE}>{t("wfCard.changes")}</p>
              <p className="text-[12.5px] text-muted-foreground">{t("wfCard.changesLoading")}</p>
            </section>
          ) : null}
          <section>
            <p className={SECTION_TITLE}>{t("wfCard.activity")}</p>
            {block.log.length ? (
              <ol className="relative space-y-3 border-l border-border pl-4" aria-label={t("wfCard.buildActivity")}>
                {block.log.map((line, index) => {
                  const now = running && index === block.log.length - 1;
                  return (
                    <li key={`${index}:${line.ts}`} className="relative">
                      <span
                        className={cn(
                          "absolute -left-[1.32rem] top-1 flex h-3 w-3 items-center justify-center rounded-full border-2 bg-card",
                          now ? "border-primary" : line.stage === "failed" ? "border-destructive" : "border-success",
                        )}
                        aria-hidden
                      />
                      <p className="text-[13px] font-medium text-foreground">
                        {stageLabel(line.stage)}
                        {now ? <span className="ml-1 shimmer-text motion-safe:animate-shimmer-text">{t("wfCard.now")}</span> : null}
                        <span className="ml-2 text-[11px] font-normal tabular-nums text-muted-foreground">{timeOf(line.ts)}</span>
                      </p>
                      <p className="text-[12.5px] leading-5 text-muted-foreground">{line.text}</p>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="text-[12.5px] text-muted-foreground">{t("wfCard.nothingYet")}</p>
            )}
          </section>
          {nodes.length ? (
            <section>
              <p className={SECTION_TITLE}>{draft ? t("wfCard.steps") : t("wfCard.stepsSoFar")}</p>
              <ul className="flex flex-wrap gap-1.5">
                {nodes.map((node) => {
                  const meta = kindMeta(node.kind);
                  const Icon = meta.icon;
                  const test = block.tests?.[node.id];
                  const Mark = test ? TEST_LOOK[test].icon : null;
                  return (
                    <li key={node.id} className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2 py-0.5 text-[12px] text-foreground">
                      <span
                        className={cn(WORKFLOW_KIND_TILE, "h-4 w-4 rounded-[5px] [&_svg]:h-2.5 [&_svg]:w-2.5")}
                        style={{ "--wf-accent": meta.accent } as CSSProperties}
                      >
                        <Icon aria-hidden />
                      </span>
                      {node.label || humanizeKind(node.kind)}
                      {test && Mark ? (
                        <span className="inline-flex items-center gap-1 text-muted-foreground">
                          <Mark className={cn("h-3 w-3", TEST_LOOK[test].tone)} aria-hidden />
                          {t(`workCard.test.${test}`)}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          {draft?.issues.length ? (
            <section>
              <p className={SECTION_TITLE}>{t("wfCard.leftToFix")}</p>
              <ul className="space-y-1.5">
                {draft.issues.map((issue, index) => (
                  <li key={index} className="flex gap-2 text-[12.5px] leading-5">
                    <span
                      className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", issue.severity === "error" ? "bg-destructive" : "bg-warning")}
                      aria-hidden
                    />
                    <span className="min-w-0 text-foreground">{issue.message}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {draft?.assumptions.length ? (
            <section>
              <p className={SECTION_TITLE}>{t("wfCard.assumptions")}</p>
              <ul className="space-y-1.5 text-[12.5px] leading-5 text-muted-foreground">
                {draft.assumptions.map((assumption, index) => (
                  <li key={index}>· {assumption}</li>
                ))}
              </ul>
            </section>
          ) : null}
          {draft?.summary ? (
            <section>
              <p className={SECTION_TITLE}>{t("wfCard.summary")}</p>
              <p className="whitespace-pre-line text-[13px] leading-6 text-foreground">{draft.summary}</p>
            </section>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
