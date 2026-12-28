import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

const QUIET =
  "relative inline-flex shrink-0 items-center gap-1 rounded text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring after:absolute after:-inset-x-2 after:-inset-y-3 after:content-['']";

/**
 * A titled part of the Plugins list (plan 58): "Your connectors", or one
 * Browse category. "See all N ›" at its right opens its full list, only when
 * there is more than what is shown.
 */
export function ListSection({
  title,
  total,
  onSeeAll,
  lead = false,
  children,
}: {
  title: string;
  /** How many the full list holds. */
  total: number;
  /** Opens the full list; left out when everything is already shown. */
  onSeeAll?: () => void;
  /** What the user has: the larger heading, over Browse's categories. */
  lead?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation("plugins");
  return (
    <section aria-label={title} className={lead ? "mb-9" : "mb-8"}>
      <div className="mb-2 flex items-center justify-between gap-4">
        <h2 className={cn("font-semibold tracking-tight text-foreground", lead ? "text-[17px]" : "text-[15px]")}>{title}</h2>
        {onSeeAll ? (
          <button type="button" onClick={onSeeAll} className={QUIET}>
            {t("browse.seeAll")}
            <span className="tabular-nums opacity-70">{total}</span>
            <span className="sr-only">{title}</span>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** The line and the title between what the user has and what they can add. */
export function BrowseHeading() {
  const { t } = useTranslation("plugins");
  return (
    <div className="mb-5 border-t border-border/60 pt-6">
      <h2 className="text-[17px] font-semibold tracking-tight text-foreground">{t("browse.title")}</h2>
    </div>
  );
}

/** A full list's head: the way back to the tab, when a "See all" opened it, its title and how many it holds. */
export function ListHeading({
  title,
  count,
  back,
}: {
  title: string;
  /** Null while it is not known. */
  count: number | null;
  back?: { label: string; onBack: () => void };
}) {
  return (
    <>
      {back ? (
        <button type="button" onClick={back.onBack} className={cn(QUIET, "mb-4")}>
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
          {back.label}
        </button>
      ) : null}
      <h2 className="mb-3 text-[17px] font-semibold tracking-tight text-foreground">
        {title} {count !== null ? <span className="font-normal tabular-nums text-muted-foreground">{count}</span> : null}
      </h2>
    </>
  );
}
