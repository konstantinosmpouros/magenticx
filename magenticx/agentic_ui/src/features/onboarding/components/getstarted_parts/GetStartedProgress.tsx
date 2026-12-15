import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

/**
 * The checklist's thin progress bar. The fill is scaled, never sized
 * (transform only, so the change is composited), in the brand colour on its
 * own faint track. Its numbers are said by the `aria-*` values.
 */
export function GetStartedProgress({ settled, total, className }: { settled: number; total: number; className?: string }) {
  const { t } = useTranslation("onboarding");
  const fraction = total > 0 ? Math.min(Math.max(settled / total, 0), 1) : 0;
  return (
    <div
      role="progressbar"
      aria-label={t("card.progress")}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={settled}
      aria-valuetext={t("card.progressValue", { settled, total })}
      className={cn("h-1 overflow-hidden rounded-full bg-primary/15", className)}
    >
      <div
        className="h-full w-full origin-left rounded-full bg-primary transition-transform duration-500 ease-out motion-reduce:transition-none"
        style={{ transform: `scaleX(${fraction})` }}
      />
    </div>
  );
}
