import { useWorkflowList } from "@/features/workflows/hooks/useWorkflowList";

/**
 * The name of the workflow `sourceId` (an "After a workflow" start's source,
 * plan 50 R9) from the user's workflow list, or null while it is unknown
 * (no id, still loading, deleted). Asks for the list only when there is an id.
 */
export function useAfterSourceName(sourceId: string | null): string | null {
  const list = useWorkflowList(Boolean(sourceId));
  if (!sourceId) return null;
  return list.workflows?.find((workflow) => workflow.id === sourceId)?.name ?? null;
}
