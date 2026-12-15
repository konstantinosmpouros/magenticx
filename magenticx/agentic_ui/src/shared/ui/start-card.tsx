import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

/**
 * A big "how do you want to start?" choice: a dotted strip with a small
 * picture of where it leads, then the icon tile, title, a line on what it
 * does and a "Start" link. Shared by `/agents/new` and `/workflows/new`.
 */
export function StartCard({
  icon,
  title,
  body,
  art,
  onClick,
  tour,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  art: ReactNode;
  onClick: () => void;
  /** The coach-mark tour's `data-tour` value for this card. */
  tour?: string;
}) {
  const { t } = useTranslation("common");
  return (
    <button
      type="button"
      data-tour={tour}
      onClick={onClick}
      className={cn(
        "group relative flex h-full w-full flex-col overflow-hidden rounded-[1.75rem] border border-border/70 bg-card text-left",
        "shadow-[0_1px_2px_hsl(var(--foreground)/0.04),0_18px_40px_-28px_hsl(var(--foreground)/0.4)]",
        "transition-[border-color,box-shadow,transform] duration-300 ease-out hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-[0_1px_2px_hsl(var(--foreground)/0.04),0_24px_50px_-26px_hsl(var(--primary)/0.45)]",
        "focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transform-none motion-reduce:transition-none",
      )}
    >
      <div className="relative h-40 overflow-hidden border-b border-border/50 bg-[radial-gradient(ellipse_at_top,hsl(var(--primary)/0.10),transparent_70%)]">
        <div
          className="absolute inset-0 opacity-60 [background-image:radial-gradient(hsl(var(--muted-foreground)/0.22)_1px,transparent_1.2px)] [background-size:16px_16px]"
          aria-hidden
        />
        <div className="relative flex h-full items-center justify-center" aria-hidden>
          {art}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-5 sm:p-6">
        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/[0.12] text-primary">
          {icon}
        </span>
        <span className="mt-1 text-lg font-semibold tracking-tight text-foreground">{title}</span>
        <span className="text-sm leading-relaxed text-muted-foreground">{body}</span>
        <span className="mt-auto inline-flex items-center gap-1.5 pt-3 text-[13px] font-semibold text-primary">
          {t("startCard.start")}
          <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden />
        </span>
      </div>
    </button>
  );
}
