import { Loader2, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";

/**
 * Shown while the fresh Microsoft sign-in runs in its popup (plan 46's MCP
 * keys, plan 47's provider keys): what the window is for, and Cancel. Cancel
 * matters because the page cannot tell when that window is closed by hand
 * (shared/lib/popupAuth explains why).
 */
export function StepUpNotice({
  onCancel,
  className,
  children,
}: {
  onCancel: () => void;
  className?: string;
  children?: string;
}) {
  const { t } = useTranslation("common");
  return (
    // Spans, not divs: the notice also sits inside a dialog's description (a <p>).
    <span
      role="status"
      className={cn(
        "flex items-center gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-3.5 py-2.5",
        className,
      )}
    >
      <span className="relative grid h-7 w-7 shrink-0 place-items-center text-primary" aria-hidden>
        <ShieldCheck className="h-4 w-4" />
        <Loader2 className="absolute inset-0 h-7 w-7 animate-spin opacity-40 motion-reduce:animate-none" />
      </span>
      <span className="min-w-0 flex-1 text-left text-[13px] leading-snug text-foreground">
        {children ?? t("stepUp.notice")}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onCancel}
        className="relative h-8 shrink-0 rounded-full px-3 text-xs after:absolute after:-inset-1.5 after:content-['']"
      >
        {t("actions.cancel")}
      </Button>
    </span>
  );
}
