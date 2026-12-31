import { useEffect, useMemo, useRef } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";

import { listScheduledTaskRuns } from "@/shared/lib/api";
import type { ScheduledTask, ScheduledTaskRun } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { isRunningTask } from "@/features/automations/lib/schedule";

const PAGE_SIZE = 20;

/**
 * A schedule's runs, newest first, page by page. They are read again whenever
 * the schedule changes (each of its frames is one of its runs beginning,
 * waiting or ending). A run that has just begun shows at once, before that
 * read has it.
 */
export function useScheduleRuns(task: ScheduledTask) {
  const userId = useWorkspaceStore((s) => s.userId);
  const query = useInfiniteQuery({
    queryKey: ["schedule-runs", userId, task.id],
    queryFn: ({ pageParam }) => listScheduledTaskRuns(userId!, task.id, { page: pageParam, size: PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => (pages.length * PAGE_SIZE < last.total ? pages.length + 1 : undefined),
    enabled: Boolean(userId),
    staleTime: 0,
  });

  const { refetch } = query;
  const readFor = useRef(task);
  useEffect(() => {
    if (readFor.current === task) return;
    readFor.current = task;
    void refetch();
  }, [task, refetch]);

  const stored = useMemo(() => {
    // A run that began between two reads moves the pages by one.
    const seen = new Set<string>();
    return (query.data?.pages ?? [])
      .flatMap((page) => page.items)
      .filter((run) => !seen.has(run.id) && Boolean(seen.add(run.id)));
  }, [query.data]);
  const beginning = isRunningTask(task) && !stored.some((run) => run.status === "running" || run.status === "waiting");
  const runs = useMemo<ScheduledTaskRun[]>(
    () =>
      beginning
        ? [
            {
              id: "beginning",
              taskId: task.id,
              conversationId: null,
              messageId: null,
              byHand: false,
              startedAt: new Date(),
              status: "running",
              error: null,
            },
            ...stored,
          ]
        : stored,
    [beginning, stored, task.id],
  );

  return {
    runs,
    total: (query.data?.pages[0]?.total ?? 0) + (beginning ? 1 : 0),
    isLoading: query.isPending,
    hasFailed: query.isError && !query.data,
    retry: () => void refetch(),
    hasMore: query.hasNextPage,
    isLoadingMore: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage(),
  };
}
