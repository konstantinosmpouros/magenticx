import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/shared/ui/pagination";
import { pageItems } from "@/features/plugins/lib/browse";

/**
 * The page row under a list Browse shows alone (one kind, filtered or
 * searched): Previous · 1 2 3 … · Next on a wide screen, and a compact
 * Previous · "2 / 5" · Next on a phone. Draws nothing for a single page.
 */
export function BrowsePager({
  page,
  pageCount,
  onPage,
  compact,
  label,
}: {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
  compact: boolean;
  /** What is paged, for the nav's accessible name ("Skills pages"). */
  label: string;
}) {
  const { t } = useTranslation("plugins");
  if (pageCount <= 1) return null;
  const first = page <= 1;
  const last = page >= pageCount;

  if (compact) {
    return (
      <Pagination aria-label={t("pager.label", { label })} className="pt-4">
        <PaginationContent className="gap-3">
          <PaginationItem>
            <PaginationLink aria-label={t("pager.previous")} disabled={first} onClick={() => onPage(page - 1)} className="w-8 px-0">
              <ChevronLeft aria-hidden />
            </PaginationLink>
          </PaginationItem>
          <PaginationItem>
            <span className="text-[13px] tabular-nums text-muted-foreground" aria-live="polite">
              <span className="font-semibold text-foreground">{page}</span> / {pageCount}
            </span>
          </PaginationItem>
          <PaginationItem>
            <PaginationLink aria-label={t("pager.next")} disabled={last} onClick={() => onPage(page + 1)} className="w-8 px-0">
              <ChevronRight aria-hidden />
            </PaginationLink>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    );
  }

  return (
    <Pagination aria-label={t("pager.label", { label })} className="pt-5">
      <PaginationContent>
        <PaginationItem>
          <PaginationPrevious disabled={first} onClick={() => onPage(page - 1)} />
        </PaginationItem>
        {pageItems(page, pageCount).map((item, index) =>
          item === "gap" ? (
            <PaginationItem key={`gap-${index}`}>
              <PaginationEllipsis />
            </PaginationItem>
          ) : (
            <PaginationItem key={item}>
              <PaginationLink
                isActive={item === page}
                aria-label={t("pager.page", { page: item })}
                onClick={() => (item === page ? undefined : onPage(item))}
              >
                {item}
              </PaginationLink>
            </PaginationItem>
          ),
        )}
        <PaginationItem>
          <PaginationNext disabled={last} onClick={() => onPage(page + 1)} />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}
