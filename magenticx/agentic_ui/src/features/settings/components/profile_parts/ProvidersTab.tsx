import { useState } from "react";
import { AlertTriangle, KeyRound, Plus, RotateCw, Server } from "lucide-react";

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
import { CustomServerDialog } from "./CustomServerDialog";
import { ProviderRow } from "./ProviderRow";

/** The Plugins page's list card (PluginsList): rows split by hairlines. */
const LIST_CARD = "divide-y divide-border/50 overflow-hidden rounded-[1.4rem] border border-border/60 bg-muted/20";

/**
 * Settings → Providers (plan 47 §6): every model runs on the user's
 * own key. A row per provider with its state and the actions that state
 * allows; a rejected key gets a banner on top with Replace key. Key writes
 * start the fresh Microsoft sign-in when its window is closed, then carry on
 * in the same row. The embedding model conversation search runs on is not
 * chosen here: the bridge picks one when OpenAI or Google turns on, and the
 * user changes it in Personalization → Memory.
 *
 * Under them, the user's own custom servers (plan 47 §3.12): any
 * OpenAI-compatible server they add by its https address, in the same rows,
 * with the same lifecycle — tested, then turned on — and Edit, plus the
 * context window of a model the server does not describe.
 */
export default function ProvidersTab({ userId }: { userId: string | null }) {
  const providers = useProviders(userId);
  const all = providers.providers ?? [];
  const servers = useCustomServers(userId, all);
  const compact = useIsMobile();
  // One key form open at a time: the row it belongs to.
  const [formFor, setFormFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Provider | null>(null);
  // The add / edit dialog: closed, adding (null), or editing that server.
  const [serverDialog, setServerDialog] = useState<{ server: Provider | null } | null>(null);
  const list = all.filter((provider) => provider.kind !== "custom");
  const custom = all.filter((provider) => provider.kind === "custom");
  const broken = all.filter((provider) => provider.state === "broken");
  const anyActive = all.some((provider) => provider.state === "active");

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
            onEdit: () => setServerDialog({ server: provider }),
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
            <p className="text-sm font-semibold text-foreground">{provider.name} rejected your key</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Agents and workflows on {provider.name} models are paused until you replace it.
            </p>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => setFormFor(provider.id)}
              className="mt-2 h-8 rounded-full px-3 text-xs min-[481px]:hidden"
            >
              <KeyRound aria-hidden /> Replace key
            </Button>
          </div>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={() => setFormFor(provider.id)}
            className="h-8 shrink-0 rounded-full px-3 text-xs max-[480px]:hidden"
          >
            <KeyRound aria-hidden /> Replace key
          </Button>
        </div>
      ))}

      {providers.stepUp.pending ? <StepUpNotice onCancel={providers.stepUp.cancel} /> : null}
      {servers.stepUp.pending && !serverDialog ? <StepUpNotice onCancel={servers.stepUp.cancel} /> : null}

      <InfoCard
        eyebrow="Models"
        title="Model providers"
        description="Every model runs on your own key, billed to your own account. Only providers that are on can be picked for an agent or used by a run."
      >
        {providers.loading ? (
          <div aria-busy="true" aria-label="Loading your providers">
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
              <RotateCw aria-hidden /> Try again
            </Button>
          </SoftPanel>
        ) : (
          <div className="space-y-3">
            {/* data-tour: the welcome tour's last step lights this list (onboarding/tourSteps). */}
            <ul aria-label="Model providers" data-tour="providers" className={LIST_CARD}>
              {list.map(row)}
            </ul>
            {!anyActive && all.length > 0 ? (
              <p className="px-1 text-xs leading-relaxed text-muted-foreground">
                Add a key to start — it's tested and turned on for you.
              </p>
            ) : null}
          </div>
        )}
      </InfoCard>

      {providers.loading || providers.error ? null : (
        <InfoCard
          eyebrow="Your servers"
          title="Custom servers"
          description="Any OpenAI-compatible server you run or use: it's tested and turned on for you, and its models join your pickers. Only you can see or use it."
          headerAction={
            custom.length ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setServerDialog({ server: null })}
                className="relative h-8 shrink-0 rounded-full px-3 text-xs after:absolute after:-inset-1.5 after:content-['']"
              >
                <Plus aria-hidden /> Add a custom server
              </Button>
            ) : null
          }
        >
          {custom.length ? (
            <ul aria-label="Custom servers" className={LIST_CARD}>
              {custom.map(row)}
            </ul>
          ) : (
            <div className="flex flex-col items-start gap-3 rounded-[1.4rem] border border-dashed border-border/70 bg-muted/10 px-5 py-4 max-[420px]:px-4 sm:flex-row sm:items-center">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-muted text-muted-foreground" aria-hidden>
                <Server className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">No custom servers yet</p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  Add vLLM, Ollama or LM Studio behind a public https address, OpenRouter or a company gateway: a name,
                  its base URL and, if it needs one, a key.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => setServerDialog({ server: null })}
                className="relative h-8 shrink-0 rounded-full px-3.5 text-xs after:absolute after:-inset-1.5 after:content-['']"
              >
                <Plus aria-hidden /> Add a custom server
              </Button>
            </div>
          )}
        </InfoCard>
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={removing ? `Remove ${removing.name}?` : "Remove provider?"}
        description={
          removing
            ? removing.kind === "custom"
              ? `The server and its key are deleted. Agents and workflows that use its models stop until you pick other models.`
              : `Your ${removing.name} key is deleted. Agents and workflows that use its models stop until you set it up again or pick other models.`
            : ""
        }
        confirmLabel="Remove"
        // Closes once removed (or the sign-in was cancelled); a failure throws
        // and keeps it open for another try.
        onConfirm={async () => {
          if (!removing) return;
          if (removing.kind === "custom") await servers.remove(removing);
          else await providers.remove(removing);
        }}
      />

      <CustomServerDialog
        open={serverDialog !== null}
        onOpenChange={(open) => {
          if (!open) setServerDialog(null);
        }}
        compact={compact}
        server={serverDialog?.server ?? null}
        busy={servers.isBusy(serverDialog?.server?.id ?? "new")}
        stepUp={servers.stepUp}
        onCreate={servers.create}
        onUpdate={servers.update}
      />
    </div>
  );
}
