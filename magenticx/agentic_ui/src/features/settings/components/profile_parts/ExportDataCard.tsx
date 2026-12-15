import { ArrowDownToLine, Clock, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { useDataExport } from "@/features/settings/hooks/useDataExport";
import { describeCooldownWindow, formatAvailableAt } from "@/features/settings/lib/exportCooldown";
import { SoftPanel } from "@/shared/ui/surfaces";

// Data controls → "Export data" (plan 27): two rows, each with an Export
// button that downloads the .zip in one click. While the weekly limit holds,
// both buttons are plainly off and one amber line says when it frees up.

type ExportRowProps = {
  title: string;
  detail: string;
  /** The recommended export: its button carries the accent. */
  primary?: boolean;
  busy: boolean;
  disabled: boolean;
  onExport: () => void;
};

function ExportRow({ title, detail, primary = false, busy, disabled, onExport }: ExportRowProps) {
  const { t } = useTranslation("settings");
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-medium text-foreground">{title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{detail}</span>
      </span>
      <button
        type="button"
        onClick={onExport}
        disabled={disabled}
        aria-busy={busy || undefined}
        aria-label={t("export.buttonLabel", { what: title })}
        className={cn(
          "relative inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors focus-ring after:absolute after:-inset-1.5 after:content-['']",
          "disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground disabled:opacity-50",
          primary
            ? "bg-primary text-primary-foreground hover:bg-primary/90"
            : "bg-muted text-foreground hover:bg-[hsl(var(--hover-surface-strong))]",
        )}
      >
        {busy ? (
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
        ) : (
          <ArrowDownToLine className="size-3.5" aria-hidden />
        )}
        {t("export.button")}
      </button>
    </div>
  );
}

export function ExportDataCard({ userId }: { userId: string | null }) {
  const { t } = useTranslation("settings");
  const dataExport = useDataExport(userId);
  const readyAt = dataExport.status?.availableAt ? new Date(dataExport.status.availableAt) : null;
  const blocked = !dataExport.status?.enabled || readyAt !== null || dataExport.preparing !== null;

  return (
    <section className="space-y-4">
      <h3 className="text-base font-semibold text-foreground">{t("export.title")}</h3>
      <SoftPanel className="divide-y divide-border/40 overflow-hidden">
        <ExportRow
          title={t("export.everything")}
          detail={t("export.everythingDetail")}
          primary
          busy={dataExport.preparing === "full"}
          disabled={blocked}
          onExport={() => void dataExport.start(true)}
        />
        <ExportRow
          title={t("export.textOnly")}
          detail={t("export.textOnlyDetail")}
          busy={dataExport.preparing === "text"}
          disabled={blocked}
          onExport={() => void dataExport.start(false)}
        />
      </SoftPanel>
      <p className="-mt-1 px-1 text-xs text-muted-foreground">
        {dataExport.loading ? (
          t("export.checking")
        ) : !dataExport.status?.enabled ? (
          t("export.off")
        ) : readyAt ? (
          <span className="inline-flex items-center gap-1.5 text-warning">
            <Clock className="size-3.5" aria-hidden />
            <span className="tabular-nums">{formatAvailableAt(readyAt, t)}</span>
          </span>
        ) : (
          t("export.hint", { cooldown: describeCooldownWindow(dataExport.status.cooldownMinutes, t) })
        )}
      </p>
      {dataExport.error ? (
        <p role="alert" className="px-1 text-sm text-destructive">
          {dataExport.error}
        </p>
      ) : null}
    </section>
  );
}
