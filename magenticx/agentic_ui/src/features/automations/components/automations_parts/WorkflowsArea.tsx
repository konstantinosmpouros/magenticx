import * as React from "react";
import { CircleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AutomationSort, WorkflowAutomationItem, WorkflowRunTick } from "@/shared/lib/types";
import {
  AutomationList,
  AutomationListSkeleton,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { EmptyState } from "@/features/automations/components/automations_parts/EmptyState";
import { ErrorState } from "@/features/automations/components/automations_parts/ErrorState";
import { NoMatch } from "@/features/automations/components/automations_parts/NoMatch";
import { WorkflowDraftRow } from "@/features/automations/components/automations_parts/WorkflowDraftRow";
import { WorkflowRow } from "@/features/automations/components/automations_parts/WorkflowRow";
import { filterWorkflowItems, sortWorkflowItems } from "@/features/automations/lib/filters";
import { automationItemId } from "@/features/automations/lib/kinds";
import { isUnsavedAgentDraft } from "@/features/workflows/lib/drafts";

/** A titled group of rows ("Drafts", "Your workflows"), headed like the Templates section. */
function Group({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  const headingId = React.useId();
  return (
    <section aria-labelledby={headingId}>
      <div className="mb-2.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h2 id={headingId} className="text-sm font-semibold text-foreground">
          {title}
        </h2>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * The Automations page's Workflows tab: the user's workflows as rows (the
 * schedules' row anatomy, plus each one's run strip), searched and sorted
 * from the page's toolbar, and with none yet a hero whose action opens the
 * builder. A workflow is scheduled through its own start node in the builder
 * — never from the Schedules tab.
 *
 * Unsaved Workflow builder drafts (plan 50) come first, under "Drafts", as
 * draft rows (`WorkflowDraftRow`); the user's workflows follow under "Your
 * workflows". Search and sort apply to both. Without drafts the list stands
 * alone, without a heading, as before.
 */
export function WorkflowsArea({
  items,
  loading,
  error,
  onRetry,
  now,
  reduceMotion,
  onOpen,
  onOpenRun,
  onEdit,
  onRunNow,
  onDelete,
  onSetSchedulePaused,
  onOpenDraft,
  onOpenChat,
  onDeleteDraft,
  runStrips,
  query,
  onQueryChange,
  sort,
}: {
  /** The toolbar's search and sort (the page owns them). */
  query: string;
  onQueryChange: (query: string) => void;
  sort: AutomationSort;
  items: WorkflowAutomationItem[];
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
  now: Date;
  reduceMotion: boolean;
  onOpen: (workflowId: string) => void;
  /** Open one of a workflow's runs (its chip opens the newest). */
  onOpenRun?: (workflowId: string, runId: string) => void;
  /** Each workflow's last runs, oldest first, by id (`useWorkflowRunStrips`). */
  runStrips?: Readonly<Record<string, readonly WorkflowRunTick[]>>;
  onEdit: (workflowId: string) => void;
  onRunNow: (workflowId: string) => Promise<void>;
  onDelete: (workflowId: string) => void;
  onSetSchedulePaused?: (workflowId: string, paused: boolean) => Promise<void>;
  /** Open the builder on a draft. */
  onOpenDraft: (workflowId: string) => void;
  /** Open the conversation a draft was made in. */
  onOpenChat?: (conversationId: string) => void;
  /** Ask to delete a draft (the page confirms). */
  onDeleteDraft: (workflowId: string) => void;
}) {
  const { t } = useTranslation("automations");
  const { drafts, saved } = React.useMemo(() => {
    const ordered = sortWorkflowItems(filterWorkflowItems(items, query), sort);
    return {
      drafts: ordered.filter((item) => isUnsavedAgentDraft(item.workflow)),
      saved: ordered.filter((item) => !isUnsavedAgentDraft(item.workflow)),
    };
  }, [items, query, sort]);
  const hasItems = items.length > 0;
  const hasSaved = items.some((item) => !isUnsavedAgentDraft(item.workflow));

  if (loading && !hasItems) return <AutomationListSkeleton label={t("page.loadingWorkflows")} />;
  if (error && !hasItems) return <ErrorState message={error} onRetry={onRetry} />;
  if (!hasItems) {
    return (
      <EmptyState
        title={t("empty.workflowsTitle")}
        description={t("empty.workflowsDescription")}
      />
    );
  }

  return (
    <>
      {error ? (
        <p
          className="mb-3 flex items-center gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          <CircleAlert className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
          {t("page.showingSaved", { error })}
        </p>
      ) : null}
      {drafts.length === 0 && saved.length === 0 ? (
        <NoMatch label={t("workflows.noMatch")} actionLabel={t("workflows.clearSearch")} onClear={() => onQueryChange("")} />
      ) : null}
      {drafts.length > 0 ? (
        <div className="mb-7">
          <Group title={t("workflows.drafts")} hint={t("workflows.draftsHint")}>
            <AutomationList label={t("workflows.drafts")} reduceMotion={reduceMotion}>
              {drafts.map((item, index) => (
                <WorkflowDraftRow
                  key={automationItemId(item)}
                  item={item}
                  now={now}
                  index={index}
                  reduceMotion={reduceMotion}
                  onOpen={onOpenDraft}
                  onOpenChat={onOpenChat}
                  onDelete={onDeleteDraft}
                />
              ))}
            </AutomationList>
          </Group>
        </div>
      ) : null}
      {drafts.length > 0 && !hasSaved ? (
        <EmptyState
          title={t("empty.workflowsTitle")}
          description={t("empty.draftsOnlyDescription")}
        />
      ) : null}
      {saved.length > 0 ? (
        <SavedList titled={drafts.length > 0}>
        <AutomationList label={t("workflows.yours")} reduceMotion={reduceMotion}>
          {saved.map((item, index) => (
            <WorkflowRow
              key={automationItemId(item)}
              item={item}
              now={now}
              index={index}
              reduceMotion={reduceMotion}
              runs={runStrips?.[item.workflow.id]}
              onOpen={onOpen}
              onOpenRun={onOpenRun}
              onEdit={onEdit}
              onRunNow={onRunNow}
              onDelete={onDelete}
              onSetSchedulePaused={onSetSchedulePaused}
            />
          ))}
        </AutomationList>
        </SavedList>
      ) : null}
    </>
  );
}

/** The user's workflows: under a "Your workflows" heading only when drafts sit above them. */
function SavedList({ titled, children }: { titled: boolean; children: React.ReactNode }) {
  const { t } = useTranslation("automations");
  if (!titled) return <>{children}</>;
  return <Group title={t("workflows.yours")}>{children}</Group>;
}
