import { AlertTriangle, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { McpToolChange } from "@/shared/lib/types";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";

/**
 * "Tools changed, review" in a server's Details (plan 46, the rug-pull check):
 * the server now serves tools that differ from the ones the user approved, so
 * its tools are out of every run until the user looks. Lists what was added,
 * removed and changed, with Accept (new tools arrive off on every agent) or
 * Keep disabled (the server is switched off).
 */
export function McpToolChangeBanner({
  change,
  busy,
  onAccept,
  onKeepDisabled,
  className,
}: {
  /** What changed; null when the bridge only knows that something did. */
  change: McpToolChange | null;
  busy: boolean;
  onAccept: () => void;
  onKeepDisabled: () => void;
  className?: string;
}) {
  const { t } = useTranslation("plugins");
  const groups: { label: string; names: string[] }[] = change
    ? [
        { label: t("toolChange.added"), names: change.added },
        { label: t("toolChange.changed"), names: change.changed },
        { label: t("toolChange.removed"), names: change.removed },
      ].filter((group) => group.names.length > 0)
    : [];
  return (
    <section
      aria-label={t("toolChange.label")}
      className={cn("rounded-2xl border border-warning/40 bg-warning/5 px-4 py-3.5", className)}
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-foreground">{t("toolChange.title")}</h3>
          <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">
            {t("toolChange.body")}
          </p>
          {groups.length ? (
            <dl className="mt-2.5 space-y-1.5 text-[12.5px]">
              {groups.map((group) => (
                <div key={group.label} className="flex gap-2">
                  <dt className="w-16 shrink-0 font-medium text-foreground">{group.label}</dt>
                  <dd className="min-w-0 flex-1 font-mono text-muted-foreground [overflow-wrap:anywhere]">
                    {group.names.join(", ")}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={onAccept}
              disabled={busy}
              aria-busy={busy || undefined}
              className={cn(PILL_BUTTON, TOUCH_HIT)}
            >
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t("toolChange.accept")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={onKeepDisabled}
              disabled={busy}
              className={cn(PILL_BUTTON, TOUCH_HIT)}
            >
              {t("toolChange.keepDisabled")}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
