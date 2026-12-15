import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { beginReauthentication } from "@/shared/lib/api";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { useAccountDeletion } from "@/features/settings/hooks/useAccountDeletion";
import { DeleteAccountDialog } from "./DeleteAccountDialog";
import { DangerButton } from "@/shared/ui/surfaces";

// Account → "Delete account" (plan 32): the danger zone row and its dialog.
//
// Coming back from "Sign in again" lands on the app root; the reauth-return
// hook reopens Settings here and leaves the outcome in the store, which this
// card turns back into an open dialog.

export function DeleteAccountCard({ userId }: { userId: string | null }) {
  const { t } = useTranslation("settings");
  const deletion = useAccountDeletion(userId);
  const reauthOutcome = useWorkspaceStore((s) => s.accountDeletionReauth);
  const setReauthOutcome = useWorkspaceStore((s) => s.setAccountDeletionReauth);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (reauthOutcome) setOpen(true);
  }, [reauthOutcome]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setReauthOutcome(null);
  };

  const enabled = deletion.status?.enabled ?? false;
  const graceDays = deletion.status?.graceDays ?? 14;

  return (
    <section className="space-y-4">
      <h3 className="text-base font-semibold text-destructive">{t("deletion.dangerZone")}</h3>
      <div className="flex flex-col gap-3 rounded-2xl bg-destructive/[0.04] px-4 py-3 ring-1 ring-inset ring-destructive/25 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <span className="min-w-0">
          <span className="block text-[13.5px] font-medium text-foreground">{t("deletion.title")}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {deletion.loading
              ? t("deletion.checking")
              : enabled
                ? t("deletion.detail", { count: graceDays })
                : t("deletion.off")}
          </span>
        </span>
        <DangerButton onClick={() => handleOpenChange(true)} disabled={!enabled} className="shrink-0">
          <Trash2 className="h-4 w-4" aria-hidden />
          {t("deletion.title")}
        </DangerButton>
      </div>
      <DeleteAccountDialog
        open={open}
        onOpenChange={handleOpenChange}
        status={deletion.status}
        reauthFailed={reauthOutcome === "failed"}
        submitting={deletion.submitting}
        error={deletion.error}
        onReauthenticate={beginReauthentication}
        onConfirm={(typed) => void deletion.request(typed)}
      />
    </section>
  );
}
