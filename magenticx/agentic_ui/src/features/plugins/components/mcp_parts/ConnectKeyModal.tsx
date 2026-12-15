import { useState, type FormEvent, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { cn } from "@/shared/lib/utils";
import type { McpCatalogueEntry, McpServer } from "@/shared/lib/types";
import { useMcpServerForm } from "@/features/plugins/hooks/useMcpServerForm";
import { secretLine } from "@/features/plugins/lib/mcpServers";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { McpKeyLink } from "./McpKeyLink";
import { McpSecretField } from "./McpSecretField";

/**
 * "Connect with an API key" (plan 51): a catalogue server's own key, in a
 * central dialog (a bottom sheet on a phone). Adding: the key, then the
 * server is added with it (an optional key may stay empty: the server then
 * runs at its free limits). Added already: replace or clear the saved key,
 * which is never shown back. Either way the value lives only in this
 * dialog's state and the one request that sends it, behind the fresh
 * sign-in when that window is closed.
 */
export function ConnectKeyModal({
  open,
  onOpenChange,
  compact,
  userId,
  entry,
  server,
  secretsWindow,
  adding,
  stepUp,
  onAdd,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  userId: string | null;
  entry: McpCatalogueEntry;
  /** The user's server of this entry, when added: its saved key is replaced. */
  server: McpServer | null;
  secretsWindow: boolean;
  /** The add with a key is running. */
  adding: boolean;
  /** The fresh sign-in the add waits on, if any. */
  stepUp: { pending: boolean; cancel: () => void };
  /** Add the entry with this key (empty: keyless, for an optional key). */
  onAdd: (key: string) => void;
  onSaved: (server: McpServer) => void;
}) {
  const { t } = useTranslation("plugins");
  const optional = entry.key?.optional ?? false;
  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      compact={compact}
      title={server ? t("key.titleNamed", { name: entry.name }) : t("browse.connectName", { name: entry.name })}
      description={
        optional
          ? t("key.optionalDescription")
          : t("key.ownKeyFrom", { source: entry.logoHost ?? entry.name })
      }
    >
      {server ? (
        <ReplaceKey
          userId={userId}
          entry={entry}
          server={server}
          secretsWindow={secretsWindow}
          onSaved={onSaved}
          onCancel={() => onOpenChange(false)}
        />
      ) : (
        <AddWithKey
          entry={entry}
          busy={adding}
          stepUp={stepUp}
          onAdd={onAdd}
          onCancel={() => onOpenChange(false)}
        />
      )}
    </ResponsiveModal>
  );
}

/** The dialog's body: the server, the key field and its notes. */
function Body({ entry, children }: { entry: McpCatalogueEntry; children: ReactNode }) {
  const { t } = useTranslation("plugins");
  const header = entry.key?.header ?? "Authorization: Bearer";
  return (
    <div className="space-y-4 overflow-y-auto px-5 pb-5 pt-1">
      <div className="flex items-center gap-3 rounded-2xl bg-muted/40 px-3.5 py-3">
        <McpServerTile host={entry.logoHost} name={entry.name} />
        <p className="min-w-0 text-xs leading-relaxed text-muted-foreground">{entry.description}</p>
      </div>
      {children}
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey={entry.logoHost ? "key.sentAsHost" : "key.sentAsServer"}
          values={{ header, host: entry.logoHost ?? "" }}
          components={{ code: <code className="font-mono text-[11.5px] text-foreground" /> }}
        />
      </p>
      <McpKeyLink name={entry.name} url={entry.key?.url ?? null} />
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t("key.nextSteps")}
      </p>
    </div>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-2 border-t border-border/70 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">
      {children}
    </div>
  );
}

function AddWithKey({
  entry,
  busy,
  stepUp,
  onAdd,
  onCancel,
}: {
  entry: McpCatalogueEntry;
  busy: boolean;
  stepUp: { pending: boolean; cancel: () => void };
  onAdd: (key: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const [key, setKey] = useState("");
  const optional = entry.key?.optional ?? false;
  const canAdd = (optional || Boolean(key)) && !busy;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canAdd) return;
    const value = key;
    setKey("");
    onAdd(value);
  };
  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <Body entry={entry}>
        <McpSecretField
          label={t("server.auth.key")}
          savedLine={null}
          action="replace"
          onAction={() => undefined}
          value={key}
          onChange={setKey}
          placeholder={optional ? t("key.optional") : t("key.paste")}
        />
        {stepUp.pending ? <StepUpNotice onCancel={stepUp.cancel} /> : null}
      </Body>
      <Footer>
        <Button type="button" variant="outline" onClick={onCancel} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {t("common:actions.cancel")}
        </Button>
        <Button type="submit" disabled={!canAdd} aria-busy={busy || undefined} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy ? t("key.checking") : optional && !key ? t("key.addWithout") : t("key.connect")}
        </Button>
      </Footer>
    </form>
  );
}

function ReplaceKey({
  userId,
  entry,
  server,
  secretsWindow,
  onSaved,
  onCancel,
}: {
  userId: string | null;
  entry: McpCatalogueEntry;
  server: McpServer;
  secretsWindow: boolean;
  onSaved: (server: McpServer) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const form = useMcpServerForm({ userId, server, secretsWindow, onSaved, onConnect: () => undefined });
  const saved = server.secret?.state === "saved" ? secretLine(server.secret) : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    form.submit();
  };
  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <Body entry={entry}>
        <McpSecretField
          label={t("server.auth.key")}
          savedLine={saved}
          action={form.tokenAction}
          onAction={form.setTokenAction}
          value={form.fields.token}
          onChange={form.setToken}
          placeholder={entry.key?.optional && !saved ? t("key.optional") : t("key.paste")}
        />
        {form.stepUp.pending ? <StepUpNotice onCancel={form.stepUp.cancel} /> : null}
      </Body>
      <Footer>
        <Button type="button" variant="outline" onClick={onCancel} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {t("common:actions.cancel")}
        </Button>
        <Button type="submit" disabled={!form.ready} aria-busy={form.saving || undefined} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {form.saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t("key.save")}
        </Button>
      </Footer>
    </form>
  );
}
