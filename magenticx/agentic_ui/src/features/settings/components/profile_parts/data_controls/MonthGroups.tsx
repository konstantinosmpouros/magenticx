import { useState, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SoftPanel } from "@/shared/ui/surfaces";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { cn } from "@/shared/lib/utils";
import type { MonthCount } from "@/shared/lib/types";
import { RowsSkeleton, UsageError } from "../usage/UsageParts";

export const MONTH_PAGE_SIZE = 20;
/** While searching, the first few months with a match are open: the answer is in there. */
const OPEN_WHILE_SEARCHING = 5;

type MonthRows<Row> = {
  /** The list's own key; a month adds itself to it. */
  queryKey: readonly unknown[];
  load: (month: string, page: number) => Promise<Row[]>;
  renderRow: (row: Row) => ReactNode;
};

/**
 * A long list in months that fold (Archived chats, Shared links): each shows how
 * many rows it holds, and loads them only once it is open. The newest is open.
 */
export function MonthGroups<Row extends { id: string }>({
  months,
  searching,
  ...rows
}: MonthRows<Row> & { months: MonthCount[]; searching: boolean }) {
  return (
    <div className="space-y-4">
      {months.map(({ month, count }, index) => (
        <MonthGroup
          key={month}
          month={month}
          count={count}
          startsOpen={index < (searching ? OPEN_WHILE_SEARCHING : 1)}
          {...rows}
        />
      ))}
    </div>
  );
}

function MonthGroup<Row extends { id: string }>({
  month,
  count,
  startsOpen,
  queryKey,
  load,
  renderRow,
}: MonthRows<Row> & MonthCount & { startsOpen: boolean }) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const [open, setOpen] = useState(startsOpen);
  const list = useInfiniteQuery({
    queryKey: [...queryKey, month],
    queryFn: ({ pageParam }) => load(month, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => (last.length < MONTH_PAGE_SIZE ? undefined : pages.length + 1),
    enabled: open,
  });
  const rows = list.data?.pages.flat() ?? [];
  const title = format.date(`${month}-01T00:00:00Z`, { month: "long", year: "numeric", timeZone: "UTC" });

  return (
    <section aria-label={title}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="relative flex items-center gap-1.5 rounded-lg px-1 py-1 text-xs font-medium text-foreground focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3.5 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          {title}
          <span className="rounded-full bg-muted px-[7px] py-px text-[11px] font-semibold tabular-nums text-muted-foreground">
            {format.number(count)}
          </span>
        </button>
      </h3>
      {open ? (
        <div className="mt-2 animate-fade-in motion-reduce:animate-none">
          {list.isError && rows.length === 0 ? (
            <UsageError message={t("dataControls.loadFailed")} onRetry={() => void list.refetch()} />
          ) : list.isPending ? (
            <RowsSkeleton rows={Math.min(count, 4)} />
          ) : (
            <SoftPanel className="overflow-hidden">
              <ul className="divide-y divide-border/40">
                {rows.map((row) => (
                  <li key={row.id}>{renderRow(row)}</li>
                ))}
              </ul>
              {list.hasNextPage && rows.length < count ? (
                <button
                  type="button"
                  disabled={list.isFetchingNextPage}
                  onClick={() => void list.fetchNextPage()}
                  className="w-full border-t border-border/40 px-4 py-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:opacity-60"
                >
                  {t("dataControls.showMore")}
                </button>
              ) : null}
            </SoftPanel>
          )}
        </div>
      ) : null}
    </section>
  );
}
