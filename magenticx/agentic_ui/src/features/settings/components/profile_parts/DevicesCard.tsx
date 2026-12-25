import { useState } from "react";
import { Monitor, RotateCw, Smartphone } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { useFormatters } from "@/shared/hooks/useFormatters";
import type { DeviceSession } from "@/shared/lib/types";
import { useDeviceSessions } from "@/features/settings/hooks/useDeviceSessions";
import { isPhoneSession } from "@/features/settings/lib/deviceSessions";

/**
 * Your devices — where this account is signed in, inside Settings → Security:
 * one row per browser or phone app, so the person can spot one that is not
 * theirs and sign out only that one (the Session card above signs out all).
 *
 * The device being used comes first and has no button: signing it out is the
 * Session card's Log out. The names are what each device reported when it
 * signed in, so a missing one falls back to plain words. Hidden on a bridge
 * without the feature.
 */
export function DevicesCard({ userId }: { userId: string | null }) {
  const { t } = useTranslation(["settings", "common"]);
  const format = useFormatters();
  const devices = useDeviceSessions(userId);
  // The device being signed out stays set after the dialog closes, so its name
  // doesn't blank out during the closing animation.
  const [leaving, setLeaving] = useState<DeviceSession | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const { sessions } = devices;
  if (!userId || devices.unsupported || sessions?.length === 0) return null;

  const titleOf = ({ kind, device, system, browser }: DeviceSession) => {
    if (kind === "app") {
      return t("security.devices.app", { device: device ?? system ?? t("security.devices.unknownDevice") });
    }
    if (browser && system) return t("security.devices.webOn", { browser, system });
    if (browser) return t("security.devices.webUnknownSystem", { browser });
    if (system) return t("security.devices.webUnknownBrowser", { system });
    return t("security.devices.unknownDevice");
  };

  const metaOf = (session: DeviceSession) => {
    const parts: string[] = [];
    if (session.current) parts.push(t("security.devices.thisDevice"));
    else if (session.lastSeenAt) {
      parts.push(t("security.devices.lastActive", { date: format.date(session.lastSeenAt) }));
    }
    if (session.createdAt) {
      parts.push(t("security.devices.signedInOn", { date: format.date(session.createdAt) }));
    }
    return parts.join(" · ");
  };

  const leavingLabel = leaving ? titleOf(leaving) : "";

  return (
    <InfoCard title={t("security.devices.title")}>
      {devices.loading ? (
        <div aria-busy="true" aria-label={t("security.devices.loading")}>
          <SoftPanel className="divide-y divide-border/40 overflow-hidden">
            {[0, 1].map((row) => (
              <div key={row} className="flex items-center gap-3 px-4 py-3">
                <Skeleton className="size-8 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-3 w-44" />
                </div>
              </div>
            ))}
          </SoftPanel>
        </div>
      ) : devices.error || !sessions ? (
        <SoftPanel className="flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-sm text-muted-foreground">{t("security.devices.loadFailed")}</p>
          <Button type="button" size="sm" variant="outline" onClick={devices.retry} className="rounded-full">
            <RotateCw aria-hidden /> {t("common:actions.retry")}
          </Button>
        </SoftPanel>
      ) : (
        <SoftPanel className="overflow-hidden">
          <ul aria-label={t("security.devices.title")} className="divide-y divide-border/40">
            {sessions.map((session) => {
              const Icon = isPhoneSession(session) ? Smartphone : Monitor;
              const title = titleOf(session);
              const line = metaOf(session);
              return (
                <li key={session.id} className="flex items-center gap-3 px-4 py-3">
                  <span
                    aria-hidden
                    className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-foreground"
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span title={title} className="block truncate text-[13.5px] font-medium text-foreground">
                      {title}
                    </span>
                    {/* Wraps on a phone: cut short, it would lose the sign-in date. */}
                    {line ? <span className="mt-0.5 block text-xs text-muted-foreground">{line}</span> : null}
                  </span>
                  {session.current ? null : (
                    <button
                      type="button"
                      onClick={() => {
                        setLeaving(session);
                        setConfirmOpen(true);
                      }}
                      aria-label={t("security.devices.signOutLabel", { label: title })}
                      className="relative inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full bg-muted px-3.5 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-[hsl(var(--hover-surface-strong))] focus-ring after:absolute after:-inset-1.5 after:content-['']"
                    >
                      {t("security.devices.signOut")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </SoftPanel>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        destructive
        title={t("security.devices.confirmTitle", { label: leavingLabel })}
        description={t("security.devices.confirmBody")}
        confirmLabel={t("security.devices.signOut")}
        onConfirm={async () => {
          if (leaving) await devices.signOut(leaving.id);
        }}
      />
    </InfoCard>
  );
}
