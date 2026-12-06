import { useEffect, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { McpCatalogueEntry, McpConnectRequest, McpDuplicate, McpServer } from "@/shared/lib/types";
import { useMcpCatalogueAdd } from "@/features/plugins/hooks/useMcpCatalogueAdd";
import { useMcpServerForm } from "@/features/plugins/hooks/useMcpServerForm";
import { keyHint } from "@/features/plugins/lib/mcpServers";
import { PILL_BUTTON, TOUCH_HIT } from "@/features/plugins/lib/styles";
import { McpCataloguePicker } from "./McpCataloguePicker";
import { McpDuplicateNotice } from "./McpDuplicateNotice";
import { McpKeyLink } from "./McpKeyLink";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { McpSecretField } from "./McpSecretField";
import { McpServerForm } from "./McpServerForm";
import { StepUpNotice } from "@/shared/ui/step-up-notice";

type Step =
  | { kind: "pick" }
  | { kind: "custom" }
  | { kind: "key"; entry: McpCatalogueEntry }
  | { kind: "duplicate"; duplicate: McpDuplicate };

/**
 * "+ New MCP server" and Edit (plan 46 §4.4.1), replacing the old "Coming
 * soon" dialog. A Dialog on a wide screen, a bottom Sheet on a phone.
 *
 * Add, step 1: the catalogue (searchable) or a custom server. A keyless
 * vendor server is added at once; an OAuth vendor shows only Connect;
 * one that takes a key asks for it — and when its key is optional (Exa,
 * Hugging Face, Context7), the key may be left empty to run at the vendor's
 * free limits. Step 2 for a custom server is the Claude
 * API's fields (McpServerForm). Edit opens straight on the form, the server's
 * saved key described, never shown.
 *
 * An add refused as a duplicate (the user already has the server, by URL or
 * from the catalogue) turns into the "already added" step, which can replace
 * a server added by URL with its catalogue version; a catalogue card "Added
 * by URL" opens that step directly.
 */
export function AddMcpServerDialog({
  open,
  onOpenChange,
  compact,
  userId,
  catalogue,
  secretsWindow,
  editServer,
  onSaved,
  onConnect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  userId: string | null;
  catalogue: McpCatalogueEntry[];
  secretsWindow: boolean;
  /** The server to edit; null to add one. */
  editServer: McpServer | null;
  /** A server was added or saved (the list takes it in). */
  onSaved: (server: McpServer) => void;
  /** Start an OAuth connection (the popup opens inside the click that calls this). */
  onConnect: (request: McpConnectRequest) => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "pick" });
  // Every opening starts on the first step.
  useEffect(() => {
    if (open) setStep({ kind: "pick" });
  }, [open]);

  const close = () => onOpenChange(false);
  const saved = (server: McpServer) => {
    onSaved(server);
    close();
  };
  const showDuplicate = (duplicate: McpDuplicate) => setStep({ kind: "duplicate", duplicate });
  const catalogueAdd = useMcpCatalogueAdd({ userId, secretsWindow, onAdded: saved, onDuplicate: showDuplicate });
  // The catalogue entry a duplicate can be replaced with: only a server added by URL at an entry's address.
  const replacement =
    step.kind === "duplicate" && step.duplicate.existingKind === "remote" && step.duplicate.catalogueId
      ? (catalogue.find((entry) => entry.id === step.duplicate.catalogueId) ?? null)
      : null;

  /** A card "Added by URL": the same step the bridge's refusal opens. */
  const pickAddedByUrl = (entry: McpCatalogueEntry) => {
    if (!entry.addedServerId) return;
    showDuplicate({
      message: `You already have ${entry.name} (added by URL).`,
      existingServerId: entry.addedServerId,
      existingKind: "remote",
      name: entry.name,
      catalogueId: entry.id,
    });
  };

  const pick = (entry: McpCatalogueEntry) => {
    if (entry.addedByUrl) {
      pickAddedByUrl(entry);
      return;
    }
    if (entry.added) return;
    if (entry.authType === "oauth") {
      onConnect({ add: () => catalogueAdd.addOnly(entry) });
      close();
      return;
    }
    if (entry.authType === "token") {
      setStep({ kind: "key", entry });
      return;
    }
    void catalogueAdd.add(entry);
  };

  const editing = editServer !== null;
  const title = editing
    ? editServer.kind === "catalogue"
      ? `${editServer.name} key`
      : `Edit ${editServer.name}`
    : step.kind === "custom"
      ? "Custom server"
      : step.kind === "key"
        ? `Add ${step.entry.name}`
        : step.kind === "duplicate"
          ? "Already added"
          : "New MCP server";
  const description = editing
    ? editServer.key?.optional
      ? "Your own key lifts the server's free limits. Saved keys are never shown."
      : "Saved keys are never shown. Replace or clear them here."
    : step.kind === "custom"
      ? "The same fields as the Claude API's MCP connector. Test it before you save."
      : step.kind === "duplicate"
        ? "One server, one entry: its tools reach your agents once."
        : step.kind === "key"
        ? step.entry.key?.optional
          ? "Free without a key. Add your own for higher limits: it's saved encrypted and never shown again."
          : "This server needs your own key. It's saved encrypted and never shown again."
        : "Pick one from the catalogue, or add any remote server of your own.";

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      compact={compact}
      title={title}
      description={description}
      onBack={!editing && step.kind !== "pick" ? () => setStep({ kind: "pick" }) : undefined}
      // The catalogue's cards sit two to a row: the picker takes the wide dialog.
      wide={!editing && step.kind === "pick"}
    >
      {editing ? (
        <McpServerFormStep
          userId={userId}
          server={editServer}
          secretsWindow={secretsWindow}
          onSaved={saved}
          onConnect={onConnect}
          onCancel={close}
        />
      ) : step.kind === "custom" ? (
        <McpServerFormStep
          userId={userId}
          server={null}
          secretsWindow={secretsWindow}
          onSaved={saved}
          onConnect={(request) => {
            onConnect(request);
            close();
          }}
          onDuplicate={showDuplicate}
          onCancel={close}
        />
      ) : step.kind === "duplicate" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <McpDuplicateNotice
            duplicate={step.duplicate}
            entry={replacement}
            busy={replacement !== null && catalogueAdd.addingId === replacement.id}
            onReplace={() => {
              if (replacement) void catalogueAdd.replace(replacement, step.duplicate.existingServerId);
            }}
            onCancel={close}
          />
          {catalogueAdd.stepUp.pending ? (
            <StepUpNotice onCancel={catalogueAdd.stepUp.cancel} className="mx-4 mb-4" />
          ) : null}
        </div>
      ) : step.kind === "key" ? (
        <McpCatalogueKeyStep
          entry={step.entry}
          busy={catalogueAdd.addingId === step.entry.id}
          stepUp={catalogueAdd.stepUp}
          onAdd={(key) => void catalogueAdd.add(step.entry, key || undefined)}
          onCancel={close}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <McpCataloguePicker
            catalogue={catalogue}
            addingId={catalogueAdd.addingId}
            onPick={pick}
            onCustom={() => setStep({ kind: "custom" })}
          />
          {catalogueAdd.stepUp.pending ? (
            <StepUpNotice onCancel={catalogueAdd.stepUp.cancel} className="mx-4 mb-4" />
          ) : null}
        </div>
      )}
    </ResponsiveModal>
  );
}

