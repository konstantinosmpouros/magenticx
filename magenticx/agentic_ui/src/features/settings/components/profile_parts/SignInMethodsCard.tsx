import { useState } from "react";
import { Loader2, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { IdpTile } from "@/shared/ui/idp-logo";
import { Skeleton } from "@/shared/ui/skeleton";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { cn } from "@/shared/lib/utils";
import type { SignInMethod } from "@/shared/lib/types";
import { useSignInMethods } from "@/features/settings/hooks/useSignInMethods";

// One row per provider, connected or not, like the Session card's rows.
const ROW = "flex items-center gap-3 px-4 py-3";
// A row's action: the calm pill the Session card's "Log out" uses, so the two
// cards read alike; the hit area reaches 44 px through the ::after inset.
const ACTION =
  "relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-colors duration-150 focus-ring disabled:pointer-events-none disabled:opacity-50 after:absolute after:-inset-1.5 after:content-['']";

/** The provider's own mark; Microsoft's only for Entra, a key for an IdP without a brand. */
const brandOf = (method: Pick<SignInMethod, "kind" | "brand">) =>
  method.kind === "entra" ? "microsoft" : method.brand === "microsoft" ? null : method.brand;

/**
 * Sign-in methods — the ways into this one account, inside Settings → Security
 * (not a tab of its own: it is part of how the person signs in).
 *
 * The method the account was created with is Primary and cannot be removed;
 * every other one was linked here while signed in, by signing in once at that
 * provider (never matched by email). Every configured provider is one row:
 * connected ones show when they were connected and Disconnect (behind a
 * confirmation), the others Connect, which hands the browser to the provider. The card stays out of the way where it
 * has nothing to offer: one provider configured and nothing linked, or a
 * bridge without the feature.
 */
export function SignInMethodsCard({ userId }: { userId: string | null }) {
  const { t } = useTranslation(["settings", "common"]);
  const format = useFormatters();
  const methods = useSignInMethods(userId);
  // The method being removed stays set after the dialog closes, so its name
  // doesn't blank out during the closing animation.
  const [removing, setRemoving] = useState<SignInMethod | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  if (!userId || methods.unsupported) return null;

  const data = methods.data;
  const linkedCount = data ? data.methods.filter((method) => !method.primary).length : 0;
  if (data && data.linkable.length === 0 && linkedCount === 0) return null;

  const atLimit = data ? linkedCount >= data.maxLinked : true;

  const meta = (method: SignInMethod) => {
    const parts: string[] = [];
    if (method.email) parts.push(method.email);
    if (!method.primary && method.createdAt) {
      parts.push(t("security.methods.linkedOn", { date: format.date(method.createdAt) }));
    }
    if (method.lastUsedAt) {
      parts.push(t("security.methods.lastUsed", { date: format.date(method.lastUsedAt) }));
    }
    return parts.join(" · ");
  };

  return (
    <InfoCard title={t("security.methods.title")}>
      {methods.loading ? (
        <div aria-busy="true" aria-label={t("security.methods.loading")}>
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
      ) : methods.error || !data ? (
        <SoftPanel className="flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-sm text-muted-foreground">{t("security.methods.loadFailed")}</p>
          <Button type="button" size="sm" variant="outline" onClick={methods.retry} className="rounded-full">
            <RotateCw aria-hidden /> {t("common:actions.retry")}
          </Button>
        </SoftPanel>
      ) : (
        <div className="space-y-2.5">
          <SoftPanel className="overflow-hidden">
            <ul aria-label={t("security.methods.title")} className="divide-y divide-border/40">
              {data.methods.map((method) => {
                const line = meta(method);
                return (
                  <li key={method.id ?? `primary:${method.provider}`} className={ROW}>
                    <IdpTile brand={brandOf(method)} className="size-8" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-[13.5px] font-medium text-foreground">{method.label}</span>
                        {method.primary ? (
                          <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                            {t("security.methods.primary")}
                          </span>
                        ) : null}
                      </span>
                      {line ? <span className="mt-0.5 block truncate text-xs text-muted-foreground">{line}</span> : null}
                    </span>
                    {!method.primary && method.id ? (
                      <button
                        type="button"
                        onClick={() => {
                          setRemoving(method);
                          setConfirmOpen(true);
                        }}
                        aria-label={t("security.methods.removeLabel", { label: method.label })}
                        className={cn(ACTION, "text-muted-foreground hover:bg-destructive/10 hover:text-destructive")}
                      >
                        {t("security.methods.remove")}
                      </button>
                    ) : null}
                  </li>
                );
              })}
              {data.linkable.map((provider) => {
                const busy = methods.linking === provider.id;
                return (
                  <li key={`linkable:${provider.id}`} className={ROW}>
                    <IdpTile brand={brandOf(provider)} className="size-8 opacity-80" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium text-foreground">{provider.label}</span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {t("security.methods.notConnected")}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void methods.link(provider.id, provider.label)}
                      disabled={atLimit || methods.linking !== null}
                      aria-busy={busy}
                      aria-label={t("security.methods.linkLabel", { label: provider.label })}
                      className={cn(ACTION, "bg-muted text-foreground hover:bg-[hsl(var(--hover-surface-strong))]")}
                    >
                      {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                      {t("security.methods.link")}
                    </button>
                  </li>
                );
              })}
            </ul>
          </SoftPanel>
          {data.linkable.length > 0 ? (
            <p className="px-1 text-xs text-muted-foreground">
              {atLimit
                ? t("security.methods.linkLimit", { max: data.maxLinked })
                : t("security.methods.linkHint")}
            </p>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        destructive
        title={t("security.methods.confirmTitle", { label: removing?.label ?? "" })}
        description={t("security.methods.confirmBody", { label: removing?.label ?? "" })}
        confirmLabel={t("security.methods.remove")}
        onConfirm={async () => {
          if (removing?.id) await methods.remove(removing.id);
        }}
      />
    </InfoCard>
  );
}
