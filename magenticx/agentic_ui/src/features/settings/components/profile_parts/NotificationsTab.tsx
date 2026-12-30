import { RotateCw, Smartphone } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { useNotificationSettings } from "@/features/settings/hooks/useNotificationSettings";
import { PrefToggleRow } from "./shared";

const KINDS = ["answers", "questions", "schedules", "workflows", "agents"] as const;

/**
 * Settings → Notifications: a switch for each kind of news, and the phones that
 * are told. A phone joins by itself when its app is signed in and allowed to
 * notify, and leaves when it signs out, so the list has no buttons.
 */
export default function NotificationsTab({ userId }: { userId: string | null }) {
  const { t } = useTranslation(["settings", "common"]);
  const { settings, loading, error, unavailable, saving, retry, change } = useNotificationSettings(userId);

  if (loading) {
    return (
      <div aria-busy="true" aria-label={t("notifications.loading")}>
        <SoftPanel className="flex items-center gap-4 px-4 py-3">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </div>
          <Skeleton className="h-6 w-11 rounded-full" />
        </SoftPanel>
      </div>
    );
  }

  if (unavailable) {
    return (
      <SoftPanel className="px-4 py-3">
        <p className="text-sm text-muted-foreground">{t("notifications.unavailable")}</p>
      </SoftPanel>
    );
  }

  if (error || !settings) {
    return (
      <SoftPanel className="flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:items-center">
        <p className="flex-1 text-sm text-muted-foreground">{t("notifications.loadFailed")}</p>
        <Button type="button" size="sm" variant="outline" onClick={retry} className="rounded-full">
          <RotateCw aria-hidden /> {t("common:actions.retry")}
        </Button>
      </SoftPanel>
    );
  }

  return (
    <div className="space-y-8">
      <InfoCard title={t("notifications.what")} description={t("notifications.hint")}>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {KINDS.map((kind) => (
            <PrefToggleRow
              key={kind}
              title={t(`notifications.kinds.${kind}`)}
              description={kind === "agents" ? t("notifications.agentsHint") : undefined}
              checked={settings[kind]}
              disabled={saving}
              onToggle={() => change({ [kind]: !settings[kind] })}
            />
          ))}
        </SoftPanel>
      </InfoCard>

      <InfoCard title={t("notifications.phones")}>
        <SoftPanel className="overflow-hidden">
          {settings.phones.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">{t("notifications.noPhones")}</p>
          ) : (
            <ul aria-label={t("notifications.phones")} className="divide-y divide-border/40">
              {settings.phones.map(({ device, system }, index) => (
                <li key={index} className="flex items-center gap-3 px-4 py-3">
                  <span
                    aria-hidden
                    className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-foreground"
                  >
                    <Smartphone className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium text-foreground">
                      {device ?? system ?? t("security.devices.unknownDevice")}
                    </span>
                    {device && system ? (
                      <span className="mt-0.5 block text-xs text-muted-foreground">{system}</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SoftPanel>
      </InfoCard>
    </div>
  );
}
