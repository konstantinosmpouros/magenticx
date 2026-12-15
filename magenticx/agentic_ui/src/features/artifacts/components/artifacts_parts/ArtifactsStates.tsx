/**
 * The Artifacts page's states besides a list of files: the first page loading
 * (skeletons shaped like what will land, so nothing jumps in), nothing to show
 * (no files yet, or none matching the filters) and a failed load.
 */
import { MessageSquarePlus, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { ArtifactsView } from "@/shared/lib/types";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";

/** The quiet panel every state sits in (the SoftPanel radius and tint). */
const PANEL = "rounded-[1.4rem] bg-muted/50 px-6 py-10 text-center";

/**
 * The first page loading: two sections of card- or row-shaped skeletons for the
 * chosen layout, as the files land (newest first, grouped by when), so the
 * list replaces them without a jump.
 */
const SKELETON_SECTIONS = [2, 4];

export function ArtifactsSkeleton({ view }: { view: ArtifactsView }) {
  const { t } = useTranslation(["artifacts", "common"]);
  return (
    <div aria-busy="true" aria-label={t("states.loading")} className={view === "list" ? "pt-6" : "pt-4"}>
      {SKELETON_SECTIONS.map((count, section) => (
        <div key={section} className={cn(section > 0 && (view === "list" ? "pt-6" : "pt-4"))}>
          <Skeleton className="mb-3.5 h-3 w-28 rounded" />
          {view === "list" ? (
            <div className="overflow-hidden rounded-[1.25rem] border border-border bg-card">
              {Array.from({ length: count }, (_, i) => (
                <div
                  key={i}
                  className={cn("flex min-h-[60px] items-center gap-3.5 px-3.5 sm:px-5", i > 0 && "border-t border-border/60")}
                >
                  <Skeleton className="h-9 w-12 flex-shrink-0 rounded-[9px]" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-3.5 w-2/5 rounded-md" />
                    <Skeleton className="h-3 w-3/5 rounded-md" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 min-[540px]:grid-cols-2 min-[880px]:grid-cols-3">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="flex flex-col gap-3 rounded-[1.125rem] border border-border bg-card p-1.5 pb-3.5">
                  <Skeleton className="aspect-[16/10] w-full rounded-[0.8rem]" />
                  <div className="space-y-2 px-2">
                    <Skeleton className="h-3.5 w-3/5 rounded-md" />
                    <Skeleton className="h-3 w-2/5 rounded-md" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Nothing to show: no files at all yet (say where they come from, offer a new
 * chat), or filters that match none (offer to clear them).
 */
export function ArtifactsEmpty({
  filtered,
  onClearFilters,
  onStartChat,
}: {
  filtered: boolean;
  onClearFilters: () => void;
  onStartChat: () => void;
}) {
  const { t } = useTranslation(["artifacts", "common"]);
  return (
    <div className={PANEL} data-testid="artifacts-empty" data-tour="artifacts-list">
      {filtered ? (
        <>
          <p className="text-sm text-muted-foreground">{t("states.noMatch")}</p>
          <Button type="button" variant="outline" onClick={onClearFilters} className="mt-3.5 rounded-full border-border">
            {t("filters.clear")}
          </Button>
        </>
      ) : (
        <>
          <p className="text-base font-semibold text-foreground">{t("states.emptyTitle")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("states.emptyBody")}</p>
          <Button type="button" onClick={onStartChat} className="mt-4 rounded-full">
            <MessageSquarePlus aria-hidden />
            {t("states.newChat")}
          </Button>
        </>
      )}
    </div>
  );
}

/** The list could not load. */
export function ArtifactsError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation(["artifacts", "common"]);
  return (
    <div className={PANEL} role="alert">
      <p className="text-base font-semibold text-foreground">{t("states.errorTitle")}</p>
      <p className="mt-1 text-sm text-muted-foreground">{message}</p>
      <Button type="button" variant="outline" onClick={onRetry} className="mt-4 rounded-full border-border">
        <RotateCw aria-hidden />
        {t("common:actions.retry")}
      </Button>
    </div>
  );
}
