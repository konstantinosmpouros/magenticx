import type { McpCatalogueEntry, McpConnectRequest, McpDuplicate, McpServer } from "@/shared/lib/types";
import { useTranslation } from "react-i18next";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { useMcpServerForm } from "@/features/plugins/hooks/useMcpServerForm";
import { McpDuplicateNotice } from "./McpDuplicateNotice";
import { McpServerForm } from "./McpServerForm";
import { NewServerForm } from "./NewServerForm";

/** What the dialog shows: a new server by URL, an edit, or "already added". */
export type McpServerDialogMode =
  | { kind: "new" }
  | { kind: "edit"; server: McpServer }
  | { kind: "duplicate"; duplicate: McpDuplicate };

/**
 * The connector dialog (plans 46, 51 and 58): a central dialog sized to its
 * content, a bottom sheet on a phone. "Add ▾ → Connector by URL" opens the URL-first
 * form (`NewServerForm`); Edit opens a custom server's fields (name, URL, key,
 * header); an add refused as a duplicate turns into "Already added", which can
 * replace a server added by URL with its catalogue version.
 */
export function McpServerDialog({
  open,
  mode,
  onOpenChange,
  compact,
  userId,
  secretsWindow,
  replacement,
  replacing,
  stepUp,
  onReplace,
  onSaved,
  onConnect,
  onDuplicate,
}: {
  open: boolean;
  /** The dialog's content (kept while it closes, so it never changes mid-animation). */
  mode: McpServerDialogMode;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  userId: string | null;
  secretsWindow: boolean;
  /** "Already added": the catalogue entry that can replace the server added by URL. */
  replacement: McpCatalogueEntry | null;
  /** The replace is running. */
  replacing: boolean;
  /** The fresh sign-in a replace waits on, if any. */
  stepUp: { pending: boolean; cancel: () => void };
  onReplace: (entry: McpCatalogueEntry, existingServerId: string) => void;
  onSaved: (server: McpServer) => void;
  /** Start an OAuth connection (the popup opens inside the click that calls this). */
  onConnect: (request: McpConnectRequest) => void;
  /** A new server was refused as a duplicate. */
  onDuplicate: (duplicate: McpDuplicate) => void;
}) {
  const { t } = useTranslation("plugins");
  const close = () => onOpenChange(false);
  const title =
    mode.kind === "edit"
      ? t("dialog.editTitle", { name: mode.server.name })
      : mode.kind === "duplicate"
        ? t("dialog.duplicateTitle")
        : t("dialog.newTitle");
  const description =
    mode.kind === "edit"
      ? t("dialog.editDescription")
      : mode.kind === "duplicate"
        ? t("dialog.duplicateDescription")
        : t("dialog.newDescription");

  return (
    <ResponsiveModal open={open} onOpenChange={onOpenChange} compact={compact} title={title} description={description}>
      {mode.kind === "edit" ? (
        <FormStep
          key={`edit-${mode.server.id}`}
          userId={userId}
          server={mode.server}
          secretsWindow={secretsWindow}
          onSaved={onSaved}
          onConnect={onConnect}
          onDuplicate={onDuplicate}
          onCancel={close}
        />
      ) : mode.kind === "duplicate" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <McpDuplicateNotice
            duplicate={mode.duplicate}
            entry={replacement}
            busy={replacing}
            onReplace={() => {
              if (replacement) onReplace(replacement, mode.duplicate.existingServerId);
            }}
            onCancel={close}
          />
          {stepUp.pending ? <StepUpNotice onCancel={stepUp.cancel} className="mx-4 mb-4" /> : null}
        </div>
      ) : (
        <FormStep
          key="new"
          userId={userId}
          server={null}
          secretsWindow={secretsWindow}
          onSaved={onSaved}
          onConnect={(request) => {
            onConnect(request);
            close();
          }}
          onDuplicate={onDuplicate}
          onCancel={close}
        />
      )}
    </ResponsiveModal>
  );
}

/** The form: its own component, so the form's state (and any typed key) goes when it closes. */
function FormStep({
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
  onDuplicate: (duplicate: McpDuplicate) => void;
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
  return server ? (
    <McpServerForm form={form} server={server} onCancel={onCancel} />
  ) : (
    <NewServerForm form={form} onCancel={onCancel} />
  );
}
