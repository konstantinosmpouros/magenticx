import { FlaskConical, Pin } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { TEST_RUN_LABEL } from "@/features/workflows/lib/testRun";
import { useTranslation } from "react-i18next";

/** "Pinned": a step whose pinned output test runs use (plan 50 R7; the preview's `PinnedChip`). */
export function PinnedChip({ className }: { className?: string }) {
  const { t } = useTranslation("workflows");
  return (
    <span
      className={cn(
        "inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary",
        className,
      )}
    >
      <Pin className="h-3 w-3" aria-hidden /> {t("status.pinned")}
    </span>
  );
}

/** "Test": a run of the draft, not of the live version (plan 50 R7) — run picker, header. */
export function TestRunBadge({ className }: { className?: string }) {
  const { t } = useTranslation("workflows");
  return (
    <span
      className={cn(
        "inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-[hsl(var(--warning)/0.14)] px-1.5 py-0.5 text-[11px] font-semibold text-[hsl(var(--warning))]",
        className,
      )}
      title={t("badges.testTip")}
    >
      <FlaskConical className="h-3 w-3" aria-hidden /> {t(TEST_RUN_LABEL)}
    </span>
  );
}
