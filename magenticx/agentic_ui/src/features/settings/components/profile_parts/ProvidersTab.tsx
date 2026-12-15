import { useState } from "react";
import { AlertTriangle, KeyRound, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { InfoCard, SoftPanel } from "@/shared/ui/surfaces";
import { ProviderLogo } from "@/shared/ui/provider-logo";
import type { Provider } from "@/shared/lib/types";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useProviders } from "@/features/settings/hooks/useProviders";
import { useCustomServers } from "@/features/settings/hooks/useCustomServers";
import { CustomServerAddRow } from "./CustomServerAddRow";
import { CustomServerDialog } from "./CustomServerDialog";
import { ProviderRow } from "./ProviderRow";

/** One quiet rounded card, rows split by hairlines: no border, no per-row boxes. */
const LIST_CARD = "divide-y divide-border/40 overflow-hidden rounded-2xl bg-muted/25";

/**
 * Settings → Providers (plan 47 §6): every model runs on the user's
 * own key. A minimal row per provider (logo, name, one muted word) where
 * Connect turns the row itself into the key field; a rejected key gets a banner on top with Replace key. Key writes
 * start the fresh Microsoft sign-in when its window is closed, then carry on
 * in the same row. The embedding model conversation search runs on is not
 * chosen here: the bridge picks one when OpenAI or Google turns on, and the
 * user changes it in Personalization → Memory.
 *
 * Under them, the user's own custom servers (plan 47 §3.12): any
 * OpenAI-compatible server, added from the list's last row by its https
 * address, in the same rows with the same lifecycle — tested, then turned on —
 * and Edit, plus the context window of a model the server does not describe.
 */
export default function ProvidersTab({ userId }: { userId: string | null }) {
  const { t } = useTranslation(["settings", "common"]);
  const providers = useProviders(userId);
  const all = providers.providers ?? [];
  const servers = useCustomServers(userId, all);
  const compact = useIsMobile();
  // One key form open at a time: the row it belongs to.
  const [formFor, setFormFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Provider | null>(null);
  // The edit dialog: closed, or editing that server.
  const [editing, setEditing] = useState<Provider | null>(null);
  const list = all.filter((provider) => provider.kind !== "custom");
  const custom = all.filter((provider) => provider.kind === "custom");
  const broken = all.filter((provider) => provider.state === "broken");

  const row = (provider: Provider) => (
    <ProviderRow
      key={provider.id}
      provider={provider}
      busy={providers.isBusy(provider.id) || servers.isBusy(provider.id)}
      formOpen={formFor === provider.id}
      onOpenForm={() => setFormFor(provider.id)}
      onCloseForm={() => setFormFor(null)}
      onSave={async (apiKey, workspaceId) => {
        const outcome = await providers.saveKey(provider, apiKey, workspaceId);
        if (outcome.kind === "saved") setFormFor(null);
        return outcome;
      }}
      onTest={() => void providers.test(provider)}
      onToggle={(enabled) => void providers.setEnabled(provider, enabled)}
      onRemove={() => setRemoving(provider)}
      {...(provider.kind === "custom"
        ? {
            onEdit: () => setEditing(provider),
            onSetContext: (model: string, contextWindow: number | null) =>
              servers.setContextWindow(provider, model, contextWindow),
            isContextBusy: (model: string) => servers.isBusy(`${provider.id}#${model}`),
          }
        : {})}
    />
  );

  return (
    <div className="space-y-8">
      {broken.map((provider) => (
        <div
          key={provider.id}
          role="alert"
          className="flex items-center gap-3 rounded-[1.4rem] border border-destructive/35 bg-destructive/[0.07] py-3 pl-3 pr-3 sm:pl-4"
        >
          <span className="relative shrink-0">
            <ProviderLogo providerId={provider.id} />
            <span className="absolute -bottom-1 -right-1 grid h-4 w-4 place-items-center rounded-full bg-destructive text-destructive-foreground ring-2 ring-background">
              <AlertTriangle className="h-2.5 w-2.5" aria-hidden />
            </span>
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">
              {t("providers.rejectedTitle", { name: provider.name })}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t("providers.rejectedBody", { name: provider.name })}
            </p>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => setFormFor(provider.id)}
              className="mt-2 h-8 rounded-full px-3 text-xs min-[481px]:hidden"
            >
              <KeyRound aria-hidden /> {t("providers.actions.replaceKey")}
            </Button>
          </div>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={() => setFormFor(provider.id)}
            className="h-8 shrink-0 rounded-full px-3 text-xs max-[480px]:hidden"
          >
            <KeyRound aria-hidden /> {t("providers.actions.replaceKey")}
          </Button>
        </div>
      ))}

      {providers.stepUp.pending ? <StepUpNotice onCancel={providers.stepUp.cancel} /> : null}
      {servers.stepUp.pending && !editing ? <StepUpNotice onCancel={servers.stepUp.cancel} /> : null}

      <InfoCard title={t("providers.modelProviders")}>
        {providers.loading ? (
          <div aria-busy="true" aria-label={t("providers.loading")}>
            <SoftPanel className="divide-y divide-border/40 overflow-hidden">
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex items-center gap-3 px-5 py-4">
                  <Skeleton className="h-9 w-9 rounded-xl" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-3.5 w-32" />
                    <Skeleton className="h-3 w-48" />
                  </div>
                </div>
              ))}
            </SoftPanel>
          </div>
        ) : providers.error ? (
          <SoftPanel className="flex flex-col items-start gap-3 px-5 py-4 sm:flex-row sm:items-center">
            <p className="flex-1 text-sm text-muted-foreground">{providers.error}</p>
            <Button type="button" size="sm" variant="outline" onClick={providers.retry} className="rounded-full">
              <RotateCw aria-hidden /> {t("common:actions.retry")}
            </Button>
          </SoftPanel>
        ) : (
          // data-tour: the Get started provider lesson lights this list (onboarding/lessons).
          <ul aria-label={t("providers.modelProviders")} data-tour="providers" className={LIST_CARD}>
            {list.map(row)}
          </ul>
        )}
      </InfoCard>

      {providers.loading || providers.error ? null : (
        <InfoCard title={t("providers.customServers")}>
          <ul aria-label={t("providers.customServers")} className={LIST_CARD}>
            {custom.map(row)}
            <CustomServerAddRow busy={servers.isBusy("new")} onCreate={servers.create} />
          </ul>
        </InfoCard>
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={removing ? t("providers.removeTitle", { name: removing.name }) : t("providers.removeTitleFallback")}
        description={
          removing
            ? removing.kind === "custom"
              ? t("providers.removeServerBody")
              : t("providers.removeProviderBody", { name: removing.name })
            : ""
        }
        confirmLabel={t("common:actions.remove")}
        // Closes once removed (or the sign-in was cancelled); a failure throws
        // and keeps it open for another try.
        onConfirm={async () => {
          if (!removing) return;
          if (removing.kind === "custom") await servers.remove(removing);
          else await providers.remove(removing);
        }}
      />

      <CustomServerDialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        compact={compact}
        server={editing}
        busy={editing ? servers.isBusy(editing.id) : false}
        stepUp={servers.stepUp}
        onUpdate={servers.update}
      />
    </div>
  );
}
