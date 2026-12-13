import * as React from "react";
import { CircleAlert } from "lucide-react";

import type { AutomationSort, WorkflowAutomationItem, WorkflowRunTick } from "@/shared/lib/types";
import {
  AutomationList,
  AutomationListSkeleton,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { EmptyState } from "@/features/automations/components/automations_parts/EmptyState";
import { ErrorState } from "@/features/automations/components/automations_parts/ErrorState";
import { NoMatch } from "@/features/automations/components/automations_parts/NoMatch";
import { WorkflowRow } from "@/features/automations/components/automations_parts/WorkflowRow";
import { filterWorkflowItems, sortWorkflowItems } from "@/features/automations/lib/filters";
import { automationItemId } from "@/features/automations/lib/kinds";

/**
 * The Automations page's Workflows tab: the user's workflows as rows (the
 * schedules' row anatomy, plus each one's run strip), searched and sorted
 * from the page's toolbar, and with none yet a hero whose action opens the
 * builder. A workflow is scheduled through its own start node in the builder
 * — never from the Schedules tab.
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
}) {
  const visible = React.useMemo(
    () => sortWorkflowItems(filterWorkflowItems(items, query), sort),
    [items, query, sort],
  );
  const hasItems = items.length > 0;

  if (loading && !hasItems) return <AutomationListSkeleton label="Loading workflows" />;
  if (error && !hasItems) return <ErrorState message={error} onRetry={onRetry} />;
  if (!hasItems) {
    return (
      <EmptyState
        title="No workflows yet"
        description="Build a flow of agents and tools with New workflow, then run it or put it on a schedule."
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
          {error} Showing saved results.
        </p>
      ) : null}
      {visible.length === 0 ? (
        <NoMatch label="No workflows match." actionLabel="Clear search" onClear={() => onQueryChange("")} />
      ) : (
        <AutomationList label="Your workflows" reduceMotion={reduceMotion}>
          {visible.map((item, index) => (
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
      )}
    </>
  );
}