/** The form step: its own component, so the form's state (and any typed key) goes when it closes. */
function McpServerFormStep({
  userId,
  server,
  secretsWindow,
  onSaved,
  onConnect,
  onDuplicate,
  onCancel,
}: {
  userId: string | null;
  server: McpServer | null;
  secretsWindow: boolean;
  onSaved: (server: McpServer) => void;
  onConnect: (request: McpConnectRequest) => void;
  /** An add refused as a duplicate (adding only). */
  onDuplicate?: (duplicate: McpDuplicate) => void;
  onCancel: () => void;
}) {
  const form = useMcpServerForm({
    userId,
    server,
    secretsWindow,
    onSaved,
    onConnect: (add) => onConnect({ add }),
    onDuplicate,
  });
  return <McpServerForm form={form} server={server} onCancel={onCancel} />;
}

/**
 * A catalogue server that takes a key: the key, then Add. The value is cleared
 * on Add. When the key is optional, Add with the field empty adds the server
 * keyless (no fresh sign-in needed: nothing secret is written).
 */
function McpCatalogueKeyStep({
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
      <div className="space-y-4 px-5 pb-4 pt-1">
        <McpSecretField
          label={`${entry.name} key`}
          hint={keyHint(entry.key)}
          savedLine={null}
          action="replace"
          onAction={() => undefined}
          value={key}
          onChange={setKey}
          placeholder={optional ? "Optional" : "Paste your key"}
        />
        <McpKeyLink name={entry.name} url={entry.key?.url ?? null} />
        {stepUp.pending ? <StepUpNotice onCancel={stepUp.cancel} /> : null}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">
        <Button type="button" variant="ghost" onClick={onCancel} className={cn(PILL_BUTTON, TOUCH_HIT, "font-medium")}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canAdd} aria-busy={busy || undefined} className={cn(PILL_BUTTON, TOUCH_HIT)}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {optional && !key ? "Add without a key" : "Add server"}
        </Button>
      </div>
    </form>
  );
}
